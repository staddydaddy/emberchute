//! EmberChute: the optional API password.

use freefall_sim_kernel::{Config, Duration, Sim};
use freefall_tb::http::{HttpClient, Method, Response};
use serde_json::json;

use super::{device_config, join_access_point, post_config, setup_sim};
use crate::device_config::{DeviceConfig, api_password};

const PASSWORD: &str = "smoke-ring-42";

fn get_with(sim: &mut Sim, http: &HttpClient, path: &str, auth: Option<&str>) -> Response {
    let header = auth.map(|a| format!("Bearer {a}"));
    let headers: Vec<(&str, &str)> = header
        .iter()
        .map(|h| ("Authorization", h.as_str()))
        .collect();
    http.request(sim, Method::GET, path, &headers, None)
        .unwrap_or_else(|e| panic!("GET {path}: {e}"))
}

fn post_with(
    sim: &mut Sim,
    http: &HttpClient,
    path: &str,
    body: &serde_json::Value,
    auth: Option<&str>,
) -> Response {
    let header = auth.map(|a| format!("Bearer {a}"));
    let mut headers = vec![("Content-Type", "application/json")];
    if let Some(h) = &header {
        headers.push(("Authorization", h.as_str()));
    }
    let body = body.to_string();
    http.request(sim, Method::POST, path, &headers, Some(body.as_bytes()))
        .unwrap_or_else(|e| panic!("POST {path}: {e}"))
}

/// Sets the password over the (still open) API.
fn lock(sim: &mut Sim, http: &HttpClient) {
    let mut config = http.get(sim, "/api/config").json();
    assert_eq!(config["api_password_set"], false, "{config}");
    config["api_password"] = json!(PASSWORD);
    post_config(sim, http, &config);
}

#[freefall_test::test]
fn api_is_open_until_a_password_is_set() {
    let (mut sim, _tb) = setup_sim(Config::default(), None);
    let (_client, http) = join_access_point(&mut sim);
    assert_eq!(http.get(&mut sim, "/api/status").status, 200);
    let config = http.get(&mut sim, "/api/config").json();
    assert_eq!(config["api_password_set"], false);
    assert!(config.get("api_password").is_none(), "{config}");
    assert!(device_config().api_password.as_str().is_empty());
}

#[freefall_test::test]
fn a_set_password_locks_every_api_endpoint_but_not_the_page() {
    let (mut sim, _tb) = setup_sim(Config::default(), None);
    let (_client, http) = join_access_point(&mut sim);
    lock(&mut sim, &http);
    assert_eq!(device_config().api_password.as_str(), PASSWORD);

    for path in [
        "/api/status",
        "/api/control",
        "/api/config",
        "/api/history",
        "/api/raw",
        "/api/wifi_scan",
    ] {
        assert_eq!(get_with(&mut sim, &http, path, None).status, 401, "{path} open");
        assert_eq!(
            get_with(&mut sim, &http, path, Some("wrong-password")).status,
            401,
            "{path} took a wrong password"
        );
    }
    let ok = get_with(&mut sim, &http, "/api/status", Some(PASSWORD));
    assert_eq!(ok.status, 200);
    assert!(ok.json()["power_on"].is_boolean());

    // Commands are refused, and do nothing, without the password.
    let on = json!({"power_on": true, "set_temp_c": 120.0});
    assert_eq!(post_with(&mut sim, &http, "/api/control", &on, None).status, 401);
    assert_eq!(
        post_with(&mut sim, &http, "/api/reboot", &json!({}), Some("nope-nope")).status,
        401
    );
    sim.run_for(Duration::from_secs(1));
    let status = get_with(&mut sim, &http, "/api/status", Some(PASSWORD)).json();
    assert_eq!(status["power_on"], false, "{status}");

    // With it, they work.
    assert_eq!(
        post_with(&mut sim, &http, "/api/control", &on, Some(PASSWORD)).status,
        200
    );
    sim.run_for(Duration::from_millis(500));
    let status = get_with(&mut sim, &http, "/api/status", Some(PASSWORD)).json();
    assert_eq!(status["power_on"], true, "{status}");

    // The web page itself still loads, so it can ask for the password.
    assert_eq!(http.get(&mut sim, "/").status, 200);
    // So does CORS preflight, which browsers send without credentials.
    let preflight = http
        .request(&mut sim, Method::OPTIONS, "/api/control", &[], None)
        .unwrap();
    assert_ne!(preflight.status, 401);
}

