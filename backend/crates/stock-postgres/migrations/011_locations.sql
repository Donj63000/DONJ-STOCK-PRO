-- Une modification locale ne remplace jamais le relevé de création de la travée.
-- Le motif explique la différence entre une case et les cotes par défaut.
ALTER TABLE public.racks ADD COLUMN updated_at timestamptz;
ALTER TABLE public.locations ADD COLUMN override_reason text
    CHECK (length(btrim(override_reason)) BETWEEN 3 AND 500);

-- Le point mesuré est le centre de la case. Les bornes en demi-millimètres
-- évitent de perdre un millimètre sur les dimensions impaires. Je garde chaque
-- volume dans la travée déclarée et refuse tout chevauchement entre ses cases.
CREATE FUNCTION public.check_slot_bounds() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog AS $$
DECLARE
    x int8range := int8range(2::bigint*NEW.x_mm-NEW.width_mm,2::bigint*NEW.x_mm+NEW.width_mm);
    y int8range := int8range(2::bigint*NEW.y_mm-NEW.depth_mm,2::bigint*NEW.y_mm+NEW.depth_mm);
    z int8range := int8range(2::bigint*NEW.z_mm-NEW.height_mm,2::bigint*NEW.z_mm+NEW.height_mm);
BEGIN
    IF NEW.x_mm IS NULL OR NOT EXISTS (
        SELECT FROM public.racks r WHERE r.id=NEW.rack_id AND x <@ r.x_span AND y <@ r.y_span AND z <@ r.z_span FOR UPDATE
    ) OR EXISTS (
        SELECT FROM public.locations l WHERE l.rack_id=NEW.rack_id AND l.id<>NEW.id
        AND int8range(2::bigint*l.x_mm-l.width_mm,2::bigint*l.x_mm+l.width_mm) && x
        AND int8range(2::bigint*l.y_mm-l.depth_mm,2::bigint*l.y_mm+l.depth_mm) && y
        AND int8range(2::bigint*l.z_mm-l.height_mm,2::bigint*l.z_mm+l.height_mm) && z
    ) THEN
        RAISE EXCEPTION 'Volume de case invalide' USING ERRCODE='23514',CONSTRAINT='location_bounds';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER validate_slot_bounds BEFORE UPDATE OF width_mm,depth_mm,height_mm,x_mm,y_mm,z_mm
ON public.locations FOR EACH ROW WHEN (
    (NEW.width_mm,NEW.depth_mm,NEW.height_mm,NEW.x_mm,NEW.y_mm,NEW.z_mm)
    IS DISTINCT FROM (OLD.width_mm,OLD.depth_mm,OLD.height_mm,OLD.x_mm,OLD.y_mm,OLD.z_mm)
) EXECUTE FUNCTION public.check_slot_bounds();

-- L'historique reste borné même après de longues années d'utilisation.
CREATE INDEX rack_audit_history ON public.audit_events ((details->>'rackCode'), happened_at DESC,event_id DESC)
    WHERE operation IN ('RACK_CREATED','RACK_LOCATION_UPDATED');
