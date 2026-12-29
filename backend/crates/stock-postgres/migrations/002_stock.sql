-- Aucun client, site ou secteur n'est prédéfini. La première version protège
-- deux administrateurs qui se présenteraient ensemble devant la page vierge.
CREATE TABLE public.company_settings (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    version integer NOT NULL DEFAULT 0 CHECK(version>=0),
    company_name text CHECK(length(btrim(company_name)) BETWEEN 1 AND 160)
);
INSERT INTO public.company_settings DEFAULT VALUES;
CREATE TABLE public.sites (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code text NOT NULL UNIQUE CHECK(code ~ '^[A-Z0-9]{1,32}$'),
    name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 160)
);
CREATE TABLE public.zones (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    ordinal bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
    UNIQUE(id, ordinal),
    site_id uuid NOT NULL REFERENCES public.sites(id),
    code text NOT NULL CHECK(code ~ '^[A-Z0-9]{1,32}$'),
    name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 160),
    UNIQUE(site_id,code), UNIQUE(site_id,id)
);
-- Les premiers numéros restent disponibles pour les étiquettes du jeu d’essai.
CREATE SEQUENCE public.pallet_code_seq START 100 MAXVALUE 999999 NO CYCLE;

-- Les noms et les identifiants sont propres à cette entreprise. Aucune valeur métier
-- n’est créée par cette migration. Les contraintes conservent le sens des quantités.
CREATE TABLE public.quantity_units (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    label text NOT NULL UNIQUE CHECK(length(btrim(label)) BETWEEN 1 AND 64),
    UNIQUE (id,label)
);
CREATE TABLE public.products (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    reference text NOT NULL UNIQUE CHECK(length(btrim(reference)) BETWEEN 1 AND 80),
    name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 180),
    unit_id uuid NOT NULL REFERENCES public.quantity_units(id),
    UNIQUE (reference,unit_id)
);
CREATE TABLE public.pallet_supports (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    height_mm integer CHECK(height_mm BETWEEN 1 AND 100000),
    label text NOT NULL UNIQUE CHECK(length(btrim(label)) BETWEEN 1 AND 100),
    width_mm integer NOT NULL CHECK(width_mm BETWEEN 1 AND 100000),
    depth_mm integer NOT NULL CHECK(depth_mm BETWEEN 1 AND 100000),
    UNIQUE (id,width_mm,depth_mm)
);

-- Chaque travée est propre à un site. Je conserve séparément la capacité totale
-- et celles de chaque position pour arbitrer deux admissions simultanées.
CREATE TABLE public.racks (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    public_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
    created_at timestamptz NOT NULL DEFAULT now(),
    geometry_defaults jsonb,
    attestation_source text,
    attested_by uuid REFERENCES public.accounts(id),
    x_span int8range NOT NULL, y_span int8range NOT NULL, z_span int8range NOT NULL,
    CHECK(NOT (isempty(x_span) OR isempty(y_span) OR isempty(z_span))),
    site_id uuid NOT NULL,
    zone_id uuid NOT NULL,
    zone_ordinal bigint NOT NULL,
    FOREIGN KEY(zone_id,zone_ordinal) REFERENCES public.zones(id,ordinal),
    FOREIGN KEY(site_id,zone_id) REFERENCES public.zones(site_id,id),
    code text NOT NULL UNIQUE,
    mode text NOT NULL CHECK (mode IN ('FREE','SINGLE_SIDE_LIFO')),
    levels smallint NOT NULL CHECK (levels BETWEEN 1 AND 20),
    depths smallint NOT NULL CHECK (depths BETWEEN 1 AND 30),
    available boolean NOT NULL DEFAULT false,
    attested boolean NOT NULL DEFAULT false,
    ground boolean NOT NULL DEFAULT false,
    limit_g bigint CHECK (limit_g BETWEEN 1 AND 999999999999),
    revision bigint NOT NULL DEFAULT 1 CHECK (revision>0),
    CHECK (NOT attested OR (attested_by IS NOT NULL AND attestation_source IS NOT NULL
        AND length(btrim(attestation_source))>=3 AND geometry_defaults IS NOT NULL)),
    CHECK (NOT attested OR limit_g IS NOT NULL OR (levels=1 AND ground))
);
-- Chaque zone possède une coordonnée entière distincte. Un chevauchement n'est
-- interdit que si les trois axes se rencontrent dans cette même zone. Le bord
-- supérieur ouvert permet de juxtaposer deux travées sans perte de précision.
ALTER TABLE public.racks ADD CONSTRAINT distinct_rack_volumes EXCLUDE USING gist (
    int8range(zone_ordinal,zone_ordinal,'[]') WITH &&,
    x_span WITH &&, y_span WITH &&, z_span WITH &&
);
CREATE INDEX rack_site ON public.racks(site_id,id);
CREATE TABLE public.locations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    rack_id bigint NOT NULL REFERENCES public.racks(id),
    code text NOT NULL UNIQUE CHECK(length(code) BETWEEN 1 AND 150),
    level_no smallint NOT NULL CHECK (level_no BETWEEN 1 AND 20),
    depth_no smallint NOT NULL CHECK (depth_no BETWEEN 1 AND 30),
    x_mm integer, y_mm integer, z_mm integer,
    CHECK (num_nonnulls(x_mm,y_mm,z_mm) IN (0,3)),
    status text NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE','RESERVED','BLOCKED','MAINTENANCE','DISABLED')),
    width_mm integer NOT NULL CHECK(width_mm BETWEEN 1 AND 100000),
    depth_mm integer NOT NULL CHECK(depth_mm BETWEEN 1 AND 100000),
    height_mm integer NOT NULL CHECK(height_mm BETWEEN 1 AND 100000),
    limit_g bigint CHECK(limit_g BETWEEN 1 AND 999999999999),
    UNIQUE (rack_id,level_no,depth_no)
);

