//! Je contrôle une mesure commune à la réception, au quai et au rangement.
//! Un support seul ne donne pas la hauteur de la charge, mais une hauteur
//! totale inférieure à celle du support est forcément incohérente.

use crate::DomainError;

/// Je compare les deux relevés en millimètres sans marge ni arrondi. Le quai
/// peut accepter provisoirement une mesure inconnue, selon ses propres limites.
/// L'admission en rack exige séparément une hauteur chargée connue.
pub fn check_loaded_height(
    loaded_mm: Option<i32>,
    support_mm: Option<i32>,
) -> Result<(), DomainError> {
    if let (Some(loaded), Some(support)) = (loaded_mm, support_mm)
        && loaded < support
    {
        return Err(DomainError::HeightBelowSupport);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// La limite exacte est admise. Une seule donnée inconnue ne doit
    /// ni devenir zéro ni faire passer le support pour une mesure totale.
    #[test]
    fn loaded_height_respects_the_known_support() {
        assert_eq!(
            check_loaded_height(Some(149), Some(150)),
            Err(DomainError::HeightBelowSupport)
        );
        assert_eq!(check_loaded_height(Some(150), Some(150)), Ok(()));
        assert_eq!(check_loaded_height(Some(151), Some(150)), Ok(()));
        assert_eq!(check_loaded_height(Some(100), None), Ok(()));
        assert_eq!(check_loaded_height(None, Some(150)), Ok(()));
        assert_eq!(check_loaded_height(None, None), Ok(()));
    }
}
