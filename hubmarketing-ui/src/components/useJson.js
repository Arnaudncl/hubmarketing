import { useEffect, useState } from "react";

// Lecture d'une adresse de l'API : { loading, error, data }. url vide = rien à lire.
export function useJson(url) {
  const [state, setState] = useState({ loading: !!url, error: "", data: null });
  useEffect(() => {
    if (!url) { setState({ loading: false, error: "", data: null }); return undefined; }
    const controller = new AbortController();
    setState({ loading: true, error: "", data: null });
    (async () => {
      try {
        const r = await fetch(url, { signal: controller.signal });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j?.ok) throw new Error(j?.message || `Erreur HTTP ${r.status}`);
        setState({ loading: false, error: "", data: j });
      } catch (e) {
        if (e?.name !== "AbortError") setState({ loading: false, error: e?.message || "Données indisponibles", data: null });
      }
    })();
    return () => controller.abort();
  }, [url]);
  return state;
}
