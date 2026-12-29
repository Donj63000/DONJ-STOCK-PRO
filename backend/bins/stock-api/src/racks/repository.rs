//! Je vérifie le volume entier de la travée dans le repère de sa zone.
//! Les trois axes sont exprimés en demi-millimètres, bord supérieur exclu.
//! Le rack, ses cases et sa preuve de création partagent une seule transaction.

use super::{ApiError, layout::Layout};
use serde_json::{Value, json};
use sqlx::PgConnection;
use uuid::Uuid;

/// L'ordinal de la zone est la quatrième dimension de la contrainte d'exclusion.
pub(super) struct Zone {
    pub site: Uuid,
    pub id: Uuid,
    pub ordinal: i64,
}

/// Je ne crée pas implicitement une zone pour corriger une erreur de saisie.
/// Deux confirmations de la même zone passent l'une après l'autre, y compris si
/// les codes diffèrent. Aucune autre zone n'a besoin d'attendre sa création.
pub(super) async fn zone(
    db: &mut PgConnection,
    layout: &Layout,
    lock: bool,
) -> Result<Zone, ApiError> {
    let (site, id, ordinal) = sqlx::query_as::<_, (Uuid, Uuid, i64)>(
        "SELECT s.id,z.id,z.ordinal FROM public.sites s
         JOIN public.zones z ON z.site_id=s.id WHERE s.code=$1 AND z.code=$2",
    )
    .bind(&layout.input.site_code)
    .bind(&layout.input.zone_code)
    .fetch_optional(&mut *db)
    .await?
    .ok_or(ApiError::Invalid)?;
    if lock {
        sqlx::query("SELECT pg_advisory_xact_lock(17430985,hashtext($1::uuid::text))")
            .bind(id)
            .execute(db)
            .await?;
    }
    Ok(Zone { site, id, ordinal })
}

/// J'utilise les mêmes erreurs pour une simulation bloquée et pour un refus
/// de dernière seconde lors de la confirmation.
#[derive(Clone, Copy)]
pub(super) struct Conflict(pub &'static str, pub &'static str);
const DUPLICATE: Conflict = Conflict(
    "RACK_ALREADY_EXISTS",
    "Une travée ou un emplacement porte déjà cette adresse.",
);
const OVERLAP: Conflict = Conflict(
    "RACK_GEOMETRY_COLLISION",
    "Le volume proposé chevauche une autre travée de cette zone.",
);

impl From<Conflict> for ApiError {
    fn from(value: Conflict) -> Self {
        Self::Conflict(value.0, value.1)
    }
}

/// Un contrôle après l'obtention du verrou voit les créations validées pendant
/// l'attente. La base vérifie encore ces interdictions lors de l'insertion.
pub(super) async fn conflict(
    db: &mut PgConnection,
    zone: &Zone,
    layout: &Layout,
) -> Result<Option<Conflict>, ApiError> {
    let (low, high) = layout.bounds.half_mm();
    let (duplicate,overlap)=sqlx::query_as::<_,(bool,bool)>(
        "SELECT EXISTS(SELECT FROM public.racks WHERE code=$1),
         EXISTS(SELECT FROM public.racks WHERE archived_at IS NULL AND int8range(zone_ordinal,zone_ordinal,'[]') && int8range($2,$2,'[]')
             AND x_span && int8range($3,$4,'[)') AND y_span && int8range($5,$6,'[)')
             AND z_span && int8range($7,$8,'[)'))"
    ).bind(&layout.code).bind(zone.ordinal)
    .bind(low[0]).bind(high[0]).bind(low[1]).bind(high[1]).bind(low[2]).bind(high[2])
    .fetch_one(db).await?;
    Ok(if duplicate {
        Some(DUPLICATE)
    } else if overlap {
        Some(OVERLAP)
    } else {
        None
    })
}

/// Les contraintes finales couvrent aussi une insertion concurrente issue d'un
/// autre outil. Le poste reçoit une explication sans détail technique de la base.
pub(super) fn insertion_error(error: sqlx::Error) -> ApiError {
    if let sqlx::Error::Database(cause) = &error {
        if cause.is_unique_violation() {
            return DUPLICATE.into();
        }
        if cause.code().as_deref() == Some("23P01") {
            return OVERLAP.into();
        }
    }
    error.into()
}

/// L'horodatage de la création donne aussi la date d'une éventuelle attestation
/// initiale. Il n'est jamais fourni par le navigateur.
pub(super) struct Created {
    pub internal: i64,
    pub id: Uuid,
    pub timestamp: String,
}

