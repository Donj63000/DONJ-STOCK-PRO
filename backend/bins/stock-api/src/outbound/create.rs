//! Une commande exprime une demande commerciale. Sa création ne change
//! aucune palette et ne suppose jamais que la quantité est un poids.
use super::*;
use sqlx::types::chrono::DateTime;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Line {
    product_id: Uuid,
    quantity: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct NewOrder {
    site_id: Uuid,
    source_system: Option<String>,
    external_reference: Option<String>,
    destination: String,
    requested_departure_at: Option<String>,
    reason: String,
    idempotency_key: Uuid,
    lines: Vec<Line>,
}

/// Les dates d'échéance portent un décalage explicite pour éviter qu'un
/// changement d'heure du serveur déplace le départ prévu par l'entreprise.
pub(super) async fn create(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    body: Body<NewOrder>,
) -> Created {
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    let mut op = Confirmation::begin(
        &ctx,
        &headers,
        STAFF,
        input.idempotency_key,
        "ORDER_CREATED",
        json!(input),
    )
    .await?;
    if let Some(result) = op.previous {
        return Ok((StatusCode::CREATED, Json(result)));
    }
    if !(1..=20).contains(&input.lines.len()) {
        return Err(ApiError::Invalid);
    }
    let source = text(input.source_system.as_deref().unwrap_or("MANUAL"), 1, 60)?;
    let external = input
        .external_reference
        .as_deref()
        .filter(|s| !s.is_empty())
        .map(|s| text(s, 1, 120))
        .transpose()?;
    let time = input
        .requested_departure_at
        .as_deref()
        .filter(|s| !s.is_empty())
        .map(DateTime::parse_from_rfc3339)
        .transpose()
        .map_err(|_| ApiError::Invalid)?;
    let db = &mut *op.tx;
    operations::scope(db, Some(input.site_id), None).await?;
    let products = input
        .lines
        .iter()
        .map(|l| l.product_id)
        .collect::<BTreeSet<_>>();
    if products.len() != input.lines.len() {
        return Err(ApiError::Invalid);
    }
    let units = sqlx::query_as::<_, (Uuid, Uuid)>(
        "SELECT p.id,u.id FROM public.products p
        JOIN public.quantity_units u ON u.id=p.unit_id WHERE p.id=ANY($1) AND p.archived_at IS NULL
        AND u.archived_at IS NULL ORDER BY p.id FOR SHARE OF p,u",
    )
    .bind(products.into_iter().collect::<Vec<_>>())
    .fetch_all(&mut *db)
    .await?
    .into_iter()
    .collect::<BTreeMap<_, _>>();
    let (id,uid)=sqlx::query_as::<_,(i64,Uuid)>("WITH num AS(SELECT nextval('public.outbound_orders_id_seq') n)
        INSERT INTO public.outbound_orders(id,code,site_id,source_system,external_reference,destination,requested_departure_at,reason,created_by)
        OVERRIDING SYSTEM VALUE SELECT n,'OUT-'||to_char(now() AT TIME ZONE 'UTC','YYYY')||'-'||lpad(n::text,greatest(6,length(n::text)),'0'),
        $1,$2,$3,$4,$5,$6,$7 FROM num ON CONFLICT(site_id,source_system,external_reference) DO NOTHING RETURNING id,public_id")
        .bind(input.site_id).bind(source).bind(external).bind(text(&input.destination,3,240)?)
        .bind(time).bind(text(&input.reason,3,240)?).bind(op.actor).fetch_optional(&mut *db).await?
        .ok_or(ApiError::Conflict("ORDER_ALREADY_EXISTS","La référence existe déjà sur ce site."))?;
    for line in &input.lines {
        let unit = units.get(&line.product_id).ok_or(ApiError::Conflict(
            "PRODUCT_STATUS_FORBIDDEN",
            "Un article ou son unité est absent ou archivé.",
        ))?;
        sqlx::query("INSERT INTO public.outbound_lines(order_id,product_id,unit_id,quantity_milli) VALUES($1,$2,$3,$4)")
            .bind(id).bind(line.product_id).bind(unit).bind(milli(&line.quantity)?).execute(&mut *db).await?;
    }
    let result = read::details(db, id).await?;
    op.finish(
        uid,
        json!({"orderId":id,"lines":input.lines,"reason":input.reason}),
        result,
    )
    .await
}
