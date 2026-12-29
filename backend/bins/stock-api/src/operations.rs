//! Je partage les règles qui doivent être identiques entre les écrans métier.
//! Une demande interrompue garde son auteur, son contenu et sa réponse dans la
//! même transaction que le mouvement. Une autre demande ne peut pas la remplacer.
use crate::{ApiError, auth};
use axum::{
    Json,
    extract::rejection::JsonRejection,
    http::{HeaderMap, StatusCode},
};
use platform::Context;
use serde_json::Value;
use sqlx::{PgConnection, Postgres, Transaction};
use stock_domain::Mass;
use uuid::Uuid;

pub(crate) type Created = Result<(StatusCode, Json<Value>), ApiError>;
pub(crate) type Body<T> = Result<Json<T>, JsonRejection>;
pub(crate) const STAFF: &[&str] = &["ADMIN", "STOCK_MANAGER", "OPERATOR", "FORKLIFT_DRIVER"];
pub(crate) const MANAGERS: &[&str] = &["ADMIN", "STOCK_MANAGER"];
pub(crate) const READERS: &[&str] = &[
    "ADMIN",
    "STOCK_MANAGER",
    "OPERATOR",
    "FORKLIFT_DRIVER",
    "READ_ONLY",
];

/// Les identités numériques passent sous forme de chaînes dans le navigateur.
pub(crate) fn positive(value: &str) -> Result<i64, ApiError> {
    if value.starts_with('0') || !value.bytes().all(|c| c.is_ascii_digit()) {
        return Err(ApiError::Invalid);
    }
    value.parse().map_err(|_| ApiError::Invalid)
}

/// Je borne aussi les motifs qui resteront visibles dans le journal.
pub(crate) fn text(value: &str, min: usize, max: usize) -> Result<&str, ApiError> {
    let trimmed = value.trim();
    if !(min..=max).contains(&trimmed.encode_utf16().count()) || value.chars().any(char::is_control)
    {
        return Err(ApiError::Invalid);
    }
    Ok(trimmed)
}

/// Le domaine convertit les kilogrammes sans flottant. Zéro et un dépassement
/// de la capacité de stockage des mesures sont toujours refusés.
pub(crate) fn grams(value: &str) -> Result<i64, ApiError> {
    if value.trim() != value || value.split('.').next().is_none_or(|s| s.len() > 9) {
        return Err(ApiError::Invalid);
    }
    let amount = value
        .parse::<Mass>()
        .map_err(|_| ApiError::Invalid)?
        .as_grams();
    if !(1..=999_999_999_999).contains(&amount) {
        return Err(ApiError::Invalid);
    }
    Ok(amount as i64)
}

/// Je vérifie à la fois le jeton du formulaire et les rôles de la session.
pub(crate) async fn operator(
    ctx: &Context,
    headers: &HeaderMap,
    roles: &[&str],
) -> Result<Uuid, ApiError> {
    let actor = auth::user(ctx, headers, true).await?;
    if !actor.roles.iter().any(|r| roles.contains(&r.as_str())) {
        return Err(ApiError::Forbidden);
    }
    Ok(actor.id)
}

/// Un retrait de droit concurrent doit avoir lieu avant ou après toute la transaction.
pub(crate) async fn authorize(
    db: &mut PgConnection,
    actor: Uuid,
    roles: &[&str],
) -> Result<(), ApiError> {
    // Une anomalie ne doit jamais être confiée à un logiciel tiers.
    // Seule la tâche authentifiée du client peut employer son propre acteur.
    let technical = crate::integrations::actor().is_some_and(|identity| identity.id == actor);
    let allowed:bool=sqlx::query_scalar(
        "SELECT EXISTS(SELECT FROM public.accounts WHERE id=$1 AND active AND roles && $2::text[] AND technical=$3 FOR SHARE)")
        .bind(actor).bind(roles).bind(technical).fetch_one(db).await?;
    if !allowed {
        return Err(ApiError::Forbidden);
    }
    Ok(())
}

