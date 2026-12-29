//! Je conserve la grille d'origine et j'enregistre chaque exception de case.
//! Un changement de mesure ou d'état se fait sous le même verrou que le rangement.
//! L'administrateur peut ainsi retrouver qui a changé la case et pourquoi.
use super::{ApiError, auth, layout, read};
use axum::{
    Extension, Json,
    extract::{Path, rejection::JsonRejection},
    http::HeaderMap,
};
use platform::Context;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use stock_domain::{Mass, ScanKind, parse_scan};
use uuid::Uuid;

/// Un champ absent conserve sa valeur. Une valeur nulle explicite ne peut
/// jamais effacer une dimension nécessaire à la sécurité du rangement.
pub(super) fn supplied<'de, T: Deserialize<'de>, D: Deserializer<'de>>(
    d: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Edit {
    expected_version: i32,
    reason: String,
    #[serde(
        default,
        deserialize_with = "supplied",
        skip_serializing_if = "Option::is_none"
    )]
    status: Option<String>,
    #[serde(
        default,
        deserialize_with = "supplied",
        skip_serializing_if = "Option::is_none"
    )]
    width_mm: Option<i32>,
    #[serde(
        default,
        deserialize_with = "supplied",
        skip_serializing_if = "Option::is_none"
    )]
    depth_mm: Option<i32>,
    #[serde(
        default,
        deserialize_with = "supplied",
        skip_serializing_if = "Option::is_none"
    )]
    height_mm: Option<i32>,
    #[serde(
        default,
        deserialize_with = "supplied",
        skip_serializing_if = "Option::is_none"
    )]
    x_mm: Option<i32>,
    #[serde(
        default,
        deserialize_with = "supplied",
        skip_serializing_if = "Option::is_none"
    )]
    y_mm: Option<i32>,
    #[serde(
        default,
        deserialize_with = "supplied",
        skip_serializing_if = "Option::is_none"
    )]
    z_mm: Option<i32>,
    // Seule une position déclarée au sol peut perdre une limite explicite.
    #[serde(
        default,
        deserialize_with = "supplied",
        skip_serializing_if = "Option::is_none"
    )]
    max_weight_kg: Option<Option<String>>,
}

impl Edit {
    /// Je refuse les états calculés et je convertis en grammes sans arrondir.
    fn validate(&mut self) -> Result<Option<i64>, ApiError> {
        layout::justification(&mut self.reason, 3)?;
        if self.expected_version < 1
            || !matches!(
                self.status.as_deref(),
                None | Some("AVAILABLE" | "BLOCKED" | "DISABLED" | "MAINTENANCE" | "RESERVED")
            )
            || [self.width_mm, self.depth_mm, self.height_mm]
                .iter()
                .flatten()
                .any(|v| !(1..=100_000).contains(v))
            || [self.x_mm, self.y_mm, self.z_mm]
                .iter()
                .flatten()
                .any(|v| v.unsigned_abs() > 10_000_000)
        {
            return Err(ApiError::Invalid);
        }
        self.max_weight_kg
            .as_ref()
            .and_then(|v| v.as_deref())
            .map(|weight| {
                let grams = weight
                    .parse::<Mass>()
                    .map_err(|_| ApiError::Invalid)?
                    .as_grams();
                if !(1..=999_999_999_999).contains(&grams) {
                    return Err(ApiError::Invalid);
                }
                Ok(grams as i64)
            })
            .transpose()
    }
}

