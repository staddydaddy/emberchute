use alloc::vec;
use core::cell::RefCell;
use core::pin::pin;

use heapless::Vec as HeaplessVec;

use embassy_net::{Stack, tcp::Error as TcpError, tcp::TcpSocket};
use embassy_time::Duration;
use picoserve::{
    Error as ServerError,
    response::StatusCode,
    routing::{get, get_service, post},
};

use serde::{Deserialize, Deserializer};

use crate::network::l1;

// Allow unused log::info import we don't need to add every time for debugging
#[allow(unused_imports)]
use log::info;

pub mod config;
pub mod control;
pub mod firmware;
pub mod history;
pub mod raw;
pub mod status;
pub mod wifi_scan;

// Serde field wrapper type to differentiate betwwen a JSON field being missing
// versus being null.
#[derive(Clone, Debug, Default)]
enum OptionalField<T> {
    #[default]
    Missing,
    Null,
    Value(T),
}

impl<T> From<Option<T>> for OptionalField<T> {
    fn from(opt: Option<T>) -> OptionalField<T> {
        match opt {
            Some(v) => OptionalField::Value(v),
            None => OptionalField::Null,
        }
    }
}

impl<'de, T> Deserialize<'de> for OptionalField<T>
where
    T: Deserialize<'de>,
{
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        Option::deserialize(deserializer).map(Into::into)
    }
}

// Wrapper type around a reference to allow `picoserve::response::Json` to
// serialize it. Functionally this just dereferences the value before
// calling serialize. Used by the http endpoints.
pub(crate) struct SerializeRef<'a, T: serde::Serialize>(pub core::cell::Ref<'a, T>);

impl<T: serde::Serialize> serde::Serialize for SerializeRef<'_, T> {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        (*self.0).serialize(serializer)
    }
}

// Cross-origin API access is disabled by default: no CORS headers are sent, so browsers only allow
// the web app served by the device itself to use the API. Setting the FREEFALL_CORS_ALLOW_ORIGIN
// environment variable at compile time additionally allows the origin it names. The value is sent
// verbatim as `Access-Control-Allow-Origin`, so it is either a single origin (for example
// `http://localhost:8000`), or `*` to allow any host.
const CORS_ALLOW_ORIGIN: Option<&str> = match option_env!("FREEFALL_CORS_ALLOW_ORIGIN") {
    Some(origin) if !origin.is_empty() => Some(origin),
    _ => None,
};
const CORS_ORIGIN: Option<(&str, &str)> = match CORS_ALLOW_ORIGIN {
    Some(origin) => Some(("Access-Control-Allow-Origin", origin)),
    None => None,
};
const CORS_PREFLIGHT: Option<[(&str, &str); 4]> = match CORS_ALLOW_ORIGIN {
    Some(origin) => Some([
        ("Access-Control-Allow-Origin", origin),
        ("Access-Control-Allow-Methods", "GET, POST, OPTIONS"),
        ("Access-Control-Allow-Headers", "content-type, authorization"),
        ("Access-Control-Max-Age", "86400"),
    ]),
    None => None,
};

// ---------------------------------------------------------------------------
// EmberChute: API password.
//
// When `DeviceConfig::api_password` is set, every request under `/api/`
// (except CORS preflight) must carry `Authorization: Bearer <password>`.
// The web app page itself (`/`) stays open; it asks for the password and
// sends it. A wrong or missing password gets 401 after a short delay, which
// slows guessing (each of the MAX_CONNECTIONS threads waits on its own).
const AUTH_FAIL_DELAY: Duration = Duration::from_millis(400);

// When the last HTTP request arrived (seconds since boot; the ESP32 has no
// 64-bit atomics), so the backup hotspot doesn't close under someone using it.
static LAST_REQUEST_S: core::sync::atomic::AtomicU32 = core::sync::atomic::AtomicU32::new(0);

