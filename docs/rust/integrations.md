# Raccorder un logiciel au serveur de stock Rust

Les raccordements sont désactivés par défaut. Le serveur privé du poste Windows ne monte jamais ces routes. Le site d’une entreprise doit placer le serveur web derrière son accès HTTPS contrôlé. Préparer l’installation, vérifier l’identité de sa base et protéger les fichiers de configuration avant toute activation.

## Mise en service

1. Réserver un secret aléatoire d’au moins 32 caractères dans le coffre de l’installation. Fournir ce secret au processus web par `INTEGRATION_API_KEY_PEPPER` et définir `INTEGRATION_API_ENABLED=true`. Toute activation invalide empêche le démarrage. Aucun secret d’exemple n’est livré.
2. Redémarrer le service web. Un administrateur humain connecté ouvre **Intégrations**, renseigne le logiciel, le motif et son mot de passe. Sélectionner uniquement les droits nécessaires.
3. Copier immédiatement le secret affiché une seule fois dans le coffre du logiciel autorisé. Envoyer un seul en-tête `X-API-Key` ou `Authorization: Bearer`, sans cookie, uniquement sur la connexion protégée. Ne jamais placer la clé dans une URL.
4. Si le logiciel a le droit de diagnostic, vérifier `GET /api/integrations/v1/ping`. Contrôler ensuite le périmètre sur un stock de recette avant de raccorder le site réel.

Le serveur conserve une empreinte HMAC-SHA-256 du secret. Le remplacement de la clé conserve l’acteur technique, l’échéance et les quotas. Une révocation est définitive. L’expiration impose la création d’un nouveau raccordement si la rotation n’a pas été faite à temps. Changer le secret d’installation invalide toutes les clés existantes. L’administration web permet le remplacement des clés encore actives sans relire leur secret antérieur.

## Accès et vérifications

| Portée | Opérations sous `/api/integrations/v1` |
| --- | --- |
| `health:read` | Vérifier le raccordement par `GET /ping` |
| `stock:read` | Consulter palettes, cases, racks, carte, calcul de sortie, propositions, scan et suggestions |
| `stock:write` | Créer une palette, retrouver une création, déplacer, confirmer une sortie |
| `stock:correct` | Corriger une palette avec motif, version et UUID de confirmation |
| `sync:read` | Lire `GET /changes` et reprendre une lecture interrompue |

Les quatre routes d’administration utilisent une session humaine sous `/api/integrations/admin`. La liste est paginée par 50 clients. Les écritures de création, rotation et révocation exigent le mot de passe de l’administrateur et son jeton CSRF. Les comptes techniques ne peuvent ni se connecter au site ni recevoir d’invitation.

L’adresse contrôlée est le pair TCP réel, jamais un en-tête de transfert. La limite du service est de 12 000 demandes par minute et par pair. Derrière un proxy le pair est le proxy. Y appliquer aussi le filtrage des adresses clientes. En base, `integration_clients.allowed_ips` peut contenir des réseaux CIDR autorisés, vide par défaut. La liste n’est pas éditable dans cet écran. Chaque client a une limite de 60 à 10 000 demandes par minute et de 1 à 10 000 000 par jour UTC. Une rotation ou un redémarrage ne remet pas les compteurs en base à zéro.

## Reprise après coupure

Pour une écriture, conserver exactement la clé d’intention et la demande avant l’envoi. Un rejeu par le même logiciel, même après rotation, restitue la première réponse. Les colonnes d’origine des mouvements et des audits gardent le raccordement et la clé qui ont réellement écrit. Les opérations du navigateur gardent des valeurs nulles.

Pour le flux, appeler `GET /changes?limit=100` puis reprendre avec `cursor` égal à `nextCursor`. Les filtres `kind` et `eventType` doivent rester constants pendant ce parcours. La taille de page va de 1 à 500. Enregistrer le curseur seulement après traitement réussi, y compris si la page filtrée est vide. Continuer tant que `hasMore` vaut vrai. Dédupliquer par le couple `kind` et `id` après incident. Un ancien curseur temporel accepté déclenche une reprise depuis le début.

La migration `027_integrations.sql` inscrit les événements dans une file atomique. Un lecteur numérote jusqu’à mille événements déjà validés par transaction. Un mouvement commencé plus tôt mais validé plus tard reste donc visible. Le flux ne contient ni clés ni paramètres d’accès.

## Vérification locale

Le scénario `tests/support/integrations.rs` utilise le routeur de l’application et un serveur PostgreSQL éphémère. Il exerce deux logiciels simulés, les droits, la rotation, le rejeu de création, le scan, le déplacement, la correction, la révocation, la limite quotidienne et deux transactions terminées dans l’ordre inverse. Il ne valide ni un logiciel tiers réel ni un proxy d’entreprise.

```powershell
node scripts/rust-postgres.mjs -- cargo test --offline --locked --manifest-path backend/Cargo.toml -p stock-api --test workflow -- --include-ignored
```
