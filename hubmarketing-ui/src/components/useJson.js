import { useCallback, useEffect, useRef, useState } from "react";

const EMPTY = { loading: false, error: "", data: null, refreshing: false, refreshError: "" };

// Lecture d'une adresse de l'API : { loading, error, data }. url vide = rien à lire.
// reload() relit la même adresse sans vider l'écran (refreshing, refreshError) ; reload(true) demande au serveur d'ignorer son cache.
export function useJson(url) {
  const [state, setState] = useState({ ...EMPTY, loading: !!url });
  const [again, setAgain] = useState({ id: 0, force: false });
  const shown = useRef({ url: null, id: 0 });
  useEffect(() => {
    const silent = shown.current.url === url && shown.current.id !== again.id;
    shown.current = { url, id: again.id };
    if (!url) { setState(EMPTY); return undefined; }
    const controller = new AbortController();
    setState((s) => (silent ? { ...s, refreshing: true, refreshError: "" } : { ...EMPTY, loading: true }));
    (async () => {
      try {
        const address = silent && again.force ? `${url}${url.includes("?") ? "&" : "?"}refresh=1` : url;
        const r = await fetch(address, { signal: controller.signal });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j?.ok) throw new Error(j?.message || `Erreur HTTP ${r.status}`);
        setState({ ...EMPTY, data: j });
      } catch (e) {
        if (e?.name === "AbortError") return;
        const message = e?.message || "Données indisponibles";
        // Relecture ratée : les chiffres déjà affichés restent, avec l'heure de leur lecture.
        setState((s) => (s.data ? { ...EMPTY, data: s.data, refreshError: message } : { ...EMPTY, error: message }));
      }
    })();
    return () => controller.abort();
  }, [url, again]);
  const reload = useCallback((force = false) => setAgain((a) => ({ id: a.id + 1, force })), []);
  return { ...state, reload };
}
