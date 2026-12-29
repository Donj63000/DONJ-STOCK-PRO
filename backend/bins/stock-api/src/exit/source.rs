//! Je prépare la liste de travail côté PostgreSQL. Seules les références
//! pertinentes sont agrégées. Les montants des autres lots sont toujours
//! affichés sur la palette, mais ne satisfont pas la demande.
use super::{
    input::{Criteria, amount},
    stale,
};
use crate::ApiError;
use serde_json::{Value, json};
use sqlx::{PgConnection, Row};
use uuid::Uuid;

pub(super) struct Pool {
    pub rows: Vec<Value>,
    pub stats: Value,
}

/// Je filtre le même numéro de ligne pour le produit, le lot et les dates.
/// Les lots bloqués de toute autre ligne et les missions actives empêchent
/// l'expédition de la palette complète. Les totaux portent sur la population
/// entière avant les deux plafonds indépendants de 260 et 40.
const SELECT: &str = r#"
WITH locked AS MATERIALIZED (
  SELECT i.rack_id,i.exclusive,i.pallet_id,i.initial_location_id
    FROM public.stock_mission_items i JOIN public.stock_missions m ON m.id=i.mission_id
    WHERE m.status NOT IN ('ABORTED','CLOSED') AND (m.status<>'READY' OR m.expires_at>statement_timestamp())
),
matches AS MATERIALIZED (
 SELECT p.id,p.code,p.created_at,p.status,p.location_id,l.depth_no,l.level_no,l.rack_id,r.mode,
    r.available AND r.attested AND l.status='AVAILABLE' AS usable,
    min(i.dlc) earliest,max(i.dlc) latest,sum(i.quantity_milli)::bigint qty
 FROM public.products a JOIN public.stock_contents i ON i.reference=a.reference
 JOIN public.pallets p ON p.id=i.pallet_id JOIN public.locations l ON l.id=p.location_id
 JOIN public.racks r ON r.id=l.rack_id
 WHERE a.id=$1 AND r.site_id=$2 AND ($3::uuid IS NULL OR r.zone_id=$3)
   AND ($4::uuid IS NULL OR p.category_id=$4)
   AND ($5::text IS NULL OR split_part(r.code,'-',3)=$5)
   AND ($6::text IS NULL OR i.lot_number=$6)
   AND ($7::date IS NULL OR i.dlc>=$7) AND ($8::date IS NULL OR i.dlc<=$8)
   AND (cardinality($9::uuid[])=0 OR (SELECT count(*) FROM public.pallet_characteristic_assignments ca
       WHERE ca.pallet_id=p.id AND ca.retired_at IS NULL AND ca.characteristic_id=ANY($9))=cardinality($9))
   AND i.retired_at IS NULL AND r.archived_at IS NULL AND l.archived_at IS NULL
   AND p.receipt_state IN ('NONE','PUTAWAY') AND p.current_transfer_id IS NULL
   AND ($15::text IS NULL OR p.code=$15)
 GROUP BY p.id,l.id,r.id
),
checked AS MATERIALIZED (
 SELECT m.*,CASE
  WHEN NOT m.usable THEN 'Case ou rack indisponible'
  WHEN m.status='RESERVED' AND m.code IS DISTINCT FROM $15 THEN 'Palette réservée'
  WHEN m.status NOT IN ('IN_STOCK','RESERVED') THEN 'État de la palette incompatible'
  WHEN EXISTS (SELECT FROM locked k WHERE k.pallet_id=m.id OR k.initial_location_id=m.location_id
      OR (k.exclusive AND k.rack_id=m.rack_id)) THEN 'Mission en cours'
  WHEN EXISTS (SELECT FROM public.stock_contents i JOIN public.products a ON a.reference=i.reference
    WHERE i.pallet_id=m.id AND i.retired_at IS NULL AND (i.quality_status<>'OK' OR a.archived_at IS NOT NULL))
    THEN 'Article archivé ou bloqué par la qualité'
  WHEN m.mode<>'FREE' AND EXISTS (
    SELECT FROM public.locations f JOIN public.pallets b ON b.location_id=f.id
    WHERE f.rack_id=m.rack_id AND f.level_no<=m.level_no AND f.depth_no<m.depth_no
        AND (f.status<>'AVAILABLE' OR b.status<>'IN_STOCK' OR b.current_transfer_id IS NOT NULL
          OR EXISTS(SELECT FROM public.stock_contents z JOIN public.products a ON a.reference=z.reference
             WHERE z.pallet_id=b.id AND z.retired_at IS NULL AND (z.quality_status<>'OK' OR a.archived_at IS NOT NULL))))
    THEN 'Obstacle impossible à dégager'
  END reason FROM matches m
),
safe AS MATERIALIZED (
 SELECT * FROM checked WHERE reason IS NULL
),
limits AS (
 SELECT min(earliest) lo,max(latest) hi,
  coalesce($14::double precision*interval '1 year',make_interval(days=>$13::int)) delta FROM safe
),
eligible AS MATERIALIZED (
 SELECT s.*,CASE WHEN $10='IGNORE_DLC' THEN 0
     WHEN $10='TARGET_DATE' THEN abs(s.earliest-$12::date)
     WHEN $10='LONGEST_DLC' THEN hi-s.latest ELSE s.earliest-lo END AS penalty
 FROM safe s CROSS JOIN limits
 WHERE CASE WHEN $10::text='IGNORE_DLC' THEN true
   WHEN $10='TARGET_DATE' THEN s.earliest BETWEEN $12::date-delta AND $12::date+delta
   WHEN $10='DATE_WINDOW' THEN s.earliest IS NOT NULL
   WHEN $10='LONGEST_DLC' THEN s.latest IS NULL OR s.latest>=hi-delta
   ELSE s.earliest IS NULL OR s.earliest<=lo+delta END
),
ranked AS (
 SELECT id, row_number() OVER (ORDER BY
    CASE WHEN $11::text='FEFO_STRICT' THEN earliest END NULLS LAST,
    CASE WHEN $11='ACCESS_FIRST' THEN depth_no END,penalty NULLS LAST,depth_no,level_no,created_at,code) ranking,
    row_number() OVER (ORDER BY qty DESC,penalty NULLS LAST,created_at,code) large_rank
 FROM eligible
)
SELECT (SELECT count(*) FROM matches) total,count(*) eligible,coalesce(sum(qty),0)::bigint qty,
       (SELECT coalesce(jsonb_agg(jsonb_build_object('reason',reason,'count',n) ORDER BY reason),'[]')
        FROM (SELECT reason,count(*) n FROM checked WHERE reason IS NOT NULL GROUP BY reason
          UNION ALL SELECT 'Échéance hors tolérance',count(*) FROM safe WHERE id NOT IN (SELECT id FROM eligible)
             HAVING count(*)>0) reasons) exclusions,
       min(earliest)::text first,max(latest)::text last,
       coalesce((SELECT array_agg(id ORDER BY ranking) FROM ranked WHERE ranking<=260 OR large_rank<=40),'{}') ids,
       to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') generated
