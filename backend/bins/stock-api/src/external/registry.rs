//! Je conserve chaque association avec son motif et l'identité de son auteur.
//! Une action rejouée retrouve la ligne existante. Une autre demande concurrente
//! doit respecter la contrainte d'unicité de PostgreSQL, même sans site choisi.

use super::{ApiError, Request, invalid};
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

/// Je sépare le code figé lors de la demande du code actuel de l'objet. La
/// liste suit un changement de référence produit sans perdre la preuve initiale.
const PROJECTION: &str = r#"
    SELECT a.id,a.created_at,jsonb_build_object(
        'id',a.id,'codeKind',a.code_kind,'code',a.code,'siteId',a.site_id,
        'targetKind',a.target_kind,'targetCode',coalesce(p.code,l.code,r.code,pr.reference,a.target_code),
        'createdAt',to_char(a.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'archivedAt',to_char(a.archived_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    ) AS item
    FROM public.external_code_aliases a
    LEFT JOIN public.pallets p ON p.id=a.pallet_id
    LEFT JOIN public.locations l ON l.id=a.location_id
    LEFT JOIN public.racks r ON r.public_id=a.rack_id
    LEFT JOIN public.products pr ON pr.id=a.product_id
"#;

/// La limite de cinquante et le tri stable sont également utilisés par le
/// navigateur pour décider si le bouton Page suivante est disponible.
pub(super) async fn list(db: &mut PgConnection, page: i32) -> Result<Value, ApiError> {
    let sql=format!("WITH selected AS ({PROJECTION} ORDER BY a.created_at DESC,a.id DESC LIMIT 50 OFFSET $1)
      SELECT jsonb_build_object('items',COALESCE(jsonb_agg(item ORDER BY created_at DESC,id DESC),'[]'::jsonb),
       'total',(SELECT count(*) FROM public.external_code_aliases)) FROM selected");
    Ok(sqlx::query_scalar(&sql)
        .bind((page - 1) * 50)
        .fetch_one(db)
        .await?)
}

/// Le même format est renvoyé pour une création et un rejeu, même après archivage.
async fn item(db: &mut PgConnection, id: Uuid) -> Result<Value, ApiError> {
    let sql = format!("SELECT item FROM ({PROJECTION} WHERE a.id=$1) AS selected");
    Ok(sqlx::query_scalar(&sql).bind(id).fetch_one(db).await?)
}

/// Le nom de table ne provient jamais du navigateur. Les adresses de rack sont
/// protégées par le verrou de la travée, comme lors d'un mouvement de stock.
async fn target(db: &mut PgConnection, input: &Request) -> Result<Uuid, ApiError> {
    let sql = match input.target_kind.as_str() {
        "PALLET" => "SELECT id FROM public.pallets WHERE code=$1 FOR SHARE",
        "RACK" => {
            "SELECT public_id FROM public.racks WHERE archived_at IS NULL AND code=$1 FOR SHARE"
        }
        "LOCATION" => {
            "SELECT l.id FROM public.locations l JOIN public.racks r ON r.id=l.rack_id
            WHERE l.archived_at IS NULL AND r.archived_at IS NULL AND l.code=$1 FOR SHARE OF r,l"
        }
        "PRODUCT" => {
            "SELECT id FROM public.products WHERE reference=$1 AND archived_at IS NULL FOR SHARE"
        }
        _ => return Err(invalid()),
    };
    sqlx::query_scalar(sql)
        .bind(&input.target_code)
        .fetch_optional(db)
        .await?
        .ok_or(ApiError::Missing("EXTERNAL_CODE_TARGET_NOT_FOUND"))
}

/// L'audit métier conserve le code normalisé et la cible durable, sans la
/// lecture brute du lecteur, les cookies ni le contenu de la palette.
async fn audit(
    db: &mut PgConnection,
    actor: Uuid,
    id: Uuid,
    event: &str,
    details: Value,
) -> Result<(), ApiError> {
    sqlx::query(
        "INSERT INTO public.audit_events(actor_id,operation,subject_id,details,happened_at)
        VALUES($1,$2,$3,$4,clock_timestamp())",
    )
    .bind(actor)
    .bind(event)
    .bind(id)
    .bind(details)
    .execute(db)
    .await?;
    Ok(())
}

/// Je compare aussi l'auteur, le périmètre et le motif. Un même UUID ne
/// permet ni de réattribuer un code ni de réactiver une association retirée.
async fn previous(
    db: &mut PgConnection,
    actor: Uuid,
    input: &Request,
) -> Result<Option<Uuid>, ApiError> {
    sqlx::query("SELECT pg_advisory_xact_lock(17430986,hashtext($1::uuid::text))")
        .bind(input.key)
        .execute(&mut *db)
        .await?;
    let saved=sqlx::query("SELECT id,(created_by=$2 AND code_kind=$3 AND code=$4
        AND site_id IS NOT DISTINCT FROM $5::uuid AND target_kind=$6 AND target_code=$7 AND reason=$8) AS same_request
        FROM public.external_code_aliases WHERE intention_id=$1 FOR SHARE")
        .bind(input.key).bind(actor).bind(input.kind).bind(&input.code).bind(input.site)
        .bind(&input.target_kind).bind(&input.target_code).bind(&input.reason)
        .fetch_optional(db).await?;
    let Some(row) = saved else { return Ok(None) };
    if !row.try_get::<bool, _>("same_request")? {
        return Err(ApiError::Conflict(
            "EXTERNAL_CODE_INTENT_CONFLICT",
            "Cette intention a déjà été utilisée pour une association différente.",
        ));
    }
    Ok(Some(row.try_get("id")?))
}

/// Le site limite la portée du code client. Il ne modifie jamais le site
/// physique de l'objet. Un objet absent ou archivé interdit tout ajout.
pub(super) async fn register(
    db: &mut PgConnection,
    actor: Uuid,
    input: &Request,
) -> Result<Value, ApiError> {
    if let Some(id) = previous(db, actor, input).await? {
        return item(db, id).await;
    }
    if let Some(site) = input.site {
        let exists =
            sqlx::query_scalar::<_, bool>("SELECT EXISTS(SELECT FROM public.sites WHERE id=$1)")
                .bind(site)
                .fetch_one(&mut *db)
                .await?;
        if !exists {
            return Err(invalid());
        }
    }
    let target = target(db, input).await?;
    let id=sqlx::query_scalar::<_,Uuid>("INSERT INTO public.external_code_aliases
        (intention_id,code_kind,code,site_id,target_kind,target_code,pallet_id,location_id,rack_id,product_id,created_by,reason)
        VALUES($1,$2,$3,$4,$5,$6,
          CASE WHEN $5::text='PALLET' THEN $7::uuid END,CASE WHEN $5='LOCATION' THEN $7 END,
          CASE WHEN $5='RACK' THEN $7 END,CASE WHEN $5='PRODUCT' THEN $7 END,$8,$9)
        RETURNING id")
        .bind(input.key).bind(input.kind).bind(&input.code).bind(input.site).bind(&input.target_kind)
        .bind(&input.target_code).bind(target).bind(actor).bind(&input.reason)
        .fetch_one(&mut *db).await.map_err(|error| {
            if let sqlx::Error::Database(cause)=&error {
                if cause.constraint()==Some("external_code_active"){
                    return ApiError::Conflict("EXTERNAL_CODE_ALREADY_ASSIGNED",
                        "Ce code est déjà lié à un objet de ce type dans ce périmètre.")
                }
                if cause.code().as_deref()==Some("23514"){return invalid()}
            }
            ApiError::from(error)
        })?;
    audit(db,actor,id,"EXTERNAL_CODE_REGISTERED",json!({
        "codeKind":input.kind,"code":input.code,"siteId":input.site,
        "targetKind":input.target_kind,"targetCode":input.target_code,"targetId":target,"reason":input.reason
    })).await?;
    item(db, id).await
}

/// Je sérialise les retraits concurrents. Le second retrouve le résultat
/// sans toucher au premier motif et sans doubler l'événement d'audit.
pub(super) async fn archive(
    db: &mut PgConnection,
    actor: Uuid,
    id: Uuid,
    reason: &str,
) -> Result<(), ApiError> {
    let active = sqlx::query_scalar::<_, bool>(
        "SELECT archived_at IS NULL FROM public.external_code_aliases WHERE id=$1 FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *db)
    .await?
    .ok_or(ApiError::Missing("EXTERNAL_CODE_NOT_FOUND"))?;
    if active {
        sqlx::query(
            "UPDATE public.external_code_aliases SET archived_by=$2,archived_at=clock_timestamp(),
            archive_reason=$3 WHERE id=$1",
        )
        .bind(id)
        .bind(actor)
        .bind(reason)
        .execute(&mut *db)
        .await?;
        audit(
            db,
            actor,
            id,
            "EXTERNAL_CODE_ARCHIVED",
            json!({"reason":reason}),
        )
        .await?;
    }
    Ok(())
}
