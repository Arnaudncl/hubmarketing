// Point des encaissements à heures fixes (12 h et 18 h, réglées côté serveur : GET /api/cash-digest).
// À l'heure d'un créneau, tant que House Insight est ouvert : popup dans l'app + notification système
// (toast Windows dans l'application de bureau). Un créneau n'est montré qu'une fois par poste
// (localStorage) et est rattrapé si l'app est ouverte dans l'heure qui suit.
// Notification touchée sur le téléphone : /app/?cash-digest=12:00&day=AAAA-MM-JJ ouvre le même popup,
// à toute heure et même si le créneau a déjà été montré.
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

const CHECK_MS = 30_000;
const STALE_MINUTES = 60;
const SEEN_KEY = "hi-cash-digest-seen";

const ymd = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const minutesOf = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const readSeen = () => {
  try { return JSON.parse(localStorage.getItem(SEEN_KEY) || "{}") || {}; } catch { return {}; }
};
const markSeen = (key) => {
  const seen = readSeen();
  seen[key] = Date.now();
  const keys = Object.keys(seen).sort().slice(-20);
  try { localStorage.setItem(SEEN_KEY, JSON.stringify(Object.fromEntries(keys.map((k) => [k, seen[k]])))); } catch { /* stockage plein : sans gravité */ }
};
const fmtPct = (n) => `${n > 0 ? "+" : ""}${Math.round(n)} %`;

// Créneau demandé par la notification touchée ; null sinon.
const readLink = () => {
  const params = new URLSearchParams(window.location.search || "");
  const slot = params.get("cash-digest") || "";
  const day = params.get("day") || "";
  if (!/^\d{2}:\d{2}$/.test(slot)) return null;
  return { slot, day: /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : ymd() };
};
// Retiré de l'adresse une fois affiché : un rechargement ne rouvre pas le popup.
const clearLink = () => {
  const url = new URL(window.location.href);
  url.searchParams.delete("cash-digest");
  url.searchParams.delete("day");
  window.history.replaceState(window.history.state, "", url);
};
const LINK_RETRY_MS = 5_000;

