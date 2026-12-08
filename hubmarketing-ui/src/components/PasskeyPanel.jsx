import { useCallback, useEffect, useState } from "react";
import {
  enrollPasskey, listPasskeys, deletePasskey, forgetEnrolled, enrolledUser,
  passkeyHostOk, passkeySupported, platformAuthenticatorAvailable, PASSKEY_URL,
} from "../passkey.js";

// « Mon profil » : connexion par empreinte ou visage. Activer sur cet appareil, voir les appareils
// déjà activés (tous ceux du compte) et en retirer un (téléphone perdu, changé). Serveur :
// server/modules/passkeys.js (/api/system/auth/passkey/*).

const INK = "#231F20";
const YELLOW = "#FBBA00";
const LINE = "#e7e3dc";
const MUTED = "#77706a";

const fmtDate = (iso) => {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" });
};

export default function PasskeyPanel({ username = "" }) {
  const [items, setItems] = useState([]);
  const [state, setState] = useState({ loading: true, busy: "", error: "", message: "" });
  const [device, setDevice] = useState(null);
  const host = passkeyHostOk();
  const supported = passkeySupported();

  const refresh = useCallback(async () => {
    try {
      const list = await listPasskeys();
      setItems(list);
      setState((s) => ({ ...s, loading: false }));
    } catch (e) {
      setState((s) => ({ ...s, loading: false, error: e?.message || "Liste indisponible." }));
    }
  }, []);

  useEffect(() => {
    refresh();
    let alive = true;
    platformAuthenticatorAvailable().then((ok) => { if (alive) setDevice(ok); });
    return () => { alive = false; };
  }, [refresh]);

  const activate = async () => {
    setState((s) => ({ ...s, busy: "add", error: "", message: "" }));
    try {
      const ok = await enrollPasskey(username);
      setState((s) => ({ ...s, busy: "", message: ok ? "Empreinte activée sur cet appareil." : "" }));
      if (ok) refresh();
    } catch (e) {
      setState((s) => ({ ...s, busy: "", error: e?.message || "Activation impossible." }));
    }
  };

  const remove = async (item) => {
    if (!window.confirm(`Retirer la connexion par empreinte de « ${item.label} » ?`)) return;
    setState((s) => ({ ...s, busy: item.id, error: "", message: "" }));
    try {
      await deletePasskey(item.id);
      // Plus aucune clé : cet appareil n'est plus considéré comme activé.
      if (items.length <= 1 && enrolledUser()) forgetEnrolled();
      setState((s) => ({ ...s, busy: "", message: "Appareil retiré." }));
      refresh();
    } catch (e) {
      setState((s) => ({ ...s, busy: "", error: e?.message || "Suppression impossible." }));
    }
  };

  const thisDeviceOn = !!username && enrolledUser() === username;
  const canActivate = supported && host && device !== false && !thisDeviceOn;

  return (
    <section style={{ background: "#fff", border: `1px solid ${LINE}`, borderRadius: 16, padding: 16, display: "grid", gap: 12, fontFamily: "Jost,'Futura PT',system-ui,sans-serif", color: INK }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <span style={{ width: 44, height: 44, borderRadius: 12, background: INK, color: YELLOW, display: "grid", placeItems: "center", fontSize: 20, flex: "0 0 auto" }}>
          <i className="fa-solid fa-fingerprint" aria-hidden="true" />
        </span>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 700, fontSize: 15 }}>Connexion par empreinte ou visage</div>
          <div style={{ fontSize: 12.5, color: MUTED, lineHeight: 1.45 }}>Plus besoin de taper le mot de passe sur vos appareils activés.</div>
        </div>
      </div>

      {thisDeviceOn && (
        <div style={{ fontSize: 13, background: "#eef7e6", border: "1px solid #cfe6bb", color: "#3d6b12", borderRadius: 12, padding: "9px 12px", fontWeight: 600 }}>
          <i className="fa-solid fa-circle-check" aria-hidden="true" style={{ marginRight: 8 }} />Activée sur cet appareil.
        </div>
      )}

      {canActivate && (
        <button type="button" onClick={activate} disabled={!!state.busy}
          style={{ height: 50, borderRadius: 14, border: "none", background: YELLOW, color: INK, fontWeight: 800, fontSize: 14.5, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: 10, opacity: state.busy ? 0.6 : 1 }}>
          <i className="fa-solid fa-fingerprint" aria-hidden="true" />
          {state.busy === "add" ? "Suivez les instructions de l'appareil…" : "Activer sur cet appareil"}
        </button>
      )}

      {!thisDeviceOn && supported && !host && (
        <a href={PASSKEY_URL} style={{ display: "block", fontSize: 13, color: INK, border: `1px dashed #cfc8bc`, borderRadius: 12, padding: "10px 12px", textDecoration: "none", lineHeight: 1.45 }}>
          Pour activer l'empreinte, ouvrez House Insight à l'adresse <b>outils.house-store.com</b> sur cet appareil.
        </a>
      )}
      {!thisDeviceOn && host && device === false && (
        <div style={{ fontSize: 13, color: MUTED }}>Cet appareil n'a pas de lecteur d'empreinte ni de reconnaissance du visage utilisable.</div>
      )}
      {!supported && (
        <div style={{ fontSize: 13, color: MUTED }}>L'application de bureau ne gère pas l'empreinte : utilisez votre téléphone ou un navigateur.</div>
      )}

      <div>
        <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: ".14em", textTransform: "uppercase", color: MUTED, margin: "4px 2px 8px" }}>Appareils activés</div>
        {state.loading && <div style={{ fontSize: 13, color: MUTED }}>Chargement…</div>}
        {!state.loading && !items.length && <div style={{ fontSize: 13, color: MUTED }}>Aucun appareil pour l'instant.</div>}
        {items.map((it) => (
          <div key={it.id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 12px", border: `1px solid ${LINE}`, borderRadius: 12, marginBottom: 8 }}>
            <i className={`fa-solid ${/PC|Mac/i.test(it.label || "") ? "fa-laptop" : "fa-mobile-screen"}`} aria-hidden="true" style={{ color: MUTED, width: 18, textAlign: "center" }} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 600, fontSize: 14, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{it.label || "Appareil"}</div>
              <div style={{ fontSize: 12, color: MUTED }}>
                Ajouté le {fmtDate(it.createdAt)}{it.lastUsedAt ? ` · dernière connexion le ${fmtDate(it.lastUsedAt)}` : " · jamais utilisé"}
              </div>
            </div>
            <button type="button" onClick={() => remove(it)} disabled={!!state.busy}
              style={{ border: `1px solid ${LINE}`, background: "#fff", borderRadius: 10, padding: "8px 12px", fontSize: 12.5, fontWeight: 700, color: "#b42318", cursor: "pointer" }}>
              {state.busy === it.id ? "…" : "Retirer"}
            </button>
          </div>
        ))}
      </div>

      {!!state.error && <div style={{ fontSize: 13, color: "#b42318", fontWeight: 600 }}>{state.error}</div>}
      {!!state.message && <div style={{ fontSize: 13, color: "#3d6b12", fontWeight: 600 }}>{state.message}</div>}
    </section>
  );
}
