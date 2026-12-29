//! Je charge les travées complètes par lots d'identifiants croissants.
//! Les limites portent uniquement sur la mémoire d'une lecture. Le dernier emplacement
//! du site est examiné même si des propositions ont déjà été trouvées au début.

use super::{ApiError, Resolved};
use sqlx::{PgConnection, Row, postgres::PgRow};
use std::collections::BTreeMap;
use stock_domain::{
    Mass, Occupant, Position, Rack, Slot, SlotStatus,
    suggestions::{Search, StoredLine},
};
use stock_postgres::physical::dimensions;
use uuid::Uuid;

/// Le filtre de disponibilité concerne le rack entier. Pour une travée retenue,
/// les palettes bloquées restent présentes pour le poids et l'accessibilité.
const SLOTS: &str = r#"
WITH section AS (
    SELECT r.*, s.code AS site_code, z.code AS zone_code
    FROM public.racks r JOIN public.sites s ON s.id=r.site_id
    JOIN public.zones z ON z.id=r.zone_id AND z.site_id=r.site_id
    WHERE r.site_id=$1 AND ($2::uuid IS NULL OR r.zone_id=$2)
        AND r.id>$3 AND r.available AND r.attested
    ORDER BY r.id LIMIT 64
), reserved AS MATERIALIZED (
    SELECT i.initial_location_id AS slot,i.rack_id,i.exclusive FROM public.stock_mission_items i
    JOIN public.stock_missions m ON m.id=i.mission_id JOIN section r ON r.id=i.rack_id
    WHERE m.status NOT IN('CLOSED','ABORTED') AND (m.status<>'READY' OR m.expires_at>statement_timestamp())
)
SELECT r.id AS rid, r.code AS rack_code, r.levels, r.depths, r.mode, r.ground,
       r.category_id, r.limit_g AS rack_limit, l.level_no, l.depth_no,
       CASE WHEN EXISTS(SELECT FROM reserved i WHERE i.slot=l.id OR (i.exclusive AND i.rack_id=r.id))
            THEN 'RESERVED' ELSE l.status END AS status,
       l.width_mm, l.depth_mm, l.height_mm, l.limit_g, p.physical_id, p.gross_g,
       (split_part(r.code,'-',1)=r.site_code AND split_part(r.code,'-',2)=r.zone_code
        AND l.code=(r.code||'-N'||l.level_no||'-P'||lpad(l.depth_no::text,2,'0'))) AS consistent
FROM section r LEFT JOIN public.locations l ON l.rack_id=r.id AND l.archived_at IS NULL
LEFT JOIN public.pallets p ON p.location_id=l.id
ORDER BY r.id,l.depth_no,l.level_no
"#;

/// Les lignes étrangères aux produits demandés n'ont aucun effet sur le score.
/// Je conserve ensemble référence, lot et date pour ne jamais fabriquer une association.
const CONTENTS: &str = "
    SELECT l.rack_id,p.physical_id,i.reference,i.lot_number,i.dlc - DATE '1970-01-01'
    FROM public.locations l JOIN public.pallets p ON p.location_id=l.id
    JOIN public.pallet_lines i ON i.pallet_id=p.id AND i.retired_at IS NULL
    WHERE l.rack_id=ANY($1::bigint[]) AND i.reference=ANY($2::text[])";

/// Une travée conserve sa grille et uniquement les données nécessaires aux affinités.
struct Group {
    code: String,
    rack: Rack,
    slots: Vec<Slot>,
    lines: Vec<(u64, Resolved)>,
}

/// Les contraintes SQL garantissent des poids strictement positifs lorsqu'ils sont connus.
fn mass(row: &PgRow, field: &str) -> Result<Option<Mass>, ApiError> {
    Ok(row
        .try_get::<Option<i64>, _>(field)?
        .map(|g| Mass::from_grams(g as u64)))
}

