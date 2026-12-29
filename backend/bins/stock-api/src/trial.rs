//! Je prépare volontairement un dépôt fictif dans une installation d'essai neuve.
//! Les palettes passent par les contrôles métier. Un seul commit publie ensemble
//! les adresses, le stock, ses premières traces et la preuve de fin de préparation.

mod persistent;

use platform::{Failure, Identity, Service};
use serde_json::json;
use sqlx::{PgConnection, PgPool};
use stock_domain::{
    DimensionsMm, Mass, Pallet, PalletLine, Position, Quantity, check_admission,
    validate_composition,
};
use stock_postgres::physical::grid;
use uuid::Uuid;

const FREE: &str = "DEPOT-RESERVE-A1-01";
const LIFO: &str = "DEPOT-RESERVE-B1-01";
const LEVELS: u8 = 2;
const DEPTHS: u8 = 4;

/// Une référence, son unité, les millièmes d'unité et la masse nette mesurée en grammes.
/// Le générateur garde les mesures indépendantes des quantités commerciales.
struct Item(&'static str, &'static str, i64, i64);

/// Les numéros et les emplacements stables rendent le parcours d'essai reproductible.
struct Example {
    number: u16,
    rack: &'static str,
    position: Position,
    height_mm: u32,
    gross_g: u64,
    items: &'static [Item],
}

/// J'occupe les cases profondes dans l'ordre réel. La palette 6 bloque 4 et 5.
/// En accès libre, la troisième case de N1 permet de déplacer la palette 1 ou 2.
const EXAMPLES: &[Example] = &[
    Example {
        number: 1,
        rack: FREE,
        position: Position { level: 1, depth: 1 },
        height_mm: 1200,
        gross_g: 218_000,
        items: &[Item("CARTON-40", "pièce", 800_000, 200_000)],
    },
    Example {
        number: 2,
        rack: FREE,
        position: Position { level: 1, depth: 2 },
        height_mm: 1040,
        gross_g: 162_000,
        items: &[Item("FILM-50", "rouleau", 48_000, 144_000)],
    },
    Example {
        number: 3,
        rack: FREE,
        position: Position { level: 2, depth: 2 },
        height_mm: 980,
        gross_g: 104_000,
        items: &[
            Item("CARTON-40", "pièce", 200_000, 50_000),
            Item("FILM-50", "rouleau", 12_000, 36_000),
        ],
    },
    Example {
        number: 4,
        rack: LIFO,
        position: Position { level: 1, depth: 4 },
        height_mm: 1250,
        gross_g: 378_000,
        items: &[Item("PROFIL-20", "mètre", 450_000, 360_000)],
    },
    Example {
        number: 5,
        rack: LIFO,
        position: Position { level: 2, depth: 4 },
        height_mm: 1140,
        gross_g: 298_000,
        items: &[Item("PROFIL-20", "mètre", 350_000, 280_000)],
    },
    Example {
        number: 6,
        rack: LIFO,
        position: Position { level: 1, depth: 3 },
        height_mm: 950,
        gross_g: 218_400,
        items: &[Item("PROFIL-20", "mètre", 250_500, 200_400)],
    },
];

impl Example {
    /// Le code suit la palette même après un changement de rack.
    fn code(&self) -> String {
        format!("PAL-2026-{:06}", self.number)
    }

    /// Je vérifie exactement la composition qui sera enregistrée, y compris sur la palette mixte.
    fn pallet(&self) -> Result<Pallet, Failure> {
        let gross_mass = Mass::from_grams(self.gross_g);
        let lines: Vec<_> = self
            .items
            .iter()
            .map(|item| PalletLine {
                quantity: Quantity::from_milli(item.2 as u64),
                net_mass: Some(Mass::from_grams(item.3 as u64)),
            })
            .collect();
        validate_composition(&lines, gross_mass).map_err(|_| Failure::Incompatible)?;
        Ok(Pallet {
            id: None,
            gross_mass,
            category_id: None,
            dimensions: DimensionsMm {
                width: 1200,
                depth: 800,
                height: self.height_mm,
            },
        })
    }
}

/// L’essai éphémère et les contrôles de référence gardent les six palettes des racks.
pub async fn populate(owner: &PgPool, id: Identity) -> Result<(), Failure> {
    populate_mode(owner, id, false).await
}

/// Les deux paquets persistants ajoutent les quais et la décision qualité dès
/// l’installation. Une démo déjà utilisée ne doit jamais être enrichie après coup.
pub async fn populate_persistent(owner: &PgPool, id: Identity) -> Result<(), Failure> {
    populate_mode(owner, id, true).await
}

