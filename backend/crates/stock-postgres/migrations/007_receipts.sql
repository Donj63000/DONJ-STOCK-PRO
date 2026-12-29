-- Un document identifie les arrivées d'un site. Je conserve aussi une identité
-- UUID pour relier chaque document à l'audit commun des deux serveurs.
CREATE SEQUENCE public.receipt_code_seq MAXVALUE 999999;
CREATE TABLE public.receipts (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    public_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
    code text NOT NULL UNIQUE CHECK(code ~ '^RCPT-[0-9]{4}-[0-9]{6}$'),
    site_id uuid NOT NULL REFERENCES public.sites(id),
    external_reference text CHECK(length(btrim(external_reference)) BETWEEN 1 AND 120),
    source_system text NOT NULL CHECK(length(btrim(source_system)) BETWEEN 1 AND 60),
    status text NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','CLOSED')),
    version integer NOT NULL DEFAULT 1 CHECK(version>0),
    created_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid NOT NULL REFERENCES public.accounts(id)
);
CREATE INDEX receipts_site_page ON public.receipts(site_id,id DESC);

-- Chaque position est une place réelle. Seul un sol expressément déclaré
-- accepte l'absence de limite de masse. L'occupation est déduite des palettes.
CREATE TABLE public.receiving_positions (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    public_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
    code text NOT NULL UNIQUE CHECK(code ~ '^POS-[A-Z0-9]{1,32}-[A-Z0-9]{1,32}-[A-Z][A-Z0-9]{0,11}$'),
    site_id uuid NOT NULL,
    zone_id uuid NOT NULL,
    FOREIGN KEY (site_id,zone_id) REFERENCES public.zones(site_id,id),
    label text NOT NULL CHECK(length(btrim(label)) BETWEEN 3 AND 120),
    status text NOT NULL DEFAULT 'AVAILABLE'
        CHECK(status IN ('AVAILABLE','BLOCKED','MAINTENANCE','DISABLED','RESERVED')),
    version integer NOT NULL DEFAULT 1 CHECK(version>0),
    ground boolean NOT NULL,
    limit_g bigint CHECK(limit_g BETWEEN 1 AND 999999999999),
    height_mm integer CHECK(height_mm BETWEEN 1 AND 100000),
    CHECK(ground OR limit_g IS NOT NULL)
);
CREATE INDEX receiving_positions_site ON public.receiving_positions(site_id,code);

-- Une palette de quai garde son document après rangement et n'occupe jamais
-- simultanément un emplacement de rack. L'unicité interdit deux arrivées au même point.
ALTER TABLE public.pallets
    ADD COLUMN receipt_id bigint REFERENCES public.receipts(id),
    ADD COLUMN receiving_position_id bigint UNIQUE REFERENCES public.receiving_positions(id),
    ADD COLUMN receipt_state text NOT NULL DEFAULT 'NONE'
        CHECK(receipt_state IN ('NONE','WAITING_CHECK','READY_FOR_PUTAWAY','PUTAWAY')),
    ADD CHECK((receipt_id IS NULL)=(receipt_state='NONE')),
    ADD CHECK((receiving_position_id IS NOT NULL)=(receipt_state IN ('WAITING_CHECK','READY_FOR_PUTAWAY'))),
    ADD CHECK(receiving_position_id IS NULL OR location_id IS NULL);
CREATE INDEX receipt_contents ON public.pallets(receipt_id,physical_id) WHERE receipt_id IS NOT NULL;

-- Le déclencheur s'applique aussi aux écritures directes. Une clôture interdit
-- les nouvelles arrivées, mais laisse les mesures et le rangement possibles.
CREATE FUNCTION public.check_receipt_arrival() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog AS $$
BEGIN
    IF TG_OP='UPDATE' AND NEW.receipt_id IS DISTINCT FROM OLD.receipt_id THEN
        RAISE EXCEPTION 'Document de réception immuable' USING ERRCODE='23514';
    END IF;
    IF NEW.receiving_position_id IS NOT NULL AND
       (TG_OP='INSERT' OR OLD.receiving_position_id IS DISTINCT FROM NEW.receiving_position_id) THEN
        PERFORM 1 FROM public.receipts r JOIN public.receiving_positions q ON q.site_id=r.site_id
        WHERE r.id=NEW.receipt_id AND r.status='OPEN' AND q.id=NEW.receiving_position_id
          AND q.status='AVAILABLE' FOR UPDATE OF r,q;
        IF NOT FOUND OR (SELECT count(*) FROM public.pallets WHERE receipt_id=NEW.receipt_id)>=500 THEN
            RAISE EXCEPTION 'Arrivée au quai incompatible' USING ERRCODE='23514';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER validate_arrival BEFORE INSERT OR UPDATE OF receipt_id,receiving_position_id ON public.pallets
FOR EACH ROW EXECUTE FUNCTION public.check_receipt_arrival();

-- Les intentions réussies sont immuables. Après une coupure, la réponse a la
-- même version que lors du commit initial et ne peut pas être écrasée.
CREATE TABLE public.receipt_actions (
    intention uuid PRIMARY KEY,
    actor_id uuid NOT NULL REFERENCES public.accounts(id),
    receipt_id bigint NOT NULL REFERENCES public.receipts(id),
    request jsonb NOT NULL CHECK(jsonb_typeof(request)='object'),
    result jsonb NOT NULL CHECK(jsonb_typeof(result)='object'),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER receipt_actions_preserved BEFORE UPDATE OR DELETE OR TRUNCATE ON public.receipt_actions
FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_history_change();
