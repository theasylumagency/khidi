-- Preserve existing public identifiers, import snapshots and publication timestamps.
-- updated_at stays NULL until the administrator first changes a category.
ALTER TABLE categories
  ADD COLUMN archived_at timestamptz,
  ADD COLUMN updated_at timestamptz,
  ADD CONSTRAINT category_parent_not_self CHECK (parent_id IS DISTINCT FROM id),
  ADD CONSTRAINT internal_category_guard CHECK (NOT is_unclassified OR (parent_id IS NULL AND archived_at IS NULL));
REVOKE DELETE, TRUNCATE ON categories FROM hub_app;
ALTER TABLE skus ADD COLUMN category_assigned_at timestamptz;

-- Old public category headings/order come from the immutable imported catalog.
-- Use them for unedited seeds in both the editor and the storefront projection.
-- No rewrite of reference data, historical imports or published SKU rows.
CREATE VIEW catalog_categories AS
  SELECT c.id, c.key, c.parent_id, c.name_en, c.updated_at, c.archived_at,
         COALESCE(NULLIF(imported.name, ''), c.name_ka) AS name_ka,
         COALESCE(imported.position, c.sort_order) AS sort_order
    FROM categories c
    LEFT JOIN (
      SELECT entry->>'id' AS key, entry->>'name' AS name, (entry->>'position')::integer AS position
        FROM catalog_v1_source, jsonb_array_elements(metadata->'categories') entry
    ) imported ON imported.key = c.key AND c.updated_at IS NULL
    WHERE NOT c.is_unclassified;
GRANT SELECT ON catalog_categories TO hub_app;

CREATE UNIQUE INDEX categories_active_sibling_name
  ON categories (parent_id, lower(btrim(name_ka))) NULLS NOT DISTINCT
  WHERE archived_at IS NULL AND updated_at IS NOT NULL AND NOT is_unclassified;

-- A product-type correction assigns its own default category. Only explicit
-- merchandising moves may override the type/category agreement in a store feed.
CREATE FUNCTION clear_prior_category_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.category_assigned_at := NULL;
  RETURN NEW;
END $$;
CREATE TRIGGER reset_category_assignment BEFORE UPDATE OF product_type_id ON skus
  FOR EACH ROW WHEN (OLD.product_type_id IS DISTINCT FROM NEW.product_type_id
                     OR OLD.category_id IS DISTINCT FROM NEW.category_id)
  EXECUTE FUNCTION clear_prior_category_assignment();

-- A normal FK still accepts an archived row. Keep references from other workflows
-- synchronized with archive using a row lock that conflicts with NO KEY UPDATE.
CREATE FUNCTION require_active_category_reference() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target uuid;
BEGIN
  IF TG_TABLE_NAME = 'product_types' THEN target := NEW.default_category_id;
  ELSIF TG_TABLE_NAME = 'sku_slug_history' THEN target := NEW.redirect_category_id;
  ELSE target := NEW.category_id;
  END IF;
  IF target IS NOT NULL THEN
    PERFORM 1 FROM categories WHERE id = target AND archived_at IS NULL FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Category is not active' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sku_active_category BEFORE INSERT OR UPDATE OF category_id ON skus
  FOR EACH ROW EXECUTE FUNCTION require_active_category_reference();
CREATE TRIGGER family_active_category BEFORE INSERT OR UPDATE OF category_id ON product_families
  FOR EACH ROW EXECUTE FUNCTION require_active_category_reference();
CREATE TRIGGER type_active_category BEFORE INSERT OR UPDATE OF default_category_id ON product_types
  FOR EACH ROW EXECUTE FUNCTION require_active_category_reference();
CREATE TRIGGER redirect_active_category BEFORE INSERT OR UPDATE OF redirect_category_id ON sku_slug_history
  FOR EACH ROW EXECUTE FUNCTION require_active_category_reference();

CREATE FUNCTION check_category_tree() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE ancestor uuid := NEW.parent_id; depth integer := 1;
BEGIN
  IF TG_OP = 'UPDATE' AND (OLD.key <> NEW.key OR OLD.is_unclassified <> NEW.is_unclassified) THEN
    RAISE EXCEPTION 'Category identifiers are immutable' USING ERRCODE='23514';
  END IF;
  IF NEW.archived_at IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM categories WHERE parent_id = NEW.id AND archived_at IS NULL)
      OR EXISTS (SELECT 1 FROM skus WHERE category_id = NEW.id)
      OR EXISTS (SELECT 1 FROM product_types WHERE default_category_id = NEW.id)
      OR EXISTS (SELECT 1 FROM product_families WHERE category_id = NEW.id)
      OR EXISTS (SELECT 1 FROM sku_slug_history WHERE redirect_category_id = NEW.id)
      OR EXISTS (SELECT 1 FROM legacy_urls WHERE entity_type = 'CATEGORY' AND entity_id = NEW.id)
    THEN RAISE EXCEPTION 'Category is still referenced' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  WHILE ancestor IS NOT NULL LOOP
    IF ancestor = NEW.id OR depth >= 5 THEN
      RAISE EXCEPTION 'Invalid category hierarchy' USING ERRCODE='23514';
    END IF;
    SELECT parent_id INTO ancestor FROM categories
      WHERE id = ancestor AND archived_at IS NULL AND NOT is_unclassified FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Invalid category parent' USING ERRCODE='23514'; END IF;
    depth := depth + 1;
  END LOOP;
  IF EXISTS (
    WITH RECURSIVE subtree(id, level) AS (
      SELECT NEW.id, depth
      UNION ALL
      SELECT c.id, s.level + 1 FROM categories c JOIN subtree s ON c.parent_id = s.id
      WHERE c.archived_at IS NULL AND s.level <= 5
    )
    SELECT 1 FROM subtree WHERE level > 5
  ) THEN RAISE EXCEPTION 'Category hierarchy too deep' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_category_tree BEFORE INSERT OR UPDATE OF key, is_unclassified, parent_id, archived_at
  ON categories FOR EACH ROW EXECUTE FUNCTION check_category_tree();
