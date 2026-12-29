//! Ces deux lectures SQL paramétrées décrivent les adresses et le stock du même instantané.
//! Je conserve les jointures et les calculs décimaux côté PostgreSQL pour éviter tout arrondi
//! ou toute lecture individuelle par case qui ralentirait la carte d'un grand dépôt.

/// Je vérifie d'abord les identités de sites et le nombre exact de positions attendues.
pub(super) const SCOPE: &str = r#"
-- Je contrôle la correspondance entre le code et l'identité de chaque site.
-- Deux sites peuvent avoir une allée homonyme, jamais partager le même code site.
-- La liste des allées reste commune à l'installation, comme dans la carte existante.
WITH addresses AS (
    SELECT r.id, r.site_id, r.code, r.levels, r.depths,
           s.code AS site, z.code AS zone,
           split_part(r.code, '-', 3) AS aisle,
           split_part(r.code, '-', 4) AS bay
    FROM public.racks r
    JOIN public.sites s ON s.id = r.site_id
    JOIN public.zones z ON z.id = r.zone_id AND z.site_id = s.id
    WHERE r.archived_at IS NULL
), selection AS (
    SELECT *,
           ($1::text IS NULL OR site = $1)
           AND ($2::text IS NULL OR zone = $2)
           AND ($3::text IS NULL OR aisle = $3)
           AND ($4::text IS NULL OR bay = $4)
           AND ($5::uuid IS NULL OR site_id = $5) AS selected
    FROM addresses
)
SELECT coalesce(bool_and(code COLLATE "C" ~ '^[A-Z0-9]{1,32}-[A-Z0-9]{1,32}-[A-Z0-9]{1,12}-[0-9]{2}$'
                        AND bay <> '00'
                        AND site = split_part(code, '-', 1)
                        AND zone = split_part(code, '-', 2)), true) AS valid,
       coalesce(array_agg(DISTINCT aisle ORDER BY aisle), ARRAY[]::text[]) AS aisles,
       -- Les trois tableaux partagent le même tri et les mêmes filtres. Les codes
       -- suffisent pour le sommaire de toute la zone, sans relire son stock.
       coalesce(array_agg(id ORDER BY code COLLATE "C") FILTER (WHERE selected), ARRAY[]::bigint[]) AS rack_ids,
       coalesce(array_agg(code ORDER BY code COLLATE "C") FILTER (WHERE selected), ARRAY[]::text[]) AS rack_codes,
       coalesce(array_agg((levels * depths)::integer ORDER BY code COLLATE "C")
           FILTER (WHERE selected), ARRAY[]::integer[]) AS sizes,
       to_char(transaction_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS generated_at,
       -- Un quai n'a ni allée ni travée. Seuls le site et la zone le filtrent.
       (SELECT count(*) FROM public.pallets p JOIN public.receiving_positions q ON q.id=p.receiving_position_id
         JOIN public.sites s ON s.id=q.site_id JOIN public.zones z ON z.id=q.zone_id AND z.site_id=s.id
         WHERE ($1 IS NULL OR s.code=$1) AND ($2 IS NULL OR z.code=$2)
           AND ($5 IS NULL OR s.id=$5)) AS outside
FROM selection
"#;

/// Je lis les dimensions, les lignes de produits et les obstacles pour les travées vérifiées.
pub(super) const LOCATIONS: &str = r#"
-- Je lis le stock et les mesures de toutes les cases des travées sélectionnées.
-- Une palette purement réservée ou indisponible reste un obstacle si elle est présente.
-- Ce calcul informe la carte. Toute admission doit encore être validée sous verrou.
SELECT
    l.level_no <= r.levels AND l.depth_no <= r.depths
      AND l.code = r.code || '-N' || l.level_no || '-P' || lpad(l.depth_no::text, 2, '0')
      AND (p.id IS NULL OR (s.id IS NOT NULL AND content.items IS NOT NULL)) AS valid,
    jsonb_build_object(
        'id', l.id, 'code', l.code,
        'status', CASE
            WHEN NOT r.available THEN r.editor_status
            WHEN NOT r.attested THEN 'BLOCKED'
            WHEN l.status = 'AVAILABLE' AND p.id IS NOT NULL THEN 'OCCUPIED'
            ELSE l.status END,
        'siteCode', split_part(r.code, '-', 1), 'zoneCode', split_part(r.code, '-', 2),
        'aisle', split_part(r.code, '-', 3), 'bay', split_part(r.code, '-', 4)::integer,
        'isGroundLevel', r.ground AND l.level_no = 1,
        'level', l.level_no, 'depth', l.depth_no, 'rackAccessMode', r.mode,
        'rackStatus', CASE WHEN r.available AND NOT r.attested THEN 'BLOCKED' ELSE r.editor_status END,
        'storageCategoryId', r.category_id, 'storageCategoryLabel', rack_category.label,
        'widthMm', l.width_mm, 'depthMm', l.depth_mm, 'heightMm', l.height_mm,
        'maxWeightKg', round(l.limit_g::numeric / 1000, 3)::text,
        -- La base mesure le centre des volumes. La carte ne doit pas ajouter une seconde demi-hauteur.
        'xMm', l.x_mm, 'yMm', l.y_mm, 'zMm', l.z_mm, 'zReference', 'CENTER',
        'pallet', CASE WHEN p.id IS NOT NULL THEN jsonb_build_object(
            'id', p.id, 'code', p.code, 'status', p.status,
            'productReference', content.items->0->'productReference',
            'productName', content.items->0->'productName',
            'productId', content.items->0->'productId',
            'familyId', content.items->0->'familyId', 'familyLabel', content.items->0->'familyLabel',
            'formatId', content.items->0->'formatId', 'formatLabel', content.items->0->'formatLabel',
            'storageCategoryId', p.category_id, 'storageCategoryLabel', pallet_category.label,
            'palletSupportId', s.id, 'palletSupportLabel', s.label,
            'palletCharacteristics', public.pallet_traits(p.id),
            'batchLotNumber', content.items->0->'batchLotNumber', 'dlc', content.items->0->'dlc',
            'grossWeightKg', round(p.gross_g::numeric / 1000, 3)::text,
            'heightMm', p.height_mm, 'netWeightKg', content.net_weight,
            'items', content.items, 'isMixed', jsonb_array_length(content.items) > 1
        ) END,
        'blockedByPalletCodes', ARRAY(
            -- P01 est à l'entrée. Le chariot doit dégager les niveaux jusqu'à sa cible,
            -- dans l'ordre des profondeurs et du niveau le plus haut vers le sol.
            SELECT obstruction.code
            FROM public.locations front
            JOIN public.pallets obstruction ON obstruction.location_id = front.id
            WHERE r.mode = 'SINGLE_SIDE_LIFO' AND front.rack_id = r.id
              AND front.depth_no < l.depth_no AND front.level_no <= l.level_no
            ORDER BY front.depth_no, front.level_no DESC, obstruction.code
        )
    ) AS location
FROM public.racks r
JOIN public.locations l ON l.rack_id = r.id AND l.archived_at IS NULL
LEFT JOIN public.pallets p ON p.location_id = l.id
LEFT JOIN public.pallet_supports s ON s.id = p.support_id
LEFT JOIN public.catalogue_entries rack_category ON rack_category.id=r.category_id
LEFT JOIN public.catalogue_entries pallet_category ON pallet_category.id=p.category_id
LEFT JOIN LATERAL (
    -- Je conserve les millièmes d'unité et les grammes en décimal exact. Un poids
    -- manquant sur une seule ligne rend le poids net de la palette inconnu.
    SELECT CASE WHEN count(*) = count(item.net_g)
                THEN round(sum(item.net_g) / 1000, 3)::text END AS net_weight,
           jsonb_agg(jsonb_build_object(
               'productReference', product.reference, 'productName', product.name,
               'productId', product.id, 'familyId', product.family_id, 'familyLabel', fam.label,
               'formatId', product.format_id, 'formatLabel', fmt.label,
               'batchLotNumber', item.lot_number, 'dlc', to_char(item.dlc, 'YYYY-MM-DD'),
               'netWeightKg', round(item.net_g::numeric / 1000, 3)::text,
               'quantity', round(item.quantity_milli::numeric / 1000, 3)::text,
               'unitId', item.unit_id, 'unitLabel', item.unit,
               'batchId',item.batch_id,'qualityStatus',item.quality_status,
               'lineQualityStatus',item.line_quality_status,'batchQualityStatus',item.batch_quality_status
           ) ORDER BY item.line_no) AS items
    FROM public.stock_contents item
    JOIN public.products product ON product.reference = item.reference AND product.unit_id = item.unit_id
    LEFT JOIN public.catalogue_entries fam ON fam.id=product.family_id
    LEFT JOIN public.catalogue_entries fmt ON fmt.id=product.format_id
    WHERE item.pallet_id = p.id AND item.retired_at IS NULL
) content ON true
WHERE r.archived_at IS NULL AND r.id = ANY($1::bigint[])
ORDER BY split_part(r.code, '-', 3), split_part(r.code, '-', 4), l.level_no, l.depth_no, r.code
LIMIT $2
"#;
