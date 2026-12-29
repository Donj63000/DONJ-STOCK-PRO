//! Je fournis la liste des travées à l'accueil et leur fiche à l'éditeur.
//! Un seul instantané PostgreSQL relie l'adresse, les mesures et les palettes
//! présentes. Une grille incomplète ne doit jamais apparaître comme du vide.

use super::{ApiError, auth};
use axum::{
    Extension, Json,
    extract::{Path, Query, rejection::QueryRejection},
    http::HeaderMap,
};
use platform::Context;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use stock_domain::{ScanKind, parse_scan};

/// Le contrat de liste ne prévoit pas de pagination. Je renvoie toutes les travées
/// du filtre sans leurs cases, que seule la fiche d'une travée demande.
#[derive(Serialize)]
pub(super) struct List {
    total: usize,
    racks: Vec<Value>,
}

/// Les champs nommés refusent les paramètres répétés ou étrangers au contrat.
#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Filters {
    q: Option<String>,
    site_code: Option<String>,
    zone_code: Option<String>,
    aisle: Option<String>,
    status: Option<String>,
    storage_category_id: Option<uuid::Uuid>,
    include_archived: Option<String>,
}

impl Filters {
    /// La recherche textuelle est littérale. Les codes de site et de zone sont
    /// des filtres exacts, indépendants du nombre de travées portant le même nom.
    fn normalize(mut self) -> Result<Self, ApiError> {
        for (field, limit) in [
            (&mut self.site_code, 32),
            (&mut self.zone_code, 32),
            (&mut self.aisle, 12),
        ] {
            if let Some(value) = field {
                let part = value.trim();
                if !(1..=limit).contains(&part.len())
                    || !part.bytes().all(|c| c.is_ascii_alphanumeric())
                {
                    return Err(ApiError::Invalid);
                }
                *value = part.to_ascii_uppercase();
            }
        }
        if let Some(q) = &mut self.q {
            if q.chars().any(char::is_control) || q.trim().encode_utf16().count() > 80 {
                return Err(ApiError::Invalid);
            }
            *q = q.trim().to_ascii_uppercase();
        }
        if self.storage_category_id.is_some_and(|id| id.is_nil()) {
            return Err(ApiError::Invalid);
        }
        // Les archives sont consultables sur demande ou par leur adresse précise.
        if !matches!(
            self.include_archived.as_deref(),
            None | Some("true" | "false" | "1" | "0")
        ) || !matches!(
            self.status.as_deref(),
            None | Some(
                "AVAILABLE" | "BLOCKED" | "RESERVED" | "OCCUPIED" | "MAINTENANCE" | "DISABLED"
            )
        ) {
            return Err(ApiError::Invalid);
        }
        Ok(self)
    }
}

