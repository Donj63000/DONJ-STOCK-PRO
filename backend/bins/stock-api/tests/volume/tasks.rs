//! Je traverse le vrai routeur Axum pour chacune des tâches métier simulées.
//! Les adresses de réception, de sortie et de déplacement ne se recouvrent
//! pas. Un refus est donc un écart de recette, jamais un succès de charge.
use super::http::{Session, call};
use axum::Router;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

pub(super) struct Fixture {
    pub site: Uuid,
    zone: Uuid,
    support: Uuid,
    products: Vec<Uuid>,
}
impl Fixture {
    /// Le générateur crée les codes directement. J'avance donc le compteur de
    /// cette seule base d'essai pour que la réception émette le numéro suivant.
    pub async fn load(owner: &PgPool) -> Self {
        sqlx::query("SELECT setval('public.pallet_code_seq',100000,true)")
            .execute(owner)
            .await
            .unwrap();
        let (site,zone,support)=sqlx::query_as::<_,(Uuid,Uuid,Uuid)>(
        "SELECT z.site_id,z.id,s.id FROM public.zones z CROSS JOIN public.pallet_supports s WHERE z.code='VOL'")
        .fetch_one(owner).await.unwrap();
        let products = sqlx::query_scalar("SELECT id FROM public.products ORDER BY reference")
            .fetch_all(owner)
            .await
            .unwrap();
        assert_eq!(products.len(), 100);
        Self {
            site,
            zone,
            support,
            products,
        }
    }
}

pub(super) const NAMES: [&str; 5] = [
    "consultation",
    "déplacement",
    "réception",
    "sortie",
    "synthèse",
];
pub(super) const PERIOD: [u64; 5] = [8, 45, 60, 60, 20];
pub(super) const STAFF: [usize; 5] = [20, 15, 5, 5, 5];
pub(super) const ROLES: [&str; 5] = [
    "READ_ONLY",
    "FORKLIFT_DRIVER",
    "OPERATOR",
    "FORKLIFT_DRIVER",
    "STOCK_MANAGER",
];

/// Chaque groupe garde ses numéros de supports tout au long des quatre cycles.
pub(super) fn group(account: usize) -> (usize, usize) {
    let mut local = account;
    for (g, count) in STAFF.into_iter().enumerate() {
        if local < count {
            return (g, local);
        }
        local -= count;
    }
    unreachable!("Compte inconnu")
}

type Checked<T> = Result<T, u16>;

pub(super) struct Terminal<'a> {
    pub app: &'a Router,
    pub session: &'a Session,
    pub stock: &'a Fixture,
}

