-- Réception, expédition et transfert partagent un espace de codes unique.
-- Une position n'a qu'un rôle et n'accueille jamais deux palettes, même
-- quand la même étiquette est relue depuis deux terminaux différents.
ALTER TABLE public.receiving_positions
    ADD COLUMN kind text NOT NULL DEFAULT 'RECEIVING_DOCK' CHECK(kind IN ('RECEIVING_DOCK','TRANSFER_DOCK','SHIPPING_DOCK')),
    ADD COLUMN reserved_for_id uuid UNIQUE REFERENCES public.pallets(id),
    ADD CHECK(reserved_for_id IS NULL OR kind='SHIPPING_DOCK'),
    ADD UNIQUE(id,kind);
CREATE INDEX dock_list ON public.receiving_positions(site_id,kind,code);

CREATE TABLE public.stock_transfers(
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    public_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
    code text NOT NULL UNIQUE,
    source_site_id uuid NOT NULL REFERENCES public.sites(id),
    destination_site_id uuid NOT NULL REFERENCES public.sites(id),
    CHECK(source_site_id<>destination_site_id),
    version integer NOT NULL DEFAULT 1 CHECK(version>0),
    status text NOT NULL DEFAULT 'OPEN'
        CHECK(status IN ('OPEN','IN_TRANSIT','PARTIALLY_RECEIVED','RECEIVED','CANCELLED','EXCEPTION')),
    external_reference text CHECK(length(btrim(external_reference)) BETWEEN 1 AND 120),
    source_system text NOT NULL CHECK(length(btrim(source_system)) BETWEEN 1 AND 60),
    reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 3 AND 240),
    acknowledged_at timestamptz,
    created_by uuid NOT NULL REFERENCES public.accounts(id),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX transfer_from_site ON public.stock_transfers(source_site_id,id DESC);
CREATE INDEX transfer_to_site ON public.stock_transfers(destination_site_id,id DESC);
CREATE UNIQUE INDEX transfer_reference ON public.stock_transfers(source_site_id,source_system,external_reference)
    WHERE external_reference IS NOT NULL AND status<>'CANCELLED';
