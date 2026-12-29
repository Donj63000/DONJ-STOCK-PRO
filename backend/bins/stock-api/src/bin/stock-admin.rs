//! Je sépare l’initialisation explicite du stock de son utilisation quotidienne.
#[tokio::main]
async fn main() -> std::process::ExitCode {
    platform::report(execute().await)
}

/// Le mot de passe est transmis sur l’entrée standard. Je refuse de l’afficher
/// sur une console ou de l’inscrire dans les arguments visibles du processus.
async fn execute() -> Result<(), platform::Failure> {
    use platform::{Failure, Service};
    use std::io::{IsTerminal, Read};
    let args = std::env::args().skip(1).collect::<Vec<_>>();
    if !matches!(args.as_slice(),[cmd] if cmd=="bootstrap"||cmd=="populate-trial"||cmd=="populate-persistent-trial"||cmd=="pallet-numbers"||cmd=="export-business"||cmd=="export-business-parts"||cmd=="reconstruct-export")
    {
        return platform::administration(stock_api::SCHEMA).await;
    }
    let service = Service::Stock;
    let identity = service.identity()?;
    let owner = platform::connect(&service.read("ADMIN_DATABASE_URL")?).await?;
    stock_api::SCHEMA
        .verify_admin(&owner, identity, &service.read("RUNTIME_ROLE")?)
        .await?;
    if args[0] == "export-business-parts" {
        // Le manifeste est l'ultime fichier publié. Son empreinte peut être
        // conservée séparément avant toute copie vers le destinataire.
        let directory = service.read("EXPORT_DIRECTORY")?;
        let (id, length, hash) = stock_api::administrative_export_parts(
            &owner,
            identity,
            std::path::Path::new(&directory),
        )
        .await?;
        println!(
            "Manifeste donj-stock-{id}.manifest.json vérifié. {length} octets de données. SHA-256 du manifeste {hash}."
        );
    } else if args[0] == "reconstruct-export" {
        // Aucune reconstruction n'est choisie par défaut. La commande refuse
        // un export inconnu de l'audit de cette installation.
        let directory = service.read("EXPORT_DIRECTORY")?;
        let id = uuid::Uuid::parse_str(&service.read("EXPORT_ID")?).map_err(|_| Failure::Config)?;
        let (length, hash) =
            stock_api::reconstruct_export(&owner, identity, std::path::Path::new(&directory), id)
                .await?;
        println!("Fichier donj-stock-{id}.json reconstitué. {length} octets. SHA-256 {hash}.");
    } else if args[0] == "export-business" {
        // La destination n'est jamais implicite. Aucune donnée n'est écrite
        // avant le contrôle de l'identité, du schéma et du rôle propriétaire.
        let directory = service.read("EXPORT_DIRECTORY")?;
        let (id, length, hash) =
            stock_api::administrative_export(&owner, identity, std::path::Path::new(&directory))
                .await?;
        println!("Fichier donj-stock-{id}.json vérifié. {length} octets. SHA-256 {hash}.");
    } else if args[0] == "pallet-numbers" {
        // Je mesure la consommation réelle, y compris les numéros abandonnés
        // lors d'une opération annulée. La lecture ne réserve aucun identifiant.
        let (used, left) = sqlx::query_as::<_, (i64, i64)>(
            "SELECT p.last_value - s.seqstart + p.is_called::int,
                    s.seqmax - p.last_value + (NOT p.is_called)::int
             FROM public.pallet_code_seq p CROSS JOIN pg_catalog.pg_sequence s
             WHERE s.seqrelid='public.pallet_code_seq'::regclass",
        )
        .fetch_one(&owner)
        .await?;
        println!("Numéros consommés {used}. Numéros encore disponibles {left}.");
    } else if args[0] == "bootstrap" {
        if std::io::stdin().is_terminal() {
            return Err(Failure::Config);
        }
        let mut secret = String::new();
        std::io::stdin()
            .take(259)
            .read_to_string(&mut secret)
            .map_err(|_| Failure::Config)?;
        stock_api::bootstrap(
            &owner,
            &service.read("ADMIN_USERNAME")?,
            secret.trim_end_matches(['\r', '\n']),
        )
        .await?;
        println!("Compte initial créé.");
    } else if args[0] == "populate-persistent-trial" {
        stock_api::trial::populate_persistent(&owner, identity).await?;
        println!("Stock d’essai persistant, quais et contrôle qualité prêts.");
    } else {
        stock_api::trial::populate(&owner, identity).await?;
        println!("Stock d’essai prêt.");
    }
    owner.close().await;
    Ok(())
}
