//! Je limite les données calculées pour le navigateur à la page demandée. Les lectures
//! de liste, de fiche et de scan partagent la même composition de palette et les mêmes
//! conversions exactes des quantités, des masses et des dates.

/// Le total reste celui de toutes les palettes correspondantes, même si la page demandée
/// est vide. Je ne multiplie pas les résultats lorsqu'une palette contient plusieurs lignes.
/// Le quai et la case de rack sont exclusifs. Je filtre sur le lieu occupé aujourd'hui,
/// même après la clôture du document de réception.
pub(super) const MATCHING: &str = r#"
WITH matches AS MATERIALIZED (
    SELECT p.id, p.created_at
    FROM public.pallets p
    JOIN public.pallet_supports support ON support.id = p.support_id
    LEFT JOIN public.locations l ON l.id = p.location_id
    LEFT JOIN public.racks r ON r.id = l.rack_id
    LEFT JOIN public.receiving_positions q ON q.id = p.receiving_position_id
    -- Une recherche par adresse, code palette ou mesure porte sur le support entier.
    -- Une recherche par nom de produit doit en revanche respecter le lot de la même ligne.
    CROSS JOIN LATERAL (
        SELECT $3::text IS NULL OR strpos(lower(concat_ws(' ', p.code, p.sscc, l.code, q.code, support.label,
                 round(p.gross_g::numeric/1000,3), p.height_mm)), lower($3)) > 0 AS by_pallet
    ) search
    WHERE ($1::uuid IS NULL OR coalesce(r.site_id, q.site_id) = $1)
      AND ($2::uuid IS NULL OR coalesce(r.zone_id, q.zone_id) = $2)
      AND ($4::text IS NULL OR p.status = $4)
      AND ($6::uuid IS NULL OR p.support_id = $6)
      AND ($23::uuid IS NULL OR p.category_id = $23)
      -- Une seule ligne doit satisfaire tous les critères de contenu. Sur une palette
      -- mixte je ne peux pas associer le lot du carton à la date du film qui l'accompagne.
      AND ((search.by_pallet AND $5::uuid IS NULL AND $7::text IS NULL
              AND $8::date IS NULL AND $9::date IS NULL AND $20::uuid IS NULL AND $21::uuid IS NULL)
          OR EXISTS (
              SELECT FROM public.stock_contents item
              JOIN public.products product ON product.reference = item.reference AND product.unit_id = item.unit_id
              WHERE item.pallet_id = p.id AND item.retired_at IS NULL
                AND ($5 IS NULL OR product.id = $5)
                AND ($20 IS NULL OR product.family_id = $20)
                AND ($21 IS NULL OR product.format_id = $21)
                AND ($7 IS NULL OR strpos(upper(item.lot_number), $7) > 0)
                AND ($8 IS NULL OR item.dlc >= $8)
                AND ($9 IS NULL OR item.dlc <= $9)
                AND (search.by_pallet OR strpos(lower(concat_ws(' ', item.reference,
                    product.name, item.lot_number, item.unit, item.dlc)), lower($3)) > 0)))
      AND ($10::bigint IS NULL OR p.gross_g >= $10)
      AND ($11::bigint IS NULL OR p.gross_g <= $11)
      AND (($12::bigint IS NULL AND $13::bigint IS NULL) OR EXISTS (
          SELECT FROM public.pallet_lines item WHERE item.pallet_id = p.id AND item.retired_at IS NULL
          HAVING count(*) > 0 AND count(*) = count(item.net_g)
              AND ($12 IS NULL OR sum(item.net_g) >= $12)
              AND ($13 IS NULL OR sum(item.net_g) <= $13)))
      AND ($14::integer IS NULL OR p.height_mm >= $14)
      AND ($15::integer IS NULL OR p.height_mm <= $15)
      AND ($16::boolean IS NULL OR $16 = (
          SELECT count(*) > 1 FROM public.pallet_lines item WHERE item.pallet_id = p.id AND item.retired_at IS NULL))
      AND ($17::text IS NULL OR split_part(r.code, '-', 3) = $17)
      AND (cardinality($22::uuid[])=0 OR (SELECT count(*) FROM public.pallet_characteristic_assignments a
          WHERE a.retired_at IS NULL AND a.pallet_id=p.id AND a.characteristic_id=ANY($22))=cardinality($22))
)
SELECT count(*), ARRAY(SELECT id FROM matches ORDER BY created_at DESC, id DESC LIMIT $18 OFFSET $19)
FROM matches
"#;

