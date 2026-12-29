//! Je construis les trois lectures à partir des mêmes ensembles de lignes.
//! Les seuls fragments de requête variables viennent de listes fermées du serveur.
//! PostgreSQL additionne les millièmes en décimal exact et ne renvoie qu'une page.
use super::{Filter, Selection, preferences::Preferences};
use crate::ApiError;
use serde_json::Value;
use sqlx::PgConnection;
use uuid::Uuid;

pub(super) const METRICS: [&str; 12] = [
    "physical",
    "available",
    "preparation",
    "reserved",
    "blocked",
    "reservedBlocked",
    "awaiting",
    "temporary",
    "transit",
    "unknown",
    "expired",
    "expiring",
];
const CLASSIFICATION: &str = include_str!("classification.sql");

/// Le groupement garde l'unité figée de la ligne. Je ne mélange jamais les
/// quantités commerciales, les poids nets et le poids brut de la palette.
fn groups() -> String {
    let totals = METRICS
        .map(|key| format!(r#"coalesce(sum(quantity) FILTER (WHERE "{key}"),0)::text AS "{key}""#))
        .join(", ");
    format!(
        r#"SELECT product_id AS "productId", reference AS "productReference",
             product_name AS "productName", unit_id AS "unitId", unit_label AS "unitLabel",
             site_id AS "siteId", site_name AS "siteName", {totals}
           FROM classified
           GROUP BY product_id, reference, product_name, unit_id, unit_label, site_id, site_name"#
    )
}

/// Plusieurs lots du même article dans la même catégorie ne justifient qu'une
/// ligne par palette. Le filtre métier est celui qui a servi au chiffre ouvert.
fn lines(metric: &'static str) -> String {
    format!(
        r#"SELECT code AS "palletCode", status, location_code AS "locationCode",
             site_id AS "siteId", sum(quantity)::text AS quantity, unit_label AS "unitLabel"
           FROM classified
           WHERE "{metric}" AND unit_id=$7::uuid AND site_id IS NOT DISTINCT FROM $8::uuid
           GROUP BY id, code, status, location_code, site_id, unit_label"#
    )
}

/// L'identifiant de l'alerte reste stable tant que sa cause existe. Aucune
/// consultation n'enregistre de doublon et aucun masquage ne modifie le stock.
fn alerts() -> String {
    let totals = groups();
    format!(
        r#"SELECT concat('stock:',"productId",':',"unitId",':',coalesce("siteId"::text,'UNKNOWN'),':',rule.metric) AS id,
             rule.type, rule.title, rule.quantity, "unitLabel", "productId", "productReference",
             "unitId", "siteId", rule.metric, NULL::text AS "missionCode",
             NULL::text AS "anomalyId", NULL::text AS "inventorySessionId", NULL::text AS "transferId"
           FROM ({totals}) grouped CROSS JOIN LATERAL (VALUES
             ('EXPIRED','Date dépassée','expired',expired,$7::boolean),
             ('EXPIRING','Date proche','expiring',expiring,$7::boolean),
             ('BLOCKED','Stock bloqué','blocked',blocked,$8::boolean),
             ('AWAITING','Contrôle ou rangement de réception attendu','awaiting',awaiting,true),
             ('UNKNOWN','Présence physique à vérifier','unknown',"unknown",true)
           ) rule(type,title,metric,quantity,enabled)
           WHERE rule.enabled AND rule.quantity::numeric > 0
           UNION ALL {inventory}
           UNION ALL {transfers}
           UNION ALL {missions}"#,
        inventory = INVENTORY_ALERTS,
        transfers = TRANSFER_ALERTS,
        missions = MISSION_ALERTS
    )
}

// Dès le premier retrait, une interruption ne doit pas faire oublier la
// palette hors rack. L'alerte disparaît après la dernière remise confirmée.
const MISSION_ALERTS: &str = r#"
    SELECT 'mission:'||m.id,CASE WHEN m.status='NEEDS_RECOUNT' THEN 'MISSION_RECOUNT' ELSE 'MISSION_RESTACK' END,
      m.code||CASE WHEN m.status='NEEDS_RECOUNT' THEN ' · Contrôle terrain requis' ELSE ' · Palettes hors rack' END,
      NULL,NULL,NULL,NULL,NULL,m.site_id,NULL,m.code,NULL,NULL,NULL
    FROM public.stock_missions m
    WHERE $9::boolean AND m.status IN ('IN_PROGRESS','NEEDS_RECOUNT','WAITING_RESTACK')
      AND ($1::uuid IS NULL OR m.site_id=$1)
      AND EXISTS(SELECT FROM public.stock_mission_items i JOIN public.racks r ON r.id=i.rack_id
        WHERE i.mission_id=m.id AND i.state='REMOVED' AND ($2::uuid IS NULL OR r.zone_id=$2)
        AND ($3::uuid IS NULL OR EXISTS(SELECT FROM public.pallet_lines pl JOIN public.products pr ON pr.reference=pl.reference
             WHERE pl.pallet_id=i.pallet_id AND pl.retired_at IS NULL AND pr.id=$3)))"#;

// Le retard ou l'avarie reste visible aux deux sites jusqu'à sa résolution.
const TRANSFER_ALERTS: &str = r#"
    SELECT 'transfer:'||t.id,CASE WHEN t.status='EXCEPTION' THEN 'TRANSFER_EXCEPTION' ELSE 'TRANSFER_RECEIPT' END,
      t.code||CASE WHEN t.status='EXCEPTION' THEN ' · Écart de transport à traiter' ELSE ' · Réception attendue' END,
      NULL,NULL,NULL,NULL,NULL,t.destination_site_id,NULL,NULL,NULL,NULL,t.id::text
    FROM public.stock_transfers t
    WHERE t.status IN ('IN_TRANSIT','PARTIALLY_RECEIVED','EXCEPTION')
      AND ($1::uuid IS NULL OR $1 IN (t.source_site_id,t.destination_site_id))
      AND EXISTS(SELECT FROM public.stock_transfer_pallets i JOIN public.locations l ON l.id=i.source_location_id
        JOIN public.racks r ON r.id=l.rack_id LEFT JOIN public.receiving_positions q ON q.id=i.destination_position_id
        WHERE i.transfer_id=t.id AND i.state<>'CANCELLED' AND ($2::uuid IS NULL OR $2 IN (r.zone_id,q.zone_id))
        AND ($3::uuid IS NULL OR EXISTS(SELECT FROM public.pallet_lines pl JOIN public.products pr ON pr.reference=pl.reference
             WHERE pl.pallet_id=i.pallet_id AND pl.retired_at IS NULL AND pr.id=$3)))"#;

// Un dossier ne devient jamais une quantité supplémentaire. Je sépare les
// écarts, les recomptages et les positions qui n'ont pas encore été visitées.
// L'adresse de la preuve garde la priorité sur tout déplacement ultérieur.
const INVENTORY_ALERTS: &str = r#"
    SELECT 'anomaly:'||a.id,
           CASE WHEN a.session_id IS NULL THEN 'ANOMALY_OPEN'
                WHEN i.recount THEN 'INVENTORY_RECOUNT' ELSE 'INVENTORY_DISCREPANCY' END,
           'ANO-'||lpad(a.id::text,greatest(8,length(a.id::text)),'0')||' · '||a.title,
           NULL,NULL,NULL,NULL,NULL,coalesce(r.site_id,q.site_id,s.site_id),
           NULL,NULL,a.id::text,NULL,NULL
    FROM public.stock_anomalies a
    LEFT JOIN public.inventory_sessions s ON s.id=a.session_id
    LEFT JOIN public.inventory_scans i ON i.id=a.latest_scan_id
    LEFT JOIN public.pallets p ON p.id=a.pallet_id
    LEFT JOIN public.locations l ON l.id=coalesce(a.location_id,p.location_id)
    LEFT JOIN public.racks r ON r.id=l.rack_id
    LEFT JOIN public.receiving_positions q ON q.id=p.receiving_position_id AND a.location_id IS NULL
    WHERE a.status IN ('OPEN','IN_PROGRESS')
      AND ($1::uuid IS NULL OR coalesce(r.site_id,q.site_id,s.site_id)=$1)
      AND ($2::uuid IS NULL OR coalesce(r.zone_id,q.zone_id,s.zone_id)=$2)
      AND ($3::uuid IS NULL OR EXISTS(
           SELECT FROM public.pallet_lines pl JOIN public.products pr ON pr.reference=pl.reference
           WHERE pl.pallet_id=a.pallet_id AND pl.retired_at IS NULL AND pr.id=$3))
    UNION ALL
    SELECT 'inventory:'||s.id,'INVENTORY_UNCOUNTED',
           'INV-'||lpad(s.id::text,greatest(8,length(s.id::text)),'0')||' · '||progress.remaining||
           CASE WHEN progress.remaining=1 THEN ' position à compter' ELSE ' positions à compter' END,
           NULL,NULL,NULL,NULL,NULL,s.site_id,NULL,NULL,NULL,s.id::text,NULL
    FROM public.inventory_sessions s CROSS JOIN LATERAL (
        SELECT count(*) AS remaining FROM public.inventory_positions x
        JOIN public.locations l ON l.id=x.location_id JOIN public.racks r ON r.id=l.rack_id
        WHERE x.session_id=s.id AND ($2::uuid IS NULL OR r.zone_id=$2)
          AND NOT EXISTS(SELECT FROM public.inventory_scans i WHERE i.session_id=s.id AND i.location_id=x.location_id)
          AND ($3::uuid IS NULL OR x.expected_items @> jsonb_build_array(jsonb_build_object('productId',$3::uuid)))
    ) progress
    WHERE s.status='OPEN' AND progress.remaining>0 AND ($1::uuid IS NULL OR s.site_id=$1)"#;

/// Le nombre de résultats ne dépend pas de la page, même au-delà de la dernière.
/// Aucune ligne sans contenu ne peut être attribuée à un produit précis.
fn statement(selection: &Selection, filtered: bool) -> String {
    // Pour une seule référence, le tri de tout le dépôt retarderait inutilement
    // les consultations simultanées. Je garde cependant les obstacles de tous
    // les produits et la qualité de toutes les lignes de chaque palette mixte.
    let (positions, defects, obstacles) = if filtered {
        ("JOIN targets t ON t.pallet_id=p.id", "JOIN targets t ON t.pallet_id=i.pallet_id",
        "EXISTS (SELECT FROM public.locations other
            JOIN public.pallets blocker ON blocker.location_id=other.id
            WHERE other.rack_id=positions.rack_id AND other.level_no<=positions.level_no
            AND other.depth_no<positions.depth_no AND blocker.status NOT IN ('SHIPPED','ARCHIVED'))")
    } else {
        // La synthèse générale parcourt chaque niveau une seule fois.
        (
            "",
            "",
            "min(depth_no) OVER (PARTITION BY rack_id ORDER BY level_no
            RANGE BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) < depth_no",
        )
    };
    let classification = CLASSIFICATION
        .replace("/*target_positions*/", positions)
        .replace("/*target_defects*/", defects)
        .replace("/*obstacles*/", obstacles);
    let (results, order, additional) = match selection {
        Selection::Groups => (
            groups(),
            r#""productReference","productId","unitId","unitLabel","siteId" NULLS LAST"#,
            r#", 'inventoryCoverage','AVAILABLE',
                'unknownContentPalletCount',CASE WHEN $3::uuid IS NULL THEN (
                    SELECT count(*) FROM positions p WHERE NOT EXISTS(
                        SELECT FROM public.pallet_lines i WHERE i.pallet_id=p.id AND i.retired_at IS NULL
                    )
                ) ELSE 0 END"#,
        ),
        Selection::Lines { metric, .. } => (lines(metric), r#""palletCode""#, ""),
        Selection::Alerts => (alerts(), "type,id", ", 'inventoryCoverage','AVAILABLE'"),
    };
    format!(
        r#"{classification}, results AS MATERIALIZED ({results}),
           selected AS (
               SELECT * FROM results ORDER BY {order}
               LIMIT $6::integer OFFSET ($5::integer-1)*$6::integer
           )
           SELECT jsonb_build_object(
               'page',$5::integer,'pageSize',$6::integer,
               'calculatedAt',to_char(transaction_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
               'total',(SELECT count(*) FROM results),
               'items',coalesce(jsonb_agg(selected ORDER BY {order}),'[]'::jsonb)
               {additional}
           ) FROM selected"#
    )
}

/// Toutes les valeurs fournies par le client sont liées comme paramètres typés.
/// Seules les préférences de l'utilisateur actif règlent la fenêtre d'alerte.
pub(super) async fn page(
    db: &mut PgConnection,
    filter: &Filter,
    site: Option<Uuid>,
    selection: Selection,
    prefs: &Preferences,
) -> Result<Value, ApiError> {
    let sql = statement(&selection, filter.product_id.is_some());
    let base = sqlx::query_scalar(&sql)
        .bind(site)
        .bind(filter.zone_id)
        .bind(filter.product_id)
        .bind(prefs.expiry_days)
        .bind(filter.page.unwrap_or(1))
        .bind(filter.page_size.unwrap_or(20));
    let query = match selection {
        Selection::Groups => base,
        Selection::Lines {
            unit, group_site, ..
        } => base.bind(unit).bind(group_site),
        Selection::Alerts => base
            .bind(prefs.show_dates)
            .bind(prefs.show_blocked)
            .bind(prefs.show_missions),
    };
    Ok(query.fetch_one(db).await?)
}
