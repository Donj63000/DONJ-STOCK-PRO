//! Je valide les filtres du stock avant toute recherche. Une portée manquante ne doit
//! jamais fusionner les palettes de plusieurs sites ni ignorer une zone demandée.
use crate::ApiError;
use serde::Deserialize;
use sqlx::{PgConnection, types::chrono::NaiveDate};
use stock_domain::Mass;
use uuid::Uuid;

/// Les champs reçus ont des limites indépendantes. Les filtres sans représentation
/// dans le catalogue actuel sont refusés au lieu d'élargir la recherche en silence.
#[derive(Deserialize, Default, PartialEq)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Filters {
    site_id: Option<Uuid>,
    zone_id: Option<Uuid>,
    scope_mode: Option<String>,
    q: Option<String>,
    status: Option<String>,
    product_id: Option<Uuid>,
    family_id: Option<Uuid>,
    format_id: Option<Uuid>,
    #[serde(skip)]
    characteristics: Vec<Uuid>,
    pallet_support_id: Option<Uuid>,
    storage_category_id: Option<Uuid>,
    lot_number: Option<String>,
    dlc_from: Option<String>,
    dlc_to: Option<String>,
    gross_weight_min_kg: Option<String>,
    gross_weight_max_kg: Option<String>,
    net_weight_min_kg: Option<String>,
    net_weight_max_kg: Option<String>,
    height_min_mm: Option<i32>,
    height_max_mm: Option<i32>,
    is_mixed: Option<String>,
    aisle: Option<String>,
    page: Option<u32>,
    page_size: Option<u32>,
}

/// Je convertis les masses en grammes avant la comparaison pour ne pas arrondir un seuil.
fn grams(raw: Option<&str>) -> Result<Option<i64>, ApiError> {
    let Some(text) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let mass = text.parse::<Mass>().map_err(|_| ApiError::Invalid)?;
    if mass.as_grams() > 999_999_999_999 {
        return Err(ApiError::Invalid);
    }
    Ok(Some(mass.as_grams() as i64))
}

/// Une date civile inexistante ne doit jamais être convertie en début du mois suivant.
fn date(raw: Option<&str>) -> Result<Option<NaiveDate>, ApiError> {
    let Some(text) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if text.len() != 10 || text.starts_with("0000") {
        return Err(ApiError::Invalid);
    }
    NaiveDate::parse_from_str(text, "%Y-%m-%d")
        .map(Some)
        .map_err(|_| ApiError::Invalid)
}

/// Les bornes sont inclusives. Un intervalle inversé signale une erreur de saisie.
fn ordered<T: Ord>(min: Option<T>, max: Option<T>) -> Result<(Option<T>, Option<T>), ApiError> {
    if matches!((&min, &max), (Some(low), Some(high)) if low > high) {
        return Err(ApiError::Invalid);
    }
    Ok((min, max))
}

impl Filters {
    /// La sélection de plusieurs caractéristiques signifie que la palette doit
    /// les réunir toutes. Les autres paramètres restent strictement uniques.
    pub(super) fn parse(raw: &str) -> Result<Self, ApiError> {
        if raw.len() > 8192 {
            return Err(ApiError::Invalid);
        }
        let mut single = form_urlencoded::Serializer::new(String::new());
        let mut ids = Vec::new();
        for (key, value) in form_urlencoded::parse(raw.as_bytes()) {
            if key == "palletCharacteristicIds" {
                let id = Uuid::parse_str(&value).map_err(|_| ApiError::Invalid)?;
                if id.is_nil() || ids.len() >= 10 || ids.contains(&id) {
                    return Err(ApiError::Invalid);
                }
                ids.push(id);
            } else {
                single.append_pair(&key, &value);
            }
        }
        let mut fields: Self =
            serde_urlencoded::from_str(&single.finish()).map_err(|_| ApiError::Invalid)?;
        fields.characteristics = ids;
        Ok(fields)
    }

    /// La liste ne rend jamais plus de cent palettes. Le décalage utilise un entier
    /// assez grand pour que la dernière page ne revienne pas sur la première.
    pub(super) fn pagination(&self) -> Result<(i64, i64), ApiError> {
        let page = self.page.unwrap_or(1);
        let size = self.page_size.unwrap_or(20).min(100);
        if page == 0 || size == 0 {
            return Err(ApiError::Invalid);
        }
        Ok((i64::from(page), i64::from(size)))
    }