FROM eligible
"#;

/// La même projection sert au premier calcul et à la relecture sous verrou.
/// Je garde version et emplacement des obstacles pour détecter un chemin
/// modifié même si la position de la cible n'a pas changé entre-temps.
const DETAILS: &str = r#"
SELECT jsonb_build_object('id',p.id,'code',p.code,'version',p.version,'status',p.status,
  'rackKey',r.code,'revision',r.revision,'approach',ceil(sqrt(power(coalesce(l.x_mm,0)::float8,2)+power(coalesce(l.y_mm,0)::float8,2))/900)::bigint,'currentLocationCode',l.code,'locationId',l.id,
  'aisle',split_part(r.code,'-',3),'bay',split_part(r.code,'-',4)::int,'level',l.level_no,'depth',l.depth_no,
  'grossWeightKg',trim_scale(p.gross_g::numeric/1000)::text,'storageCategoryId',p.category_id,
  'storageCategoryLabel',cat.label,'palletSupportId',p.support_id,'palletSupportLabel',s.label,
  'palletCharacteristics',public.pallet_traits(p.id),'contentPartitionVersion',1,'isMixed',content.n>1,
  'matchingItems',content.wanted,'accompanyingItems',content.rest,'quantity',trim_scale(content.qty/1000)::text,
  'netWeightKg',content.net,'dlc',content.first::text,'latest',content.last::text,'obstacles',front.items)
  || ((content.wanted->0) - ARRAY['id','quantity','netWeightKg','qualityStatus','dlc','unitId','batchId','batchVersion'])
