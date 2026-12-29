//! Je simule la relève de cinquante lecteurs sur la base temporaire d'entreprise.
//! Les postes partagent le même routeur et ses limites de connexion. Je compare
//! les identités et les nombres de traces sans imprimer de secret de session.

use super::{call, login};
use axum::Router;
use serde_json::{Value, json};
use sqlx::PgPool;
use std::sync::Arc;
use tokio::{sync::Barrier, task::JoinSet};
use uuid::Uuid;

const READERS: usize = 50;

/// Le compte initial de cette recette possède un secret aléatoire. Je réutilise
/// son empreinte uniquement dans cette base éphémère, sans la lire côté client.
async fn accounts(owner: &PgPool) -> Vec<(Uuid, String)> {
    let rows = sqlx::query_as::<_, (Uuid, String)>(
        "INSERT INTO public.accounts(username,display_name,password_hash,roles)
         SELECT 'releve-'||n,'Lecteur de recette '||n,a.password_hash,ARRAY['READ_ONLY']
         FROM public.accounts a CROSS JOIN generate_series(1,$1::integer) AS serie(n)
         WHERE a.username='direction' AND a.active AND a.role='ADMIN'
         RETURNING id,username",
    )
    .bind(READERS as i32)
    .fetch_all(owner)
    .await
    .unwrap_or_else(|_| panic!("Impossible de préparer les lecteurs de la recette"));
    assert_eq!(rows.len(), READERS);
    rows
}

/// Je contrôle les sessions encore utilisables et les connexions nominatives.
/// Le nombre de comptes distincts exclut cinquante réussites sur un seul compte.
async fn verify_evidence(owner: &PgPool, ids: &[Uuid]) {
    let sessions = sqlx::query_as::<_, (i64, i64, i64, i64)>(
        "SELECT count(*),count(DISTINCT s.account_id),count(DISTINCT s.token_hash),
                count(DISTINCT s.csrf_hash)
         FROM public.sessions s JOIN public.accounts a ON a.id=s.account_id
         WHERE a.id=ANY($1::uuid[]) AND a.active AND a.version=s.account_version
           AND s.expires_at>now()",
    )
    .bind(ids)
    .fetch_one(owner)
    .await
    .unwrap();
    let expected = READERS as i64;
    assert_eq!(sessions, (expected, expected, expected, expected));
    let audit = sqlx::query_as::<_, (i64, i64, i64)>(
        "SELECT count(*),count(DISTINCT actor_id),count(*) FILTER(WHERE subject_id=actor_id)
         FROM public.audit_events WHERE operation='LOGIN' AND actor_id=ANY($1::uuid[])",
    )
    .bind(ids)
    .fetch_one(owner)
    .await
    .unwrap();
    assert_eq!(audit, (expected, expected, expected));
}

/// La première barrière donne le même départ à toutes les connexions, sans réessai.
/// Je réutilise la barrière avant la lecture pour détecter une session qu'une
/// connexion plus récente aurait remplacée. Chaque poste consulte la palette déplacée.
pub async fn check_shift(app: &Router, owner: &PgPool, password: &str, code: &str, location: &str) {
    let readers = accounts(owner).await;
    let ids: Vec<_> = readers.iter().map(|(id, _)| *id).collect();
    let barrier = Arc::new(Barrier::new(READERS));
    let secret: Arc<str> = Arc::from(password);
    let mut tasks = JoinSet::new();
    for (id, name) in readers {
        let app = app.clone();
        let barrier = Arc::clone(&barrier);
        let secret = Arc::clone(&secret);
        let path = format!("/pallets/{code}");
        let destination = location.to_owned();
        tasks.spawn(async move {
            barrier.wait().await;
            let session = login(&app, &name, &secret).await;
            barrier.wait().await;
            let (status, view, _) =
                call(&app, "GET", "/auth/session", Some(&session), Value::Null).await;
            assert_eq!(status, 200);
            assert!(view["user"]["id"] == json!(id));
            assert!(view["user"]["username"] == name);
            assert!(view["user"]["roles"] == json!(["READ_ONLY"]));
            assert!(!session.csrf.is_empty() && view["csrfToken"] == session.csrf);
            let (status, stock, _) = call(&app, "GET", &path, Some(&session), Value::Null).await;
            assert_eq!(status, 200);
            assert!(stock["currentLocationCode"] == destination);
        });
    }
    // Au premier échec, la destruction du groupe interrompt aussi les postes
    // encore en attente à la seconde barrière.
    while let Some(result) = tasks.join_next().await {
        assert!(result.is_ok(), "Un poste n’a pas terminé la relève");
    }
    verify_evidence(owner, &ids).await;
}
