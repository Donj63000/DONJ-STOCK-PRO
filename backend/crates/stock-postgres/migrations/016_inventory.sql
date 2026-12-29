-- Je conserve ce qui était attendu, ce qui a été compté puis ce qui a été décidé.
-- L'historique ne peut pas être remplacé par le dernier comptage du téléphone.
CREATE TABLE public.stock_confirmations (
    intention uuid PRIMARY KEY,
    actor_id uuid NOT NULL REFERENCES public.accounts(id),
    action text NOT NULL CHECK(length(action) BETWEEN 1 AND 64),
    request jsonb NOT NULL,
    result jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER confirmation_history BEFORE UPDATE OR DELETE OR TRUNCATE ON public.stock_confirmations
FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_history_change();

CREATE TABLE public.inventory_sessions (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    public_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
    site_id uuid NOT NULL REFERENCES public.sites(id),
    zone_id uuid,
    FOREIGN KEY(site_id,zone_id) REFERENCES public.zones(site_id,id),
    version integer NOT NULL DEFAULT 1 CHECK(version>0),
    status text NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','CLOSED','CANCELLED')),
    started_by uuid NOT NULL REFERENCES public.accounts(id),
    reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 3 AND 500),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    closed_by uuid REFERENCES public.accounts(id),
    closed_at timestamptz,
    CHECK((status='OPEN' AND closed_at IS NULL AND closed_by IS NULL)
        OR (status<>'OPEN' AND closed_at IS NOT NULL AND closed_by IS NOT NULL))
);
CREATE INDEX inventory_by_site ON public.inventory_sessions(site_id,id DESC);
CREATE TABLE public.inventory_positions (
    session_id bigint NOT NULL REFERENCES public.inventory_sessions(id),
    location_id uuid NOT NULL REFERENCES public.locations(id),
    location_code text NOT NULL,
    expected_id uuid REFERENCES public.pallets(id),
    expected_version integer CHECK(expected_version>0),
    expected_items jsonb NOT NULL CHECK(jsonb_typeof(expected_items)='array'),
    PRIMARY KEY(session_id,location_id),
    UNIQUE(session_id,location_code),
    CHECK((expected_id IS NULL)=(expected_version IS NULL))
);
CREATE TRIGGER inventory_frozen BEFORE UPDATE OR DELETE OR TRUNCATE ON public.inventory_positions
FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_history_change();

CREATE TABLE public.inventory_scans (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    session_id bigint NOT NULL,
    location_id uuid NOT NULL,
    FOREIGN KEY(session_id,location_id) REFERENCES public.inventory_positions(session_id,location_id),
    UNIQUE(session_id,location_id,id),
    actor_id uuid NOT NULL REFERENCES public.accounts(id),
    scanned_code text,
    scanned_id uuid REFERENCES public.pallets(id),
    observed_version integer,
    observed_location uuid REFERENCES public.locations(id),
    last_movement uuid REFERENCES public.movements(id),
    observed_quantities jsonb CHECK(jsonb_typeof(observed_quantities)='array' AND jsonb_array_length(observed_quantities) BETWEEN 1 AND 20),
    result text NOT NULL CHECK(result IN ('CONFIRMED','MISMATCH','EMPTY_UNEXPECTED','PALLET_UNKNOWN')),
    recount boolean NOT NULL,
    notes text CHECK(length(notes)<=500),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK(scanned_id IS NULL OR scanned_code IS NOT NULL),
    CHECK(observed_quantities IS NULL OR scanned_id IS NOT NULL)
);
CREATE TRIGGER preserved_scans BEFORE UPDATE OR DELETE OR TRUNCATE ON public.inventory_scans
FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_history_change();