/// Je relis la palette après la prise du verrou de travée. Une palette
/// présente interdit de déplacer physiquement la case ou de la rendre trop
/// petite. Lever une maintenance rétablit l'état calculé OCCUPIED à l'écran.
async fn apply(
    db: &mut PgConnection,
    rack: i64,
    code: &str,
    change: &Edit,
    limit: Option<i64>,
) -> Result<Value, ApiError> {
    let row=sqlx::query("SELECT l.id,r.ground AND l.level_no=1 AS ground,
        jsonb_build_object('status',l.status,'widthMm',l.width_mm,'depthMm',l.depth_mm,'heightMm',l.height_mm,
            'xMm',l.x_mm,'yMm',l.y_mm,'zMm',l.z_mm,'maxWeightKg',trim_scale(l.limit_g::numeric/1000)::text) AS previous,
        (l.width_mm,l.depth_mm,l.height_mm,l.x_mm,l.y_mm,l.z_mm,l.limit_g) IS DISTINCT FROM
        (coalesce($3,l.width_mm),coalesce($4,l.depth_mm),coalesce($5,l.height_mm),
         coalesce($6,l.x_mm),coalesce($7,l.y_mm),coalesce($8,l.z_mm),CASE WHEN $9 THEN $10::bigint ELSE l.limit_g END) AS geometric,
        p.id IS NOT NULL AND ($11::text IN ('RESERVED','DISABLED') OR ($11='AVAILABLE' AND l.status='AVAILABLE')
          OR $3<p.width_mm OR $4<p.depth_mm OR $5<p.height_mm OR $10<p.gross_g
          OR $6<>l.x_mm OR $7<>l.y_mm OR $8<>l.z_mm) IS TRUE AS incompatible
        FROM public.locations l JOIN public.racks r ON r.id=l.rack_id
        LEFT JOIN public.pallets p ON p.location_id=l.id
        WHERE l.archived_at IS NULL AND l.code=$1 AND l.rack_id=$2 FOR UPDATE OF l")
        .bind(code).bind(rack).bind(change.width_mm).bind(change.depth_mm).bind(change.height_mm)
        .bind(change.x_mm).bind(change.y_mm).bind(change.z_mm).bind(change.max_weight_kg.is_some())
        .bind(limit).bind(&change.status).fetch_optional(&mut *db).await?.ok_or(ApiError::Missing("LOCATION_NOT_FOUND"))?;
    if change.max_weight_kg.is_some() && limit.is_none() && !row.try_get::<bool, _>("ground")? {
        return Err(ApiError::Invalid);
    }
    if row.try_get::<bool, _>("incompatible")? {
        return Err(ApiError::Conflict(
            "RACK_LOCATION_INCOMPATIBLE",
            "La palette présente est incompatible avec cette modification.",
        ));
    }
    let previous: Value = row.try_get("previous")?;
    let geometry: bool = row.try_get("geometric")?;
    if !geometry
        && change
            .status
            .as_deref()
            .is_none_or(|s| previous["status"] == s)
    {
        return Err(ApiError::Invalid);
    }
    sqlx::query("UPDATE public.locations SET status=coalesce($2,status),width_mm=coalesce($3,width_mm),
        depth_mm=coalesce($4,depth_mm),height_mm=coalesce($5,height_mm),x_mm=coalesce($6,x_mm),
        y_mm=coalesce($7,y_mm),z_mm=coalesce($8,z_mm),limit_g=CASE WHEN $9 THEN $10 ELSE limit_g END,
        override_reason=CASE WHEN $11 THEN $12 ELSE override_reason END WHERE id=$1")
        .bind(row.try_get::<Uuid,_>("id")?).bind(&change.status).bind(change.width_mm).bind(change.depth_mm)
        .bind(change.height_mm).bind(change.x_mm).bind(change.y_mm).bind(change.z_mm)
        .bind(change.max_weight_kg.is_some()).bind(limit).bind(geometry).bind(&change.reason)
        .execute(&mut *db).await.map_err(|error| {
            if error.as_database_error().and_then(|e|e.constraint())==Some("location_depth_order"){
                ApiError::Conflict("RACK_DEPTH_ORDER","Conservez les profondeurs dans l’ordre, de P01 à l’entrée jusqu’au fond de la travée.")
            }else if error.as_database_error().and_then(|e|e.constraint())==Some("location_bounds"){
                ApiError::Conflict("RACK_GEOMETRY_COLLISION","Gardez la case dans le volume déclaré de la travée, sans recouvrir une autre case.")
            }else{ApiError::from(error)}
        })?;
    // Un changement de mesure ou de charge invalide le relevé précédent.
    // L'historique en garde la preuve. Un simple changement d'état le préserve.
    if geometry {
        sqlx::query(
            "UPDATE public.racks SET attested=false,attested_by=NULL,attestation_source=NULL,
                attested_at=NULL WHERE id=$1 AND attested",
        )
        .bind(rack)
        .execute(db)
        .await?;
    }
    Ok(previous)
}

/// L'identité et la version sont imposées par l'installation. L'audit et
/// la fiche renvoyée décrivent exactement la modification qui va être validée.
pub(super) async fn update(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path((rack, code)): Path<(String, String)>,
    body: Result<Json<Edit>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let actor = auth::user(&ctx, &headers, true).await?;
    if actor.role != "ADMIN" {
        return Err(ApiError::Forbidden);
    }
    let mut input = body.map_err(|_| ApiError::Invalid)?.0;
    let limit = input.validate()?;
    if !matches!(
        parse_scan(&code).map_err(|_| ApiError::Invalid)?.kind,
        ScanKind::Location(_)
    ) || code.rsplit_once("-N").map(|(r, _)| r) != Some(&rack)
    {
        return Err(ApiError::Invalid);
    }
    let mut tx = ctx.db.begin().await?;
    sqlx::query("SET LOCAL statement_timeout='5s'")
        .execute(&mut *tx)
        .await?;
    sqlx::query("SELECT id FROM public.accounts WHERE id=$1 AND active AND role='ADMIN' FOR SHARE")
        .bind(actor.id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(ApiError::Forbidden)?;
    let (id, public, version) = sqlx::query_as::<_, (i64, Uuid, i64)>(
        "SELECT id,public_id,revision FROM public.racks WHERE archived_at IS NULL AND code=$1 FOR UPDATE",
    )
    .bind(&rack)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(ApiError::Missing("RACK_NOT_FOUND"))?;
    if version != i64::from(input.expected_version) {
        return Err(ApiError::Conflict(
            "RACK_LOCATION_VERSION_CONFLICT",
            "La travée a changé. Relisez son état avant de confirmer.",
        ));
    }
    let previous = apply(&mut tx, id, &code, &input, limit).await?;
    sqlx::query(
        "UPDATE public.racks SET revision=revision+1,updated_at=clock_timestamp() WHERE id=$1",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    let event: Uuid = sqlx::query_scalar(
        "INSERT INTO public.audit_events(actor_id,operation,subject_id,details,happened_at)
        VALUES($1,'RACK_LOCATION_UPDATED',$2,$3,clock_timestamp()) RETURNING event_id",
    )
    .bind(actor.id)
    .bind(public)
    .bind(
        json!({"rackCode":rack,"locationCode":code,"version":version+1,
            "reason":input.reason,"changes":input,"previous":previous}),
    )
    .fetch_one(&mut *tx)
    .await?;
    let record = read::record(&mut tx, &rack).await?;
    tx.commit().await?;
    Ok(Json(json!({"rack":record,"auditLogId":event})))
}

/// Je borne la consultation aux quatre-vingts dernières décisions sur cette
/// travée. Aucun autre événement de l'entreprise ne doit se glisser dans la réponse.
pub(super) async fn audit(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(code): Path<String>,
) -> Result<Json<Value>, ApiError> {
    if auth::user(&ctx, &headers, false).await?.role != "ADMIN" {
        return Err(ApiError::Forbidden);
    }
    if parse_scan(&code).map_err(|_| ApiError::Invalid)?.kind != ScanKind::Rack {
        return Err(ApiError::Invalid);
    }
    let entries=sqlx::query_scalar::<_,Value>(r#"SELECT jsonb_build_object('id',event_id,'eventType',operation,
        'actorUserId',actor_id,'entityType',CASE WHEN operation='RACK_LOCATION_UPDATED' THEN 'storage_location' ELSE 'rack' END,
        'entityId',coalesce(details->>'locationCode',details->>'rackCode'),'details',details,
        'createdAt',to_char(happened_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
        FROM public.audit_events WHERE operation IN ('RACK_CREATED','RACK_LOCATION_UPDATED','RACK_UPDATED','RACK_ARCHIVED','RACK_RESTORED','RACK_LOCATION_ARCHIVE_RESOLVED') AND details->>'rackCode'=$1
        ORDER BY happened_at DESC,event_id DESC LIMIT 80"#).bind(code).fetch_all(&ctx.db).await?;
    Ok(Json(json!({"entries":entries})))
}