#[freefall_test::test]
fn config_never_returns_the_password_and_keeps_it_when_omitted() {
    let (mut sim, _tb) = setup_sim(Config::default(), None);
    let (_client, http) = join_access_point(&mut sim);
    lock(&mut sim, &http);

    let response = get_with(&mut sim, &http, "/api/config", Some(PASSWORD));
    assert!(!response.text().contains(PASSWORD), "password leaked");
    let mut config = response.json();
    assert_eq!(config["api_password_set"], true);

    // An ordinary config change (no api_password field) keeps it.
    config["gain_i"] = json!(0.6);
    assert_eq!(
        post_with(&mut sim, &http, "/api/config", &config, Some(PASSWORD)).status,
        200
    );
    sim.run_for(Duration::from_secs(1));
    assert_eq!(device_config().pid_config.gain_i, 0.6);
    assert_eq!(device_config().api_password.as_str(), PASSWORD);
}

#[freefall_test::test]
fn password_can_be_changed_and_turned_off() {
    let (mut sim, _tb) = setup_sim(Config::default(), None);
    let (_client, http) = join_access_point(&mut sim);
    lock(&mut sim, &http);

    let mut config = get_with(&mut sim, &http, "/api/config", Some(PASSWORD)).json();
    config["api_password"] = json!("new-pass-123");
    assert_eq!(
        post_with(&mut sim, &http, "/api/config", &config, Some(PASSWORD)).status,
        200
    );
    sim.run_for(Duration::from_secs(1));
    assert_eq!(get_with(&mut sim, &http, "/api/status", Some(PASSWORD)).status, 401);
    assert_eq!(
        get_with(&mut sim, &http, "/api/status", Some("new-pass-123")).status,
        200
    );

    config["api_password"] = json!(null);
    assert_eq!(
        post_with(&mut sim, &http, "/api/config", &config, Some("new-pass-123")).status,
        200
    );
    sim.run_for(Duration::from_secs(1));
    assert_eq!(http.get(&mut sim, "/api/status").status, 200);
    assert_eq!(http.get(&mut sim, "/api/config").json()["api_password_set"], false);
}

#[freefall_test::test]
fn unusable_passwords_are_refused() {
    let (mut sim, _tb) = setup_sim(Config::default(), None);
    let (_client, http) = join_access_point(&mut sim);
    let current = http.get(&mut sim, "/api/config").json();
    for bad in ["short", "has a space", "tab\there!!", &"x".repeat(64), "naïve-pass"] {
        let mut config = current.clone();
        config["api_password"] = json!(bad);
        let response = post_with(&mut sim, &http, "/api/config", &config, None);
        assert_eq!(response.status, 400, "{bad:?} accepted");
    }
    sim.run_for(Duration::from_secs(1));
    assert!(device_config().api_password.as_str().is_empty());
}

#[freefall_test::test]
fn a_stored_password_is_enforced_from_boot() {
    let stored = DeviceConfig { api_password: api_password(PASSWORD).unwrap(), ..DeviceConfig::default() };
    let (mut sim, _tb) = setup_sim(Config::default(), Some(&stored));
    let (_client, http) = join_access_point(&mut sim);
    assert_eq!(http.get(&mut sim, "/api/status").status, 401);
    assert_eq!(get_with(&mut sim, &http, "/api/status", Some(PASSWORD)).status, 200);
}

#[freefall_test::test]
fn reboot_needs_the_password() {
    let stored = DeviceConfig { api_password: api_password(PASSWORD).unwrap(), ..DeviceConfig::default() };
    let (mut sim, _tb) = setup_sim(Config::default(), Some(&stored));
    let (_client, http) = join_access_point(&mut sim);
    let refused = http.request(&mut sim, Method::POST, "/api/reboot", &[], None).unwrap();
    assert_eq!(refused.status, 401);
    assert_eq!(sim.run_for_or_reset(Duration::from_secs(2)).unwrap(), false, "reset without the password");
    let auth = format!("Bearer {PASSWORD}");
    let ok = http
        .request(&mut sim, Method::POST, "/api/reboot", &[("Authorization", auth.as_str())], None)
        .unwrap();
    assert_eq!(ok.status, 200);
    assert_eq!(sim.run_for_or_reset(Duration::from_secs(2)).unwrap(), true, "no reset");
}
