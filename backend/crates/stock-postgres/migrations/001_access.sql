-- Je conserve un compte nominatif pour rattacher les anciens mouvements à leur auteur.
CREATE TABLE public.accounts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    username text UNIQUE NOT NULL CHECK (username ~ '^[a-z0-9._-]{3,64}$'),
    display_name text NOT NULL CHECK(length(btrim(display_name)) BETWEEN 1 AND 100),
    password_hash text CHECK (password_hash LIKE '$argon2id$%'),
    roles text[] NOT NULL CHECK (cardinality(roles) BETWEEN 1 AND 5
        AND roles <@ ARRAY['READ_ONLY','OPERATOR','FORKLIFT_DRIVER','STOCK_MANAGER','ADMIN']),
    -- Le rôle principal simplifie les diagnostics. Les actions métier vérifient
    -- tous les rôles, y compris un cariste également chargé des réceptions.
    role text GENERATED ALWAYS AS (CASE
        WHEN 'ADMIN'=ANY(roles) THEN 'ADMIN'
        WHEN 'STOCK_MANAGER'=ANY(roles) THEN 'STOCK_MANAGER'
        WHEN 'FORKLIFT_DRIVER'=ANY(roles) THEN 'FORKLIFT_DRIVER'
        WHEN 'OPERATOR'=ANY(roles) THEN 'OPERATOR'
        ELSE 'READ_ONLY' END) STORED,
    active boolean NOT NULL DEFAULT true,
    CHECK(NOT active OR password_hash IS NOT NULL),
    version bigint NOT NULL DEFAULT 1 CHECK(version>0)
);
-- Le navigateur possède les deux secrets. Une copie de cette table ne contient que leurs empreintes.
CREATE TABLE public.sessions (
    token_hash bytea PRIMARY KEY CHECK(octet_length(token_hash)=32),
    csrf_hash bytea NOT NULL CHECK(octet_length(csrf_hash)=32),
    account_id uuid NOT NULL REFERENCES public.accounts(id),
    account_version bigint NOT NULL,
    expires_at timestamptz NOT NULL
);
CREATE INDEX session_owner ON public.sessions(account_id);
CREATE INDEX session_expiry ON public.sessions(expires_at);

-- Chaque compte ne possède qu'un lien valable à la fois. Une nouvelle demande
-- remplace l'empreinte précédente et l'audit conserve les actions nominatives.
CREATE TABLE public.access_links (
    account_id uuid PRIMARY KEY REFERENCES public.accounts(id),
    token_hash bytea NOT NULL UNIQUE CHECK(octet_length(token_hash)=32),
    purpose text NOT NULL CHECK(purpose IN ('INVITE','RECOVERY')),
    expires_at timestamptz NOT NULL
);
