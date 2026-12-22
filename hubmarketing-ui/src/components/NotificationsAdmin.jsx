// Administration > Notifications : message écrit par un administrateur, envoyé aux téléphones et postes
// qui ont activé les notifications. Serveur : server/modules/push/broadcast.js (/api/notifications).
import { useCallback, useEffect, useMemo, useState } from "react";
import { ADM, AdmBtn, AdmCard, AdmCheck, AdmDialog, AdmField, AdmNotice, AdmPill, admInput } from "../AdminUI.jsx";

const muted = { margin: 0, fontSize: 13.9, color: ADM.muted };
const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;
const fmtDate = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("fr-FR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
};
const devicesOf = (p) => p.phones + p.computers;
const deviceLabel = (p) => [
  p.phones ? plural(p.phones, "téléphone", "téléphones") : "",
  p.computers ? plural(p.computers, "ordinateur", "ordinateurs") : "",
].filter(Boolean).join(" · ") || "Non abonné";

export default function NotificationsAdmin({ apiBase }) {
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [form, setForm] = useState({ title: "", body: "", page: "portal" });
  const [target, setTarget] = useState({ kind: "all", roles: [], users: [] });
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);

  const request = useCallback(async (path = "", options = {}) => {
    const r = await fetch(`${apiBase}/notifications${path}`, { credentials: "include", cache: "no-store", headers: { "Content-Type": "application/json" }, ...options });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j?.ok) throw new Error(j?.error || j?.message || `Erreur ${r.status}`);
    return j;
  }, [apiBase]);
  const load = useCallback(async () => {
    try { const next = await request(); setData(next); setLoadError(""); } catch (e) { setLoadError(e?.message || "Chargement impossible."); }
  }, [request]);
  useEffect(() => { load(); }, [load]);

  const people = useMemo(() => data?.people || [], [data]);
  const chosen = useMemo(() => people.filter((p) => target.kind === "all"
    || (target.kind === "roles" ? target.roles.includes(p.role) : target.users.includes(p.username))), [people, target]);
  const reachable = chosen.filter((p) => devicesOf(p) > 0);
  const missing = chosen.filter((p) => !devicesOf(p));
  const deviceCount = reachable.reduce((n, p) => n + devicesOf(p), 0);
  const limits = data?.limits || { title: 80, body: 300 };
  const pages = data?.pages || [];
  const pageLabel = pages.find((p) => p.key === form.page)?.label || "";
  const ready = !!form.title.trim() && !!form.body.trim() && reachable.length > 0 && !sending;

  const toggle = (key, id, on) => setTarget((t) => ({ ...t, [key]: on ? [...t[key], id] : t[key].filter((v) => v !== id) }));
  const edit = (patch) => { setForm((f) => ({ ...f, ...patch })); setError(""); setResult(null); };

  const send = async () => {
    setConfirming(false);
    setSending(true);
    setError("");
    setResult(null);
    try {
      const j = await request("/send", { method: "POST", body: JSON.stringify({ ...form, target: { kind: target.kind, values: target[target.kind] || [] } }) });
      setResult(j.result);
      setForm((f) => ({ ...f, title: "", body: "" }));
    } catch (e) {
      // Réponse perdue en route : le message est peut-être parti, l'historique le dira.
      setError(e instanceof TypeError ? "Réponse du serveur perdue. Vérifiez l’historique avant de renvoyer." : (e?.message || "Envoi impossible."));
    } finally {
      setSending(false);
      load();
    }
  };

  if (!data) return loadError
    ? <AdmNotice title="Notifications indisponibles" text={loadError} action={<AdmBtn onClick={load}>Réessayer</AdmBtn>} />
    : <p style={muted}>Chargement…</p>;

  const counter = (key) => <span style={{ fontWeight: 400, color: ADM.muted }}> ({form[key].length}/{limits[key]})</span>;
  return (
    <div style={{ display: "grid", gap: 16 }}>
      <div style={{ display: "grid", gap: 16, gridTemplateColumns: "repeat(auto-fit,minmax(min(100%,300px),1fr))", alignItems: "start" }}>
        <AdmCard title="Message">
          <div style={{ display: "grid", gap: 13 }}>
            <AdmField label={<>Titre{counter("title")}</>}>
              <input value={form.title} maxLength={limits.title} onChange={(e) => edit({ title: e.target.value })} placeholder="Ex. Réunion d’équipe" style={admInput} />
            </AdmField>
            <AdmField label={<>Message{counter("body")}</>}>
              <textarea rows={4} value={form.body} maxLength={limits.body} onChange={(e) => edit({ body: e.target.value })} placeholder="Ex. Rendez-vous à 8 h au showroom." style={{ ...admInput, resize: "vertical", lineHeight: 1.45 }} />
            </AdmField>
            <AdmField label="Page ouverte en touchant la notification">
              <select value={form.page} onChange={(e) => edit({ page: e.target.value })} style={admInput}>
                {pages.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
              </select>
            </AdmField>
            <div>
              <p style={{ ...muted, marginBottom: 6 }}>Aperçu</p>
              <div style={{ display: "flex", gap: 11, padding: 13, borderRadius: 16, background: "#ECE9EE", color: "#1d1b20" }}>
                <span aria-hidden="true" style={{ flex: "none", display: "grid", placeItems: "center", width: 34, height: 34, borderRadius: "50%", background: "#231F20", color: "#fff", fontWeight: 800 }}>H.</span>
                <div style={{ minWidth: 0, overflowWrap: "anywhere", fontSize: 14, lineHeight: 1.4 }}>
                  <strong style={{ display: "block" }}>{form.title.trim() || "Titre"}</strong>
                  <span style={{ whiteSpace: "pre-wrap" }}>{form.body.trim() || "Votre message"}</span>
                </div>
              </div>
            </div>
          </div>
        </AdmCard>

        <AdmCard title="Destinataires" right={<AdmBtn onClick={load}>Actualiser</AdmBtn>}>
          <div style={{ display: "grid", gap: 13 }}>
            <AdmField label="Envoyer à">
              <select value={target.kind} onChange={(e) => { setTarget((t) => ({ ...t, kind: e.target.value })); setResult(null); }} style={admInput}>
                <option value="all">Tout le monde</option>
                <option value="roles">Un ou plusieurs rôles</option>
                <option value="users">Certaines personnes</option>
              </select>
            </AdmField>
            {target.kind === "roles" && data.roles.map((r) => (
              <AdmCheck key={r.id} checked={target.roles.includes(r.id)} onChange={(on) => toggle("roles", r.id, on)} label={r.label} hint={plural(people.filter((p) => p.role === r.id).length, "personne", "personnes")} />
            ))}
            {target.kind === "users" && people.map((p) => (
              <AdmCheck key={p.username} checked={target.users.includes(p.username)} disabled={!devicesOf(p)} onChange={(on) => toggle("users", p.username, on)} label={p.displayName} hint={`${p.roleLabel} · ${deviceLabel(p)}`} />
            ))}
            <div role="status" style={{ borderTop: `1px solid ${ADM.line}`, paddingTop: 12, display: "grid", gap: 6 }}>
              <strong style={{ fontSize: 15 }}>{plural(reachable.length, "personne prévenue", "personnes prévenues")} · {plural(deviceCount, "appareil", "appareils")}</strong>
              {missing.length > 0 && <p style={{ ...muted, color: ADM.amber }}>Ne recevront rien (notifications non activées) : {missing.map((p) => p.displayName).join(", ")}.</p>}
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <AdmBtn kind="primary" disabled={!ready} onClick={() => { setError(""); setConfirming(true); }}>{sending ? "Envoi…" : "Envoyer la notification"}</AdmBtn>
            </div>
          </div>
        </AdmCard>
      </div>

      <div role="alert">
        {!!error && <AdmNotice title="Notification non confirmée" text={error} />}
        {!!result && (
          <AdmCard title={result.devices ? "Notification envoyée" : "Aucun appareil n’a accepté la notification"} tone={result.devices ? undefined : "red"}>
            {result.devices > 0 && <p style={{ ...muted, color: ADM.green }}>{plural(result.devices, "appareil", "appareils")} · {result.reached.join(", ")}</p>}
            {result.failed.length > 0 && <p style={{ ...muted, color: ADM.red, marginTop: 4 }}>Échec pour : {result.failed.join(", ")}. Ces personnes doivent réactiver les notifications.</p>}
          </AdmCard>
        )}
      </div>

      <AdmCard title="Qui est abonné ?" sub="Installer l’appli ne suffit pas : chaque personne ouvre le portail ou House Store sur son téléphone, se connecte, puis accepte les notifications. Sur iPhone, ajouter d’abord l’appli à l’écran d’accueil.">
        <ul style={{ listStyle: "none", margin: "8px 0 0", padding: 0 }}>
          {people.map((p) => (
            <li key={p.username} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap", padding: "9px 0", borderTop: `1px solid ${ADM.line}` }}>
              <span style={{ fontSize: 14.5 }}>{p.displayName} <span style={{ color: ADM.muted }}>· {p.roleLabel}</span></span>
              <AdmPill tone={devicesOf(p) ? "ok" : "neutral"}>{deviceLabel(p)}</AdmPill>
            </li>
          ))}
        </ul>
      </AdmCard>

      <AdmCard title="Historique">
        {!data.history.length ? <p style={muted}>Aucune notification envoyée.</p> : (
          <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
            {data.history.map((h) => (
              <li key={h.id} style={{ padding: "11px 0", borderTop: `1px solid ${ADM.line}`, overflowWrap: "anywhere" }}>
                <strong style={{ fontSize: 15 }}>{h.title}</strong>
                <p style={{ margin: "2px 0 4px", fontSize: 14.5, whiteSpace: "pre-wrap" }}>{h.body}</p>
                <p style={muted}>{fmtDate(h.at)} · par {h.by} · à {h.target} · {plural(h.devices, "appareil", "appareils")}{h.failed?.length ? ` · échec : ${h.failed.join(", ")}` : ""}</p>
              </li>
            ))}
          </ul>
        )}
      </AdmCard>

      <AdmDialog open={confirming} title="Envoyer cette notification ?" onClose={() => setConfirming(false)}>
        <div style={{ overflowWrap: "anywhere" }}>
          <strong>{form.title.trim()}</strong>
          <p style={{ margin: "3px 0 12px", fontSize: 14.5, whiteSpace: "pre-wrap" }}>{form.body.trim()}</p>
          <p style={muted}>Pour {reachable.map((p) => p.displayName).join(", ")} ({plural(deviceCount, "appareil", "appareils")}). Ouvre : {pageLabel}. Une notification envoyée ne peut pas être rappelée.</p>
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16 }}>
          <AdmBtn onClick={() => setConfirming(false)}>Annuler</AdmBtn>
          <AdmBtn kind="primary" onClick={send}>Envoyer</AdmBtn>
        </div>
      </AdmDialog>
    </div>
  );
}
