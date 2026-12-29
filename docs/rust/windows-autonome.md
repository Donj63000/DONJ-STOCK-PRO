# Windows autonome • fabrication et reprise

Cette édition est prévue pour un poste Windows x64 individuel. La fenêtre ouvre un compte administrateur local associé au premier compte Windows. Ne pas partager le compte Windows. Pour un stock partagé avec attribution individuelle des mouvements, utiliser le serveur web et ses rôles nominatifs.

## Fabriquer deux dossiers neufs

Sur le poste de construction, préparer les dépendances verrouillées du dépôt, Rust, les outils de compilation Windows et Node. Placer l’archive officielle `postgresql-18.4-2-windows-x64-binaries.zip` dans `apps/desktop/.cache`. Le [script PostgreSQL](../../apps/desktop/scripts/prepare-postgresql.ps1) exige la taille et l’empreinte SHA-256 prévues avant extraction. Les outils Rust doivent déjà être en cache, la compilation utilise `--locked --offline`.

```powershell
node apps/desktop/scripts/package-win.cjs trial
node apps/desktop/scripts/package-win.cjs company
```

Chaque commande réserve un dossier distinct `apps/desktop/.temp/windows-<uuid>`. Seul `win-unpacked` représente le paquet client. Conserver `verification.json` avec le dossier de fabrication et relever son empreinte séparément. Ne jamais distribuer le dossier de développement, la copie testée ni une installation ayant déjà démarré. Le paquet n’est pas signé. Avant tout transfert, vérifier l’autorisation de diffusion, les notices des composants tiers et les empreintes.

La commande de recette suivante prend les deux chemins absolus indiqués par les compilations. Elle contrôle les fichiers, ouvre les deux éditions dans de nouvelles copies jetables puis les relance. Dans la copie d’essai, elle déplace la première palette de P01 vers P03 et libère le lot de Q01 depuis les écrans du logiciel. Elle relit ces deux décisions après fermeture et vérifie que l’entreprise est restée vide. Les captures restent dans un dossier `window-smoke-…`, à côté des copies synthétiques.

```powershell
node apps/desktop/scripts/smoke-window.cjs $paquetEssai $paquetEntreprise
```

Le poste cible doit avoir un répertoire local inscriptible et privé, un disque chiffré et un compte Windows réservé à son opérateur. Les mots de passe techniques générés sont conservés dans `runtime-config.json`. Le fichier et les archives locales doivent être protégés par les droits du système et le chiffrement du volume. Le paquet ne contient aucun secret client initial.

## Comportement attendu

| Étape | Essai | Entreprise |
| --- | --- | --- |
| Premier démarrage | Base d’essai, stock fictif créé par `stock-admin populate-persistent-trial` | Base vide de données métier |
| Relance | Vérification de l’identité et conservation du stock existant | Même contrôle sans initialisation de données |
| Dossier de travail | `DONJ-STOCK-PRO-trial-data` | `DONJ-STOCK-PRO-company-data` |

L’essai persistant propose **sept palettes fictives**. Les six palettes des racks A1 et B1 gardent les mêmes adresses que la démonstration éphémère. Le quai de réception `POS-DEPOT-RESERVE-R01` et le quai d’expédition `POS-DEPOT-RESERVE-E01` sont libres. La septième palette se trouve au quai de contrôle `POS-DEPOT-RESERVE-Q01`. Son numéro est attribué par la réception. Rechercher le lot `ESSAI-CONTROLE-Q01` dans le suivi qualité, vérifier sa mise en quarantaine et son impact sur une seule palette. Après une décision de libération fictive, fermer puis rouvrir le logiciel pour constater que la décision est conservée. Le contrôle de réception et le rangement restent des actions distinctes.

Le [lanceur](../../apps/desktop/src/main.ts) démarre le cluster local PostgreSQL 18 et réserve un second port pour Rust. `stock-admin init` dispose du propriétaire uniquement pendant la préparation. `stock-api.exe --desktop` reçoit le rôle applicatif sur un tube privé. Il contrôle le compte et l’identité via la base, limite son écoute à `127.0.0.1` et sert les ressources React du paquet. Le ticket de connexion est distinct du témoin de disponibilité et ne sert qu’une fois. L’API web normale ne propose pas cet échange. La session du poste dure douze heures. En cas d’expiration, fermer et rouvrir l’application.

La fermeture attend la sauvegarde en cours ou son annulation, demande à l’API de terminer ses transactions puis contrôle le PID, le port et le dossier avant d’arrêter PostgreSQL. Un statut actif au démarrage interdit une prise de contrôle automatique. Faire examiner toute fermeture non confirmée. Ne jamais retirer un fichier PID pour forcer le lancement.

## Configurer la protection de chaque entreprise

Avant de saisir des mouvements réels, fermer le logiciel, créer une **clé aléatoire binaire de 32 octets** dans un coffre distinct et préparer une destination existante, séparée du logiciel et du coffre. Une clé de secours est indispensable pour retrouver les données après la perte du support principal. La séparation réelle des machines, des volumes et des droits d’accès doit être contrôlée sur le terrain.

Exemple de création exclusive dans un coffre déjà préparé par le responsable. Remplacer le chemin selon l’installation. Ne jamais régénérer une clé perdue pour tenter d’ouvrir les archives antérieures.

```powershell
node -e "require('node:fs').writeFileSync(process.argv[1],require('node:crypto').randomBytes(32),{flag:'wx',mode:384})" 'K:\Coffre\stock.key'
```