/// Le stock courant peut évoluer indépendamment des horodatages du QR. Je prends le
/// dernier événement de la palette et je conserve les valeurs inconnues à null.
pub(super) const DETAILS: &str = r#"
SELECT jsonb_build_object(
    'id', p.id, 'code', p.code, 'status', p.status, 'version', p.version,
    'sscc', p.sscc, 'heightMm', p.height_mm,
    'grossWeightKg', round(p.gross_g::numeric / 1000, 3)::text,
    'netWeightKg', content.net_weight,
    'palletSupportId', support.id, 'palletSupportLabel', support.label,
    'storageCategoryId', p.category_id, 'storageCategoryLabel', (SELECT label FROM public.catalogue_entries WHERE id=p.category_id),
    'palletCharacteristics', public.pallet_traits(p.id),
    'productId', content.items->0->'productId', 'productName', content.items->0->'productName',
    'productReference', content.items->0->'productReference',
    'familyId', content.items->0->'familyId', 'familyLabel', content.items->0->'familyLabel',
    'formatId', content.items->0->'formatId', 'formatLabel', content.items->0->'formatLabel',
    'batchLotNumber', content.items->0->'batchLotNumber', 'dlc', content.items->0->'dlc',
    'items', content.items, 'isMixed', jsonb_array_length(content.items) > 1,
    'currentLocationCode', coalesce(l.code, q.code), 'currentLocationId', coalesce(l.id::text, q.id::text),
    'receiptState', p.receipt_state, 'receiptId', p.receipt_id::text, 'transferId',p.current_transfer_id::text,
    'missionReserved',public.mission_reserved(l.rack_id,p.location_id,p.id),
    'locationKind', CASE WHEN l.id IS NOT NULL THEN 'RACK_SLOT' WHEN q.id IS NOT NULL THEN q.kind END,
    'siteId', coalesce(r.site_id, q.site_id), 'zoneId', coalesce(r.zone_id, q.zone_id),
    'aisle', split_part(r.code, '-', 3), 'bay', split_part(r.code, '-', 4)::integer,
    'level', l.level_no, 'depth', l.depth_no,
    'lastMovementType', last_move.kind,
    'lastMovementAt', to_char(last_move.happened_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'createdAt', to_char(p.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'updatedAt', to_char(greatest(p.created_at, last_move.happened_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
)
FROM public.pallets p
JOIN public.pallet_supports support ON support.id = p.support_id
LEFT JOIN public.locations l ON l.id = p.location_id
LEFT JOIN public.racks r ON r.id = l.rack_id
LEFT JOIN public.receiving_positions q ON q.id = p.receiving_position_id
LEFT JOIN LATERAL (
    SELECT kind, happened_at FROM public.movements
    WHERE pallet_id = p.id ORDER BY happened_at DESC, id DESC LIMIT 1
) last_move ON true
CROSS JOIN LATERAL (
    SELECT CASE WHEN count(*) = count(item.net_g)
                THEN round(sum(item.net_g) / 1000, 3)::text END AS net_weight,
           coalesce(jsonb_agg(jsonb_build_object(
               'productReference', product.reference, 'productName', product.name,
               'productId', product.id, 'familyId', product.family_id, 'familyLabel', fam.label,
               'formatId', product.format_id, 'formatLabel', fmt.label,
               'batchLotNumber', item.lot_number, 'dlc', to_char(item.dlc, 'YYYY-MM-DD'),
               'netWeightKg', round(item.net_g::numeric / 1000, 3)::text,
               'quantity', round(item.quantity_milli::numeric / 1000, 3)::text,
               'unitId', item.unit_id, 'unitLabel', item.unit,
               'batchId',item.batch_id,'qualityStatus',item.quality_status,
               'lineQualityStatus',item.line_quality_status,'batchQualityStatus',item.batch_quality_status
           ) ORDER BY item.line_no), '[]'::jsonb) AS items
    FROM public.stock_contents item
    JOIN public.products product ON product.reference = item.reference AND product.unit_id = item.unit_id
    LEFT JOIN public.catalogue_entries fam ON fam.id=product.family_id
    LEFT JOIN public.catalogue_entries fmt ON fmt.id=product.format_id
    WHERE item.pallet_id = p.id AND item.retired_at IS NULL
) content
-- Une liste et une fiche ont un même accès indexé par identifiant. Même un
-- plan SQL réutilisé après plusieurs lectures ne balaie pas le dépôt pour une fiche.
WHERE p.id = ANY(coalesce($1::uuid[], ARRAY(SELECT lookup.id FROM public.pallets lookup WHERE lookup.code = $2::text)))
  AND ($3::uuid IS NULL OR coalesce(r.site_id, q.site_id) = $3)
ORDER BY p.created_at DESC, p.id DESC
"#;
