"use client";

import { useRef, useState } from "react";
import { t } from "@khidi/i18n";
import { emptyFacts, factsInput, type FitDecision, type FitRow } from "@khidi/catalog-review/fitment-fields";
import "./fitment.css";

type View = "auto" | "pending" | "follow" | "finished" | "all";
const views: View[] = ["auto", "pending", "follow", "finished", "all"];
const closed = (r: FitRow) => ["confirmed", "unneeded", "outside"].includes(r.state);
const automatic = (r: FitRow) => r.state === "pending" && r.group !== "fill";
function inView(row: FitRow, view: View) {
  if (view === "all") return true;
  if (view === "follow") return row.state === "partial" || row.state === "deferred";
  if (view === "finished") return closed(row);
  return view === "auto" ? automatic(row) : row.state === "pending" && !automatic(row);
}
function initialView(rows: FitRow[]): View {
  return views.find((v) => rows.some((r) => inView(r, v))) ?? "all";
}
function proposed(row: FitRow): FitDecision {
  let state: FitDecision["state"] = "confirmed";
  if (row.group === "unneeded" || row.group === "outside") state = row.group;
  else if (row.kind === "model" && row.note && (!row.facts.engine || !row.facts.tire || !row.facts.axle))
    state = "partial";
  return { sku: row.sku, version: row.version, state, facts: row.facts };
}
const selectable = (r: FitRow) =>
  automatic(r) &&
  !r.suggestedTargets.length &&
  (r.group === "outside" ||
    r.group === "unneeded" ||
    Boolean(r.facts.engine || r.facts.tire || r.facts.axle));
type Save = (decisions: FitDecision[]) => Promise<void>;

function Editor({
  row,
  models,
  save,
  close,
  busy,
}: {
  row: FitRow;
  models: FitRow[];
  save: Save;
  close: () => void;
  busy: boolean;
}) {
  const [facts, setFacts] = useState(row.facts);
  const [search, setSearch] = useState("");
  const [invalid, setInvalid] = useState(false);
  const update = (key: "engine" | "tire" | "axle", value: string) =>
    setFacts({ ...facts, [key]: value || null });
  const submit = (state: FitDecision["state"]) => {
    const active = state === "confirmed" || state === "partial";
    const input = factsInput.safeParse(active || state === "deferred" ? facts : emptyFacts());
    if (!input.success || (active && !facts.engine && !facts.tire && !facts.axle && !facts.targets.length)) {
      setInvalid(true);
      return;
    }
    void save([{ sku: row.sku, version: row.version, state, facts: input.data }]);
  };
  const matches = models.filter((m) =>
    [m.name, m.code].some((x) => x.toLowerCase().includes(search.trim().toLowerCase())),
  );
  const choices = matches.filter(
    (m) => search.trim() || facts.targets.includes(m.sku) || row.suggestedTargets.includes(m.sku),
  );
  return (
    <fieldset className="fit-editor" disabled={busy}>
      <legend>{row.name}</legend>
      <div className="fit-fields">
        <label>
          {t("fit.engine")}
          <input
            value={facts.engine ?? ""}
            placeholder="170F"
            maxLength={32}
            onChange={(e) => update("engine", e.target.value)}
          />
        </label>
        <label>
          {t("fit.tire")}
          <input
            value={facts.tire ?? ""}
            placeholder="5.00-12"
            maxLength={32}
            onChange={(e) => update("tire", e.target.value)}
          />
        </label>
        <label>
          {t("fit.axle")}
          <select value={facts.axle ?? ""} onChange={(e) => update("axle", e.target.value)}>
            <option value="">{t("fit.unknown")}</option>
            <option>{t("fit.thick")}</option>
            <option>{t("fit.thin")}</option>
          </select>
        </label>
      </div>
      {row.kind === "part" && (
        <div className="fit-targets">
          <strong>{t("fit.targets")}</strong>
          <p>{t("fit.targetHelp")}</p>
          <input
            aria-label={t("fit.modelSearch")}
            placeholder={t("fit.modelSearch")}
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div className="fit-choices">
            {choices.map((m) => (
              <label key={m.sku}>
                <input
                  type="checkbox"
                  checked={facts.targets.includes(m.sku)}
                  onChange={(e) =>
                    setFacts({
                      ...facts,
                      targets: e.target.checked
                        ? [...facts.targets, m.sku]
                        : facts.targets.filter((id) => id !== m.sku),
                    })
                  }
                />
                {m.name} · {m.code}
                {row.suggestedTargets.includes(m.sku) && <small>{t("fit.proposal")}</small>}
              </label>
            ))}
          </div>
        </div>
      )}
      {invalid && <p role="alert">{t("fit.invalid")}</p>}
      <div className="fit-actions">
        <button type="button" className="fit-primary" onClick={() => submit("confirmed")}>
          {t(
            facts.targets.length
              ? "fit.confirmTargets"
              : facts.tire && !facts.engine && !facts.axle
                ? "fit.confirmSize"
                : "fit.confirmFacts",
          )}
        </button>
        <button type="button" onClick={() => submit("partial")}>
          {t("fit.savePartial")}
        </button>
        <button type="button" onClick={() => submit("deferred")}>
          {t("fit.defer")}
        </button>
        {row.kind === "part" && (
          <>
            <button type="button" onClick={() => submit("unneeded")}>
              {t("fit.unneeded")}
            </button>
            <button type="button" onClick={() => submit("outside")}>
              {t("fit.outside")}
            </button>
          </>
        )}
        <button type="button" onClick={close}>
          {t("fit.cancel")}
        </button>
      </div>
    </fieldset>
  );
}

