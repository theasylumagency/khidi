"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { t, type TranslationKey } from "@khidi/i18n";
import { createUuidV7 } from "@khidi/shared/uuid";

interface LegalEntityOption {
  id: string;
  key: string;
  legalName: string;
}

interface StorefrontOption {
  id: string;
  key: string;
  name: string;
  enabled: boolean;
}

export function SkuDetailActions({
  skuId,
  lifecycleState,
  identityConfidence,
  identityKind,
  canUseKaForReady,
  nextStates,
  canonicalSlug,
  entities,
  storefronts,
  part = "all",
  accountingConnected = false
}: {
  skuId: string;
  lifecycleState: string;
  identityConfidence: string;
  identityKind: string;
  canUseKaForReady: boolean;
  nextStates: string[];
  canonicalSlug: string | null;
  entities: LegalEntityOption[];
  storefronts: StorefrontOption[];
  /** Which block to render: lifecycle and listings, the accounting-code form, or both. */
  part?: "all" | "status" | "accounting";
  accountingConnected?: boolean;
}) {
  const router = useRouter();
  const [legalEntityId, setLegalEntityId] = useState(entities[0]?.id ?? "");
  const [accountingItemId, setAccountingItemId] = useState("");
  const [accountingName, setAccountingName] = useState("");
  const [legacyCode, setLegacyCode] = useState("");
  const [confirmShared,setConfirmShared]=useState(false);
  const [slugInput, setSlugInput] = useState(canonicalSlug ?? "");
  const [confirmMedium, setConfirmMedium] = useState(false);
  const [allowSuffix, setAllowSuffix] = useState(false);
  const [nextState, setNextState] = useState("");
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleAddMapping = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await fetch("/api/products/accounting-mappings", {
        method: "POST",
        headers: { "Content-Type": "application/json","Idempotency-Key":createUuidV7() },
        body: JSON.stringify({
          skuId,
          legalEntityId,
          accountingItemId,
          accountingName,
          legacyCode,confirmSharedAccountingItem:confirmShared
        })
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setErrorMsg(data.error ?? t("accounting.error"));
      } else {
        setAccountingItemId("");
        setAccountingName("");
        setLegacyCode("");
        setConfirmShared(false);
        setStatusMsg(t("accounting.saved"));
        router.refresh();
      }
    } catch {
      setErrorMsg(t("auth.network_error"));
    } finally {
      setLoading(false);
    }
  };

  const handleTransitionReady = async () => {
    setLoading(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await fetch("/api/products/ready", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": createUuidV7() },
        body: JSON.stringify({
          skuId,
          action: "TRANSITION_READY",
          humanConfirmedMediumConfidence: confirmMedium,
          customCanonicalSlug: !canonicalSlug ? slugInput.trim() || undefined : undefined,
          allowHouseSlugSuffix: allowSuffix
        })
      });
      const data = (await res.json()) as { error?: string; sku?: { canonicalSlug: string } };
      if (!res.ok) {
        setErrorMsg(data.error ?? t("product.ready_failed"));
      } else {
        setSlugInput(data.sku?.canonicalSlug ?? "");
        setStatusMsg(t("product.ready_done").replace("{slug}", data.sku?.canonicalSlug ?? ""));
        router.refresh();
      }
    } catch {
      setErrorMsg(t("auth.network_error"));
    } finally {
      setLoading(false);
    }
  };

  const moveLifecycle = async (event: React.FormEvent) => {
    event.preventDefault();
    if (loading || !nextState) return;
    const reason = new FormData(event.currentTarget as HTMLFormElement).get("reason");
    setLoading(true); setErrorMsg(null); setStatusMsg(null);
    try {
      const response = await fetch("/api/products/ready", { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": createUuidV7() },
        body: JSON.stringify({ skuId, action: "TRANSITION_LIFECYCLE", targetState: nextState, reason }) });
      if (!response.ok) throw new Error();
      setNextState(""); setStatusMsg(t("evidence.saved")); router.refresh();
    } catch { setErrorMsg(t("evidence.error")); }
    finally { setLoading(false); }
  };

  const handleUpdateSlug = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!slugInput.trim()) return;
    setLoading(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await fetch("/api/products/ready", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": createUuidV7() },
        body: JSON.stringify({
          skuId,
          action: "UPDATE_SLUG",
          customCanonicalSlug: slugInput.trim(),
          reason: "Admin canonical slug update"
        })
      });
      const data = (await res.json()) as { error?: string; sku?: { canonicalSlug: string } };
      if (!res.ok) {
        setErrorMsg(data.error ?? t("product.slug_failed"));
      } else {
        setStatusMsg(t("product.slug_done").replace("{slug}", data.sku?.canonicalSlug ?? ""));
        router.refresh();
      }
    } catch {
      setErrorMsg(t("auth.network_error"));
    } finally {
      setLoading(false);
    }
  };

  const handleToggleListing = async (storefrontId: string, nextEnabled: boolean) => {
    setLoading(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await fetch("/api/products/listings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          storefrontId,
          skuId,
          enabled: nextEnabled,
          reason: "Admin storefront listing toggle (§4.5)"
        })
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setErrorMsg(data.error ?? t("product.listing_failed"));
      } else {
        setStatusMsg(t("product.listing_done"));
        router.refresh();
      }
    } catch {
      setErrorMsg(t("auth.network_error"));
    } finally {
      setLoading(false);
    }
  };

  const messages = <>
    {statusMsg ? <p className="k-toast" role="status">{statusMsg}</p> : null}
    {errorMsg ? <p className="k-toast k-toast--error" role="alert">{errorMsg}</p> : null}
  </>;
  const showStatus = part !== "accounting", showAccounting = part !== "status";
  return (
    <div style={{ display: "grid", gap: "1rem" }}>
      {messages}
      {showStatus ? <div className="sku-admin-block">
        <div>
          <h3>{t("product.status_title")}</h3>
          <p className="k-muted" style={{ margin: 0 }}>{t("product.current_status")
            .replace("{state}", t(`ui.state.${lifecycleState}` as TranslationKey))
            .replace("{slug}", canonicalSlug ?? t("product.slug_pending"))}</p>
        </div>
        <div className="k-actions">
          {lifecycleState === "CONTENT_REVIEW" && !canUseKaForReady ? <p className="k-muted" style={{ margin: 0 }}>{t("content.ready_requires_ka")}</p> : null}
          {lifecycleState === "CONTENT_REVIEW" && identityConfidence === "MEDIUM" && <label className="k-actions">
            <input type="checkbox" checked={confirmMedium} onChange={(event) => setConfirmMedium(event.target.checked)} /> {t("evidence.confirm_medium")}
          </label>}
          {lifecycleState === "CONTENT_REVIEW" && identityKind === "HOUSE_DEFINED" && !canonicalSlug && <>
            <label className="k-field">{t("evidence.slug_term")} <input className="k-input" value={slugInput} onChange={(event) => setSlugInput(event.target.value)} maxLength={48} /></label>
            <label className="k-actions"><input type="checkbox" checked={allowSuffix} onChange={(event) => setAllowSuffix(event.target.checked)} /> {t("evidence.slug_suffix")}</label>
          </>}
          {lifecycleState === "CONTENT_REVIEW" && (
            <button type="button" className="k-btn k-btn--primary"
              disabled={loading || !canUseKaForReady || (identityConfidence === "MEDIUM" && !confirmMedium)}
              onClick={handleTransitionReady}>{t("product.approve_ready")}</button>
          )}
          {canonicalSlug && (
            <form onSubmit={handleUpdateSlug} className="k-actions">
              <input className="k-input k-mono" value={slugInput} onChange={(e) => setSlugInput(e.target.value)} placeholder={t("product.slug_placeholder")} aria-label={t("product.slug_placeholder")} />
              <button type="submit" className="k-btn k-btn--secondary" disabled={loading}>{t("product.slug_change")}</button>
            </form>
          )}
        </div>
      </div> : null}

      {showStatus && nextStates.length ? <form className="sku-admin-block" onSubmit={(event) => void moveLifecycle(event)}>
        <h3 style={{ flexBasis: "100%" }}>{t("product.status_change")}</h3>
        <label className="k-field">{t("evidence.next_state")}<select className="k-select" value={nextState} onChange={(event) => setNextState(event.target.value)} required>
          <option value="">—</option>{nextStates.map((state) => <option key={state} value={state}>{t(`evidence.lifecycle.${state}` as TranslationKey)}</option>)}
        </select></label>
        <label className="k-field" style={{ flex: "1 1 16rem" }}>{t("evidence.reason")}<input className="k-input" name="reason" required maxLength={4000} /></label>
        <button className="k-btn k-btn--secondary" disabled={loading}>{t("evidence.save")}</button>
      </form> : null}

      {showStatus ? <div className="sku-admin-block">
        <h3>{t("product.listing_title")}</h3>
        <div className="k-actions">
          {storefronts.map((sf) => (
            <button key={sf.id} type="button" disabled={loading} aria-pressed={sf.enabled}
              className={sf.enabled ? "k-btn k-btn--sm k-btn--secondary sku-listing is-on" : "k-btn k-btn--sm k-btn--secondary sku-listing"}
              onClick={() => handleToggleListing(sf.id, !sf.enabled)}>
              {t(sf.enabled ? "product.listed" : "product.unlisted").replace("{store}", sf.name)}
            </button>
          ))}
        </div>
      </div> : null}

      {showAccounting ? <details className="sku-accounting-form">
        <summary>{t("accounting.add")}{accountingConnected ? null : <span className="k-badge" style={{ marginInlineStart: ".5rem" }}>{t("accounting.optional")}</span>}</summary>
        <form onSubmit={handleAddMapping} className="sku-admin-block">
          <label className="k-field">{t("accounting.company")}
            <select className="k-select" value={legalEntityId} onChange={(e) => setLegalEntityId(e.target.value)}>
              {entities.map((ent) => <option key={ent.id} value={ent.id}>{ent.legalName}</option>)}
            </select>
          </label>
          <label className="k-field">{t("accounting.item")}
            <input className="k-input k-mono" required value={accountingItemId} onChange={(e) => setAccountingItemId(e.target.value)} placeholder="1610/00004/0009" />
          </label>
          <label className="k-field" style={{ flex: "1 1 14rem" }}>{t("accounting.name")}
            <input className="k-input" required value={accountingName} onChange={(e) => setAccountingName(e.target.value)} />
          </label>
          <label className="k-field">{t("accounting.legacy")}
            <input className="k-input" value={legacyCode} onChange={(e) => setLegacyCode(e.target.value)} />
          </label>
          <label className="k-actions" style={{ flexBasis: "100%" }}><input type="checkbox" checked={confirmShared} onChange={(event) => setConfirmShared(event.target.checked)} />
            {t("correction.confirm_shared")}</label>
          <button type="submit" className="k-btn k-btn--secondary" disabled={loading}>{t("accounting.save")}</button>
        </form>
      </details> : null}
    </div>
  );
}
