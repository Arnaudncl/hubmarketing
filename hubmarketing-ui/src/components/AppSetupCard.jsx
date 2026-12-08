// Carte « Configurer l'appli » : réunit dans la page (au lieu de bandeaux flottants) l'installation de
// l'appli et l'activation de la connexion par empreinte. L'état vient de pwa.js.
// Couleurs de la charte House : noir #231f20, jaune #FBBA00 (texte noir dessus).
import { useState, useSyncExternalStore } from "react";
import { dismissSetup, getSetup, runSetup, subscribeSetup } from "../pwa.js";

const INK = "#231f20";
const YELLOW = "#FBBA00";

function SetupRow({ icon, title, text, action, busy, onAction, onLater }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
      <span aria-hidden="true" style={{ width: 36, height: 36, flex: "none", borderRadius: 10, background: "#f3f2ef", color: INK, display: "grid", placeItems: "center", fontSize: 16 }}>
        <i className={icon} />
      </span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontWeight: 700, fontSize: 14 }}>{title}</div>
        <div style={{ fontSize: 12.5, color: "#5e5a5b" }}>{text}</div>
      </div>
      {action && (
        <button
          type="button"
          onClick={onAction}
          disabled={busy}
          style={{ flex: "none", minHeight: 38, padding: "0 14px", borderRadius: 10, border: 0, background: YELLOW, color: INK, fontWeight: 800, fontSize: 13, cursor: busy ? "wait" : "pointer" }}
        >
          {busy ? "…" : action}
        </button>
      )}
      {onLater && (
        <button
          type="button"
          onClick={onLater}
          aria-label={`Plus tard : ${title}`}
          title="Plus tard"
          style={{ flex: "none", width: 34, height: 38, border: 0, background: "transparent", color: "#5e5a5b", fontSize: 20, cursor: "pointer" }}
        >
          ×
        </button>
      )}
    </div>
  );
}

export default function AppSetupCard() {
  const setup = useSyncExternalStore(subscribeSetup, getSetup, getSetup);
  const [busy, setBusy] = useState("");
  if (!setup.install && !setup.passkey) return null;

  const run = async (kind) => {
    setBusy(kind);
    try { await runSetup(kind); } finally { setBusy(""); }
  };

  return (
    <section
      aria-label="Configurer l'appli"
      style={{ margin: "10px 12px 0", padding: "12px 12px 12px 14px", borderRadius: 14, background: "#fff", color: INK, border: "1px solid #e2e1dd", boxShadow: "0 4px 14px rgba(35,31,32,.06)", display: "grid", gap: 10, flexShrink: 0, fontFamily: "inherit" }}
    >
      <div style={{ fontWeight: 800, fontSize: 13, letterSpacing: ".01em" }}>Configurer l'appli</div>
      {setup.install && (
        <SetupRow
          icon="fa-solid fa-download"
          title="Installer House Insight"
          text="L'ouvrir depuis l'écran d'accueil, comme une appli."
          action="Installer"
          busy={busy === "install"}
          onAction={() => run("install")}
          onLater={() => dismissSetup("install")}
        />
      )}
      {setup.passkey && (
        setup.passkeyDone ? (
          <SetupRow icon="fa-solid fa-fingerprint" title="Empreinte activée" text="À la prochaine connexion : « Se connecter avec l'empreinte ou le visage »." />
        ) : (
          <SetupRow
            icon="fa-solid fa-fingerprint"
            title="Connexion par empreinte"
            text={setup.error || "Entrer avec l'empreinte ou le visage, sans mot de passe."}
            action="Activer"
            busy={busy === "passkey"}
            onAction={() => run("passkey")}
            onLater={() => dismissSetup("passkey")}
          />
        )
      )}
    </section>
  );
}
