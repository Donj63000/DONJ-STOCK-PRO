-- Chaque entreprise définit les caractéristiques de ses palettes. Un archivage
-- ne supprime ni une ancienne affectation ni la trace du responsable.
CREATE TABLE public.pallet_characteristics (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    label text NOT NULL CHECK(length(btrim(label)) BETWEEN 1 AND 80 AND public.catalogue_key(label)<>''),
    version integer NOT NULL DEFAULT 1 CHECK(version>0),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    archived_at timestamptz,
    archived_by uuid REFERENCES public.accounts(id),
    archive_reason text CHECK(length(btrim(archive_reason)) BETWEEN 1 AND 240),
    CHECK(num_nonnulls(archived_at,archived_by,archive_reason) IN (0,3))
);
-- Une restauration et une création concurrentes ne peuvent pas rendre le même
-- libellé actif deux fois, même si les espaces ou les accents diffèrent.
CREATE UNIQUE INDEX characteristic_active_label
ON public.pallet_characteristics(public.catalogue_key(label)) WHERE archived_at IS NULL;

-- Chaque palette possède dix places logiques distinctes. Les deux contraintes
-- interdisent un doublon de caractéristique et une onzième affectation.
CREATE TABLE public.pallet_characteristic_assignments (
    pallet_id uuid NOT NULL REFERENCES public.pallets(id),
    characteristic_id uuid NOT NULL REFERENCES public.pallet_characteristics(id),
    slot_no smallint NOT NULL CHECK(slot_no BETWEEN 1 AND 10),
    created_by uuid NOT NULL REFERENCES public.accounts(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (pallet_id,characteristic_id),
    UNIQUE(pallet_id,slot_no)
);
CREATE INDEX assigned_characteristics ON public.pallet_characteristic_assignments(characteristic_id,pallet_id);

-- Les lectures de stock et de carte réutilisent les mêmes libellés, y compris
-- les valeurs archivées qui restent associées aux palettes déjà réceptionnées.
-- Cette fonction s'exécute avec les droits de lecture du compte qui l'appelle.
CREATE FUNCTION public.pallet_traits(target uuid) RETURNS jsonb
LANGUAGE SQL STABLE PARALLEL SAFE SET search_path = pg_catalog AS $$
    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'id',c.id,'label',c.label,'archivedAt',c.archived_at)
        ORDER BY lower(c.label COLLATE pg_catalog.pg_unicode_fast),c.id),'[]'::jsonb)
    FROM public.pallet_characteristic_assignments a
    JOIN public.pallet_characteristics c ON c.id=a.characteristic_id
    WHERE a.pallet_id=target
$$;
