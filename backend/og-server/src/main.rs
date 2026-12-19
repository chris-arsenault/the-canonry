use og_server::{AppState, router};

#[tokio::main]
async fn main() -> Result<(), lambda_http::Error> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .json()
        .with_target(false)
        .init();

    let s3_bucket = std::env::var("S3_BUCKET").expect("S3_BUCKET env var required");
    let site_url = std::env::var("SITE_URL").expect("SITE_URL env var required");

    tracing::info!(s3_bucket = %s3_bucket, site_url = %site_url, "og-server starting");

    let aws_config = aws_config::load_defaults(aws_config::BehaviorVersion::latest()).await;
    let s3_client = aws_sdk_s3::Client::new(&aws_config);

    let state = AppState::new(s3_client, s3_bucket, site_url);
    let app = router(state);
    lambda_http::run(app).await
}
