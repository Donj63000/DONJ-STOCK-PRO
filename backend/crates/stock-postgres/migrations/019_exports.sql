-- Je conserve la preuve d'un export même après la fin des 24 heures.
-- Une place n'est utilisée que tant que les octets sont encore accessibles.
-- L'unicité impose la limite même si deux postes confirment simultanément.
CREATE TABLE public.business_export_jobs (
    id uuid PRIMARY KEY,
    actor_id uuid NOT NULL REFERENCES public.accounts(id),
    slot smallint NOT NULL CHECK (slot BETWEEN 1 AND 5),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '24 hours',
    payload bytea,
    byte_length integer NOT NULL CHECK (byte_length BETWEEN 1 AND 26214400),
    sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    row_counts jsonb NOT NULL CHECK (jsonb_typeof(row_counts)='object'),
    CHECK (expires_at > created_at),
    CHECK (payload IS NULL OR (octet_length(payload)=byte_length AND encode(sha256(payload),'hex')=sha256))
);
CREATE UNIQUE INDEX export_active_slot ON public.business_export_jobs(actor_id,slot) WHERE payload IS NOT NULL;
CREATE INDEX export_history ON public.business_export_jobs(actor_id,created_at DESC);
CREATE INDEX export_cleanup ON public.business_export_jobs(expires_at) WHERE payload IS NOT NULL;
