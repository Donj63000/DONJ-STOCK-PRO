//! Je ne valide un déplacement que si l’état montré au cariste reste actuel.
//! Les requêtes d’écriture et le journal utilisent la même transaction, y compris au rejeu.
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgPool, Row};
use stock_domain::{
    DomainError, Mass, Pallet, Position, blockers, check_admission, check_loaded_height,
};
use stock_postgres::physical::{dimensions, grid, lock_racks};
use uuid::Uuid;

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MoveRequest {
    pub expected_version: i32,
    pub expected_source_location_code: String,
    pub to_location_code: String,
    pub reason: Option<String>,
    pub idempotency_key: Uuid,
}

#[derive(Debug)]
pub enum Refusal {
    Conflict(&'static str, &'static str),
    Unknown(&'static str),
    Physical(DomainError),
    Invalid,
    Forbidden,
    Database,
}

impl From<sqlx::Error> for Refusal {
    /// Je ne transmets ni requête SQL ni donnée d’un autre opérateur au navigateur.
    fn from(error: sqlx::Error) -> Self {
        if let Some(code) = error.as_database_error().and_then(|e| e.code()) {
            if code == "P5501" {
                return Self::Conflict(
                    "MISSION_RESERVED",
                    "Une mission réserve cette palette ou cette file. Consultez la mission avant de continuer.",
                );
            }
            eprintln!("Déplacement interrompu, code SQL {code}.");
        }
        Self::Database
    }
}
impl From<DomainError> for Refusal {
    fn from(value: DomainError) -> Self {
        Self::Physical(value)
    }
}

/// Je verrouille les lots dans le même ordre sur tous les postes. Une
/// décision qualité se termine avant la vérification ou attend la fin de
/// l'opération. Une ligne abîmée interdit aussi de sortir la palette entière.
pub async fn check_quality(db: &mut sqlx::PgConnection, pallets: &[Uuid]) -> Result<(), Refusal> {
    if pallets.is_empty() {
        return Err(Refusal::Invalid);
    }
    sqlx::query(
        "SELECT b.id FROM public.product_batches b
        JOIN public.pallet_lines l ON l.batch_id=b.id
        WHERE l.pallet_id=ANY($1) AND l.retired_at IS NULL ORDER BY b.id FOR SHARE OF b",
    )
    .bind(pallets)
    .execute(&mut *db)
    .await?;
    let allowed: bool = sqlx::query_scalar(
        "SELECT NOT EXISTS(SELECT FROM unnest($1::uuid[]) ids(id)
         WHERE NOT coalesce((SELECT bool_and(i.quality_status='OK') FROM public.stock_contents i
             WHERE i.pallet_id=ids.id AND i.retired_at IS NULL),false))",
    )
    .bind(pallets)
    .fetch_one(db)
    .await?;
    if !allowed {
        return Err(Refusal::Conflict(
            "PALLET_QUALITY_BLOCKED",
            "Déplacement refusé. Faites contrôler la palette et ses lots par le responsable qualité.",
        ));
    }
    Ok(())
}

/// Je distingue une nouvelle tentative de la même action d’une nouvelle saisie.
pub async fn move_pallet(
    db: &PgPool,
    actor: Uuid,
    code: &str,
    request: MoveRequest,
) -> Result<Value, Refusal> {
    move_pallet_with_key(db, actor, code, request, None).await
}

