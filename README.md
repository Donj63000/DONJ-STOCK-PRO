# DONJ STOCK PRO

> [!IMPORTANT]
> **Projet en cours de développement. Le logiciel n’est pas terminé.** Cette préversion est destinée aux essais sur données fictives. Son utilisation en production reste à qualifier.

**[Télécharger l’installateur Windows x64](https://github.com/Donj63000/DONJ-STOCK-PRO/releases/download/v0.1.0-alpha.1/install.exe)** · [Préversion 0.1.0 alpha 1 et empreinte SHA-256](https://github.com/Donj63000/DONJ-STOCK-PRO/releases/tag/v0.1.0-alpha.1) · [Guide d’installation](apps/installer/LIRE-AVANT-INSTALLATION.txt)

**Gestion de stock par palette pour Windows et le web, développée par Donj Dev.** Suivez une palette depuis sa réception jusqu’au départ du camion, retrouvez sa position dans le rack et consultez l’historique de ses mouvements.

[Galerie de 9 captures](docs/rust/screenshots.md) · [Guide terrain](docs/rust/guide-terrain.md) · [Serveur Rust](backend/bins/stock-api/src/main.rs) · [Interface React](apps/web/src/App.tsx) · [Application Windows](apps/desktop/src/main.ts)

![Accueil de DONJ STOCK PRO avec la carte de l’entrepôt et les actions de scan, de recherche et de déplacement](docs/rust/screenshots/accueil.png)

## Essayer sur Windows

Sur un PC Windows x64 équipé de .NET Framework 4.8, choisissez **Logiciel et serveur**, laissez le partage décoché puis sélectionnez **Démonstration**. Sept palettes fictives permettent d’essayer les mouvements et la vue 3D. L’édition **Mon entreprise** prépare un espace distinct sans palette, avec le nom, le site, la zone et l’unité de votre choix.

Le même assistant propose **Serveur seul** pour héberger le stock et **Logiciel seul** pour rejoindre un serveur existant. Le serveur dépend de la session Windows du responsable. Le partage sur le réseau interne exige une configuration HTTPS. Consultez le [fonctionnement de l’assistant et les instructions de compilation](apps/installer/README.md).

L’exécutable est **non signé**. Vérifiez son empreinte avant de l’ouvrir. Utilisez un dossier neuf sur disque NTFS, avec un chemin sans accent pour PostgreSQL. L’assistant ne reprend pas une ancienne base.

## Ce que vous pouvez essayer

| Sur le terrain | Dans le logiciel |
| --- | --- |
| Réceptionner et ranger | Saisir ou scanner la palette, contrôler ses mesures et confirmer une case disponible. |
| Trouver une palette | Chercher une référence, un lot ou une adresse et examiner l’accès en 2D ou en 3D. |
| Préparer un départ | Vérifier les palettes entières, les surplus et les articles hors commande. Suivre la mission de retrait et de remise des obstacles. |
| Transférer et inventorier | Suivre les charges en transit, déclarer un dommage ou un manque et justifier un recomptage. |

### Deux modes de stockage

| Accès libre · A1 | Stockage en profondeur · B1 |
| --- | --- |
| [![Carte 3D de la travée A1, accessible sur le côté](docs/rust/screenshots/rack-libre.png)](docs/rust/screenshots/rack-libre.png) | [![Carte 3D de la travée B1, entrée au sol en P01 et palette bloquée en P04](docs/rust/screenshots/rack-profond.png)](docs/rust/screenshots/rack-profond.png) |
| La palette sélectionnée est accessible depuis l’allée. | Le cariste voit l’entrée P01 et la palette qui bloque le passage. |

Pour une première visite, suivre les quatre gestes du [guide terrain](docs/rust/guide-terrain.md). Dans le rack profond B1, la palette en P03 bloque celle de P04. L’exemple montre comment consulter l’obstacle avant de préparer une sortie.

## Architecture

Le serveur Rust avec Axum et PostgreSQL valide chaque mouvement et conserve son historique. L’interface React et TypeScript présente les cartes et guide les opérateurs. L’application Windows utilise Electron pour démarrer les services locaux. Chaque entreprise dispose de son installation et de sa propre base.

## Conditions d’utilisation

La [licence Donj Dev à code source accessible](LICENSE) autorise l’utilisation professionnelle, les modifications et le partage gratuit avec les sources, les mentions et l’identification des changements. Elle permet de facturer notamment l’installation, l’assistance et les adaptations sur mesure. La revente du logiciel, sa location et l’accès payant en ligne exigent une autorisation distincte. Consulter le texte intégral et les notices des composants tiers.

## Préparer une compilation

Prévoir Rust et Cargo compatibles avec `backend/Cargo.toml`, Node.js 22, pnpm 11 et les outils natifs de construction du poste. Les versions de référence sont dans `.nvmrc` et le champ `packageManager` du fichier `package.json`. Les fichiers de verrouillage fixent les dépendances. Leur récupération initiale nécessite un accès aux registres ou un cache complet.

```powershell
pnpm install --frozen-lockfile
cargo build --manifest-path backend/Cargo.toml -p stock-api --locked
pnpm -r run build
```

Le serveur `stock-api` et l’outil d’administration `stock-admin` sont produits dans `backend/target/debug`. La compilation web produit `apps/web/dist`. Le code Electron compilé dans `apps/desktop/dist` nécessite aussi les ressources Windows décrites dans le [guide de fabrication Windows](docs/rust/windows-autonome.md).

Sous Windows, préparer les deux dossiers du [serveur web](docs/rust/web.md) depuis les exécutables de développement par `node scripts/rust-web.mjs debug`. Pour une fabrication optimisée, lancer `node scripts/rust-web.mjs release` après mise en cache des dépendances Rust. Le fabricant recompile les binaires avec les chemins de développement remappés.

## Vérifier sur des données de test

```powershell
cargo test --manifest-path backend/Cargo.toml --locked --workspace
pnpm -r run test
pnpm run test:postgres
```

Pour la dernière commande, prévoir PostgreSQL 18 et indiquer son dossier de binaires par le chemin absolu `DONJ_TEST_PG_BIN_DIR`. Le lanceur crée un serveur éphémère local. Ne jamais diriger une recette vers une base d’entreprise. Les tests de charge sont facultatifs et demandent un espace disque supplémentaire.

## Expliquer le travail aux responsables

- [Vérifier la provenance et les mentions des composants](docs/rust/stock-licenses.md)
- [Prendre le poste en main](docs/rust/guide-terrain.md)
- [Préparer une commande ou un transfert](docs/rust/outbound-transfers.md)
- [Documenter un essai sur site](docs/rust/pilot.md)
- [Corriger et reclasser une palette](docs/rust/corrections.md)
- [Importer, exporter et rapprocher le stock](docs/rust/exports.md)
- [Autoriser un raccordement technique](docs/rust/integrations.md)

Une installation entreprise doit rester séparée de la démonstration. Prévoir des comptes nominatifs, un accès HTTPS contrôlé, la sauvegarde et un essai de restauration avant tout stock réel. La réussite d’une compilation ne constitue pas une qualification terrain.
