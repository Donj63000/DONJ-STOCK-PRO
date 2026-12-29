//! Je restaure un stock fictif de version 012 sur une base dédiée avant de le
//! faire évoluer. La source et ses preuves restent disponibles pour comparaison.
use platform::{Failure, Identity, Schema, Service};
use sqlx::PgPool;
use std::{
    env,
    io::Write,
    path::PathBuf,
    process::{Command, Stdio},
    sync::OnceLock,
};
use stock_api::SCHEMA;
use uuid::Uuid;
#[path = "support/http.rs"]
mod http;
#[path = "upgrade/numbering.rs"]
mod numbering;
#[path = "upgrade/recovery.rs"]
mod recovery;

/// Les deux bases, leurs rôles et les outils natifs viennent du lanceur de tests.
/// Je confirme également le marqueur avec le serveur avant toute opération.
struct TestDb {
    pool: PgPool,
    url: String,
    name: String,
    role: String,
    password: String,
    port: u16,
}

impl TestDb {
    async fn open(suffix: &str, prefix: &str) -> Self {
        let url = env::var(format!("DONJ_TEST_UPGRADE_{suffix}DATABASE_URL")).unwrap();
        let (credentials, host) = url
            .strip_prefix("postgresql://")
            .unwrap()
            .split_once("@127.0.0.1:")
            .unwrap();
        let (role, password) = credentials.split_once(':').unwrap();
        let (port, name) = host.split_once('/').unwrap();
        let port = port.parse::<u16>().unwrap();
        let hex = |s: &str, len| s.len() == len && s.bytes().all(|c| c.is_ascii_hexdigit());
        assert!(port != 0 && hex(password, 64));
        assert!(role.strip_prefix(prefix).is_some_and(|s| hex(s, 24)));
        assert!(name.strip_prefix("donj_test_").is_some_and(|s| hex(s, 24)));
        let pool = platform::connect(&url).await.unwrap();
        let marker = env::var("DONJ_TEST_CLUSTER_MARKER").unwrap();
        assert!(hex(&marker, 48));
        assert!(sqlx::query_scalar::<_, bool>(
            "SELECT current_setting('cluster_name')=$1 AND current_database()=$2 AND current_user=$3")
            .bind(marker).bind(name).bind(role).fetch_one(&pool).await.unwrap());
        Self {
            pool,
            name: name.into(),
            role: role.into(),
            password: password.into(),
            port,
            url,
        }
    }

    /// Aucun secret n'apparaît dans les arguments ou le journal de la recette.
    fn postgres(&self, tool: &str) -> Command {
        let bin = PathBuf::from(env::var_os("DONJ_TEST_PG_BIN_DIR").unwrap());
        assert!(bin.is_absolute());
        let mut cmd = Command::new(bin.join(format!("{tool}{}", env::consts::EXE_SUFFIX)));
        cmd.env("PGHOST", "127.0.0.1")
            .env("PGPORT", self.port.to_string())
            .env("PGUSER", &self.role)
            .env("PGPASSWORD", &self.password)
            .env("PGCONNECT_TIMEOUT", "5")
            .args(["--no-password", "--dbname", &self.name]);
        cmd
    }

    /// J'utilise le binaire réellement distribué pour confirmer la séparation des modes init, verify et upgrade.
    fn admin(&self, id: Identity, runtime: &str, args: &[&str]) -> bool {
        Command::new(env!("CARGO_BIN_EXE_stock-admin"))
            .env("DONJ_STOCK_INSTALLATION_ID", id.id.to_string())
            .env("DONJ_STOCK_MODE", id.mode)
            .env("DONJ_STOCK_RUNTIME_ROLE", runtime)
            .env("DONJ_STOCK_ADMIN_DATABASE_URL", &self.url)
            .args(args)
            .stdin(Stdio::null())
            .output()
            .unwrap()
            .status
            .success()
    }
}

