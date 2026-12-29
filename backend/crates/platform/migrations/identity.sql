-- Je conserve un seul propriétaire métier par base. Une nouvelle installation
-- doit prouver son identité avant de pouvoir utiliser les tables de l’entreprise.
CREATE TABLE public.donj_identity (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    service text NOT NULL CHECK (service IN ('STOCK', 'CONTROL')),
    installation_id uuid NOT NULL,
    mode text NOT NULL CHECK ((service = 'STOCK' AND mode IN ('company','trial'))
                         OR (service = 'CONTROL' AND mode = 'registry')),
    runtime_role name NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

-- Cette liste permet de refuser un binaire plus ancien ou un script modifié.
CREATE TABLE public.donj_migrations (
    revision integer PRIMARY KEY CHECK (revision > 0),
    checksum text NOT NULL CHECK (length(checksum) = 64),
    applied_at timestamptz NOT NULL DEFAULT now()
);

-- Le rôle HTTP peut ajouter des traces mais ne reçoit aucun droit de correction.
CREATE TABLE public.audit_events (
    event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_id uuid NOT NULL,
    operation text NOT NULL CHECK (length(operation) BETWEEN 1 AND 100),
    subject_id uuid NOT NULL,
    details jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(details)='object'),
    happened_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_subject_history ON public.audit_events(subject_id, happened_at DESC);
CREATE FUNCTION public.prevent_history_change() RETURNS trigger LANGUAGE plpgsql
SET search_path = pg_catalog AS $$
BEGIN
    RAISE EXCEPTION 'Historique immuable' USING ERRCODE = '23000';
END;
$$;
CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON public.audit_events
FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_history_change();