    /// La sélection de tous les dépôts doit être explicite. Sinon, je contrôle le
    /// site unique et l'appartenance de la zone dans l'instantané qui servira à la liste.
    async fn site(&self, db: &mut PgConnection) -> Result<Option<Uuid>, ApiError> {
        let mismatch = || {
            ApiError::Conflict(
                "OPERATION_SCOPE_MISMATCH",
                "Le site et la zone doivent désigner le même périmètre.",
            )
        };
        match self.scope_mode.as_deref() {
            Some("ALL_SITES") => {
                if self.site_id.is_some() || self.zone_id.is_some() {
                    return Err(mismatch());
                }
                return Ok(None);
            }
            None | Some("SITE") => {}
            _ => return Err(ApiError::Invalid),
        }
        let sites = sqlx::query_scalar::<_, Uuid>(
            "SELECT id FROM public.sites WHERE $1::uuid IS NULL OR id=$1 LIMIT 2",
        )
        .bind(self.site_id)
        .fetch_all(&mut *db)
        .await?;
        let [site] = sites.as_slice() else {
            return Err(ApiError::Conflict(
                "OPERATION_SCOPE_REQUIRED",
                "Choisissez un site de cette installation.",
            ));
        };
        if let Some(zone) = self.zone_id
            && !sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS(SELECT FROM public.zones WHERE site_id=$1 AND id=$2)",
            )
            .bind(site)
            .bind(zone)
            .fetch_one(db)
            .await?
        {
            return Err(mismatch());
        }
        Ok(Some(*site))
    }

    /// La liste générale ne demande aucune jointure de recherche. Je compare
    /// toute la structure pour qu'un futur filtre ne soit pas ignoré par mégarde.
    fn whole_stock(&self) -> bool {
        self == &Self {
            scope_mode: Some("ALL_SITES".into()),
            page: self.page,
            page_size: self.page_size,
            ..Self::default()
        }
    }

    /// Je conserve les filtres séparés des instructions SQL. Une référence contenant
    /// des caractères spéciaux reste une recherche littérale et ne modifie aucun droit.
    pub(super) async fn matching(
        &self,
        db: &mut PgConnection,
        page: i64,
        size: i64,
    ) -> Result<(i64, Vec<Uuid>), ApiError> {
        let text = self.q.as_deref().map(str::trim).filter(|v| !v.is_empty());
        let aisle = self.aisle.as_ref().map(|v| v.trim().to_ascii_uppercase());
        let lot = self
            .lot_number
            .as_ref()
            .map(|v| v.trim().to_ascii_uppercase())
            .filter(|v| !v.is_empty());
        if text.is_some_and(|v| v.chars().count() > 80 || v.contains('\0'))
            || aisle.as_ref().is_some_and(|v| {
                !(1..=12).contains(&v.len()) || !v.bytes().all(|c| c.is_ascii_alphanumeric())
            })
            || lot.as_ref().is_some_and(|v| {
                v.len() > 64
                    || !v.as_bytes()[0].is_ascii_alphanumeric()
                    || !v
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"._/ -".contains(&c))
            })
            || [self.height_min_mm, self.height_max_mm]
                .into_iter()
                .flatten()
                .any(|v| !(1..=10_000).contains(&v))
            || !matches!(
                self.status.as_deref(),
                None | Some(
                    "CREATED"
                        | "IN_STOCK"
                        | "RESERVED"
                        | "PICKING"
                        | "LOADED"
                        | "IN_TRANSIT"
                        | "SHIPPED"
                        | "BLOCKED"
                        | "QUARANTINE"
                        | "DAMAGED"
                        | "MISSING"
                        | "ARCHIVED"
                )
            )
        {
            return Err(ApiError::Invalid);
        }
        let mixed = match self
            .is_mixed
            .as_ref()
            .map(|v| v.trim().to_ascii_lowercase())
            .as_deref()
        {
            None => None,
            Some("true" | "1") => Some(true),
            Some("false" | "0") => Some(false),
            _ => return Err(ApiError::Invalid),
        };
        let (from, to) = ordered(
            date(self.dlc_from.as_deref())?,
            date(self.dlc_to.as_deref())?,
        )?;
        let (gross_min, gross_max) = ordered(
            grams(self.gross_weight_min_kg.as_deref())?,
            grams(self.gross_weight_max_kg.as_deref())?,
        )?;
        let (net_min, net_max) = ordered(
            grams(self.net_weight_min_kg.as_deref())?,
            grams(self.net_weight_max_kg.as_deref())?,
        )?;
        let (height_min, height_max) = ordered(self.height_min_mm, self.height_max_mm)?;
        let site = self.site(db).await?;
        if site.is_none() && self.whole_stock() {
            // Le décompte et la page partagent la transaction en lecture répétable.
            // Je parcours l'index depuis le bord le plus proche. La dernière page
            // lit donc ses 25 identifiants sans ignorer les 99 975 précédents.
            let total: i64 = sqlx::query_scalar("SELECT count(*) FROM public.pallets")
                .fetch_one(&mut *db)
                .await?;
            let (reverse, offset, limit) = page_window(total, page, size);
            if limit == 0 {
                return Ok((total, Vec::new()));
            }
            let query = if reverse {
                "SELECT id FROM public.pallets ORDER BY created_at ASC, id ASC LIMIT $1 OFFSET $2"
            } else {
                "SELECT id FROM public.pallets ORDER BY created_at DESC, id DESC LIMIT $1 OFFSET $2"
            };
            // La lecture des fiches remet les identifiants dans l'ordre stable date puis UUID.
            let ids = sqlx::query_scalar(query)
                .bind(limit)
                .bind(offset)
                .fetch_all(db)
                .await?;
            return Ok((total, ids));
        }
        Ok(sqlx::query_as(super::queries::MATCHING)
            .bind(site)
            .bind(self.zone_id)
            .bind(text)
            .bind(&self.status)
            .bind(self.product_id)
            .bind(self.pallet_support_id)
            .bind(lot)
            .bind(from)
            .bind(to)
            .bind(gross_min)
            .bind(gross_max)
            .bind(net_min)
            .bind(net_max)
            .bind(height_min)
            .bind(height_max)
            .bind(mixed)
            .bind(aisle)
            .bind(size)
            .bind((page - 1) * size)
            .bind(self.family_id)
            .bind(self.format_id)
            .bind(&self.characteristics)
            .bind(self.storage_category_id)
            .fetch_one(db)
            .await?)
    }
}

