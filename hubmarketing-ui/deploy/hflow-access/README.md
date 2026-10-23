# Accès House Insight dans H-Flow

Sources préparées dans le serveur H-Flow avec sauvegardes *.before-house-access.bak. Aucun redémarrage effectué.

Les sessions nominatives sont contrôlées auprès de House Insight à chaque requête. Un retrait est effectif à la requête suivante. Les comptes H-Flow autonomes sans correspondance House Insight restent gérés dans H-Flow. Les sessions issues du portail ne peuvent pas utiliser ce repli après suppression du compte.

Pour activer : déployer House Insight, puis redémarrer H-Flow après autorisation. Conserver le chemin HI_SSO_URL vers le service local House Insight.

Livraison 1.0.171 effectuée : les fichiers réellement livrés sont dans ../hflow-active, adaptés à la version active sous Documents/H-FLOW. Cette version préserve les fonctions de messagerie et de console ; le rôle vendeur y est en consultation. H-Flow a été redémarré le 23/10/2026 à 15:08 (Nouméa).
