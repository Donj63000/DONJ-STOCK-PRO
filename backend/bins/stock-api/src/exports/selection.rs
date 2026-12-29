//! Je nomme chaque colonne livrée à l'entreprise. Un champ ajouté plus tard,
//! par exemple dans la table des comptes, reste privé par défaut. Les traces
//! extraites appartiennent au stock et jamais à l'accès au logiciel.

pub(super) const TABLES: &[(&str, &str)] = &[
    ("accounts", "id username display_name active technical"),
    (
        "anomaly_actions",
        "id anomaly_id actor_id action reason movement_id created_at",
    ),
    (
        "audit_events",
        "event_id integration_client_id integration_key_id actor_id operation subject_id details happened_at",
    ),
    ("catalogue_entries", "id kind label version archived_at"),
    ("company_settings", "singleton version company_name"),
    ("donj_identity", "installation_id mode created_at"),
    (
        "external_code_aliases",
        "id intention_id code_kind code site_id target_kind target_code pallet_id location_id rack_id product_id created_by reason created_at archived_at archived_by archive_reason",
    ),
    (
        "import_jobs",
        "id actor_id instance_id kind source_name file_hash report status version created_at committed_at",
    ),
    (
        "import_sources",
        "kind source_key site_scope reference payload_hash job_id result_code",
    ),
    (
        "inventory_positions",
        "session_id location_id location_code expected_id expected_version expected_items",
    ),
    (
        "inventory_scans",
        "id session_id location_id actor_id scanned_code scanned_id observed_version observed_location last_movement observed_quantities result recount notes created_at",
    ),
    (
        "inventory_sessions",
        "id public_id site_id zone_id version status started_by reason created_at closed_by closed_at",
    ),
    (
        "label_print_jobs",
        "id label_type pallet_id rack_id location_id target_id target_code batch_id template code_format size_preset width_100 height_100 printer_name reason requested_by created_at status completed_at completed_by completion_reason verified_code",
    ),
    (
        "locations",
        "id rack_id code level_no depth_no x_mm y_mm z_mm status width_mm depth_mm height_mm limit_g override_reason archived_at archived_by archive_origin",
    ),
    (
        "movements",
        "id integration_client_id integration_key_id pallet_id actor_id from_id to_id kind intention request result happened_at from_position_id to_position_id transfer_id",
    ),
    (
        "pallet_characteristic_assignments",
        "assignment_id retired_at pallet_id characteristic_id slot_no created_by created_at",
    ),
    (
        "pallet_characteristics",
        "id label version created_at updated_at archived_at archived_by archive_reason",
    ),
    (
        "pallet_first_label_requests",
        "pallet_id print_job_id created_by",
    ),
    (
        "product_batches",
        "id reference lot_number dlc quality_status version",
    ),
    ("movement_batches", "movement_id batch_id"),
    (
        "pallet_lines",
        "line_id pallet_id line_no reference unit unit_id quality_status lot_number dlc quantity_milli net_g retired_at batch_id",
    ),
    (
        "pallet_supports",
        "id height_mm label width_mm depth_mm version archived_at dimensions_locked_at",
    ),
    (
        "pallets",
        "sscc current_transfer_id dock_kind id physical_id support_id created_at code location_id status version gross_g width_mm depth_mm height_mm receipt_id receiving_position_id receipt_state category_id",
    ),
    (
        "products",
        "id reference name unit_id version archived_at unit_locked_at family_id format_id family_kind format_kind",
    ),
    (
        "quantity_units",
        "id label version archived_at quantity_label_locked_at",
    ),
    (
        "racks",
        "id public_id created_at geometry_defaults attestation_source attested_by x_span y_span z_span site_id zone_id zone_ordinal code mode levels depths available attested ground limit_g revision updated_at attested_at category_id restriction archived_at archived_by archive_reason previous_status",
    ),
    (
        "receipt_actions",
        "intention actor_id receipt_id request result created_at",
    ),
    (
        "receipts",
        "id public_id code site_id external_reference source_system status version created_at created_by",
    ),
    (
        "outbound_policies",
        "version surplus unrequested tolerances actor_id reason created_at",
    ),
    (
        "outbound_orders",
        "id public_id code site_id destination external_reference source_system requested_departure_at reason created_by created_at status version approval",
    ),
    (
        "outbound_lines",
        "id order_id product_id unit_id quantity_milli",
    ),
    (
        "outbound_allocations",
        "id order_id pallet_id position_id product_id mission_id created_by created_at state items version",
    ),
    (
        "stock_missions",
        "id public_id code created_by operator_id site_id version status order_id allocation_id position_id proposal_id request plan reason rejected stop_reason stopped_at created_at updated_at expires_at",
    ),
    (
        "stock_mission_items",
        "mission_id pallet_id initial_location_id initial_code initial_status rack_id rack_label level_no depth_no exclusive role state",
    ),
    (
        "stock_transfers",
        "id public_id code source_site_id destination_site_id version status external_reference source_system reason acknowledged_at created_by created_at updated_at",
    ),
    (
        "stock_transfer_pallets",
        "id transfer_id pallet_id source_location_id destination_position_id state content_snapshot updated_at",
    ),
    (
        "receiving_positions",
        "kind reserved_for_id id public_id code site_id zone_id label status version ground limit_g height_mm",
    ),
    ("sites", "id code name"),
    (
        "stock_alert_preferences",
        "user_id expiry_days show_dates show_blocked show_missions updated_at",
    ),
    (
        "stock_anomalies",
        "id public_id status severity version title description reported_by assigned_to pallet_id location_id session_id latest_scan_id mission_code created_at",
    ),
    ("zones", "id ordinal site_id code name"),
];

