-- Je conserve le contenu présenté à l'administrateur, puis son résultat.
-- Une réponse réseau perdue ne peut conduire à réimporter une deuxième fois.
CREATE TABLE public.import_jobs (
    id uuid PRIMARY KEY,
    actor_id uuid NOT NULL REFERENCES public.accounts(id),
    instance_id uuid NOT NULL,
    kind text NOT NULL CHECK(kind IN ('UNIT','SUPPORT','FAMILY','FORMAT','STORAGE_CATEGORY','PRODUCT','OPENING_STOCK')),
    source_name text NOT NULL CHECK(length(btrim(source_name)) BETWEEN 1 AND 80),
    file_hash text NOT NULL CHECK(file_hash ~ '^[0-9a-f]{64}$'),
    context_hash text NOT NULL CHECK(context_hash ~ '^[0-9a-f]{64}$'),
    payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object'),
    report jsonb NOT NULL CHECK(jsonb_typeof(report)='array' AND jsonb_array_length(report) BETWEEN 1 AND 200),
    status text NOT NULL CHECK(status IN ('INVALID','READY','COMPLETED')),
    version integer NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '24 hours',
    committed_at timestamptz,
    CHECK ((status='COMPLETED' AND version=2 AND committed_at IS NOT NULL)
        OR (status<>'COMPLETED' AND version=1 AND committed_at IS NULL))
);
CREATE INDEX imports_by_actor ON public.import_jobs(actor_id,created_at DESC,id);
CREATE TABLE public.import_sources (
    kind text NOT NULL,
    source_key text NOT NULL CHECK(length(source_key)>0),
    site_scope text NOT NULL,
    reference text NOT NULL CHECK(length(reference) BETWEEN 1 AND 120),
    payload_hash text NOT NULL CHECK(payload_hash ~ '^[0-9a-f]{64}$'),
    job_id uuid NOT NULL REFERENCES public.import_jobs(id),
    result_code text NOT NULL CHECK(length(result_code)>0),
    PRIMARY KEY(kind,source_key,site_scope,reference)
);
CREATE TRIGGER preserve_import_sources BEFORE UPDATE OR DELETE OR TRUNCATE ON public.import_sources
FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_history_change();

-- Le compte de service ne peut changer ni l'auteur ni le fichier ni la preuve
-- de contexte. Une mise à jour est réservée au passage unique vers l'état final.
CREATE FUNCTION public.confirm_import() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog AS $$
BEGIN
    IF OLD.status<>'READY' OR NEW.status<>'COMPLETED' OR OLD.expires_at<=clock_timestamp() THEN
        RAISE EXCEPTION 'Aperçu expiré ou déjà traité' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER finish_import BEFORE UPDATE ON public.import_jobs
FOR EACH ROW EXECUTE FUNCTION public.confirm_import();
