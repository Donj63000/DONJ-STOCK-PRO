//! Je prépare les réaménagements dans le même ordre pour l'éditeur et les CSV.
//! Chaque contrôle est refait sous verrou. Une case retirée reste reliée à ses
//! impressions et mouvements, même si on rétablit ensuite la profondeur.
use super::{
    ApiError,
    layout::{Layout, Request},
    projection::{self, Projection},
    read, repository,
};
use crate::operations;
use serde_json::{Value, json};
use sqlx::{PgConnection, Postgres, Transaction};
use stock_domain::{ScanKind, parse_scan};
use uuid::Uuid;

pub(super) const VERSION: ApiError = ApiError::Conflict(
    "RACK_VERSION_CONFLICT",
    "Le rack a changé depuis votre lecture. Actualisez ses mesures avant de confirmer.",
);
pub(super) const OCCUPIED: ApiError = ApiError::Conflict(
    "RACK_OCCUPIED",
    "La travée contient encore des palettes. Déplacez-les avant de changer sa structure, sa charge ou son affectation.",
);

/// Ce verrou ne couvre que les travaux de configuration et la photographie
/// initiale d'un inventaire. Les caristes ne verrouillent que leurs propres racks.
pub(super) async fn transaction(
    ctx: &platform::Context,
    actor: Uuid,
    apply: bool,
) -> Result<Transaction<'static, Postgres>, ApiError> {
    let mut tx = ctx.db.begin().await?;
    if !apply {
        sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query("SET LOCAL lock_timeout='5s'")
        .execute(&mut *tx)
        .await?;
    sqlx::query("SET LOCAL statement_timeout='15s'")
        .execute(&mut *tx)
        .await?;
    operations::authorize(&mut tx, actor, &["ADMIN"]).await?;
    if apply {
        sqlx::query("SELECT pg_advisory_xact_lock(17430988,0)")
            .execute(&mut *tx)
            .await?;
    }
    Ok(tx)
}

pub(super) struct Current {
    pub id: i64,
    pub uuid: Uuid,
    pub revision: i64,
    pub data: Value,
    pub archived: bool,
    pub status: String,
    pub occupied: bool,
}

