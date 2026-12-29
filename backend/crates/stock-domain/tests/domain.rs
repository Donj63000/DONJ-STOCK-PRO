//! Je vérifie les interfaces publiques du moteur comme le ferait le serveur.
//! Les jeux sont synthétiques et ne servent jamais à initialiser une installation.

use stock_domain::{
    AccessMode, Bounds, DimensionsMm, DomainError, Geometry, Mass, Occupant, Pallet, PalletLine,
    PointMm, Position, Quantity, Rack, ScanKind, Slot, SlotStatus, StockLine, blockers,
    check_admission, parse_scan, stock_totals, validate_composition,
};

/// Je vérifie les bornes, l'absence d'arrondi et le retour au texte sans perte de précision.
#[test]
fn exact_amounts_reject_negative_overflow_and_excess_precision() {
    for (input, milli, canonical) in [
        ("0", 0, "0"),
        (" 001.010 ", 1010, "1.01"),
        ("0.001", 1, "0.001"),
        ("999999999.999", 999_999_999_999, "999999999.999"),
        ("18446744073709551.615", u64::MAX, "18446744073709551.615"),
    ] {
        let qty = input.parse::<Quantity>().unwrap();
        let mass = input.parse::<Mass>().unwrap();
        assert_eq!(qty.as_milli(), milli);
        assert_eq!(mass.as_grams(), milli);
        assert_eq!(qty.to_string(), canonical);
        assert_eq!(mass.to_string(), canonical);
    }
    for raw in [
        "",
        "+3",
        "-1",
        "1.0001",
        "1.",
        ".500",
        "2,01",
        "1e4",
        "NaN",
        "18446744073709551.616",
    ] {
        assert_eq!(raw.parse::<Quantity>(), Err(DomainError::InvalidNumber));
        assert_eq!(raw.parse::<Mass>(), Err(DomainError::InvalidNumber));
    }
    let one = Quantity::from_milli(1);
    assert!(Quantity::from_milli(u64::MAX).checked_add(one).is_err());
    assert!(Quantity::default().checked_sub(one).is_err());
    assert_eq!(
        "12".parse::<Quantity>()
            .unwrap()
            .checked_sub(one)
            .unwrap()
            .to_string(),
        "11.999"
    );
}

/// Une masse inconnue n'est jamais zéro et n'autorise pas un excès sur les autres lignes.
#[test]
fn composition_enforces_known_mass_and_never_uses_commercial_quantity_as_weight() {
    let gross = Mass::from_grams(2000);
    let line = PalletLine {
        quantity: Quantity::from_milli(12_000),
        net_mass: Some(Mass::from_grams(1000)),
    };
    let unknown = PalletLine {
        net_mass: None,
        ..line
    };
    assert_eq!(validate_composition(&[line, line], gross), Ok(Some(gross)));
    assert_eq!(validate_composition(&[line, unknown], gross), Ok(None));
    assert_eq!(
        validate_composition(&[line, line, unknown, line], gross),
        Err(DomainError::NetExceedsGross)
    );
    assert_eq!(validate_composition(&[unknown; 20], gross), Ok(None));
    assert_eq!(
        validate_composition(&[unknown; 21], gross),
        Err(DomainError::InvalidComposition)
    );
    assert!(validate_composition(&[], gross).is_err());
    assert!(
        validate_composition(
            &[PalletLine {
                quantity: Quantity::default(),
                ..line
            }],
            gross
        )
        .is_err()
    );
    assert!(
        validate_composition(
            &[PalletLine {
                net_mass: Some(Mass::default()),
                ..line
            }],
            gross
        )
        .is_err()
    );
    assert!(
        validate_composition(
            &[PalletLine {
                quantity: Quantity::from_milli(1_000_000_000_000),
                ..line
            }],
            gross
        )
        .is_err()
    );
}