-- Le numéro interne sert au calcul physique et l’UUID identifie la palette auprès des interfaces.
CREATE TABLE public.pallets (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    physical_id bigint GENERATED ALWAYS AS IDENTITY UNIQUE NOT NULL,
    support_id uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    code text UNIQUE NOT NULL CHECK(length(code) BETWEEN 1 AND 100),
    location_id uuid REFERENCES public.locations(id),
    status text NOT NULL CHECK(status IN ('IN_STOCK','BLOCKED','QUARANTINE','DAMAGED')),
    version integer NOT NULL DEFAULT 1 CHECK(version>0),
    gross_g bigint NOT NULL CHECK(gross_g BETWEEN 1 AND 999999999999),
    width_mm integer NOT NULL CHECK(width_mm BETWEEN 1 AND 100000),
    depth_mm integer NOT NULL CHECK(depth_mm BETWEEN 1 AND 100000),
    height_mm integer NOT NULL CHECK(height_mm BETWEEN 1 AND 100000),
    FOREIGN KEY (support_id,width_mm,depth_mm) REFERENCES public.pallet_supports(id,width_mm,depth_mm)
);
CREATE UNIQUE INDEX one_pallet_per_location ON public.pallets(location_id) WHERE location_id IS NOT NULL;
CREATE TABLE public.pallet_lines (
    pallet_id uuid NOT NULL REFERENCES public.pallets(id),
    line_no smallint NOT NULL CHECK (line_no BETWEEN 1 AND 20),
    reference text NOT NULL CHECK(length(btrim(reference))>0),
    unit text NOT NULL CHECK(length(btrim(unit))>0),
    unit_id uuid NOT NULL,
    quality_status text NOT NULL DEFAULT 'OK' CHECK (quality_status IN ('OK','BLOCKED','DAMAGED','QUARANTINE')),
    lot_number text,
    dlc date,
    FOREIGN KEY (reference,unit_id) REFERENCES public.products(reference,unit_id),
    FOREIGN KEY (unit_id,unit) REFERENCES public.quantity_units(id,label),
    quantity_milli bigint NOT NULL CHECK (quantity_milli>0),
    net_g bigint CHECK(net_g>0),
    PRIMARY KEY (pallet_id,line_no)
);
CREATE INDEX item_lookup ON public.pallet_lines(reference,pallet_id);
CREATE INDEX lot_lookup ON public.pallet_lines(reference,lot_number) WHERE lot_number IS NOT NULL;

-- Je conserve la source affichée et la demande d’origine pour restituer un succès
-- même après un second déplacement. Les identifiants de demande sont uniques par installation.
CREATE TABLE public.movements (
    id uuid PRIMARY KEY,
    pallet_id uuid NOT NULL REFERENCES public.pallets(id),
    actor_id uuid NOT NULL REFERENCES public.accounts(id),
    from_id uuid REFERENCES public.locations(id),
    to_id uuid NOT NULL REFERENCES public.locations(id),
    kind text NOT NULL CHECK(kind IN ('CREATE','MOVE')),
    intention uuid NOT NULL UNIQUE,
    request jsonb NOT NULL,
    result jsonb NOT NULL,
    happened_at timestamptz NOT NULL DEFAULT now(),
    CHECK(from_id IS DISTINCT FROM to_id),
    CHECK((kind='CREATE') = (from_id IS NULL))
);
CREATE INDEX movement_history ON public.movements(pallet_id,happened_at DESC,id);
CREATE INDEX movement_destinations ON public.movements(to_id,happened_at DESC);
CREATE INDEX movement_origins ON public.movements(from_id,happened_at DESC);
CREATE TRIGGER movement_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON public.movements
FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_history_change();
