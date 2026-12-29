-- Je conserve l'identité des anciennes cases, les restrictions de chaque
-- emplacement et les traces liées aux étiquettes. Une archive libère le
-- volume, mais jamais son adresse pour une autre travée.
ALTER TABLE public.racks
    ADD COLUMN restriction text CHECK(restriction IN ('RESERVED','MAINTENANCE','DISABLED')),
    ADD COLUMN archived_at timestamptz,
    ADD COLUMN archived_by uuid REFERENCES public.accounts(id),
    ADD COLUMN archive_reason text CHECK(length(btrim(archive_reason)) BETWEEN 3 AND 500),
    ADD COLUMN previous_status text CHECK(previous_status IN ('AVAILABLE','RESERVED','BLOCKED','MAINTENANCE','DISABLED')),
    ADD COLUMN editor_status text GENERATED ALWAYS AS (
        CASE WHEN available THEN 'AVAILABLE' ELSE coalesce(restriction,'BLOCKED') END
    ) STORED,
    ADD CONSTRAINT coherent_restriction CHECK(NOT available OR restriction IS NULL),
    ADD CONSTRAINT rack_history CHECK(
        num_nonnulls(archived_at,archived_by,archive_reason,previous_status) IN (0,4)
        AND (archived_at IS NULL OR (NOT available AND restriction IS NOT DISTINCT FROM 'DISABLED'))
    );
ALTER TABLE public.locations
    ADD COLUMN archived_at timestamptz,
    ADD COLUMN archived_by uuid REFERENCES public.accounts(id),
    ADD COLUMN archive_origin text CHECK(archive_origin IN ('RACK_ARCHIVE','GEOMETRY_CHANGE','ADMIN_RESOLVED','UNKNOWN')),
    ADD CONSTRAINT location_history CHECK(num_nonnulls(archived_at,archived_by,archive_origin) IN (0,3));

-- Les identifiants de zone gardent des volumes distincts dès la restauration.
-- La nouvelle contrainte est créée dans la même transaction que le retrait
-- de la précédente. Une erreur laisse l'ancienne protection en place.
ALTER TABLE public.racks DROP CONSTRAINT distinct_rack_volumes;
ALTER TABLE public.racks ADD CONSTRAINT distinct_rack_volumes EXCLUDE USING gist (
    int8range(zone_ordinal,zone_ordinal,'[]') WITH &&,
    x_span WITH &&, y_span WITH &&, z_span WITH &&
) WHERE (archived_at IS NULL);

-- Je conserve les contrôles physiques de 011 et 013 sur les cases actives.
-- Les anciennes coordonnées ne doivent pas empêcher un nouvel aménagement.
CREATE OR REPLACE FUNCTION public.check_slot_bounds() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog AS $$
DECLARE
    x int8range := int8range(2::bigint*NEW.x_mm-NEW.width_mm,2::bigint*NEW.x_mm+NEW.width_mm);
    y int8range := int8range(2::bigint*NEW.y_mm-NEW.depth_mm,2::bigint*NEW.y_mm+NEW.depth_mm);
    z int8range := int8range(2::bigint*NEW.z_mm-NEW.height_mm,2::bigint*NEW.z_mm+NEW.height_mm);
BEGIN
    IF NEW.x_mm IS NULL OR NOT EXISTS (
        SELECT FROM public.racks r WHERE r.id=NEW.rack_id AND x <@ r.x_span AND y <@ r.y_span AND z <@ r.z_span FOR UPDATE
    ) OR EXISTS (
        SELECT FROM public.locations l WHERE l.rack_id=NEW.rack_id AND l.id<>NEW.id AND l.archived_at IS NULL
        AND int8range(2::bigint*l.x_mm-l.width_mm,2::bigint*l.x_mm+l.width_mm) && x
        AND int8range(2::bigint*l.y_mm-l.depth_mm,2::bigint*l.y_mm+l.depth_mm) && y
        AND int8range(2::bigint*l.z_mm-l.height_mm,2::bigint*l.z_mm+l.height_mm) && z
    ) THEN
        RAISE EXCEPTION 'Volume de case invalide' USING ERRCODE='23514',CONSTRAINT='location_bounds';
    END IF;
    RETURN NEW;
END;
$$;
CREATE OR REPLACE FUNCTION public.check_depth_order() RETURNS trigger LANGUAGE plpgsql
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
            WHERE other.rack_id=NEW.rack_id AND other.level_no=NEW.level_no AND other.id<>NEW.id AND other.archived_at IS NULL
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

-- Une admission et un archivage concurrents se présentent au même verrou.
-- Cette garde vaut également pour une correction d'inventaire.
CREATE FUNCTION public.protect_retired_position() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog AS $$
BEGIN
    IF TG_TABLE_NAME='pallets' THEN
        IF NEW.location_id IS NOT NULL AND NOT EXISTS (
            SELECT FROM public.locations l JOIN public.racks r ON r.id=l.rack_id
            WHERE l.id=NEW.location_id AND l.archived_at IS NULL AND r.archived_at IS NULL FOR SHARE OF r
        ) THEN
            RAISE EXCEPTION 'Emplacement retiré' USING ERRCODE='23514',CONSTRAINT='location_retired';
        END IF;
    ELSIF NEW.archived_at IS NOT NULL AND EXISTS (SELECT FROM public.pallets WHERE location_id=NEW.id) THEN
        RAISE EXCEPTION 'Position occupée' USING ERRCODE='23514',CONSTRAINT='occupied_archive';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER live_stock_location BEFORE INSERT OR UPDATE OF location_id ON public.pallets
    FOR EACH ROW EXECUTE FUNCTION public.protect_retired_position();
CREATE TRIGGER empty_archived_location BEFORE UPDATE OF archived_at ON public.locations
    FOR EACH ROW EXECUTE FUNCTION public.protect_retired_position();

-- L'aperçu du fichier est attaché au responsable, au texte exact et aux
-- versions relues. Je n'enregistre ni le fichier ni la clé de confirmation.
CREATE TABLE public.rack_import_previews (
    proof text PRIMARY KEY CHECK(length(proof)=64),
    actor_id uuid NOT NULL REFERENCES public.accounts(id),
    fingerprint text NOT NULL CHECK(length(fingerprint)=64),
    versions jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    result jsonb
);
CREATE INDEX rack_import_expiry ON public.rack_import_previews(created_at);
CREATE INDEX live_rack_audit ON public.audit_events ((details->>'rackCode'), happened_at DESC,event_id DESC)
    WHERE operation IN ('RACK_CREATED','RACK_LOCATION_UPDATED','RACK_UPDATED','RACK_ARCHIVED','RACK_RESTORED','RACK_LOCATION_ARCHIVE_RESOLVED');
