-- Une mesure inconnue est distincte de zéro. Elle est autorisée seulement dans
-- l'attente du contrôle au quai. Le document reste lié après mise en rack.
ALTER TABLE public.pallets
    ALTER COLUMN gross_g DROP NOT NULL,
    ALTER COLUMN height_mm DROP NOT NULL,
    ADD CONSTRAINT measured_before_rack CHECK(receipt_state='WAITING_CHECK'
        OR (gross_g IS NOT NULL AND height_mm IS NOT NULL)),
    ADD CONSTRAINT precise_receiving_position CHECK(receipt_state<>'PUTAWAY' OR location_id IS NOT NULL);

-- Les identités de quai ne sont pas des adresses de rack. J'impose un départ
-- et une arrivée non ambigus à chaque opération, y compris au contrôle sur place.
ALTER TABLE public.movements
    ADD COLUMN from_position_id bigint REFERENCES public.receiving_positions(id),
    ADD COLUMN to_position_id bigint REFERENCES public.receiving_positions(id),
    ALTER COLUMN to_id DROP NOT NULL,
    DROP CONSTRAINT movements_kind_check,
    DROP CONSTRAINT movements_check,
    DROP CONSTRAINT movements_check1,
    ADD CONSTRAINT unambiguous_destination CHECK(num_nonnulls(to_id,to_position_id)=1),
    ADD CONSTRAINT valid_movement_endpoints CHECK (
        (kind='CREATE' AND num_nonnulls(from_id,from_position_id)=0)
        OR (kind='MOVE' AND num_nonnulls(from_id,from_position_id)=1
            AND to_id IS NOT NULL AND from_id IS DISTINCT FROM to_id)
        OR (kind='CORRECTION' AND from_id IS NULL AND from_position_id IS NOT NULL
            AND to_position_id IS NOT NULL AND from_position_id=to_position_id)
    );

-- La limite reste applicable aux mesures connues même si une intégration
-- accède à PostgreSQL sans passer par le formulaire de réception.
CREATE FUNCTION public.verify_dock_measures() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog AS $$
BEGIN
    IF NEW.receiving_position_id IS NOT NULL AND NOT EXISTS (
        SELECT FROM public.receiving_positions q WHERE q.id=NEW.receiving_position_id
         AND ((q.ground AND q.limit_g IS NULL)
            OR (NEW.gross_g IS NOT NULL AND q.limit_g IS NOT NULL AND NEW.gross_g<=q.limit_g))
         AND (q.height_mm IS NULL OR (NEW.height_mm IS NOT NULL AND NEW.height_mm<=q.height_mm))
        FOR SHARE
    ) THEN
        RAISE EXCEPTION 'Limites du quai non vérifiées' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER dock_measurements BEFORE INSERT OR UPDATE OF gross_g,height_mm,receiving_position_id ON public.pallets
FOR EACH ROW EXECUTE FUNCTION public.verify_dock_measures();