/// Sans choix explicite, je n'accepte qu'un seul site. Les zones ne changent
/// pas silencieusement le site du document si un second dépôt est créé.
pub(crate) async fn scope(
    db: &mut PgConnection,
    site: Option<Uuid>,
    zone: Option<Uuid>,
) -> Result<Uuid, ApiError> {
    let ids = sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM public.sites WHERE $1::uuid IS NULL OR id=$1 LIMIT 2",
    )
    .bind(site)
    .fetch_all(&mut *db)
    .await?;
    let [id] = ids.as_slice() else {
        return Err(ApiError::Conflict(
            "OPERATION_SCOPE_REQUIRED",
            "Choisissez le site de cette opération.",
        ));
    };
    if let Some(zone) = zone {
        let exists = sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT FROM public.zones WHERE site_id=$1 AND id=$2)",
        )
        .bind(id)
        .bind(zone)
        .fetch_one(db)
        .await?;
        if !exists {
            return Err(ApiError::Conflict(
                "OPERATION_SCOPE_MISMATCH",
                "Cette zone n'appartient pas au site choisi.",
            ));
        }
    }
    Ok(*id)
}

/// Un événement conservé dans la transaction permet de justifier une décision
/// même si le terminal se coupe avant la réponse du serveur.
pub(crate) async fn audit(
    db: &mut PgConnection,
    actor: Uuid,
    event: &str,
    subject: Uuid,
    details: Value,
) -> Result<(), ApiError> {
    sqlx::query("INSERT INTO public.audit_events(actor_id,operation,subject_id,details) VALUES($1,$2,$3,$4)")
        .bind(actor).bind(event).bind(subject).bind(details).execute(db).await?;
    Ok(())
}

/// Le même verrou sert au rejeu, à la lecture de preuve et à l'abandon.
/// La comparaison porte toujours sur la clé complète, jamais sur sa partie verrouillée.
pub(crate) async fn lock_intent(db: &mut PgConnection, key: Uuid) -> Result<(), ApiError> {
    if key.get_version_num() != 4 || key.get_variant() != uuid::Variant::RFC4122 {
        return Err(ApiError::Invalid);
    }
    sqlx::query("SELECT pg_advisory_xact_lock($1)")
        .bind((key.as_u128() >> 64) as i64)
        .execute(db)
        .await?;
    Ok(())
}

pub(crate) struct Confirmation {
    pub tx: Transaction<'static, Postgres>,
    pub actor: Uuid,
    key: Uuid,
    action: &'static str,
    request: Value,
    pub previous: Option<Value>,
}

impl Confirmation {
    /// Je vérifie d'abord la session, puis le compte sous verrou. Même une
    /// demande déjà traitée exige les droits actuels de son auteur.
    pub async fn begin(
        ctx: &Context,
        headers: &HeaderMap,
        roles: &[&str],
        key: Uuid,
        action: &'static str,
        request: Value,
    ) -> Result<Self, ApiError> {
        let actor = operator(ctx, headers, roles).await?;
        let mut tx = ctx.db.begin().await?;
        crate::integrations::bind(&mut tx, actor).await?;
        lock_intent(&mut tx, key).await?;
        authorize(&mut tx, actor, roles).await?;
        let saved = sqlx::query_as::<_, (Uuid, String, Value, Value)>(
            "SELECT actor_id,action,request,result
            FROM public.stock_confirmations WHERE intention=$1",
        )
        .bind(key)
        .fetch_optional(&mut *tx)
        .await?;
        let previous = match saved {
            Some((who, operation, body, result))
                if who == actor && operation == action && body == request =>
            {
                Some(result)
            }
            Some(_) => return Err(duplicate()),
            None => {
                let used: bool = sqlx::query_scalar(
                    "SELECT EXISTS(SELECT FROM public.movements WHERE intention=$1)
                    OR EXISTS(SELECT FROM public.receipt_actions WHERE intention=$1)",
                )
                .bind(key)
                .fetch_one(&mut *tx)
                .await?;
                if used {
                    return Err(duplicate());
                }
                None
            }
        };
        Ok(Self {
            tx,
            actor,
            key,
            action,
            request,
            previous,
        })
    }