/// Une même ligne réservée et bloquée ne doit pas être retirée deux fois.
#[test]
fn totals_separate_sites_products_and_units_even_above_one_page() {
    let free = StockLine {
        site_id: 1,
        product_id: 7,
        unit_id: 2,
        quantity: Quantity::from_milli(1250),
        reserved: false,
        blocked: false,
    };
    let lines = std::iter::repeat_n(free, 101).chain([
        StockLine {
            reserved: true,
            blocked: true,
            ..free
        },
        StockLine { site_id: 2, ..free },
        StockLine {
            product_id: 8,
            ..free
        },
        StockLine { unit_id: 3, ..free },
    ]);
    let totals = stock_totals(lines).unwrap();
    assert_eq!(totals.len(), 4);
    let first = &totals[&(1, 7, 2)];
    assert_eq!(first.physical.as_milli(), 127_500);
    assert_eq!(first.available.as_milli(), 126_250);
    assert_eq!(first.reserved, free.quantity);
    assert_eq!(first.blocked, free.quantity);
}

/// Je reconnais les identités internes sans inventer une position à partir du code palette.
#[test]
fn internal_codes_preserve_scope_and_hardware_prefixes() {
    for raw in ["PAL:pal-2026-000123", "LOC:usine1-stock-e-02-n1-p05"] {
        assert_eq!(parse_scan(raw), Err(DomainError::InvalidCode));
    }
    for (raw, kind, normalized) in [
        (
            " PALLET:pal-2026-000123\r\n",
            ScanKind::Pallet,
            "PAL-2026-000123",
        ),
        (
            "RACK:depot-stock-a1-02",
            ScanKind::Rack,
            "DEPOT-STOCK-A1-02",
        ),
        (
            "LOCATION:depot-stock-a1-02-n2-p03",
            ScanKind::Location(at(2, 3)),
            "DEPOT-STOCK-A1-02-N2-P03",
        ),
        (
            "EMPLACEMENT: D-Z-F-20-N3-P10",
            ScanKind::Location(at(3, 10)),
            "D-Z-F-20-N3-P10",
        ),
        ("pos-s1-quai-a12", ScanKind::Dock, "POS-S1-QUAI-A12"),
        ("ref-client_42", ScanKind::Alias, "REF-CLIENT_42"),
    ] {
        let parsed = parse_scan(raw).unwrap();
        assert_eq!(parsed.kind, kind);
        assert_eq!(parsed.code, normalized);
    }
    for raw in [
        "",
        "PAL-26-01",
        "D-Z-F-20-N0-P10",
        "D-Z-F-20-N3-P00",
        "D-Z-F-20-N3-P31",
        "https://example.test",
        "javascript:alert",
        "..\\secret",
        "<script>",
        "ABC DEF",
        "AAA\u{1d}BBB",
    ] {
        assert!(parse_scan(raw).is_err(), "{raw:?}");
    }
}

/// Je vérifie les exemples GS1 publics déjà employés par les tests du domaine TypeScript.
#[test]
fn gs1_keeps_leading_zero_and_rejects_bad_keys_or_multiple_elements() {
    for prefix in ["", "00", "(00)", "]C100", "]d200", "SSCC:"] {
        let scan = parse_scan(&format!("{prefix}195201234567891232")).unwrap();
        assert_eq!(scan.kind, ScanKind::Sscc);
        assert_eq!(scan.code, "195201234567891232");
    }
    for prefix in ["", "01", "(01)", "]C101", "GTIN:"] {
        let scan = parse_scan(&format!("{prefix}09520123456788")).unwrap();
        assert_eq!(scan.kind, ScanKind::Gtin);
        assert_eq!(scan.code, "09520123456788");
    }
    assert_eq!(
        parse_scan("(00)195201234567891233"),
        Err(DomainError::InvalidCheckDigit)
    );
    for raw in [
        "]C10019520123456789123",
        "(00)195201234567891232(10)LOT",
        "]C1010952012345678810LOT\u{1d}17270101",
    ] {
        assert_eq!(parse_scan(raw), Err(DomainError::UnsupportedGs1));
    }
}

/// Je nomme les niveaux et les profondeurs pour rendre les scénarios lisibles.
fn at(level: u8, depth: u8) -> Position {
    Position { level, depth }
}

