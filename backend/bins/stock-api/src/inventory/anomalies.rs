//! Je traite chaque signalement comme un dossier distinct. Le déclarant peut
//! transmettre un écart, seul un responsable peut l'attribuer ou le résoudre.
//! Une description libre ne donne jamais le droit de réécrire un stock.
use super::*;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Report {
    idempotency_key: Uuid,
    title: String,
    description: String,
    severity: String,
    pallet_code: Option<String>,
    location_code: Option<String>,
    mission_code: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Assignment {
    idempotency_key: Uuid,
    expected_version: i32,
    assigned_to: Uuid,
    reason: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Removal {
    pub pallet_code: String,
    pub location_code: String,
    pub empty_removed: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Decision {
    pub idempotency_key: Uuid,
    expected_version: i32,
    pub decision: String,
    pub reason: String,
    pub expected_pallet_version: Option<i32>,
    pub removal_verification: Option<Removal>,
}

/// Je garde le motif, l'auteur et le lien vers le mouvement éventuel, même
/// quand une observation plus récente est ajoutée au dossier.
pub(super) async fn record(
    db: &mut PgConnection,
    id: i64,
    actor: Uuid,
    action: &str,
    reason: &str,
    movement: Option<Uuid>,
) -> Result<(), ApiError> {
    sqlx::query(
        "INSERT INTO public.anomaly_actions(anomaly_id,actor_id,action,reason,movement_id)
        VALUES($1,$2,$3,$4,$5)",
    )
    .bind(id)
    .bind(actor)
    .bind(action)
    .bind(reason)
    .bind(movement)
    .execute(db)
    .await?;
    Ok(())
}

/// Un code non reconnu peut être décrit dans la note, sans le transformer en
/// lien vers une palette fictive ou un emplacement de l'entreprise voisine.
pub(super) async fn report(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    body: Body<Report>,
) -> Created {
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    let title = text(&input.title, 3, 160)?;
    let description = text(&input.description, 3, 2000)?;
    if !matches!(
        input.severity.as_str(),
        "LOW" | "MEDIUM" | "HIGH" | "CRITICAL"
    ) {
        return Err(ApiError::Invalid);
    }
    let mut op = Confirmation::begin(
        &ctx,
        &headers,
        STAFF,
        input.idempotency_key,
        "ANOMALY_REPORTED",
        json!(input),
    )
    .await?;
    if let Some(result) = op.previous {
        return Ok((StatusCode::CREATED, Json(result)));
    }
    let invalid = || {
        ApiError::Conflict(
            "ANOMALY_UNKNOWN_CONTEXT",
            "Identifiant inconnu. Décrivez le code dans la note ou relisez l’étiquette.",
        )
    };
    let pallet = if let Some(code) = &input.pallet_code {
        Some(
            sqlx::query_scalar::<_, Uuid>("SELECT id FROM public.pallets WHERE code=$1")
                .bind(text(code, 1, 100)?)
                .fetch_optional(&mut *op.tx)
                .await?
                .ok_or_else(invalid)?,
        )
    } else {
        None
    };
    let location = if let Some(code) = &input.location_code {
        Some(
            sqlx::query_scalar::<_, Uuid>(
                "SELECT id FROM public.locations WHERE archived_at IS NULL AND code=$1",
            )
            .bind(text(code, 1, 150)?)
            .fetch_optional(&mut *op.tx)
            .await?
            .ok_or_else(invalid)?,
        )
    } else {
        None
    };
    if let Some(code) = &input.mission_code {
        // Une anomalie de mission peut viser la case d'origine, une remise
        // refusée ou la position actuelle de la palette concernée.
        let matches:bool=sqlx::query_scalar("SELECT EXISTS(SELECT FROM public.stock_missions m
            JOIN public.stock_mission_items i ON i.mission_id=m.id JOIN public.pallets p ON p.id=i.pallet_id
            WHERE m.code=$1 AND ($2::uuid IS NULL OR p.id=$2) AND
              ($3::uuid IS NULL OR i.initial_location_id=$3 OR p.location_id=$3 OR $4::text=ANY(m.rejected)))")
            .bind(text(code,1,80)?).bind(pallet).bind(location).bind(&input.location_code)
            .fetch_one(&mut *op.tx).await?;
        if !matches {
            return Err(invalid());
        }
    }
    let (id, subject) = sqlx::query_as::<_, (i64, Uuid)>(
        "INSERT INTO public.stock_anomalies
        (reported_by,title,description,severity,pallet_id,location_id,mission_code)
        VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,public_id",
    )
    .bind(op.actor)
    .bind(title)
    .bind(description)
    .bind(&input.severity)
    .bind(pallet)
    .bind(location)
    .bind(input.mission_code)
    .fetch_one(&mut *op.tx)
    .await?;
    record(&mut op.tx, id, op.actor, "REPORTED", description, None).await?;
    let result = read::anomaly(&mut op.tx, id).await?;
    op.finish(
        subject,
        json!({"anomalyId":id,"severity":input.severity}),
        result,
    )
    .await
}

/// Un seul responsable peut appliquer une décision issue de la même version
/// de la fiche. Une nouvelle observation invalide également l'ancien formulaire.
async fn lock(
    db: &mut PgConnection,
    id: i64,
    version: i32,
) -> Result<(Uuid, Option<i64>), ApiError> {
    let (subject,current,status,scan)=sqlx::query_as::<_,(Uuid,i32,String,Option<i64>)>(
        "SELECT public_id,version,status,latest_scan_id FROM public.stock_anomalies WHERE id=$1 FOR UPDATE")
        .bind(id).fetch_optional(db).await?.ok_or(ApiError::Missing("ANOMALY_NOT_FOUND"))?;
    if current != version || !matches!(status.as_str(), "OPEN" | "IN_PROGRESS") {
        return Err(ApiError::Conflict(
            "ANOMALY_STALE",
            "Ce signalement a changé ou est déjà traité. Relisez le dossier.",
        ));
    }
    Ok((subject, scan))
}

/// L'affectation relit aussi le titulaire. Un compte désactivé entre
/// l'affichage du menu et la validation ne reçoit pas de mission.
pub(super) async fn assign(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body<Assignment>,
) -> Created {
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    let id = positive(&id)?;
    let reason = text(&input.reason, 3, 500)?;
    let mut op = Confirmation::begin(
        &ctx,
        &headers,
        MANAGERS,
        input.idempotency_key,
        "ANOMALY_ASSIGNED",
        json!([id, input]),
    )
    .await?;
    if let Some(result) = op.previous {
        return Ok((StatusCode::CREATED, Json(result)));
    }
    let (subject, _) = lock(&mut op.tx, id, input.expected_version).await?;
    operations::authorize(&mut op.tx, input.assigned_to, STAFF)
        .await
        .map_err(|cause| match cause {
            ApiError::Forbidden => ApiError::Conflict(
                "ANOMALY_ASSIGNEE",
                "Choisissez un intervenant actif dans la liste.",
            ),
            other => other,
        })?;
    sqlx::query("UPDATE public.stock_anomalies SET assigned_to=$2,version=version+1,status='IN_PROGRESS' WHERE id=$1")
        .bind(id).bind(input.assigned_to).execute(&mut *op.tx).await?;
    record(&mut op.tx, id, op.actor, "ASSIGNED", reason, None).await?;
    let result = read::anomaly(&mut op.tx, id).await?;
    op.finish(
        subject,
        json!({"anomalyId":id,"assignedTo":input.assigned_to,"reason":reason}),
        result,
    )
    .await
}

/// Je respecte l'ordre de verrouillage du comptage, session puis dossier puis
/// stock. Une session annulée ne peut plus justifier une rectification.
pub(super) async fn decide(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Body<Decision>,
) -> Created {
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    let id = positive(&id)?;
    let reason = text(&input.reason, 3, 500)?;
    let decision = input.decision.as_str();
    if !matches!(
        decision,
        "CANCEL" | "ACKNOWLEDGE" | "APPLY_QUANTITY" | "MARK_MISSING" | "ARCHIVE_EMPTY"
    ) || input.removal_verification.is_some() != (decision == "ARCHIVE_EMPTY")
        || input.expected_pallet_version.is_some_and(|v| v < 1)
    {
        return Err(ApiError::Invalid);
    }
    let mut op = Confirmation::begin(
        &ctx,
        &headers,
        MANAGERS,
        input.idempotency_key,
        "ANOMALY_DECIDED",
        json!([id, input]),
    )
    .await?;
    if let Some(result) = op.previous {
        return Ok((StatusCode::CREATED, Json(result)));
    }
    let session = sqlx::query_scalar::<_, String>(
        "SELECT s.status FROM public.inventory_sessions s
        JOIN public.stock_anomalies a ON a.session_id=s.id WHERE a.id=$1 FOR UPDATE OF s",
    )
    .bind(id)
    .fetch_optional(&mut *op.tx)
    .await?;
    let (subject, scan) = lock(&mut op.tx, id, input.expected_version).await?;
    let movement = match (decision, scan) {
        ("CANCEL", _) | ("ACKNOWLEDGE", None) => None,
        (_, None) => {
            return Err(ApiError::Conflict(
                "INVENTORY_PROOF_REQUIRED",
                "Une correction nécessite un relevé d’inventaire vérifié.",
            ));
        }
        (_, Some(_)) if session.as_deref() == Some("CANCELLED") => return Err(count::recheck()),
        (_, Some(scan)) => correction::apply(&mut op.tx, op.actor, id, scan, &input).await?,
    };
    let status = if decision == "CANCEL" {
        "CANCELLED"
    } else {
        "RESOLVED"
    };
    sqlx::query("UPDATE public.stock_anomalies SET status=$2,version=version+1 WHERE id=$1")
        .bind(id)
        .bind(status)
        .execute(&mut *op.tx)
        .await?;
    record(&mut op.tx, id, op.actor, decision, reason, movement).await?;
    let result = read::anomaly(&mut op.tx, id).await?;
    op.finish(subject,json!({"anomalyId":id,"scanId":scan,"decision":decision,"reason":reason,"movementId":movement}),result).await
}
