-- Une consultation ne réserve rien. Seule la préparation enregistre une
-- photographie privée de la sélection, valable trente minutes pour son auteur.
-- Le refus d'une confirmation ne réécrit jamais ce qui a été montré à l'écran.
CREATE TABLE public.exit_proposals(
    id uuid PRIMARY KEY,
    actor_id uuid NOT NULL REFERENCES public.accounts(id),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz NOT NULL CHECK(expires_at > created_at),
    request jsonb NOT NULL CHECK(jsonb_typeof(request)='object'),
    plan jsonb NOT NULL CHECK(jsonb_typeof(plan->'selectedPallets')='array'
        AND jsonb_array_length(plan->'selectedPallets') BETWEEN 1 AND 40),
    snapshot jsonb NOT NULL CHECK(jsonb_typeof(snapshot)='array')
);
CREATE INDEX exit_proposals_author ON public.exit_proposals(actor_id,expires_at);
CREATE TRIGGER saved_exit_proof BEFORE UPDATE OR DELETE OR TRUNCATE ON public.exit_proposals
    FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_history_change();
