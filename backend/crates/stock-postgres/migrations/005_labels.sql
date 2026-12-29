-- Chaque préparation fige un code existant et son format. Je conserve aussi les
-- pannes et les annulations pour distinguer l'aperçu d'une impression contrôlée.
CREATE TABLE public.label_print_jobs (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    label_type text NOT NULL CHECK (label_type IN ('PALLET','RACK','LOCATION')),
    pallet_id uuid REFERENCES public.pallets(id),
    rack_id uuid REFERENCES public.racks(public_id),
    location_id uuid REFERENCES public.locations(id),
    target_id uuid GENERATED ALWAYS AS (coalesce(pallet_id,rack_id,location_id)) STORED,
    target_code text NOT NULL CHECK (target_code ~ '^[A-Z0-9-]{1,150}$'),
    batch_id uuid CHECK (batch_id IS NULL OR label_type='LOCATION'),
    template text NOT NULL CHECK (template='GENERAL' OR template=label_type),
    code_format text NOT NULL CHECK (code_format IN ('QR_AND_BARCODE','QR_ONLY','BARCODE_ONLY')),
    size_preset text NOT NULL,
    -- Les centièmes de millimètre évitent toute erreur d'arrondi à la relecture.
    width_100 smallint NOT NULL CHECK (width_100 BETWEEN 3000 AND 15000),
    height_100 smallint NOT NULL CHECK (height_100 BETWEEN 2000 AND 21000),
    printer_name text CHECK (length(btrim(printer_name)) BETWEEN 1 AND 80),
    reason text CHECK (length(btrim(reason)) BETWEEN 1 AND 240),
    requested_by uuid NOT NULL REFERENCES public.accounts(id),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    status text NOT NULL DEFAULT 'REQUESTED' CHECK (status IN ('REQUESTED','PRINTED','FAILED','CANCELLED')),
    completed_at timestamptz,
    completed_by uuid REFERENCES public.accounts(id),
    completion_reason text CHECK (length(btrim(completion_reason)) BETWEEN 1 AND 240),
    verified_code text CHECK (verified_code IS NULL OR verified_code=target_code),
    UNIQUE(id,pallet_id),
    CHECK ((label_type='PALLET')=(pallet_id IS NOT NULL)
       AND (label_type='RACK')=(rack_id IS NOT NULL)
       AND (label_type='LOCATION')=(location_id IS NOT NULL)),
    CHECK (size_preset='CUSTOM' OR (size_preset,width_100,height_100) IN
       (('STANDARD_90X50',9000,5000),('COMPACT_60X40',6000,4000),('LARGE_100X60',10000,6000))),
    CHECK ((code_format='QR_AND_BARCODE' AND width_100>=6000 AND height_100>=4000)
        OR (code_format='QR_ONLY' AND width_100>=3500 AND height_100>=3500)
        OR (code_format='BARCODE_ONLY' AND width_100>=5000 AND height_100>=2500)),
    CHECK ((status='REQUESTED')=(completed_by IS NULL) AND (status='REQUESTED')=(completed_at IS NULL)),
    CHECK (completed_at IS NULL OR completed_at>=created_at),
    CHECK (status<>'REQUESTED' OR completion_reason IS NULL),
    CHECK (status NOT IN ('FAILED','CANCELLED') OR completion_reason IS NOT NULL),
    CHECK (status='PRINTED' OR verified_code IS NULL),
    -- Seules les planches d'emplacements peuvent être contrôlées par échantillon.
    CHECK (status<>'PRINTED' OR verified_code IS NOT NULL OR batch_id IS NOT NULL)
);
CREATE UNIQUE INDEX one_label_pending ON public.label_print_jobs(label_type,target_id) WHERE status='REQUESTED';
CREATE INDEX label_history ON public.label_print_jobs(label_type,target_id,id DESC);
CREATE INDEX label_printed ON public.label_print_jobs(pallet_id,completed_at) WHERE status='PRINTED';

-- Je contrôle également les transitions pour le propriétaire de la base. Une
-- demande terminée et les paramètres de l'étiquette ne peuvent être réécrits.
CREATE FUNCTION public.protect_label_job() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog AS $$
BEGIN
    IF TG_OP='INSERT' THEN
        IF NEW.status<>'REQUESTED' OR NOT (
            EXISTS(SELECT FROM public.pallets WHERE id=NEW.pallet_id AND code=NEW.target_code)
         OR EXISTS(SELECT FROM public.racks WHERE public_id=NEW.rack_id AND code=NEW.target_code)
         OR EXISTS(SELECT FROM public.locations WHERE id=NEW.location_id AND code=NEW.target_code)
        ) THEN
            RAISE EXCEPTION 'Préparation sans cible valide' USING ERRCODE='23000';
        END IF;
    ELSIF OLD.status<>'REQUESTED' OR NEW.status='REQUESTED' OR
        (NEW.id,NEW.label_type,NEW.pallet_id,NEW.rack_id,NEW.location_id,NEW.target_code,
         NEW.batch_id,NEW.template,NEW.code_format,NEW.size_preset,NEW.width_100,NEW.height_100,
         NEW.printer_name,NEW.reason,NEW.requested_by,NEW.created_at) IS DISTINCT FROM
        (OLD.id,OLD.label_type,OLD.pallet_id,OLD.rack_id,OLD.location_id,OLD.target_code,
         OLD.batch_id,OLD.template,OLD.code_format,OLD.size_preset,OLD.width_100,OLD.height_100,
         OLD.printer_name,OLD.reason,OLD.requested_by,OLD.created_at) THEN
        RAISE EXCEPTION 'Étiquette déjà traitée ou contenu modifié' USING ERRCODE='23000';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER label_changes BEFORE INSERT OR UPDATE ON public.label_print_jobs
FOR EACH ROW EXECUTE FUNCTION public.protect_label_job();
CREATE TRIGGER labels_preserved BEFORE DELETE OR TRUNCATE ON public.label_print_jobs
FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_history_change();

-- La première demande reste attachée à la palette qui l'a reçue, même en cas
-- de coupure, d'annulation ou de remplacement ultérieur par le responsable.
CREATE TABLE public.pallet_first_label_requests (
    pallet_id uuid PRIMARY KEY REFERENCES public.pallets(id),
    print_job_id bigint UNIQUE NOT NULL,
    created_by uuid NOT NULL REFERENCES public.accounts(id),
    FOREIGN KEY (print_job_id,pallet_id) REFERENCES public.label_print_jobs(id,pallet_id)
);
CREATE TRIGGER first_label_preserved BEFORE UPDATE OR DELETE OR TRUNCATE ON public.pallet_first_label_requests
FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_history_change();