/// Les tables ajoutées après 015 n'existaient pas encore. Je fige les droits,
/// les séquences et les tables de l'époque pour ne jamais les déduire du dernier binaire.
const V15: Schema = Schema {
    service: Service::Stock,
    scripts: SCHEMA.scripts.split_at(15).0,
    sequences: &[
        "receipts_id_seq",
        "receipt_code_seq",
        "receiving_positions_id_seq",
        "label_print_jobs_id_seq",
        "pallet_code_seq",
        "pallets_physical_id_seq",
        "racks_id_seq",
        "zones_ordinal_seq",
    ],
    tables: &[
        "accounts",
        "sessions",
        "access_links",
        "catalogue_entries",
        "label_print_jobs",
        "pallet_first_label_requests",
        "pallet_characteristics",
        "pallet_characteristic_assignments",
        "receipts",
        "receiving_positions",
        "receipt_actions",
        "external_code_aliases",
        "stock_alert_preferences",
        "company_settings",
        "sites",
        "zones",
        "pallet_supports",
        "quantity_units",
        "products",
        "racks",
        "locations",
        "pallets",
        "movements",
        "pallet_lines",
        "map_updates",
    ],
    grants: &[
        (
            "receipts,public.receiving_positions",
            "SELECT,INSERT,UPDATE(version,status)",
        ),
        ("receipt_actions", "SELECT,INSERT"),
        (
            "stock_alert_preferences",
            "SELECT,INSERT(user_id,expiry_days,show_dates,show_blocked,show_missions),UPDATE(expiry_days,show_dates,show_blocked,show_missions,updated_at)",
        ),
        (
            "external_code_aliases",
            "SELECT,INSERT,UPDATE(archived_at,archived_by,archive_reason)",
        ),
        (
            "pallets",
            "UPDATE(gross_g,height_mm,receipt_state,receiving_position_id)",
        ),
        (
            "pallet_characteristics",
            "SELECT,INSERT(label),UPDATE(label,version,updated_at,archived_at,archived_by,archive_reason)",
        ),
        (
            "pallet_characteristic_assignments",
            "SELECT,INSERT(pallet_id,characteristic_id,slot_no,created_by)",
        ),
        (
            "label_print_jobs",
            "SELECT,INSERT,UPDATE (status,completed_at,completed_by,completion_reason,verified_code)",
        ),
        ("pallet_first_label_requests", "SELECT,INSERT"),
        ("company_settings", "SELECT,UPDATE (company_name,version)"),
        ("sites,public.zones", "SELECT,INSERT"),
        ("pallet_lines", "INSERT"),
        (
            "products",
            "SELECT,INSERT(reference,name,unit_id,family_id,format_id),UPDATE(reference,name,unit_id,family_id,format_id,version,archived_at)",
        ),
        (
            "quantity_units",
            "SELECT,INSERT(label),UPDATE(label,version,archived_at)",
        ),
        (
            "catalogue_entries",
            "SELECT,INSERT(kind,label),UPDATE(label,version,archived_at)",
        ),
        (
            "pallet_supports",
            "SELECT,INSERT(label,width_mm,depth_mm,height_mm),UPDATE(label,width_mm,depth_mm,height_mm,version,archived_at)",
        ),
        (
            "accounts,public.racks,public.locations,public.pallet_lines",
            "SELECT",
        ),
        ("sessions", "SELECT,INSERT,DELETE"),
        (
            "accounts",
            "INSERT,UPDATE (password_hash,roles,active,version,mfa_box,mfa_pending_until,mfa_session,mfa_last_step,mfa_reset)",
        ),
        ("access_links", "SELECT,INSERT,DELETE"),
        ("racks,public.locations", "INSERT"),
        ("pallets", "SELECT,INSERT,UPDATE (location_id,version)"),
        ("movements", "SELECT,INSERT"),
        // PostgreSQL exige un droit UPDATE pour verrouiller une ressource physique.
        (
            "racks",
            "UPDATE (revision,updated_at,attested,attested_by,attested_at,attestation_source,limit_g)",
        ),
        (
            "locations",
            "UPDATE(status,width_mm,depth_mm,height_mm,limit_g,x_mm,y_mm,z_mm,override_reason)",
        ),
        ("map_updates", "SELECT"),
    ],
};

/// J'exclus le repère de carte apparu en 014 et les privilèges de mesure ajoutés en 013.
fn old_schemas() -> (Schema, Schema) {
    static GRANTS: OnceLock<Vec<(&str, &str)>> = OnceLock::new();
    let v13 = Schema {
        scripts: &V15.scripts[..13],
        tables: V15.tables.strip_suffix(&["map_updates"]).unwrap(),
        grants: V15
            .grants
            .strip_suffix(&[("map_updates", "SELECT")])
            .unwrap(),
        ..V15
    };
    let grants = GRANTS.get_or_init(|| {
        v13.grants
            .iter()
            .map(|&(tables, privileges)| {
                if tables == "racks" && privileges.contains("attested_at") {
                    (tables, "UPDATE (revision,updated_at)")
                } else {
                    (tables, privileges)
                }
            })
            .collect()
    });
    (
        Schema {
            scripts: &SCHEMA.scripts[..12],
            grants,
            ..v13
        },
        v13,
    )
}

