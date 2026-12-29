# Moteur Windows de DONJ STOCK PRO

Les quatre fichiers `Deployment*.cs` sont compilés avec l’assistant et le gestionnaire sous .NET Framework 4.8, en C# 5 et UTF-8. Le moteur utilise `System`, `System.Core`, `System.IO.Compression` et `Microsoft.CSharp`. Seul l’assistant embarque la ressource `payload.zip`. Son empreinte hexadécimale se trouve dans `Donj.Setup.Assets.PayloadHash`.

## Fabrication locale

Depuis la racine du dépôt, passer à `apps/installer/engine/New-Payload.ps1` les dossiers `-Trial` et `-Company` produits par la chaîne de fabrication Windows, le dossier absolu `-Web` compilé séparément pour les navigateurs, l’exécutable `-Manager` compilé et le chemin neuf `-Output`. Les fichiers `verification.json` doivent déjà exister à côté des deux dossiers `win-unpacked`. Le script relance le contrôle indépendant des éditions avant de créer le ZIP. Il renvoie au compilateur uniquement le SHA-256 du résultat.

Le programme `node.exe` 22.17.1 et sa notice sont vérifiés par empreinte. Pour les remplacer, contrôler le nouveau binaire et sa licence ensemble puis mettre à jour les deux empreintes et le chemin de la notice dans le script. Les six modules du serveur sont énumérés explicitement. Les composants identiques se partagent un objet dans le ZIP, même si les deux éditions les référencent. Le manifeste ne contient aucun chemin du poste de fabrication.

| Installation | Fichiers sélectionnés |
| --- | --- |
| Client | Gestionnaire et licence DONJ |
| Serveur seul ou partagé | Gestionnaire, licence DONJ, Node et sa licence, six modules serveur, API Rust, interface web et PostgreSQL |
| Autonome | Gestionnaire et intégralité du paquet Electron de l’édition choisie |

L’empreinte embarquée détecte une archive corrompue. Elle ne prouve pas l’identité de l’éditeur. La signature et les vérifications de provenance de l’exécutable restent des contrôles de diffusion séparés.

## Installation et retrait

Choisir un nouveau dossier sur un disque fixe NTFS, avec un chemin absolu de 155 caractères maximum. Les liens, jonctions, noms ambigus et répertoires déjà occupés sont refusés. Prévoir la taille décompressée et une marge de 16 Mio pour un client ou 512 Mio pour les autres modes. Dimensionner séparément les données, journaux et sauvegardes selon le site.

Le compte Windows reçoit les droits sur le dossier de préparation privé. L’assistant y configure le poste avant publication du dossier par renommage. Le menu Démarrer et les choix de bureau ou de démarrage automatique concernent uniquement ce compte. Le retrait via les applications installées vérifie le manifeste et son empreinte conservée dans le registre du compte. Il utilise une copie temporaire du gestionnaire pour laisser Windows fermer l’exécutable d’origine. Cette copie peut rester dans le dossier temporaire de l’utilisateur après fermeture.

Le retrait cible uniquement les programmes inventoriés dont l’empreinte est inchangée et les raccourcis correspondants. Les dossiers de données, les sauvegardes, les secrets et les réglages locaux restent sous la responsabilité de l’entreprise. La réinstallation exige une nouvelle destination. Le moteur ne restaure et ne migre aucune base de données.

## Recette isolée

Dans Windows PowerShell 5.1, depuis la racine du dépôt, exécuter `apps/installer/engine/tests/Test-Deployment.ps1`. Le script compile le moteur avec des ressources fictives, crée une jonction interne à son répertoire de travail dans `.temp` et vérifie les huit couples mode et édition. Il exerce aussi les refus en cas d’archive altérée, de collision, de chemin détourné ou de programme modifié. Avec `-Payload <chemin-vers-le-zip>`, le test utilise l’archive réelle pour les huit installations et conserve les cas d’échec synthétiques. Les binaires installés ne sont jamais exécutés.

Ce test n’ouvre aucune inscription Windows et ne crée aucun raccourci. Contrôler séparément sur un compte Windows jetable les menus, le démarrage de session, la désinstallation depuis les paramètres Windows et les droits des comptes de l’entreprise.
