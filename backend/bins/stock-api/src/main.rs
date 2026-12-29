//! Le serveur de stock doit prouver l’identité de sa base avant de répondre au poste.
#[tokio::main]
async fn main() -> std::process::ExitCode {
    platform::report(start().await)
}

/// Je refuse un réglage illisible avant toute connexion à la base de l’entreprise.
async fn start() -> Result<(), platform::Failure> {
    // Seul le lanceur local fournit le canal privé du poste. Les installations
    // intranet et hébergées ne proposent jamais de session Windows implicite.
    let args = std::env::args_os().skip(1).collect::<Vec<_>>();
    if matches!(args.as_slice(), [mode] if mode == "--desktop") {
        return stock_api::desktop::serve().await;
    }
    if !args.is_empty() {
        return Err(platform::Failure::Config);
    }
    let limit = std::env::var_os("DONJ_STOCK_LOGIN_LIMIT_PER_MINUTE")
        .map(|value| value.into_string().map_err(|_| platform::Failure::Config))
        .transpose()?;
    let policy = stock_api::LoginPolicy::parse(limit.as_deref())?;
    let mode = setting("DONJ_STOCK_MFA_POLICY")?;
    let raw = setting("DONJ_STOCK_MFA_KEY")?.map(zeroize::Zeroizing::new);
    let factor =
        stock_api::Factor::parse(mode.as_deref(), raw.as_ref().map(|value| value.as_str()))?;
    drop(raw);
    // Les échanges entre logiciels sont désactivés par défaut et ne sont
    // jamais montés dans le serveur privé du poste Windows.
    let enabled = setting("INTEGRATION_API_ENABLED")?;
    let pepper = setting("INTEGRATION_API_KEY_PEPPER")?.map(zeroize::Zeroizing::new);
    let integration = stock_api::IntegrationSettings::parse(
        enabled.as_deref(),
        pepper.as_ref().map(|value| value.as_str()),
    )?;
    drop(pepper);
    platform::serve_checked(
        stock_api::SCHEMA,
        stock_api::secured_routes(policy, factor.clone())
            .merge(stock_api::integration_routes(integration)),
        factor.requirement,
        async |ctx| factor.verify(ctx).await,
    )
    .await
}

/// Un paramètre absent est distinct d'une chaîne impossible à lire sur le poste.
fn setting(name: &str) -> Result<Option<String>, platform::Failure> {
    std::env::var_os(name)
        .map(|v| v.into_string().map_err(|_| platform::Failure::Config))
        .transpose()
}