/// Une ancienne révision ne peut pas écraser une cote ajustée dans un autre onglet.
pub(super) async fn current(
    db: &mut PgConnection,
    code: &str,
    lock: bool,
) -> Result<Option<Current>, ApiError> {
    let scan = parse_scan(code).map_err(|_| ApiError::Invalid)?;
    if scan.kind != ScanKind::Rack || scan.code != code {
        return Err(ApiError::Invalid);
    }
    let suffix = if lock { " FOR UPDATE" } else { "" };
    let query=format!("SELECT id,public_id,revision,archived_at IS NOT NULL,coalesce(previous_status,editor_status)
        FROM public.racks WHERE code=$1{suffix}");
    let Some((id, uuid, revision, archived, status)) =
        sqlx::query_as::<_, (i64, Uuid, i64, bool, String)>(&query)
            .bind(code)
            .fetch_optional(&mut *db)
            .await?
    else {
        return Ok(None);
    };
    let data = read::record(db, code).await?;
    let occupied = data["activePalletCount"] != 0;
    Ok(Some(Current {
        id,
        uuid,
        revision,
        data,
        archived,
        status,
        occupied,
    }))
}

/// Seuls des paramètres de grille ou de fonctionnement peuvent être modifiés.
/// L'adresse, l'auteur, les dates et les identifiants sont toujours imposés.
impl Current {
    pub fn configuration(&self) -> Result<Value, ApiError> {
        let mut data = self.data["geometryDefaults"].clone();
        if !data.is_object() {
            return Err(ApiError::Conflict(
                "RACK_GEOMETRY_CONFIGURATION_REQUIRED",
                "Complétez le relevé de la travée avant cette modification.",
            ));
        }
        for field in [
            "siteCode",
            "zoneCode",
            "aisle",
            "bay",
            "accessMode",
            "firstLevelOnGround",
            "maxWeightKg",
            "storageCategoryId",
        ] {
            data[field] = self.data[field].clone();
        }
        data["status"] = json!(self.status);
        Ok(data)
    }

    pub fn apply_fields(&self, input: &Value) -> Result<Layout, ApiError> {
        let object = input.as_object().ok_or(ApiError::Invalid)?;
        if object
            .get("expectedVersion")
            .and_then(Value::as_i64)
            .is_none_or(|v| v < 1)
        {
            return Err(ApiError::Invalid);
        }
        if input["expectedVersion"] != self.revision {
            return Err(VERSION);
        }
        let mut fields = self.configuration()?;
        for (key, value) in object {
            if key == "expectedVersion" {
                continue;
            }
            if matches!(key.as_str(), "siteCode" | "zoneCode" | "aisle" | "bay")
                || (fields.get(key).is_none()
                    && !matches!(key.as_str(), "measurementAttestation" | "reason"))
                || (value.is_null()
                    && !matches!(
                        key.as_str(),
                        "storageCategoryId" | "maxWeightKg" | "locationMaxWeightKg"
                    ))
            {
                return Err(ApiError::Invalid);
            }
            fields[key] = value.clone();
        }
        let reason = input["reason"].as_str().ok_or(ApiError::Invalid)?;
        operations::text(reason, 3, 240)?;
        serde_json::from_value::<Request>(fields)
            .map_err(|_| ApiError::Invalid)?
            .validate()
    }
}

/// Les adresses photographiées doivent rester interprétables jusqu'à la fin
/// du comptage. Le contrôle porte sur les sessions encore ouvertes uniquement.
pub(super) async fn inventory(db: &mut PgConnection, id: i64) -> Result<(), ApiError> {
    if sqlx::query_scalar::<_,bool>("SELECT EXISTS(SELECT FROM public.inventory_sessions s
        JOIN public.inventory_positions i ON i.session_id=s.id JOIN public.locations l ON l.id=i.location_id
        WHERE l.rack_id=$1 AND s.status='OPEN')").bind(id).fetch_one(db).await?{
        return Err(ApiError::Conflict("RACK_INVENTORY_OPEN","Un inventaire concerne encore cette travée. Terminez-le avant de modifier ses emplacements."));
    }
    Ok(())
}

pub(super) struct Plan {
    pub projection: Projection,
    pub reset: bool,
    pub attested: bool,
    pub regenerate: bool,
    pub labels: i64,
    pub edited: bool,
}

/// Je relis la charge et les exceptions locales même pour une confirmation
/// qui provient d'un tableur. Le rapport donne l'impact avant l'écriture.
pub(super) async fn plan(
    db: &mut PgConnection,
    current: &Current,
    layout: &Layout,
    apply: bool,
    preview: bool,
) -> Result<Plan, ApiError> {
    let r = &layout.input;
    let data = &current.data;
    let status = r.status.as_deref().unwrap_or("AVAILABLE");
    let regenerate = current.archived
        || layout.defaults != data["geometryDefaults"]
        || data["firstLevelOnGround"] != r.first_level_on_ground;
    let reset = regenerate
        || data["maxWeightKg"] != json!(r.max_weight_kg)
        || data["accessMode"] != r.access_mode;
    let category = data["storageCategoryId"] != json!(r.storage_category_id);
    if current.occupied && (reset || category || matches!(status, "RESERVED" | "DISABLED")) {
        return Err(OCCUPIED);
    }
    if regenerate {
        inventory(db, current.id).await?;
    }
    crate::catalogue::storage_category(db, r.storage_category_id, apply).await?;
    let zone = repository::zone(db, layout, apply).await?;
    let (a, b) = layout.bounds.half_mm();
    if sqlx::query_scalar::<_,bool>("SELECT EXISTS(SELECT FROM public.racks WHERE zone_id=$1 AND id<>$2
        AND archived_at IS NULL AND x_span && int8range($3,$4,'[)') AND y_span && int8range($5,$6,'[)')
        AND z_span && int8range($7,$8,'[)'))").bind(zone.id).bind(current.id)
        .bind(a[0]).bind(b[0]).bind(a[1]).bind(b[1]).bind(a[2]).bind(b[2]).fetch_one(&mut *db).await?{
        return Err(ApiError::Conflict("RACK_GEOMETRY_COLLISION","Une autre travée occupe déjà ce volume. Vérifiez le plan de la zone."));
    }
    let edited =
        reset || category || status != current.status || r.measurement_attestation.is_some();
    let attested = r.measurement_attestation.is_some()
        || (!reset && !data["measurementAttestation"].is_null());
    let projection = projection::project(layout, data, attested, preview)?;
    let labels = if projection.removed.is_empty() {
        0
    } else {
        sqlx::query_scalar(
            "SELECT count(*) FROM public.label_print_jobs WHERE label_type='LOCATION'
            AND status='REQUESTED' AND target_code=ANY($1)",
        )
        .bind(&projection.removed)
        .fetch_one(db)
        .await?
    };
    Ok(Plan {
        projection,
        reset,
        attested,
        regenerate,
        labels,
        edited,
    })
}