/// Les pages commencent à 1. Une page partielle doit contenir seulement le solde,
/// sans reprendre les premières lignes de la page précédente.
fn page_window(total: i64, page: i64, size: i64) -> (bool, i64, i64) {
    let start = (page - 1) * size;
    let count = (total - start).clamp(0, size);
    let from_end = (total - start - count).max(0);
    (from_end < start, start.min(from_end), count)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Je compare chaque page au découpage linéaire de référence, y compris les
    /// dernières pages incomplètes, un dépôt vide et une page hors du stock.
    #[test]
    fn both_index_directions_produce_the_same_page() {
        for total in [0, 1, 24, 25, 26, 54, 100, 103] {
            for size in [1, 3, 10, 25, 100] {
                for page in 1..=total / size + 2 {
                    let (backward, offset, count) = page_window(total, page, size);
                    let first = if backward {
                        total - offset - count
                    } else {
                        offset
                    };
                    let selected: Vec<_> = (first..first + count).collect();
                    let expected: Vec<_> = ((page - 1) * size..(page * size).min(total)).collect();
                    assert_eq!(selected, expected);
                }
            }
        }
        assert_eq!(page_window(100_000, 4000, 25), (true, 0, 25));
    }

    /// La route rapide n'est ouverte que si chaque restriction est absente.
    /// Même une caractéristique répétable ou un site explicite la désactive.
    #[test]
    fn only_explicit_unfiltered_pages_cover_the_whole_stock() {
        let all = "scopeMode=ALL_SITES&page=4&pageSize=25";
        assert!(Filters::parse(all).ok().unwrap().whole_stock());
        assert!(!Filters::default().whole_stock());
        for field in ["siteId", "zoneId", "productId", "palletCharacteristicIds"] {
            let query = format!("{all}&{field}={}", Uuid::new_v4());
            assert!(!Filters::parse(&query).ok().unwrap().whole_stock());
        }
        for filter in [
            "q=carton",
            "isMixed=false",
            "heightMinMm=1",
            "status=BLOCKED",
        ] {
            assert!(
                !Filters::parse(&format!("{all}&{filter}"))
                    .ok()
                    .unwrap()
                    .whole_stock()
            );
        }
    }

    /// Une même caractéristique ou une même page répétée est une erreur de saisie.
    #[test]
    fn only_characteristics_allow_distinct_repeated_values() {
        let one = Uuid::new_v4();
        let two = Uuid::new_v4();
        let query = format!("palletCharacteristicIds={one}&palletCharacteristicIds={two}");
        assert_eq!(
            Filters::parse(&query).ok().unwrap().characteristics,
            [one, two]
        );
        assert!(Filters::parse(&format!("{query}&palletCharacteristicIds={one}")).is_err());
        assert!(Filters::parse("page=2&page=4").is_err());
        assert!(Filters::parse("palletCharacteristicIds=abc").is_err());
    }

    /// Les millièmes restent exacts. La dernière journée de février dépend de l'année.
    #[test]
    fn ranges_are_inclusive_and_exact() {
        assert_eq!(grams(Some("250.501")).ok(), Some(Some(250501)));
        assert!(grams(Some("0.0001")).is_err());
        assert!(grams(Some("-1")).is_err());
        assert!(grams(Some("1000000000")).is_err());
        assert!(date(Some("2024-02-29")).is_ok());
        assert!(date(Some("2025-02-29")).is_err());
        assert!(ordered(Some(2), Some(1)).is_err());
        assert!(ordered(Some(2), Some(2)).is_ok());
    }
}
