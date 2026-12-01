"use client";
import { useRef, useState, type FormEvent } from "react";
import { t } from "@khidi/i18n";
import { adminSetupSender } from "../lib/admin-setup-client.ts";
import { StrongReauthentication } from "./strong-reauthentication.tsx";

type Row = { userId: string; name: string; role: string; entityId: string; entity: string; granted: boolean; recipient: boolean };

export function ReportAccess({ rows, sharedDevice }: { rows: Row[]; sharedDevice: boolean }) {
  const [message, setMessage] = useState(""), [busy, setBusy] = useState(false), [reauth, setReauth] = useState(false);
  const trigger = useRef<HTMLElement | null>(null);
  const sender = useRef<ReturnType<typeof adminSetupSender> | null>(null);

  async function save(event: FormEvent<HTMLFormElement>, row: Row) {
    event.preventDefault();
    if (busy) return;
    trigger.current = (event.nativeEvent as SubmitEvent).submitter;
    const data = new FormData(event.currentTarget);
    setMessage(""); setBusy(true);
    try {
      sender.current ??= adminSetupSender("/api/reports");
      const { response, body } = await sender.current({
        userId: row.userId, entityId: row.entityId, granted: data.has("granted"), recipient: data.has("recipient")
      });
      if (response.status === 428 && body.code === "RECENT_AUTH_REQUIRED") {
        setReauth(true);
        return;
      }
      if (!response.ok) throw new Error();
      setMessage(t("reports.saved"));
      location.reload();
    } catch { setMessage(t("reports.failed")); }
    finally { setBusy(false); }
  }

  return <details><summary>{t("reports.access")}</summary><p>{t("reports.access_hint")}</p>
    {rows.map(row => <form key={row.userId + row.entityId} onSubmit={event => void save(event, row)}>
      <strong>{row.name} · {row.entity}</strong>{" "}
      <label><input type="checkbox" name="granted" defaultChecked={row.granted} />{t("reports.granted")}</label>{" "}
      <label><input type="checkbox" name="recipient" defaultChecked={row.recipient} />{t("reports.recipient")}</label>{" "}
      <button disabled={busy}>{t("reports.save")}</button>
    </form>)}
    {reauth && <StrongReauthentication sharedDevice={sharedDevice} returnFocus={trigger}
      onCancel={() => setReauth(false)} onSuccess={() => { setReauth(false); setMessage(t("passkey.reauth_done")); }} />}
    <p role="status">{message}</p>
  </details>;
}
