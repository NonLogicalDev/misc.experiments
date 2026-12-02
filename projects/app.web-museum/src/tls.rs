use std::{net::IpAddr, path::Path};

use anyhow::{bail, Context};
use axum_server::tls_rustls::RustlsConfig;
use rcgen::{
    BasicConstraints, Certificate, CertificateParams, DnType, ExtendedKeyUsagePurpose, IsCa,
    KeyPair, KeyUsagePurpose,
};
use time::{Duration, OffsetDateTime};

use crate::config::Config;

pub async fn rustls_config(config: &Config) -> anyhow::Result<RustlsConfig> {
    let cert_path = config.resolved_tls_cert_path();
    let key_path = config.resolved_tls_key_path();

    match (&config.tls_cert_path, &config.tls_key_path) {
        (None, None) => ensure_generated_certificate(config, &cert_path, &key_path)?,
        (Some(_), Some(_)) => {}
        _ => bail!("both TLS cert and key paths must be provided together"),
    }

    RustlsConfig::from_pem_file(&cert_path, &key_path)
        .await
        .with_context(|| {
            format!(
                "load TLS certificate {} and key {}",
                cert_path.display(),
                key_path.display()
            )
        })
}

fn ensure_generated_certificate(
    config: &Config,
    cert_path: &Path,
    key_path: &Path,
) -> anyhow::Result<()> {
    let subject_alt_names = subject_alt_names(config);
    let hosts_marker = subject_alt_names.join("\n");
    let hosts_path = config.resolved_tls_hosts_path();
    let ca_path = config.resolved_tls_ca_path();
    let ca_key_path = config.resolved_tls_ca_key_path();

    let existing_hosts = std::fs::read_to_string(&hosts_path).unwrap_or_default();
    if cert_path.exists()
        && key_path.exists()
        && ca_path.exists()
        && ca_key_path.exists()
        && existing_hosts == hosts_marker
    {
        return Ok(());
    }

    let (ca_cert, ca_key) = load_or_create_ca(&ca_path, &ca_key_path)?;
    let server_key = KeyPair::generate().context("generate server TLS key")?;
    let mut params = CertificateParams::new(subject_alt_names.clone())
        .context("build server TLS certificate params")?;
    let (not_before, not_after) = validity_window(397);

    params
        .distinguished_name
        .push(DnType::CommonName, subject_alt_names[0].clone());
    params.use_authority_key_identifier_extension = true;
    params.not_before = not_before;
    params.not_after = not_after;
    params.key_usages.push(KeyUsagePurpose::DigitalSignature);
    params.key_usages.push(KeyUsagePurpose::KeyEncipherment);
    params
        .extended_key_usages
        .push(ExtendedKeyUsagePurpose::ServerAuth);

    let server_cert = params
        .signed_by(&server_key, &ca_cert, &ca_key)
        .context("sign server TLS certificate with local development CA")?;

    std::fs::write(cert_path, server_cert.pem())
        .with_context(|| format!("write {}", cert_path.display()))?;
    write_private_key(key_path, &server_key.serialize_pem())?;
    std::fs::write(&hosts_path, hosts_marker)
        .with_context(|| format!("write {}", hosts_path.display()))?;

    tracing::warn!(
        cert_path = %cert_path.display(),
        key_path = %key_path.display(),
        ca_path = %ca_path.display(),
        hosts = ?subject_alt_names,
        "generated local TLS certificate signed by Web Library development CA; trust the CA for Service Worker replay"
    );

    Ok(())
}

fn load_or_create_ca(ca_path: &Path, ca_key_path: &Path) -> anyhow::Result<(Certificate, KeyPair)> {
    if ca_path.exists() && ca_key_path.exists() {
        let ca_pem = std::fs::read_to_string(ca_path)
            .with_context(|| format!("read {}", ca_path.display()))?;
        let ca_key_pem = std::fs::read_to_string(ca_key_path)
            .with_context(|| format!("read {}", ca_key_path.display()))?;
        let ca_key = KeyPair::from_pem(&ca_key_pem).context("parse local development CA key")?;
        let ca_params =
            CertificateParams::from_ca_cert_pem(&ca_pem).context("parse local development CA")?;
        let ca_cert = ca_params
            .self_signed(&ca_key)
            .context("reconstruct local development CA signer")?;
        return Ok((ca_cert, ca_key));
    }

    let ca_key = KeyPair::generate().context("generate local development CA key")?;
    let mut params = CertificateParams::new(Vec::new()).context("build CA certificate params")?;
    let (not_before, not_after) = validity_window(3650);

    params
        .distinguished_name
        .push(DnType::CommonName, "Web Library Local Development CA");
    params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    params.not_before = not_before;
    params.not_after = not_after;
    params.key_usages.push(KeyUsagePurpose::DigitalSignature);
    params.key_usages.push(KeyUsagePurpose::KeyCertSign);
    params.key_usages.push(KeyUsagePurpose::CrlSign);

    let ca_cert = params
        .self_signed(&ca_key)
        .context("generate local development CA certificate")?;

    std::fs::write(ca_path, ca_cert.pem())
        .with_context(|| format!("write {}", ca_path.display()))?;
    write_private_key(ca_key_path, &ca_key.serialize_pem())?;

    Ok((ca_cert, ca_key))
}

fn subject_alt_names(config: &Config) -> Vec<String> {
    let mut names = Vec::new();
    push_unique(&mut names, "devpod-1.test".to_owned());
    push_unique(&mut names, "localhost".to_owned());
    push_unique(&mut names, "127.0.0.1".to_owned());

    for host in &config.tls_hosts {
        let host = host.trim();
        if !host.is_empty() {
            push_unique(&mut names, host.to_owned());
        }
    }

    match config.bind.ip() {
        IpAddr::V4(ip) if ip.is_unspecified() => {
            push_unique(&mut names, "127.0.0.1".to_owned());
        }
        IpAddr::V6(ip) if ip.is_unspecified() => {
            push_unique(&mut names, "::1".to_owned());
        }
        ip => push_unique(&mut names, ip.to_string()),
    }

    names
}

fn push_unique(items: &mut Vec<String>, value: String) {
    if !items.iter().any(|item| item == &value) {
        items.push(value);
    }
}

fn validity_window(days: i64) -> (OffsetDateTime, OffsetDateTime) {
    let day = Duration::days(1);
    let now = OffsetDateTime::now_utc();
    let not_before = now.checked_sub(day).unwrap_or(now);
    let not_after = now.checked_add(Duration::days(days)).unwrap_or(now);
    (not_before, not_after)
}

fn write_private_key(path: &Path, pem: &str) -> anyhow::Result<()> {
    std::fs::write(path, pem).with_context(|| format!("write {}", path.display()))?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))
            .with_context(|| format!("set permissions on {}", path.display()))?;
    }

    Ok(())
}