Créer `protection.json` dans le dossier de travail. Cet exemple signale un retard après quinze minutes, alerte le responsable sur le poste à vingt minutes et limite les confirmations à trente minutes. Les durées sont des entiers en minutes compris entre 3 et 1 440, par ordre croissant ou égal.

```json
{
  "directory": "E:\\Protection\\Stock",
  "keyFile": "K:\\Coffre\\stock.key",
  "maxAgeMinutes": 15,
  "escalateAfterMinutes": 20,
  "restrictAfterMinutes": 30
}
```

- Sans configuration initiale, le titre indique l’absence de copie externe. L’archive quotidienne locale est vérifiée. Aucune protection contre la perte du poste ne peut être annoncée.
- Si les seuils sont omis, la cible et l’escalade sont à 15 minutes. `restrictAfterMinutes` vaut `null` pour une politique d’alerte seule. Un seuil numérique réserve les écritures jusqu’à la première copie vérifiée de chaque démarrage puis à nouveau après dépassement. La consultation, les preuves et les remises physiques prévues par le [contrôle Rust](../../backend/bins/stock-api/src/auth/desktop.rs) restent disponibles.
- Un changement est consigné au redémarrage dans `logs/protection-policy.jsonl` avec l’empreinte du profil et les délais. Retirer le fichier après activation interrompt le démarrage. Restaurer les paramètres attendus et contrôler le support.
- Le titre de la fenêtre indique l’heure de la dernière prise de vue externe vérifiée depuis l’ouverture. Une copie lente n’efface pas son retard. Un incident impose de vérifier le support, le réseau, l’espace, l’horloge et la clé. L’escalade prend la forme d’un avertissement local. Aucun message externe n’est envoyé.
- À l’ouverture puis au plus toutes les cinq minutes, le coordinateur tente une nouvelle copie. Une seule opération travaille à la fois. Une copie qui dépasse le délai, une veille ou une fermeture peuvent donc faire manquer l’objectif. Rust applique l’échéance même si un transfert reste bloqué. Aucun service de sauvegarde ne tourne lorsque le logiciel est fermé.
- Les archives locales quotidiennes sont contrôlées par lecture complète. La rotation ne supprime les anciennes générations qu’après vérification et conserve les quatorze dernières. Les fichiers externes `.dsp` sont chiffrés en AES-256-GCM et relus intégralement. L’identité de l’installation et la date de prise sont authentifiées. La rétention externe et la surveillance du volume doivent être organisées par le responsable du support.

## Répéter une restauration hors production

1. Relever l’UUID attendu de l’installation, la version des deux exécutables, l’heure du dernier mouvement confirmé et les opérations incertaines. Protéger séparément le dossier complet arrêté et les fichiers d’intentions locales. Le dump SQL ne contient ni ces fichiers ni les rôles globaux du cluster.
2. Sur un poste d’administration isolé avec Node et PostgreSQL 18, déchiffrer une copie dans un **nouveau fichier**. La commande refuse une clé erronée, une autre installation, une archive tronquée ou une destination existante.

```powershell
node "$paquetEntreprise\resources\decrypt-backup.cjs" $archiveExterne $cleSeparee $installationId $destinationNeuve
```

3. Préparer un cluster jetable avec les rôles `donjdev_rack_owner` et `donjdev_rack_app`, une nouvelle base vide appartenant au propriétaire et des secrets de test. Lancer `pg_restore --exit-on-error --single-transaction` vers cette seule base avec le propriétaire. Conserver les propriétaires et les droits. Ne jamais appliquer `--clean` sur une installation.
4. Vérifier l’UUID, le mode et les privilèges avec `stock-admin verify` et le rôle applicatif. Comparer les palettes, mouvements et traces d’audit. Rapprocher physiquement les demandes incertaines. Confirmer l’exclusion de l’ancien écrivain avant une éventuelle reprise. Le remplacement de la machine, le transfert contrôlé du compte Windows et le premier mouvement sur le poste de secours restent à qualifier sur matériel indépendant.

## Recette native sur le PC de construction

```powershell
$env:RUN_DESKTOP_PG_SMOKE = '1'
$env:DESKTOP_PG_BIN_DIR = (Resolve-Path "$paquetEssai\resources\postgresql\bin").Path
$env:DESKTOP_RUST_BIN_DIR = (Resolve-Path "$paquetEssai\resources\api").Path
corepack pnpm --filter @rack-stock-pro/desktop exec vitest run src/embedded-postgres-native.spec.ts
```

Cette épreuve crée deux clusters et restaure les archives chiffrées dans une autre base de chaque cluster. Elle vérifie les sessions, l’occupation de port, le rejeu, la restriction puis sa levée, la conservation des générations avant purge et la persistance après relance. L’entreprise reste vide même en cas d’appel de la commande de démonstration. Sur les données d’essai, la palette P01 est déplacée en P03 avant copie. Le scénario interdit les connexions à sa base d’origine, rouvre la base restaurée, contrôle la preuve de ce déplacement et confirme un nouveau mouvement en P04. Le responsable libère ensuite le lot en quarantaine. Le rejeu de la commande initiale ne modifie ni cette décision ni le nombre de palettes. C’est une répétition locale sur données synthétiques. Il reste à démontrer la perte du poste, l’indépendance du support, les temps de reprise, la charge industrielle et le fonctionnement sur Windows vierge sans outils de développement.
