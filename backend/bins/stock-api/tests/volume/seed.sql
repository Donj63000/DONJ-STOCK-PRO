-- Je produis une volumétrie fixe pour tester les lectures. Ce scénario ne mesure
-- pas la réception métier par l'API. Seul le test R18 charge ces données et
-- les contraintes, les déclencheurs et les index restent actifs.
SET LOCAL statement_timeout = '60s';
SET LOCAL lock_timeout = '3s';

-- Le second scénario est sélectionné uniquement dans la transaction du banc.
-- Son dépôt NORD n'a plus qu'une place. Les codes d'allée se répètent par site.
INSERT INTO public.sites(code,name) VALUES ('TEST','Site fictif de volumétrie');
INSERT INTO public.sites(code,name)
SELECT 'NORD','Dépôt de contrôle' WHERE current_setting('donj.two_sites',true)='on';
INSERT INTO public.zones(site_id,code,name) SELECT id,'VOL','Réserve de test' FROM public.sites;
INSERT INTO public.pallet_supports(label,width_mm,depth_mm,height_mm)
VALUES ('Support de test',1200,800,150);
INSERT INTO public.quantity_units(label) VALUES ('pièce');
INSERT INTO public.products(reference,name,unit_id)
SELECT 'VOL-'||lpad(n::text,3,'0'),'Article fictif '||n,u.id
FROM public.quantity_units u CROSS JOIN generate_series(1,100) AS articles(n);

-- 50 allées de 50 travées de 5 niveaux et 10 profondeurs. Comme dans le
-- générateur d'essai, les intervalles en demi-millimètres entourent les cases.
WITH plan AS (
    SELECT a,b,1000+(b-1)*1500 AS x,500+(a-1)*13000 AS y
    FROM generate_series(1,50) AS aisles(a) CROSS JOIN generate_series(1,50) AS bays(b)
)
INSERT INTO public.racks(site_id,zone_id,zone_ordinal,code,mode,levels,depths,available,
    attested,attested_by,attestation_source,limit_g,geometry_defaults,x_span,y_span,z_span)
SELECT z.site_id,z.id,z.ordinal,s.code||'-VOL-A'||a||'-'||lpad(b::text,2,'0'),'FREE',5,10,true,
    true,actor.id,'Simulation de volumétrie',30000000,
    jsonb_build_object('levels',5,'depths',10,'locationWidthMm',1300,'locationDepthMm',1000,
        'locationHeightMm',1800,'locationMaxWeightKg','800','xOriginMm',x,'yOriginMm',y,
        'zOriginMm',1000,'xStepMm',0,'yStepMm',1100,'zStepMm',2000),
    int8range(2*x-1300,2*x+1300),int8range(2*y-1000,2*y+20800),int8range(200,19800)
FROM plan CROSS JOIN public.zones z JOIN public.sites s ON s.id=z.site_id CROSS JOIN public.accounts actor
WHERE actor.username='volume' AND (current_setting('donj.two_sites',true) IS DISTINCT FROM 'on'
    OR a<=CASE WHEN s.code='NORD' THEN 20 ELSE 30 END);

INSERT INTO public.locations(rack_id,code,level_no,depth_no,width_mm,depth_mm,height_mm,
    limit_g,x_mm,y_mm,z_mm)
SELECT r.id,r.code||'-N'||n||'-P'||lpad(d::text,2,'0'),n,d,1300,1000,1800,800000,
    (r.geometry_defaults->>'xOriginMm')::integer,
    (r.geometry_defaults->>'yOriginMm')::integer+(d-1)*1100,1000+(n-1)*2000
FROM public.racks r CROSS JOIN generate_series(1,5) AS levels(n)
                   CROSS JOIN generate_series(1,10) AS depths(d);

-- Chaque niveau laisse P09 et P10 libres. Le numéro dépend de l'adresse,
-- jamais d'un UUID ou de l'ordre physique des lignes. Les dates décalées
-- d'une microseconde rendent également vérifiable l'ordre des pages.
WITH positions AS (
    SELECT l.id, split_part(r.code,'-',1) AS site,
           substring(split_part(r.code,'-',3) FROM 2)::integer AS aisle,
           split_part(r.code,'-',4)::integer AS bay,l.level_no,l.depth_no
    FROM public.locations l JOIN public.racks r ON r.id=l.rack_id
), places AS (
    SELECT id,row_number() OVER (ORDER BY site,aisle,bay,level_no,depth_no) AS n
    FROM positions
    WHERE CASE
        WHEN current_setting('donj.two_sites',true) IS DISTINCT FROM 'on' THEN depth_no<=8
        WHEN site='NORD' THEN (aisle,bay,level_no,depth_no)<>(20,50,5,10)
        ELSE depth_no<=CASE WHEN aisle<=10 THEN 8 ELSE 6 END
            OR (aisle,bay,level_no,depth_no)=(30,50,5,7)
    END
)
INSERT INTO public.pallets(code,created_at,location_id,status,gross_g,width_mm,depth_mm,height_mm,support_id)
SELECT 'PAL-2026-'||lpad(n::text,6,'0'),now()-(100000-n)*interval '1 microsecond',
    places.id,'IN_STOCK',220000,s.width_mm,s.depth_mm,1200,s.id
FROM places CROSS JOIN public.pallet_supports s;

-- Le support pèse 20 kg en plus des 200 kg nets. La quantité est exprimée
-- en millièmes de pièce et reste indépendante de la mesure de masse.
INSERT INTO public.pallet_lines(pallet_id,line_no,reference,unit_id,unit,quantity_milli,net_g,lot_number,dlc)
SELECT p.id,1,product.reference,u.id,u.label,50000,200000,'LOT-'||left(right(p.code,6),4),
    CASE WHEN current_setting('donj.two_sites',true)='on' THEN current_date+(right(p.code,6)::integer%360)-15 END
FROM public.pallets p JOIN public.products product
    ON product.reference='VOL-'||lpad((1+(right(p.code,6)::integer-1)%100)::text,3,'0')
JOIN public.quantity_units u ON u.id=product.unit_id;

-- L'événement et l'audit partagent l'identité de l'auteur et du mouvement.
-- Les codes de la demande permettent de distinguer ces créations synthétiques.
WITH entries AS MATERIALIZED (
    SELECT gen_random_uuid() AS movement,p.id,p.code,p.location_id,p.created_at,l.code AS destination
    FROM public.pallets p JOIN public.locations l ON l.id=p.location_id
), created AS (
    INSERT INTO public.movements(id,pallet_id,actor_id,to_id,kind,intention,request,result,happened_at)
    SELECT e.movement,e.id,a.id,e.location_id,'CREATE',gen_random_uuid(),
        jsonb_build_object('volumeTest',true,'palletCode',e.code,'toLocationCode',e.destination),
        jsonb_build_object('movementId',e.movement,'palletId',e.id,'palletCode',e.code,
            'toLocationId',e.location_id,'toLocationCode',e.destination),e.created_at
    FROM entries e CROSS JOIN public.accounts a WHERE a.username='volume'
    RETURNING id,pallet_id,actor_id,happened_at
)
INSERT INTO public.audit_events(actor_id,operation,subject_id,details,happened_at)
SELECT actor_id,'CREATE',id,jsonb_build_object('volumeTest',true,'palletId',pallet_id),happened_at
FROM created;

-- Les lectures suivent immédiatement le chargement. Je mets les statistiques
-- à jour pour ne pas tester un plan établi quand les tables étaient vides.
ANALYZE public.racks, public.locations, public.products, public.pallets,
    public.pallet_lines, public.movements, public.audit_events;
