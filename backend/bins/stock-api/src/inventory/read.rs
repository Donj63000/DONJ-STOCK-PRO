//! Je consulte les positions prévues et leur dernier comptage, sans réinterpréter
//! les lignes à partir du stock actuel. La douchette peut trouver une adresse
//! de la session entière même si le terminal n'affiche que la première page.
use super::*;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Sessions {
    page: Option<i64>,
    site_id: Option<Uuid>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Positions {
    page: Option<i64>,
    location_code: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Queue {
    page: Option<i64>,
    status: Option<String>,
}

/// Je limite le décalage avant multiplication, y compris si un terminal envoie
/// un numéro de page hors de la plage de travail.
fn offset(page: Option<i64>, size: i64) -> Result<i64, ApiError> {
    match page.unwrap_or(1) {
        n @ 1..=100_000 => Ok((n - 1) * size),
        _ => Err(ApiError::Invalid),
    }
}

// Une case recomptée compte une seule fois dans la progression de l'équipe.
const SESSION: &str = r#"jsonb_build_object(
    'id',s.id::text, 'code','INV-'||lpad(s.id::text,greatest(8,length(s.id::text)),'0'),
    'status',s.status,'version',s.version,'siteId',s.site_id,'zoneId',s.zone_id,'createdAt',s.created_at,
    'locationCount',(SELECT count(*) FROM public.inventory_positions p WHERE p.session_id=s.id),
    'observedCount',(SELECT count(DISTINCT i.location_id) FROM public.inventory_scans i WHERE i.session_id=s.id),
    'openAnomalyCount',(SELECT count(*) FROM public.stock_anomalies a WHERE a.session_id=s.id AND a.status IN ('OPEN','IN_PROGRESS'))
)"#;

const ANOMALY: &str = r#"jsonb_build_object(
    'id',a.id::text,'code','ANO-'||lpad(a.id::text,greatest(8,length(a.id::text)),'0'),
    'status',a.status,'version',a.version,'severity',a.severity,'title',a.title,'description',a.description,
    'palletCode',(SELECT code FROM public.pallets WHERE id=a.pallet_id),
    'locationCode',(SELECT code FROM public.locations WHERE id=a.location_id),
    'assignedTo',a.assigned_to,'sessionId',a.session_id::text,'latestScanId',a.latest_scan_id::text,
    'missionCode',a.mission_code,'createdAt',a.created_at
)"#;

const SCAN: &str = r#"jsonb_build_object(
    'id',i.id::text,'sessionId',i.session_id::text,'locationCode',x.location_code,
    'scannedPalletCode',i.scanned_code,'palletVersion',i.observed_version,'result',i.result,
    'needsRecount',i.recount,'observedQuantities',i.observed_quantities,'createdAt',i.created_at
)"#;

/// Les champs communs sont des fragments fixes du logiciel. Je lie toujours
/// les filtres à part, sans intégrer le texte d'un utilisateur au SQL.
pub(super) async fn sessions(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    query: Search<Sessions>,
) -> Response {
    auth::user(&ctx, &headers, false).await?;
    let q = query.map_err(|_| ApiError::Invalid)?.0;
    let sql=format!("WITH page AS (SELECT * FROM public.inventory_sessions
        WHERE $1::uuid IS NULL OR site_id=$1 ORDER BY id DESC LIMIT 30 OFFSET $2)
        SELECT jsonb_build_object('items',coalesce(jsonb_agg({SESSION} ORDER BY s.id DESC),'[]'),
        'total',(SELECT count(*) FROM public.inventory_sessions WHERE $1::uuid IS NULL OR site_id=$1)) FROM page s");
    Ok(Json(
        sqlx::query_scalar(&sql)
            .bind(q.site_id)
            .bind(offset(q.page, 30)?)
            .fetch_one(&ctx.db)
            .await?,
    ))
}

/// Le même résumé sert à la création, à la sélection et à la clôture.
pub(super) async fn one_session(db: &mut PgConnection, id: i64) -> Result<Value, ApiError> {
    sqlx::query_scalar(&format!(
        "SELECT {SESSION} FROM public.inventory_sessions s WHERE s.id=$1"
    ))
    .bind(id)
    .fetch_optional(db)
    .await?
    .ok_or(ApiError::Missing("INVENTORY_SESSION_NOT_FOUND"))
}

/// Je refuse une session inconnue avant d'annoncer un inventaire vide.
pub(super) async fn session(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Response {
    auth::user(&ctx, &headers, false).await?;
    Ok(Json(
        one_session(&mut *ctx.db.acquire().await?, positive(&id)?).await?,
    ))
}

/// La recherche d'une adresse précise ignore le décalage d'une page précédente
/// et reste limitée au périmètre figé de la session choisie.
pub(super) async fn positions(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(id): Path<String>,
    query: Search<Positions>,
) -> Response {
    auth::user(&ctx, &headers, false).await?;
    let id = positive(&id)?;
    let q = query.map_err(|_| ApiError::Invalid)?.0;
    let code = q
        .location_code
        .as_deref()
        .map(|s| text(s, 1, 150))
        .transpose()?;
    let skip = offset(q.page, 50)?;
    let sql=format!("SELECT coalesce((SELECT jsonb_agg(jsonb_build_object(
            'locationId',x.location_id,'locationCode',x.location_code,
            'expectedPalletCode',p.code,'expectedPalletVersion',x.expected_version,'expectedItems',x.expected_items,
            'lastScan',CASE WHEN i.id IS NOT NULL THEN {SCAN} END) ORDER BY x.location_code)
        FROM (SELECT * FROM public.inventory_positions WHERE session_id=$1 AND ($2::text IS NULL OR location_code=$2)
            ORDER BY location_code LIMIT 50 OFFSET $3) x
        LEFT JOIN public.pallets p ON p.id=x.expected_id
        LEFT JOIN LATERAL (SELECT * FROM public.inventory_scans WHERE session_id=$1 AND location_id=x.location_id ORDER BY id DESC LIMIT 1) i ON true),'[]')
        FROM public.inventory_sessions WHERE id=$1");
    Ok(Json(
        sqlx::query_scalar(&sql)
            .bind(id)
            .bind(code)
            .bind(if code.is_some() { 0 } else { skip })
            .fetch_optional(&ctx.db)
            .await?
            .ok_or(ApiError::Missing("INVENTORY_SESSION_NOT_FOUND"))?,
    ))
}

