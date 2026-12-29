//! Je rassemble ici les contrôles physiques et la trace des sorties et des transferts.
//! Le bon donne l'intention. Je vérifie de nouveau le stock réel, sous verrou,
//! juste avant de libérer une case ou de changer le statut d'une palette.
use crate::{
    ApiError,
    operations::{MANAGERS, authorize, text},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use stock_application::movement::{Refusal, check_quality};
use stock_domain::{DomainError, Position, ScanKind, blockers, parse_scan};
use stock_postgres::physical::grid;
use uuid::Uuid;

pub(crate) const DRIVERS: &[&str] = &["FORKLIFT_DRIVER", "STOCK_MANAGER", "ADMIN"];

/// Un code article, un identifiant fournisseur et un numéro de palette ne sont
/// pas interchangeables, même quand le produit paraît unique dans le dépôt.
pub(crate) fn pallet_code(raw: &str) -> Result<String, ApiError> {
    let parsed = parse_scan(raw).map_err(|_| ApiError::Invalid)?;
    if parsed.kind != ScanKind::Pallet {
        return Err(ApiError::Invalid);
    }
    Ok(parsed.code)
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Verification {
    pub mode: String,
    pub pallet_code: String,
    pub location_code: String,
    pub manual_reason: Option<String>,
}
impl Verification {
    /// Je compare les deux lectures aux objets que l'opération a verrouillés.
    /// Une saisie de secours exige un motif et les droits d'un responsable.
    pub async fn verify(
        &self,
        db: &mut PgConnection,
        actor: Uuid,
        expected: &str,
        location: &str,
    ) -> Result<(), ApiError> {
        match (self.mode.as_str(), self.manual_reason.as_deref()) {
            ("SCAN", None) => {}
            ("MANUAL", Some(reason)) => {
                authorize(db, actor, MANAGERS).await?;
                text(reason, 3, 240)?;
            }
            _ => return Err(ApiError::Invalid),
        }
        let address = parse_scan(&self.location_code).map_err(|_| ApiError::Invalid)?;
        if !matches!(address.kind, ScanKind::Location(_) | ScanKind::Dock)
            || pallet_code(&self.pallet_code)? != expected
            || address.code != location
        {
            return Err(ApiError::Conflict(
                "MISSION_SCAN_MISMATCH",
                "Les étiquettes ne correspondent pas à cette étape. Relisez la palette et son emplacement.",
            ));
        }
        Ok(())
    }
}

/// Je prends tous les supports concernés dans le même ordre, puis tous leurs
/// racks. Cela évite de verrouiller deux files en sens opposé sur deux postes.
pub(crate) async fn lock_stock(
    db: &mut PgConnection,
    codes: &[String],
) -> Result<Vec<Uuid>, ApiError> {
    if codes.is_empty() {
        return Err(ApiError::Invalid);
    }
    let ids = sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM public.pallets WHERE code=ANY($1) ORDER BY id FOR UPDATE",
    )
    .bind(codes)
    .fetch_all(&mut *db)
    .await?;
    if ids.len() != codes.len() {
        return Err(ApiError::Conflict(
            "PALLET_NOT_FOUND",
            "Vérifiez les codes. Une palette est inconnue ou figure deux fois dans la sélection.",
        ));
    }
    sqlx::query(
        "SELECT id FROM public.racks WHERE id IN (SELECT l.rack_id FROM public.pallets p
        JOIN public.locations l ON l.id=p.location_id WHERE p.id=ANY($1)) ORDER BY id FOR UPDATE",
    )
    .bind(&ids)
    .execute(&mut *db)
    .await?;
    Ok(ids)
}

/// La commande peut concerner un seul produit. Je contrôle toutes les lignes
/// de la palette mixte, y compris les marchandises qui partiront en surplus.
pub(crate) async fn releasable(db: &mut PgConnection, ids: &[Uuid]) -> Result<(), ApiError> {
    let active = sqlx::query_scalar::<_, bool>(
        "SELECT a.archived_at IS NULL FROM public.products a
        WHERE EXISTS(SELECT FROM public.pallet_lines l WHERE l.reference=a.reference
        AND l.pallet_id=ANY($1) AND l.retired_at IS NULL) ORDER BY a.id FOR SHARE",
    )
    .bind(ids)
    .fetch_all(&mut *db)
    .await?;
    if active.is_empty() || active.contains(&false) {
        return Err(ApiError::Conflict(
            "PALLET_STATUS_FORBIDDEN",
            "Un article de la palette est absent ou archivé. Contrôlez son contenu avant le départ.",
        ));
    }
    check_quality(db, ids).await?;
    Ok(())
}

pub(crate) struct Origin {
    pub pallet: Uuid,
    pub slot: Uuid,
    pub code: String,
    pub version: i32,
    pub status: String,
    pub transfer: Option<i64>,
    pub rack: i64,
    pub position: Position,
}

