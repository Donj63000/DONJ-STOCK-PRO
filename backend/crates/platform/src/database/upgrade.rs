//! Je limite les évolutions aux installations Rust dont la version de départ
//! est connue et vérifiable. Un journal simplement raccourci ne suffit jamais.
use super::{Schema, has_identity, valid_role};
use crate::{Failure, Identity, Service};
use sqlx::{PgConnection, PgPool};

impl Schema {
    /// La révision 1 du journal crée l'identité commune. Les numéros 012 à 015
    /// désignent les scripts du stock, sans compter cette première révision.
    fn predecessor(self, version: usize) -> Result<Self, Failure> {
        if version == self.scripts.len() {
            return Ok(self);
        }
        match (self.service, version, self.scripts.len()) {
            // Je conserve les fiches du premier registre et ne crée que les tables privées manquantes.
            (Service::Control, 1, 2) => Ok(Self {
                scripts: &self.scripts[..1],
                tables: &["companies", "installations"],
                ..self
            }),
            (Service::Stock, 12, 13)
            | (Service::Stock, 12 | 13, 14)
            | (Service::Stock, 12..=14, 15) => Ok(Self {
                scripts: &self.scripts[..version],
                tables: if version < 14 {
                    self.tables
                        .strip_suffix(&["map_updates"])
                        .unwrap_or(self.tables)
                } else {
                    self.tables
                },
                ..self
            }),
            _ => Err(Failure::Incompatible),
        }
    }

    /// L'administrateur a arrêté les applications et validé une copie restaurée.
    /// Le même verrou que pour init sérialise les interventions concurrentes.
    /// Un second appel après une perte de réponse ne rejoue pas les scripts.
    pub async fn upgrade(
        self,
        pool: &PgPool,
        id: Identity,
        runtime: &str,
    ) -> Result<bool, Failure> {
        if id.service != self.service || !valid_role(runtime) {
            return Err(Failure::Config);
        }
        let mut tx = pool.begin().await?;
        sqlx::query("SELECT pg_advisory_xact_lock(17430612, 1)")
            .execute(&mut *tx)
            .await?;
        if !has_identity(&mut tx).await? || !protected_metadata(&mut tx, runtime).await? {
            return Err(Failure::Incompatible);
        }
        sqlx::query(
            "LOCK TABLE public.donj_identity, public.donj_migrations IN SHARE ROW EXCLUSIVE MODE",
        )
        .execute(&mut *tx)
        .await?;
        let count = sqlx::query_scalar::<_, i64>("SELECT count(*) FROM public.donj_migrations")
            .fetch_one(&mut *tx)
            .await?;
        let version = usize::try_from(count - 1).map_err(|_| Failure::Incompatible)?;
        let previous = self.predecessor(version)?;
        // Je vérifie l'identité, le mode, le rôle et chaque empreinte avant le premier changement.
        previous.inspect(&mut tx, id, Some(runtime)).await?;
        previous.check_version(&mut tx, runtime).await?;
        if version == self.scripts.len() {
            tx.commit().await?;
            return Ok(false);
        }
        // Ces noms sont exclusivement ceux des tables du binaire. Les écritures
        // applicatives ne peuvent pas se glisser au milieu de la mise à niveau.
        let tables = previous.tables.join(", public.");
        sqlx::query(&format!(
            "LOCK TABLE public.audit_events, public.{tables} IN SHARE ROW EXCLUSIVE MODE"
        ))
        .execute(&mut *tx)
        .await?;
        previous.check_version(&mut tx, runtime).await?;
        self.apply_after(&mut tx, version + 1).await?;
        self.grant_runtime(&mut tx, runtime).await?;
        self.inspect(&mut tx, id, Some(runtime)).await?;
        self.check_version(&mut tx, runtime).await?;
        tx.commit().await?;
        Ok(true)
    }

    /// Je compare les marqueurs réels aux scripts déclarés. Par exemple, supprimer
    /// la preuve 013 ne rend pas une installation équipée de sa colonne compatible avec 012.
    async fn check_version(self, db: &mut PgConnection, runtime: &str) -> Result<(), Failure> {
        // Une ancienne application à côté de la nouvelle dans le même schéma ou
        // une séquence de numéros absente interdit de prétendre à une mise à niveau sûre.
        // La file des intégrations n'est alimentée que par un déclencheur du
        // propriétaire. Sa séquence doit exister sans être utilisable par l'API.
        let protected_feed = self.service == Service::Stock && self.scripts.len() >= 27;
        let owned = sqlx::query_scalar::<_, bool>(
            "SELECT count(*) FILTER (WHERE c.relkind='r')=cardinality($1::text[])+3
             AND count(*) FILTER (WHERE c.relkind='S')=cardinality($2::text[])+$4::boolean::integer
             AND bool_and(c.relowner=current_user::regrole AND CASE
                 WHEN c.relkind='S' AND $4 AND c.relname='integration_feed_pending_id_seq'
                   THEN c.oid=pg_get_serial_sequence('public.integration_feed','pending_id')::regclass
                     AND NOT has_sequence_privilege($3::name,c.oid,'USAGE,SELECT,UPDATE')
                 WHEN c.relkind='S'
                THEN c.relname::text=ANY($2) AND has_sequence_privilege($3::name,c.oid,'USAGE')
                  AND NOT has_sequence_privilege($3::name,c.oid,'UPDATE')
                ELSE c.relkind='r' AND (c.relname::text=ANY($1)
                    OR c.relname IN ('donj_identity','donj_migrations','audit_events')) END)
             FROM pg_class c WHERE c.relnamespace='public'::regnamespace
             AND c.relkind IN ('r','S','f','p')",
        )
        .bind(self.tables)
        .bind(self.sequences)
        .bind(runtime)
        .bind(protected_feed)
        .fetch_one(&mut *db)
        .await?;
        if !owned {
            return Err(Failure::Incompatible);
        }
        Ok(())
    }

