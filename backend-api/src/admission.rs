//! Bounded, process-local admission. All counters reset on restart.
use crate::{AppState, auth::SupabaseClaims, err::CadenzaError};
use axum::{
    extract::{Request, State},
    middleware::Next,
    response::{IntoResponse, Response},
};
use axum_jwt_auth::Claims;
use sea_orm::prelude::Uuid;
use std::{
    collections::HashMap,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};
use tokio::sync::Semaphore;

struct Config {
    requests: u32,
    paid_minute: u32,
    paid_day: u32,
    provider_day: u32,
    provider_concurrency: u32,
}
fn config() -> &'static Config {
    static CONFIG: OnceLock<Config> = OnceLock::new();
    CONFIG.get_or_init(|| {
        fn setting(name: &str, default: u32) -> u32 {
            let value = match std::env::var(name) {
                Ok(value) => value
                    .parse::<u32>()
                    .unwrap_or_else(|_| panic!("{name} must be a positive integer")),
                Err(std::env::VarError::NotPresent) => default,
                Err(_) => panic!("invalid {name}"),
            };
            assert!(
                value > 0 && value <= 1_000_000,
                "{name} must be between 1 and 1000000"
            );
            value
        }
        Config {
            requests: setting("API_REQUESTS_PER_USER_MINUTE", 600),
            paid_minute: setting("TAG_REQUESTS_PER_USER_MINUTE", 30),
            paid_day: setting("TAG_REQUESTS_PER_USER_DAY", 1000),
            provider_day: setting("TAG_PROVIDER_CALLS_PER_DAY", 7000),
            provider_concurrency: setting("TAG_PROVIDER_CONCURRENCY", 2),
        }
    })
}
pub fn init() {
    config();
}

#[derive(Default)]
struct Window {
    started: Option<Instant>,
    used: u32,
}
impl Window {
    fn available(&mut self, now: Instant, period: Duration, limit: u32) -> bool {
        if self
            .started
            .is_none_or(|start| now.duration_since(start) >= period)
        {
            self.started = Some(now);
            self.used = 0;
        }
        self.used < limit
    }
}
struct User {
    seen: Instant,
    requests: Window,
    paid_minute: Window,
    paid_day: Window,
}
#[derive(Default)]
struct Limits {
    users: HashMap<Uuid, User>,
    provider_day: Window,
}
impl Limits {
    /// The user's quotas, or None when the bounded map is full.
    fn user(&mut self, user: Uuid, now: Instant) -> Option<&mut User> {
        // Expiry preserves the full daily quota window. Never evict an active quota
        // just to admit a new ID; fail closed when the bounded map is full.
        if !self.users.contains_key(&user) {
            self.users
                .retain(|_, v| now.duration_since(v.seen) < Duration::from_secs(86400));
            if self.users.len() >= 10000 {
                return None;
            }
        }
        let user = self.users.entry(user).or_insert_with(|| User {
            seen: now,
            requests: Window::default(),
            paid_minute: Window::default(),
            paid_day: Window::default(),
        });
        user.seen = now;
        Some(user)
    }

    fn admit(&mut self, user: Uuid, now: Instant) -> bool {
        let Some(user) = self.user(user, now) else {
            return false;
        };
        if !user
            .requests
            .available(now, Duration::from_secs(60), config().requests)
        {
            return false;
        }
        user.requests.used += 1;
        true
    }

    /// Takes one tag request off the user's minute and day quotas.
    fn charge_tag_request(&mut self, user: Uuid, now: Instant) -> bool {
        let Some(user) = self.user(user, now) else {
            return false;
        };
        if !user
            .paid_minute
            .available(now, Duration::from_secs(60), config().paid_minute)
            || !user
                .paid_day
                .available(now, Duration::from_secs(86400), config().paid_day)
        {
            return false;
        }
        user.paid_minute.used += 1;
        user.paid_day.used += 1;
        true
    }
}
fn limits() -> &'static Mutex<Limits> {
    static LIMITS: OnceLock<Mutex<Limits>> = OnceLock::new();
    LIMITS.get_or_init(Default::default)
}

fn provider_slots() -> &'static Semaphore {
    static ACTIVE: OnceLock<Semaphore> = OnceLock::new();
    ACTIVE.get_or_init(|| Semaphore::new(config().provider_concurrency as usize))
}

