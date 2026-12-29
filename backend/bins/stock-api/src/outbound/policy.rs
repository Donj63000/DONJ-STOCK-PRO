//! Les surplus d'un article commandé et les articles absents de la commande
//! ont des règles indépendantes. Par défaut aucune exception n'est autorisée.
//! Une modification du règlement rend la décision précédente inutilisable.
use super::*;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Limit {
    product_id: Uuid,
    quantity: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Settings {
    expected_version: i32,
    surplus: String,
    unrequested: String,
    tolerances: Vec<Limit>,
    reason: String,
    idempotency_key: Uuid,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Consent {
    pub policy_version: i32,
    pub surplus_reason: Option<String>,
    pub unrequested_reason: Option<String>,
}

fn changed() -> ApiError {
    ApiError::Conflict(
        "ORDER_POLICY_CHANGED",
        "Les règles ou la sélection ont changé. Faites vérifier le bilan par un responsable.",
    )
}

/// Les lecteurs d'une politique peuvent travailler simultanément, mais aucune
/// écriture de politique ne peut se glisser entre la validation et le départ.
pub(super) async fn current(db: &mut PgConnection) -> Result<Value, ApiError> {
    sqlx::query("SELECT pg_advisory_xact_lock_shared(73,26)")
        .execute(&mut *db)
        .await?;
    Ok(sqlx::query_scalar(
        "SELECT jsonb_build_object('version',version,'surplus',surplus,'unrequested',unrequested,
        'tolerances',tolerances) FROM public.outbound_policies ORDER BY version DESC LIMIT 1",
    )
    .fetch_optional(db)
    .await?
    .unwrap_or_else(
        || json!({"version":0,"surplus":"FORBID","unrequested":"FORBID","tolerances":[]}),
    ))
}

/// La consultation des règles n'expose ni auteurs ni motifs individuels.
pub(super) async fn get_policy(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let mut tx = operations::reading(&ctx, &headers, READERS).await?;
    let result = current(&mut tx).await?;
    tx.commit().await?;
    Ok(Json(result))
}

/// Les seuils utilisent l'unité commerciale du produit. Sans seuil explicite
/// pour la référence, la tolérance est nulle.
pub(super) async fn set_policy(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    body: Body<Settings>,
) -> Created {
    let input = body.map_err(|_| ApiError::Invalid)?.0;
    let mut op = Confirmation::begin(
        &ctx,
        &headers,
        MANAGERS,
        input.idempotency_key,
        "ORDER_POLICY_CHANGED",
        json!(input),
    )
    .await?;
    if let Some(result) = op.previous {
        return Ok((StatusCode::CREATED, Json(result)));
    }
    let db = &mut *op.tx;
    text(&input.reason, 3, 240)?;
    if !matches!(input.surplus.as_str(), "FORBID" | "TOLERANCE" | "MANAGER")
        || !matches!(input.unrequested.as_str(), "FORBID" | "MANAGER")
        || input.tolerances.len() > 1000
        || (input.surplus != "TOLERANCE" && !input.tolerances.is_empty())
    {
        return Err(ApiError::Invalid);
    }
    sqlx::query("SELECT pg_advisory_xact_lock(73,26)")
        .execute(&mut *db)
        .await?;
    let previous = current(db).await?;
    if previous["version"] != input.expected_version {
        return Err(changed());
    }
    let mut products = BTreeMap::new();
    for limit in &input.tolerances {
        if products
            .insert(limit.product_id, milli(&limit.quantity)?)
            .is_some()
        {
            return Err(ApiError::Invalid);
        }
    }
    let ids = products.keys().copied().collect::<Vec<_>>();
    let units=sqlx::query_as::<_,(Uuid,Uuid,String,String)>("SELECT p.id,u.id,p.reference,u.label FROM public.products p
        JOIN public.quantity_units u ON u.id=p.unit_id WHERE p.id=ANY($1) AND p.archived_at IS NULL AND u.archived_at IS NULL
        ORDER BY p.id FOR SHARE OF p,u").bind(&ids).fetch_all(&mut *db).await?;
    if units.len() != ids.len() {
        return Err(ApiError::Invalid);
    }
    let limits = units
        .into_iter()
        .map(|(id, unit, reference, label)| {
            json!({"productId":id,"unitId":unit,
        "productReference":reference,"unitLabel":label,"quantity":amount(products[&id])})
        })
        .collect::<Vec<_>>();
    sqlx::query("INSERT INTO public.outbound_policies(version,surplus,unrequested,tolerances,actor_id,reason)
          VALUES($1,$2,$3,$4,$5,$6)").bind(input.expected_version+1).bind(input.surplus).bind(input.unrequested)
        .bind(json!(limits)).bind(op.actor).bind(&input.reason).execute(&mut *db).await?;
    let result = current(db).await?;
    let actor = op.actor;
    op.finish(
        actor,
        json!({"reason":input.reason,"before":previous,"after":result}),
        result,
    )
    .await
}

/// Je n'additionne que des quantités de même produit et de même unité.
/// Les départs antérieurs restent dans le total et les annulations sont exclues.
pub(super) async fn balance(
    db: &mut PgConnection,
    id: i64,
    extra: &Value,
) -> Result<Value, ApiError> {
    let rows=sqlx::query_scalar::<_,Value>("WITH requested AS(
        SELECT product_id,unit_id,quantity_milli FROM public.outbound_lines WHERE order_id=$1
    ), picked AS(
        SELECT items FROM public.outbound_allocations WHERE order_id=$1 AND state<>'RELEASED'
        UNION ALL SELECT $2::jsonb
    ), totals AS(
        SELECT (i->>'productId')::uuid product_id,(i->>'unitId')::uuid unit_id,
            sum((i->>'quantity')::numeric*1000)::bigint n
        FROM picked CROSS JOIN LATERAL jsonb_array_elements(items) i GROUP BY 1,2
    ) SELECT jsonb_build_object('productId',p.id,'productReference',p.reference,'unitId',u.id,'unitLabel',u.label,
        'ordered',trim_scale(coalesce(quantity_milli,0)::numeric/1000)::text,'selected',trim_scale(coalesce(n,0)::numeric/1000)::text,
        'delta',trim_scale((coalesce(n,0)-coalesce(quantity_milli,0))::numeric/1000)::text,'unrequested',quantity_milli IS NULL)
        FROM requested FULL JOIN totals USING(product_id,unit_id)
        JOIN public.products p ON p.id=coalesce(requested.product_id,totals.product_id)
        JOIN public.quantity_units u ON u.id=coalesce(requested.unit_id,totals.unit_id)
        ORDER BY p.id,u.id").bind(id).bind(extra).fetch_all(db).await?;
    Ok(json!(rows))
}

/// Je refuse chaque écart séparément et n'accorde jamais d'autorisation par
/// simple présence du motif général de la commande.
fn evaluate(policy: &Value, rows: &Value, consent: &Consent) -> Result<(), ApiError> {
    if policy["version"] != consent.policy_version {
        return Err(changed());
    }
    for line in rows.as_array().ok_or(ApiError::Unavailable)? {
        let delta = line["delta"].as_str().ok_or(ApiError::Unavailable)?;
        if delta.starts_with('-') || delta == "0" {
            continue;
        }
        if line["unrequested"] == true {
            if policy["unrequested"] != "MANAGER"
                || consent
                    .unrequested_reason
                    .as_deref()
                    .is_none_or(|s| text(s, 3, 240).is_err())
            {
                return Err(ApiError::Conflict(
                    "ORDER_UNREQUESTED",
                    "Un article hors commande nécessite une autorisation distincte prévue par l'entreprise.",
                ));
            }
            continue;
        }
        let accepted = match policy["surplus"].as_str() {
            Some("MANAGER") => consent
                .surplus_reason
                .as_deref()
                .is_some_and(|s| text(s, 3, 240).is_ok()),
            Some("TOLERANCE") => {
                let max = policy["tolerances"]
                    .as_array()
                    .and_then(|a| {
                        a.iter().find(|t| {
                            t["productId"] == line["productId"] && t["unitId"] == line["unitId"]
                        })
                    })
                    .and_then(|t| t["quantity"].as_str())
                    .map(milli)
                    .transpose()?
                    .unwrap_or(0);
                milli(delta)? <= max
            }
            _ => false,
        };
        if !accepted {
            return Err(ApiError::Conflict(
                "ORDER_SURPLUS",
                "Le surplus dépasse la règle de l'entreprise ou exige une autorisation motivée.",
            ));
        }
    }
    Ok(())
}

/// Le responsable signe la sélection entière après la réservation dans la même
/// transaction. Toute différence annule aussi les réservations et les mouvements.
pub(super) async fn approve(
    db: &mut PgConnection,
    id: i64,
    actor: Uuid,
    consent: &Consent,
) -> Result<Value, ApiError> {
    let rules = current(db).await?;
    let rows = balance(db, id, &json!([])).await?;
    evaluate(&rules, &rows, consent)?;
    let selection = selection(db, id).await?;
    if selection == json!([]) {
        return Err(ApiError::Invalid);
    }
    let decision = json!({"orderId":id,"actorId":actor,"policy":rules,"balance":rows,"consent":consent,"selection":selection});
    sqlx::query("UPDATE public.outbound_orders SET approval=$2 WHERE id=$1")
        .bind(id)
        .bind(&decision)
        .execute(db)
        .await?;
    Ok(decision)
}

/// La preuve mentionne aussi le quai de chaque support et son contenu exact.
async fn selection(db: &mut PgConnection, id: i64) -> Result<Value, ApiError> {
    Ok(sqlx::query_scalar(
        "SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'palletId',pallet_id,
        'positionId',position_id,'items',items) ORDER BY id),'[]'::jsonb)
        FROM public.outbound_allocations WHERE order_id=$1 AND state<>'RELEASED'",
    )
    .bind(id)
    .fetch_one(db)
    .await?)
}