/// Les coordonnées, les capacités et la source du relevé restent disponibles
/// après rechargement. Une travée non attestée ne peut pas recevoir de palette.
pub(super) async fn insert(
    db: &mut PgConnection,
    zone: &Zone,
    layout: &Layout,
    actor: Uuid,
) -> Result<Created, ApiError> {
    let r = &layout.input;
    let (low, high) = layout.bounds.half_mm();
    let source = r
        .measurement_attestation
        .as_ref()
        .map(|proof| proof.source.as_str());
    let (internal,id,timestamp)=sqlx::query_as::<_,(i64,Uuid,String)>(
        r#"INSERT INTO public.racks(site_id,zone_id,zone_ordinal,code,mode,levels,depths,available,
            attested,ground,limit_g,geometry_defaults,attestation_source,attested_by,x_span,y_span,z_span,category_id,restriction)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,
            int8range($15,$16,'[)'),int8range($17,$18,'[)'),int8range($19,$20,'[)'),$21,$22)
           RETURNING id,public_id,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')"#
    ).bind(zone.site).bind(zone.id).bind(zone.ordinal).bind(&layout.code).bind(&r.access_mode)
    .bind(i16::from(r.levels)).bind(i16::from(r.depths)).bind(r.status.as_deref().unwrap_or("AVAILABLE")=="AVAILABLE")
    .bind(source.is_some()).bind(r.first_level_on_ground).bind(layout.rack_limit).bind(&layout.defaults)
    .bind(source).bind(source.map(|_|actor)).bind(low[0]).bind(high[0]).bind(low[1]).bind(high[1])
    .bind(low[2]).bind(high[2]).bind(r.storage_category_id).bind(r.status.as_deref().filter(|s|!matches!(*s,"BLOCKED"|"AVAILABLE"))).fetch_one(db).await.map_err(insertion_error)?;
    Ok(Created {
        internal,
        id,
        timestamp,
    })
}

/// Je crée jusqu'à 600 cases par une seule requête avec les identifiants générés
/// par le serveur. Le nombre attendu empêche de valider une grille partielle.
pub(super) async fn locations(
    db: &mut PgConnection,
    rack: &Created,
    layout: &Layout,
    rows: &[Value],
) -> Result<(), ApiError> {
    let r = &layout.input;
    let inserted = sqlx::query(
        r#"INSERT INTO public.locations(id,rack_id,code,level_no,depth_no,x_mm,y_mm,z_mm,
             width_mm,depth_mm,height_mm,limit_g)
           SELECT p.id,$1,p.code,p.level,p.depth,p."xMm",p."yMm",p."zMm",$3,$4,$5,$6
           FROM jsonb_to_recordset($2::jsonb) AS p(id uuid,code text,level smallint,
                depth smallint,"xMm" integer,"yMm" integer,"zMm" integer)"#,
    )
    .bind(rack.internal)
    .bind(sqlx::types::Json(rows))
    .bind(r.location_width_mm as i32)
    .bind(r.location_depth_mm as i32)
    .bind(r.location_height_mm as i32)
    .bind(layout.location_limit)
    .execute(db)
    .await
    .map_err(insertion_error)?;
    if inserted.rows_affected() != u64::from(r.levels) * u64::from(r.depths) {
        return Err(ApiError::Unavailable);
    }
    Ok(())
}

/// Je vérifie encore le rôle dans la transaction avant de signer la création.
/// L'échec de cette trace annule aussi le rack et tous ses emplacements.
pub(super) async fn audit(
    db: &mut PgConnection,
    actor: Uuid,
    rack: &Created,
    layout: &Layout,
    proof: &Value,
) -> Result<Uuid, ApiError> {
    let r = &layout.input;
    let details = json!({
        "rackCode":layout.code,"version":1,"accessMode":r.access_mode,"storageCategoryId":r.storage_category_id,
        "status":r.status.as_deref().unwrap_or("AVAILABLE"),"firstLevelOnGround":r.first_level_on_ground,
        "maxWeightKg":r.max_weight_kg,"geometry":layout.defaults,"reason":r.reason,
        "automaticCoordinates":layout.automatic_coordinates,"measurementAttestation":proof
    });
    sqlx::query_scalar(
        "INSERT INTO public.audit_events(actor_id,operation,subject_id,details)
         SELECT id,'RACK_CREATED',$2,$3 FROM public.accounts
         WHERE id=$1 AND active AND role='ADMIN' FOR SHARE RETURNING event_id",
    )
    .bind(actor)
    .bind(rack.id)
    .bind(details)
    .fetch_optional(db)
    .await?
    .ok_or(ApiError::Forbidden)
}
