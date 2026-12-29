# Préparation, départ client et transfert

## Garanties communes

Les commandes sont décidées dans PostgreSQL par le service Rust de l’installation. Une entreprise utilise sa propre base. Les emplacements, les quais et les réservations sont vérifiés dans la transaction avant mutation. Les valeurs commerciales sont conservées en millièmes d’unité. Le poids ne remplace jamais une quantité. Le client React présente les résultats de l’API et garde l’intention du poste pour les confirmations incertaines.

| Action | Consultation | Opérateur | Cariste | Responsable | Administrateur |
| --- | --- | --- | --- | --- | --- |
| Lire les demandes et les règles | Oui | Oui | Oui | Oui | Oui |
| Créer une demande de sortie | Non | Oui | Oui | Oui | Oui |
| Demander les suggestions d’une commande, vérifier les écarts et réserver | Non | Non | Non | Oui | Oui |
| Modifier les règles et confirmer une dérogation | Non | Non | Non | Oui | Oui |
| Exécuter la préparation et le chargement autorisés | Non | Non | Oui | Oui | Oui |
| Gérer les comptes et les accès | Non | Non | Non | Non | Oui |

Contrôler sur le serveur les droits réels du compte utilisé. Pour un poste partagé, fermer la session avant chaque relève. Une opération en suspens reste rattachée à l’installation et à la personne qui l’a préparée.

## Deux règles indépendantes par installation

Les deux interdictions sont actives à l’installation. Le responsable ouvre **Demandes de sortie** pour modifier la politique en indiquant son motif. Les versions antérieures sont conservées.

| Question | Choix possibles | Vérification |
| --- | --- | --- |
| Une référence demandée dépasse-t-elle le besoin ? | Interdiction, limite absolue par produit et unité, accord motivé | Pour 150 cartons demandés et 152 retenus, la limite de 2 couvre l’écart exact. Une limite de 1,999 ne suffit pas. |
| Une référence non demandée accompagne-t-elle la livraison ? | Interdiction ou accord motivé distinct | La présence de film additionnel reste à traiter même quand les cartons sont acceptés. |

Une demande incomplète garde le reliquat. Les quantités parties et déjà affectées entrent dans le prochain calcul. Pour une palette mixte sélectionnée sur plusieurs lignes, toutes ses quantités ne comptent qu’une fois. L’aperçu est lié à une version et aux palettes sélectionnées. Un changement de choix invalide l’aperçu. Une nouvelle politique oblige le responsable à vérifier une réservation existante avant le départ.

1. Lire `/outbound-orders/policy`, créer la demande et demander les suggestions de la ligne. Les suggestions seules ne déplacent rien.
2. Relire le total par `/outbound-orders/{id}/preview`. Attribuer une place de départ à chaque palette. La réservation sur `/allocate` se fait avec la version de commande et les deux accords applicables.
3. Démarrer la préparation, suivre la mission, lire source et destination puis remettre les obstacles. Contrôler le quai et la palette avant `/load`. Une palette chargée n’est pas encore partie.
4. Si les règles ont changé, obtenir la nouvelle décision par `/approve`. Relire chaque charge et son quai avant `/depart`. En cas de perte de réponse, rejouer la même intention. Une annulation ne doit jamais recréditer les quantités déjà parties.

## Transfert interne

Une expédition interne conserve la palette et ses lignes. Le départ libère la source et crée un transit. L’accusé du destinataire est distinct du contrôle de la charge. Lire le bon site et l’adresse complète, y compris si l’allée existe également au départ. En cas de manque, ouvrir l’écart sans inventer d’emplacement. Une réception tardive ou endommagée impose la vérification du quai et de l’état. Le rapprochement compare les deux sites, les transits et les quais en comptant chaque identité une seule fois.

## Contrôles de non-régression

Les scénarios Rust `tests/support/transfers.rs` et `tests/support/outbound.rs` utilisent la même palette fictive pour contrôler le transfert, les écarts, l’accord du responsable, deux réservations concurrentes, la préparation, les mauvaises lectures, le départ et le rejeu. Le test du paquet web vérifie en plus que la réservation du premier démarrage est exploitable après réouverture. Les scripts sont destinés aux bases jetables uniquement.
