-- Je conserve l'heure du relevé validé après la création. Une attestation
-- d'origine garde la date de création, même si une maintenance est déclarée.
ALTER TABLE public.racks ADD COLUMN attested_at timestamptz;

-- Deux volumes disjoints peuvent néanmoins être inversés. Je projette les
-- centres sur le sens d'entrée déclaré, y compris si l'allée est oblique.
-- Les écarts en millimètres sont convertis avant multiplication pour éviter
-- un dépassement de capacité sur un grand entrepôt.
CREATE FUNCTION public.check_depth_order() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog AS $$
DECLARE
    dx bigint;
    dy bigint;
    depths_count smallint;
BEGIN
    SELECT (geometry_defaults->>'xStepMm')::bigint,
           (geometry_defaults->>'yStepMm')::bigint, depths
    INTO STRICT dx,dy,depths_count FROM public.racks WHERE id=NEW.rack_id FOR UPDATE;
    IF depths_count > 1 AND (
        dx IS NULL OR dy IS NULL OR (dx=0 AND dy=0) OR NEW.x_mm IS NULL OR NEW.y_mm IS NULL
        OR EXISTS (
            SELECT 1 FROM public.locations other
            WHERE other.rack_id=NEW.rack_id AND other.level_no=NEW.level_no AND other.id<>NEW.id
              AND (other.x_mm IS NULL OR other.y_mm IS NULL OR
                  (other.depth_no - NEW.depth_no) *
                  ((other.x_mm - NEW.x_mm::bigint) * dx + (other.y_mm - NEW.y_mm::bigint) * dy) <= 0)
        )
    ) THEN
        RAISE EXCEPTION 'Ordre des profondeurs invalide'
            USING ERRCODE='23514',CONSTRAINT='location_depth_order';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER validate_depth_order BEFORE UPDATE OF x_mm,y_mm ON public.locations
FOR EACH ROW WHEN ((NEW.x_mm,NEW.y_mm) IS DISTINCT FROM (OLD.x_mm,OLD.y_mm))
EXECUTE FUNCTION public.check_depth_order();

-- Le journal inclut aussi les validations ultérieures de la travée.
CREATE INDEX rack_measurement_history ON public.audit_events ((details->>'rackCode'), happened_at DESC,event_id DESC)
    WHERE operation IN ('RACK_CREATED','RACK_LOCATION_UPDATED','RACK_UPDATED');