/// Je garde une seule transaction de déplacement. L'identité de la clé
/// vient du serveur, jamais de la requête métier reçue du terminal.
pub async fn move_pallet_with_key(
    db: &PgPool,
    actor: Uuid,
    code: &str,
    request: MoveRequest,
    integration_key: Option<i64>,
) -> Result<Value, Refusal> {
    if request.expected_version < 1
        || request.idempotency_key.get_version_num() != 4
        || request
            .reason
            .as_ref()
            .is_some_and(|s| s.chars().count() > 500)
        || [
            code,
            &request.expected_source_location_code,
            &request.to_location_code,
        ]
        .iter()
        .any(|s| s.is_empty() || s.len() > 150 || s.trim() != *s || s.chars().any(char::is_control))
    {
        return Err(Refusal::Invalid);
    }
    let body = json!({"code":code,"request":request});
    let key = request.idempotency_key;
    let mut tx = db.begin().await?;
    if let Some(key) = integration_key {
        let authorized: bool = sqlx::query_scalar("SELECT public.bind_integration($1,$2)")
            .bind(actor)
            .bind(key)
            .fetch_one(&mut *tx)
            .await?;
        if !authorized {
            return Err(Refusal::Forbidden);
        }
    }
    // Les droits sont relus dans la transaction avant de restituer un ancien succès.
    let allowed = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT 1 FROM public.accounts
       WHERE id=$1 AND active AND technical=$2 AND roles && ARRAY['FORKLIFT_DRIVER','STOCK_MANAGER','ADMIN'] FOR SHARE)",
    )
    .bind(actor)
    .bind(integration_key.is_some())
    .fetch_one(&mut *tx)
    .await?;
    if !allowed {
        return Err(Refusal::Forbidden);
    }
    // La clé entière est vérifiée en base. Le verrou compact ne décide jamais de l’identité.
    sqlx::query("SELECT pg_advisory_xact_lock($1)")
        .bind((key.as_u128() >> 64) as i64)
        .execute(&mut *tx)
        .await?;
    // La même clé protège la réception, l'inventaire et le déplacement.
    // Les transactions concurrentes sont déjà ordonnées par le verrou de la clé.
    if sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT FROM public.stock_confirmations WHERE intention=$1)
             OR EXISTS(SELECT FROM public.receipt_actions WHERE intention=$1)",
    )
    .bind(key)
    .fetch_one(&mut *tx)
    .await?
    {
        return Err(Refusal::Conflict(
            "IDEMPOTENCY_KEY_CONFLICT",
            "Cette confirmation appartient à une autre demande.",
        ));
    }
    if let Some((who, original, result)) = sqlx::query_as::<_, (Uuid, Value, Value)>(
        "SELECT actor_id,request,result FROM public.movements WHERE intention=$1",
    )
    .bind(key)
    .fetch_optional(&mut *tx)
    .await?
    {
        if who != actor || original != body {
            return Err(Refusal::Conflict(
                "IDEMPOTENCY_KEY_CONFLICT",
                "Cette confirmation appartient à une autre demande.",
            ));
        }
        tx.commit().await?;
        return Ok(result);
    }
    let row = sqlx::query(
        "SELECT p.*,s.height_mm AS support_height,coalesce(l.code,q.code) AS source,l.rack_id,l.level_no,l.depth_no
        FROM public.pallets p JOIN public.pallet_supports s ON s.id=p.support_id
        LEFT JOIN public.locations l ON l.id=p.location_id
        LEFT JOIN public.receiving_positions q ON q.id=p.receiving_position_id
        WHERE p.code=$1 FOR UPDATE OF p",
    )
    .bind(code)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(Refusal::Unknown("PALLET_NOT_FOUND"))?;
    let id: Uuid = row.try_get("id")?;
    let from: Option<Uuid> = row.try_get("location_id")?;
    let dock: Option<i64> = row.try_get("receiving_position_id")?;
    // Même un bon clôturé ne vaut pas contrôle de poids et de hauteur.
    // Cette lecture sous verrou interdit de sauter le contrôle via l'API.
    if from.is_none() == dock.is_none()
        || (dock.is_some()
            && row.try_get::<&str, _>("receipt_state")? != "READY_FOR_PUTAWAY"
            && !(row.try_get::<Option<&str>, _>("dock_kind")? == Some("TRANSFER_DOCK")
                && row.try_get::<Option<i64>, _>("gross_g")?.is_some()
                && row.try_get::<Option<i32>, _>("height_mm")?.is_some()))
    {
        return Err(Refusal::Conflict(
            "PALLET_STATUS_FORBIDDEN",
            "Contrôlez cette palette au quai avant son rangement.",
        ));
    }
    let source = row.try_get::<&str, _>("source")?;
    if row.try_get::<i32, _>("version")? != request.expected_version
        || source != request.expected_source_location_code
    {
        return Err(Refusal::Conflict(
            "PALLET_CONCURRENT_UPDATE",
            "Cette palette a changé. Relisez sa position.",
        ));
    }
    if row.try_get::<&str, _>("status")? != "IN_STOCK" {
        return Err(Refusal::Conflict(
            "PALLET_STATUS_FORBIDDEN",
            "Le statut de cette palette empêche son déplacement.",
        ));
    }

    if source == request.to_location_code {
        return Err(Refusal::Conflict(
            "PALLET_ALREADY_AT_LOCATION",
            "La palette occupe déjà cet emplacement.",
        ));
    }
    let (to, target_rack, level, depth) = sqlx::query_as::<_, (Uuid, i64, i16, i16)>(
        "SELECT id,rack_id,level_no,depth_no FROM public.locations WHERE code=$1 AND archived_at IS NULL",
    )
    .bind(&request.to_location_code)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(Refusal::Unknown("LOCATION_NOT_FOUND"))?;
    let source_rack: Option<i64> = row.try_get("rack_id")?;
    lock_racks(&mut tx, source_rack.unwrap_or(target_rack), target_rack).await?;
    check_quality(&mut tx, &[id]).await?;
    // Changer le repère d’une position pendant la sélection rendrait l’accord du cariste caduc.
    let stable = if let Some(position) = dock {
        // Le quai doit rester ouvert et appartenir au même site que le rack.
        // Je ne reprends aucun verrou sur le bon après celui de la palette.
        sqlx::query_scalar::<_, bool>(
            "SELECT q.site_id=r.site_id AND q.status='AVAILABLE'
            FROM public.receiving_positions q CROSS JOIN public.locations l
            JOIN public.racks r ON r.id=l.rack_id
            WHERE l.archived_at IS NULL AND r.archived_at IS NULL AND q.id=$1 AND q.code=$2 AND l.id=$3 AND l.code=$4 AND l.rack_id=$5
              AND l.level_no=$6 AND l.depth_no=$7 AND l.status='AVAILABLE' FOR SHARE OF q",
        )
        .bind(position)
        .bind(source)
        .bind(to)
        .bind(&request.to_location_code)
        .bind(target_rack)
        .bind(level)
        .bind(depth)
        .fetch_optional(&mut *tx)
        .await?
        .unwrap_or(false)
    } else {
        sqlx::query_scalar::<_,bool>("SELECT count(*)=2 FROM public.locations
       WHERE archived_at IS NULL AND ((id=$1 AND code=$2 AND rack_id=$3 AND level_no=$4 AND depth_no=$5 AND status='AVAILABLE')
          OR (id=$6 AND code=$7 AND rack_id=$8 AND level_no=$9 AND depth_no=$10 AND status='AVAILABLE'))")
        .bind(to).bind(&request.to_location_code).bind(target_rack).bind(level).bind(depth)
        .bind(from).bind(source).bind(source_rack).bind(row.try_get::<i16,_>("level_no")?).bind(row.try_get::<i16,_>("depth_no")?)
        .fetch_one(&mut *tx).await?
    };
    if !stable {
        return Err(Refusal::Physical(DomainError::LocationUnavailable));
    }
    let target = grid(&mut tx, target_rack).await?;
    if let Some(source_rack) = source_rack
        && source_rack != target_rack
    {
        let start = grid(&mut tx, source_rack).await?;
        if start.site != target.site {
            return Err(Refusal::Conflict(
                "INTER_SITE_TRANSFER_REQUIRED",
                "Utilisez un transfert entre sites.",
            ));
        }
        if !start.rack.available {
            return Err(Refusal::Physical(DomainError::LocationUnavailable));
        }
        let pos = Position {
            level: row.try_get::<i16, _>("level_no")? as u8,
            depth: row.try_get::<i16, _>("depth_no")? as u8,
        };
        let front = blockers(&start.rack, &start.slots, pos)?;
        if !front.is_empty() {
            return Err(Refusal::Physical(DomainError::SourceBlocked(front)));
        }
    }
    // Je vérifie aussi les anciennes palettes déplacées sans passer par les
    // suggestions. Le premier usage a figé les mesures du support en base.
    check_loaded_height(row.try_get("height_mm")?, row.try_get("support_height")?)?;
    let pallet = Pallet {
        id: Some(row.try_get::<i64, _>("physical_id")? as u64),
        dimensions: dimensions(&row)?,
        gross_mass: Mass::from_grams(row.try_get::<i64, _>("gross_g")? as u64),
        category_id: row
            .try_get::<Option<Uuid>, _>("category_id")?
            .map(|id| id.as_u128()),
    };
    check_admission(
        &target.rack,
        &target.slots,
        Position {
            level: level as u8,
            depth: depth as u8,
        },
        &pallet,
    )?;
    let movement = Uuid::new_v4();
    let source_id = from
        .map(|id| id.to_string())
        .or_else(|| dock.map(|id| id.to_string()));
    let result = json!({"movementId":movement,"palletId":id,"palletCode":code,"fromLocationId":source_id,
       "fromLocationCode":source,"toLocationId":to,"toLocationCode":request.to_location_code});
    // L’audit et le résultat de rejeu doivent disparaître aussi si l’écriture de la position échoue.
    sqlx::query("INSERT INTO public.movements(id,pallet_id,actor_id,from_id,to_id,kind,intention,request,result,from_position_id)
        VALUES($1,$2,$3,$4,$5,'MOVE',$6,$7,$8,$9)")
        .bind(movement).bind(id).bind(actor).bind(from).bind(to).bind(key).bind(body).bind(&result).bind(dock).execute(&mut *tx).await?;
    let changed=sqlx::query("UPDATE public.pallets SET location_id=$1,version=version+1,
        receipt_state=CASE WHEN dock_kind='RECEIVING_DOCK' THEN 'PUTAWAY' ELSE receipt_state END,
        receiving_position_id=NULL,current_transfer_id=NULL WHERE id=$2 AND version=$3
        AND location_id IS NOT DISTINCT FROM $4::uuid AND receiving_position_id IS NOT DISTINCT FROM $5::bigint")
        .bind(to).bind(id).bind(request.expected_version).bind(from).bind(dock).execute(&mut *tx).await?;
    if changed.rows_affected() != 1 {
        return Err(Refusal::Conflict(
            "PALLET_CONCURRENT_UPDATE",
            "Relisez la position de cette palette.",
        ));
    }
    sqlx::query(
        "INSERT INTO public.audit_events(actor_id,operation,subject_id) VALUES($1,'MOVE',$2)",
    )
    .bind(actor)
    .bind(movement)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(result)
}