/// Je relis la position courante après les verrous, jamais à partir d'une
/// proposition affichée qui peut dater de plusieurs minutes.
pub(crate) async fn origin(
    db: &mut PgConnection,
    code: &str,
    site: Uuid,
) -> Result<Origin, ApiError> {
    let row=sqlx::query("SELECT p.id,p.location_id,p.version,p.status,p.current_transfer_id,l.code,
        l.rack_id,l.level_no,l.depth_no FROM public.pallets p
        JOIN public.locations l ON l.id=p.location_id JOIN public.racks r ON r.id=l.rack_id
        WHERE p.code=$1 AND r.site_id=$2 AND p.receipt_state IN ('NONE','PUTAWAY')
          AND l.archived_at IS NULL AND l.status='AVAILABLE' AND r.archived_at IS NULL AND r.available AND r.attested")
        .bind(code).bind(site).fetch_optional(db).await?.ok_or(ApiError::Conflict("LOCATION_STATUS_FORBIDDEN",
            "La palette doit être rangée sur le site de départ, dans un rack contrôlé et une case disponible."))?;
    Ok(Origin {
        pallet: row.try_get("id")?,
        slot: row.try_get("location_id")?,
        code: row.try_get("code")?,
        version: row.try_get("version")?,
        status: row.try_get("status")?,
        transfer: row.try_get("current_transfer_id")?,
        rack: row.try_get("rack_id")?,
        position: Position {
            level: row.try_get::<i16, _>("level_no")? as u8,
            depth: row.try_get::<i16, _>("depth_no")? as u8,
        },
    })
}

impl Origin {
    /// Plusieurs palettes d'une file peuvent partir sur un même bon. Je relis
    /// les obstacles avant chacune, dans l'ordre des prélèvements confirmés.
    pub async fn accessible(&self, db: &mut PgConnection) -> Result<(), ApiError> {
        let start = grid(db, self.rack).await?;
        let front =
            blockers(&start.rack, &start.slots, self.position).map_err(Refusal::Physical)?;
        if !front.is_empty() {
            return Err(Refusal::Physical(DomainError::SourceBlocked(front)).into());
        }
        Ok(())
    }
}

#[derive(Clone, Copy)]
pub(crate) enum Place {
    None,
    Slot(Uuid),
    Dock(i64),
}
impl Place {
    /// Je représente un transport sans adresse, sans fabriquer une case.
    fn fields(self) -> (Option<Uuid>, Option<i64>) {
        match self {
            Self::None => (None, None),
            Self::Slot(id) => (Some(id), None),
            Self::Dock(id) => (None, Some(id)),
        }
    }
}

pub(crate) struct Movement {
    pub actor: Uuid,
    pub pallet: Uuid,
    pub kind: &'static str,
    pub from: Place,
    pub to: Place,
    pub transfer: Option<i64>,
}

impl Movement {
    /// Le mouvement et le document sont écrits ensemble. Une confirmation de
    /// groupe possède un identifiant par palette et garde le détail des lots
    /// avec les quantités de l'instant, même si le contenu change plus tard.
    pub async fn record(self, db: &mut PgConnection, request: Value) -> Result<Uuid, ApiError> {
        let (source, from_dock) = self.from.fields();
        let (target, to_dock) = self.to.fields();
        let id = Uuid::new_v4();
        let items = contents(db, self.pallet).await?;
        let result = json!({"movementId":id,"pallet":{"id":self.pallet,"items":items}});
        sqlx::query(
            "INSERT INTO public.movements(id,pallet_id,actor_id,kind,from_id,from_position_id,
                to_id,to_position_id,transfer_id,intention,request,result)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",
        )
        .bind(id)
        .bind(self.pallet)
        .bind(self.actor)
        .bind(self.kind)
        .bind(source)
        .bind(from_dock)
        .bind(target)
        .bind(to_dock)
        .bind(self.transfer)
        .bind(Uuid::new_v4())
        .bind(request)
        .bind(result)
        .execute(db)
        .await?;
        Ok(id)
    }
}

/// Je conserve la quantité commerciale en millièmes, séparément du poids.
pub(crate) async fn contents(db: &mut PgConnection, id: Uuid) -> Result<Value, ApiError> {
    Ok(sqlx::query_scalar("SELECT coalesce(jsonb_agg(jsonb_build_object(
        'productReference',l.reference,'productId',a.id,'batchLotNumber',l.lot_number,'unitLabel',l.unit,'unitId',l.unit_id,
        'quantity',trim_scale(l.quantity_milli::numeric/1000)::text) ORDER BY l.line_no),'[]'::jsonb)
        FROM public.stock_contents l JOIN public.products a ON a.reference=l.reference
        WHERE l.pallet_id=$1 AND l.retired_at IS NULL").bind(id).fetch_one(db).await?)
}
