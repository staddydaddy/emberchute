//! EmberChute: the backup hotspot opened when the stored network is gone.

use core::net::Ipv4Addr;

use freefall_sim_kernel::{Config, Duration};
use freefall_tb::wifi::{WifiClient, WifiNetwork};
use serde_json::json;

use super::{device_config, join_access_point, post_config, read_device_config, setup_sim, wait_for_join};
use crate::device_config::{DeviceConfig, WifiConfig, WifiMode, fallback_ap_password};
use crate::network::l1::{FALLBACK_HOLD, FALLBACK_IDLE, FALLBACK_JOIN_GRACE, STATION_CONNECT_TIMEOUT};

const PRIVATE: &str = "hotspot-only-7";

fn home(fallback_ap: bool, private: &str) -> DeviceConfig {
    DeviceConfig {
        wifi_config: WifiConfig::new(WifiMode::Station, "HomeNet", "correct horse").unwrap(),
        fallback_ap,
        fallback_ap_password: fallback_ap_password(private).unwrap(),
        ..DeviceConfig::default()
    }
}

fn secs(d: embassy_time::Duration) -> Duration {
    Duration::from_secs(d.as_secs())
}

#[freefall_test::test]
fn backup_hotspot_uses_the_private_password() {
    let (mut sim, _tb) = setup_sim(Config::default(), Some(&home(true, PRIVATE)));
    let ssid = WifiConfig::default().ssid;
    let mut client = WifiClient::new(&mut sim, ssid.as_str(), WifiConfig::default().password.as_str());

    // No home network: after the connect timeout the hotspot comes up, but the
    // published default password doesn't get in...
    sim.run_for(secs(STATION_CONNECT_TIMEOUT) + Duration::from_secs(60));
    assert!(!client.associated(), "the published default password still works");

    // ...and the private one does.
    client.set_network(ssid.as_str(), PRIVATE);
    assert!(
        sim.run_until(Duration::from_secs(60), || client.http().is_some()),
        "backup hotspot not reachable with the private password"
    );
    assert_eq!(client.http().unwrap().get(&mut sim, "/api/status").status, 200);
}

#[freefall_test::test]
fn with_the_backup_hotspot_off_it_keeps_retrying_home() {
    let (mut sim, _tb) = setup_sim(Config::default(), Some(&home(false, "")));
    let wifi = WifiConfig::default();
    let anyone = WifiClient::new(&mut sim, wifi.ssid.as_str(), wifi.password.as_str());
    let network = WifiNetwork::new(&mut sim, "HomeNet", "correct horse", Ipv4Addr::new(192, 168, 1, 1));
    network.lock().unwrap().set_in_range(false);

    // Several connect timeouts go by: never a hotspot.
    sim.run_for(secs(STATION_CONNECT_TIMEOUT) * 3);
    assert!(!anyone.associated(), "hotspot opened although it is turned off");

    // Home comes back: it joins without a reboot.
    network.lock().unwrap().set_in_range(true);
    let http = wait_for_join(&mut sim, &network, secs(STATION_CONNECT_TIMEOUT) * 2);
    assert_eq!(http.get(&mut sim, "/api/status").status, 200);
}

#[freefall_test::test]
fn after_an_outage_it_goes_back_home_without_a_reboot() {
    let (mut sim, _tb) = setup_sim(Config::default(), Some(&home(true, PRIVATE)));
    let network = WifiNetwork::new(&mut sim, "HomeNet", "correct horse", Ipv4Addr::new(192, 168, 1, 1));
    wait_for_join(&mut sim, &network, Duration::from_secs(30));

    // Outage: falls back to the hotspot.
    network.lock().unwrap().set_in_range(false);
    sim.run_for(secs(STATION_CONNECT_TIMEOUT) + Duration::from_secs(30));
    let owner = WifiClient::new(&mut sim, WifiConfig::default().ssid.as_str(), PRIVATE);
    assert!(sim.run_until(Duration::from_secs(30), || owner.http().is_some()), "no backup hotspot");

    // Home is back; nobody uses the hotspot (the owner only joined), so once
    // the join grace is over it tries home again.
    network.lock().unwrap().set_in_range(true);
    let http = wait_for_join(
        &mut sim,
        &network,
        secs(FALLBACK_HOLD.max(FALLBACK_JOIN_GRACE)) + secs(STATION_CONNECT_TIMEOUT) + Duration::from_secs(60),
    );
    assert_eq!(http.get(&mut sim, "/api/status").status, 200);
}

