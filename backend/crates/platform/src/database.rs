//! Je sépare la création volontaire des schémas de la vérification en lecture seule.
//! Une erreur de configuration ne doit jamais transformer une base existante.
use crate::{Failure, Identity, Service};
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, PgPool};
use uuid::Uuid;
mod upgrade;

const IDENTITY: &str = include_str!("../migrations/identity.sql");

/// Les scripts sont intégrés à l’exécutable pour que le paquet et la base soient vérifiables ensemble.
#[derive(Clone, Copy)]
pub struct Schema {
    pub service: Service,
    pub scripts: &'static [&'static str],
    pub tables: &'static [&'static str],
    pub grants: &'static [(&'static str, &'static str)],
    pub sequences: &'static [&'static str],
}

impl Schema {
    /// Les commandes locales doivent relire l’identité avant toute écriture métier.
    /// Contrairement à init, cette vérification refuse même une base encore vide.
    pub async fn verify_admin(
        self,
        pool: &PgPool,
        expected: Identity,
        runtime: &str,
    ) -> Result<(), Failure> {
        let mut tx = pool.begin().await?;
        sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
            .execute(&mut *tx)
            .await?;
        self.inspect(&mut tx, expected, Some(runtime)).await?;
        tx.commit().await?;
        Ok(())
    }

    /// La première révision est commune. Les suivantes sont propres au service identifié.
    fn entries(self) -> impl Iterator<Item = (i32, &'static str, String)> {
        std::iter::once(IDENTITY)
            .chain(self.scripts.iter().copied())
            .enumerate()
            .map(|(i, sql)| {
                (
                    (i + 1) as i32,
                    sql,
                    format!("{:x}", Sha256::digest(sql.as_bytes())),
                )
            })
    }

    /// La création à neuf et la mise à niveau inscrivent exactement les mêmes empreintes.
    /// Le script et sa preuve appartiennent à la transaction de l'appelant.
    async fn apply_after(self, db: &mut PgConnection, count: usize) -> Result<(), Failure> {
        for (revision, sql, checksum) in self.entries().skip(count) {
            sqlx::raw_sql(sql).execute(&mut *db).await?;
            sqlx::query("INSERT INTO public.donj_migrations(revision,checksum) VALUES ($1,$2)")
                .bind(revision)
                .bind(checksum)
                .execute(&mut *db)
                .await?;
        }
        Ok(())
    }

    /// Les privilèges viennent du binaire. PostgreSQL ne donne pas automatiquement
    /// au serveur le droit de modifier une colonne ajoutée dans une nouvelle version.
    async fn grant_runtime(self, db: &mut PgConnection, runtime: &str) -> Result<(), Failure> {
        if !valid_role(runtime) {
            return Err(Failure::Config);
        }
        for (tables, rights) in [
            ("donj_identity,public.donj_migrations", "SELECT"),
            ("audit_events", "INSERT, SELECT"),
        ]
        .into_iter()
        .chain(self.grants.iter().copied())
        {
            sqlx::query(&format!(
                "GRANT {rights} ON public.{tables} TO \"{runtime}\""
            ))
            .execute(&mut *db)
            .await?;
        }
        // USAGE attribue des numéros sans permettre de réinitialiser les séquences.
        for name in self.sequences {
            sqlx::query(&format!(
                "GRANT USAGE ON SEQUENCE public.{name} TO \"{runtime}\""
            ))
            .execute(&mut *db)
            .await?;
        }
        Ok(())
    }

    /// Une simple sonde de santé n’a jamais le droit de créer une table.
    pub async fn verify(self, pool: &PgPool, expected: Identity) -> Result<(), Failure> {
        let mut tx = pool.begin().await?;
        sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
            .execute(&mut *tx)
            .await?;
        self.inspect(&mut tx, expected, None).await?;
        tx.commit().await?;
        Ok(())
    }

