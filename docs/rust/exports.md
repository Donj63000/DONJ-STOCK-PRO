# Restituer les données du stock Rust

## Reprise d’un import

Les sept types sont les unités, les familles, les formats, les catégories de stockage, les supports, les produits et le stock initial. Un fichier CSV est limité à 200 lignes de données et 250 000 octets UTF-8. Les caractères accentués peuvent occuper plusieurs octets.

Conserver l’identifiant du rapport de prévisualisation. Une erreur de ligne bloque le lot entier. Relire le rapport avant la validation. Si un autre opérateur modifie le catalogue entre les deux étapes, refaire l’aperçu à partir du fichier initial. Après une coupure, retrouver le rapport par `GET /api/imports/{id}` et réutiliser la confirmation initiale. La reprise d’un lot déjà validé restitue son résultat sans créer de seconde palette.

## Petit export depuis le navigateur

Un responsable du stock ou un administrateur peut préparer jusqu’à cinq fichiers actifs par auteur. Chaque auteur est seul autorisé à retrouver et télécharger ses fichiers. La validité est de 24 heures. Le serveur retire les octets expirés lors de la prochaine préparation de cet auteur et conserve la preuve d’audit. Prévoir une purge planifiée séparée si le site impose une suppression physique à l’échéance.

Le téléchargement contrôle les octets, la longueur, les compteurs et l’empreinte SHA-256 du paquet par rapport à l’audit d’origine. Un paquet altéré est refusé. Au-delà de 100 000 lignes cumulées ou de 25 Mio, demander une extraction administrative. Aucune URL publique ne donne accès aux fichiers.

## Extraction par parties

L’administrateur d’installation prépare un dossier privé vide et protégé sur un système qui accepte les liens physiques, par exemple NTFS. Réserver au moins la place nécessaire pour le fichier final **et** les parties, plus une marge pour le fonctionnement du serveur. Utiliser les paramètres de connexion propriétaire, de rôle et d’identité de la même installation que pour [l’initialisation](../../README.md). Ne jamais placer un mot de passe dans la ligne de commande. L’outil refuse un dossier relatif ou redirigé.

1. Renseigner `DONJ_STOCK_EXPORT_DIRECTORY` avec le chemin absolu du dossier existant. Lancer `stock-admin export-business-parts`.
2. Conserver séparément le nom et l’empreinte du manifeste affichés. L’arrivée de fichiers `.part` seuls ne signifie pas que l’extraction est terminée. Attendre la fin de la commande et la présence du manifeste `donj-stock-{id}.manifest.json`.
3. Renseigner `DONJ_STOCK_EXPORT_ID` avec l’UUID du nom entre `donj-stock-` et `.manifest.json`. Lancer `stock-admin reconstruct-export` sur la même installation. Le dossier doit contenir le manifeste et toutes les parties correspondantes.
4. Comparer la longueur et le SHA-256 affichés pour `donj-stock-{id}.json` aux champs `byteLength` et `sha256` du manifeste. Transmettre uniquement par un canal autorisé par le site. Appliquer la politique locale de conservation aux trois types de fichiers. L’expiration du navigateur ne concerne pas ce dossier.

Les morceaux de 16 Mio au plus sont des tranches d’octets. Ils peuvent couper un caractère UTF-8. Ne pas les ouvrir, les reconvertir ou les concaténer dans un éditeur de texte. Le manifeste `DONJ_STOCK_PARTS_V1` contient l’ordre, la taille et l’empreinte de chaque tranche, le dictionnaire, les nombres de lignes, les exclusions et l’identifiant de l’instantané PostgreSQL. Il est publié en dernier après relecture des parties et enregistrement de l’empreinte dans l’audit. En cas d’interruption de l’extraction, isoler les fragments et relancer une nouvelle extraction. Ne jamais associer deux identifiants.

