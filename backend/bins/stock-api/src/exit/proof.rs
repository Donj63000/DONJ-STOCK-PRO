//! Je ne valide qu'une proposition appartenant au compte connecté et dont
//! les mêmes palettes, lots et obstacles sont encore présents sous verrou.
use super::{input::Input, source, stale};
use crate::{ApiError, handling, operations};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Selection {
    pub proposal_id: Uuid,
    pub request: Value,
    pub selected_pallet_codes: Vec<String>,
    pub plan_id: Option<String>,
    pub reason: Option<String>,
    pub idempotency_key: Option<String>,
    pub device_label: Option<String>,
}

impl Selection {
    /// Le client historique construit une clé déterministe à partir de la
    /// proposition. Je n'accepte cette forme que si les deux UUID concordent.
    pub fn key(&self) -> Result<Uuid, ApiError> {
        if let Some(reason) = &self.reason {
            operations::text(reason, 3, 500)?;
        }
        if let Some(device) = &self.device_label {
            operations::text(device, 1, 100)?;
        }
        match self.idempotency_key.as_deref() {
            Some(k) if k == format!("exit-confirm:{}", self.proposal_id) => Ok(self.proposal_id),
            Some(k) => Uuid::parse_str(k).map_err(|_| ApiError::Invalid),
            None => Ok(self.proposal_id),
        }
    }
}

pub(super) async fn save(
    db: &mut PgConnection,
    actor: Uuid,
    request: &Value,
    plan: &mut Value,
    snapshot: &Value,
) -> Result<(), ApiError> {
    let id = Uuid::new_v4();
    let expires: String = sqlx::query_scalar(
        "INSERT INTO public.exit_proposals(id,actor_id,expires_at,request,plan,snapshot)
    VALUES($1,$2,clock_timestamp()+interval '30 minutes',$3,$4,$5)
    RETURNING to_char(expires_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')",
    )
    .bind(id)
    .bind(actor)
    .bind(request)
    .bind(&*plan)
    .bind(snapshot)
    .fetch_one(db)
    .await?;
    plan["proposalId"] = json!(id);
    plan["expiresAt"] = json!(expires);
    Ok(())
}

/// Je relis la preuve même si le serveur avait affiché une sélection de même
/// numéro. Les contrôles ne dépendent jamais du seul libellé de la proposition.
pub(crate) async fn validate_selection(
    db: &mut PgConnection,
    actor: Uuid,
    input: &Selection,
) -> Result<(Uuid, Value), ApiError> {
    if !(1..=40).contains(&input.selected_pallet_codes.len()) {
        return Err(ApiError::Invalid);
    }
    let (request, mut plan, snapshot) = sqlx::query_as::<_, (Value, Value, Value)>(
        "SELECT request,plan,snapshot
    FROM public.exit_proposals WHERE id=$1 AND actor_id=$2 AND expires_at>clock_timestamp()",
    )
    .bind(input.proposal_id)
    .bind(actor)
    .fetch_optional(&mut *db)
    .await?
    .ok_or_else(stale)?;
    let site: Uuid = serde_json::from_value(request["siteId"].clone()).map_err(|_| stale())?;
    let criteria = serde_json::from_value::<Input>(input.request.clone())
        .map_err(|_| ApiError::Invalid)?
        .checked(site)?;
    if request != criteria.request || input.plan_id.as_ref().is_some_and(|p| plan["id"] != *p) {
        return Err(stale());
    }
    let rows = snapshot.as_array().ok_or_else(stale)?;
    let mut proposed = rows
        .iter()
        .map(|r| r["code"].as_str().ok_or_else(stale))
        .collect::<Result<Vec<_>, _>>()?;
    let mut codes = input
        .selected_pallet_codes
        .iter()
        .map(String::as_str)
        .collect::<Vec<_>>();
    codes.sort_unstable();
    proposed.sort_unstable();
    if codes != proposed {
        return Err(stale());
    }
    let ids = rows
        .iter()
        .map(|r| serde_json::from_value::<Uuid>(r["id"].clone()).map_err(|_| stale()))
        .collect::<Result<Vec<_>, _>>()?;
    handling::lock_stock(db, &input.selected_pallet_codes).await?;
    handling::releasable(db, &ids).await?;
    if source::details(db, &criteria, &ids).await? != *rows {
        return Err(stale());
    }
    let valid: bool = sqlx::query_scalar(
        "SELECT expires_at>clock_timestamp() FROM public.exit_proposals WHERE id=$1",
    )
    .bind(input.proposal_id)
    .fetch_one(db)
    .await?;
    if !valid {
        return Err(stale());
    }
    plan["proposalId"] = json!(input.proposal_id);
    Ok((site, plan))
}

/// Les quantités à réserver viennent de la commande encore ouverte. Je
/// reconstruis sa demande pour exclure une preuve d'un autre produit ou site.
pub(crate) async fn validate_order(
    db: &mut PgConnection,
    actor: Uuid,
    site: Uuid,
    product: Uuid,
    target_milli: i64,
    selection: &Value,
) -> Result<Value, ApiError> {
    let expected = super::line_request(site, product, Some(target_milli))?.checked(site)?;
    let request = json!({"request":expected.request,"proposalId":selection["proposalId"],
     "planId":selection["planId"],"selectedPalletCodes":selection["selectedPalletCodes"]});
    let input: Selection = serde_json::from_value(request).map_err(|_| ApiError::Invalid)?;
    Ok(validate_selection(db, actor, &input).await?.1)
}