impl Group {
    /// La requête sélectionne uniquement les racks disponibles et attestés.
    fn new(id: i64, row: &PgRow) -> Result<Self, ApiError> {
        let rack = Rack {
            id: id as u64,
            mode: row
                .try_get::<&str, _>("mode")?
                .parse()
                .map_err(|_| ApiError::Unavailable)?,
            levels: row.try_get::<i16, _>("levels")? as u8,
            depths: row.try_get::<i16, _>("depths")? as u8,
            first_level_on_ground: row.try_get("ground")?,
            max_mass: mass(row, "rack_limit")?,
            available: true,
            measurements_attested: true,
            category_id: row
                .try_get::<Option<Uuid>, _>("category_id")?
                .map(|id| id.as_u128()),
        };
        Ok(Self {
            code: row.try_get("rack_code")?,
            rack,
            slots: Vec::new(),
            lines: Vec::new(),
        })
    }

    /// L'adresse publiée par le classement doit exister à la même position physique.
    /// Une travée sans case ou une adresse incohérente interrompt la lecture.
    fn push(&mut self, row: &PgRow) -> Result<(), ApiError> {
        if row.try_get::<Option<bool>, _>("consistent")? != Some(true) {
            return Err(ApiError::Unavailable);
        }
        let status = match row.try_get::<&str, _>("status")? {
            "AVAILABLE" => SlotStatus::Available,
            "BLOCKED" => SlotStatus::Blocked,
            "RESERVED" => SlotStatus::Reserved,
            "MAINTENANCE" => SlotStatus::Maintenance,
            "DISABLED" => SlotStatus::Disabled,
            _ => return Err(ApiError::Unavailable),
        };
        let occupant = match row.try_get::<Option<i64>, _>("physical_id")? {
            Some(id) => Some(Occupant {
                id: id as u64,
                gross_mass: mass(row, "gross_g")?,
            }),
            None => None,
        };
        self.slots.push(Slot {
            rack_id: self.rack.id,
            status,
            occupant,
            dimensions: dimensions(row)?,
            position: Position {
                level: row.try_get::<i16, _>("level_no")? as u8,
                depth: row.try_get::<i16, _>("depth_no")? as u8,
            },
            max_mass: mass(row, "limit_g")?,
        });
        Ok(())
    }
}

/// Deux requêtes par groupe suffisent pour la grille et ses contenus. Le moteur
/// conserve uniquement les meilleures places lorsque le groupe suivant arrive.
pub(super) async fn inspect(
    db: &mut PgConnection,
    site: Uuid,
    zone: Option<Uuid>,
    references: &[&str],
    search: &mut Search<'_>,
) -> Result<(), ApiError> {
    let mut last_id = 0i64;
    loop {
        let rows = sqlx::query(SLOTS)
            .bind(site)
            .bind(zone)
            .bind(last_id)
            .fetch_all(&mut *db)
            .await?;
        if rows.is_empty() {
            return Ok(());
        }
        let mut groups = BTreeMap::new();
        for row in rows {
            let id = row.try_get::<i64, _>("rid")?;
            let group = match groups.entry(id) {
                std::collections::btree_map::Entry::Vacant(slot) => {
                    slot.insert(Group::new(id, &row)?)
                }
                std::collections::btree_map::Entry::Occupied(slot) => slot.into_mut(),
            };
            group.push(&row)?;
        }
        let ids: Vec<_> = groups.keys().copied().collect();
        let content =
            sqlx::query_as::<_, (i64, i64, String, Option<String>, Option<i32>)>(CONTENTS)
                .bind(&ids)
                .bind(references)
                .fetch_all(&mut *db)
                .await?;
        for (id, physical, product, lot, day) in content {
            let group = groups.get_mut(&id).ok_or(ApiError::Unavailable)?;
            group
                .lines
                .push((physical as u64, Resolved { product, lot, day }));
        }
        for (id, group) in groups {
            let lines: Vec<_> = group
                .lines
                .iter()
                .map(|(physical, line)| StoredLine {
                    pallet_id: *physical,
                    item: line.item(),
                })
                .collect();
            search
                .inspect(&group.code, &group.rack, &group.slots, &lines)
                .map_err(|_| ApiError::Unavailable)?;
            last_id = id;
        }
    }
}
