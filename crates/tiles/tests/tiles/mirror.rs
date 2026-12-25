//! The scripts that tiles load.

use tilee_kit::secrets;

use crate::hub::Hub;

const SCRIPT: &str = "/npm/three@0.170.0/build/three.module.min.js";
const TEXT: &str = "export const three = 3;";

/// A hub that has fetched a script.
async fn hub() -> Hub {
    let hub = Hub::with_people().await;
    let sha256 = secrets::hash(TEXT);
    std::fs::create_dir_all(hub.data().join("tile-libraries")).unwrap();
    std::fs::write(hub.data().join("tile-libraries").join(&sha256), TEXT).unwrap();
    hub.sql(&format!("INSERT INTO tile_library_files (path, state, bytes, sha256, reason, at, retry_at) VALUES ('{SCRIPT}', 'kept', {}, '{sha256}', '', 0, 0)", TEXT.len())).await;
    hub
}

#[tokio::test]
async fn a_script_is_kept_by_a_browser_for_good_and_is_nothing_but_a_script() {
    let hub = hub().await;
    let got = hub.gets(SCRIPT, &[("sec-fetch-dest", "script"), ("origin", "null")]).await;
    assert_eq!((got.status, got.text().as_str(), got.header("content-type")), (200, TEXT, "text/javascript; charset=utf-8"));
    assert_eq!((got.header("cache-control"), got.header("access-control-allow-origin")), ("public, max-age=31536000, immutable", "*"));
    assert_eq!((got.header("content-security-policy"), got.header("x-content-type-options")), ("default-src 'none'; frame-ancestors 'none'; sandbox", "nosniff"));
    let etag = format!("\"{}\"", secrets::hash(TEXT));
    let held = hub.gets(SCRIPT, &[("if-none-match", &etag)]).await;
    assert_eq!((held.status, held.body.len(), held.header("etag")), (304, 0, etag.as_str()));

    // A page, a frame and a worker that stays are no tile that loads a script.
    for wants in ["document", "iframe", "worker", "serviceworker"] {
        assert_eq!(hub.gets(SCRIPT, &[("sec-fetch-dest", wants)]).await.refused(), 403, "{wants}");
    }
    assert_eq!(hub.gets(SCRIPT, &[("service-worker", "script")]).await.refused(), 403);
}

#[tokio::test]
async fn what_the_hub_does_not_have_it_does_not_fetch_for_a_request() {
    let hub = hub().await;
    for nothing in ["/npm/other@1.0.0/index.js", "/gh/a/b@1/c.js", "/ajax/libs/a/1.0.0/b.js", "/npm/three", &format!("{SCRIPT}?v=2"), "/npm/%2e%2e/%2e%2e/sessions-secret"] {
        assert_eq!(hub.gets(nothing, &[]).await.refused(), 404, "{nothing}");
    }
}

#[tokio::test]
async fn one_who_loads_too_many_waits() {
    let hub = hub().await;
    for _ in 0..1200 {
        assert_eq!(hub.gets("/npm/other@1.0.0/index.js", &[]).await.status, 404);
    }
    let refused = hub.gets(SCRIPT, &[]).await;
    assert_eq!((refused.refused(), refused.header("retry-after")), (429, "60"));
    hub.clock.move_by(60_001);
    assert_eq!(hub.gets(SCRIPT, &[]).await.status, 200);
}

#[tokio::test]
async fn a_workspace_gets_the_script_for_a_tile_that_it_has_drawn() {
    let hub = hub().await;
    let path = |path: &str| format!("/api/workspace/scripts{path}");
    let got = hub.answers_with(&[], "bw_anna", "GET", &path(SCRIPT), Vec::new()).await;
    assert_eq!((got.status, got.text().as_str(), got.header("content-type")), (200, TEXT, "text/javascript; charset=utf-8"));
    for nothing in ["/npm/other@1.0.0/index.js", "/npm/%2e%2e/%2e%2e/sessions-secret", "/sessions-secret"] {
        assert_eq!(hub.asks("bw_anna", "GET", &path(nothing), "").await.0, 404, "{nothing}");
    }
    assert_eq!(hub.asks("anna", "GET", &path(SCRIPT), "").await.0, 403);
}