/// Une vérification après panne doit relire ce scan, même si un collègue a
/// effectué un nouveau passage au même emplacement depuis la coupure.
pub(super) async fn scan(db: &mut PgConnection, id: i64) -> Result<Value, ApiError> {
    let sql = format!(
        "SELECT {SCAN} FROM public.inventory_scans i JOIN public.inventory_positions x
        USING(session_id,location_id) WHERE i.id=$1"
    );
    Ok(sqlx::query_scalar(&sql).bind(id).fetch_one(db).await?)
}

/// Le filtre de la file et le total s'appuient sur le même instant de lecture.
pub(super) async fn anomalies(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    query: Search<Queue>,
) -> Response {
    auth::user(&ctx, &headers, false).await?;
    let q = query.map_err(|_| ApiError::Invalid)?.0;
    if !matches!(
        q.status.as_deref(),
        None | Some("OPEN" | "IN_PROGRESS" | "RESOLVED" | "CANCELLED")
    ) {
        return Err(ApiError::Invalid);
    }
    let sql=format!("WITH page AS (SELECT * FROM public.stock_anomalies WHERE $1::text IS NULL OR status=$1 ORDER BY id DESC LIMIT 30 OFFSET $2)
        SELECT jsonb_build_object('items',coalesce(jsonb_agg({ANOMALY} ORDER BY a.id DESC),'[]'),
        'total',(SELECT count(*) FROM public.stock_anomalies WHERE $1::text IS NULL OR status=$1)) FROM page a");
    Ok(Json(
        sqlx::query_scalar(&sql)
            .bind(q.status)
            .bind(offset(q.page, 30)?)
            .fetch_one(&ctx.db)
            .await?,
    ))
}

/// Seuls les responsables choisissent le titulaire. Je limite la liste aux
/// personnes encore actives et capables de participer au traitement.
pub(super) async fn assignees(Extension(ctx): Extension<Context>, headers: HeaderMap) -> Response {
    let actor = auth::user(&ctx, &headers, false).await?;
    if !actor.roles.iter().any(|r| MANAGERS.contains(&r.as_str())) {
        return Err(ApiError::Forbidden);
    }
    let rows=sqlx::query_scalar::<_,Value>("SELECT jsonb_build_object('id',id,'displayName',display_name)
        FROM public.accounts WHERE active AND NOT technical AND roles && $1::text[] ORDER BY display_name,id LIMIT 100")
        .bind(STAFF).fetch_all(&ctx.db).await?;
    Ok(Json(Value::Array(rows)))
}

/// Le résultat renvoyé après attribution ou décision est celui de la base.
pub(super) async fn anomaly(db: &mut PgConnection, id: i64) -> Result<Value, ApiError> {
    sqlx::query_scalar(&format!(
        "SELECT {ANOMALY} FROM public.stock_anomalies a WHERE a.id=$1"
    ))
    .bind(id)
    .fetch_optional(db)
    .await?
    .ok_or(ApiError::Missing("ANOMALY_NOT_FOUND"))
}

/// Je rassemble la décision et ses observations sans mélanger plusieurs
/// versions lorsque deux responsables consultent la même file.
pub(super) async fn details(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Response {
    auth::user(&ctx, &headers, false).await?;
    let sql=format!("SELECT jsonb_build_object('anomaly',{ANOMALY},
        'observations',coalesce((SELECT jsonb_agg({SCAN} ORDER BY i.id DESC)
            FROM (SELECT * FROM public.inventory_scans WHERE session_id=a.session_id AND location_id=a.location_id ORDER BY id DESC LIMIT 30) i
            JOIN public.inventory_positions x USING(session_id,location_id)),'[]'),
        'actions',coalesce((SELECT jsonb_agg(jsonb_build_object('id',h.id::text,'action',h.action,'reason',h.reason,
            'movementId',h.movement_id,'createdAt',h.created_at) ORDER BY h.id DESC)
            FROM (SELECT * FROM public.anomaly_actions WHERE anomaly_id=a.id ORDER BY id DESC LIMIT 50) h),'[]'))
        FROM public.stock_anomalies a WHERE a.id=$1");
    Ok(Json(
        sqlx::query_scalar(&sql)
            .bind(positive(&id)?)
            .fetch_optional(&ctx.db)
            .await?
            .ok_or(ApiError::Missing("ANOMALY_NOT_FOUND"))?,
    ))
}