CREATE TABLE public.stock_anomalies (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    public_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
    status text NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','IN_PROGRESS','RESOLVED','CANCELLED')),
    severity text NOT NULL DEFAULT 'MEDIUM' CHECK(severity IN ('LOW','MEDIUM','HIGH','CRITICAL')),
    version integer NOT NULL DEFAULT 1 CHECK(version>0),
    title text NOT NULL CHECK(length(btrim(title)) BETWEEN 3 AND 160),
    description text CHECK(length(description)<=2000),
    reported_by uuid NOT NULL REFERENCES public.accounts(id),
    assigned_to uuid REFERENCES public.accounts(id),
    pallet_id uuid REFERENCES public.pallets(id),
    location_id uuid REFERENCES public.locations(id),
    session_id bigint REFERENCES public.inventory_sessions(id),
    latest_scan_id bigint,
    FOREIGN KEY(session_id,location_id,latest_scan_id) REFERENCES public.inventory_scans(session_id,location_id,id),
    CHECK((session_id IS NULL AND latest_scan_id IS NULL) OR
          (session_id IS NOT NULL AND location_id IS NOT NULL AND latest_scan_id IS NOT NULL)),
    mission_code text,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX one_active_discrepancy ON public.stock_anomalies(session_id,location_id)
    WHERE status IN ('OPEN','IN_PROGRESS') AND session_id IS NOT NULL;
CREATE INDEX anomaly_queue ON public.stock_anomalies(status,id DESC);
CREATE TABLE public.anomaly_actions (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    anomaly_id bigint NOT NULL REFERENCES public.stock_anomalies(id),
    actor_id uuid NOT NULL REFERENCES public.accounts(id),
    action text NOT NULL CHECK(action IN ('OBSERVED','REPORTED','ASSIGNED','ACKNOWLEDGE','APPLY_QUANTITY','MARK_MISSING','ARCHIVE_EMPTY','CANCEL')),
    reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 1 AND 2000),
    movement_id uuid REFERENCES public.movements(id),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX anomaly_history ON public.anomaly_actions(anomaly_id,id DESC);
CREATE TRIGGER preserved_decisions BEFORE UPDATE OR DELETE OR TRUNCATE ON public.anomaly_actions
FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_history_change();

-- Une ligne qui disparaît au comptage reste identifiable dans l'historique.
-- Je retire uniquement sa contribution au stock courant, sans supprimer son ancien contenu.
ALTER TABLE public.pallet_lines ADD COLUMN retired_at timestamptz;
ALTER TABLE public.pallets DROP CONSTRAINT pallets_status_check,
    DROP CONSTRAINT precise_receiving_position,
    ADD CONSTRAINT pallets_status_check CHECK(status IN ('IN_STOCK','BLOCKED','QUARANTINE','DAMAGED','MISSING','ARCHIVED')),
    ADD CONSTRAINT precise_receiving_position CHECK(receipt_state<>'PUTAWAY' OR location_id IS NOT NULL OR status IN ('MISSING','ARCHIVED')),
    ADD CONSTRAINT absent_pallet_no_location CHECK(status NOT IN ('MISSING','ARCHIVED') OR num_nonnulls(location_id,receiving_position_id)=0);

-- Une correction peut conserver l'adresse ou la libérer. Dans le second cas,
-- je ne fabrique aucune destination pour une palette absente ou retirée.
ALTER TABLE public.movements DROP CONSTRAINT unambiguous_destination,
    DROP CONSTRAINT valid_movement_endpoints,
    ADD CONSTRAINT valid_movement_endpoints CHECK (
        (kind='CREATE' AND num_nonnulls(from_id,from_position_id)=0 AND num_nonnulls(to_id,to_position_id)=1)
        OR (kind='MOVE' AND num_nonnulls(from_id,from_position_id)=1 AND to_id IS NOT NULL
            AND to_position_id IS NULL AND from_id IS DISTINCT FROM to_id)
        OR (kind='CORRECTION' AND from_id IS NULL AND to_id IS NULL AND from_position_id IS NOT NULL
            AND to_position_id IS NOT NULL AND from_position_id=to_position_id)
        OR (kind='CORRECTION' AND from_id IS NOT NULL AND to_id IS NOT NULL AND from_id=to_id
            AND num_nonnulls(from_position_id,to_position_id)=0)
        OR (kind IN ('MISSING','ARCHIVE') AND from_id IS NOT NULL AND num_nonnulls(from_position_id,to_id,to_position_id)=0)
    );
