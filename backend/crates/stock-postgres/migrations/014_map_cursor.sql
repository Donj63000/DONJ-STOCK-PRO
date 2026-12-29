-- Chaque écriture de stock ajoute son audit dans la même transaction. Je marque
-- alors la carte comme modifiée, sans relire tout l'historique à chaque consultation.
-- Un refus, une annulation ou une transaction encore ouverte ne changent rien
-- pour les autres postes. Deux validations en ordre inverse restent visibles.
CREATE TABLE public.map_updates (
    slot smallint PRIMARY KEY CHECK (slot BETWEEN 0 AND 127),
    marker uuid NOT NULL
);

-- Je répartis les écritures sur 128 lignes au maximum pour éviter un verrou
-- commun à tous les caristes. Un import en bloc ne produit qu'un seul signal.
-- Seul ce déclencheur peut modifier le repère technique depuis le service HTTP.
CREATE FUNCTION public.refresh_map_cursor() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
    IF EXISTS (
        SELECT FROM added_events
        WHERE operation NOT IN ('LOGIN','LOGOUT','ADMIN_BOOTSTRAP')
          AND left(operation,5) NOT IN ('USER_','LABEL')
    ) THEN
        INSERT INTO public.map_updates(slot, marker)
        VALUES ((pg_current_xact_id()::text::bigint % 128)::smallint, gen_random_uuid())
        ON CONFLICT (slot) DO UPDATE SET marker = EXCLUDED.marker;
    END IF;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.refresh_map_cursor() FROM PUBLIC;
CREATE TRIGGER map_committed_changes AFTER INSERT ON public.audit_events
REFERENCING NEW TABLE AS added_events
FOR EACH STATEMENT EXECUTE FUNCTION public.refresh_map_cursor();