#[freefall_test::test]
fn the_backup_hotspot_stays_up_while_in_use() {
    let (mut sim, _tb) = setup_sim(Config::default(), Some(&home(true, PRIVATE)));
    let network = WifiNetwork::new(&mut sim, "HomeNet", "correct horse", Ipv4Addr::new(192, 168, 1, 1));
    network.lock().unwrap().set_in_range(false);
    let owner = WifiClient::new(&mut sim, WifiConfig::default().ssid.as_str(), PRIVATE);
    assert!(
        sim.run_until(secs(STATION_CONNECT_TIMEOUT) + Duration::from_secs(60), || owner.http().is_some()),
        "no backup hotspot"
    );
    network.lock().unwrap().set_in_range(true);

    // Someone is using it: a request every minute, well past the hold time.
    let http = owner.http().unwrap();
    let busy_for = secs(FALLBACK_HOLD) * 2;
    let mut used = Duration::from_secs(0);
    while used < busy_for {
        assert_eq!(http.get(&mut sim, "/api/status").status, 200, "hotspot closed while in use");
        sim.run_for(Duration::from_secs(60));
        used += Duration::from_secs(60);
    }
    assert!(!network.lock().unwrap().device_joined(), "left the hotspot while in use");

    // Left alone, it goes home.
    wait_for_join(
        &mut sim,
        &network,
        secs(FALLBACK_IDLE) + secs(STATION_CONNECT_TIMEOUT) + Duration::from_secs(60),
    );
}

#[freefall_test::test]
fn a_phone_that_joins_holds_the_hotspot_for_a_while_even_without_loading_a_page() {
    // Android often keeps traffic on mobile data when a Wi-Fi network has no
    // internet, so a phone can be joined but never reach the page.
    let (mut sim, _tb) = setup_sim(Config::default(), Some(&home(true, PRIVATE)));
    let network = WifiNetwork::new(&mut sim, "HomeNet", "correct horse", Ipv4Addr::new(192, 168, 1, 1));
    network.lock().unwrap().set_in_range(false);
    let phone = WifiClient::new(&mut sim, WifiConfig::default().ssid.as_str(), PRIVATE);
    assert!(
        sim.run_until(secs(STATION_CONNECT_TIMEOUT) + Duration::from_secs(60), || phone.address().is_some()),
        "phone got no address from the backup hotspot"
    );
    network.lock().unwrap().set_in_range(true);

    // Past the hold and idle times (when it used to leave), it is still up.
    sim.run_for(secs(FALLBACK_HOLD) + secs(FALLBACK_IDLE) + Duration::from_secs(30));
    assert!(phone.associated(), "hotspot closed under a phone that just joined");
    assert!(!network.lock().unwrap().device_joined());

    // Still joined, but the phone can't keep it forever: it goes home.
    wait_for_join(
        &mut sim,
        &network,
        secs(FALLBACK_JOIN_GRACE) + secs(STATION_CONNECT_TIMEOUT) + Duration::from_secs(60),
    );
}

#[freefall_test::test]
fn backup_hotspot_settings_over_the_api() {
    let (mut sim, tb) = setup_sim(Config::default(), None);
    let (_client, http) = join_access_point(&mut sim);
    let current = http.get(&mut sim, "/api/config").json();
    assert_eq!(current["fallback_ap"], true);
    assert_eq!(current["fallback_ap_password_set"], false);

    for bad in ["short", &"y".repeat(64)] {
        let mut config = current.clone();
        config["fallback_ap_password"] = json!(bad);
        let response = http.post_json(&mut sim, "/api/config", &config);
        assert_eq!(response.status, 400, "{bad:?} accepted");
    }

    let mut config = current.clone();
    config["fallback_ap"] = json!(false);
    config["fallback_ap_password"] = json!(PRIVATE);
    post_config(&mut sim, &http, &config);
    let stored = device_config();
    assert!(!stored.fallback_ap);
    assert_eq!(stored.fallback_ap_password.as_str(), PRIVATE);
    let flash = read_device_config(&tb.flash).unwrap();
    assert!(!flash.fallback_ap);
    assert_eq!(flash.fallback_ap_password.as_str(), PRIVATE);
    let text = http.get(&mut sim, "/api/config").text();
    assert!(!text.contains(PRIVATE), "hotspot password leaked");
    let shown: serde_json::Value = serde_json::from_str(&text).unwrap();
    assert_eq!(shown["fallback_ap"], false);
    assert_eq!(shown["fallback_ap_password_set"], true);

    // Old clients that don't know these fields leave them alone.
    let mut old = shown.clone();
    old.as_object_mut().unwrap().remove("fallback_ap");
    old["gain_i"] = json!(0.65);
    post_config(&mut sim, &http, &old);
    assert!(!device_config().fallback_ap);
    assert_eq!(device_config().fallback_ap_password.as_str(), PRIVATE);

    // null puts the published default back.
    let mut reset = shown;
    reset["fallback_ap_password"] = json!(null);
    post_config(&mut sim, &http, &reset);
    assert!(device_config().fallback_ap_password.as_str().is_empty());
}
