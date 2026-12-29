-- Chaque base contient une seule entreprise. Je conserve chaque version des
-- règles et la décision détaillée qui explique le chargement d'une palette.
CREATE TABLE public.outbound_policies(
    version integer PRIMARY KEY CHECK(version>0),
    surplus text NOT NULL CHECK(surplus IN ('FORBID','TOLERANCE','MANAGER')),
    unrequested text NOT NULL CHECK(unrequested IN ('FORBID','MANAGER')),
    tolerances jsonb NOT NULL CHECK(jsonb_typeof(tolerances)='array'),
    actor_id uuid NOT NULL REFERENCES public.accounts(id),
    reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 3 AND 240),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE public.outbound_orders(
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    public_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
    code text NOT NULL UNIQUE,
    site_id uuid NOT NULL REFERENCES public.sites(id),
    destination text NOT NULL CHECK(length(btrim(destination)) BETWEEN 3 AND 240),
    external_reference text CHECK(length(btrim(external_reference)) BETWEEN 1 AND 120),
    source_system text NOT NULL CHECK(length(btrim(source_system)) BETWEEN 1 AND 60),
    requested_departure_at timestamptz,
    reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 3 AND 240),
    created_by uuid NOT NULL REFERENCES public.accounts(id),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    status text NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','PARTIALLY_SHIPPED','CLOSED','CANCELLED')),
    version integer NOT NULL DEFAULT 1 CHECK(version>0),
    approval jsonb CHECK(jsonb_typeof(approval)='object'),
    UNIQUE(site_id,source_system,external_reference)
);
CREATE INDEX orders_by_site ON public.outbound_orders(site_id,id DESC);
CREATE TABLE public.outbound_lines(
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id bigint NOT NULL REFERENCES public.outbound_orders(id),
    product_id uuid NOT NULL REFERENCES public.products(id),
    unit_id uuid NOT NULL REFERENCES public.quantity_units(id),
    quantity_milli bigint NOT NULL CHECK(quantity_milli BETWEEN 1 AND 999999999999),
    UNIQUE(order_id,product_id)
);
CREATE TABLE public.outbound_allocations(
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id bigint NOT NULL REFERENCES public.outbound_orders(id),
    pallet_id uuid NOT NULL REFERENCES public.pallets(id),
    position_id bigint NOT NULL REFERENCES public.receiving_positions(id),
    product_id uuid NOT NULL REFERENCES public.products(id),
    mission_id bigint UNIQUE REFERENCES public.stock_missions(id),
    created_by uuid NOT NULL REFERENCES public.accounts(id),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    state text NOT NULL DEFAULT 'ALLOCATED' CHECK(state IN ('ALLOCATED','PREPARED','LOADED','SHIPPED','RELEASED')),
    CHECK(state IN ('ALLOCATED','RELEASED') OR mission_id IS NOT NULL),
    items jsonb NOT NULL CHECK(jsonb_typeof(items)='array' AND jsonb_array_length(items)>0),
    version integer NOT NULL DEFAULT 1 CHECK(version>0),
    UNIQUE(order_id,id,position_id),
    FOREIGN KEY(order_id,product_id) REFERENCES public.outbound_lines(order_id,product_id)
);
-- Les réservations sont exclusives entre commandes jusque sur le quai.
CREATE UNIQUE INDEX one_order_per_pallet ON public.outbound_allocations(pallet_id) WHERE state NOT IN('SHIPPED','RELEASED');
CREATE UNIQUE INDEX one_order_per_dock ON public.outbound_allocations(position_id) WHERE state NOT IN('SHIPPED','RELEASED');
ALTER TABLE public.stock_missions ADD FOREIGN KEY(order_id,allocation_id,position_id)
    REFERENCES public.outbound_allocations(order_id,id,position_id);
-- Le chargement conserve le quai, le départ seul le libère.
DO $$
DECLARE prior text;
BEGIN
    SELECT pg_catalog.pg_get_expr(conbin,conrelid) INTO STRICT prior FROM pg_catalog.pg_constraint
      WHERE conrelid='public.movements'::regclass AND conname='valid_movement_endpoints' AND contype='c';
    ALTER TABLE public.movements DROP CONSTRAINT valid_movement_endpoints;
    EXECUTE format('ALTER TABLE public.movements ADD CONSTRAINT valid_movement_endpoints CHECK ((%s)
      OR (kind=''LOAD'' AND from_position_id IS NOT NULL AND to_position_id IS NOT NULL
          AND from_position_id=to_position_id AND num_nonnulls(from_id,to_id,transfer_id)=0)
      OR (kind=''SHIP'' AND from_position_id IS NOT NULL AND num_nonnulls(from_id,to_id,to_position_id,transfer_id)=0))',prior);
END;
$$;
