//! Je relis toutes les cases du rack après sa prise de verrou.
//! Une case bloquée ou occupée doit rester visible dans le calcul de charge et d’accès.
use sqlx::{PgConnection, Row, postgres::PgRow};
use stock_domain::{DimensionsMm, Mass, Occupant, Position, Rack, Slot, SlotStatus};
use uuid::Uuid;

/// Les valeurs proviennent des colonnes à intervalle vérifié de la nouvelle base.
pub fn dimensions(row: &PgRow) -> Result<DimensionsMm, sqlx::Error> {
    Ok(DimensionsMm {
        width: row.try_get::<i32, _>("width_mm")? as u32,
        depth: row.try_get::<i32, _>("depth_mm")? as u32,
        height: row.try_get::<i32, _>("height_mm")? as u32,
    })
}

/// Je conserve la distinction entre une limite absente et une limite explicite au sol.
fn mass(row: &PgRow, column: &str) -> Result<Option<Mass>, sqlx::Error> {
    Ok(row
        .try_get::<Option<i64>, _>(column)?
        .map(|g| Mass::from_grams(g as u64)))
}

pub struct Grid {
    pub site: Uuid,
    pub rack: Rack,
    pub slots: Vec<Slot>,
}

/// Je verrouille dans l’ordre des identifiants, même quand deux déplacements se croisent.
/// Tous les auteurs d’un changement physique devront suivre cette même convention.
pub async fn lock_racks(
    db: &mut PgConnection,
    source: i64,
    target: i64,
) -> Result<(), sqlx::Error> {
    let rows =
        sqlx::query("SELECT id FROM public.racks WHERE id IN ($1,$2) ORDER BY id FOR UPDATE")
            .bind(source)
            .bind(target)
            .fetch_all(db)
            .await?;
    if rows.len() != if source == target { 1 } else { 2 } {
        return Err(sqlx::Error::RowNotFound);
    }
    Ok(())
}

/// Le moteur d’admission refusera un instantané incomplet au lieu de supposer les cases absentes libres.
pub async fn grid(db: &mut PgConnection, id: i64) -> Result<Grid, sqlx::Error> {
    let row = sqlx::query("SELECT * FROM public.racks WHERE id=$1")
        .bind(id)
        .fetch_one(&mut *db)
        .await?;
    let site = row.try_get("site_id")?;
    let rack = Rack {
        id: id as u64,
        mode: row
            .try_get::<&str, _>("mode")?
            .parse()
            .map_err(|_| sqlx::Error::Protocol("Mode de rack inconnu".to_owned()))?,
        levels: row.try_get::<i16, _>("levels")? as u8,
        depths: row.try_get::<i16, _>("depths")? as u8,
        available: row.try_get("available")?,
        measurements_attested: row.try_get("attested")?,
        first_level_on_ground: row.try_get("ground")?,
        max_mass: mass(&row, "limit_g")?,
        category_id: row
            .try_get::<Option<Uuid>, _>("category_id")?
            .map(|id| id.as_u128()),
    };
    let rows=sqlx::query(
 "SELECT l.*,p.physical_id,p.gross_g FROM public.locations l
 LEFT JOIN public.pallets p ON p.location_id=l.id WHERE l.rack_id=$1 AND l.archived_at IS NULL ORDER BY l.level_no,l.depth_no")
 .bind(id).fetch_all(db).await?;
    let mut slots = Vec::with_capacity(rows.len());
    for row in rows {
        let status = match row.try_get::<&str, _>("status")? {
            "AVAILABLE" => SlotStatus::Available,
            "RESERVED" => SlotStatus::Reserved,
            "BLOCKED" => SlotStatus::Blocked,
            "MAINTENANCE" => SlotStatus::Maintenance,
            _ => SlotStatus::Disabled,
        };
        let occupant = match row.try_get::<Option<i64>, _>("physical_id")? {
            Some(p) => Some(Occupant {
                id: p as u64,
                gross_mass: mass(&row, "gross_g")?,
            }),
            None => None,
        };
        slots.push(Slot {
            rack_id: id as u64,
            status,
            occupant,
            dimensions: dimensions(&row)?,
            max_mass: mass(&row, "limit_g")?,
            position: Position {
                level: row.try_get::<i16, _>("level_no")? as u8,
                depth: row.try_get::<i16, _>("depth_no")? as u8,
            },
        });
    }
    Ok(Grid { site, rack, slots })
}