/// La copie ne partage aucune table avec la source. Seuls les comptes sont repris
/// à l'identique pour restaurer les privilèges PostgreSQL de l'installation.
fn restore(source: &TestDb, copy: &TestDb) {
    assert_ne!(source.name, copy.name);
    assert_eq!(source.role, copy.role);
    let backup = source
        .postgres("pg_dump")
        .arg("--format=custom")
        .output()
        .unwrap();
    assert!(backup.status.success() && !backup.stdout.is_empty());
    let mut restore = copy
        .postgres("pg_restore")
        .args(["--single-transaction", "--exit-on-error"])
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    restore
        .stdin
        .take()
        .unwrap()
        .write_all(&backup.stdout)
        .unwrap();
    assert!(restore.wait().unwrap().success());
}

/// Je compare positions, quantités, versions, preuves du rejeu et auteur de chaque opération.
async fn evidence(pool: &PgPool) -> serde_json::Value {
    sqlx::query_scalar(
        "SELECT jsonb_build_array(
       (SELECT jsonb_agg(p ORDER BY p.id) FROM public.pallets p),
       (SELECT jsonb_agg(l ORDER BY l.pallet_id,l.line_no) FROM public.pallet_lines l),
       (SELECT jsonb_agg(m ORDER BY m.id) FROM public.movements m),
       (SELECT jsonb_agg(a ORDER BY a.event_id) FROM public.audit_events a))",
    )
    .fetch_one(pool)
    .await
    .unwrap()
}