pub struct MetricsSnapshot {
    pub limits: [(&'static str, u32); 6],
    pub provider_used: u32,
    pub provider_active: u32,
    pub provider_window_remaining: u64,
}

/// Read-only: a scrape cannot reset or consume a quota window.
pub fn metrics_snapshot() -> MetricsSnapshot {
    let config = config();
    let limits = limits().lock().expect("admission limits");
    let remaining = limits
        .provider_day
        .started
        .map(|start| Duration::from_secs(86400).saturating_sub(start.elapsed()))
        .unwrap_or_default();
    MetricsSnapshot {
        limits: [
            ("requests_per_user_minute", config.requests),
            ("tag_requests_per_user_minute", config.paid_minute),
            ("tag_requests_per_user_day", config.paid_day),
            ("provider_calls_per_day", config.provider_day),
            ("provider_concurrency", config.provider_concurrency),
            ("http_concurrency", 64),
        ],
        provider_used: if remaining.is_zero() {
            0
        } else {
            limits.provider_day.used
        },
        provider_active: config.provider_concurrency - provider_slots().available_permits() as u32,
        provider_window_remaining: remaining.as_secs(),
    }
}

pub async fn admit(
    State(_state): State<AppState>,
    Claims { claims, .. }: Claims<SupabaseClaims>,
    request: Request,
    next: Next,
) -> Response {
    // tag generation is charged where it happens, by `charge_tag_request`
    if !limits()
        .lock()
        .expect("admission limits")
        .admit(claims.user_id, Instant::now())
    {
        crate::metrics::global()
            .refusals
            .with_label_values(&["request_or_tag_quota"])
            .inc();
        return CadenzaError::RateLimited.into_response();
    }
    next.run(request).await
}

/// Charges `user` one tag request, for work that is about to call the tag
/// generator on their behalf. `RateLimited` past their minute or day quota.
pub fn charge_tag_request(user: Uuid) -> Result<(), CadenzaError> {
    if limits()
        .lock()
        .expect("admission limits")
        .charge_tag_request(user, Instant::now())
    {
        return Ok(());
    }
    crate::metrics::global()
        .refusals
        .with_label_values(&["request_or_tag_quota"])
        .inc();
    Err(CadenzaError::RateLimited)
}

/// Runs before JWT verification. Health routes are merged outside this layer.
pub async fn capacity(request: Request, next: Next) -> Response {
    static ACTIVE: Semaphore = Semaphore::const_new(64);
    let Ok(_permit) = ACTIVE.try_acquire() else {
        crate::metrics::global()
            .refusals
            .with_label_values(&["http_capacity"])
            .inc();
        return CadenzaError::ServiceUnavailable.into_response();
    };
    next.run(request).await
}

/// Counts actual attempted provider calls, including background jobs and failures.
pub fn provider_call() -> Result<tokio::sync::SemaphorePermit<'static>, CadenzaError> {
    let permit = provider_slots().try_acquire().map_err(|_| {
        crate::metrics::global()
            .refusals
            .with_label_values(&["provider_concurrency"])
            .inc();
        CadenzaError::ServiceUnavailable
    })?;
    let mut limits = limits().lock().expect("admission limits");
    if !limits.provider_day.available(
        Instant::now(),
        Duration::from_secs(86400),
        config().provider_day,
    ) {
        crate::metrics::global()
            .refusals
            .with_label_values(&["provider_day_quota"])
            .inc();
        return Err(CadenzaError::RateLimited);
    }
    limits.provider_day.used += 1;
    crate::metrics::global().provider_calls.inc();
    Ok(permit)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn paid_limits_are_per_user_and_reset_after_the_window() {
        let mut limits = Limits::default();
        let now = Instant::now();
        let id = Uuid::new_v4();
        for _ in 0..30 {
            assert!(limits.charge_tag_request(id, now));
        }
        assert!(!limits.charge_tag_request(id, now));
        assert!(limits.charge_tag_request(Uuid::new_v4(), now));
        assert!(limits.charge_tag_request(id, now + Duration::from_secs(60)));
        for minute in 1..36 {
            for _ in 0..30 {
                limits.charge_tag_request(id, now + Duration::from_secs(minute * 60));
            }
        }
        assert!(!limits.charge_tag_request(id, now + Duration::from_secs(2400)));
        assert!(limits.charge_tag_request(id, now + Duration::from_secs(86400)));
    }
    #[test]
    fn tag_charges_do_not_use_the_request_quota() {
        let mut limits = Limits::default();
        let now = Instant::now();
        let id = Uuid::new_v4();
        for _ in 0..30 {
            assert!(limits.charge_tag_request(id, now));
        }
        assert!(!limits.charge_tag_request(id, now));
        assert!(limits.admit(id, now));
        assert!(limits.charge_tag_request(id, now + Duration::from_secs(60)));
    }
    #[test]
    fn window_refusals_do_not_extend_the_window() {
        let mut window = Window::default();
        let now = Instant::now();
        assert!(window.available(now, Duration::from_secs(60), 1));
        window.used += 1;
        assert!(!window.available(now, Duration::from_secs(60), 1));
        assert!(window.available(now + Duration::from_secs(60), Duration::from_secs(60), 1));
    }
}
