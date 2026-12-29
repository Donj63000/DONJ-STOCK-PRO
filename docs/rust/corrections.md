# Rectifier une palette ou reclasser une partie du stock

Le responsable de stock ou l’administrateur utilise **Corriger une palette** pour rectifier une saisie. Dans la fiche du stock, **Reclasser une partie du contenu** sépare par exemple deux colis abîmés du reste du même lot. Ces gestes laissent la palette à sa place. Une palette réservée, en transfert ou utilisée dans une mission doit d’abord sortir de ce processus.

## Décisions du responsable

- **Erreur de mesure ou d’étiquette.** Relire la fiche, corriger la valeur et expliquer le motif en 3 à 240 caractères. Une référence SSCC documentaire ne crée aucune association de scan externe. Le serveur vérifie la catégorie, le gabarit, la charge de la case et de la travée, ou les limites du quai. Rectifier une pesée ne vaut pas contrôle de réception.
- **Qualité sur une partie de ligne.** Saisir la quantité dans l’unité d’origine. Si la ligne est pesée, peser aussi la portion. Pour la totalité, la masse existante est reprise. Une ligne sans masse reste sans masse. La qualité commune du lot reste indépendante et une décision locale ne lève jamais son blocage.
- **Date de lot inconnue.** La première date fournie en réception ou en correction est tracée et devient visible sur les autres palettes du même lot. Il est ensuite impossible de la remplacer par une date différente. Les lectures historiques gardent les informations disponibles au moment du mouvement.
- **Réponse perdue.** Vérifier le résultat conservé avant tout nouvel envoi. Un rejeu utilise le même corps et la même clé. Si une autre personne a déplacé ou modifié la palette avant la validation, recharger la fiche et vérifier le nouvel état.

## Contrat API

Les chemins sont relatifs à la racine du serveur ou à son préfixe `/api`. Les écritures sous session exigent la protection CSRF. Les deux confirmations exigent une clé `idempotencyKey` UUID v4, un motif et la version `expectedVersion` lue. Préciser le site dans une installation multisite.

| Méthode et route | Résultat |
| --- | --- |
| `POST /pallets/{code}/corrections` | Fiche complète corrigée, identifiants du mouvement et de l’audit |
| `GET /pallets/{code}/correction-intents/{key}` | Confirmation de cet auteur ou `null` si absente |
| `GET /pallets/{code}/reclassification-lines` | Version et identifiants des lignes actives, qualités locale et effective |
| `POST /pallets/{code}/reclassifications` | Version, lignes, identifiants source, destination, mouvement et audit |
| `GET /pallets/{code}/reclassification-intents/{key}` | Résultat d’origine du reclassement, même après fusion ultérieure |

La migration `023_corrections.sql` ajoute des identifiants stables aux lignes et aux affectations des caractéristiques. Les anciennes lignes restent datées et protégées contre toute réécriture. La correction est rattachée aux anciens et nouveaux lots. Le reclassement contrôle les totaux par produit, unité, lot et date en millièmes entiers.

## Vérification reproductible

Le scénario de `backend/bins/stock-api/tests/support/corrections.rs` utilise une travée de recette dédiée. Il crée deux palettes, complète une date commune, teste le rejeu, la concurrence, le refus d’une surcharge, les droits, la quarantaine, la séparation puis la fusion d’une ligne mesurée et la vérification des preuves. Il ne valide ni une pesée physique ni un lecteur réel.

```powershell
node scripts/rust-postgres.mjs -- cargo test --offline --locked --manifest-path backend/Cargo.toml -p stock-api --test workflow -- --include-ignored
node apps/web/node_modules/vitest/vitest.mjs run --root apps/web src/EditPalletView.recovery.spec.tsx src/PalletReclassificationPanel.spec.tsx src/palletComposition.spec.ts
```
