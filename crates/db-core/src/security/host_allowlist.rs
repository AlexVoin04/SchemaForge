use std::net::IpAddr;
use std::str::FromStr;

use ipnet::IpNet;

use crate::error::DbError;

#[derive(Debug, Clone)]
enum HostRule {
    ExactIp(IpAddr),
    Cidr(IpNet),
    ExactHost(String),
    WildcardDomain(String), // stored lowercase without leading "*.", e.g. "lab.local"
}

impl HostRule {
    fn matches_ip(&self, ip: IpAddr) -> bool {
        match self {
            HostRule::ExactIp(allowed) => ip_equals_canonical(*allowed, ip),
            HostRule::Cidr(net) => net.contains(&canonicalize_ip(ip)),
            HostRule::ExactHost(_) | HostRule::WildcardDomain(_) => false,
        }
    }

    fn matches_host_str(&self, normalized_host: &str) -> bool {
        match self {
            HostRule::ExactHost(allowed) => normalized_host == allowed,
            HostRule::WildcardDomain(suffix) => {
                // Must be a strict subdomain: "db.lab.local" matches "*.lab.local",
                // while "lab.local" and "evil-lab.local" do NOT.
                normalized_host
                    .strip_suffix(suffix.as_str())
                    .is_some_and(|prefix| prefix.ends_with('.') && prefix.len() > 1)
            }
            HostRule::ExactIp(_) | HostRule::Cidr(_) => false,
        }
    }
}

fn canonicalize_ip(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                IpAddr::V4(v4)
            } else {
                IpAddr::V6(v6)
            }
        }
        v4 => v4,
    }
}

fn ip_equals_canonical(a: IpAddr, b: IpAddr) -> bool {
    canonicalize_ip(a) == canonicalize_ip(b)
}

/// Validates database target hosts against the `ALLOWED_DB_HOSTS` SSRF allowlist.
/// Empty rules mean unrestricted access (all syntactically valid hosts allowed).
#[derive(Debug, Clone, Default)]
pub struct AllowedHosts {
    rules: Vec<HostRule>,
}

impl AllowedHosts {
    pub fn unrestricted() -> Self {
        Self { rules: Vec::new() }
    }

    pub fn from_env_str(raw: &str) -> Result<Self, DbError> {
        let mut rules = Vec::new();
        for token in raw.split(',') {
            let entry = strip_brackets(token.trim());
            if entry.is_empty() {
                continue;
            }

            if entry.contains('/') {
                let net = IpNet::from_str(entry).map_err(|e| {
                    DbError::InvalidConfig(format!("invalid CIDR in ALLOWED_DB_HOSTS '{entry}': {e}"))
                })?;
                rules.push(HostRule::Cidr(net));
            } else if let Ok(ip) = IpAddr::from_str(entry) {
                rules.push(HostRule::ExactIp(ip));
            } else if let Some(rest) = entry.strip_prefix("*.") {
                let normalized = normalize_hostname(rest)?;
                if !normalized.contains('.') {
                    return Err(DbError::InvalidConfig(format!(
                        "invalid wildcard domain in ALLOWED_DB_HOSTS '{entry}'"
                    )));
                }
                rules.push(HostRule::WildcardDomain(normalized));
            } else {
                let normalized = normalize_hostname(entry)?;
                rules.push(HostRule::ExactHost(normalized));
            }
        }

        Ok(Self { rules })
    }

    pub fn from_env() -> Result<Self, DbError> {
        match std::env::var("ALLOWED_DB_HOSTS") {
            Ok(val) => Self::from_env_str(&val),
            Err(_) => Ok(Self::unrestricted()),
        }
    }

    pub fn is_unrestricted(&self) -> bool {
        self.rules.is_empty()
    }

    /// Synchronous check against exact IP, CIDR, exact hostname, and wildcard rules.
    pub fn check_host(&self, host: &str) -> Result<(), DbError> {
        let cleaned = sanitize_target_host(host)?;
        if self.is_unrestricted() {
            return Ok(());
        }

        if let Ok(ip) = IpAddr::from_str(&cleaned) {
            if self.rules.iter().any(|r| r.matches_ip(ip)) {
                return Ok(());
            }
            return Err(DbError::HostNotAllowed(cleaned));
        }

        if self.rules.iter().any(|r| r.matches_host_str(&cleaned)) {
            return Ok(());
        }

        Err(DbError::HostNotAllowed(cleaned))
    }

    /// Async SSRF check: allows direct rule matches; if the allowlist contains
    /// IP/CIDR rules and `host` is a domain name, resolves DNS and ensures
    /// EVERY resolved IP matches at least one IP/CIDR rule.
    pub async fn validate_host_and_dns(&self, host: &str, port: u16) -> Result<(), DbError> {
        let cleaned = sanitize_target_host(host)?;
        if port == 0 {
            return Err(DbError::InvalidConfig("port must be between 1 and 65535".to_string()));
        }

        if self.is_unrestricted() {
            return Ok(());
        }

        if let Ok(ip) = IpAddr::from_str(&cleaned) {
            if self.rules.iter().any(|r| r.matches_ip(ip)) {
                return Ok(());
            }
            return Err(DbError::HostNotAllowed(cleaned));
        }

        if self.rules.iter().any(|r| r.matches_host_str(&cleaned)) {
            return Ok(());
        }

        let has_ip_rules = self
            .rules
            .iter()
            .any(|r| matches!(r, HostRule::ExactIp(_) | HostRule::Cidr(_)));

        if !has_ip_rules {
            return Err(DbError::HostNotAllowed(cleaned));
        }

        let addrs: Vec<_> = tokio::net::lookup_host((cleaned.as_str(), port))
            .await
            .map_err(|_| DbError::HostNotAllowed(cleaned.clone()))?
            .collect();

        if addrs.is_empty() {
            return Err(DbError::HostNotAllowed(cleaned));
        }

        for addr in addrs {
            let ip = addr.ip();
            if !self.rules.iter().any(|r| r.matches_ip(ip)) {
                return Err(DbError::HostNotAllowed(format!("{cleaned} (resolved to {ip})")));
            }
        }

        Ok(())
    }
}

