// Désactivé le 17/09/2026 : le push du Cahier d'encaissement est désormais réalisé
// directement et de manière déterministe par hubmarketing-ui/server/index.js.
// Ce fichier est conservé comme garde-fou pour les anciens raccourcis/services externes.

console.error(
  '[artifact-push] Script désactivé : utilisez POST '
  + 'http://127.0.0.1:4000/api/sage/encaissement-artifact-push-now. '
  + 'Aucun agent IA ne sera lancé.'
);
process.exitCode = 1;
