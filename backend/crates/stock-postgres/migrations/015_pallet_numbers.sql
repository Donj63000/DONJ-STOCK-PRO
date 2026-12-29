-- J'ouvre la plage suivante du compteur global, sans toucher à sa valeur courante.
-- Les anciens numéros, les références de mouvements et les étiquettes restent identiques.
ALTER SEQUENCE public.pallet_code_seq MAXVALUE 999999999 NO CYCLE;

-- LPAD tronque les nombres plus longs que la largeur demandée. Dès le million,
-- je conserve donc tous les chiffres. L'année UTC ne remet jamais la séquence à zéro.
CREATE FUNCTION public.format_pallet_code(issued_at timestamptz, serial_no bigint)
RETURNS text LANGUAGE sql STABLE STRICT SET search_path = pg_catalog AS $$
    SELECT CASE WHEN serial_no BETWEEN 1 AND 999999999 THEN
        'PAL-' || to_char(issued_at AT TIME ZONE 'UTC','YYYY') || '-' ||
        CASE WHEN serial_no < 1000000 THEN lpad(serial_no::text,6,'0') ELSE serial_no::text END
    END
$$;

-- Le même numéro n'a qu'une écriture possible. Un zéro supplémentaire au début
-- d'un nouveau code ne doit jamais pouvoir créer une deuxième identité visuelle.
ALTER TABLE public.pallets ADD CONSTRAINT pallet_code_format
    CHECK (code ~ '^PAL-[0-9]{4}-([0-9]{6}|[1-9][0-9]{6,8})$');
ALTER TABLE public.label_print_jobs ADD CONSTRAINT pallet_label_code_format
    CHECK (label_type <> 'PALLET' OR target_code ~ '^PAL-[0-9]{4}-([0-9]{6}|[1-9][0-9]{6,8})$');
