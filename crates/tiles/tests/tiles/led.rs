//! Where a check of an agent is led to. That one which goes sees whoever comes is tested from outside, as it takes a
//! workspace (`e2e/api/boards/probe.test.ts`).

use crate::hub::Hub;

#[tokio::test]
async fn who_was_led_here_by_no_check_finds_nothing_however_they_come() {
    let hub = Hub::with_people().await;
    for wants in ["empty", "document"] {
        let got = hub.gets("/probe/nothing", &[("sec-fetch-dest", wants)]).await;
        assert_eq!((got.status, got.text().as_str(), got.header("cache-control"), got.header("x-robots-tag")), (404, "not found", "no-store", "noindex, nofollow"));
    }
    for _ in 2..120 {
        assert_eq!(hub.gets("/probe/%ff", &[]).await.status, 404);
    }
    let refused = hub.gets("/probe/nothing", &[]).await;
    assert_eq!((refused.status, refused.header("retry-after")), (429, "60"));
    hub.clock.move_by(60_001);
    assert_eq!(hub.gets("/probe/nothing", &[]).await.status, 404);
}