    /// Une erreur d'audit annule également les modifications métier. Une coupure
    /// après validation permet, elle, de retrouver exactement le premier résultat.
    pub async fn finish(self, subject: Uuid, details: Value, result: Value) -> Created {
        self.finish_with_id(Uuid::new_v4(), subject, details, result)
            .await
    }

    /// Une décision qualité doit citer le numéro exact de sa trace dans
    /// le résultat initial comme dans les preuves relues après une coupure.
    pub async fn finish_with_id(
        mut self,
        event_id: Uuid,
        subject: Uuid,
        details: Value,
        result: Value,
    ) -> Created {
        sqlx::query("INSERT INTO public.audit_events(event_id,actor_id,operation,subject_id,details) VALUES($1,$2,$3,$4,$5)")
            .bind(event_id).bind(self.actor).bind(self.action).bind(subject).bind(details).execute(&mut *self.tx).await?;
        sqlx::query(
            "INSERT INTO public.stock_confirmations(intention,actor_id,action,request,result)
            VALUES($1,$2,$3,$4,$5)",
        )
        .bind(self.key)
        .bind(self.actor)
        .bind(self.action)
        .bind(self.request)
        .bind(&result)
        .execute(&mut *self.tx)
        .await?;
        self.tx.commit().await?;
        Ok((StatusCode::CREATED, Json(result)))
    }
}

/// Je ne révèle aucun détail sur le titulaire de la première demande.
pub(crate) fn duplicate() -> ApiError {
    ApiError::Conflict(
        "IDEMPOTENCY_KEY_CONFLICT",
        "Cette confirmation a déjà servi pour une autre opération ou a été annulée.",
    )
}

/// Un total et sa page doivent porter sur le même instant. Un comptage ou
/// une expédition entre deux requêtes ne doit pas produire de liste trompeuse.
pub(crate) async fn reading(
    ctx: &Context,
    headers: &HeaderMap,
    roles: &[&str],
) -> Result<Transaction<'static, Postgres>, ApiError> {
    let actor = auth::user(ctx, headers, false).await?.id;
    let mut tx = ctx.db.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
        .execute(&mut *tx)
        .await?;
    authorize(&mut tx, actor, roles).await?;
    Ok(tx)
}

/// Je borne les résultats et le décalage. Les totaux restent lisibles même
/// si la dernière ligne de la page a été traitée sur un autre poste.
pub(crate) struct Page {
    pub size: i64,
    pub offset: i64,
}
impl Page {
    pub fn new(page: Option<i64>, size: Option<i64>) -> Result<Self, ApiError> {
        let number = page.unwrap_or(1);
        let size = size.unwrap_or(20);
        if !(1..=100_000).contains(&number) || !(1..=100).contains(&size) {
            return Err(ApiError::Invalid);
        }
        Ok(Self {
            size,
            offset: (number - 1) * size,
        })
    }
    pub fn values(&self, items: Vec<Value>, total: i64) -> Json<Value> {
        Json(
            serde_json::json!({"page":self.offset/self.size+1,"pageSize":self.size,"total":total,"items":items}),
        )
    }
}

/// La clé d'une action ne suffit pas pour retrouver une décision. Je vérifie
/// la session, le profil et l'identité de la ressource, après tout envoi en cours.
pub(crate) async fn proof(
    ctx: &Context,
    headers: &HeaderMap,
    roles: &[&str],
    key: Uuid,
    action: &str,
    target: Value,
) -> Result<Json<Value>, ApiError> {
    let actor = auth::user(ctx, headers, false).await?.id;
    let mut tx = ctx.db.begin().await?;
    lock_intent(&mut tx, key).await?;
    authorize(&mut tx, actor, roles).await?;
    let row = sqlx::query_as::<_, (Uuid, String, Value, Value)>(
        "SELECT actor_id,action,request,result
          FROM public.stock_confirmations WHERE intention=$1",
    )
    .bind(key)
    .fetch_optional(&mut *tx)
    .await?;
    let result = match row {
        Some((who, kind, request, result))
            if who == actor && action == kind && request["target"] == target =>
        {
            result
        }
        Some(_) => return Err(duplicate()),
        None => Value::Null,
    };
    tx.commit().await?;
    Ok(Json(result))
}