/// Les compteurs ne dépendent pas des lignes de contenu d'une palette mixte.
/// Toute modification de case incrémente la version de la grille entière.
/// Une fiche ouverte avant une autre modification doit donc être relue.
/// La sous-requête des cases ne s'exécute que pour une fiche identifiée par son code.
const READ: &str = r#"
WITH selected AS (
    SELECT r.id,count(l.id) AS total,count(p.id) AS occupied,
        count(l.id)=r.levels*r.depths AND
        bool_and(l.level_no<=r.levels AND l.depth_no<=r.depths AND
            l.code=r.code||'-N'||l.level_no||'-P'||lpad(l.depth_no::text,2,'0')) AS complete
    FROM public.racks r
    JOIN public.sites s ON s.id=r.site_id
    JOIN public.zones z ON z.id=r.zone_id AND z.site_id=r.site_id
    LEFT JOIN public.locations l ON l.rack_id=r.id AND l.archived_at IS NULL
    LEFT JOIN public.pallets p ON p.location_id=l.id
    WHERE ($1::text IS NULL OR s.code=$1)
      AND ($2::text IS NULL OR z.code=$2)
      AND ($3::text IS NULL OR split_part(r.code,'-',3)=$3)
      AND ($4::text IS NULL OR r.editor_status=$4)
      AND ($5::text IS NULL OR strpos(r.code,$5)>0)
      AND ($6::text IS NULL OR r.code=$6)
      AND ($7::uuid IS NULL OR r.category_id=$7)
      AND ($8::boolean OR $6 IS NOT NULL OR r.archived_at IS NULL)
    GROUP BY r.id
)
SELECT (CASE WHEN r.archived_at IS NULL THEN c.complete ELSE c.total=0 END) AND split_part(r.code,'-',1)=s.code AND split_part(r.code,'-',2)=z.code,
    jsonb_build_object(
        'id',r.public_id,'version',r.revision,'rackCode',r.code,'siteCode',s.code,'zoneCode',z.code,
        'aisle',split_part(r.code,'-',3),'bay',split_part(r.code,'-',4)::integer,
        'status',r.editor_status,'accessMode',r.mode,
        'storageCategoryId',r.category_id,'storageCategoryLabel',(SELECT label FROM public.catalogue_entries WHERE id=r.category_id),
        'firstLevelOnGround',r.ground,
        'maxWeightKg',trim_scale(r.limit_g::numeric/1000)::text,'levels',r.levels,'depths',r.depths,
        'totalLocations',c.total,'activePalletCount',c.occupied,'archivedAt',to_char(r.archived_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'createdAt',stamp.created,'updatedAt',coalesce(
          to_char(r.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),stamp.created),
        'measurementAttestation',CASE WHEN r.attested AND r.attestation_source IS NOT NULL AND r.attested_by IS NOT NULL
            THEN jsonb_build_object('source',r.attestation_source,'attestedBy',r.attested_by,
              'attestedAt',to_char(coalesce(r.attested_at,r.created_at) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) END
    ) || CASE WHEN $6::text IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
        'geometryDefaults',r.geometry_defaults,'geometryConfigurationRequired',r.geometry_defaults IS NULL,
        'archivedLocations',coalesce((SELECT jsonb_agg(jsonb_build_object(
            'id',a.id,'code',a.code,'version',r.revision,'localStatus','DISABLED','status','DISABLED',
            'level',a.level_no,'depth',a.depth_no,'isGroundLevel',r.ground AND a.level_no=1,
            'widthMm',a.width_mm,'depthMm',a.depth_mm,'heightMm',a.height_mm,
            'maxWeightKg',trim_scale(a.limit_g::numeric/1000)::text,
            'xMm',a.x_mm,'yMm',a.y_mm,'zMm',a.z_mm,'zReference','CENTER','palletCode',NULL,
            'geometryOverride',a.override_reason IS NOT NULL,'overrideReason',a.override_reason,
            'archiveOrigin',a.archive_origin,'previousLocalStatus',CASE WHEN a.archive_origin<>'UNKNOWN' THEN a.status END,
            'archivedAt',to_char(a.archived_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        ) ORDER BY a.level_no,a.depth_no) FROM public.locations a
        WHERE a.rack_id=r.id AND a.archived_at IS NOT NULL),'[]'::jsonb),
        'locations',coalesce((SELECT jsonb_agg(jsonb_build_object(
            'id',l.id,'code',l.code,'version',r.revision,'localStatus',l.status,
            'status',CASE WHEN NOT r.available THEN r.editor_status WHEN NOT r.attested THEN 'BLOCKED'
                WHEN l.status='AVAILABLE' AND p.id IS NOT NULL THEN 'OCCUPIED' ELSE l.status END,
            'level',l.level_no,'depth',l.depth_no,'isGroundLevel',r.ground AND l.level_no=1,
            'widthMm',l.width_mm,'depthMm',l.depth_mm,'heightMm',l.height_mm,
            'maxWeightKg',trim_scale(l.limit_g::numeric/1000)::text,
            'xMm',l.x_mm,'yMm',l.y_mm,'zMm',l.z_mm,'zReference','CENTER','palletCode',p.code,
            'geometryOverride',l.override_reason IS NOT NULL,'overrideReason',l.override_reason
        ) ORDER BY l.level_no,l.depth_no)
        FROM public.locations l LEFT JOIN public.pallets p ON p.location_id=l.id
        WHERE l.rack_id=r.id AND l.archived_at IS NULL),'[]'::jsonb)
    ) END
FROM selected c JOIN public.racks r ON r.id=c.id
JOIN public.sites s ON s.id=r.site_id JOIN public.zones z ON z.id=r.zone_id
CROSS JOIN LATERAL (SELECT to_char(r.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created) stamp
ORDER BY s.code,z.code,split_part(r.code,'-',3),split_part(r.code,'-',4)
"#;

/// Une liste vide est un état normal de l'installation. En revanche une incohérence
/// dans le découpage physique doit faire échouer la lecture au lieu de masquer une travée.
async fn load(
    db: &mut sqlx::PgConnection,
    filters: Filters,
    code: Option<&str>,
) -> Result<Vec<Value>, ApiError> {
    let rows = sqlx::query_as::<_, (bool, Value)>(READ)
        .bind(filters.site_code)
        .bind(filters.zone_code)
        .bind(filters.aisle)
        .bind(filters.status)
        .bind(filters.q)
        .bind(code)
        .bind(filters.storage_category_id)
        .bind(matches!(
            filters.include_archived.as_deref(),
            Some("true" | "1")
        ))
        .fetch_all(db)
        .await?;
    rows.into_iter()
        .map(|(valid, row)| valid.then_some(row).ok_or(ApiError::Unavailable))
        .collect()
}

/// Une lecture autorisée ne réserve aucun emplacement et n'exige pas de jeton d'écriture.
pub(super) async fn list(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    query: Result<Query<Filters>, QueryRejection>,
) -> Result<Json<List>, ApiError> {
    auth::user(&ctx, &headers, false).await?;
    let filters = query.map_err(|_| ApiError::Invalid)?.0.normalize()?;
    let racks = load(&mut *ctx.db.acquire().await?, filters, None).await?;
    Ok(Json(List {
        total: racks.len(),
        racks,
    }))
}

/// Une adresse d'emplacement ou un numéro de palette ne doit pas ouvrir une travée.
pub(super) async fn details(
    Extension(ctx): Extension<Context>,
    headers: HeaderMap,
    Path(raw): Path<String>,
) -> Result<Json<Value>, ApiError> {
    auth::user(&ctx, &headers, false).await?;
    let scan = parse_scan(&raw).map_err(|_| ApiError::Invalid)?;
    if scan.kind != ScanKind::Rack {
        return Err(ApiError::Invalid);
    }
    record(&mut *ctx.db.acquire().await?, &scan.code)
        .await
        .map(Json)
}

/// La réponse d'une modification reprend sa propre transaction, avant de
/// libérer le verrou qui protège les valeurs affichées à l'administrateur.
pub(super) async fn record(db: &mut sqlx::PgConnection, code: &str) -> Result<Value, ApiError> {
    let mut records = load(db, Filters::default(), Some(code)).await?;
    records.pop().ok_or(ApiError::Missing("RACK_NOT_FOUND"))
}
