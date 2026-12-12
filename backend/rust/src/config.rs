use std::env;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::time::Duration;
use std::{fs, io};

const CONFIG_FILE: &str = "weibo-plus.properties";

const ENV_OPTIONS: &[(&str, &str)] = &[
    ("SERVER_ADDRESS", "server.address"),
    ("SERVER_PORT", "server.port"),
    ("WEIBO_PORT", "server.port"),
    ("WEIBO_OPEN_BROWSER", "weibo.open-browser"),
    ("WEIBO_DATABASE_PATH", "weibo.database-path"),
    ("WEIBO_COOKIE_FILE", "weibo.cookie-file"),
    ("WEIBO_FRONTEND_DIR", "weibo.frontend-dir"),
    ("WEIBO_QR_TIMEOUT", "weibo.qr-timeout-seconds"),
    (
        "WEIBO_SYNC_GROUP_FIXED_DELAY",
        "weibo.chat.sync-group-fixed-delay",
    ),
    ("WEIBO_FFMPEG_PATH", "weibo.media.ffmpeg-path"),
    ("WEIBO_AI_BASE_URL", "weibo.ai.base-url"),
    ("WEIBO_AI_API_KEY", "weibo.ai.api-key"),
    ("WEIBO_AI_MODEL", "weibo.ai.model"),
    ("WEIBO_AI_TIMEOUT", "weibo.ai.timeout-seconds"),
    ("WEIBO_AI_SYSTEM_PROMPT", "weibo.ai.system-prompt"),
    ("WEIBO_QA_TIMEOUT", "weibo.qa.timeout-seconds"),
    ("WEIBO_QA_IDLE_TIMEOUT", "weibo.qa.idle-timeout-seconds"),
    ("SPRINGDOC_API_DOCS_ENABLED", "springdoc.api-docs.enabled"),
    (
        "SPRINGDOC_SWAGGER_UI_ENABLED",
        "springdoc.swagger-ui.enabled",
    ),
];

#[derive(Clone)]
pub struct Config {
    pub bind: SocketAddr,
    pub database_path: PathBuf,
    pub cookie_file: PathBuf,
    pub frontend_dir: PathBuf,
    pub open_browser: bool,
    pub ffmpeg_path: PathBuf,
    pub sync_group_fixed_delay: Duration,
    pub qr_timeout: Duration,
    pub ai_base_url: String,
    pub ai_api_key: String,
    pub ai_model: String,
    pub ai_timeout: Duration,
    pub ai_system_prompt: String,
    pub qa_timeout: Duration,
    pub qa_idle_timeout: Duration,
    pub openapi_enabled: bool,
    pub swagger_ui_enabled: bool,
    pub weibo_origin: Option<String>,
    pub current_version: Option<String>,
    pub release_latest_url: Option<String>,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            bind: SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 18080),
            database_path: "weibo.db".into(),
            cookie_file: ".weibo_cookie.txt".into(),
            frontend_dir: if cfg!(feature = "embed-frontend") {
                PathBuf::new()
            } else {
                PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../frontend/dist")
            },
            open_browser: cfg!(all(feature = "embed-frontend", windows)),
            ffmpeg_path: "ffmpeg".into(),
            sync_group_fixed_delay: Duration::from_secs(60),
            qr_timeout: Duration::from_secs(300),
            ai_base_url: String::new(),
            ai_api_key: String::new(),
            ai_model: "deepseek-v4-flash".into(),
            ai_timeout: Duration::from_secs(120),
            ai_system_prompt: "请用中文回复分析结果。".into(),
            qa_timeout: Duration::from_secs(1800),
            qa_idle_timeout: Duration::from_secs(900),
            openapi_enabled: false,
            swagger_ui_enabled: false,
            weibo_origin: None,
            current_version: None,
            release_latest_url: None,
        }
    }
}

impl Config {
    pub fn load() -> Result<Self, String> {
        let mut config = Self::default();
        let arguments = env::args().skip(1).collect::<Vec<_>>();
        let active_profiles = arguments
            .iter()
            .rev()
            .find_map(|argument| argument.strip_prefix("--spring.profiles.active="))
            .map(str::to_owned)
            .or_else(|| env::var("SPRING_PROFILES_ACTIVE").ok());
        if active_profiles
            .is_some_and(|profiles| profiles.split(',').any(|profile| profile.trim() == "dev"))
        {
            config.openapi_enabled = true;
            config.swagger_ui_enabled = true;
        }
        let executable = env::current_exe().map_err(|error| error.to_string())?;
        if let Some(directory) = executable.parent() {
            if cfg!(feature = "embed-frontend") {
                config.database_path = directory.join(config.database_path);
                config.cookie_file = directory.join(config.cookie_file);
            }
            config.load_file(directory)?;
        }
        for (variable, key) in ENV_OPTIONS {
            if let Ok(value) = env::var(variable) {
                config.apply(key, &value)?;
            }
        }
        for argument in arguments {
            let (key, value) = argument
                .strip_prefix("--")
                .and_then(|argument| argument.split_once('='))
                .ok_or_else(|| "配置参数应使用 --名称=值 格式。".to_owned())?;
            if key != "spring.profiles.active" {
                config.apply(key, value)?;
            }
        }
        Ok(config)
    }

