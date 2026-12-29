# DONJ STOCK PRO · Serveur web Windows x64

## Avant de commencer

Ce dossier est destiné à une évaluation isolée sur données fictives. Il contient l’API Rust, son outil d’administration, le client web compilé et un modèle de frontal. PostgreSQL 18, PowerShell 7 et Caddy sont à fournir sur le site. L’activation d’un domaine, les certificats, la sauvegarde hors machine et les essais de panne relèvent de l’administrateur du site. Conserver une installation, une base, un nom DNS et des clés distincts par entreprise. N’exposer que le répertoire `web` via le frontal.

Vérifier l’empreinte de l’archive reçue par un canal indépendant, puis les fichiers de `SHA256SUMS`. Installer dans un nouveau dossier réservé à l’administrateur. Contrôler `edition.txt`. L’édition `company` démarre vide. L’édition `trial` contient uniquement des exemples fictifs après sa préparation. Elles ne s’échangent pas et ne partagent aucun stockage. Refuser toute ancienne base.

## Préparation par l’administrateur

1. Créer une base PostgreSQL vide appartenant à un rôle de préparation dédié. Créer un deuxième rôle de connexion sans privilège d’administration, sans création de rôles ou de bases, sans appartenance au premier. Limiter CONNECT à cette installation. Préférer une base locale au serveur de stock. Pour une base distante, vérifier chaîne de confiance, identité du serveur et chiffrement intégral avant tout test.
2. Préparer un identifiant UUID v4 unique et stable dans `DONJ_STOCK_INSTALLATION_ID`. Le sauvegarder avec le mode et les paramètres de l’installation. Fournir par gestion sécurisée des secrets `DONJ_STOCK_ADMIN_DATABASE_URL`, `DONJ_STOCK_RUNTIME_ROLE` et `DONJ_STOCK_ADMIN_USERNAME`. Ne jamais coller les secrets dans une commande, ce guide ou le dossier servi.
3. Depuis le répertoire racine du paquet, exécuter `./start.ps1 -Action Initialize` dans une session de préparation dédiée. Le mot de passe initial est saisi au clavier et transmis à l’outil par son entrée standard. Utiliser un mot de passe unique. L’outil appelle `stock-admin init`, `bootstrap`, et seulement en essai `populate-persistent-trial`.
4. Si l’initialisation s’interrompt, garder le journal sans secret et identifier la dernière étape réussie. En cas de compte déjà créé, ne pas en forcer un autre. Le responsable peut reprendre uniquement le peuplement d’un essai identifié avec `./stock-admin.exe populate-persistent-trial`. Fermer la session privilégiée.

## Exploitation et connexion

Dans un compte de service sans les paramètres de préparation, fournir `DONJ_STOCK_INSTALLATION_ID`, `DONJ_STOCK_DATABASE_URL` du rôle d’exécution, `DONJ_STOCK_PORT` pour le port local de l’API, `DONJ_STOCK_WEB_PROFILE` et `DONJ_STOCK_WEB_ORIGIN`. Le nom DNS en minuscules inclut le schéma HTTPS, sans barre finale, chemin ou paramètre. Exemple fictif `https://stock.example.test`. Ajouter le port uniquement s’il diffère de 443. Laisser `DONJ_STOCK_WEB_PORT` absent.

| Profil | Règle à vérifier |
| --- | --- |
| `intranet` | Limiter l’accès au réseau prévu. `DONJ_STOCK_MFA_POLICY` vaut `optional`, `admins` ou `all`. Préférer les comptes nominatifs et un second facteur. |
| `hosted` | Exiger `DONJ_STOCK_MFA_POLICY=all`. Contrôler l’enrôlement individuel et la révocation. Valider les restrictions réseau du client et le frontal avant toute exposition. |

L’enrôlement nécessite `DONJ_STOCK_MFA_KEY`, soit 32 octets aléatoires encodés en Base64 standard. La conserver hors du dossier et séparément des sauvegardes. Une perte de cette clé empêche de relire les facteurs enregistrés. Préparer deux administrateurs distincts. Vérifier l’horloge et garder les intégrations désactivées tant que leur usage n’est pas défini.

- Lancer `./start.ps1 -Action Verify` puis `./start.ps1 -Action Serve`. La liaison de l’API reste limitée à 127.0.0.1. Ne jamais exposer directement le port applicatif. Utiliser une seule instance d’écriture.
- Le compte distinct du frontal a besoin de l’origine et du port, sans les identifiants PostgreSQL ni la clé MFA. Dans la racine du paquet, adapter les certificats du site, exécuter `caddy validate --config Caddyfile --adapter caddyfile` puis démarrer le service validé avec ce répertoire de travail. Pour un réseau fermé, employer l’autorité interne approuvée par les postes. Ne jamais désactiver la vérification des certificats.
- Contrôler `/health/ready` et `/api/health/ready` en HTTPS puis tester la connexion, la fermeture et la perte d’accès à la base. Vérifier la transmission de Host et du protocole par le [frontal Caddy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy). Les deux témoins de session sont marqués Secure sur les profils HTTPS. [Attributs de session HTTP](https://developer.mozilla.org/fr/docs/Web/HTTP/Reference/Headers/Set-Cookie).
- Un redémarrage ordinaire reprend uniquement l’étape Serve. Suivre ensuite le [guide terrain](guide-terrain.md).

## Protection et incident

Configurer des sauvegardes chiffrées hors machine, leur surveillance et une restauration d’exercice avant de saisir un vrai stock. Le profil professionnel vise une perte maximale de cinq minutes avec archivage continu des journaux PostgreSQL et une reprise en deux heures. Le profil renforcé vise une réplication synchrone avec aucune confirmation perdue et une reprise en quinze minutes. Ces objectifs exigent un second hôte et des exercices mesurés. [Réplication et serveurs de secours PostgreSQL](https://www.postgresql.org/docs/18/warm-standby.html).

En cas de réponse incertaine, suspendre les nouveaux mouvements concernés. Conserver l’intention du poste et l’heure du dernier accusé. Isoler l’ancien écrivain. Restaurer sur un hôte distinct protégé avec la bonne identité, les rôles et les clés. Vérifier la copie avec Verify puis rapprocher les derniers mouvements du journal, les palettes, les missions et les emplacements physiques. Essayer un mouvement fictif sur la copie d’exercice. L’autorisation de reprise exige une seule instance habilitée et un responsable identifié. Si la copie ou le rôle de l’ancien serveur reste incertain, maintenir le blocage des écritures.