/// Chaque exemple part d'une structure mesurée sur lisses, avec des capacités explicites.
fn fixture(levels: u8, depths: u8) -> (Rack, Vec<Slot>, Pallet) {
    let rack = Rack {
        id: 8,
        mode: AccessMode::SingleSideLifo,
        levels,
        depths,
        available: true,
        measurements_attested: true,
        first_level_on_ground: false,
        max_mass: Some(Mass::from_grams(2_000_000)),
        category_id: None,
    };
    let dimensions = DimensionsMm {
        width: 1200,
        depth: 800,
        height: 1600,
    };
    let slots = (1..=depths)
        .flat_map(|depth| {
            (1..=levels).map(move |level| Slot {
                rack_id: rack.id,
                position: at(level, depth),
                status: SlotStatus::Available,
                dimensions,
                max_mass: Some(Mass::from_grams(600_000)),
                occupant: None,
            })
        })
        .collect();
    let palette = Pallet {
        id: None,
        dimensions,
        gross_mass: Mass::from_grams(500_000),
        category_id: None,
    };
    (rack, slots, palette)
}

/// Je peux simuler une palette qui gêne le passage même si elle est en quarantaine.
fn occupant(id: u64) -> Occupant {
    Occupant {
        id,
        gross_mass: Some(Mass::from_grams(500_000)),
    }
}

/// Le remplissage complet doit commencer en N1 au fond et finir en haut de P01.
#[test]
fn lifo_fills_back_to_front_then_bottom_to_top_independently_of_sql_order() {
    let (mut rack, mut slots, pallet) = fixture(3, 4);
    rack.max_mass = Some(Mass::from_grams(6_000_000));
    slots.reverse();
    assert_eq!(
        check_admission(&rack, &slots, at(2, 1), &pallet),
        Err(DomainError::PutawayOrder(at(1, 4)))
    );
    let mut id = 0;
    for depth in (1..=4).rev() {
        for level in 1..=3 {
            let target = at(level, depth);
            assert_eq!(check_admission(&rack, &slots, target, &pallet), Ok(()));
            id += 1;
            slots
                .iter_mut()
                .find(|s| s.position == target)
                .unwrap()
                .occupant = Some(occupant(id));
        }
    }
    assert_eq!(blockers(&rack, &slots, at(2, 3)), Ok(vec![11, 10, 8, 7]));
}

/// La priorité LIFO ignore une case techniquement inadaptée ou déjà réservée.
#[test]
fn lifo_skips_incompatible_reserved_and_overloaded_destinations() {
    let (mut rack, mut slots, pallet) = fixture(2, 2);
    slots[2].status = SlotStatus::Reserved;
    slots[3].dimensions.depth -= 1;
    assert_eq!(check_admission(&rack, &slots, at(1, 1), &pallet), Ok(()));
    slots[3].dimensions = pallet.dimensions;
    rack.first_level_on_ground = true;
    rack.max_mass = Some(Mass::from_grams(499_999));
    assert_eq!(check_admission(&rack, &slots, at(1, 1), &pallet), Ok(()));
    rack.max_mass = Some(pallet.gross_mass);
    assert_eq!(
        check_admission(&rack, &slots, at(1, 1), &pallet),
        Err(DomainError::PutawayOrder(at(2, 2)))
    );
}

/// Les niveaux supérieurs et la même profondeur ne bloquent pas le trajet.
#[test]
fn blockers_follow_real_path_even_when_slot_is_disabled() {
    let (mut rack, mut slots, pallet) = fixture(3, 2);
    for (index, slot) in slots.iter_mut().take(4).enumerate() {
        slot.occupant = Some(occupant(index as u64 + 1));
    }
    slots[1].status = SlotStatus::Disabled;
    rack.max_mass = Some(Mass::from_grams(2_500_000));
    assert_eq!(blockers(&rack, &slots, at(2, 2)), Ok(vec![2, 1]));
    assert_eq!(
        check_admission(&rack, &slots, at(2, 2), &pallet),
        Err(DomainError::PathBlocked(vec![2, 1]))
    );
    rack.mode = AccessMode::Free;
    assert_eq!(blockers(&rack, &slots, at(2, 2)), Ok(vec![]));
    assert_eq!(check_admission(&rack, &slots, at(2, 2), &pallet), Ok(()));
}

