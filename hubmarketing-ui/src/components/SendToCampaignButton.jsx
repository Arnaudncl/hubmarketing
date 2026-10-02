import { useEffect, useMemo, useState } from "react";

// Envoi de la sélection du catalogue vers une campagne de la page autonome /campagnes.
// Les produits arrivent sans remise : les remises se décident ensuite dans la page Campagnes.

const STATUS_LABEL = { draft: "Brouillon", validated: "Validée", published: "Publiée", done: "Terminée" };
const frDate = (s) => (s ? s.split("-").reverse().join("/") : "");
const todayYmd = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

// Une ligne du catalogue peut regrouper plusieurs références Sage (déclinaisons).
function sageRefsOf(row) {
  const variants = String(row?.variantRefs || "").split(/\s+/).map((r) => r.trim().toUpperCase()).filter(Boolean);
  if (variants.length) return variants;
  const ref = String(row?.displayRef || row?.ref || "").trim().toUpperCase();
  return ref ? [ref] : [];
}

export default function SendToCampaignButton({ rows = [], apiBase = "/api", T }) {
  const [open, setOpen] = useState(false);
  const [campaigns, setCampaigns] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [choice, setChoice] = useState("");
  const [newName, setNewName] = useState("");
  const [newStart, setNewStart] = useState(todayYmd());
  const [newEnd, setNewEnd] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);
  // Les campagnes exigent une connexion Windows avec mot de passe (droits par utilisateur).
  const [needLogin, setNeedLogin] = useState(false);
  const [login, setLogin] = useState({ username: "", password: "" });
  const [reloadKey, setReloadKey] = useState(0);

  const items = useMemo(() => {
    const seen = new Set();
    const out = [];
    rows.forEach((row) => {
      sageRefsOf(row).forEach((ref) => {
        if (seen.has(ref)) return;
        seen.add(ref);
        out.push({ ref, name: String(row?.sageDesignation || row?.name || ref), productId: String(row?.id || "") });
      });
    });
    return out;
  }, [rows]);

  const pageBase = String(apiBase || "/api").replace(/\/api\/?$/, "");

  useEffect(() => {
    if (!open) return;
    setLoadError(""); setError(""); setResult(null); setCampaigns(null); setNeedLogin(false);
    fetch(`${apiBase}/campaigns`, { credentials: "include" })
      .then(async (r) => {
        const json = await r.json().catch(() => ({}));
        if (r.status === 401) { setNeedLogin(true); setCampaigns([]); return; }
        if (!r.ok) throw new Error(json?.error || json?.message || `Erreur ${r.status}`);
        const today = todayYmd();
        const list = (json.campaigns || [])
          .filter((c) => c.endDate >= today && !(c.promotions || []).some((p) => p.created))
          .sort((a, b) => a.startDate.localeCompare(b.startDate));
        setCampaigns(list);
        setChoice(list[0]?.id || "new");
      })
      .catch((e) => { setCampaigns([]); setChoice("new"); setLoadError(e.message); });
  }, [open, apiBase, reloadKey]);

  const doLogin = async () => {
    setError("");
    if (!login.username.trim() || !login.password) { setError("Saisissez votre identifiant et votre mot de passe Windows."); return; }
    setBusy(true);
    try {
      // Compte House Insight d'abord ; si c'est un compte Windows, connexion Windows.
      const post = (path) => fetch(`${apiBase}${path}`, {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: login.username.trim(), password: login.password }),
      }).then(async (res) => ({ res, json: await res.json().catch(() => ({})) }));
      let { res, json } = await post("/campaigns/auth/login");
      if (res.status === 404 && json?.code === "NOT_LOCAL_ACCOUNT") ({ res, json } = await post("/system/auth/login"));
      if (!res.ok || json?.ok === false) throw new Error(json?.error || json?.message || "Connexion refusée.");
      setLogin((l) => ({ ...l, password: "" }));
      setReloadKey((k) => k + 1);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const send = async () => {
    setError("");
    if (!items.length) { setError("Aucune référence Sage dans la sélection."); return; }
    if (choice === "new") {
      if (!newName.trim()) { setError("Donnez un nom à la campagne."); return; }
      if (!newStart || !newEnd) { setError("Renseignez les dates de début et de fin."); return; }
      if (newEnd < newStart) { setError("La date de fin doit être après la date de début."); return; }
    }
    setBusy(true);
    try {
      let campaignId = choice;
      if (choice === "new") {
        const r = await fetch(`${apiBase}/campaigns`, {
          method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: newName.trim(), startDate: newStart, endDate: newEnd, status: "draft", notes: "", items: [] }),
        });
        const json = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(json?.error || `Erreur ${r.status}`);
        campaignId = json.campaign.id;
      }
      const r = await fetch(`${apiBase}/campaigns/${encodeURIComponent(campaignId)}/items/add`, {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items }),
      });
      const json = await r.json().catch(() => ({}));
      if (r.status === 401) { setNeedLogin(true); return; }
      if (!r.ok) throw new Error(json?.error || `Erreur ${r.status}`);
      setResult({ campaign: json.campaign, added: json.added, already: json.alreadyPresent });
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const openCampaignPage = (id) => {
    window.open(`${pageBase}/campagnes?campaign=${encodeURIComponent(id)}&tab=decision`, "_blank", "noopener");
  };

  const btn = { height: 30, padding: "0 12px", borderRadius: 8, fontSize: 12, fontWeight: 600, cursor: "pointer" };
  const field = { height: 34, borderRadius: 8, border: `1px solid ${T.border}`, padding: "0 10px", fontSize: 13, width: "100%", boxSizing: "border-box" };

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        disabled={!items.length}
        title={items.length ? "Ajouter la sélection à une campagne marketing" : "Aucune référence Sage dans la sélection"}
        style={{ ...btn, border: `1px solid ${T.primary}`, background: T.surface, color: T.primary, opacity: items.length ? 1 : 0.55 }}
      >
        Envoyer vers une campagne ({items.length})
      </button>
      {open && (
        <div
          role="dialog" aria-modal="true" aria-label="Envoyer vers une campagne"
          onClick={(e) => { if (e.target === e.currentTarget && !busy) setOpen(false); }}
          style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,.45)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}
        >
          <div style={{ background: T.surface, borderRadius: 14, width: "min(480px, 100%)", padding: 20, display: "grid", gap: 12, boxShadow: "0 25px 60px rgba(15,23,42,.25)" }}>
            <strong style={{ fontSize: 16, color: T.textPrimary }}>Envoyer vers une campagne marketing</strong>
            {needLogin && !result ? (
              <>
                <span style={{ fontSize: 12.5, color: T.textSecondary }}>Connectez-vous avec votre compte House Insight ou Windows pour accéder aux campagnes.</span>
                <input value={login.username} onChange={(e) => { setLogin({ ...login, username: e.target.value }); setError(""); }} placeholder="Identifiant (prenom.nom)" autoComplete="username" style={field} aria-label="Identifiant Windows" />
                <input type="password" value={login.password} onChange={(e) => { setLogin({ ...login, password: e.target.value }); setError(""); }} onKeyDown={(e) => { if (e.key === "Enter") doLogin(); }} placeholder="Mot de passe" autoComplete="current-password" style={field} aria-label="Mot de passe Windows" />
                {error && <span role="alert" style={{ fontSize: 12.5, color: T.danger }}>{error}</span>}
                <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                  <button onClick={() => setOpen(false)} disabled={busy} style={{ ...btn, border: `1px solid ${T.border}`, background: T.surface, color: T.textPrimary }}>Annuler</button>
                  <button onClick={doLogin} disabled={busy} style={{ ...btn, border: "none", background: T.primary, color: "#fff", opacity: busy ? 0.6 : 1 }}>{busy ? "Connexion…" : "Se connecter"}</button>
                </div>
              </>
            ) : result ? (
              <>
                <div role="status" style={{ fontSize: 13, color: T.success, background: T.successSoft, borderRadius: 8, padding: 10 }}>
                  {result.added} référence{result.added > 1 ? "s" : ""} ajoutée{result.added > 1 ? "s" : ""} à « {result.campaign.name} »
                  {result.already > 0 ? ` · ${result.already} déjà présente${result.already > 1 ? "s" : ""}` : ""}.
                </div>
                <span style={{ fontSize: 12, color: T.textSecondary }}>Les remises se fixent dans la page Campagnes, étape « Remises &amp; promotions ».</span>
                <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                  <button onClick={() => setOpen(false)} style={{ ...btn, border: `1px solid ${T.border}`, background: T.surface, color: T.textPrimary }}>Fermer</button>
                  <button onClick={() => openCampaignPage(result.campaign.id)} style={{ ...btn, border: "none", background: T.primary, color: "#fff" }}>Ouvrir la campagne</button>
                </div>
              </>
            ) : (
              <>
                <span style={{ fontSize: 12.5, color: T.textSecondary }}>
                  {items.length} référence{items.length > 1 ? "s" : ""} Sage ({rows.length} ligne{rows.length > 1 ? "s" : ""} sélectionnée{rows.length > 1 ? "s" : ""}), ajoutées sans remise.
                </span>
                {campaigns === null ? (
                  <span style={{ fontSize: 13, color: T.textSecondary }}>Chargement des campagnes…</span>
                ) : (
                  <label style={{ display: "grid", gap: 4, fontSize: 12, fontWeight: 600, color: T.textSecondary }}>
                    Campagne
                    <select value={choice} onChange={(e) => { setChoice(e.target.value); setError(""); }} style={field}>
                      {campaigns.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} · {frDate(c.startDate)} → {frDate(c.endDate)} · {STATUS_LABEL[c.status] || c.status} · {(c.items || []).length} produit(s)
                        </option>
                      ))}
                      <option value="new">+ Nouvelle campagne…</option>
                    </select>
                  </label>
                )}
                {loadError && <span style={{ fontSize: 12, color: T.danger }}>Campagnes indisponibles : {loadError}</span>}
                {choice === "new" && (
                  <div style={{ display: "grid", gap: 8 }}>
                    <input value={newName} onChange={(e) => { setNewName(e.target.value); setError(""); }} placeholder="Nom de la campagne" maxLength={160} style={field} aria-label="Nom de la nouvelle campagne" />
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                      <input type="date" value={newStart} onChange={(e) => { setNewStart(e.target.value); setError(""); }} style={field} aria-label="Date de début" />
                      <input type="date" value={newEnd} onChange={(e) => { setNewEnd(e.target.value); setError(""); }} style={field} aria-label="Date de fin" />
                    </div>
                  </div>
                )}
                {error && <span role="alert" style={{ fontSize: 12.5, color: T.danger }}>{error}</span>}
                <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                  <button onClick={() => setOpen(false)} disabled={busy} style={{ ...btn, border: `1px solid ${T.border}`, background: T.surface, color: T.textPrimary }}>Annuler</button>
                  <button onClick={send} disabled={busy || campaigns === null} style={{ ...btn, border: "none", background: T.primary, color: "#fff", opacity: busy ? 0.6 : 1 }}>
                    {busy ? "Envoi…" : "Envoyer"}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
