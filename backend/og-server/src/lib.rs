use std::collections::HashMap;
use std::sync::Arc;

use axum::Router;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::get;
use serde::Deserialize;
use tokio::sync::OnceCell;

// ── OG metadata types (deserialized from og-metadata.json) ──────────

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OgMetadata {
    pub site_name: String,
    pub default_image: String,
    pub locale: String,
    pub theme_color: String,
    pub routes: HashMap<String, RouteOg>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteOg {
    pub title: String,
    pub description: String,
    pub image: Option<String>,
    pub image_width: Option<u32>,
    pub image_height: Option<u32>,
    pub image_alt: Option<String>,
    #[serde(rename = "type")]
    pub og_type: String,
}

// ── Cached S3 resources ─────────────────────────────────────────────

struct CachedResources {
    /// index.html with existing OG tags stripped, split at the insertion point.
    html_before: String,
    html_after: String,
    metadata: OgMetadata,
}

// ── App state ───────────────────────────────────────────────────────

#[derive(Clone)]
pub struct AppState {
    s3_client: aws_sdk_s3::Client,
    s3_bucket: String,
    site_url: String,
    cached: Arc<OnceCell<CachedResources>>,
}

impl AppState {
    pub fn new(s3_client: aws_sdk_s3::Client, s3_bucket: String, site_url: String) -> Self {
        Self {
            s3_client,
            s3_bucket,
            site_url,
            cached: Arc::new(OnceCell::new()),
        }
    }
}

// ── S3 fetch helpers ────────────────────────────────────────────────

async fn fetch_s3_text(client: &aws_sdk_s3::Client, bucket: &str, key: &str) -> String {
    let resp = client
        .get_object()
        .bucket(bucket)
        .key(key)
        .send()
        .await
        .unwrap_or_else(|e| panic!("failed to fetch s3://{bucket}/{key}: {e}"));
    let bytes = resp
        .body
        .collect()
        .await
        .unwrap_or_else(|e| panic!("failed to read body of s3://{bucket}/{key}: {e}"));
    String::from_utf8(bytes.to_vec())
        .unwrap_or_else(|e| panic!("s3://{bucket}/{key} is not valid UTF-8: {e}"))
}

/// Strip existing OG / Twitter / description meta tags from HTML and split
/// at the `</head>` boundary so we can insert dynamic OG tags.
pub fn prepare_template(html: &str) -> (String, String) {
    let mut kept_lines = Vec::new();
    for line in html.lines() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("<meta property=\"og:")
            || trimmed.starts_with("<meta name=\"twitter:")
            || trimmed.starts_with("<meta name=\"description\"")
            || trimmed.starts_with("<meta name=\"theme-color\"")
            // Also strip static <title> — we'll generate a dynamic one
            || trimmed.starts_with("<title>")
        {
            continue;
        }
        kept_lines.push(line);
    }
    let clean = kept_lines.join("\n");

    // Split at </head>
    if let Some(pos) = clean.find("</head>") {
        let before = &clean[..pos];
        let after = &clean[pos..];
        (before.to_string(), after.to_string())
    } else {
        // Fallback: inject before </html> or just append
        (clean, String::new())
    }
}

async fn load_resources(state: &AppState) -> &CachedResources {
    state
        .cached
        .get_or_init(|| async {
            tracing::info!("loading resources from S3");
            let html = fetch_s3_text(&state.s3_client, &state.s3_bucket, "index.html").await;
            let meta_json =
                fetch_s3_text(&state.s3_client, &state.s3_bucket, "og-metadata.json").await;
            let metadata: OgMetadata = serde_json::from_str(&meta_json)
                .unwrap_or_else(|e| panic!("failed to parse og-metadata.json: {e}"));
            let (html_before, html_after) = prepare_template(&html);
            tracing::info!(
                routes = metadata.routes.len(),
                "resources loaded, template prepared"
            );
            CachedResources {
                html_before,
                html_after,
                metadata,
            }
        })
        .await
}

// ── HTML rendering ──────────────────────────────────────────────────

pub fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

