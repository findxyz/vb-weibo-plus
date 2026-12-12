use std::path::Path;
use std::process::Command;

fn main() -> std::io::Result<()> {
    println!("cargo:rerun-if-env-changed=WEIBO_APP_VERSION");
    for git_ref in [
        "../../.git/HEAD",
        "../../.git/packed-refs",
        "../../.git/refs/tags",
    ] {
        if Path::new(git_ref).exists() {
            println!("cargo:rerun-if-changed={git_ref}");
        }
    }
    let version = resolve_app_version();
    println!("cargo:rustc-env=WEIBO_APP_VERSION={version}");

    #[cfg(windows)]
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        let icon = "../../frontend/public/favicon.ico";
        println!("cargo:rerun-if-changed={icon}");
        winresource::WindowsResource::new()
            .set_icon(icon)
            .compile()?;
    }

    Ok(())
}

fn resolve_app_version() -> String {
    if let Ok(explicit) = std::env::var("WEIBO_APP_VERSION") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            return trimmed.to_owned();
        }
    }
    let output = Command::new("git")
        .args([
            "tag",
            "--points-at",
            "HEAD",
            "--list",
            "weibo-plus-*",
            "--sort=-creatordate",
        ])
        .current_dir("../..")
        .output();
    if let Ok(output) = output
        && output.status.success()
        && let Ok(text) = String::from_utf8(output.stdout)
        && let Some(tag) = text.lines().map(str::trim).find(|line| !line.is_empty())
    {
        return tag.to_owned();
    }
    "dev".to_owned()
}
