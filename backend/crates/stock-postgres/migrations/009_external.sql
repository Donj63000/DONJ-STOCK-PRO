-- Un identifiant externe ne prouve rien tant qu'un responsable n'a pas choisi
-- sa cible. Aucune ancienne référence, palette ou donnée d'essai n'est importée.
-- Je contrôle la clé GS1 même en cas d'écriture directe dans PostgreSQL.
CREATE FUNCTION public.external_gs1_valid(value text) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path=pg_catalog AS $$
    SELECT CASE WHEN value ~ '^([0-9]{14}|[0-9]{18})$' THEN
      (SELECT sum((ascii(substr(value,i,1))-48) *
                  CASE WHEN (length(value)-i)%2=0 THEN 1 ELSE 3 END)%10=0
         FROM generate_series(1,length(value)) AS n(i))
      ELSE false END
$$;

-- Une seule clé étrangère identifie la cible. Je fige en plus son libellé
-- d'origine pour distinguer un rejeu d'une nouvelle intention après renommage.
CREATE TABLE public.external_code_aliases (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    intention_id uuid UNIQUE NOT NULL CHECK (intention_id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab]'),
    code_kind text NOT NULL CHECK (code_kind IN ('ALIAS','GS1_SSCC','GS1_GTIN')),
    code text NOT NULL CHECK (length(code) BETWEEN 1 AND 80),
    site_id uuid REFERENCES public.sites(id),
    target_kind text NOT NULL CHECK (target_kind IN ('PALLET','LOCATION','RACK','PRODUCT')),
    target_code text NOT NULL CHECK (length(btrim(target_code)) BETWEEN 1 AND 120 AND target_code !~ '[[:cntrl:]]'),
    pallet_id uuid REFERENCES public.pallets(id),
    location_id uuid REFERENCES public.locations(id),
    rack_id uuid REFERENCES public.racks(public_id),
    product_id uuid REFERENCES public.products(id),
    created_by uuid NOT NULL REFERENCES public.accounts(id),
    reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 500 AND reason !~ '[[:cntrl:]]'),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    archived_at timestamptz,
    archived_by uuid REFERENCES public.accounts(id),
    archive_reason text,
    CHECK ((target_kind='PALLET')=(pallet_id IS NOT NULL)
       AND (target_kind='LOCATION')=(location_id IS NOT NULL)
       AND (target_kind='RACK')=(rack_id IS NOT NULL)
       AND (target_kind='PRODUCT')=(product_id IS NOT NULL)),
    CHECK ((code_kind='GS1_SSCC' AND target_kind='PALLET' AND length(code)=18 AND public.external_gs1_valid(code))
        OR (code_kind='GS1_GTIN' AND target_kind='PRODUCT' AND length(code)=14 AND public.external_gs1_valid(code))
        OR (code_kind='ALIAS' AND code ~ '^[A-Z0-9][A-Z0-9_.:-]*$' AND position('..' IN code)=0
            AND code !~ '^(PAL-|POS-|PALLET:|RACK:|LOCATION:|EMPLACEMENT:|LOC:|PAL:|SSCC:|GTIN:|DATA:|JAVASCRIPT:|0[01][0-9])'
            AND code !~ '^([0-9]{14}|[0-9]{18})$'
            AND code !~ '^[A-Z0-9]{1,32}-[A-Z0-9]{1,32}-[A-Z0-9]{1,12}-[0-9]{2}(-N[0-9]+-P[0-9]+)?$')),
    CHECK ((archived_at IS NULL AND archived_by IS NULL AND archive_reason IS NULL)
        OR (archived_at IS NOT NULL AND archived_at>=created_at AND archived_by IS NOT NULL
            AND archive_reason IS NOT NULL AND length(btrim(archive_reason)) BETWEEN 3 AND 500
            AND archive_reason !~ '[[:cntrl:]]'))
);

-- Un site absent désigne l'installation entière. Deux associations de types ou
-- de sites différents sont possibles et le scan doit alors signaler l'ambiguïté.
CREATE UNIQUE INDEX external_code_active ON public.external_code_aliases(code_kind,code,site_id,target_kind)
    NULLS NOT DISTINCT WHERE archived_at IS NULL;
CREATE INDEX external_code_history ON public.external_code_aliases(created_at DESC,id DESC);

-- Après insertion, seule la première révocation motivée est autorisée.
-- Un code réattribué reçoit une nouvelle ligne et garde ses traces antérieures.
CREATE FUNCTION public.protect_external_code() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    IF TG_OP='INSERT' THEN
        IF NEW.archived_at IS NOT NULL OR NOT (
            EXISTS(SELECT FROM public.pallets WHERE id=NEW.pallet_id AND code=NEW.target_code)
         OR EXISTS(SELECT FROM public.locations WHERE id=NEW.location_id AND code=NEW.target_code)
         OR EXISTS(SELECT FROM public.racks WHERE public_id=NEW.rack_id AND code=NEW.target_code)
         OR EXISTS(SELECT FROM public.products WHERE id=NEW.product_id AND reference=NEW.target_code AND archived_at IS NULL)
        ) THEN
            RAISE EXCEPTION 'Association sans cible active' USING ERRCODE='23514';
        END IF;
    ELSIF OLD.archived_at IS NOT NULL OR NEW.archived_at IS NULL OR
        (NEW.id,NEW.intention_id,NEW.code_kind,NEW.code,NEW.site_id,NEW.target_kind,NEW.target_code,
        NEW.pallet_id,NEW.location_id,NEW.rack_id,NEW.product_id,NEW.created_by,NEW.reason,NEW.created_at)
        IS DISTINCT FROM
        (OLD.id,OLD.intention_id,OLD.code_kind,OLD.code,OLD.site_id,OLD.target_kind,OLD.target_code,
        OLD.pallet_id,OLD.location_id,OLD.rack_id,OLD.product_id,OLD.created_by,OLD.reason,OLD.created_at) THEN
        RAISE EXCEPTION 'Association immuable' USING ERRCODE='23000';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER external_guard BEFORE INSERT OR UPDATE ON public.external_code_aliases
FOR EACH ROW EXECUTE FUNCTION public.protect_external_code();
CREATE TRIGGER external_history BEFORE DELETE OR TRUNCATE ON public.external_code_aliases
FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_history_change();