/// Aucun dossier ou paramètre de l'ancienne application ne participe au choix du dépôt.
/// Le verrou sérialise les demandes, y compris face à une autre écriture du stock.
async fn populate_mode(owner: &PgPool, id: Identity, persistent: bool) -> Result<(), Failure> {
    if id.service != Service::Stock || id.mode != "trial" || id.id.is_nil() {
        return Err(Failure::Incompatible);
    }
    let mut tx = owner.begin().await?;
    let confirmed = sqlx::query_scalar::<_, bool>(
        "SELECT service='STOCK' AND mode='trial' AND installation_id=$1
            AND runtime_role<>current_user FROM public.donj_identity WHERE singleton FOR UPDATE",
    )
    .bind(id.id)
    .fetch_optional(&mut *tx)
    .await?;
    if confirmed != Some(true) {
        return Err(Failure::Incompatible);
    }
    sqlx::query(
        "LOCK TABLE public.accounts, public.company_settings, public.sites, public.zones,
            public.products, public.product_batches, public.quantity_units, public.pallet_supports, public.catalogue_entries,
            public.pallet_characteristics, public.pallet_characteristic_assignments,
            public.receipts, public.receiving_positions,
            public.racks, public.locations, public.pallets,
            public.pallet_lines, public.movements, public.audit_events IN SHARE ROW EXCLUSIVE MODE",
    )
    .execute(&mut *tx)
    .await?;
    // Un nouvel utilisateur ou une nouvelle palette ajoutés pendant la démonstration
    // ne doivent ni réinitialiser les données ni invalider la preuve du chargement initial.
    let populated = already_populated(&mut tx, id.id).await?;
    if persistent {
        persistent::verify(&mut tx, id.id, populated).await?;
    }
    if populated {
        tx.commit().await?;
        return Ok(());
    }
    let admins = sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM public.accounts WHERE active AND role='ADMIN' LIMIT 2",
    )
    .fetch_all(&mut *tx)
    .await?;
    let [actor] = admins.as_slice() else {
        return Err(Failure::Incompatible);
    };
    let site = Uuid::new_v4();
    // Toute donnée saisie par une entreprise interdit l’installation d’un catalogue fictif.
    let catalogue_exists=sqlx::query_scalar::<_,bool>("SELECT EXISTS(SELECT FROM public.products)
        OR EXISTS(SELECT FROM public.quantity_units) OR EXISTS(SELECT FROM public.pallet_supports)
        OR EXISTS(SELECT FROM public.catalogue_entries)
        OR EXISTS(SELECT FROM public.pallet_characteristics)
        OR EXISTS(SELECT FROM public.pallet_characteristic_assignments)
        OR EXISTS(SELECT FROM public.receipts) OR EXISTS(SELECT FROM public.receiving_positions)
        OR EXISTS(SELECT FROM public.sites) OR EXISTS(SELECT FROM public.company_settings WHERE company_name IS NOT NULL)")
        .fetch_one(&mut *tx).await?;
    if catalogue_exists {
        return Err(Failure::Incompatible);
    }
    sqlx::query("UPDATE public.company_settings SET company_name='Démonstration DONJ STOCK PRO',version=version+1")
        .execute(&mut *tx).await?;
    sqlx::query(
        "INSERT INTO public.sites(id,code,name) VALUES($1,'DEPOT','Dépôt de démonstration')",
    )
    .bind(site)
    .execute(&mut *tx)
    .await?;
    sqlx::query("INSERT INTO public.zones(site_id,code,name) VALUES($1,'RESERVE','Réserve')")
        .bind(site)
        .execute(&mut *tx)
        .await?;
    sqlx::query("INSERT INTO public.pallet_supports(label,width_mm,depth_mm) VALUES('Palette 1200 × 800',1200,800)")
        .execute(&mut *tx).await?;
    for (reference, name, unit) in [
        ("CARTON-40", "Carton de conditionnement", "pièce"),
        ("FILM-50", "Film d’emballage", "rouleau"),
        ("PROFIL-20", "Profilé aluminium", "mètre"),
    ] {
        sqlx::query(
            "WITH u AS (INSERT INTO public.quantity_units(label) VALUES($1) RETURNING id)
            INSERT INTO public.products(reference,name,unit_id) SELECT $2,$3,id FROM u",
        )
        .bind(unit)
        .bind(reference)
        .bind(name)
        .execute(&mut *tx)
        .await?;
    }
    let free = create_rack(&mut tx, site, FREE, "FREE", *actor).await?;
    let lifo = create_rack(&mut tx, site, LIFO, "SINGLE_SIDE_LIFO", *actor).await?;
    for sample in EXAMPLES {
        let rack = match sample.rack {
            FREE => free,
            LIFO => lifo,
            _ => return Err(Failure::Incompatible),
        };
        receive(&mut tx, *actor, id.id, rack, sample).await?;
    }
    if persistent {
        persistent::enrich(&mut tx, *actor, id.id, site).await?;
    }
    sqlx::query(
        "INSERT INTO public.audit_events(actor_id,operation,subject_id) VALUES($1,'TRIAL_POPULATED',$2)"
    ).bind(*actor).bind(id.id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(())
}

/// Sans marqueur, le moindre objet métier interdit la préparation. Après un premier
/// succès, je vérifie l'origine des palettes sans exiger qu'elles soient restées au même endroit.
async fn already_populated(db: &mut PgConnection, installation: Uuid) -> Result<bool, Failure> {
    let markers = sqlx::query_scalar::<_, Uuid>(
        "SELECT subject_id FROM public.audit_events WHERE operation='TRIAL_POPULATED' LIMIT 2",
    )
    .fetch_all(&mut *db)
    .await?;
    if markers.is_empty() {
        let empty = sqlx::query_scalar::<_, bool>(
            "SELECT NOT EXISTS(SELECT FROM public.racks)
                AND NOT EXISTS(SELECT FROM public.locations)
                AND NOT EXISTS(SELECT FROM public.pallets)
                AND NOT EXISTS(SELECT FROM public.pallet_lines)
                AND NOT EXISTS(SELECT FROM public.movements)",
        )
        .fetch_one(&mut *db)
        .await?;
        return if empty {
            Ok(false)
        } else {
            Err(Failure::Incompatible)
        };
    }
    if markers != [installation] {
        return Err(Failure::Incompatible);
    }
    let codes: Vec<_> = EXAMPLES.iter().map(Example::code).collect();
    let valid = sqlx::query_scalar::<_, bool>(
        "SELECT (SELECT count(*)=2 AND count(DISTINCT site_id)=1
                    FROM public.racks WHERE code IN ($1,$2))
            AND (SELECT count(*)=$3 FROM public.locations l JOIN public.racks r ON r.id=l.rack_id WHERE r.code IN ($1,$2))
            AND (SELECT count(*)=cardinality($4::text[]) FROM public.pallets WHERE code=ANY($4))
            AND (SELECT count(DISTINCT p.id)=cardinality($4) FROM public.pallets p
                 JOIN public.movements m ON m.pallet_id=p.id AND m.kind='CREATE'
                 JOIN public.audit_events a ON a.subject_id=m.id AND a.operation='CREATE' AND a.actor_id=m.actor_id
                 WHERE m.request->>'trialInstallationId'=$5 AND m.request->>'palletCode'=p.code AND p.code=ANY($4))"
    ).bind(FREE).bind(LIFO).bind(i64::from(LEVELS)*i64::from(DEPTHS)*2)
        .bind(codes).bind(installation.to_string()).fetch_one(&mut *db).await?;
    if !valid {
        return Err(Failure::Incompatible);
    }
    Ok(true)
}

