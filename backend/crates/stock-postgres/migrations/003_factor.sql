-- Je conserve uniquement la clé chiffrée de l'authentificateur. Une préparation
-- de dix minutes appartient à une seule session. La confirmation consomme son
-- premier pas et révoque tous les accès déjà ouverts, dans la même transaction.
ALTER TABLE public.accounts
    ADD COLUMN mfa_box bytea CHECK(octet_length(mfa_box)=48),
    ADD COLUMN mfa_pending_until timestamptz,
    ADD COLUMN mfa_session bytea CHECK(octet_length(mfa_session)=32),
    ADD COLUMN mfa_last_step bigint CHECK(mfa_last_step>=0),
    ADD COLUMN mfa_reset boolean NOT NULL DEFAULT false,
    ADD CONSTRAINT valid_factor_state CHECK (
        (mfa_box IS NULL AND mfa_last_step IS NULL AND mfa_pending_until IS NULL AND mfa_session IS NULL)
        OR (mfa_box IS NOT NULL AND mfa_last_step IS NULL AND mfa_pending_until IS NOT NULL AND mfa_session IS NOT NULL)
        OR (mfa_box IS NOT NULL AND mfa_last_step IS NOT NULL AND mfa_pending_until IS NULL AND mfa_session IS NULL AND NOT mfa_reset)
    );

-- La possession du second facteur ne se déduit jamais de la simple existence
-- d'une session. Un changement de politique peut restreindre une session en cours.
ALTER TABLE public.sessions ADD COLUMN mfa_verified boolean NOT NULL DEFAULT false;