/// Une demande d'import refusée peut contenir du texte saisi par erreur.
/// Seuls les résultats des reprises terminées font partie du stock.
pub(super) fn condition(table: &str) -> &'static str {
    match table {
        "import_jobs"=>" WHERE status='COMPLETED'",
        "audit_events"=>" WHERE operation IN (
           'SITE_CREATED','ZONE_CREATED','INSTALLATION_UPDATED','STOCK_ALERT_PREFERENCES_CHANGED',
           'CREATE','MOVE','PUTAWAY','RACK_CREATED','RACK_LOCATION_UPDATED','RACK_UPDATED','RACK_ARCHIVED','RACK_RESTORED','RACK_LOCATION_ARCHIVE_RESOLVED',
           'CATALOGUE_ENTRY_CREATED','CATALOGUE_ENTRY_UPDATED','PRODUCT_CREATED','PRODUCT_UPDATED',
           'PALLET_CHARACTERISTIC_ARCHIVED','PALLET_CHARACTERISTIC_CREATED','PALLET_CHARACTERISTIC_UPDATED',
           'LABEL_FIRST_PRINT_ASSIGNED','LABEL_FIRST_PRINT_ATTEMPT_FAILED','LABEL_PRINT_CANCELLED',
           'LABEL_PRINT_FAILED','LABEL_PRINT_REQUESTED','LABEL_PRINT_SUPERSEDED','LABEL_PRINTED',
           'EXIT_CONFIRMED','MISSION_CREATED','MISSION_STARTED','MISSION_REMOVED','MISSION_TARGET',
           'MISSION_RESTACKED','MISSION_REJECTED','MISSION_ABORTED','MISSION_RESUMED',
           'ORDER_CREATED','ORDER_POLICY_CHANGED','ORDER_APPROVED','ORDER_ALLOCATED','ORDER_PREPARING',
           'ORDER_LOADED','ORDER_DEPARTED','ORDER_CANCELLED',
           'PALLET_CORRECTED','PALLET_CONTENT_RECLASSIFIED','BATCH_DATE_ADDED',
           'TRANSFER_CREATED','TRANSFER_DISPATCH','TRANSFER_RECEIVE','TRANSFER_REPORTED_MISSING',
           'TRANSFER_CHECKED','TRANSFER_CANCELLED','TRANSFER_ACKNOWLEDGED','TRANSFER_POSITION_CREATED','SHIPPING_POSITION_CREATED',
           'RECEIVING_POSITION_CREATED','RECEIPT_PALLET_CHECKED','RECEIPT_CREATED','RECEIPT_CLOSED',
           'DATA_IMPORT_COMPLETED','EXTERNAL_CODE_ARCHIVED','EXTERNAL_CODE_REGISTERED',
           'INVENTORY_STARTED','INVENTORY_ABANDONED','INVENTORY_CLOSED','INVENTORY_CORRECTED',
           'BATCH_QUALITY_CHANGED','INVENTORY_OBSERVED','INVENTORY_RECOUNT','ANOMALY_REPORTED','ANOMALY_DECIDED')",
        _=>"",
    }
}

/// Lors de l'ajout d'une table, la personne qui la crée doit aussi décider
/// si elle entre dans la restitution. Aucun contenu n'est découvert à l'aveugle.
#[test]
fn every_table_has_a_deliberate_destination() {
    let private = [
        "sessions",
        "access_links",
        "map_updates",
        "stock_confirmations",
        "business_export_jobs",
        "rack_import_previews",
        "exit_proposals",
        "integration_keys",
        "integration_clients",
        "integration_feed",
    ];
    for name in stock_postgres::SCHEMA.tables {
        assert_ne!(
            private.contains(name),
            TABLES.iter().any(|(t, _)| t == name),
            "{name}"
        );
    }
    for (name, fields) in TABLES {
        assert!(
            ["audit_events", "donj_identity"].contains(name)
                || stock_postgres::SCHEMA.tables.contains(name)
        );
        assert!(fields.split_whitespace().all(|field| {
            field
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
        }));
    }
}