export function FitmentWorkspace({
  initial,
  initialKind,
}: {
  initial: FitRow[];
  initialKind?: FitRow["kind"];
}) {
  const [rows, setRows] = useState(initial);
  const startKind =
    initialKind ?? (initial.some((r) => r.kind === "model" && r.state === "pending") ? "model" : "part");
  const [kind, setKind] = useState<FitRow["kind"]>(startKind);
  const [view, setView] = useState<View>(() => initialView(initial.filter((r) => r.kind === startKind)));
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(
    () => new Set(initial.filter((r) => selectable(r) && !r.note).map((r) => r.sku)),
  );
  const [editing, setEditing] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [conflict, setConflict] = useState(false);
  const retry = useRef({ payload: "", key: "" });
  const pane = rows.filter((r) => r.kind === kind);
  const models = rows.filter((r) => r.kind === "model");
  const visible = pane.filter(
    (r) =>
      inView(r, view) &&
      [r.name, r.code, r.external].some((x) => x.toLowerCase().includes(query.trim().toLowerCase())),
  );
  if (view === "auto") visible.sort((a, b) => Number(Boolean(a.note)) - Number(Boolean(b.note)));
  const batch = visible.filter((r) => selectable(r) && selected.has(r.sku));
  function switchPane(k: FitRow["kind"]) {
    const url = new URL(window.location.href);
    url.searchParams.set("tab", k);
    window.history.replaceState(null, "", url);
    setKind(k);
    setView(initialView(rows.filter((r) => r.kind === k)));
    setEditing("");
    setQuery("");
  }
  async function save(decisions: FitDecision[]) {
    if (!decisions.length || busy) return;
    setBusy(true);
    setMessage("");
    setConflict(false);
    const payload = JSON.stringify({ decisions });
    if (retry.current.payload !== payload) retry.current = { payload, key: crypto.randomUUID() };
    try {
      const response = await fetch("/api/catalog-review/fitment", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": retry.current.key },
        body: payload,
      });
      if (!response.ok) {
        setConflict(response.status === 409);
        setMessage(
          t(response.status === 409 ? "fit.conflict" : response.status === 400 ? "fit.invalid" : "fit.error"),
        );
        return;
      }
      const changes = new Map(decisions.map((d) => [d.sku, d]));
      const updated = rows.map((r) => {
        const d = changes.get(r.sku);
        return d ? { ...r, state: d.state, facts: d.facts, version: d.version + 1 } : r;
      });
      setRows(updated);
      setSelected((prev) => new Set([...prev].filter((id) => !changes.has(id))));
      setEditing("");
      setMessage(t("fit.saved") + " · " + decisions.length);
      retry.current = { payload: "", key: "" };
      if (!updated.some((r) => r.kind === kind && inView(r, view)))
        setView(initialView(updated.filter((r) => r.kind === kind)));
    } catch {
      setMessage(t("fit.error"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="fit-work">
      <header>
        <h1>{t("fit.title")}</h1>
        <div className="fit-tabs">
          {(["model", "part"] as const).map((k) => (
            <button
              type="button"
              disabled={busy}
              aria-pressed={kind === k}
              key={k}
              onClick={() => switchPane(k)}
            >
              {t(`fit.${k}`)} · {rows.filter((r) => r.kind === k).length}
            </button>
          ))}
        </div>
      </header>
      <div className="fit-progress">
        <span>
          {t("fit.progress")}{" "}
          <b>
            {pane.filter(closed).length} / {pane.length}
          </b>
        </span>
        <button type="button" disabled={busy} onClick={() => switchPane(kind === "model" ? "part" : "model")}>
          {t(kind === "model" ? "fit.next" : "fit.back")} →
        </button>
      </div>
      <div className="fit-filters">
        <label>
          {t("fit.filter")}
          <select
            value={view}
            disabled={busy}
            onChange={(e) => {
              setView(e.target.value as View);
              setEditing("");
            }}
          >
            {views.map((v) => (
              <option key={v} value={v}>
                {t(`fit.${v}`)} · {pane.filter((r) => inView(r, v)).length}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("fit.search")}
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
      </div>
      {view === "auto" && visible.length > 0 && (
        <div className="fit-bulk">
          <p>{t("fit.bulkHelp")}</p>
          <button
            type="button"
            className="fit-primary"
            disabled={busy || !batch.length}
            onClick={() => void save(batch.map(proposed))}
          >
            {t(busy ? "fit.saving" : "fit.bulk")} · {batch.length}
          </button>
        </div>
      )}
      <div role="status">
        {message}{" "}
        {conflict && (
          <button type="button" onClick={() => location.reload()}>
            {t("fit.reload")}
          </button>
        )}
      </div>
      {!visible.length && <p>{t("fit.empty")}</p>}
      <ul className="fit-rows">
        {visible.map((r) => (
          <li key={r.sku}>
            <div className="fit-row">
              {view === "auto" && (
                <input
                  type="checkbox"
                  aria-label={t("fit.choose") + " " + r.name + " " + r.code}
                  disabled={busy || !selectable(r)}
                  checked={selected.has(r.sku) && selectable(r)}
                  onChange={(e) => {
                    const next = new Set(selected);
                    if (e.target.checked) next.add(r.sku);
                    else next.delete(r.sku);
                    setSelected(next);
                  }}
                />
              )}
              <div className="fit-name">
                <strong>{r.name}</strong>
                <small>
                  {r.code} ·{" "}
                  {r.state === "pending"
                    ? t(
                        r.group === "auto"
                          ? "fit.proposal"
                          : r.group === "fill"
                            ? "fit.pending"
                            : `fit.${r.group}`,
                      )
                    : t(`fit.${r.state}`)}
                </small>
              </div>
              <div className="fit-values">
                {(["engine", "tire", "axle"] as const).map(
                  (k) =>
                    r.facts[k] && (
                      <span key={k}>
                        <small>{t(`fit.${k}`)}</small>
                        {r.facts[k]}
                      </span>
                    ),
                )}
              </div>
              <button
                type="button"
                disabled={busy}
                aria-expanded={editing === r.sku}
                onClick={() => setEditing(editing === r.sku ? "" : r.sku)}
              >
                {t(editing === r.sku ? "fit.cancel" : "fit.edit")}
              </button>
            </div>
            {r.note && <p className="fit-note">{r.note}</p>}
            {editing === r.sku && (
              <Editor row={r} models={models} save={save} close={() => setEditing("")} busy={busy} />
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
