-- Chaque logiciel dispose d'un acteur stable sans mot de passe, invitation
-- ni session. Une rotation conserve son historique et ses clés de rejeu.
ALTER TABLE public.accounts DROP CONSTRAINT accounts_check,
    ADD COLUMN technical boolean NOT NULL DEFAULT false,
    ADD CONSTRAINT separate_accounts CHECK (
      (NOT technical AND (NOT active OR password_hash IS NOT NULL))
      OR (technical AND password_hash IS NULL AND roles=ARRAY['STOCK_MANAGER'])
    );
CREATE FUNCTION public.no_technical_login() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    IF EXISTS(SELECT FROM public.accounts WHERE id=NEW.account_id AND technical) THEN
        RAISE EXCEPTION 'Ce compte est réservé aux échanges.' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER human_session BEFORE INSERT OR UPDATE OF account_id ON public.sessions
    FOR EACH ROW EXECUTE FUNCTION public.no_technical_login();
CREATE TRIGGER human_invitation BEFORE INSERT OR UPDATE OF account_id ON public.access_links
    FOR EACH ROW EXECUTE FUNCTION public.no_technical_login();

-- Les compteurs du client survivent à la rotation de clé et au redémarrage.
-- Je les remets à zéro au changement de minute et de jour UTC uniquement.
CREATE TABLE public.integration_clients (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 120),
    actor_id uuid NOT NULL UNIQUE REFERENCES public.accounts(id),
    status text NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','SUSPENDED','ARCHIVED')),
    allowed_ips cidr[] NOT NULL DEFAULT '{}',
    minute_limit integer NOT NULL CHECK(minute_limit BETWEEN 60 AND 10000),
    daily_quota integer NOT NULL CHECK(daily_quota BETWEEN 1 AND 10000000),
    usage_minute timestamptz,
    minute_count integer NOT NULL DEFAULT 0 CHECK(minute_count BETWEEN 0 AND minute_limit),
    usage_day date,
    daily_count integer NOT NULL DEFAULT 0 CHECK(daily_count BETWEEN 0 AND daily_quota),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX integration_client_name ON public.integration_clients(lower(name));
CREATE TABLE public.integration_keys (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    client_id bigint NOT NULL REFERENCES public.integration_clients(id),
    name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 120),
    key_prefix text NOT NULL UNIQUE CHECK(key_prefix ~ '^[A-Za-z0-9_-]{12}$'),
    key_hash bytea NOT NULL CHECK(octet_length(key_hash)=32),
    scopes text[] NOT NULL CHECK(cardinality(scopes) BETWEEN 1 AND 5 AND
       scopes <@ ARRAY['health:read','stock:read','stock:write','stock:correct','sync:read']),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz NOT NULL CHECK(expires_at>created_at),
    revoked_at timestamptz,
    revoked_by uuid REFERENCES public.accounts(id),
    CHECK((revoked_at IS NULL)=(revoked_by IS NULL)),
    UNIQUE(client_id,id)
);
CREATE UNIQUE INDEX one_active_key ON public.integration_keys(client_id) WHERE revoked_at IS NULL;

-- Toute opération technique revalide l'identité et la clé dans la transaction
-- de stock. La rotation et la révocation attendent la fin de cette opération.
-- Le réglage est local à la transaction et ne survit pas au retour au pool.
CREATE FUNCTION public.bind_integration(actor uuid, key_id bigint) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE client bigint;
BEGIN
    SELECT c.id INTO client FROM public.integration_clients c
        JOIN public.integration_keys k ON k.client_id=c.id
        JOIN public.accounts a ON a.id=c.actor_id
        WHERE c.actor_id=actor AND k.id=key_id AND c.status='ACTIVE' AND a.active AND a.technical
            AND k.revoked_at IS NULL AND k.expires_at>clock_timestamp() FOR SHARE OF c,k,a;
    IF NOT FOUND THEN RETURN false; END IF;
    PERFORM set_config('donj.integration_actor',actor::text,true);
    PERFORM set_config('donj.integration_client',client::text,true);
    PERFORM set_config('donj.integration_key',key_id::text,true);
    RETURN true;
END;
$$;
ALTER TABLE public.audit_events
    ADD COLUMN integration_client_id bigint,
    ADD COLUMN integration_key_id bigint,
    ADD FOREIGN KEY (integration_client_id,integration_key_id)
        REFERENCES public.integration_keys(client_id,id) MATCH FULL;
