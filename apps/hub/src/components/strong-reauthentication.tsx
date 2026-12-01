"use client";
import { useEffect, useRef, useState, type RefObject } from "react";
import { t } from "@khidi/i18n";
import { AuthDialog } from "./auth-dialog.tsx";
import { OfficePasswordField } from "./office-password-field.tsx";
import { runPasskey, securityRequest } from "../lib/passkey-client.ts";
import { passkeyErrorMessage } from "../lib/passkey-errors.ts";
import "./office-login-form.css";

export function StrongReauthentication({ sharedDevice, returnFocus, onCancel, onSuccess, onChooseTotpSetup }: {
  sharedDevice: boolean;
  returnFocus: RefObject<HTMLElement | null>;
  onCancel(): void;
  onSuccess(): void;
  onChooseTotpSetup?(): void;
}) {
  const attempt = useRef<AbortController | null>(null);
  const [password, setPassword] = useState(""), [code, setCode] = useState("");
  const [busy, setBusy] = useState(false), [message, setMessage] = useState("");
  useEffect(() => () => attempt.current?.abort(), []);

  function cancel() {
    attempt.current?.abort();
    onCancel();
  }

  async function confirm(passkey: boolean) {
    if (attempt.current) return;
    const controller = new AbortController();
    attempt.current = controller;
    setBusy(true);
    setMessage("");
    try {
      if (passkey) await runPasskey("reauth", { signal: controller.signal });
      else await securityRequest("password-reauth", { password, totpCode: code }, controller.signal);
      if (!controller.signal.aborted) onSuccess();
    } catch (error) {
      if (!controller.signal.aborted) {
        setMessage(passkey ? passkeyErrorMessage(error) : t("passkey.reauth_failed"));
      }
    } finally {
      attempt.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  if (onChooseTotpSetup) return <AuthDialog title={t("passkey.reauth_title")}
    description={t("passkey.reauth_setup_help")} returnFocus={returnFocus} onClose={cancel}>
    <div className="auth-dialog-actions">
      <button className="auth-primary" type="button" onClick={onChooseTotpSetup}>{t("passkey.totp_start")}</button>
      <button type="button" onClick={cancel}>{t("auth.cancel")}</button>
    </div>
  </AuthDialog>;

  return <AuthDialog title={t("passkey.reauth_title")}
    description={t(sharedDevice ? "passkey.reauth_shared_help" : "passkey.reauth_help")}
    returnFocus={returnFocus} onClose={cancel}>
    <form className="office-login security-reauth" onSubmit={event => { event.preventDefault(); void confirm(false); }}>
      <fieldset disabled={busy}>
        <OfficePasswordField value={password} onChange={setPassword} />
        <label>{t("auth.totp_code")}<input name="totpCode" type="text" inputMode="numeric" autoComplete="one-time-code"
          required pattern="[0-9]{6}" minLength={6} maxLength={6} value={code} onChange={e => setCode(e.target.value)} /></label>
        <button className="auth-primary" type="submit">{t("passkey.reauth_confirm")}</button>
        {!sharedDevice && <button className="auth-secondary" type="button" onClick={() => void confirm(true)}>{t("passkey.reauth_with_passkey")}</button>}
      </fieldset>
      {message && <p className="auth-error" role="alert">{message}</p>}
    </form>
    <button type="button" onClick={cancel}>{t("auth.cancel")}</button>
  </AuthDialog>;
}
