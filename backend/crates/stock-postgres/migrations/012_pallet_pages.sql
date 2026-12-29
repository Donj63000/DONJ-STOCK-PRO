-- La liste d'accueil et les pages suivantes utilisent la même clé de tri.
-- L'identifiant départage les créations qui partagent le même horodatage.
CREATE INDEX pallet_page_order ON public.pallets(created_at DESC,id DESC);
