Générer l'installateur SFX (double-clic)

Pré-requis
- Windows avec PowerShell (exécuter en Administrateur si vous voulez enregistrer un service).
- 7-Zip installé (fichiers `7z.exe` et `7z.sfx`). Par défaut : `C:\Program Files\7-Zip\7z.exe` et `C:\Program Files\7-Zip\7z.sfx`.
- (Optionnel) `nssm.exe` si vous voulez que l'installateur enregistre et démarre automatiquement le service. Placez `nssm.exe` dans `installer\tools` avant de packager.

Étapes
1. Ouvrez PowerShell en mode Administrateur.
2. Placez-vous dans le dossier :

```powershell
cd "d:\IT\Ancien PC\App\HubMarketing\encaissements-email-service\installer"
```

3. Exécutez le builder SFX :

```powershell
# chemin par défaut vers 7z
.\build-sfx.ps1 -SevenZipExe "C:\Program Files\7-Zip\7z.exe" -SevenZipSfx "C:\Program Files\7-Zip\7z.sfx" -SourceDir .. -OutDir .\dist

# si 7z est dans le PATH
.\build-sfx.ps1 -SevenZipExe "7z.exe" -SevenZipSfx "C:\Program Files\7-Zip\7z.sfx" -SourceDir .. -OutDir .\dist
```

4. Le binaire généré sera : `installer\dist\encaissements-email-service-installer.exe`.

Déploiement
- Copiez l'.exe sur la machine cible et double-cliquez pour lancer l'installation.
- Si `nssm.exe` était inclus, l'installateur tentera d'enregistrer et démarrer le service `encaissements-email-service`.
- Après installation, éditez `%ProgramFiles%\encaissements-email-service\config.json` et remplacez la clé API et paramètres SMTP.

Remarques
- Le script `install.bat` est exécuté automatiquement après extraction ; il effectue une copie simple des fichiers.
- Pour automatiser une installation silencieuse, vous pouvez modifier `install.bat` pour éviter le `pause` et accepter des paramètres.
