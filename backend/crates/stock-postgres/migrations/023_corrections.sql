-- Une correction conserve l'ancienne ligne et son identifiant. Le numéro de
-- place dans le formulaire peut être réutilisé sans ressusciter une ligne
-- retirée, y compris si un inventaire avait précédemment constaté un zéro.
ALTER TABLE public.pallet_lines DROP CONSTRAINT pallet_lines_pkey,
    ADD COLUMN line_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY;
CREATE UNIQUE INDEX one_live_line ON public.pallet_lines(pallet_id,line_no)
    WHERE retired_at IS NULL;
CREATE INDEX pallet_line_history ON public.pallet_lines(pallet_id,line_id);

-- Les caractéristiques supprimées du formulaire restent consultables dans
-- l'historique. Une réaffectation conserve sa propre date et son auteur.
ALTER TABLE public.pallet_characteristic_assignments
    DROP CONSTRAINT pallet_characteristic_assignments_pkey,
    DROP CONSTRAINT pallet_characteristic_assignments_pallet_id_slot_no_key,
    ADD COLUMN assignment_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    ADD COLUMN retired_at timestamptz;
CREATE UNIQUE INDEX one_live_assignment ON public.pallet_characteristic_assignments(pallet_id,characteristic_id)
    WHERE retired_at IS NULL;
CREATE UNIQUE INDEX one_live_trait_slot ON public.pallet_characteristic_assignments(pallet_id,slot_no)
    WHERE retired_at IS NULL;
CREATE OR REPLACE FUNCTION public.pallet_traits(target uuid) RETURNS jsonb
LANGUAGE SQL STABLE PARALLEL SAFE SET search_path = pg_catalog AS $$
    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'id',c.id,'label',c.label,'archivedAt',c.archived_at)
        ORDER BY lower(c.label COLLATE pg_catalog.pg_unicode_fast),c.id),'[]'::jsonb)
    FROM public.pallet_characteristic_assignments a
    JOIN public.pallet_characteristics c ON c.id=a.characteristic_id
    WHERE a.pallet_id=target AND a.retired_at IS NULL
$$;
CREATE FUNCTION public.keep_retired_content() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog AS $$
BEGIN
    IF OLD.retired_at IS NOT NULL THEN
        RAISE EXCEPTION 'Une ancienne ligne est immuable.' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER keep_retired_line BEFORE UPDATE ON public.pallet_lines
    FOR EACH ROW EXECUTE FUNCTION public.keep_retired_content();
CREATE TRIGGER keep_retired_assignment BEFORE UPDATE ON public.pallet_characteristic_assignments
    FOR EACH ROW EXECUTE FUNCTION public.keep_retired_content();

-- Le SSCC saisi comme référence documentaire ne vaut jamais certification
-- d'une étiquette GS1. Seule l'association vérifiée autorise le scan externe.
ALTER TABLE public.pallets ADD COLUMN sscc text UNIQUE
    CHECK(length(sscc) BETWEEN 1 AND 80 AND sscc ~ '^[A-Z0-9][A-Z0-9._:/-]*$');

-- J'autorise seulement l'ajout d'une date inconnue. Le lot donne la date
-- effective à toutes les lectures sans réécrire les lignes ni les événements.
CREATE FUNCTION public.preserve_known_date() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog AS $$
BEGIN
    IF OLD.dlc IS NOT NULL AND NEW.dlc IS DISTINCT FROM OLD.dlc THEN
        RAISE EXCEPTION 'Une date de lot connue reste stable.' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER protect_batch_date BEFORE UPDATE OF dlc ON public.product_batches
    FOR EACH ROW EXECUTE FUNCTION public.preserve_known_date();
CREATE OR REPLACE VIEW public.stock_contents WITH (security_invoker=true) AS
SELECT l.pallet_id,l.line_no,l.reference,l.unit,l.unit_id,l.lot_number,coalesce(l.dlc,b.dlc) AS dlc,l.quantity_milli,
    l.net_g,l.retired_at,l.batch_id,l.quality_status AS line_quality_status,
    b.quality_status AS batch_quality_status,
    CASE WHEN l.quality_status<>'OK' THEN l.quality_status ELSE coalesce(b.quality_status,'OK') END AS quality_status,
    l.line_id
FROM public.pallet_lines l LEFT JOIN public.product_batches b ON b.id=l.batch_id;

-- Une séparation de qualité peut aggraver l'état d'une partie d'un lot déjà
-- bloqué sur cette même palette. Elle n'autorise ni nouvel arrivage sur ce lot
-- ni libération de la ligne. Le stock global reste soumis à la qualité du lot.
CREATE OR REPLACE FUNCTION public.attach_batch() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE batch public.product_batches%ROWTYPE;
BEGIN
    IF NEW.lot_number IS NULL THEN RETURN NEW; END IF;
    INSERT INTO public.product_batches(reference,lot_number,dlc)
    VALUES(NEW.reference,NEW.lot_number,NEW.dlc)
    ON CONFLICT(reference,lot_number) DO NOTHING;
    SELECT * INTO STRICT batch FROM public.product_batches
        WHERE reference=NEW.reference AND lot_number=NEW.lot_number FOR SHARE;
    IF (batch.quality_status<>'OK' AND NOT (NEW.quality_status<>'OK' AND EXISTS(
         SELECT FROM public.pallet_lines l WHERE l.pallet_id=NEW.pallet_id AND l.batch_id=batch.id AND l.retired_at IS NULL
    ))) OR (NEW.dlc IS NOT NULL AND batch.dlc IS DISTINCT FROM NEW.dlc)
        OR (NEW.batch_id IS NOT NULL AND NEW.batch_id<>batch.id) THEN
        RAISE EXCEPTION 'Lot indisponible ou différent' USING ERRCODE='23514';
    END IF;
    NEW.batch_id:=batch.id;
    NEW.dlc:=batch.dlc;
    RETURN NEW;
END;
$$;

-- En cas de remplacement de lot, je rattache la correction aux deux lots.
-- Les anciens mouvements restent immuables et la filiation reste vérifiable.
CREATE OR REPLACE FUNCTION public.record_batch_history() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog AS $$
BEGIN
    INSERT INTO public.movement_batches(movement_id,batch_id)
    SELECT m.id,l.batch_id FROM added_movements m
    JOIN public.pallet_lines l ON l.pallet_id=m.pallet_id
    WHERE l.retired_at IS NULL AND l.batch_id IS NOT NULL
    UNION
    SELECT m.id,b.id FROM added_movements m
    CROSS JOIN LATERAL jsonb_array_elements(m.request->'previousBatchIds') AS old_batch(id)
    JOIN public.product_batches b ON b.id=(old_batch.id #>> '{}')::uuid
    WHERE m.kind='CORRECTION';
    RETURN NULL;
END;
$$;