/// Les dimensions et capacités sont exclusivement celles du scénario fictif.
/// Je crée toutes les cases, y compris les places libres, avant de calculer les admissions.
async fn create_rack(
    db: &mut PgConnection,
    site: Uuid,
    code: &str,
    mode: &str,
    actor: Uuid,
) -> Result<i64, Failure> {
    let x = if code == FREE { 1000_i32 } else { 5000_i32 };
    // Dans le seul exemple B1 neuf, je déclare explicitement un passage au sol.
    // À 900 mm du sol, le centre de la case de 1 800 mm place le bas à zéro.
    // A1 reste sur lisses. Une installation déjà peuplée ne passe jamais ici.
    let ground = code == LIFO && mode == "SINGLE_SIDE_LIFO";
    let z = if ground { 900_i32 } else { 1000_i32 };
    // Les bornes en demi-millimètres englobent la première et la dernière case.
    let id = sqlx::query_scalar::<_, i64>(
        "INSERT INTO public.racks(site_id,code,mode,levels,depths,available,attested,ground,limit_g,
           zone_id,zone_ordinal,x_span,y_span,z_span,attestation_source,attested_by,geometry_defaults)
         SELECT $1,$2,$3,$4,$5,true,true,$9,4000000,id,ordinal,
           int8range(2*$6::integer-1300,2*$6::integer+1300),int8range(0,8600),
           int8range(2*$10::integer-1800,2*$10::integer+5800),
           'Données fictives de démonstration',$7,$8
         FROM public.zones WHERE site_id=$1 RETURNING id"
    ).bind(site).bind(code).bind(mode).bind(i16::from(LEVELS)).bind(i16::from(DEPTHS))
        .bind(x).bind(actor)
        .bind(json!({"levels":LEVELS,"depths":DEPTHS,"locationWidthMm":1300,"locationDepthMm":1000,
          "locationHeightMm":1800,"locationMaxWeightKg":"800","xOriginMm":x,"yOriginMm":500,
          "zOriginMm":z,"xStepMm":0,"yStepMm":1100,"zStepMm":2000}))
        .bind(ground).bind(z)
        .fetch_one(&mut *db).await?;
    sqlx::query(
        "INSERT INTO public.locations(rack_id,code,level_no,depth_no,width_mm,depth_mm,height_mm,limit_g,x_mm,y_mm,z_mm)
         SELECT $1,$2::text||'-N'||n||'-P'||lpad(p::text,2,'0'),n,p,1300,1000,1800,800000,
           $5::integer, 500+(p-1)*1100, $6::integer+(n-1)*2000
         FROM generate_series(1,$3::integer) n CROSS JOIN generate_series(1,$4::integer) p"
    ).bind(id).bind(code).bind(i32::from(LEVELS)).bind(i32::from(DEPTHS))
        .bind(x).bind(z).execute(&mut *db).await?;
    Ok(id)
}