impl Terminal<'_> {
    /// Je distingue un échec HTTP de l'erreur 0, qui indique une réponse
    /// techniquement réussie mais ne correspondant pas à la tâche attendue.
    async fn send(&self, path: &str, data: Value) -> Checked<Value> {
        let (method, expected) = if data.is_null() {
            ("GET", 200)
        } else {
            ("POST", 201)
        };
        let (status, result, _) = call(self.app, method, path, Some(self.session), data).await;
        if status != expected {
            return Err(status);
        }
        Ok(result)
    }

    pub async fn execute(&self, account: usize, index: usize) -> Checked<()> {
        let (kind, local) = group(account);
        match kind {
            0 => {
                // Les 20 lecteurs alternent les fiches et ne consultent jamais les
                // articles que les caristes font sortir pendant la mesure.
                let n = 30001 + (index * 20 + local) % 30000;
                let code = format!("PAL-2026-{n:06}");
                let item = self
                    .send(&format!("/api/pallets/{code}"), Value::Null)
                    .await?;
                let rack = format!(
                    "TEST-VOL-A{}-{:02}-N{}-P{:02}",
                    (n - 1) / 2000 + 1,
                    (n - 1) / 40 % 50 + 1,
                    (n - 1) / 8 % 5 + 1,
                    (n - 1) % 8 + 1
                );
                ensure(
                    item["code"] == code
                        && item["status"] == "IN_STOCK"
                        && item["currentLocationCode"] == rack,
                )
            }
            1 => self.movement(local, index).await,
            2 => self.receive(index * 5 + local).await,
            3 => self.exit(index * 5 + local).await,
            _ => {
                let product = self.stock.products[(index * 5 + local) % 100];
                let page = self
                    .send(
                        &format!(
                            "/api/stock-summary?siteId={}&productId={product}",
                            self.stock.site
                        ),
                        Value::Null,
                    )
                    .await?;
                ensure(
                    page["total"] == 1
                        && page["items"][0]["productId"] == json!(product)
                        && page["items"][0]["physical"]
                            .as_str()
                            .is_some_and(|s| s.parse::<f64>().is_ok_and(|v| v > 0.0)),
                )
            }
        }
    }

    /// Chaque geste alterne entre deux adresses du même rack libre. La version
    /// confirme le nombre de déplacements réellement effectués sur la palette.
    async fn movement(&self, local: usize, index: usize) -> Checked<()> {
        let code = format!("PAL-2026-{:06}", 1 + local * 40);
        let first = format!("TEST-VOL-A1-{:02}-N1-P01", local + 1);
        let last = format!("TEST-VOL-A1-{:02}-N1-P09", local + 1);
        let (from, to) = if index.is_multiple_of(2) {
            (first, last)
        } else {
            (last, first)
        };
        let path = format!("/api/pallets/{code}");
        let input = json!({"expectedVersion":index+1,"expectedSourceLocationCode":from,
             "toLocationCode":to,"idempotencyKey":Uuid::new_v4()});
        let result = self.send(&format!("{path}/move"), input).await?;
        ensure(
            result["toLocationCode"] == to
                && result["fromLocationCode"] == from
                && result["palletCode"] == code,
        )?;
        let checked = self.send(&path, Value::Null).await?;
        ensure(
            checked["currentLocationCode"] == to
                && checked["version"] == index + 2
                && checked["lastMovementType"] == "MOVE",
        )
    }

    /// Je réceptionne directement sur une case libre des allées A2 à A4.
    /// La relecture confirme la position et la quantité commerciale du support.
    async fn receive(&self, index: usize) -> Checked<()> {
        let slot = format!(
            "TEST-VOL-A{}-{:02}-N{}-P09",
            2 + index / 250,
            1 + (index / 5) % 50,
            1 + index % 5
        );
        let request = json!({"siteId":self.stock.site,"zoneId":self.stock.zone,"idempotencyKey":Uuid::new_v4(),
        "locationCode":slot,"palletSupportId":self.stock.support,"palletCharacteristicIds":[],
        "grossWeightKg":"220","heightMm":1200,"items":[{"productId":self.stock.products[0],
        "quantity":"50","netWeightKg":"200","lotNumber":format!("REC-{index:04}")}]});
        let result = self.send("/api/pallets", request).await?;
        let code = result["pallet"]["code"].as_str().ok_or(0u16)?;
        let checked = self
            .send(&format!("/api/pallets/{code}"), Value::Null)
            .await?;
        ensure(
            checked["currentLocationCode"] == slot
                && checked["items"][0]["quantity"] == "50.000"
                && checked["lastMovementType"] == "CREATE",
        )
    }

    /// Les numéros 70 001 à 93 961 désignent des lots distincts par article.
    /// Le préparateur propose, réserve, démarre et confirme la sortie. Les deux
    /// valeurs simulant la lecture sont calculées indépendamment de la réponse.
    async fn exit(&self, index: usize) -> Checked<()> {
        let n = 70001 + index * 40;
        let code = format!("PAL-2026-{n:06}");
        let slot = format!(
            "TEST-VOL-A{}-{:02}-N1-P01",
            1 + (n - 1) / 2000,
            1 + (n - 1) / 40 % 50
        );
        let request = json!({"siteId":self.stock.site,"productId":self.stock.products[(n-1)%100],
       "targetQuantity":50,"maxAlternatives":0,"lotNumber":format!("LOT-{:04}",n/100)});
        let options = self.send("/api/pallets/exit-proposals", request).await?;
        let plan = &options["recommendation"];
        ensure(plan["palletCount"] == 1 && plan["selectedPallets"][0]["code"] == code)?;
        let intent = json!({"request":options["request"],"proposalId":plan["proposalId"],"planId":plan["id"],
       "selectedPalletCodes":[code],"idempotencyKey":Uuid::new_v4(),"reason":"Sortie synthétique de recette"});
        let created = self.send("/api/pallet-exit-missions", intent).await?;
        let mission = created["mission"]["code"].as_str().ok_or(0u16)?;
        let path = format!("/api/pallet-exit-missions/{mission}");
        let active = self
            .send(
                &format!("{path}/start"),
                json!({"expectedMissionVersion":1,"idempotencyKey":Uuid::new_v4()}),
            )
            .await?;
        ensure(active["mission"]["nextInstruction"]["palletCode"] == code)?;
        let result = self
            .send(
                &format!("{path}/ship-target"),
                json!({"expectedMissionVersion":2,
       "idempotencyKey":Uuid::new_v4(),"palletCode":code,
       "verification":{"mode":"SCAN","palletCode":code,"locationCode":slot}}),
            )
            .await?;
        ensure(
            result["mission"]["status"] == "CLOSED"
                && result["mission"]["shippedPalletCodes"] == json!([code]),
        )
    }
}

fn ensure(ok: bool) -> Checked<()> {
    if ok { Ok(()) } else { Err(0) }
}