/// Je vérifie le refus de réparer un historique manquant ou modifié, y compris si
/// le nombre de lignes ressemble encore à celui d'une version acceptée.
async fn refusals(copy: &TestDb, id: Identity, runtime: &str, old: Schema) {
    let owner = &copy.pool;
    assert!(!copy.admin(id, runtime, &["init"]));
    assert!(!copy.admin(id, runtime, &["upgrade"]));
    assert!(!copy.admin(id, &copy.role, &["upgrade", "--backup-verified"]));
    // Un journal cohérent ne rend pas compatible une base partagée avec une autre application.
    sqlx::query("CREATE TABLE public.foreign_witness(value int)")
        .execute(owner)
        .await
        .unwrap();
    assert_eq!(
        V15.upgrade(owner, id, runtime).await,
        Err(Failure::Incompatible)
    );
    sqlx::query("DROP TABLE public.foreign_witness")
        .execute(owner)
        .await
        .unwrap();
    for foreign in [
        Identity {
            id: Uuid::new_v4(),
            ..id
        },
        Identity {
            mode: "company",
            ..id
        },
    ] {
        assert_eq!(
            V15.upgrade(owner, foreign, runtime).await,
            Err(Failure::Incompatible)
        );
    }
    let previous: String =
        sqlx::query_scalar("SELECT checksum FROM public.donj_migrations WHERE revision=7")
            .fetch_one(owner)
            .await
            .unwrap();
    for change in [
        "UPDATE public.donj_migrations SET checksum=repeat('0',64) WHERE revision=7",
        "DELETE FROM public.donj_migrations WHERE revision=7",
    ] {
        sqlx::query(change).execute(owner).await.unwrap();
        assert_eq!(
            V15.upgrade(owner, id, runtime).await,
            Err(Failure::Incompatible)
        );
        sqlx::query(
            "INSERT INTO public.donj_migrations(revision,checksum) VALUES(7,$1)
            ON CONFLICT(revision) DO UPDATE SET checksum=EXCLUDED.checksum",
        )
        .bind(&previous)
        .execute(owner)
        .await
        .unwrap();
    }
    // Une erreur très tardive de droits doit aussi annuler les deux scripts, leurs preuves et leurs effets.
    let permissions_missing = Schema {
        grants: old.grants,
        ..V15
    };
    assert_eq!(
        permissions_missing.upgrade(owner, id, runtime).await,
        Err(Failure::Incompatible)
    );
    old.verify_admin(owner, id, runtime).await.unwrap();
    assert!(sqlx::query_scalar::<_,bool>("SELECT to_regclass('public.map_updates') IS NULL
        AND NOT EXISTS(SELECT FROM pg_attribute WHERE attrelid='public.racks'::regclass AND attname='attested_at')")
        .fetch_one(owner).await.unwrap());
}

/// Aucun test standard n'a accès à ces bases. Le lanceur crée, contrôle et ferme lui-même le cluster.
#[tokio::test]
#[ignore = "Utiliser scripts/rust-postgres.mjs et --include-ignored"]
async fn upgrade_restored_stock_only() {
    let source = TestDb::open("", "donj_test_").await;
    let copy = TestDb::open("COPY_", "donj_test_").await;
    let app = TestDb::open("COPY_APP_", "donj_app_").await;
    let id = Identity::new(Service::Stock, &Uuid::new_v4().to_string(), "trial").unwrap();
    let runtime = &app.role;
    let (old, v13) = old_schemas();
    let password = format!("Essai!9{}", Uuid::new_v4());
    old.initialize(&source.pool, id, runtime).await.unwrap();
    stock_api::bootstrap(&source.pool, "responsable", &password)
        .await
        .unwrap();
    // La démo actuelle fait appel aux vues de qualité et de réservation de 027.
    // Je construis donc l'échantillon de restauration au format historique,
    // uniquement dans la base 012 vierge créée et vérifiée par ce test.
    sqlx::raw_sql(r#"
        INSERT INTO public.sites(code,name) VALUES ('DEPOT','Entrepôt de contrôle');
        INSERT INTO public.zones(site_id,code,name) SELECT id,'RESERVE','Réserve' FROM public.sites;
        INSERT INTO public.pallet_supports(label,width_mm,depth_mm) VALUES('Standard',1200,800);
        INSERT INTO public.quantity_units(label) VALUES('pièce');
        INSERT INTO public.products(reference,name,unit_id) SELECT 'REF','Article',id FROM public.quantity_units;
        INSERT INTO public.racks(site_id,zone_id,zone_ordinal,code,mode,levels,depths,x_span,y_span,z_span,limit_g,
            available,attested,attested_by,attestation_source,geometry_defaults)
        SELECT z.site_id,z.id,z.ordinal,'DEPOT-RESERVE-A1-01','FREE',1,6,
            int8range(-1300,1300),int8range(0,13200),int8range(0,3600),4000000,
            true,true,a.id,'Recette historique','{"xStepMm":0,"yStepMm":1100}'::jsonb
            FROM public.zones z CROSS JOIN public.accounts a;
        INSERT INTO public.locations(rack_id,code,level_no,depth_no,width_mm,depth_mm,height_mm,limit_g,x_mm,y_mm,z_mm)
            SELECT id,code||'-N1-P0'||n,1,n,1300,1000,1800,800000,0,500+(n-1)*1100,900
            FROM public.racks CROSS JOIN generate_series(1,6) n;
        INSERT INTO public.pallets(code,location_id,status,gross_g,width_mm,depth_mm,height_mm,support_id)
            SELECT 'PAL-2026-00000'||l.depth_no,l.id,'IN_STOCK',218000,1200,800,1200,s.id
            FROM public.locations l CROSS JOIN public.pallet_supports s;
        INSERT INTO public.pallet_lines(pallet_id,line_no,reference,unit,quantity_milli,net_g,unit_id)
            SELECT p.id,1,'REF',u.label,800000,200000,u.id FROM public.pallets p CROSS JOIN public.quantity_units u;
        INSERT INTO public.movements(id,pallet_id,actor_id,to_id,kind,intention,request,result)
            SELECT gen_random_uuid(),p.id,a.id,p.location_id,'CREATE',gen_random_uuid(),'{}','{}'
            FROM public.pallets p CROSS JOIN public.accounts a;
        INSERT INTO public.audit_events(actor_id,operation,subject_id) SELECT actor_id,'CREATE',id FROM public.movements;
    "#).execute(&source.pool).await.unwrap();
    let expected = evidence(&source.pool).await;
    assert_eq!(expected[0].as_array().unwrap().len(), 6);
    restore(&source, &copy);
    old.verify(&app.pool, id).await.unwrap();
    assert_eq!(evidence(&copy.pool).await, expected);
    assert_eq!(
        SCHEMA.verify(&app.pool, id).await,
        Err(Failure::Incompatible)
    );
    refusals(&copy, id, runtime, old).await;
    assert_eq!(evidence(&copy.pool).await, expected);
    // Deux administrateurs demandent le même changement. Un seul effectue réellement la mise à niveau.
    let (a, b) = tokio::join!(
        v13.upgrade(&copy.pool, id, runtime),
        v13.upgrade(&copy.pool, id, runtime)
    );
    assert_ne!(a.unwrap(), b.unwrap());
    v13.verify(&app.pool, id).await.unwrap();
    // Supprimer la dernière ligne laisse un préfixe apparemment exact. La colonne
    // et le déclencheur déjà présents doivent suffire à interdire toute réapplication.
    let checksum: String = sqlx::query_scalar(
        "DELETE FROM public.donj_migrations WHERE revision=14 RETURNING checksum",
    )
    .fetch_one(&copy.pool)
    .await
    .unwrap();
    assert_eq!(
        V15.upgrade(&copy.pool, id, runtime).await,
        Err(Failure::Incompatible)
    );
    sqlx::query("INSERT INTO public.donj_migrations(revision,checksum) VALUES(14,$1)")
        .bind(checksum)
        .execute(&copy.pool)
        .await
        .unwrap();
    let v14 = Schema {
        scripts: &SCHEMA.scripts[..14],
        ..V15
    };
    assert!(v14.upgrade(&copy.pool, id, runtime).await.unwrap());
    // Je rapproche la copie du plafond à six chiffres sans jamais ramener son compteur en arrière.
    sqlx::query("SELECT count(nextval('public.pallet_code_seq')) FROM generate_series(100,999998)")
        .execute(&copy.pool)
        .await
        .unwrap();
    assert!(V15.upgrade(&copy.pool, id, runtime).await.unwrap());
    assert!(!V15.upgrade(&copy.pool, id, runtime).await.unwrap());
    // Le candidat est exclusivement destiné à une installation neuve.
    // Le binaire actuel doit refuser cette copie ancienne avant toute écriture.
    assert!(!copy.admin(id, runtime, &["upgrade", "--backup-verified"]));
    assert_eq!(
        old.upgrade(&copy.pool, id, runtime).await,
        Err(Failure::Incompatible)
    );
    V15.verify(&app.pool, id).await.unwrap();
    assert!(
        sqlx::query_scalar::<_, bool>(
            "SELECT has_column_privilege('public.racks','attested_at','UPDATE')
       AND has_table_privilege('public.map_updates','SELECT')
       AND NOT has_table_privilege('public.map_updates','UPDATE')
       AND NOT has_table_privilege('public.movements','DELETE,UPDATE')"
        )
        .fetch_one(&app.pool)
        .await
        .unwrap()
    );
    assert_eq!(evidence(&app.pool).await, expected);
    // Les essais HTTP emploient le schéma courant et un autre couple de rôles.
    // Je ne raccorde jamais une ancienne installation au serveur de production.
    let fresh = TestDb::open("FRESH_", "donj_test_").await;
    let client = TestDb::open("FRESH_APP_", "donj_app_").await;
    let new_id = Identity::new(Service::Stock, &Uuid::new_v4().to_string(), "trial").unwrap();
    SCHEMA
        .initialize(&fresh.pool, new_id, &client.role)
        .await
        .unwrap();
    stock_api::bootstrap(&fresh.pool, "responsable", &password)
        .await
        .unwrap();
    stock_api::trial::populate(&fresh.pool, new_id)
        .await
        .unwrap();
    assert!(fresh.admin(new_id, &client.role, &["upgrade", "--backup-verified"]));
    assert!(fresh.admin(new_id, &client.role, &["upgrade", "--backup-verified"]));
    sqlx::query("SELECT count(nextval('public.pallet_code_seq')) FROM generate_series(100,999998)")
        .execute(&fresh.pool)
        .await
        .unwrap();
    recovery::exercise(&client.pool, new_id, &password).await;
    numbering::exercise(&fresh, &client, new_id, &password).await;
    assert_eq!(evidence(&source.pool).await, expected);
    old.verify_admin(&source.pool, id, runtime).await.unwrap();
}
