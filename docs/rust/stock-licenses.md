# Provenance des dépendances de DONJ STOCK PRO

Le [relevé par composant](stock-dependencies.json) décrit les deux fichiers de verrouillage de la **copie autonome**. Les noms, versions et empreintes viennent du verrou Cargo ou pnpm. Les libellés de licence viennent des fichiers `Cargo.toml` et `package.json` présents localement. Les sources et le runtime web, les outils de compilation, les tests et les variantes multiplateformes ont des périmètres différents.

La [préversion Windows 0.1.0 alpha 1](https://github.com/Donj63000/DONJ-STOCK-PRO/releases/tag/v0.1.0-alpha.1) fournit le fichier [NOTICES-DONJ-0.1.0.txt](https://github.com/Donj63000/DONJ-STOCK-PRO/releases/download/v0.1.0-alpha.1/NOTICES-DONJ-0.1.0.txt). Il réunit les notices disponibles pour les neuf dépendances web de production, le graphe Rust de Windows x64, la bibliothèque standard Rust et PostgreSQL. Les notices Electron, Chromium et Node.js accompagnent leurs composants dans l’installation. Le relevé du dépôt inclut aussi les dépendances de test et les autres plateformes. Il ne garantit pas l’exhaustivité des mentions de toutes les bibliothèques natives.

## Résultat de la lecture locale

| Périmètre | Versions verrouillées | Licence relevée | Métadonnées indisponibles | Licence indiquée, fichier de notice non confirmé à la racine |
| --- | ---: | ---: | ---: | ---: |
| Bibliothèques Rust de crates.io | 232 | 218 | 14 | 2 |
| Modules npm du client et des outils | 429 | 373 | 56 | 21 |
| Ensemble | 661 | 591 | 70 | 23 |

Les variantes manquantes concernent notamment des architectures différentes du Windows x64 testé. Le relevé n’invente aucune licence à partir d’une autre version. Chaque ligne `metadata-absent` demande une vérification sur la plateforme visée ou l’établissement de son absence du livrable. Une ligne `notice-unconfirmed` invite à examiner aussi les sous-dossiers et les fichiers de documentation. C’est notamment le cas de `crc-catalog` et `r-efi` côté Rust.

Les expressions contenant plusieurs conditions jointes, certaines syntaxes anciennes, exceptions ou licences à examiner sont signalées par `terms-review` sur 13 versions Rust et 5 npm. Cela concerne par exemple `ring`, `matchit`, les bibliothèques Unicode et `lightningcss`. Une désignation de licence par le paquet ne permet pas à elle seule de trancher une obligation de diffusion.

## Dépendances déclarées pour le navigateur

Ces neuf versions sont atteignables depuis les dépendances hors développement du client web. Leur fichier de licence a été trouvé localement. Vérifier la liste finale sur les modules effectivement incorporés par Vite, ainsi que les textes à reproduire dans les dossiers Windows et web.

| Paquet | Version | Expression déclarée |
| --- | --- | --- |
| @zxing/browser | 0.2.0 | MIT |
| @zxing/library | 0.22.0 | Apache-2.0 |
| @zxing/text-encoding | 0.9.0 | Unlicense OR Apache-2.0 |
| lucide-react | 1.18.0 | ISC |
| react | 19.2.7 | MIT |
| react-dom | 19.2.7 | MIT |
| scheduler | 0.27.0 | MIT |
| three | 0.184.0 | MIT |
| ts-custom-error | 3.3.1 | MIT |

## Composants externes et vérifications à conserver

- **Electron 43.5.0**. Le paquet npm déclare MIT. Les deux fichiers `LICENSE` et `LICENSES.chromium.html` du moteur local sont présents et leurs SHA-256 sont relevés séparément. Vérifier leur présence dans chaque édition assemblée avant remise. Les composants intégrés à Chromium ne sont pas individuellement comptés dans les 429 modules npm.
- **PostgreSQL 18.4-2 Windows x64**. L’empreinte de l’archive locale a correspondu à celle du préparateur. Son index contient `pgsql/server_license.txt` et `pgsql/commandlinetools_3rd_party_licenses.txt`. Rapprocher ces documents du contenu réellement livré, dont les DLL tierces. Le JSON donne la référence attendue de l’archive. Les versions d’un PostgreSQL indépendant sur un serveur d’entreprise restent à relever sur place.
- **Outillage et ressources**. Identifier séparément les outils natifs, bibliothèques système, éventuel frontal web indépendant, polices, logo et illustrations effectivement remis. Vérifier le droit d’utiliser le logo et les notices nécessaires selon la distribution choisie. Le fichier `LICENSE` du projet porte sur les éléments originaux de son titulaire.

## Relire le relevé

Les sections `cratesIo` et `npm` donnent les versions exactes, l’intégrité du verrou, le libellé de licence, les noms de notices trouvés et les éléments à revoir. La rubrique `usage` distingue le client (`web`), la chaîne Electron (`electron`) et les outils de construction ou de test. Elle décrit le graphe des dépendances, sans déduire qu’un outil est redistribué. Les bibliothèques Rust recensées incluent aussi les composants de compilation, test ou plateforme qui peuvent être éliminés du binaire.

Pour vérifier l’association de ce relevé à une copie, comparer les SHA-256 des fichiers `backend/Cargo.lock` et `pnpm-lock.yaml` avec `cargoLockSha256` et `pnpmLockSha256`. Comparer les composants réellement distribués aux mentions réunies pour chaque support avant d’autoriser sa remise.
