CREATE TABLE storefront_pairings (
  id uuid PRIMARY KEY,
  code_hash text NOT NULL UNIQUE CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  invited_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  target_storefront_id uuid REFERENCES storefronts(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  state text NOT NULL DEFAULT 'INVITED',
  manifest jsonb,
  credential_hash text UNIQUE CHECK (credential_hash ~ '^[0-9a-f]{64}$'),
  credential_prefix text,
  api_key_id uuid UNIQUE REFERENCES storefront_api_keys(id) ON DELETE RESTRICT,
  decided_by uuid REFERENCES users(id) ON DELETE RESTRICT,
  CHECK (expires_at > created_at),
  CHECK (state IN ('INVITED', 'PENDING', 'REJECTED', 'APPROVED')),
  CHECK ((state = 'INVITED') = (manifest IS NULL)),
  CHECK ((state = 'INVITED') = (credential_hash IS NULL)),
  CHECK ((state = 'INVITED') = (credential_prefix IS NULL)),
  CHECK ((state = 'APPROVED') = (api_key_id IS NOT NULL)),
  CHECK ((state IN ('REJECTED', 'APPROVED')) = (decided_by IS NOT NULL))
);
CREATE INDEX storefront_pairings_pending ON storefront_pairings(created_at) WHERE state = 'PENDING';
GRANT SELECT, INSERT, UPDATE ON storefront_pairings TO hub_app;