Une reconstitution interrompue peut être relancée avec le même identifiant et les mêmes parties intactes. L’outil vérifie le manifeste contre l’audit de l’installation avant de lire les parties puis relit le fichier intégral avant publication. Une partie absente, altérée ou échangée bloque la publication. Un fichier final déjà présent est conservé sans écrasement.

Le résultat est un JSON `RACKPRO_BUSINESS_JSON_V2` issu d’une transaction `REPEATABLE READ`. Les positions, lignes de palettes, quantités, masses, mouvements, commandes, transferts et missions correspondent au même instant, même pendant des déplacements. Les grands entiers et les décimaux doivent rester en précision exacte. Le fichier contient des données métier et des identités historiques sensibles. Les secrets d’authentification, les clés techniques et les outils de l’éditeur en sont exclus. Cette restitution permet le rapprochement des données. Pour rétablir un serveur, utiliser la sauvegarde PostgreSQL prévue à cet effet.

## Vérification reproductible

Les deux commandes utilisent un serveur PostgreSQL 18 jetable. La première couvre les sept imports, les seuils, l’autorisation des exports, la non-régression des liens entre missions, commandes et transferts, l’expiration et les altérations. La seconde valide les deux commandes administratives et rapproche le JSON avec un jeu synthétique déterministe, en continuant à déplacer deux palettes pendant l’extraction.

```powershell
node scripts/rust-postgres.mjs -- cargo test --offline --locked --manifest-path backend/Cargo.toml -p stock-api --test workflow -- --include-ignored
node scripts/rust-postgres.mjs -- cargo test --offline --locked --manifest-path backend/Cargo.toml -p stock-api --test business_export --features volume-test -- --include-ignored --nocapture
```

Le profil de développement génère 4 000 palettes et 40 000 mouvements. Pour 100 000 palettes et un million de mouvements, ajouter `--release` avant le séparateur `--` de la seconde commande, en dehors de toute autre recette de charge. Prévoir la place pour la base, son journal, les index, les parties et le JSON. Ces simulations ne mesurent ni la performance du site client ni celle de sa sauvegarde.

## Résultats de l’exercice local du 29 décembre 2026

Le scénario de développement a rapproché 4 000 palettes et 40 000 mouvements sur 41 tables. Les quatre parties représentaient 51 766 529 octets. L’extraction et sa relecture ont pris 4,68 s. La reconstitution et le rapprochement ont pris 7,39 s.

Le profil optimisé a généré 100 000 créations et neuf corrections de mesure par palette, sur PostgreSQL 18 jetable. Le chargement, la validation et le comptage des données ont pris 422,83 s. La demande du navigateur a été refusée sans créer de fichier. L’outil d’administration a ensuite réalisé les opérations suivantes.

| Opération | Résultat |
| --- | --- |
| Extraction de l’instantané et relecture | 78 parties de 16 Mio au plus, 1 293 268 887 octets au total, 56,97 s |
| Activité pendant l’extraction | Deux déplacements validés par l’API après apparition de la première partie et avant la fin de la préparation |
| État courant après déplacement | 1 000 002 mouvements et deux palettes à la version 11 |
| Reconstitution et rapprochement | 16,71 s pour 41 tables, 100 000 palettes et 1 000 000 de mouvements correspondant à l’état antérieur |
| Totaux rapprochés | 20 000 000 kg nets, 5 000 000 pièces |

Les deux tests du profil optimisé ont réussi en 500,14 s au total, préparation comprise. Le contrôle a donné l’empreinte SHA-256 `74b6cc379b1c6d301c53f5b8aecda51f101251dfaf823d6369bc6ad810d712f0` pour ce JSON précis. Une autre exécution change les identifiants et les horodatages. Les données synthétiques et les parties ont été retirées après la lecture.

La vérification de liens entre commandes, transferts et missions porte sur le scénario métier séparé. Le scénario du million utilise des mesures de charge synthétiques et deux mouvements en parallèle. Il ne valide pas le débit d’un million d’écritures par l’API ou un redémarrage après panne.