/// Je refuse de promettre une destination lorsque la palette à prendre reste inaccessible.
#[test]
fn internal_move_checks_source_and_excludes_only_the_moving_pallet() {
    let (mut rack, mut slots, mut pallet) = fixture(1, 3);
    rack.max_mass = Some(Mass::from_grams(1_000_000));
    slots[0].occupant = Some(occupant(10));
    slots[1].occupant = Some(occupant(11));
    pallet.id = Some(11);
    assert_eq!(
        check_admission(&rack, &slots, at(1, 3), &pallet),
        Err(DomainError::SourceBlocked(vec![10]))
    );
    pallet.id = Some(10);
    assert_eq!(
        check_admission(&rack, &slots, at(1, 3), &pallet),
        Err(DomainError::PathBlocked(vec![11]))
    );
    slots[1].occupant = None;
    assert_eq!(check_admission(&rack, &slots, at(1, 3), &pallet), Ok(()));
    assert_eq!(
        check_admission(&rack, &slots, at(1, 1), &pallet),
        Err(DomainError::Occupied)
    );
}

/// Je ne déduis aucun poids au seul motif que la case porte le numéro N1.
#[test]
fn carried_load_counts_all_beams_and_respects_ground_limits() {
    let (mut rack, mut slots, mut pallet) = fixture(2, 2);
    rack.mode = AccessMode::Free;
    rack.max_mass = Some(Mass::from_grams(999_999));
    slots[0].occupant = Some(occupant(12));
    assert_eq!(
        check_admission(&rack, &slots, at(2, 2), &pallet),
        Err(DomainError::RackTooHeavy)
    );
    pallet.id = Some(12);
    assert_eq!(check_admission(&rack, &slots, at(2, 2), &pallet), Ok(()));
    pallet.id = None;
    rack.first_level_on_ground = true;
    assert_eq!(check_admission(&rack, &slots, at(2, 2), &pallet), Ok(()));
    slots[2].max_mass = Some(Mass::from_grams(499_999));
    assert_eq!(
        check_admission(&rack, &slots, at(1, 2), &pallet),
        Err(DomainError::TooHeavy)
    );
    slots[2].max_mass = None;
    assert_eq!(check_admission(&rack, &slots, at(1, 2), &pallet), Ok(()));
    rack.first_level_on_ground = false;
    assert_eq!(
        check_admission(&rack, &slots, at(1, 2), &pallet),
        Err(DomainError::MeasurementsMissing)
    );
}

/// Une structure intégralement au sol peut se passer des deux capacités après attestation.
#[test]
fn floor_is_explicit_and_unattested_stock_remains_visible() {
    let (mut rack, mut slots, pallet) = fixture(1, 1);
    rack.max_mass = None;
    assert_eq!(
        check_admission(&rack, &slots, at(1, 1), &pallet),
        Err(DomainError::MeasurementsMissing)
    );
    rack.first_level_on_ground = true;
    slots[0].max_mass = None;
    assert_eq!(check_admission(&rack, &slots, at(1, 1), &pallet), Ok(()));
    rack.measurements_attested = false;
    assert_eq!(
        check_admission(&rack, &slots, at(1, 1), &pallet),
        Err(DomainError::MeasurementsMissing)
    );
    assert_eq!(blockers(&rack, &slots, at(1, 1)), Ok(vec![]));
}

/// Je protège l'addition contre les lectures incomplètes, doublons et mélanges de racks.
#[test]
fn malformed_grids_and_unknown_carried_weight_never_pass() {
    let (rack, mut slots, pallet) = fixture(1, 2);
    let check = |slots: &[Slot]| check_admission(&rack, slots, at(1, 2), &pallet);
    assert_eq!(check(&slots[..1]), Err(DomainError::InvalidRack));
    assert_eq!(check(&[slots[0], slots[0]]), Err(DomainError::InvalidRack));
    slots[0].rack_id = 9;
    assert_eq!(check(&slots), Err(DomainError::InvalidRack));
    slots[0].rack_id = 8;
    slots[0].occupant = Some(Occupant {
        id: 2,
        gross_mass: None,
    });
    assert_eq!(check(&slots), Err(DomainError::MeasurementsMissing));
    slots[1].occupant = slots[0].occupant;
    assert_eq!(check(&slots), Err(DomainError::InvalidRack));
    assert_eq!("FIFO".parse::<AccessMode>(), Err(DomainError::InvalidRack));
    assert_eq!(
        "SINGLE_SIDE_LIFO".parse::<AccessMode>(),
        Ok(AccessMode::SingleSideLifo)
    );
}

