use std::{net::SocketAddr, path::PathBuf};

use anyhow::Context;
use clap::Parser;

#[derive(Debug, Clone, Parser)]
#[command(name = "web-library-poc")]
#[command(about = "Single-binary WACZ library and replay POC")]
pub struct Config {
    #[arg(long, env = "WEB_LIBRARY_BIND", default_value = "127.0.0.1:8443")]
    pub bind: SocketAddr,

    #[arg(long, env = "WEB_LIBRARY_DATA_DIR", default_value = "./data")]
    pub data_dir: PathBuf,

    #[arg(long, env = "WEB_LIBRARY_HTTP", default_value_t = false)]
    pub http: bool,

    #[arg(long, env = "WEB_LIBRARY_TLS_CERT_PATH")]
    pub tls_cert_path: Option<PathBuf>,

    #[arg(long, env = "WEB_LIBRARY_TLS_KEY_PATH")]
    pub tls_key_path: Option<PathBuf>,

    #[arg(
        long = "tls-host",
        env = "WEB_LIBRARY_TLS_HOSTS",
        value_delimiter = ',',
        value_name = "HOST"
    )]
    pub tls_hosts: Vec<String>,

    #[arg(
        long,
        env = "WEB_LIBRARY_MAX_UPLOAD_BYTES",
        default_value_t = 2_147_483_648_u64
    )]
    pub max_upload_bytes: u64,
}

impl Config {
    pub fn archive_dir(&self) -> PathBuf {
        self.data_dir.join("archives")
    }

    pub fn thumbnail_dir(&self) -> PathBuf {
        self.data_dir.join("thumbnails")
    }

    pub fn database_path(&self) -> PathBuf {
        self.data_dir.join("library.sqlite3")
    }

    pub fn resolved_tls_cert_path(&self) -> PathBuf {
        self.tls_cert_path
            .clone()
            .unwrap_or_else(|| self.data_dir.join("tls").join("cert.pem"))
    }

    pub fn resolved_tls_key_path(&self) -> PathBuf {
        self.tls_key_path
            .clone()
            .unwrap_or_else(|| self.data_dir.join("tls").join("key.pem"))
    }

    pub fn resolved_tls_ca_path(&self) -> PathBuf {
        self.data_dir.join("tls").join("dev-ca.pem")
    }

    pub fn resolved_tls_ca_key_path(&self) -> PathBuf {
        self.data_dir.join("tls").join("dev-ca-key.pem")
    }

    pub fn resolved_tls_hosts_path(&self) -> PathBuf {
        self.data_dir.join("tls").join("hosts.txt")
    }

    pub fn uses_generated_tls(&self) -> bool {
        !self.http && self.tls_cert_path.is_none() && self.tls_key_path.is_none()
    }

    pub fn ensure_dirs(&self) -> anyhow::Result<()> {
        std::fs::create_dir_all(self.archive_dir())
            .with_context(|| format!("create {}", self.archive_dir().display()))?;

        std::fs::create_dir_all(self.thumbnail_dir())
            .with_context(|| format!("create {}", self.thumbnail_dir().display()))?;

        if !self.http {
            if let Some(parent) = self.resolved_tls_cert_path().parent() {
                std::fs::create_dir_all(parent)
                    .with_context(|| format!("create {}", parent.display()))?;
            }
            if let Some(parent) = self.resolved_tls_key_path().parent() {
                std::fs::create_dir_all(parent)
                    .with_context(|| format!("create {}", parent.display()))?;
            }
        }

        Ok(())
    }
}