    fn load_file(&mut self, directory: &Path) -> Result<(), String> {
        let path = directory.join(CONFIG_FILE);
        let content = match fs::read_to_string(&path) {
            Ok(content) => content,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(format!("读取配置文件失败：{}（{error}）。", path.display())),
        };
        for (index, line) in content.trim_start_matches('\u{feff}').lines().enumerate() {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            let at_line = |error: &str| format!("{} 第 {} 行：{error}", path.display(), index + 1);
            let (key, value) = line
                .split_once('=')
                .ok_or_else(|| at_line("配置应使用名称=值格式。"))?;
            let (key, value) = (key.trim(), value.trim());
            self.apply(key, value).map_err(|error| at_line(&error))?;
            let path_value = match key {
                "weibo.database-path" => &mut self.database_path,
                "weibo.cookie-file" => &mut self.cookie_file,
                "weibo.frontend-dir" if !value.is_empty() => &mut self.frontend_dir,
                "weibo.media.ffmpeg-path" if Path::new(value).components().count() > 1 => {
                    &mut self.ffmpeg_path
                }
                _ => continue,
            };
            *path_value = directory.join(&*path_value);
        }
        Ok(())
    }

    fn apply(&mut self, key: &str, value: &str) -> Result<(), String> {
        let invalid = || format!("配置值格式错误：{key}。");
        match key {
            "server.port" => self.bind.set_port(value.parse().map_err(|_| invalid())?),
            "server.address" => self.bind.set_ip(value.parse().map_err(|_| invalid())?),
            "weibo.database-path" => self.database_path = value.into(),
            "weibo.cookie-file" => self.cookie_file = value.into(),
            "weibo.frontend-dir" => self.frontend_dir = value.into(),
            "weibo.open-browser" => self.open_browser = value.parse().map_err(|_| invalid())?,
            "weibo.qr-timeout-seconds" => {
                self.qr_timeout = Duration::from_secs(value.parse().map_err(|_| invalid())?)
            }
            "weibo.chat.sync-group-fixed-delay" => {
                self.sync_group_fixed_delay = parse_duration(value).ok_or_else(invalid)?;
                if self.sync_group_fixed_delay.is_zero() {
                    return Err(invalid());
                }
            }
            "weibo.media.ffmpeg-path" => self.ffmpeg_path = value.into(),
            "weibo.ai.base-url" => self.ai_base_url = value.into(),
            "weibo.ai.api-key" => self.ai_api_key = value.into(),
            "weibo.ai.model" => self.ai_model = value.into(),
            "weibo.ai.timeout-seconds" => {
                self.ai_timeout = Duration::from_secs(value.parse().map_err(|_| invalid())?)
            }
            "weibo.ai.system-prompt" => self.ai_system_prompt = value.into(),
            "weibo.qa.timeout-seconds" => {
                self.qa_timeout = Duration::from_secs(value.parse().map_err(|_| invalid())?)
            }
            "weibo.qa.idle-timeout-seconds" => {
                self.qa_idle_timeout = Duration::from_secs(value.parse().map_err(|_| invalid())?)
            }
            "springdoc.api-docs.enabled" => {
                self.openapi_enabled = value.parse().map_err(|_| invalid())?
            }
            "springdoc.swagger-ui.enabled" => {
                self.swagger_ui_enabled = value.parse().map_err(|_| invalid())?
            }
            _ => {}
        }
        Ok(())
    }
}

fn parse_duration(value: &str) -> Option<Duration> {
    let (amount, millis) = if let Some(amount) = value.strip_suffix("ms") {
        (amount, 1)
    } else if let Some(amount) = value.strip_suffix('s') {
        (amount, 1_000)
    } else if let Some(amount) = value.strip_suffix('m') {
        (amount, 60_000)
    } else if let Some(amount) = value.strip_suffix('h') {
        (amount, 3_600_000)
    } else {
        (value, 1)
    };
    let amount: u64 = amount.parse().ok()?;
    amount.checked_mul(millis).map(Duration::from_millis)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loads_sidecar_values_and_resolves_relative_paths() {
        let directory = tempfile::tempdir().unwrap();
        fs::write(
            directory.path().join(CONFIG_FILE),
            "\u{feff}# 本地配置\r\n\r\nserver.port = 18081\r\nweibo.database-path = 数据/my posts.db\r\nweibo.ai.api-key = example==\r\nweibo.media.ffmpeg-path = ffmpeg\r\n",
        )
        .unwrap();
        let mut config = Config::default();
        config.load_file(directory.path()).unwrap();
        assert_eq!(config.bind.port(), 18081);
        assert_eq!(
            config.database_path,
            directory.path().join("数据/my posts.db")
        );
        assert_eq!(config.ai_api_key, "example==");
        assert_eq!(config.ffmpeg_path, Path::new("ffmpeg"));
    }

    #[test]
    fn reports_the_line_of_an_invalid_setting() {
        let directory = tempfile::tempdir().unwrap();
        fs::write(
            directory.path().join(CONFIG_FILE),
            "# 本地配置\nserver.port=no",
        )
        .unwrap();
        let error = Config::default().load_file(directory.path()).unwrap_err();
        assert!(error.ends_with("weibo-plus.properties 第 2 行：配置值格式错误：server.port。"));
    }

    #[test]
    fn ignores_unknown_settings() {
        let directory = tempfile::tempdir().unwrap();
        fs::write(
            directory.path().join(CONFIG_FILE),
            "server.port=18082\nweibo.unknown.option=anything\n",
        )
        .unwrap();
        let mut config = Config::default();
        config.load_file(directory.path()).unwrap();
        assert_eq!(config.bind.port(), 18082);
    }
}
