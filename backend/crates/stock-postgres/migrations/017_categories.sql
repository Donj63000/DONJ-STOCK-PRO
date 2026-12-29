-- Je conserve l'identité de la catégorie, même si son libellé est renommé.
-- NULL signifie « sans restriction » pour une travée et « non indiquée »
-- pour une palette. Aucune catégorie n'est créée lors de l'installation.
ALTER TABLE public.racks ADD COLUMN category_id uuid REFERENCES public.catalogue_entries(id);
ALTER TABLE public.pallets ADD COLUMN category_id uuid REFERENCES public.catalogue_entries(id);
CREATE INDEX racks_by_category ON public.racks(category_id) WHERE category_id IS NOT NULL;
CREATE INDEX pallets_by_category ON public.pallets(category_id) WHERE category_id IS NOT NULL;

-- J'interdis aussi en base la confusion avec une famille et une destination
-- réservée à une autre catégorie, même lors d'une opération groupée.
CREATE FUNCTION public.check_storage_category() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog AS $$
BEGIN
    IF NEW.category_id IS NOT NULL AND NOT EXISTS (
        SELECT FROM public.catalogue_entries WHERE id=NEW.category_id
        AND kind='STORAGE_CATEGORY' AND archived_at IS NULL FOR SHARE
    ) THEN
        RAISE EXCEPTION 'Catégorie absente ou archivée' USING ERRCODE='23514';
    END IF;
    IF TG_TABLE_NAME='pallets' THEN
        IF NEW.location_id IS NOT NULL AND EXISTS (
            SELECT FROM public.racks r JOIN public.locations l ON l.rack_id=r.id
            WHERE l.id=NEW.location_id AND r.category_id IS NOT NULL
            AND r.category_id IS DISTINCT FROM NEW.category_id
        ) THEN
            RAISE EXCEPTION 'Catégorie incompatible avec le rack' USING ERRCODE='23514';
        END IF;
    ELSIF NEW.category_id IS NOT NULL AND EXISTS (
        SELECT FROM public.locations l JOIN public.pallets p ON p.location_id=l.id
        WHERE l.rack_id=NEW.id AND p.category_id IS DISTINCT FROM NEW.category_id
    ) THEN
        RAISE EXCEPTION 'Le stock présent est incompatible avec cette catégorie' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER rack_category BEFORE INSERT OR UPDATE OF category_id ON public.racks
FOR EACH ROW EXECUTE FUNCTION public.check_storage_category();
CREATE TRIGGER pallet_category BEFORE INSERT OR UPDATE OF category_id,location_id ON public.pallets
FOR EACH ROW EXECUTE FUNCTION public.check_storage_category();

-- Une archive ne doit pas immobiliser le stock existant ni libérer un rack
-- dont la catégorie reste obligatoire. La vérification inclut les quais.
CREATE FUNCTION public.protect_used_category() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog AS $$
BEGIN
    IF OLD.kind='STORAGE_CATEGORY' AND NEW.archived_at IS NOT NULL AND (
        EXISTS(SELECT FROM public.racks WHERE category_id=OLD.id) OR
        EXISTS(SELECT FROM public.pallets WHERE category_id=OLD.id AND status NOT IN('SHIPPED','ARCHIVED'))
    ) THEN
        RAISE EXCEPTION 'Catégorie encore en service' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER preserve_used_category BEFORE UPDATE OF archived_at ON public.catalogue_entries
FOR EACH ROW EXECUTE FUNCTION public.protect_used_category();
