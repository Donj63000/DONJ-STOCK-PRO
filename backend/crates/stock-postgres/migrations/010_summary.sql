-- Chaque responsable choisit ses alertes sans changer les quantités ni masquer
-- un danger aux autres utilisateurs. Les réglages par défaut ne créent aucune ligne.
CREATE TABLE public.stock_alert_preferences (
    user_id uuid PRIMARY KEY REFERENCES public.accounts(id),
    expiry_days integer NOT NULL CHECK (expiry_days BETWEEN 0 AND 365),
    show_dates boolean NOT NULL,
    show_blocked boolean NOT NULL,
    show_missions boolean NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);
