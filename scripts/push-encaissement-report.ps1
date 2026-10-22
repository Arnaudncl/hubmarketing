# Désactivé le 17/09/2026 : le push du Cahier d'encaissement est désormais réalisé
# directement et de manière déterministe par hubmarketing-ui/server/index.js.
# Ce wrapper est conservé pour rendre inoffensif un éventuel ancien raccourci externe.

$ErrorActionPreference = "Stop"
Write-Error "Script désactivé : utilisez POST http://127.0.0.1:4000/api/sage/encaissement-artifact-push-now. Aucun agent IA ne sera lancé."
exit 1