pub fn build_og_html(
    site_url: &str,
    path: &str,
    meta: &OgMetadata,
    route: Option<&RouteOg>,
) -> String {
    let title;
    let description;
    let image;
    let image_width;
    let image_height;
    let image_alt;
    let og_type;

    match route {
        Some(r) => {
            title = r.title.as_str();
            description = r.description.as_str();
            image = r.image.as_deref().unwrap_or(&meta.default_image);
            image_width = r.image_width;
            image_height = r.image_height;
            image_alt = r.image_alt.as_deref().unwrap_or(title);
            og_type = r.og_type.as_str();
        }
        None => {
            title = &meta.site_name;
            description = "";
            image = &meta.default_image;
            image_width = None;
            image_height = None;
            image_alt = meta.site_name.as_str();
            og_type = "website";
        }
    }

    let esc_title = html_escape(title);
    let esc_desc = html_escape(description);
    let esc_image = html_escape(image);
    let esc_image_alt = html_escape(image_alt);
    let url = html_escape(&format!("{site_url}{path}"));

    let mut tags = Vec::with_capacity(20);

    // Title
    tags.push(format!(
        "<title>{esc_title} | {}</title>",
        html_escape(&meta.site_name)
    ));

    // Theme color
    tags.push(format!(
        "<meta name=\"theme-color\" content=\"{}\" />",
        html_escape(&meta.theme_color)
    ));

    // Meta description
    if !description.is_empty() {
        tags.push(format!(
            "<meta name=\"description\" content=\"{esc_desc}\" />"
        ));
    }

    // OpenGraph
    tags.push(format!(
        "<meta property=\"og:title\" content=\"{esc_title}\" />"
    ));
    if !description.is_empty() {
        tags.push(format!(
            "<meta property=\"og:description\" content=\"{esc_desc}\" />"
        ));
    }
    tags.push(format!(
        "<meta property=\"og:image\" content=\"{esc_image}\" />"
    ));
    if let Some(w) = image_width {
        tags.push(format!(
            "<meta property=\"og:image:width\" content=\"{w}\" />"
        ));
    }
    if let Some(h) = image_height {
        tags.push(format!(
            "<meta property=\"og:image:height\" content=\"{h}\" />"
        ));
    }
    tags.push(format!(
        "<meta property=\"og:image:alt\" content=\"{esc_image_alt}\" />"
    ));
    tags.push(format!("<meta property=\"og:url\" content=\"{url}\" />"));
    tags.push(format!(
        "<meta property=\"og:type\" content=\"{og_type}\" />"
    ));
    tags.push(format!(
        "<meta property=\"og:site_name\" content=\"{}\" />",
        html_escape(&meta.site_name)
    ));
    tags.push(format!(
        "<meta property=\"og:locale\" content=\"{}\" />",
        html_escape(&meta.locale)
    ));

    // Twitter Card
    let twitter_card = if image_width.is_some() {
        "summary_large_image"
    } else {
        "summary"
    };
    tags.push(format!(
        "<meta name=\"twitter:card\" content=\"{twitter_card}\" />"
    ));
    tags.push(format!(
        "<meta name=\"twitter:title\" content=\"{esc_title}\" />"
    ));
    if !description.is_empty() {
        tags.push(format!(
            "<meta name=\"twitter:description\" content=\"{esc_desc}\" />"
        ));
    }
    tags.push(format!(
        "<meta name=\"twitter:image\" content=\"{esc_image}\" />"
    ));
    tags.push(format!(
        "<meta name=\"twitter:image:alt\" content=\"{esc_image_alt}\" />"
    ));

    tags.join("\n")
}

// ── Request handler ─────────────────────────────────────────────────

async fn handle_request(
    State(state): State<AppState>,
    req: axum::extract::Request,
) -> axum::response::Response {
    let path = req.uri().path().to_string();
    tracing::info!(path = %path, "request");

    let res = load_resources(&state).await;

    // Strip leading slash for route lookup
    let route_slug = path.trim_start_matches('/');
    let route = res.metadata.routes.get(route_slug);

    let og_html = build_og_html(&state.site_url, &path, &res.metadata, route);
    let html = format!("{}\n{}\n{}", res.html_before, og_html, res.html_after);

    let cache_control = if route_slug.is_empty() {
        "public, s-maxage=3600, max-age=0"
    } else {
        "public, s-maxage=86400, max-age=0"
    };

    (
        StatusCode::OK,
        [
            ("content-type", "text/html; charset=utf-8"),
            ("cache-control", cache_control),
        ],
        html,
    )
        .into_response()
}

pub fn router(state: AppState) -> Router {
    Router::new()
        .fallback(get(handle_request))
        .with_state(state)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn html_escape_escapes_special_characters() {
        assert_eq!(
            html_escape(r#"A & "B" <C>"#),
            "A &amp; &quot;B&quot; &lt;C&gt;"
        );
    }

    #[test]
    fn prepare_template_strips_static_og_and_splits_at_head_close() {
        let html = "<html>\n<head>\n  <title>Old</title>\n  <meta property=\"og:title\" content=\"Old\" />\n  <link rel=\"stylesheet\" href=\"app.css\" />\n</head>\n<body>ok</body>\n</html>";
        let (before, after) = prepare_template(html);
        assert!(before.contains("app.css"));
        assert!(!before.contains("<title>"));
        assert!(!before.contains("og:title"));
        assert!(after.starts_with("</head>"));
    }

    #[test]
    fn build_og_html_uses_route_overrides_and_defaults() {
        let meta = OgMetadata {
            site_name: "The Ice Remembers".into(),
            default_image: "https://example.com/default.png".into(),
            locale: "en_US".into(),
            theme_color: "#112233".into(),
            routes: HashMap::new(),
        };
        let route = RouteOg {
            title: "Chronicle & Tale".into(),
            description: "A \"story\"".into(),
            image: Some("https://example.com/custom.png".into()),
            image_width: Some(1200),
            image_height: Some(630),
            image_alt: None,
            og_type: "article".into(),
        };

        let rendered = build_og_html("https://example.com", "/tale", &meta, Some(&route));
        assert!(rendered.contains("<title>Chronicle &amp; Tale | The Ice Remembers</title>"));
        assert!(rendered.contains("content=\"summary_large_image\""));
        assert!(rendered.contains("content=\"https://example.com/tale\""));

        let fallback = build_og_html("https://example.com", "/", &meta, None);
        assert!(fallback.contains("content=\"summary\""));
        assert!(fallback.contains("content=\"https://example.com/default.png\""));
    }
}