    /// Le rôle d’exécution doit être distinct du propriétaire et ne peut pas modifier le schéma.
    async fn inspect(
        self,
        db: &mut PgConnection,
        expected: Identity,
        admin_role: Option<&str>,
    ) -> Result<(), Failure> {
        if self.service != expected.service || !has_identity(db).await? {
            return Err(Failure::Incompatible);
        }
        let identity=sqlx::query_as::<_,(String,Uuid,String,String,String)>(
          "SELECT service,installation_id,mode,runtime_role::text,current_user::text FROM public.donj_identity WHERE singleton")
          .fetch_optional(&mut *db).await?.ok_or(Failure::Incompatible)?;
        if identity.0 != expected.service.key()
            || identity.1 != expected.id
            || identity.2 != expected.mode
            || identity.3 != admin_role.unwrap_or(&identity.4)
            || (admin_role.is_some() && identity.3 == identity.4)
        {
            return Err(Failure::Incompatible);
        }
        check_role(db, &identity.3).await?;
        let history = sqlx::query_as::<_, (i32, String)>(
            "SELECT revision,checksum FROM public.donj_migrations ORDER BY revision",
        )
        .fetch_all(&mut *db)
        .await?;
        if history
            .into_iter()
            .ne(self.entries().map(|(n, _, sum)| (n, sum)))
        {
            return Err(Failure::Incompatible);
        }
        let mut names = self.tables.to_vec();
        names.extend(["donj_identity", "donj_migrations", "audit_events"]);
        let valid=sqlx::query_scalar::<_,bool>(
          "SELECT count(*)=cardinality($1::text[]) AND coalesce(bool_and(NOT pg_has_role($2::name,c.relowner,'USAGE')),false)
           FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
           WHERE n.nspname='public' AND c.relname::text=ANY($1) AND c.relkind='r'")
          .bind(names).bind(&identity.3).fetch_one(&mut *db).await?;
        if !valid {
            return Err(Failure::Incompatible);
        }
        // Le journal des scripts peut être intact après une modification manuelle.
        // Je vérifie donc aussi la protection effective des historiques et de la place unique.
        if !history_protected(db, &identity.3, "audit_events", "audit_append_only").await? {
            return Err(Failure::Incompatible);
        }
        if self.service == Service::Stock {
            let unique = sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS(SELECT FROM pg_index i
                 JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attname='location_id'
                 WHERE i.indrelid='public.pallets'::regclass
                   AND i.indexrelid=to_regclass('public.one_pallet_per_location')
                   AND i.indisvalid AND i.indisready AND i.indisunique AND i.indimmediate
                   AND i.indnkeyatts=1 AND i.indkey[0]=a.attnum
                   AND pg_get_expr(i.indpred,i.indrelid)='(location_id IS NOT NULL)')",
            )
            .fetch_one(&mut *db)
            .await?;
            if !unique
                || !history_protected(db, &identity.3, "movements", "movement_append_only").await?
            {
                return Err(Failure::Incompatible);
            }
            self.check_stock_features(db, &identity.3).await?;
        }
        Ok(())
    }

    /// J’initialise uniquement une base dédiée vide. Le verrou transactionnel empêche deux
    /// démarrages de créer chacun un historique. Toute interruption annule aussi les droits.
    pub async fn initialize(
        self,
        pool: &PgPool,
        id: Identity,
        runtime: &str,
    ) -> Result<(), Failure> {
        if id.service != self.service || !valid_role(runtime) {
            return Err(Failure::Config);
        }
        let mut tx = pool.begin().await?;
        sqlx::query("SELECT pg_advisory_xact_lock(17430612, 1)")
            .execute(&mut *tx)
            .await?;
        if !has_identity(&mut tx).await? {
            if !empty_database(&mut tx).await? {
                return Err(Failure::Incompatible);
            }
            check_role(&mut tx, runtime).await?;
            self.apply_after(&mut tx, 0).await?;
            sqlx::query("INSERT INTO public.donj_identity(service,installation_id,mode,runtime_role) VALUES ($1,$2,$3,$4)")
                .bind(id.service.key()).bind(id.id).bind(id.mode).bind(runtime).execute(&mut *tx).await?;
            self.grant_runtime(&mut tx, runtime).await?;
        }
        self.inspect(&mut tx, id, Some(runtime)).await?;
        tx.commit().await?;
        Ok(())
    }
}

