DONJ STOCK PRO • Windows 64 bits

Ouvrir DonjStockPro.exe depuis un dossier local dont l'accès est réservé au compte Windows de l'opérateur.
Le titre indique l'édition. L'essai crée un premier stock fictif puis conserve vos modifications.
L'édition Entreprise démarre sans stock, catalogue ni site. Ce poste autonome ouvre un compte administrateur local.
Privilégier la version serveur pour partager un stock entre plusieurs utilisateurs.

Premiers gestes dans l’édition d’essai, sur des données fictives uniquement
1. Dans « Mouvement de palette », charger PAL-2026-000001, vérifier la position P01
   et préparer la destination DEPOT-RESERVE-A1-01-N1-P03. Vérifier les adresses avant de confirmer.
2. Dans « Qualité des lots », sélectionner ESSAI-CONTROLE-Q01. Une seule palette en quarantaine
   est au quai Q01. Les six palettes des racks ne sont pas concernées.
3. Fermer puis rouvrir le logiciel pour vérifier que la première palette est bien en P03.
   La réception R01 et l’expédition E01 sont disponibles pour d’autres exercices.

Les données sont dans DONJ-STOCK-PRO-trial-data ou DONJ-STOCK-PRO-company-data, près de l'application.
Le compte Windows, le dossier et les secrets locaux doivent rester protégés. Activer le chiffrement du disque.
Ne jamais envoyer le dossier utilisé, déplacer le stock à chaud ni placer la base sur un partage réseau.
Après une fermeture, contrôler la mention « Arrêt des services confirmé » dans logs/donj-stock-pro.log.
En cas de doute après une coupure, conserver le dossier et rapprocher les mouvements avant de reprendre.

Protection
L'archive quotidienne locale est vérifiée intégralement. Les 14 dernières générations saines sont conservées.
Elle ne protège pas de la perte du PC. Une alerte indique si la copie externe reste à configurer.
Avant le premier mouvement réel, faire configurer protection.json par la personne responsable du poste.
Le support doit être extérieur au PC et accessible en écriture. La clé aléatoire de 32 octets doit être
conservée séparément sur un autre support sécurisé, avec une copie de secours hors du poste.
Prévoir une politique de rétention sur le support externe et tester la restauration sur un poste isolé.
Les copies externes sont tentées au démarrage puis toutes les cinq minutes au plus pendant l'ouverture.
Objectif de fraîcheur par défaut de 15 minutes. Une alerte ou une limitation apparaît dans le titre en cas de retard.
Le guide de préparation et de reprise accompagne le code dans docs/rust/windows-autonome.md.