ALTER TABLE public.movements
    ADD COLUMN integration_client_id bigint,
    ADD COLUMN integration_key_id bigint,
    ADD FOREIGN KEY (integration_client_id,integration_key_id)
        REFERENCES public.integration_keys(client_id,id) MATCH FULL;

-- Le formulaire ne choisit jamais l'origine. Une opération humaine conserve
-- deux valeurs nulles et aucun ancien mouvement n'est réattribué.
CREATE FUNCTION public.stamp_integration() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    IF NEW.integration_client_id IS NOT NULL OR NEW.integration_key_id IS NOT NULL
       OR NEW.actor_id<>nullif(current_setting('donj.integration_actor',true),'')::uuid THEN
        RAISE EXCEPTION 'Origine incohérente' USING ERRCODE='23514';
    END IF;
    NEW.integration_client_id:=nullif(current_setting('donj.integration_client',true),'')::bigint;
    NEW.integration_key_id:=nullif(current_setting('donj.integration_key',true),'')::bigint;
    RETURN NEW;
END;
$$;
CREATE TRIGGER integration_on_audit BEFORE INSERT ON public.audit_events
    FOR EACH ROW EXECUTE FUNCTION public.stamp_integration();
CREATE TRIGGER integration_on_movement BEFORE INSERT ON public.movements
    FOR EACH ROW EXECUTE FUNCTION public.stamp_integration();

-- Un numéro obtenu avant le commit n'est pas un curseur. Je place les
-- événements dans une file atomique. Seul un lecteur peut les publier
-- une fois qu'ils sont visibles, sans bloquer les déplacements du dépôt.
CREATE TABLE public.integration_feed(
    pending_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kind text NOT NULL CHECK(kind IN ('MOVEMENT','AUDIT')),
    source_id uuid NOT NULL,
    event_type text NOT NULL,
    published_id bigint UNIQUE CHECK(published_id>0),
    UNIQUE(kind,source_id)
);
CREATE INDEX integration_pending ON public.integration_feed(pending_id) WHERE published_id IS NULL;
CREATE INDEX integration_filter ON public.integration_feed(kind,event_type,published_id);

-- Je ne publie que les événements de stock. Les comptes, les secrets,
-- la politique d'accès et les opérations d'administration restent privés.
CREATE FUNCTION public.integration_stock_event(kind text) RETURNS boolean
LANGUAGE SQL IMMUTABLE PARALLEL SAFE SET search_path=pg_catalog AS $$
    SELECT kind IN ('CREATE','MOVE','PUTAWAY','RACK_CREATED','RACK_LOCATION_UPDATED','RACK_UPDATED','RACK_ARCHIVED','RACK_RESTORED','RACK_LOCATION_ARCHIVE_RESOLVED',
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
           'BATCH_QUALITY_CHANGED','INVENTORY_OBSERVED','INVENTORY_RECOUNT','ANOMALY_REPORTED','ANOMALY_DECIDED')
$$;
CREATE FUNCTION public.enqueue_integration() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
    IF TG_TABLE_NAME='movements' THEN
        INSERT INTO public.integration_feed(kind,source_id,event_type)
            SELECT 'MOVEMENT',id,kind FROM events;
    ELSE
        INSERT INTO public.integration_feed(kind,source_id,event_type)
            SELECT 'AUDIT',event_id,operation FROM events
            WHERE public.integration_stock_event(operation);
    END IF;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.enqueue_integration() FROM PUBLIC;
CREATE TRIGGER integration_movements AFTER INSERT ON public.movements REFERENCING NEW TABLE AS events
    FOR EACH STATEMENT EXECUTE FUNCTION public.enqueue_integration();
CREATE TRIGGER integration_audits AFTER INSERT ON public.audit_events REFERENCING NEW TABLE AS events
    FOR EACH STATEMENT EXECUTE FUNCTION public.enqueue_integration();
-- Les mouvements d'une base déjà initialisée restent disponibles au premier rattrapage.
INSERT INTO public.integration_feed(kind,source_id,event_type)
    SELECT 'MOVEMENT',id,kind FROM public.movements ORDER BY happened_at,id;
INSERT INTO public.integration_feed(kind,source_id,event_type)
    SELECT 'AUDIT',event_id,operation FROM public.audit_events
    WHERE public.integration_stock_event(operation)
    ORDER BY happened_at,event_id;