/// How long since the last HTTP request of any kind.
pub(crate) fn since_last_request() -> Duration {
    let last = LAST_REQUEST_S.load(core::sync::atomic::Ordering::Relaxed) as u64;
    Duration::from_secs(embassy_time::Instant::now().as_secs().saturating_sub(last))
}

fn needs_password(method: &str, path: &str) -> bool {
    path.starts_with("/api/") && method != "OPTIONS"
}

// Constant-time comparison so the response time doesn't reveal how much of a
// guess was right (the length still can, which is fine).
fn same_bytes(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Whether `authorization` (the raw header value, if any) satisfies the
/// configured password. No password configured = always allowed.
pub(crate) fn authorized(password: &str, authorization: Option<&[u8]>) -> bool {
    if password.is_empty() {
        return true;
    }
    let Some(value) = authorization else {
        return false;
    };
    let Some(token) = value.strip_prefix(b"Bearer ") else {
        return false;
    };
    same_bytes(token, password.as_bytes())
}

pub(crate) struct ApiPasswordLayer;

impl<State, PathParameters> picoserve::routing::Layer<State, PathParameters> for ApiPasswordLayer {
    type NextState = State;
    type NextPathParameters = PathParameters;

    async fn call_layer<
        'a,
        R: picoserve::io::Read + 'a,
        NextLayer: picoserve::routing::Next<'a, R, Self::NextState, Self::NextPathParameters>,
        W: picoserve::response::ResponseWriter<Error = R::Error>,
    >(
        &self,
        next: NextLayer,
        state: &State,
        path_parameters: PathParameters,
        request_parts: picoserve::request::RequestParts<'_>,
        response_writer: W,
    ) -> Result<picoserve::ResponseSent, W::Error> {
        LAST_REQUEST_S.store(
            embassy_time::Instant::now().as_secs() as u32,
            core::sync::atomic::Ordering::Relaxed,
        );
        if needs_password(request_parts.method(), request_parts.path().encoded()) {
            let password = crate::device_config::DEVICE_CONFIG
                .anon_receiver()
                .try_get()
                .map(|config| config.api_password)
                .unwrap_or_else(|| "".try_into().unwrap());
            let header = request_parts.headers().get("authorization").map(|v| v.as_raw());
            if !authorized(password.as_str(), header) {
                embassy_time::Timer::after(AUTH_FAIL_DELAY).await;
                let connection = next.into_connection().await?;
                return picoserve::response::IntoResponse::write_to(
                    picoserve::response::Response::new(
                        StatusCode::UNAUTHORIZED,
                        "Grill password required",
                    )
                    .with_headers(CORS_ORIGIN),
                    connection,
                    response_writer,
                )
                .await;
            }
        }
        next.run(state, path_parameters, response_writer).await
    }
}

// Number of concurrent HTTP connections supported, each one needs it's own "thread"
pub const MAX_CONNECTIONS: usize = 6;

static CONFIG: picoserve::Config = picoserve::Config::new(picoserve::Timeouts {
    start_read_request: Duration::from_secs(5),
    persistent_start_read_request: Duration::from_millis(500),
    // OTA uploads stream a full firmware image to flash (upload + erase + write + SHA verify),
    // which can take well over a minute. This timeout covers the entire request body read,
    // so it must be long enough for the slowest plausible OTA transfer.
    read_request: Duration::from_secs(120),
    write: Duration::from_secs(5),
})
.keep_connection_alive();
static INDEX_HTML: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/index.min.html.gz"));

async fn handle_options() -> impl picoserve::response::IntoResponse {
    picoserve::response::Response::empty(StatusCode::OK).with_headers(CORS_PREFLIGHT)
}

// Connection thread local storage buffer that is passed as reference to handlers.
pub(crate) enum ConnectionState {
    Empty,
    Status(status::ApiStatusResponse),
    Control(control::ApiControlResponse),
    Config(config::ApiDeviceConfig),
    WifiScan(HeaplessVec<l1::WifiScanResult, { l1::WIFI_SCAN_MAX_RESULTS }>),
}

pub async fn run(net_stack: Stack<'_>) {
    const _: () = assert!(
        MAX_CONNECTIONS == 6,
        "Update the pinned locals below to match MAX_CONNECTIONS"
    );
    embassy_futures::join::join_array([
        pin!(serve_connection(net_stack)),
        pin!(serve_connection(net_stack)),
        pin!(serve_connection(net_stack)),
        pin!(serve_connection(net_stack)),
        pin!(serve_connection(net_stack)),
        pin!(serve_connection(net_stack)),
    ])
    .await;
}

// Single connection HTTP server process. Run as many instances in paralllel as
// supported connections
async fn serve_connection(net_stack: Stack<'_>) {
    let conn_state: RefCell<ConnectionState> = RefCell::new(ConnectionState::Empty);

    let app = picoserve::Router::new()
        .route(
            "/",
            get_service(picoserve::response::File::with_content_type_and_headers(
                picoserve::response::File::MIME_HTML,
                INDEX_HTML,
                &[("Content-Encoding", "gzip")],
            )),
        )
        .route(
            "/api/status",
            get::<&RefCell<ConnectionState>, (), _, _>(status::handle_status)
                .options(handle_options),
        )
        .route(
            "/api/history",
            get::<&RefCell<ConnectionState>, (), _, _>(history::handle_history)
                .options(handle_options),
        )
        .route(
            "/api/raw",
            get::<&RefCell<ConnectionState>, (), _, _>(raw::handle_raw)
                .options(handle_options),
        )
        .route(
            "/api/control",
            get::<&RefCell<ConnectionState>, (), _, _>(control::handle_control_get)
                .post(control::handle_control_post)
                .options(handle_options),
        )
        .route(
            "/api/config",
            get::<&RefCell<ConnectionState>, (), _, _>(config::handle_config_get)
                .post(config::handle_config_post)
                .options(handle_options),
        )
        .route(
            "/api/ota",
            post::<&RefCell<ConnectionState>, (), _, _>(firmware::handle_ota_post)
                .options(handle_options),
        )
        .route(
            "/api/reboot",
            post::<&RefCell<ConnectionState>, (), _, _>(firmware::handle_reboot_post)
                .options(handle_options),
        )
        .route(
            "/api/wifi_scan",
            get::<&RefCell<ConnectionState>, (), _, _>(wifi_scan::handle_wifi_scan_get)
                .options(handle_options),
        );
    #[cfg(dev_api)]
    let app = app.route(
        "/api/panic",
        get::<&RefCell<ConnectionState>, (), _, _>(firmware::handle_panic_get),
    );
    let app = app.layer(ApiPasswordLayer).with_state(&conn_state);

    // Connection buffers are heap allocated. This should be okay because they are a fixed size and
    // number of instances that are allocated when the network stack starts. So if this over-subscribes
    // the heap we will see it immediately.
    let mut rx_buf = vec![0u8; 1536];
    let mut tx_buf = vec![0u8; 1536];
    let mut http_buf = vec![0u8; 2048];

    loop {
        let mut socket = TcpSocket::new(net_stack, &mut rx_buf, &mut tx_buf);
        socket.set_timeout(Some(Duration::from_secs(150)));

        match socket.accept(80).await {
            Ok(()) => {
                match picoserve::Server::custom(
                    &app,
                    picoserve::time::EmbassyTimer,
                    &CONFIG,
                    &mut http_buf,
                )
                .serve(socket)
                .await
                {
                    Ok(_) => {}
                    Err(ServerError::Read(TcpError::ConnectionReset)) => {}
                    Err(ServerError::ReadTimeout(_)) => {} // keep-alive idle close
                    Err(ServerError::WriteTimeout(_)) => {} // TCP shutdown flush
                    Err(e) => {
                        info!("[http] serve error: {:?}", e);
                    }
                }
            }
            Err(e) => {
                info!("[http] accept error: {:?}", e);
            }
        }
    }
}
