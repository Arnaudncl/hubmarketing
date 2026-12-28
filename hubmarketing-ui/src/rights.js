// Droits du compte connecté dans House Insight (clés insight.*, voir server/modules/campaigns/access.js).
// Le serveur refuse de toute façon l'action : ici on grise les boutons et on explique le refus.
let granted = null; // null = poste serveur ou connexion désactivée : accès complet

export function setHiRights(profile) {
  granted = !profile || profile.isAdmin || !Array.isArray(profile.permissions) ? null : new Set(profile.permissions);
}
export const hiCan = (right) => !granted || granted.has(right);

let timer = 0;
export function showRightDenied(message = "Votre rôle ne permet pas cette action. Demandez le droit à l’administrateur.") {
  let box = document.getElementById("hi-right-denied");
  if (!box) {
    box = document.createElement("div");
    box.id = "hi-right-denied";
    box.setAttribute("role", "alert");
    box.style.cssText = "position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:100000;max-width:min(520px,calc(100vw - 32px));padding:12px 18px;border-radius:10px;background:#3b0f26;color:#fff;font:600 14px/1.45 'Segoe UI',system-ui,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.25)";
    document.body.appendChild(box);
  }
  box.textContent = message;
  window.clearTimeout(timer);
  timer = window.setTimeout(() => box.remove(), 6000);
}

// Tout refus du serveur est expliqué à l'écran, même si l'appelant ignore la réponse.
export function watchRightDenials() {
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const res = await nativeFetch(...args);
    if (res.status === 403) {
      res.clone().json().then((j) => { if (j?.code === "RIGHT_FORBIDDEN") showRightDenied(j.message || j.error); }).catch(() => {});
    }
    return res;
  };
}
