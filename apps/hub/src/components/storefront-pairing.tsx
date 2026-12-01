"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { t } from "@khidi/i18n";
import { createUuidV7 } from "@khidi/shared/uuid";
import type { listPendingPairings } from "@khidi/auth";
import { AuthDialog } from "./auth-dialog.tsx";
import { StrongReauthentication } from "./strong-reauthentication.tsx";

type Application = Awaited<ReturnType<typeof listPendingPairings>>[number];

export function StorefrontPairing({ stores, pending, sharedDevice }: {
  stores: { id: string; name: string; domain: string }[]; pending: Application[]; sharedDevice: boolean;
}) {
  const router = useRouter();
  const [target, setTarget] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [needsReauth, setNeedsReauth] = useState(false);
  const trigger = useRef<HTMLElement | null>(null);
  const last = useRef<{ payload: string; key: string } | null>(null);

  async function submit(command: Record<string, unknown>, submitter: HTMLElement | null) {
    trigger.current = submitter;
    const payload = JSON.stringify(command);
    if (last.current?.payload !== payload) last.current = { payload, key: createUuidV7() };
    setBusy(true); setMessage(""); setCode("");
    try {
      const response = await fetch("/api/storefront-pairings", { method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": last.current.key }, body: payload });
      const body = await response.json();
      if (!response.ok) {
        if (response.status === 428 && body.code === "RECENT_AUTH_REQUIRED") {
          setNeedsReauth(true);
          return;
        }
        const reason = body.blockedReason;
        setMessage(reason === "PAIRING_IDENTITY" ? t("pairing.identity") : reason === "PAIRING_STALE" ? t("pairing.stale")
          : reason === "PAIRING_VAT" ? t("pairing.vat")
          : body.error ?? t("scanning.error"));
        return;
      }
      last.current = null;
      if (command.action === "INVITE") {
        setCode(body.code ?? ""); setMessage(body.code ? t("pairing.expires") : t("pairing.lost_code"));
      } else {
        setMessage(command.action === "APPROVE" ? t("pairing.approved") : t("pairing.rejected"));
      }
      router.refresh();
    } catch { setMessage(t("scanning.error")); }
    finally { setBusy(false); }
  }

  return <section className="hub-panel pricing">
    <h2>{t("pairing.invite")}</h2>
    <form onSubmit={event => { event.preventDefault(); void submit({ action: "INVITE", ...(target ? { targetStorefrontId: target } : {}) }, (event.nativeEvent as SubmitEvent).submitter); }}>
      <fieldset disabled={busy}><label>{t("pairing.store")} <select value={target} onChange={e => { setTarget(e.target.value); setCode(""); setMessage(""); }}>
        <option value="">{t("pairing.new")}</option>
        {stores.map(s => <option key={s.id} value={s.id}>{t("pairing.reconnect")} · {s.name} ({s.domain})</option>)}
      </select></label> <button>{t("pairing.invite")}</button></fieldset>
    </form>
    {code && <p>{t("pairing.code")} <strong><code>{code}</code></strong></p>}
    <p role="status">{message}</p>
    {needsReauth && <AuthDialog title={t("ui.storefronts")} description={t("pairing.reauth")}
      returnFocus={trigger} onClose={() => setNeedsReauth(false)}>
      <StrongReauthentication sharedDevice={sharedDevice} onSuccess={() => {
        setNeedsReauth(false);
        setMessage(t("passkey.reauth_done"));
      }} />
      <button type="button" onClick={() => setNeedsReauth(false)}>{t("auth.cancel")}</button>
    </AuthDialog>}
    <h2>{t("pairing.pending")}</h2>
    <button type="button" onClick={() => router.refresh()}>{t("pairing.refresh")}</button>
    {!pending.length && <p>{t("pairing.empty")}</p>}
    {pending.map(({ id, manifest, existingSeller, existingVat, targetStorefrontId }) => manifest && <form key={id} onSubmit={e => {
      e.preventDefault();
      const vat = new FormData(e.currentTarget).get("vat");
      void submit({ action: "APPROVE", id, ...(vat ? { pricesIncludeVat: vat === "yes" } : {}) }, (e.nativeEvent as SubmitEvent).submitter);
    }}><fieldset disabled={busy}>
      <legend>{manifest.name} · {manifest.domain}</legend>
      {targetStorefrontId && <p>{t("pairing.reconnect")} · {stores.find(s => s.id === targetStorefrontId)?.domain}</p>}
      <p>{t("pairing.seller")} · {manifest.seller.name} ({manifest.seller.taxId})</p>
      <p>{t("pairing.media")} · {manifest.mediaBaseUrl}</p>
      {existingSeller ? <p>{t("pairing.existing")} · {existingSeller} · {t(existingVat ? "pairing.vat_in" : "pairing.vat_out")}</p>
        : <><p>{t("pairing.new_seller")}</p><label>{t("pairing.vat")} <select required defaultValue="" name="vat">
          <option value="" disabled>{t("pairing.choose")}</option><option value="yes">{t("pairing.vat_in")}</option>
          <option value="no">{t("pairing.vat_out")}</option></select></label></>}
      <button>{t("pairing.approve")}</button> <button type="button" onClick={e => void submit({ action: "REJECT", id }, e.currentTarget)}>{t("pairing.reject")}</button>
    </fieldset></form>)}
  </section>;
}