CREATE TABLE public.stock_transfer_pallets(
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    transfer_id bigint NOT NULL REFERENCES public.stock_transfers(id),
    pallet_id uuid NOT NULL REFERENCES public.pallets(id),
    UNIQUE(transfer_id,pallet_id),
    source_location_id uuid NOT NULL REFERENCES public.locations(id),
    destination_position_id bigint REFERENCES public.receiving_positions(id),
    state text NOT NULL DEFAULT 'PLANNED' CHECK(state IN ('PLANNED','IN_TRANSIT','RECEIVED','MISSING','DAMAGED','CANCELLED')),
    CHECK((state IN ('RECEIVED','DAMAGED'))=(destination_position_id IS NOT NULL)),
    content_snapshot jsonb NOT NULL CHECK(jsonb_typeof(content_snapshot)='array'),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX one_transfer_active ON public.stock_transfer_pallets(pallet_id)
    WHERE state IN ('PLANNED','IN_TRANSIT','MISSING');

-- L'ancien contrôle « tout quai est une réception » est remplacé par trois
-- règles distinctes. Je cible précisément ce contrôle sans dépendre d'un
-- nom généré par PostgreSQL. Tout autre schéma provoque un refus de migration.
DO $$
DECLARE target text;
BEGIN
    SELECT conname INTO STRICT target FROM pg_catalog.pg_constraint
    WHERE conrelid='public.pallets'::regclass AND contype='c'
        AND pg_catalog.pg_get_constraintdef(oid) LIKE '%receiving_position_id IS NOT NULL%'
        AND pg_catalog.pg_get_constraintdef(oid) LIKE '%receipt_state%';
    EXECUTE format('ALTER TABLE public.pallets DROP CONSTRAINT %I',target);
END;
$$;

ALTER TABLE public.pallets
    DROP CONSTRAINT pallets_status_check, DROP CONSTRAINT measured_before_rack, DROP CONSTRAINT precise_receiving_position,
    ADD COLUMN current_transfer_id bigint,
    ADD FOREIGN KEY (current_transfer_id,id) REFERENCES public.stock_transfer_pallets(transfer_id,pallet_id),
    ADD COLUMN dock_kind text GENERATED ALWAYS AS (CASE
        WHEN receiving_position_id IS NULL THEN NULL
        WHEN receipt_state IN ('WAITING_CHECK','READY_FOR_PUTAWAY') THEN 'RECEIVING_DOCK'
        WHEN current_transfer_id IS NOT NULL THEN 'TRANSFER_DOCK'
        WHEN status IN ('PICKING','LOADED') THEN 'SHIPPING_DOCK'
        ELSE 'INVALID' END) STORED,
    ADD FOREIGN KEY (receiving_position_id,dock_kind) REFERENCES public.receiving_positions(id,kind),
    ADD CONSTRAINT pallets_status_check CHECK(status IN
      ('IN_STOCK','BLOCKED','QUARANTINE','DAMAGED','MISSING','ARCHIVED','RESERVED','IN_TRANSIT','PICKING','LOADED','SHIPPED')),
    ADD CONSTRAINT precise_receiving_position CHECK(
        (receipt_state NOT IN ('WAITING_CHECK','READY_FOR_PUTAWAY') OR
            (receiving_position_id IS NOT NULL AND current_transfer_id IS NULL))
        AND (receipt_state<>'PUTAWAY' OR num_nonnulls(location_id,receiving_position_id)=1
            OR status IN ('MISSING','ARCHIVED','IN_TRANSIT','PICKING','SHIPPED'))),
    ADD CONSTRAINT measured_before_rack CHECK(receipt_state='WAITING_CHECK' OR
        (current_transfer_id IS NOT NULL AND receiving_position_id IS NOT NULL) OR
        (gross_g IS NOT NULL AND height_mm IS NOT NULL)),
    ADD CONSTRAINT transit_without_location CHECK(
        (status<>'IN_TRANSIT' OR (current_transfer_id IS NOT NULL AND num_nonnulls(location_id,receiving_position_id)=0))
        AND (status<>'SHIPPED' OR num_nonnulls(location_id,receiving_position_id,current_transfer_id)=0)
        AND (current_transfer_id IS NULL OR (status='RESERVED' AND location_id IS NOT NULL)
             OR status='IN_TRANSIT' OR (receiving_position_id IS NOT NULL AND status IN ('IN_STOCK','DAMAGED','BLOCKED','QUARANTINE'))));

-- Le document de réception initial demeure immuable après un transfert.
-- L'arrivée sur le nouveau site est régie par son propre bon et son quai.
CREATE OR REPLACE FUNCTION public.check_receipt_arrival() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog AS $$
BEGIN
    IF TG_OP='UPDATE' AND NEW.receipt_id IS DISTINCT FROM OLD.receipt_id THEN
        RAISE EXCEPTION 'Document de réception immuable' USING ERRCODE='23514';
    END IF;
    IF NEW.receiving_position_id IS NULL OR
       (TG_OP='UPDATE' AND OLD.receiving_position_id IS NOT DISTINCT FROM NEW.receiving_position_id) THEN
        RETURN NEW;
    END IF;
    IF NEW.receipt_state IN ('WAITING_CHECK','READY_FOR_PUTAWAY') THEN
        PERFORM 1 FROM public.receipts r JOIN public.receiving_positions q ON q.site_id=r.site_id
        WHERE r.id=NEW.receipt_id AND r.status='OPEN' AND q.id=NEW.receiving_position_id
          AND q.kind='RECEIVING_DOCK' AND q.status='AVAILABLE' FOR UPDATE OF r,q;
        IF NOT FOUND OR (SELECT count(*) FROM public.pallets WHERE receipt_id=NEW.receipt_id)>=500 THEN
            RAISE EXCEPTION 'Arrivée au quai incompatible' USING ERRCODE='23514';
        END IF;
    ELSIF NEW.current_transfer_id IS NOT NULL THEN
        PERFORM 1 FROM public.stock_transfers t JOIN public.receiving_positions q ON q.site_id=t.destination_site_id
        JOIN public.stock_transfer_pallets i ON i.transfer_id=t.id AND i.pallet_id=NEW.id
        WHERE t.id=NEW.current_transfer_id AND q.id=NEW.receiving_position_id AND q.kind='TRANSFER_DOCK'
          AND q.status='AVAILABLE' AND i.state IN ('IN_TRANSIT','MISSING') FOR UPDATE OF q;
        IF NOT FOUND THEN RAISE EXCEPTION 'Destination de transfert invalide' USING ERRCODE='23514'; END IF;
    ELSIF NOT EXISTS(SELECT FROM public.receiving_positions WHERE id=NEW.receiving_position_id
        AND kind='SHIPPING_DOCK' AND status='AVAILABLE' AND reserved_for_id=NEW.id FOR UPDATE) THEN
        RAISE EXCEPTION 'Expédition sans quai attribué' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END;
$$;

-- Le départ libère la source sans inventer d'adresse dans le camion. Le
-- constat d'un retard n'est ni une suppression ni une seconde expédition.
ALTER TABLE public.movements ADD COLUMN transfer_id bigint REFERENCES public.stock_transfers(id);
ALTER TABLE public.movements DROP CONSTRAINT valid_movement_endpoints,
    ADD CONSTRAINT valid_movement_endpoints CHECK (
        (kind='CREATE' AND num_nonnulls(from_id,from_position_id)=0 AND num_nonnulls(to_id,to_position_id)=1)
        OR (kind='MOVE' AND num_nonnulls(from_id,from_position_id)=1 AND to_id IS NOT NULL
            AND to_position_id IS NULL AND from_id IS DISTINCT FROM to_id)
        OR (kind='CORRECTION' AND from_id IS NULL AND to_id IS NULL AND from_position_id IS NOT NULL
            AND to_position_id IS NOT NULL AND from_position_id=to_position_id)
        OR (kind='CORRECTION' AND from_id IS NOT NULL AND to_id IS NOT NULL AND from_id=to_id
            AND num_nonnulls(from_position_id,to_position_id)=0)
        OR (kind IN ('MISSING','ARCHIVE') AND from_id IS NOT NULL AND num_nonnulls(from_position_id,to_id,to_position_id)=0)
        OR (kind IN ('RESERVE','RELEASE') AND from_id IS NOT NULL AND to_id IS NOT NULL
            AND from_id=to_id AND num_nonnulls(from_position_id,to_position_id)=0)
        OR (kind='TRANSFER_DISPATCH' AND transfer_id IS NOT NULL AND from_id IS NOT NULL
            AND num_nonnulls(from_position_id,to_id,to_position_id)=0)
        OR (kind='TRANSFER_RECEIVE' AND transfer_id IS NOT NULL AND to_position_id IS NOT NULL
            AND num_nonnulls(from_position_id,from_id,to_id)=0)
        OR (kind='TRANSFER_MISSING' AND transfer_id IS NOT NULL AND num_nonnulls(from_id,from_position_id,to_id,to_position_id)=0)
    );