    /// Le serveur et sa sonde refont ces contrôles sans rien modifier. Voir un
    /// journal 014 sans son déclencheur pourrait laisser une carte périmée.
    pub(super) async fn check_stock_features(
        self,
        db: &mut PgConnection,
        runtime: &str,
    ) -> Result<(), Failure> {
        let valid = sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT FROM pg_index WHERE indexrelid=to_regclass('public.pallet_page_order')
                AND indrelid='public.pallets'::regclass AND indisvalid AND indisready)
             AND EXISTS(SELECT FROM pg_trigger WHERE tgrelid='public.locations'::regclass
                AND tgname='validate_slot_bounds' AND tgenabled IN ('O','A'))
             AND (to_regprocedure('public.check_depth_order()') IS NOT NULL)=$1
             AND (to_regclass('public.rack_measurement_history') IS NOT NULL)=$1
             AND EXISTS(SELECT FROM pg_trigger WHERE tgrelid='public.locations'::regclass
                AND tgname='validate_depth_order')=$1
             AND EXISTS(SELECT FROM pg_attribute WHERE attrelid='public.racks'::regclass
                AND attname='attested_at' AND NOT attisdropped)=$1
             AND (to_regclass('public.map_updates') IS NOT NULL)=$2
             AND (to_regprocedure('public.refresh_map_cursor()') IS NOT NULL)=$2
             AND EXISTS(SELECT FROM pg_trigger WHERE tgrelid='public.audit_events'::regclass
                AND tgname='map_committed_changes')=$2
             AND EXISTS(SELECT FROM pg_sequence WHERE seqrelid=to_regclass('public.pallet_code_seq')
                AND seqmax=CASE WHEN $3 THEN 999999999 ELSE 999999 END
                AND seqstart=100 AND seqincrement=1 AND NOT seqcycle)
             AND (to_regprocedure('public.format_pallet_code(timestamptz,bigint)') IS NOT NULL)=$3
             AND EXISTS(SELECT FROM pg_constraint WHERE conrelid='public.pallets'::regclass
                AND conname='pallet_code_format' AND convalidated)=$3
             AND EXISTS(SELECT FROM pg_constraint WHERE conrelid='public.label_print_jobs'::regclass
                AND conname='pallet_label_code_format' AND convalidated)=$3",
        )
        .bind(self.scripts.len() >= 13)
        .bind(self.scripts.len() >= 14)
        .bind(self.scripts.len() >= 15)
        .fetch_one(&mut *db)
        .await?;
        if !valid {
            return Err(Failure::Incompatible);
        }
        if self.scripts.len() >= 13 {
            let attestation = sqlx::query_scalar::<_, bool>(
                "SELECT has_column_privilege($1::name,'public.racks','attested_at','UPDATE')
                 AND EXISTS(SELECT FROM pg_trigger WHERE tgrelid='public.locations'::regclass
                    AND tgname='validate_depth_order' AND tgenabled IN ('O','A')
                    AND tgfoid='public.check_depth_order()'::regprocedure)",
            )
            .bind(runtime)
            .fetch_one(&mut *db)
            .await?;
            if !attestation {
                return Err(Failure::Incompatible);
            }
        }
        if self.scripts.len() >= 14 {
            // Le serveur peut lire les repères de la carte. Leur écriture passe uniquement par l'audit.
            let cursor = sqlx::query_scalar::<_, bool>(
                "SELECT has_table_privilege($1::name,'public.map_updates','SELECT')
                 AND NOT has_any_column_privilege($1::name,'public.map_updates','INSERT,UPDATE')
                 AND NOT has_table_privilege($1::name,'public.map_updates','DELETE,TRUNCATE')
                 AND EXISTS(SELECT FROM pg_trigger WHERE tgrelid='public.audit_events'::regclass
                    AND tgname='map_committed_changes' AND tgenabled IN ('O','A')
                    AND tgfoid='public.refresh_map_cursor()'::regprocedure)",
            )
            .bind(runtime)
            .fetch_one(&mut *db)
            .await?;
            if !cursor {
                return Err(Failure::Incompatible);
            }
        }
        Ok(())
    }
}

/// Les deux tables techniques doivent appartenir au compte d'administration.
/// Si le rôle HTTP peut modifier le journal, sa preuve n'est plus fiable.
async fn protected_metadata(db: &mut PgConnection, runtime: &str) -> Result<bool, Failure> {
    Ok(sqlx::query_scalar(
        "SELECT count(*)=2 AND bool_and(c.relowner=current_user::regrole
          AND has_table_privilege(r.oid,c.oid,'SELECT')
          AND NOT has_any_column_privilege(r.oid,c.oid,'INSERT,UPDATE')
          AND NOT has_table_privilege(r.oid,c.oid,'DELETE,TRUNCATE'))
         FROM pg_class c JOIN pg_roles r ON r.rolname=$1
         WHERE c.relnamespace='public'::regnamespace AND c.relkind='r'
           AND c.relname IN ('donj_identity','donj_migrations')",
    )
    .bind(runtime)
    .fetch_one(db)
    .await?)
}
