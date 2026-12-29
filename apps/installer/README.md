# Assistant Windows de DONJ STOCK PRO

L’utilisateur reçoit `install.exe`. Le [guide de prise en main](LIRE-AVANT-INSTALLATION.txt) décrit les choix, les limites et le retrait. Le fichier `install.exe.sha256` permet de comparer l’empreinte au fichier d’origine. Une signature de l’éditeur reste à prévoir pour une diffusion organisée. La version construite ici sert aux essais Windows x64, sous .NET Framework 4.8, dans la session d’un utilisateur standard.

## Choix et résultat

| Choix | Application | Données et premier démarrage |
| --- | --- | --- |
| Logiciel et serveur, un seul poste | Electron et session locale | Le poste ouvre son propre PostgreSQL et l’API Rust. La fiche validée est appliquée avant le premier écran métier. |
| Logiciel et serveur, plusieurs utilisateurs | Gestionnaire et fenêtre web | Le même PC héberge le serveur, avec un accès client et un accès serveur dans le menu Démarrer. |
| Logiciel seul | Fenêtre Edge ou navigateur par défaut | L’assistant contrôle l’adresse du serveur. Aucun moteur de base, compte administrateur ou stock n’est copié. |
| Serveur seul | Gestionnaire près de l’horloge | Le serveur héberge l’interface web, l’API et PostgreSQL. Un navigateur peut s’y connecter. |

Le partage permet un accès depuis le réseau uniquement si l’option HTTPS est activée. Le mode web limité à ce PC est utile pour simuler plusieurs comptes. Le client web et Electron sont compilés séparément. Le client web affiche une connexion personnelle et permet la déconnexion. Les deux accèdent aux mêmes règles de stock par l’API Rust.

L’édition entreprise crée une base neuve. Seul le nom de l’entreprise est obligatoire. L’unité et un couple site et zone sont facultatifs. Les codes physiques acceptent de 1 à 20 lettres non accentuées ou chiffres. Il n’y a ni dimensions de racks implicites ni palette initiale. La démonstration utilise exclusivement la commande d’essai existante. Les deux éditions ne partagent aucune base. Aucune migration ajoutée. Aucune mise à jour sur place ni reprise d’une ancienne base.

## Exploitation et protection

- L’assistant cible un nouveau dossier privé, sur disque fixe NTFS, avec un chemin de 155 caractères maximum. Les liens et dossiers existants sont refusés. Les installations qui hébergent PostgreSQL exigent un chemin ASCII à cause du comportement observé avec initdb 18. Le nom de l’entreprise et les autres libellés métier acceptent les accents.
- Le gestionnaire démarre dans la session du compte Windows d’installation, éventuellement à l’ouverture de session. Le serveur dépend de cette session et de l’alimentation du PC. Son icône permet de l’arrêter après déconnexion des postes. Aucun service Windows permanent n’est installé.
- Pour un partage, préparer un nom DNS avec IPv4 privée locale, un fichier PFX approuvé contenant la clé privée et la chaîne attendue pour ce nom, puis les règles réseau limitées aux postes autorisés. Le port proposé est 8450. L’assistant vérifie les paramètres, le gestionnaire vérifie l’API et le serveur contrôle le certificat par une négociation TLS. Aucun changement automatique du DNS, du pare-feu ou du magasin de certificats. En cas d’échec avant démarrage, lire le diagnostic et corriger le réseau. Si un paramètre saisi doit changer, conserver les données et utiliser une nouvelle installation de test dans un dossier neuf après retrait des programmes.
- Les secrets du serveur utilisent DPAPI pour le compte Windows courant. Le mot de passe initial est transmis par un canal privé puis retiré du coffre de préparation après confirmation du démarrage. Le PFX reste protégé par son mot de passe. Conserver celui-ci dans un coffre distinct. Le gestionnaire transmet les accès à la base aux processus locaux concernés. Les ports de l’API interne et de PostgreSQL restent limités à la boucle locale.
- Conserver le répertoire de données et les secrets du poste. La désinstallation via les paramètres Windows retire les programmes inventoriés et conserve les données. Elle ne constitue pas une stratégie de sauvegarde. Avant exploitation réelle, valider la sauvegarde externe, une restauration sur un poste séparé, les comptes et les habilitations avec le responsable de l’entreprise. Ne pas exposer ce serveur de test directement sur Internet.

## Construction depuis le dépôt

Lancer les commandes depuis la racine dans PowerShell 7 sur Windows x64. La préparation des éditions utilise les dépendances du projet, les outils Rust et l’environnement Windows de [l’application de bureau](../desktop/package.json). Le fichier `.nvmrc` indique Node.js 22.23.3 pour le développement. Avant d’assembler cette préversion, vérifier que `node.exe` dans le PATH désigne la version Windows x64 22.17.1, dont la notice et l’empreinte sont verrouillées par le moteur. Pour préparer PostgreSQL et les dépendances hors ligne, suivre le [guide de fabrication Windows](../../docs/rust/windows-autonome.md). Le compilateur C# du .NET Framework installé est utilisé sans téléchargement de dépendances WPF.

```powershell
corepack pnpm --filter @rack-stock-pro/desktop package:trial
corepack pnpm --filter @rack-stock-pro/desktop package:company
# Utiliser les deux chemins win-unpacked neufs indiqués par ces commandes.
& .\apps\installer\Build.ps1 -Trial $dossierEssai -Company $dossierEntreprise
```

Le script crée un dossier neuf avec un identifiant de fabrication unique sous `.temp`. Le sous-dossier `DONJ-STOCK-PRO` contient uniquement le programme, l’empreinte et le guide. Les deux rapports de contrôle doivent être présents à côté de leurs dossiers `win-unpacked`. Le [moteur](engine/README.md) vérifie les paquets, la liste des modules, les empreintes des fichiers et l’archive. Ne jamais fabriquer une distribution depuis une installation utilisée. Les [illustrations](assets/illustrations.md) et le logo existant sont embarqués.

## Vérifications reproductibles

```powershell
# Rendus WPF hors écran, questions, erreurs et changement de rôle
& .\apps\installer\Build.ps1 -Test
# Arrêt et reprise du serveur, certificats et première configuration
node --test apps/installer/server/tests/host.test.cjs
# Ce test nécessite une interface apps/web/dist compilée et le runtime Windows local.
node --test apps/installer/server/tests/native.test.cjs
# Archives et désinstallation en mode isolé, sans raccourci ni registre
powershell.exe -NoProfile -File apps/installer/engine/tests/Test-Deployment.ps1
# $fichier est le chemin du fichier install.exe après fabrication.
& .\apps\installer\tests\Test-Window.ps1 -Installer $fichier
$env:DONJ_SETUP_BROWSER_TEST = '1'
& .\apps\installer\tests\Test-Package.ps1 -Installer $fichier -ExpectedSha256 $empreinte
```

La dernière commande exerce le moteur embarqué dans le véritable EXE avec des destinations neuves, le gestionnaire, le serveur, la lecture authentifiée, la fermeture et la conservation des données. Le test du navigateur utilise Playwright et Edge ou Chromium. Le rapport est écrit dans un dossier de recette distinct. Les comptes jetables, les secrets et les bases de test ne font jamais partie des livrables.

Sur un compte Windows jetable, compléter la recette par une installation interactive, une nouvelle ouverture de session, les raccourcis du Bureau et du menu Démarrer et le retrait depuis les paramètres. Vérifier également la connexion HTTPS depuis un autre poste de l’entreprise avec ses propres règles réseau et son autorité de certification.