/// Une ancienne impression en attente ne doit jamais pouvoir être validée
/// après le retrait d'une adresse. Je conserve chaque annulation nominative.
pub(super) async fn cancel(
    db: &mut PgConnection,
    actor: Uuid,
    codes: &[String],
) -> Result<i64, ApiError> {
    if codes.is_empty() {
        return Ok(0);
    }
    let count=sqlx::query("WITH cancelled AS (
        UPDATE public.label_print_jobs SET status='CANCELLED',completed_by=$1,completed_at=clock_timestamp(),
        completion_reason='Adresse retirée du plan de stockage' WHERE label_type IN ('LOCATION','RACK')
        AND status='REQUESTED' AND target_code=ANY($2) RETURNING id,target_id,target_code,label_type)
        INSERT INTO public.audit_events(actor_id,operation,subject_id,details,happened_at)
        SELECT $1,'LABEL_PRINT_CANCELLED',target_id,jsonb_build_object('targetCode',target_code,'labelType',label_type,
            'jobId',id::text,'reason','Adresse retirée du plan de stockage'),clock_timestamp() FROM cancelled")
        .bind(actor).bind(codes).execute(db).await?.rows_affected();
    Ok(count as i64)
}

/// Retirer temporairement la grille dans la transaction évite de comparer
/// le nouveau P02 à l'ancien P03 lors d'un changement de pas. La référence
/// stable et les états locaux sont conservés sans suppression physique.
async fn rebuild(
    db: &mut PgConnection,
    actor: Uuid,
    id: i64,
    rows: &[Value],
) -> Result<(), ApiError> {
    sqlx::query("UPDATE public.locations SET archived_at=clock_timestamp(),archived_by=$2,archive_origin='GEOMETRY_CHANGE'
        WHERE rack_id=$1 AND archived_at IS NULL").bind(id).bind(actor).execute(&mut *db).await?;
    let count=sqlx::query(r#"INSERT INTO public.locations AS l(id,rack_id,code,level_no,depth_no,x_mm,y_mm,z_mm,
            width_mm,depth_mm,height_mm,limit_g)
        SELECT p.id,$1,p.code,p.level,p.depth,p."xMm",p."yMm",p."zMm",p."widthMm",p."depthMm",p."heightMm",
            (p."maxWeightKg"::numeric*1000)::bigint FROM jsonb_to_recordset($2::jsonb) AS p(
            id uuid,code text,level smallint,depth smallint,"xMm" integer,"yMm" integer,"zMm" integer,
            "widthMm" integer,"depthMm" integer,"heightMm" integer,"maxWeightKg" text)
        ON CONFLICT(id) DO UPDATE SET archived_at=NULL,archived_by=NULL,archive_origin=NULL,
          x_mm=excluded.x_mm,y_mm=excluded.y_mm,z_mm=excluded.z_mm,width_mm=excluded.width_mm,
          depth_mm=excluded.depth_mm,height_mm=excluded.height_mm,limit_g=excluded.limit_g
        WHERE l.rack_id=excluded.rack_id AND l.level_no=excluded.level_no AND l.depth_no=excluded.depth_no
            AND l.code=excluded.code AND l.archived_at IS NOT NULL"#)
        .bind(id).bind(sqlx::types::Json(rows)).execute(db).await.map_err(repository::insertion_error)?.rows_affected();
    if count != rows.len() as u64 {
        return Err(VERSION);
    }
    Ok(())
}

/// La preuve précédente reste dans l'audit. Un changement physique sans
/// nouveau relevé remet la travée en attente de validation avant rangement.
pub(super) async fn apply(
    db: &mut PgConnection,
    actor: Uuid,
    current: &Current,
    layout: &Layout,
    plan: Plan,
) -> Result<Uuid, ApiError> {
    let r = &layout.input;
    let status = r.status.as_deref().unwrap_or("AVAILABLE");
    let source = r
        .measurement_attestation
        .as_ref()
        .map(|proof| proof.source.as_str());
    let (a, b) = layout.bounds.half_mm();
    let cancelled = cancel(db, actor, &plan.projection.removed).await?;
    let count=sqlx::query("UPDATE public.racks SET revision=revision+1,updated_at=statement_timestamp(),
        mode=$2,levels=$3,depths=$4,available=$5,restriction=$6,category_id=$7,ground=$8,limit_g=$9,
        geometry_defaults=$10,attested=$11,attestation_source=CASE WHEN $12 THEN $13 ELSE attestation_source END,
        attested_by=CASE WHEN $12 THEN $14 ELSE attested_by END,
        attested_at=CASE WHEN $13 IS NOT NULL THEN statement_timestamp() WHEN $12 THEN NULL ELSE attested_at END,
        archived_at=NULL,archived_by=NULL,archive_reason=NULL,previous_status=NULL,
        x_span=int8range($15,$16,'[)'),y_span=int8range($17,$18,'[)'),z_span=int8range($19,$20,'[)')
        WHERE id=$1 AND revision=$21")
        .bind(current.id).bind(&r.access_mode).bind(i16::from(r.levels)).bind(i16::from(r.depths)).bind(status=="AVAILABLE")
        .bind(r.status.as_deref().filter(|s|!matches!(*s,"BLOCKED"|"AVAILABLE"))).bind(r.storage_category_id)
        .bind(r.first_level_on_ground).bind(layout.rack_limit).bind(&layout.defaults).bind(plan.attested)
        .bind(plan.reset||source.is_some()).bind(source).bind(source.map(|_|actor))
        .bind(a[0]).bind(b[0]).bind(a[1]).bind(b[1]).bind(a[2]).bind(b[2]).bind(current.revision)
        .execute(&mut *db).await.map_err(repository::insertion_error)?.rows_affected();
    if count != 1 {
        return Err(VERSION);
    }
    if plan.regenerate {
        rebuild(db, actor, current.id, &plan.projection.rows).await?;
    }
    let operation = if current.archived {
        "RACK_RESTORED"
    } else {
        "RACK_UPDATED"
    };
    audit(db,actor,current,operation,json!({"rackCode":layout.code,"version":current.revision+1,
        "previousVersion":current.revision,"reason":r.reason,"previous":current.configuration()?,
        "geometry":layout.defaults,"status":status,"accessMode":r.access_mode,"storageCategoryId":r.storage_category_id,
        "firstLevelOnGround":r.first_level_on_ground,"maxWeightKg":r.max_weight_kg,"attested":plan.attested,
        "measurementSource":source,"archived":plan.projection.removed,"labelsCancelled":cancelled})).await
}

/// Je fais dépendre la réussite de la modification de la preuve en base.
pub(super) async fn audit(
    db: &mut PgConnection,
    actor: Uuid,
    current: &Current,
    operation: &str,
    details: Value,
) -> Result<Uuid, ApiError> {
    Ok(sqlx::query_scalar(
        "INSERT INTO public.audit_events(actor_id,operation,subject_id,details,happened_at)
        VALUES($1,$2,$3,$4,clock_timestamp()) RETURNING event_id",
    )
    .bind(actor)
    .bind(operation)
    .bind(current.uuid)
    .bind(details)
    .fetch_one(db)
    .await?)
}