/// Je contrôle le statut, la catégorie et chaque dimension sans rotation implicite.
#[test]
fn every_destination_constraint_is_mandatory() {
    for error in [DomainError::TooWide, DomainError::TooDeep] {
        assert_eq!(error.code(), "PALLET_FOOTPRINT_INCOMPATIBLE");
    }
    let (mut rack, mut slots, mut pallet) = fixture(1, 1);
    let check = |r: &Rack, s: &[Slot], p: &Pallet| check_admission(r, s, at(1, 1), p);
    rack.available = false;
    assert_eq!(
        check(&rack, &slots, &pallet),
        Err(DomainError::LocationUnavailable)
    );
    rack.available = true;
    for status in [
        SlotStatus::Maintenance,
        SlotStatus::Blocked,
        SlotStatus::Reserved,
        SlotStatus::Disabled,
    ] {
        slots[0].status = status;
        assert_eq!(
            check(&rack, &slots, &pallet),
            Err(DomainError::LocationUnavailable)
        );
    }
    slots[0].status = SlotStatus::Available;
    rack.category_id = Some(7);
    assert_eq!(
        check(&rack, &slots, &pallet),
        Err(DomainError::CategoryMismatch)
    );
    pallet.category_id = Some(7);
    assert_eq!(check(&rack, &slots, &pallet), Ok(()));
    let size = pallet.dimensions;
    for (dimensions, expected) in [
        (
            DimensionsMm { width: 0, ..size },
            DomainError::MeasurementsMissing,
        ),
        (
            DimensionsMm {
                width: 1201,
                ..size
            },
            DomainError::TooWide,
        ),
        (
            DimensionsMm {
                width: 800,
                depth: 1200,
                ..size
            },
            DomainError::TooDeep,
        ),
        (
            DimensionsMm {
                height: 1601,
                ..size
            },
            DomainError::TooHigh,
        ),
    ] {
        pallet.dimensions = dimensions;
        assert_eq!(check(&rack, &slots, &pallet), Err(expected));
    }
}

/// Les limites restent exactes avec des dimensions impaires et des pas négatifs.
#[test]
fn geometry_handles_negative_depth_touching_faces_and_half_millimetres() {
    let size = DimensionsMm {
        width: 1001,
        depth: 800,
        height: 1600,
    };
    let origin = PointMm { x: 0, y: 0, z: 250 };
    let geometry = Geometry {
        origin,
        step: PointMm {
            x: -1100,
            y: 0,
            z: 1600,
        },
    };
    assert_eq!(geometry.coordinates(at(1, 1)), Ok(origin));
    assert_eq!(
        geometry.coordinates(at(2, 3)),
        Ok(PointMm {
            x: -2200,
            y: 0,
            z: 1850
        })
    );
    assert_eq!(
        geometry.grid_bounds(2, 3, size).unwrap().half_mm(),
        ([-5401, -800, -1100], [1001, 800, 5300])
    );
    let first = Bounds::new(origin, size).unwrap();
    let next = |x| {
        Bounds::new(
            PointMm { x, ..origin },
            DimensionsMm {
                width: 1000,
                ..size
            },
        )
        .unwrap()
    };
    assert!(first.overlaps(next(1000)));
    assert!(!first.overlaps(next(1001)));
    assert!(!first.overlaps(Bounds::new(PointMm { x: 1001, ..origin }, size).unwrap()));
    assert!(!first.overlaps(Bounds::new(PointMm { z: 1850, ..origin }, size).unwrap()));
}

/// Une mesure manquante ou deux pas trop courts ne fabriquent aucune position fictive.
#[test]
fn invalid_geometry_is_rejected_without_overflow() {
    let point = PointMm { x: 0, y: 0, z: 0 };
    let size = DimensionsMm {
        width: 1000,
        depth: 800,
        height: 1600,
    };
    let mut geometry = Geometry {
        origin: point,
        step: point,
    };
    assert_eq!(
        geometry.grid_bounds(2, 1, size),
        Err(DomainError::InvalidGeometry)
    );
    assert_eq!(
        geometry.grid_bounds(1, 2, size),
        Err(DomainError::InvalidGeometry)
    );
    assert_eq!(
        geometry.coordinates(at(0, 1)),
        Err(DomainError::InvalidPosition)
    );
    assert_eq!(
        geometry.coordinates(at(1, 31)),
        Err(DomainError::InvalidPosition)
    );
    geometry.step.x = i32::MIN;
    assert_eq!(
        geometry.coordinates(at(1, 2)),
        Err(DomainError::InvalidGeometry)
    );
}
