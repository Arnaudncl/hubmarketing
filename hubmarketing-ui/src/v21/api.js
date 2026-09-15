export const API_BASE = (() => {
  const envBase = String(import.meta?.env?.VITE_API_BASE || "").trim();
  if (envBase) return envBase.replace(/\/+$/, "");
  if (typeof window === "undefined") return "http://127.0.0.1:4000/api";
  if (window?.location?.protocol === "file:") return "http://127.0.0.1:4000/api";
  return "/api";
})();

export async function fetchJson(path, fallback, timeoutMs = 45000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const r = await fetch(`${API_BASE}${path}`, { signal: controller.signal });
    if (!r.ok) return fallback;
    return await r.json();
  } catch {
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}

export async function postJson(path, body, timeoutMs = 45000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const r = await fetch(`${API_BASE}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || data?.ok === false) {
      throw new Error(data?.message || data?.details || `Erreur ${r.status}`);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}
