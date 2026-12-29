# DONJ STOCK PRO en images

[Retour au projet](../../README.md) · [Reproduire les premiers gestes](guide-terrain.md) · [Préparer une commande](outbound-transfers.md)

Ces captures proviennent des versions web et Windows. Elles utilisent plusieurs jeux de données fictives. Ouvrez une image pour examiner les détails à sa taille d’origine.

## Prendre son poste

L’accueil donne accès aux gestes courants. Pour rechercher une palette sans parcourir les menus, ouvrez **Recherche stock**. Pour examiner son emplacement, choisissez **Ouvrir la carte**.

![Accueil web de la démonstration avec les raccourcis de l’opérateur](screenshots/accueil.png)

## Identifier une palette et confirmer son déplacement

Le scan retrouve la palette, son adresse et son état. Le stock reste inchangé pendant la sélection de la destination.

![Une palette de cartons identifiée par le scanner dans l’allée Z9, en profondeur 05](screenshots/scan.png)

Sur le poste Windows, l’opérateur vient de confirmer un autre déplacement. La nouvelle adresse de la palette se termine par **P03**. Le bandeau de confirmation et la fiche indiquent la même position.

![Déplacement confirmé dans l’application Windows vers la travée A1, niveau 1, position P03](screenshots/mouvement.png)

## Repérer un obstacle avant une sortie

### Accès libre

Dans la travée A1, le cariste peut aborder la palette par le côté. La fiche de la case sélectionnée indique **Passage dégagé**.

![Vue latérale du rack A1 et détail de la palette disponible](screenshots/rack-libre.png)

### Stockage en profondeur

Dans B1, le cariste entre par **P01**. Il veut atteindre la palette en **P04**, mais une autre charge occupe **P03**. La fiche donne le code de la palette à retirer en premier.

![Entrée du rack profond B1 et détail de la palette bloquée en P04](screenshots/rack-profond.png)

### Lecture sur petit écran

Le schéma 2D montre le même cas dans une fenêtre de 390 × 844 pixels. Au niveau du sol, les deux premières places sont libres, P03 est l’obstacle et P04 la cible.

<p align="center">
  <img src="screenshots/accessibilite.png" width="320" alt="Schéma 2D de la file B1 avec les positions libres, la palette obstacle et la cible au sol">
</p>

## Contrôler un lot

Le responsable retrouve le lot en quarantaine au quai Q01. Il peut vérifier les palettes concernées et leur historique avant de motiver sa décision.

![Écran Windows de contrôle qualité avec un lot en quarantaine et sa palette au quai Q01](screenshots/qualite.png)

## Préparer une commande

Pour une demande de **800 pièces**, la première proposition couvre la quantité exacte. Les deux autres entraîneraient un surplus de 200 pièces ou un manque de 600. Le préparateur peut comparer les options avant de réserver la palette et le quai E01.

![Choix des palettes entières, sélection du quai d’expédition et bilan de la quantité demandée](screenshots/commande.png)

## Parcourir un entrepôt simulé

Cette vue rapprochée montre une partie d’un secteur pendant un essai local sur un jeu de 100 000 palettes fictives et 125 000 positions. La carte charge les secteurs séparément. Les performances restent à vérifier sur le matériel du site.

![Vue 3D rapprochée de plusieurs travées occupées dans le secteur d’essai](screenshots/volume.png)