/// Le cariste ne peut réutiliser un accord sur une autre commande ou après
/// une modification des règles. Le responsable doit alors revoir le bilan.
pub(super) async fn verify(db: &mut PgConnection, id: i64) -> Result<(), ApiError> {
    let proof: Value = sqlx::query_scalar(
        "SELECT coalesce(approval,'{}'::jsonb) FROM public.outbound_orders WHERE id=$1",
    )
    .bind(id)
    .fetch_one(&mut *db)
    .await?;
    if proof["orderId"] != id
        || proof["policy"] != current(db).await?
        || proof["selection"] != selection(db, id).await?
        || proof["balance"] != balance(db, id, &json!([])).await?
    {
        return Err(changed());
    }
    let consent: Consent =
        serde_json::from_value(proof["consent"].clone()).map_err(|_| changed())?;
    evaluate(&proof["policy"], &proof["balance"], &consent)
}

#[cfg(test)]
mod tests {
    use super::*;
    /// Les 3 cartons B restent indépendants de la marge de 2 cartons A.
    #[test]
    fn exact_boundary_and_other_products() {
        let mut policy = json!({"version":1,"surplus":"TOLERANCE","unrequested":"FORBID",
            "tolerances":[{"productId":"A","unitId":"carton","quantity":"2"}]});
        let mut consent = Consent {
            policy_version: 1,
            surplus_reason: None,
            unrequested_reason: None,
        };
        for n in [18, 19, 20, 21] {
            let mut rows = json!([{"productId":"A","unitId":"carton","delta":(n-18).to_string(),"unrequested":false}]);
            assert_eq!(evaluate(&policy, &rows, &consent).is_ok(), n <= 20);
            rows.as_array_mut()
                .unwrap()
                .push(json!({"productId":"B","delta":"3","unrequested":true}));
            assert!(evaluate(&policy, &rows, &consent).is_err());
        }
        policy["unrequested"] = json!("MANAGER");
        let extra = json!([{"unrequested":true,"delta":"3"}]);
        consent.surplus_reason = Some("Marge de colisage".into());
        assert!(evaluate(&policy, &extra, &consent).is_err());
        consent.unrequested_reason = Some("Accord pour le produit B".into());
        assert!(evaluate(&policy, &extra, &consent).is_ok());
        consent.policy_version = 0;
        assert!(evaluate(&policy, &extra, &consent).is_err());
    }
}
