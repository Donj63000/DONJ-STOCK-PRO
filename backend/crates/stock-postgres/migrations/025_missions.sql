-- La mission réserve une case en accès libre, la travée en accès profond.
-- Une palette dégagée reste identifiée sans inventer d'emplacement physique.
-- Les affectations de commande sont raccordées à la migration suivante.
CREATE TABLE public.stock_missions (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    public_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
    code text NOT NULL UNIQUE,
    created_by uuid NOT NULL REFERENCES public.accounts(id),
    operator_id uuid REFERENCES public.accounts(id),
    site_id uuid NOT NULL REFERENCES public.sites(id),
    version integer NOT NULL DEFAULT 1 CHECK(version>0),
    status text NOT NULL DEFAULT 'READY' CHECK(status IN ('READY','IN_PROGRESS','WAITING_RESTACK','CLOSED','ABORTED','NEEDS_RECOUNT')),
    order_id bigint,
    allocation_id bigint,
    position_id bigint REFERENCES public.receiving_positions(id),
    CHECK(num_nonnulls(order_id,allocation_id,position_id) IN (0,3)),
    proposal_id uuid UNIQUE REFERENCES public.exit_proposals(id),
    CHECK((proposal_id IS NULL)=(order_id IS NOT NULL)),
    request jsonb NOT NULL,
    plan jsonb NOT NULL,
    reason text,
    rejected text[] NOT NULL DEFAULT '{}',
    stop_reason text,
    stopped_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '30 minutes'
);
CREATE INDEX missions_by_status ON public.stock_missions(status,id DESC);
CREATE INDEX mission_ready_until ON public.stock_missions(expires_at) WHERE status='READY';
CREATE UNIQUE INDEX one_pending_preparation ON public.stock_missions(allocation_id) WHERE status<>'ABORTED';

CREATE TABLE public.stock_mission_items(
    mission_id bigint NOT NULL REFERENCES public.stock_missions(id),
    pallet_id uuid NOT NULL REFERENCES public.pallets(id),
    initial_location_id uuid NOT NULL REFERENCES public.locations(id),
    initial_code text NOT NULL,
    initial_status text NOT NULL,
    rack_id bigint NOT NULL REFERENCES public.racks(id),
    rack_label text NOT NULL,
    level_no smallint NOT NULL,
    depth_no smallint NOT NULL,
    exclusive boolean NOT NULL,
    role text NOT NULL CHECK(role IN ('TARGET','BLOCKER')),
    state text NOT NULL DEFAULT 'PENDING',
    CHECK(state='PENDING' OR (role='TARGET' AND state IN ('SHIPPED','PREPARED'))
            OR (role='BLOCKER' AND state IN ('REMOVED','RESTACKED'))),
    PRIMARY KEY(mission_id,pallet_id),
    UNIQUE(mission_id,initial_location_id)
);
CREATE INDEX mission_items_by_slot ON public.stock_mission_items(initial_location_id);
CREATE INDEX mission_items_by_rack ON public.stock_mission_items(rack_id);
CREATE INDEX mission_items_by_pallet ON public.stock_mission_items(pallet_id);
ALTER TABLE public.stock_anomalies ADD FOREIGN KEY (mission_code) REFERENCES public.stock_missions(code);

-- Le délai cesse de s'appliquer dès qu'une mission a démarré. Un arrêt
-- ou un recomptage ne libère jamais une palette retirée à remettre en place.
-- La seule exception est l'action courante de la mission autorisée sous verrou.
CREATE FUNCTION public.mission_reserved(rack bigint,slot uuid,pallet uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
    SELECT EXISTS(
        SELECT FROM public.stock_mission_items i JOIN public.stock_missions m ON m.id=i.mission_id
        WHERE (i.pallet_id=$3 OR i.initial_location_id=$2 OR (i.rack_id=$1 AND (i.exclusive OR $2 IS NULL)))
          AND m.status NOT IN ('CLOSED','ABORTED')
          AND (m.status<>'READY' OR m.expires_at>statement_timestamp())
          AND m.id IS DISTINCT FROM nullif(current_setting('donj.current_mission',true),'')::bigint
    )
$$;

-- Même un second chemin d'écriture (inventaire, import, transfert ou éditeur)
-- respecte les ressources réservées. Les actions normales verrouillent d'abord
-- les palettes et racks. La vérification SQL sert de dernier filet.
CREATE FUNCTION public.guard_mission() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE conflict boolean;
BEGIN
    IF TG_TABLE_NAME='pallets' THEN
        conflict := public.mission_reserved((SELECT rack_id FROM public.locations WHERE id=NEW.location_id),NEW.location_id,NEW.id);
        IF TG_OP='UPDATE' AND NEW.location_id IS DISTINCT FROM OLD.location_id THEN
            conflict := conflict OR public.mission_reserved((SELECT rack_id FROM public.locations WHERE id=OLD.location_id),OLD.location_id,OLD.id);
        END IF;
    ELSIF TG_TABLE_NAME='racks' THEN
        conflict := public.mission_reserved(OLD.id,NULL,NULL);
    ELSIF TG_TABLE_NAME='locations' THEN
        conflict := public.mission_reserved(OLD.rack_id,OLD.id,NULL);
    ELSE
        conflict := public.mission_reserved(NULL,NULL,NEW.pallet_id);
    END IF;
    IF conflict THEN RAISE EXCEPTION 'Une mission réserve cette ressource.' USING ERRCODE='P5501'; END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER reserve_pallet BEFORE INSERT OR UPDATE ON public.pallets
    FOR EACH ROW EXECUTE FUNCTION public.guard_mission();
CREATE TRIGGER reserve_stock_line BEFORE INSERT OR UPDATE ON public.pallet_lines
    FOR EACH ROW EXECUTE FUNCTION public.guard_mission();
CREATE TRIGGER reserve_slot BEFORE UPDATE ON public.locations
    FOR EACH ROW EXECUTE FUNCTION public.guard_mission();
CREATE TRIGGER reserve_rack BEFORE UPDATE ON public.racks
    FOR EACH ROW EXECUTE FUNCTION public.guard_mission();

-- Je conserve les règles installées par les migrations précédentes. PICK
-- représente soit une mise au quai, soit le retrait temporaire d'un obstacle.
DO $$
DECLARE prior text;
BEGIN
    SELECT pg_catalog.pg_get_expr(conbin,conrelid) INTO STRICT prior FROM pg_catalog.pg_constraint
      WHERE conrelid='public.movements'::regclass AND conname='valid_movement_endpoints' AND contype='c';
    ALTER TABLE public.movements DROP CONSTRAINT valid_movement_endpoints;
    EXECUTE format('ALTER TABLE public.movements ADD CONSTRAINT valid_movement_endpoints CHECK ((%s)
      OR (kind=''PICK'' AND from_id IS NOT NULL AND num_nonnulls(from_position_id,to_id,transfer_id)=0)
      OR (kind=''RESTACK'' AND to_id IS NOT NULL AND num_nonnulls(from_position_id,to_position_id,from_id,transfer_id)=0)
      OR (kind=''SHIP'' AND from_id IS NOT NULL AND num_nonnulls(from_position_id,to_id,to_position_id,transfer_id)=0))',prior);
END;
$$;
