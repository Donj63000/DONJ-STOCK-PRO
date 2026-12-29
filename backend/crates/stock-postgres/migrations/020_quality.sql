-- Le même couple produit et lot peut se rencontrer sur plusieurs sites.
-- Je distingue le statut commun du lot de l'état constaté sur chaque ligne.
-- Libérer un lot ne répare jamais une ligne ou une palette abîmée.
CREATE TABLE public.product_batches (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    reference text NOT NULL REFERENCES public.products(reference),
    lot_number text NOT NULL CHECK (length(btrim(lot_number)) BETWEEN 1 AND 64),
    dlc date,
    quality_status text NOT NULL DEFAULT 'OK' CHECK (quality_status IN ('OK','BLOCKED','DAMAGED','QUARANTINE')),
    version integer NOT NULL DEFAULT 1 CHECK(version>0),
    UNIQUE(reference,lot_number),
    UNIQUE(id,reference,lot_number)
);
CREATE INDEX batches_by_lot ON public.product_batches(lot_number,reference);

-- Je refuse de choisir une date arbitraire si deux anciennes lignes sont
-- contradictoires. L'initialisation est transactionnelle et conserve l'original.
INSERT INTO public.product_batches(reference,lot_number,dlc)
    SELECT DISTINCT reference,lot_number,dlc FROM public.pallet_lines WHERE lot_number IS NOT NULL;
ALTER TABLE public.pallet_lines ADD COLUMN batch_id uuid REFERENCES public.product_batches(id);
UPDATE public.pallet_lines l SET batch_id=b.id FROM public.product_batches b
    WHERE b.reference=l.reference AND b.lot_number=l.lot_number;
ALTER TABLE public.pallet_lines
    ADD CONSTRAINT coherent_batch CHECK ((lot_number IS NULL)=(batch_id IS NULL)),
    ADD CONSTRAINT exact_batch FOREIGN KEY(batch_id,reference,lot_number)
        REFERENCES public.product_batches(id,reference,lot_number);
CREATE INDEX batch_pallets ON public.pallet_lines(batch_id,pallet_id) WHERE batch_id IS NOT NULL;

-- Toute nouvelle ligne rejoint un lot réel. Une arrivée concurrente ne doit
-- ni rétablir un lot bloqué ni remplacer une date déjà portée par les étiquettes.
CREATE FUNCTION public.attach_batch() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
    batch public.product_batches%ROWTYPE;
BEGIN
    IF NEW.lot_number IS NULL THEN RETURN NEW; END IF;
    INSERT INTO public.product_batches(reference,lot_number,dlc)
    VALUES(NEW.reference,NEW.lot_number,NEW.dlc)
    ON CONFLICT(reference,lot_number) DO NOTHING;
    SELECT * INTO STRICT batch FROM public.product_batches
        WHERE reference=NEW.reference AND lot_number=NEW.lot_number FOR SHARE;
    IF batch.quality_status<>'OK' OR (NEW.dlc IS NOT NULL AND batch.dlc IS DISTINCT FROM NEW.dlc)
        OR (NEW.batch_id IS NOT NULL AND NEW.batch_id<>batch.id) THEN
        RAISE EXCEPTION 'Lot indisponible ou différent' USING ERRCODE='23514';
    END IF;
    NEW.batch_id:=batch.id;
    NEW.dlc:=batch.dlc;
    RETURN NEW;
END;
$$;
CREATE TRIGGER assign_batch BEFORE INSERT ON public.pallet_lines
FOR EACH ROW EXECUTE FUNCTION public.attach_batch();

-- Seules les lectures passent par cette vue. Un état local non conforme
-- reste prioritaire. Les rôles ne reçoivent aucun droit d'écriture sur la vue.
CREATE VIEW public.stock_contents WITH (security_invoker=true) AS
SELECT l.pallet_id,l.line_no,l.reference,l.unit,l.unit_id,l.lot_number,l.dlc,l.quantity_milli,
    l.net_g,l.retired_at,l.batch_id,l.quality_status AS line_quality_status,
    b.quality_status AS batch_quality_status,
    CASE WHEN l.quality_status<>'OK' THEN l.quality_status ELSE coalesce(b.quality_status,'OK') END AS quality_status
FROM public.pallet_lines l LEFT JOIN public.product_batches b ON b.id=l.batch_id;

-- Je garde la liste des lots au moment de chaque mouvement. Pour une
-- ancienne opération, seule sa preuve explicite fait foi. Sa composition
-- actuelle ne suffit pas pour déduire ce qui était sur la palette hier.
CREATE TABLE public.movement_batches (
    movement_id uuid NOT NULL REFERENCES public.movements(id),
    batch_id uuid NOT NULL REFERENCES public.product_batches(id),
    PRIMARY KEY (movement_id,batch_id)
);
CREATE INDEX batch_history ON public.movement_batches(batch_id,movement_id);
INSERT INTO public.movement_batches(movement_id,batch_id)
    SELECT DISTINCT m.id,b.id FROM public.movements m
    CROSS JOIN LATERAL jsonb_array_elements(m.result#>'{pallet,items}') line
    JOIN public.product_batches b ON b.reference=line->>'productReference'
        AND b.lot_number=coalesce(line->>'batchLotNumber',line->>'lotNumber');

CREATE FUNCTION public.record_batch_history() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
    INSERT INTO public.movement_batches(movement_id,batch_id)
    SELECT DISTINCT m.id,l.batch_id FROM added_movements m
    JOIN public.pallet_lines l ON l.pallet_id=m.pallet_id
    WHERE l.retired_at IS NULL AND l.batch_id IS NOT NULL;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.record_batch_history() FROM PUBLIC;
CREATE TRIGGER link_movement_batches AFTER INSERT ON public.movements
REFERENCING NEW TABLE AS added_movements FOR EACH STATEMENT EXECUTE FUNCTION public.record_batch_history();
CREATE TRIGGER batch_history_preserved BEFORE UPDATE OR DELETE OR TRUNCATE ON public.movement_batches
FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_history_change();