/// Le rôle HTTP peut ajouter une trace et la consulter. Le déclencheur doit aussi
/// protéger les opérations effectuées avec une connexion de maintenance.
async fn history_protected(
    db: &mut PgConnection,
    role: &str,
    table: &str,
    trigger: &str,
) -> Result<bool, Failure> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS(SELECT FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
       WHERE c.relnamespace='public'::regnamespace AND c.relname=$1 AND t.tgname=$2
        AND t.tgenabled IN ('O','A') AND t.tgtype=58
        AND t.tgfoid=to_regprocedure('public.prevent_history_change()')
        AND NOT has_table_privilege($3::name,c.oid,'DELETE,TRUNCATE')
        AND NOT has_any_column_privilege($3::name,c.oid,'UPDATE')
        AND has_table_privilege($3::name,c.oid,'SELECT')
        AND has_table_privilege($3::name,c.oid,'INSERT'))",
    )
    .bind(table)
    .bind(trigger)
    .bind(role)
    .fetch_one(db)
    .await?)
}

/// Un identifiant SQL ne doit jamais contenir de guillemets ni être tronqué par PostgreSQL.
fn valid_role(s: &str) -> bool {
    (1..=63).contains(&s.len())
        && s.starts_with(|c: char| c.is_ascii_lowercase())
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

/// Je refuse un compte partagé avec l’administrateur ou capable de remplacer les tables.
async fn check_role(db: &mut PgConnection, role: &str) -> Result<(), Failure> {
    let ok=sqlx::query_scalar::<_,bool>(
       "SELECT rolcanlogin AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
            AND NOT has_schema_privilege(oid,'public','CREATE')
            AND NOT has_database_privilege(oid,current_database(),'CREATE')
        FROM pg_roles WHERE rolname=$1")
        .bind(role).fetch_optional(db).await?;
    if ok == Some(true) {
        Ok(())
    } else {
        Err(Failure::Role)
    }
}

/// Une vue qui imite la table d’identité ne doit jamais être interrogée comme une installation.
async fn has_identity(db: &mut PgConnection) -> Result<bool, Failure> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid
       WHERE n.nspname='public' AND c.relname='donj_identity' AND c.relkind='r')",
    )
    .fetch_one(db)
    .await?)
}

/// Les fonctions, types et autres schémas peuvent aussi appartenir à un logiciel étranger.
async fn empty_database(db: &mut PgConnection) -> Result<bool, Failure> {
    Ok(sqlx::query_scalar(
      "SELECT NOT EXISTS(SELECT FROM pg_namespace WHERE nspname NOT IN ('pg_catalog','information_schema','public') AND nspname !~ '^pg_(toast|temp)')
       AND NOT EXISTS(SELECT FROM pg_class WHERE relnamespace='public'::regnamespace)
       AND NOT EXISTS(SELECT FROM pg_type WHERE typnamespace='public'::regnamespace)
       AND NOT EXISTS(SELECT FROM pg_proc WHERE pronamespace='public'::regnamespace)
       AND NOT EXISTS(SELECT FROM pg_extension WHERE extname <> 'plpgsql')
       AND NOT EXISTS(SELECT FROM pg_largeobject_metadata)")
       .fetch_one(db).await?)
}

#[cfg(test)]
mod tests {
    use super::*;
    /// Le droit GRANT est construit seulement avec des identifiants locaux simples.
    #[test]
    fn refuses_truncated_or_ambiguous_names() {
        assert!(valid_role("donj_run_1"));
        for role in ["", "donj-admin", "stock\"", "_admin", &"a".repeat(64)] {
            assert!(!valid_role(role));
        }
    }
}
