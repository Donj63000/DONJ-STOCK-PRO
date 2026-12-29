-- Je calcule une seule fois les catégories de chaque ligne. Le lieu physique
-- est soit une case de rack, soit un quai. Le document conservé après rangement
-- n'est pas une seconde position et ne doit pas compter la palette deux fois.
-- Une palette dégagée n'occupe plus de case. Son site d'origine reste
-- identifiable dans la mission jusqu'à la confirmation de la remise.
WITH mission_slots AS MATERIALIZED (
    SELECT i.pallet_id,i.rack_id,i.exclusive,m.site_id,r.zone_id
    FROM public.stock_mission_items i JOIN public.stock_missions m ON m.id=i.mission_id
    JOIN public.racks r ON r.id=i.rack_id
    WHERE m.status NOT IN ('CLOSED','ABORTED') AND (m.status<>'READY' OR m.expires_at>statement_timestamp())
), targets AS MATERIALIZED (
    -- L'index de référence réduit la recherche aux palettes du produit.
    -- Une même palette peut porter le produit sur plusieurs lots.
    SELECT DISTINCT i.pallet_id FROM public.products product
    JOIN public.pallet_lines i ON i.reference=product.reference
    WHERE product.id=$3 AND i.retired_at IS NULL
), positions AS NOT MATERIALIZED (
    SELECT p.id, p.code, p.status, p.receipt_state,p.dock_kind,
           coalesce(l.code, q.code) AS location_code,
           coalesce(r.site_id, q.site_id, ms.site_id) AS site_id,
           ms.pallet_id IS NOT NULL OR r.id IN (SELECT rack_id FROM mission_slots WHERE exclusive) AS mission_held,
           coalesce(l.status, q.status) AS location_status,
           r.id AS rack_id, r.mode, r.available AND r.attested AS rack_available, l.level_no, l.depth_no
    FROM public.pallets p /*target_positions*/
    LEFT JOIN public.locations l ON l.id = p.location_id
    LEFT JOIN public.racks r ON r.id = l.rack_id
    LEFT JOIN public.receiving_positions q ON q.id = p.receiving_position_id
    LEFT JOIN mission_slots ms ON ms.pallet_id=p.id
    WHERE ($1::uuid IS NULL OR coalesce(r.site_id, q.site_id, ms.site_id) = $1)
      AND ($2::uuid IS NULL OR coalesce(r.zone_id, q.zone_id, ms.zone_id) = $2)
      AND p.status NOT IN ('SHIPPED', 'ARCHIVED')
), paths AS (
    SELECT positions.*, mode = 'SINGLE_SIDE_LIFO' AND /*obstacles*/ AS obstructed
    FROM positions
), defects AS (
    -- Sur une palette mixte, une seule ligne non conforme empêche la sortie
    -- de tous les articles. La liste distincte évite de multiplier les quantités.
    SELECT DISTINCT i.pallet_id
    FROM public.stock_contents i /*target_defects*/
    JOIN public.products product ON product.reference = i.reference
    WHERE i.retired_at IS NULL AND (i.quality_status <> 'OK' OR product.archived_at IS NOT NULL)
), contents AS (
    SELECT p.id, p.code, p.status, p.location_code, p.site_id, s.name AS site_name,
           product.id AS product_id, product.reference, product.name AS product_name,
           i.unit_id, i.unit AS unit_label, i.dlc, i.quantity_milli * 0.001 AS quantity,
           p.location_code IS NOT NULL AND p.status IN (
               'IN_STOCK','QUARANTINE','BLOCKED','DAMAGED','RESERVED','PICKING','LOADED'
           ) AS present,
           p.status IN ('RESERVED','PICKING','LOADED') OR p.location_status = 'RESERVED' OR coalesce(p.mission_held,false) AS held,
           p.status IN ('BLOCKED','QUARANTINE','DAMAGED') OR d.pallet_id IS NOT NULL
               OR p.location_status NOT IN ('AVAILABLE','RESERVED')
               OR p.rack_available IS FALSE AS unsafe_stock,
           (p.receipt_state IN ('WAITING_CHECK','READY_FOR_PUTAWAY') OR coalesce(p.dock_kind='TRANSFER_DOCK',false)) AS at_dock,
           coalesce(p.obstructed, false) AS obstructed
    FROM paths p
    LEFT JOIN public.sites s ON s.id = p.site_id
    LEFT JOIN defects d ON d.pallet_id = p.id
    JOIN public.pallet_lines i ON i.pallet_id = p.id AND i.retired_at IS NULL
    JOIN public.products product ON product.reference = i.reference
    WHERE $3::uuid IS NULL OR product.id = $3
), classified AS (
    -- Les réservations et les blocages peuvent se croiser. Le groupe commun
    -- est isolé pour ne jamais soustraire la même quantité une seconde fois.
    SELECT contents.*,
           present AS "physical",
           present AND NOT held AND NOT unsafe_stock AND NOT at_dock AND NOT obstructed AS "available",
           present AND NOT held AND NOT unsafe_stock AND NOT at_dock AND obstructed AS "preparation",
           present AND held AS "reserved",
           present AND unsafe_stock AS "blocked",
           present AND held AND unsafe_stock AS "reservedBlocked",
           present AND NOT held AND NOT unsafe_stock AND at_dock AS "awaiting",
           status = 'PICKING' AND location_code IS NULL AS "temporary",
           status = 'IN_TRANSIT' AS "transit",
           NOT present AND status NOT IN ('PICKING','IN_TRANSIT') AS "unknown",
           present AND dlc < CURRENT_DATE AS "expired",
           present AND dlc BETWEEN CURRENT_DATE AND CURRENT_DATE + $4::integer AS "expiring"
    FROM contents
)