/// Je relis la grille réelle après chaque palette pour appliquer l'ordre LIFO et la charge totale.
/// L'historique de création, le détail des lignes et l'audit sont indissociables du placement.
async fn receive(
    db: &mut PgConnection,
    actor: Uuid,
    installation: Uuid,
    rack_id: i64,
    sample: &Example,
) -> Result<(), Failure> {
    let pallet = sample.pallet()?;
    let rack = grid(db, rack_id).await?;
    check_admission(&rack.rack, &rack.slots, sample.position, &pallet)
        .map_err(|_| Failure::Incompatible)?;
    let (to, address) = sqlx::query_as::<_, (Uuid, String)>(
        "SELECT id,code FROM public.locations WHERE rack_id=$1 AND level_no=$2 AND depth_no=$3",
    )
    .bind(rack_id)
    .bind(i16::from(sample.position.level))
    .bind(i16::from(sample.position.depth))
    .fetch_one(&mut *db)
    .await?;
    let code = sample.code();
    let pallet_id = sqlx::query_scalar::<_, Uuid>(
        "INSERT INTO public.pallets(code,location_id,status,gross_g,width_mm,depth_mm,height_mm,support_id)
         VALUES($1,$2,'IN_STOCK',$3,$4,$5,$6,(SELECT id FROM public.pallet_supports)) RETURNING id",
    )
    .bind(&code)
    .bind(to)
    .bind(pallet.gross_mass.as_grams() as i64)
    .bind(pallet.dimensions.width as i32)
    .bind(pallet.dimensions.depth as i32)
    .bind(pallet.dimensions.height as i32)
    .fetch_one(&mut *db)
    .await?;
    let mut lines = Vec::new();
    for (index, Item(reference, unit, quantity, net)) in sample.items.iter().enumerate() {
        // Deux lots de cartons pour distinguer le produit du lot. Le film
        // et les profilés partagent chacun un lot entre plusieurs palettes.
        let lot = if *reference == "CARTON-40" {
            format!("ESSAI-CARTON-{}", sample.number)
        } else {
            format!("ESSAI-{reference}")
        };
        sqlx::query(
            // Le même lot sur deux palettes permet une décision qualité
            // vérifiable. Les bases d'entreprise restent initialement vides.
            "INSERT INTO public.pallet_lines(pallet_id,line_no,reference,unit,quantity_milli,net_g,unit_id,lot_number)
             VALUES($1,$2,$3,$4,$5,$6,(SELECT unit_id FROM public.products WHERE reference=$3),$7)",
        )
        .bind(pallet_id)
        .bind((index + 1) as i16)
        .bind(*reference)
        .bind(*unit)
        .bind(*quantity)
        .bind(*net)
        .bind(&lot)
        .execute(&mut *db)
        .await?;
        lines.push(json!({"reference":reference,"unit":unit,"quantityMilli":quantity,"netG":net,"lotNumber":lot}));
    }
    let movement = Uuid::new_v4();
    let request = json!({"trialInstallationId":installation,"palletCode":code,"toLocationCode":address,
        "grossG":sample.gross_g,"heightMm":sample.height_mm,"lines":lines});
    let result = json!({"movementId":movement,"palletId":pallet_id,"palletCode":code,
        "toLocationId":to,"toLocationCode":address});
    sqlx::query(
        "INSERT INTO public.movements(id,pallet_id,actor_id,to_id,kind,intention,request,result)
         VALUES($1,$2,$3,$4,'CREATE',$5,$6,$7)",
    )
    .bind(movement)
    .bind(pallet_id)
    .bind(actor)
    .bind(to)
    .bind(Uuid::new_v4())
    .bind(request)
    .bind(result)
    .execute(&mut *db)
    .await?;
    sqlx::query(
        "INSERT INTO public.audit_events(actor_id,operation,subject_id) VALUES($1,'CREATE',$2)",
    )
    .bind(actor)
    .bind(movement)
    .execute(&mut *db)
    .await?;
    Ok(())
}