FROM public.pallets p JOIN public.locations l ON l.id=p.location_id JOIN public.racks r ON r.id=l.rack_id
 JOIN public.pallet_supports s ON s.id=p.support_id
 LEFT JOIN public.catalogue_entries cat ON cat.id=p.category_id
 CROSS JOIN LATERAL (
  SELECT count(*) n,jsonb_agg(row_data ORDER BY line_no) FILTER(WHERE wanted) wanted,
    coalesce(jsonb_agg(row_data ORDER BY line_no) FILTER(WHERE NOT wanted),'[]') rest,
    min(dlc) FILTER(WHERE wanted) first,max(dlc) FILTER(WHERE wanted) last,
    sum(quantity_milli) FILTER(WHERE wanted) qty,
    CASE WHEN count(net_g)=count(*) THEN trim_scale(sum(net_g)/1000)::text END net
  FROM (
   SELECT i.*,coalesce((a.id=$2 AND ($3::text IS NULL OR i.lot_number=$3)
          AND ($4::date IS NULL OR i.dlc>=$4) AND ($5::date IS NULL OR i.dlc<=$5)),false) wanted,
    jsonb_build_object('id',i.line_id::text,'productReference',a.reference,'productName',a.name,
      'productId',a.id,'familyId',a.family_id,'familyLabel',fam.label,'formatId',a.format_id,'formatLabel',fmt.label,
      'batchLotNumber',i.lot_number,'batchId',i.batch_id,'batchVersion',b.version,'dlc',i.dlc::text,
      'netWeightKg',trim_scale(i.net_g::numeric/1000)::text,'quantity',trim_scale(i.quantity_milli::numeric/1000)::text,
      'unitId',i.unit_id,'unitLabel',i.unit,'qualityStatus',i.quality_status) row_data
    FROM public.stock_contents i JOIN public.products a ON a.reference=i.reference
    LEFT JOIN public.product_batches b ON b.id=i.batch_id
    LEFT JOIN public.catalogue_entries fam ON fam.id=a.family_id
    LEFT JOIN public.catalogue_entries fmt ON fmt.id=a.format_id
    WHERE i.pallet_id=p.id AND i.retired_at IS NULL
  ) t
 ) content
 CROSS JOIN LATERAL (
    SELECT coalesce(jsonb_agg(jsonb_build_object('code',b.code,'location',f.code,'version',b.version,
      'status',b.status,'level',f.level_no,'depth',f.depth_no)
      ORDER BY f.depth_no,f.level_no DESC),'[]') items
    FROM public.locations f JOIN public.pallets b ON b.location_id=f.id
    WHERE r.mode='SINGLE_SIDE_LIFO' AND f.rack_id=r.id AND f.depth_no<l.depth_no AND f.level_no<=l.level_no
 ) front
 WHERE p.id=ANY($1) AND content.wanted IS NOT NULL AND r.available AND r.attested
   AND l.status='AVAILABLE' AND l.archived_at IS NULL AND r.archived_at IS NULL AND r.site_id=$6
   AND NOT public.mission_reserved(r.id,l.id,p.id)
 ORDER BY array_position($1,p.id)
"#;

pub(super) async fn details(
    db: &mut PgConnection,
    c: &Criteria,
    ids: &[Uuid],
) -> Result<Vec<Value>, ApiError> {
    let rows = sqlx::query_scalar::<_, Value>(DETAILS)
        .bind(ids)
        .bind(c.raw.product_id)
        .bind(&c.raw.lot_number)
        .bind(c.from)
        .bind(c.until)
        .bind(c.site)
        .fetch_all(db)
        .await?;
    if rows.len() != ids.len() {
        return Err(stale());
    }
    Ok(rows)
}

/// Pour une commande déjà réservée je ne relâche pas le verrou. La mission
/// récupère strictement sa palette et le contenu du produit de cette ligne.
pub(super) async fn pool(
    db: &mut PgConnection,
    c: &Criteria,
    allocated: Option<&str>,
) -> Result<Pool, ApiError> {
    let row = sqlx::query(SELECT)
        .bind(c.raw.product_id)
        .bind(c.site)
        .bind(c.raw.zone_id)
        .bind(c.raw.storage_category_id)
        .bind(&c.raw.aisle)
        .bind(&c.raw.lot_number)
        .bind(c.from)
        .bind(c.until)
        .bind(&c.raw.pallet_characteristic_ids)
        .bind(&c.preference)
        .bind(&c.mode)
        .bind(c.date)
        .bind(c.days)
        .bind(c.raw.max_dlc_delta_years)
        .bind(allocated)
        .fetch_one(&mut *db)
        .await?;
    let ids: Vec<Uuid> = row.try_get("ids")?;
    let stats = json!({"totalMatchingPallets":row.try_get::<i64,_>("total")?,
    "exclusions":row.try_get::<Value,_>("exclusions")?,
    "eligiblePallets":row.try_get::<i64,_>("eligible")?,"eligibleQuantity":amount(row.try_get("qty")?),
    "earliestDlc":row.try_get::<Option<String>,_>("first")?,"latestDlc":row.try_get::<Option<String>,_>("last")?,
    "generatedAt":row.try_get::<String,_>("generated")?});
    Ok(Pool {
        rows: details(db, c, &ids).await?,
        stats,
    })
}