fn strip_brackets(s: &str) -> &str {
    s.strip_prefix('[')
        .and_then(|v| v.strip_suffix(']'))
        .unwrap_or(s)
}

fn sanitize_target_host(host: &str) -> Result<String, DbError> {
    let trimmed = strip_brackets(host.trim());
    if trimmed.is_empty() {
        return Err(DbError::InvalidConfig("host must not be empty".to_string()));
    }
    if trimmed.chars().any(|c| c.is_whitespace() || c.is_control() || c == '/' || c == '\\') {
        return Err(DbError::InvalidConfig(format!(
            "host contains invalid characters: '{trimmed}'"
        )));
    }
    Ok(trimmed.trim_end_matches('.').to_ascii_lowercase())
}

fn normalize_hostname(host: &str) -> Result<String, DbError> {
    let cleaned = sanitize_target_host(host)?;
    if cleaned.contains('*') {
        return Err(DbError::InvalidConfig(format!(
            "unsupported wildcard pattern: '{host}'"
        )));
    }
    Ok(cleaned)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_allowlist_is_unrestricted() {
        let allow = AllowedHosts::from_env_str("").unwrap();
        assert!(allow.is_unrestricted());
        assert!(allow.check_host("db.example.com").is_ok());
        assert!(allow.check_host("127.0.0.1").is_ok());

        let spaces = AllowedHosts::from_env_str("   ,  , ").unwrap();
        assert!(spaces.is_unrestricted());
    }

    #[test]
    fn exact_ip_and_cidr_matching() {
        let allow = AllowedHosts::from_env_str("127.0.0.1, 10.20.0.0/16, 2001:db8::/32").unwrap();
        assert!(!allow.is_unrestricted());

        assert!(allow.check_host("127.0.0.1").is_ok());
        assert!(allow.check_host("10.20.5.42").is_ok());
        assert!(allow.check_host("[2001:db8::1]").is_ok());
        assert!(allow.check_host("::ffff:10.20.1.5").is_ok());

        assert!(matches!(
            allow.check_host("10.21.0.1"),
            Err(DbError::HostNotAllowed(_))
        ));
        assert!(matches!(
            allow.check_host("169.254.169.254"),
            Err(DbError::HostNotAllowed(_))
        ));
        assert!(matches!(
            allow.check_host("8.8.8.8"),
            Err(DbError::HostNotAllowed(_))
        ));
    }

    #[test]
    fn exact_hostname_and_wildcard_matching() {
        let allow =
            AllowedHosts::from_env_str("SQL-01.College.Local, *.lab.local").unwrap();

        assert!(allow.check_host("sql-01.college.local").is_ok());
        assert!(allow.check_host("SQL-01.college.local.").is_ok());
        assert!(allow.check_host("pg1.lab.local").is_ok());
        assert!(allow.check_host("a.b.lab.local").is_ok());

        // Prevent suffix bypass and bare apex match
        assert!(matches!(
            allow.check_host("lab.local"),
            Err(DbError::HostNotAllowed(_))
        ));
        assert!(matches!(
            allow.check_host("evil-lab.local"),
            Err(DbError::HostNotAllowed(_))
        ));
        assert!(matches!(
            allow.check_host(".lab.local"),
            Err(DbError::HostNotAllowed(_))
        ));
        assert!(matches!(
            allow.check_host("other.college.local"),
            Err(DbError::HostNotAllowed(_))
        ));
    }

    #[test]
    fn rejects_malformed_allowlist_and_hosts() {
        assert!(AllowedHosts::from_env_str("10.0.0.0/99").is_err());
        assert!(AllowedHosts::from_env_str("*.local").is_err());
        assert!(AllowedHosts::from_env_str("foo.*.bar.com").is_err());

        let allow = AllowedHosts::unrestricted();
        assert!(matches!(
            allow.check_host(""),
            Err(DbError::InvalidConfig(_))
        ));
        assert!(matches!(
            allow.check_host("host with space"),
            Err(DbError::InvalidConfig(_))
        ));
        assert!(matches!(
            allow.check_host("127.0.0.1/path"),
            Err(DbError::InvalidConfig(_))
        ));
    }

    #[tokio::test]
    async fn async_dns_validation_blocks_disallowed_ip_and_allows_exact() {
        let allow = AllowedHosts::from_env_str("10.99.0.0/16").unwrap();
        // Loopback literal is immediately rejected
        assert!(matches!(
            allow.validate_host_and_dns("127.0.0.1", 5432).await,
            Err(DbError::HostNotAllowed(_))
        ));
        // "localhost" resolves to 127.0.0.1 / ::1 which is NOT in 10.99.0.0/16
        assert!(matches!(
            allow.validate_host_and_dns("localhost", 5432).await,
            Err(DbError::HostNotAllowed(_))
        ));

        let loopback = AllowedHosts::from_env_str("127.0.0.1, ::1").unwrap();
        assert!(loopback.validate_host_and_dns("127.0.0.1", 5432).await.is_ok());
        assert!(loopback.validate_host_and_dns("localhost", 5432).await.is_ok());
        assert!(matches!(
            loopback.validate_host_and_dns("127.0.0.1", 0).await,
            Err(DbError::InvalidConfig(_))
        ));
    }
}