export default function CashDigestPopup({ apiBase, money, onOpenDayCash }) {
  const [times, setTimes] = useState([]);
  const [digest, setDigest] = useState(null);
  const busy = useRef(false);

  useEffect(() => {
    let cancelled = false;
    fetch(`${apiBase}/cash-digest?config=1`)
      .then((r) => r.json())
      .then((j) => { if (!cancelled && j?.ok && j.enabled) setTimes(Array.isArray(j.times) ? j.times : []); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [apiBase]);

  const showSlot = useCallback(async (slot, key) => {
    if (busy.current) return;
    busy.current = true;
    try {
      const r = await fetch(`${apiBase}/cash-digest?slot=${encodeURIComponent(slot)}`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j?.ok || !j.digest) return; // Sage injoignable : nouvel essai au prochain contrôle
      markSeen(key);
      setDigest(j.digest);
      if (typeof Notification !== "undefined") {
        const fire = () => {
          try {
            const n = new Notification(j.digest.title, { body: j.digest.body, tag: `cash-digest-${slot}`, icon: "/campagnes/logo-house.png" });
            n.onclick = () => { window.focus(); n.close(); };
          } catch { /* notifications système indisponibles : le popup suffit */ }
        };
        if (Notification.permission === "granted") fire();
        else if (Notification.permission === "default") Notification.requestPermission().then((p) => { if (p === "granted") fire(); }).catch(() => {});
      }
    } catch { /* réseau coupé : nouvel essai au prochain contrôle */ } finally {
      busy.current = false;
    }
  }, [apiBase]);

  // Ouverture depuis la notification : prioritaire sur le contrôle horaire, réessayée si Sage ne répond pas.
  useEffect(() => {
    if (!readLink()) return undefined;
    let cancelled = false;
    let timer = null;
    const open = async () => {
      const link = readLink();
      if (cancelled || !link) return;
      try {
        const r = await fetch(`${apiBase}/cash-digest?slot=${encodeURIComponent(link.slot)}&day=${link.day}`);
        const j = await r.json().catch(() => ({}));
        if (cancelled) return;
        if (r.ok && j?.ok && j.digest) {
          markSeen(`${link.day}|${link.slot}`);
          clearLink();
          setDigest(j.digest);
          return;
        }
      } catch { /* nouvel essai ci-dessous */ }
      if (!cancelled) timer = setTimeout(open, LINK_RETRY_MS);
    };
    open();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [apiBase]);

  useEffect(() => {
    if (!times.length) return undefined;
    const check = () => {
      if (readLink()) return; // la notification touchée affiche déjà un point
      const now = new Date();
      const nowMin = now.getHours() * 60 + now.getMinutes();
      const seen = readSeen();
      const due = times.filter((t) => {
        const m = minutesOf(t);
        return m <= nowMin && nowMin - m <= STALE_MINUTES && !seen[`${ymd(now)}|${t}`];
      });
      const slot = due[due.length - 1];
      if (slot) showSlot(slot, `${ymd(now)}|${slot}`);
    };
    check();
    const id = setInterval(check, CHECK_MS);
    return () => clearInterval(id);
  }, [times, showSlot]);

  useEffect(() => {
    if (!digest) return undefined;
    const onKey = (e) => { if (e.key === "Escape") setDigest(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [digest]);

  if (!digest) return null;
  const delta = digest.deltaPct;
  const otherDay = digest.day && digest.day !== ymd() ? digest.day.split("-").reverse().join("/") : "";
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="cash-digest-title"
      onClick={(e) => { if (e.target === e.currentTarget) setDigest(null); }}
      style={{ position: "fixed", inset: 0, zIndex: 10050, background: "rgba(2,6,23,.55)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}
    >
      <div style={{ width: "min(420px, 100%)", borderRadius: 16, background: "#0f172a", border: "1px solid rgba(251,186,0,.35)", boxShadow: "0 24px 60px rgba(0,0,0,.45)", color: "#f8fafc", padding: 22 }}>
        <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: ".04em", textTransform: "uppercase", color: "#FBBA00" }}>
          Point des encaissements{digest.slot ? ` · ${digest.slot.replace(/:00$/, "h").replace(":", "h")}` : ""}{otherDay ? ` · ${otherDay}` : ""}
        </div>
        <div id="cash-digest-title" style={{ fontSize: 32, fontWeight: 800, margin: "8px 0 4px", fontVariantNumeric: "tabular-nums" }}>
          {money(Math.round(digest.totalAmount))}
        </div>
        <div style={{ fontSize: 13, color: "rgba(248,250,252,.78)" }}>
          {digest.regs} règlement{digest.regs > 1 ? "s" : ""} · panier moyen {money(Math.round(digest.averageAmount))}
          {digest.lastPaymentAt ? ` · dernier à ${digest.lastPaymentAt}` : ""}
        </div>
        {delta !== null && delta !== undefined && (
          <div style={{ marginTop: 10, fontSize: 13, fontWeight: 700, color: delta >= 0 ? "#4ade80" : "#f87171" }}>
            {fmtPct(delta)} <span style={{ fontWeight: 500, color: "rgba(248,250,252,.7)" }}>vs même jour la semaine dernière ({money(Math.round(digest.weekAgoAmount))})</span>
          </div>
        )}
        {digest.modes?.length > 0 && (
          <ul style={{ listStyle: "none", margin: "14px 0 0", padding: 0, display: "grid", gap: 6 }}>
            {digest.modes.map((m) => (
              <li key={m.mode} style={{ display: "flex", justifyContent: "space-between", fontSize: 13, padding: "6px 10px", borderRadius: 8, background: "rgba(255,255,255,.05)" }}>
                <span>{m.mode}</span>
                <span style={{ fontVariantNumeric: "tabular-nums", fontWeight: 700 }}>{money(Math.round(m.amount))}</span>
              </li>
            ))}
          </ul>
        )}
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 18 }}>
          <button type="button" onClick={() => setDigest(null)} style={{ height: 34, padding: "0 14px", borderRadius: 999, border: "1px solid rgba(255,255,255,.2)", background: "transparent", color: "#f8fafc", fontWeight: 600, cursor: "pointer" }}>
            Fermer
          </button>
          <button type="button" autoFocus onClick={() => { setDigest(null); onOpenDayCash?.(); }} style={{ height: 34, padding: "0 14px", borderRadius: 999, border: "none", background: "#FBBA00", color: "#0f172a", fontWeight: 700, cursor: "pointer" }}>
            Voir le détail
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
