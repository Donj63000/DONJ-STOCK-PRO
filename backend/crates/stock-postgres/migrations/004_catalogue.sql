-- Je complète les référentiels de cette installation, sans insérer de valeurs métier.
-- Les libellés actifs sont uniques par nature. Une archive garde sa propre identité
-- et ses relations, même si une entreprise reprend ensuite le même libellé.
CREATE TABLE public.catalogue_entries (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    kind text NOT NULL CHECK(kind IN ('FAMILY','FORMAT','STORAGE_CATEGORY')),
    label text NOT NULL CHECK(length(btrim(label)) BETWEEN 1 AND 120),
    version integer NOT NULL DEFAULT 1 CHECK(version>0),
    archived_at timestamptz,
    UNIQUE(id,kind)
);

-- Je conserve les clés composées liées aux écritures de stock. Seule l'ancienne
-- unicité du libellé sur toutes les archives est remplacée par une clé active.
ALTER TABLE public.quantity_units
    DROP CONSTRAINT quantity_units_label_key,
    ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK(version>0),
    ADD COLUMN archived_at timestamptz,
    ADD COLUMN quantity_label_locked_at timestamptz;
ALTER TABLE public.pallet_supports
    DROP CONSTRAINT pallet_supports_label_key,
    ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK(version>0),
    ADD COLUMN archived_at timestamptz,
    ADD COLUMN dimensions_locked_at timestamptz;

-- Je conserve une référence produit unique dans toute l'histoire des lignes.
-- Chaque clé composée impose le bon type, même lors d'une insertion hors interface.
ALTER TABLE public.products
    ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK(version>0),
    ADD COLUMN archived_at timestamptz,
    ADD COLUMN unit_locked_at timestamptz,
    ADD COLUMN family_id uuid,
    ADD COLUMN format_id uuid,
    ADD COLUMN family_kind text GENERATED ALWAYS AS ('FAMILY'::text) STORED,
    ADD COLUMN format_kind text GENERATED ALWAYS AS ('FORMAT'::text) STORED,
    ADD FOREIGN KEY (family_id,family_kind) REFERENCES public.catalogue_entries(id,kind),
    ADD FOREIGN KEY (format_id,format_kind) REFERENCES public.catalogue_entries(id,kind);
CREATE INDEX product_family ON public.products(family_id) WHERE family_id IS NOT NULL;
CREATE INDEX product_format ON public.products(format_id) WHERE format_id IS NOT NULL;

-- La comparaison est insensible aux accents combinés, aux espaces répétés et à
-- la casse. Cette même fonction sert à la recherche et aux insertions concurrentes.
CREATE FUNCTION public.catalogue_key(label text) RETURNS text
LANGUAGE SQL IMMUTABLE STRICT PARALLEL SAFE SET search_path = pg_catalog AS $$
    SELECT btrim(regexp_replace(regexp_replace(
        lower(normalize(label, NFD) COLLATE pg_catalog.pg_unicode_fast),
        U&'[\0300-\036F\1AB0-\1AFF\1DC0-\1DFF\20D0-\20FF\FE20-\FE2F]', '', 'g'),
        '[[:space:]]+', ' ', 'g'))
$$;
CREATE UNIQUE INDEX catalogue_active_label ON public.catalogue_entries(kind,public.catalogue_key(label))
    WHERE archived_at IS NULL;
CREATE UNIQUE INDEX unit_active_label ON public.quantity_units(public.catalogue_key(label))
    WHERE archived_at IS NULL;
CREATE UNIQUE INDEX support_active_label ON public.pallet_supports(public.catalogue_key(label))
    WHERE archived_at IS NULL;

-- Après première utilisation, la dimension du support et le sens des quantités
-- sont intangibles. Une correction retirant la dernière ligne ne libère rien.
CREATE FUNCTION public.guard_catalogue_history() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF TG_TABLE_NAME='products' THEN
        IF OLD.unit_locked_at IS NOT NULL AND
           (NEW.unit_locked_at,NEW.reference,NEW.unit_id) IS DISTINCT FROM
           (OLD.unit_locked_at,OLD.reference,OLD.unit_id) THEN
            RAISE EXCEPTION 'Produit déjà utilisé' USING ERRCODE='23514';
        END IF;
    ELSIF TG_TABLE_NAME='quantity_units' THEN
        IF OLD.quantity_label_locked_at IS NOT NULL AND
           (NEW.quantity_label_locked_at,NEW.label) IS DISTINCT FROM
           (OLD.quantity_label_locked_at,OLD.label) THEN
            RAISE EXCEPTION 'Unité déjà utilisée' USING ERRCODE='23514';
        END IF;
    ELSIF TG_TABLE_NAME='pallet_supports' THEN
        IF OLD.dimensions_locked_at IS NOT NULL AND
           (NEW.dimensions_locked_at,NEW.width_mm,NEW.depth_mm,NEW.height_mm) IS DISTINCT FROM
           (OLD.dimensions_locked_at,OLD.width_mm,OLD.depth_mm,OLD.height_mm) THEN
            RAISE EXCEPTION 'Support déjà utilisé' USING ERRCODE='23514';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER product_history BEFORE UPDATE ON public.products
FOR EACH ROW EXECUTE FUNCTION public.guard_catalogue_history();
CREATE TRIGGER unit_history BEFORE UPDATE ON public.quantity_units
FOR EACH ROW EXECUTE FUNCTION public.guard_catalogue_history();
CREATE TRIGGER support_history BEFORE UPDATE ON public.pallet_supports
FOR EACH ROW EXECUTE FUNCTION public.guard_catalogue_history();

-- Le service HTTP ne reçoit aucun droit d'écriture sur les horodatages protégés.
-- Ce déclencheur privé marque exclusivement les lignes de la réception en cours.
-- Les tables visées sont qualifiées et la recherche d'objets est limitée au système.
CREATE FUNCTION public.record_catalogue_usage() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
    IF TG_TABLE_NAME='pallets' THEN
        UPDATE public.pallet_supports SET dimensions_locked_at=now()
        WHERE id=NEW.support_id AND dimensions_locked_at IS NULL;
    ELSE
        UPDATE public.products SET unit_locked_at=now()
        WHERE reference=NEW.reference AND unit_id=NEW.unit_id AND unit_locked_at IS NULL;
        UPDATE public.quantity_units SET quantity_label_locked_at=now()
        WHERE id=NEW.unit_id AND quantity_label_locked_at IS NULL;
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.record_catalogue_usage() FROM PUBLIC;
CREATE TRIGGER support_first_use AFTER INSERT OR UPDATE OF support_id ON public.pallets
FOR EACH ROW EXECUTE FUNCTION public.record_catalogue_usage();
CREATE TRIGGER product_first_use AFTER INSERT OR UPDATE OF reference,unit_id ON public.pallet_lines
FOR EACH ROW EXECUTE FUNCTION public.record_catalogue_usage();
