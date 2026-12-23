use std::{
    collections::VecDeque, env, io, mem::size_of, os::windows::process::CommandExt, path::PathBuf,
    process::Command, ptr, thread,
};

use reqwest::Url;
use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder},
    platform::{
        run_return::EventLoopExtRunReturn,
        windows::{IconExtWindows, WindowBuilderExtWindows, WindowExtWindows},
    },
    window::{Icon, ResizeDirection, Window, WindowBuilder},
};
use windows_sys::Win32::{
    Graphics::Gdi::{GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromWindow},
    System::Com::{
        COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx, CoUninitialize,
    },
    UI::{
        Shell::{SEE_MASK_NOASYNC, SHELLEXECUTEINFOW, ShellExecuteExW},
        WindowsAndMessaging::{
            GetWindowPlacement, MB_ICONERROR, MessageBoxW, SW_HIDE, SW_SHOWNORMAL, SWP_NOACTIVATE,
            SWP_NOZORDER, SetWindowPlacement, SetWindowPos, WINDOWPLACEMENT,
        },
    },
};
use wry::{NewWindowResponse, WebContext, WebViewBuilder, WebViewBuilderExtWindows};

const DEFAULT_INNER_WIDTH: u32 = 1280;
const DEFAULT_INNER_HEIGHT: u32 = 800;
const MIN_INNER_WIDTH: u32 = 900;
const MIN_INNER_HEIGHT: u32 = 560;
const MAX_REMEMBERED_DOWNLOADS: usize = 64;

enum DesktopEvent {
    DownloadComplete(PathBuf),
    WindowCommand(WindowCommand),
}

enum WindowCommand {
    Drag,
    ResizeNorth,
    Minimize,
    ToggleMaximize,
    Close,
    SetTitle(String),
    SyncState,
    RevealDownload(String),
}

fn parse_window_command(body: &str) -> Option<WindowCommand> {
    if let Some(title) = body.strip_prefix("title:") {
        return Some(WindowCommand::SetTitle(title.trim().to_owned()));
    }
    if let Some(path) = body.strip_prefix("revealDownload:") {
        let trimmed = path.trim();
        if !trimmed.is_empty() {
            return Some(WindowCommand::RevealDownload(trimmed.to_owned()));
        }
        return None;
    }
    match body {
        "drag" => Some(WindowCommand::Drag),
        "resizeNorth" => Some(WindowCommand::ResizeNorth),
        "minimize" => Some(WindowCommand::Minimize),
        "toggleMaximize" => Some(WindowCommand::ToggleMaximize),
        "close" => Some(WindowCommand::Close),
        "syncState" => Some(WindowCommand::SyncState),
        _ => None,
    }
}

fn remember_download(downloads: &mut VecDeque<PathBuf>, path: PathBuf) {
    downloads.retain(|item| item != &path);
    downloads.push_back(path);
    while downloads.len() > MAX_REMEMBERED_DOWNLOADS {
        downloads.pop_front();
    }
}

fn find_remembered_download(downloads: &VecDeque<PathBuf>, raw: &str) -> Option<PathBuf> {
    downloads
        .iter()
        .rev()
        .find(|item| item.to_string_lossy() == raw)
        .cloned()
}

fn push_window_state(webview: &wry::WebView, page_origin: &str, maximized: bool) {
    let _ = webview.evaluate_script(&format!(
        "if (location.origin === {page_origin} && window.__WEIBO_DESKTOP__) {{
            window.__WEIBO_DESKTOP__.maximized = {maximized};
            window.dispatchEvent(new CustomEvent('desktop-window-state', {{ detail: {{ maximized: {maximized} }} }}));
        }}"
    ));
}

pub fn run(url: &str) -> Result<(), Box<dyn std::error::Error>> {
    let origin = Url::parse(url)?.origin();
    let page_origin = serde_json::to_string(&origin.ascii_serialization())?;
    let ipc_origin = origin.clone();
    let navigate = move |url: String| {
        let Ok(url) = Url::parse(&url) else {
            return false;
        };
        if url.origin() == origin {
            return true;
        }
        if matches!(url.scheme(), "http" | "https") {
            open_external_url(url);
        }
        false
    };

    let mut event_loop = EventLoopBuilder::<DesktopEvent>::with_user_event().build();
    let download_events = event_loop.create_proxy();
    let ipc_events = event_loop.create_proxy();
    let icon = Icon::from_resource(1, None)?;
    let window = WindowBuilder::new()
        .with_title("Weibo Plus - https://github.com/findxyz/vb-weibo-plus")
        .with_inner_size(LogicalSize::new(DEFAULT_INNER_WIDTH, DEFAULT_INNER_HEIGHT))
        .with_min_inner_size(LogicalSize::new(MIN_INNER_WIDTH, MIN_INNER_HEIGHT))
        .with_decorations(false)
        .with_undecorated_shadow(true)
        .with_window_icon(Some(icon.clone()))
        .with_taskbar_icon(Some(icon))
        .with_visible(false)
        .build(&event_loop)?;
    let profile = env::var_os("LOCALAPPDATA")
        .map(|path| PathBuf::from(path).join("Weibo Plus").join("WebView2"));
    let mut context = WebContext::new(profile);
    let init_script = format!(
        "(() => {{
            if (location.origin !== {page_origin}) return;
            window.__WEIBO_DESKTOP__ = {{
                maximized: true,
                drag() {{ window.ipc.postMessage('drag'); }},
                resizeNorth() {{ window.ipc.postMessage('resizeNorth'); }},
                minimize() {{ window.ipc.postMessage('minimize'); }},
                toggleMaximize() {{ window.ipc.postMessage('toggleMaximize'); }},
                close() {{ window.ipc.postMessage('close'); }},
                setTitle(title) {{ window.ipc.postMessage('title:' + String(title || '')); }},
                syncState() {{ window.ipc.postMessage('syncState'); }},
                revealDownload(path) {{ window.ipc.postMessage('revealDownload:' + String(path || '')); }},
            }};
        }})();"
    );
    let webview = WebViewBuilder::new_with_web_context(&mut context)
        .with_url(url)
        .with_initialization_script(&init_script)
        .with_general_autofill_enabled(false)
        .with_additional_browser_args("")
        .with_navigation_handler(navigate.clone())
        .with_new_window_req_handler(move |url, _| {
            if navigate(url) {
                NewWindowResponse::Allow
            } else {
                NewWindowResponse::Deny
            }
        })
        .with_ipc_handler(move |request| {
            let valid_origin = Url::parse(&request.uri().to_string())
                .ok()
                .is_some_and(|uri| uri.origin() == ipc_origin);
            if !valid_origin {
                return;
            }
            if let Some(command) = parse_window_command(request.body()) {
                let _ = ipc_events.send_event(DesktopEvent::WindowCommand(command));
            }
        })
        .with_download_completed_handler(move |_, path, success| {
            if success && let Some(path) = path {
                let _ = download_events.send_event(DesktopEvent::DownloadComplete(path));
            }
        })
        .build(&window)
        .map_err(|error| {
            format!("无法创建 WebView2 窗口，请检查 Microsoft Edge WebView2 运行时。\n{error}")
        })?;
    center_window(&window);
    window.set_maximized(true);
    window.set_visible(true);
    let mut minimized = false;
    let mut maximized = window.is_maximized();
    let mut centered_after_restore = false;
    let mut completed_downloads: VecDeque<PathBuf> = VecDeque::new();
    event_loop.run_return(|event, _, control_flow| match event {
        Event::UserEvent(DesktopEvent::DownloadComplete(path)) => {
            remember_download(&mut completed_downloads, path.clone());
            if let Ok(path) = serde_json::to_string(&path.to_string_lossy()) {
                let _ = webview.evaluate_script(&format!(
                    "if (location.origin === {page_origin}) {{
                        window.dispatchEvent(new CustomEvent('desktop-download-complete', {{ detail: {path} }}));
                    }}"
                ));
            }
        }
        Event::UserEvent(DesktopEvent::WindowCommand(command)) => match command {
            WindowCommand::Drag => {
                if window.is_maximized() {
                    centered_after_restore = true;
                }
                let _ = window.drag_window();
            }
            WindowCommand::ResizeNorth => {
                if !window.is_maximized() {
                    let _ = window.drag_resize_window(ResizeDirection::North);
                }
            }
            WindowCommand::Minimize => {
                window.set_minimized(true);
            }
            WindowCommand::ToggleMaximize => {
                window.set_maximized(!window.is_maximized());
            }
            WindowCommand::Close => {
                *control_flow = ControlFlow::Exit;
            }
            WindowCommand::SetTitle(title) => {
                if !title.is_empty() {
                    window.set_title(&title);
                }
            }
            WindowCommand::SyncState => {
                if !window.is_minimized() {
                    let current = window.is_maximized();
                    maximized = current;
                    push_window_state(&webview, &page_origin, current);
                }
            }
            WindowCommand::RevealDownload(raw_path) => {
                if let Some(path) = find_remembered_download(&completed_downloads, &raw_path)
                    && path.exists()
                {
                    reveal_downloaded_file(path);
                }
            }
        },
        Event::WindowEvent {
            event: WindowEvent::CloseRequested,
            ..
        } => *control_flow = ControlFlow::Exit,
        Event::WindowEvent {
            event: WindowEvent::Resized(_),
            ..
        } => {
            let (visibility_change, maximized_change) = handle_window_resize(
                &window,
                &mut minimized,
                &mut maximized,
                &mut centered_after_restore,
            );
            if let Some(visible) = visibility_change {
                let _ = webview.set_visible(visible);
            }
            if let Some(is_maximized) = maximized_change {
                push_window_state(&webview, &page_origin, is_maximized);
            }
        }
        _ => {}
    });
    Ok(())
}

fn reveal_downloaded_file(path: PathBuf) {
    thread::spawn(move || {
        let raw = path.to_string_lossy();
        let display_path = raw.strip_prefix(r"\\?\").unwrap_or(&raw);
        let arg = format!("/select,\"{display_path}\"");
        if let Err(error) = Command::new("explorer.exe").raw_arg(&arg).spawn() {
            eprintln!("定位下载文件失败：{error}");
        }
    });
}

fn open_external_url(url: Url) {
    thread::spawn(move || {
        let url: Vec<u16> = url.as_str().encode_utf16().chain([0]).collect();
        let mut launch = SHELLEXECUTEINFOW {
            cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_NOASYNC,
            lpFile: url.as_ptr(),
            nShow: SW_SHOWNORMAL,
            ..Default::default()
        };
        let status = unsafe {
            CoInitializeEx(
                ptr::null(),
                (COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as u32,
            )
        };
        if status < 0 {
            eprintln!("打开浏览器失败：COM 初始化错误 {status:#010x}");
            return;
        }
        if unsafe { ShellExecuteExW(&mut launch) } == 0 {
            eprintln!("打开浏览器失败：{}", io::Error::last_os_error());
        }
        unsafe { CoUninitialize() };
    });
}

fn handle_window_resize(
    window: &Window,
    minimized: &mut bool,
    maximized: &mut bool,
    centered_after_restore: &mut bool,
) -> (Option<bool>, Option<bool>) {
    let next_minimized = window.is_minimized();
    let visibility_change = if *minimized != next_minimized {
        *minimized = next_minimized;
        Some(!*minimized)
    } else {
        None
    };
    if *minimized {
        return (visibility_change, None);
    }
    let next_maximized = window.is_maximized();
    let maximized_change = if *maximized != next_maximized {
        *maximized = next_maximized;
        if !*maximized && !*centered_after_restore {
            *centered_after_restore = true;
            center_window(window);
        }
        Some(*maximized)
    } else {
        None
    };
    (visibility_change, maximized_change)
}

fn center_window(window: &Window) {
    if window.is_minimized() || window.is_maximized() {
        return;
    }
    let hwnd = window.hwnd() as _;
    let mut monitor_info = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    let monitor = unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) };
    if unsafe { GetMonitorInfoW(monitor, &mut monitor_info) } == 0 {
        return;
    }
    let area = monitor_info.rcWork;
    let available_width = area.right - area.left;
    let available_height = area.bottom - area.top;
    let max_width = (available_width - 48).max(available_width * 9 / 10);
    let max_height = (available_height - 48).max(available_height * 9 / 10);
    let scale = window.scale_factor();
    let min_width = (f64::from(MIN_INNER_WIDTH) * scale).round() as i32;
    let min_height = (f64::from(MIN_INNER_HEIGHT) * scale).round() as i32;
    let size = window.outer_size();
    let width = (size.width as i32)
        .max(min_width)
        .min(max_width)
        .min(available_width);
    let height = (size.height as i32)
        .max(min_height)
        .min(max_height)
        .min(available_height);
    let x = area.left + (available_width - width) / 2;
    let y = area.top + (available_height - height) / 2;
    let mut placement = WINDOWPLACEMENT {
        length: size_of::<WINDOWPLACEMENT>() as u32,
        ..Default::default()
    };
    if unsafe { GetWindowPlacement(hwnd, &mut placement) } != 0 {
        if !window.is_visible() {
            placement.showCmd = SW_HIDE as u32;
        }
        let work_x = x - area.left;
        let work_y = y - area.top;
        placement.rcNormalPosition.left = work_x;
        placement.rcNormalPosition.top = work_y;
        placement.rcNormalPosition.right = work_x + width;
        placement.rcNormalPosition.bottom = work_y + height;
        unsafe { SetWindowPlacement(hwnd, &placement) };
    }
    unsafe {
        SetWindowPos(
            hwnd,
            ptr::null_mut(),
            x,
            y,
            width,
            height,
            SWP_NOACTIVATE | SWP_NOZORDER,
        )
    };
}

pub fn show_error(error: &str) {
    let text: Vec<u16> = error.encode_utf16().chain([0]).collect();
    let title: Vec<u16> = "Weibo Plus".encode_utf16().chain([0]).collect();
    unsafe { MessageBoxW(ptr::null_mut(), text.as_ptr(), title.as_ptr(), MB_ICONERROR) };
}

#[cfg(test)]
mod tests {
    use super::*;
    use tao::platform::windows::EventLoopBuilderExtWindows;

    #[test]
    fn parse_window_command_parses_reveal_download() {
        assert!(matches!(
            parse_window_command(r"revealDownload:C:\Users\demo\Downloads\report.md"),
            Some(WindowCommand::RevealDownload(path)) if path == r"C:\Users\demo\Downloads\report.md"
        ));
        assert!(parse_window_command("revealDownload:   ").is_none());
    }

    #[test]
    fn remembered_downloads_enforce_allowlist_and_capacity() {
        let mut downloads = VecDeque::new();
        for i in 0..(MAX_REMEMBERED_DOWNLOADS + 3) {
            remember_download(&mut downloads, PathBuf::from(format!(r"C:\tmp\file-{i}.txt")));
        }
        assert_eq!(downloads.len(), MAX_REMEMBERED_DOWNLOADS);
        assert!(find_remembered_download(&downloads, r"C:\tmp\file-0.txt").is_none());
        assert_eq!(
            find_remembered_download(&downloads, &format!(r"C:\tmp\file-{}.txt", MAX_REMEMBERED_DOWNLOADS + 2)),
            Some(PathBuf::from(format!(r"C:\tmp\file-{}.txt", MAX_REMEMBERED_DOWNLOADS + 2)))
        );
        assert!(find_remembered_download(&downloads, r"C:\Windows\System32\cmd.exe").is_none());
    }

    #[test]
    fn minimize_before_first_restore_keeps_normal_window_size() {
        let mut event_loop = EventLoopBuilder::<DesktopEvent>::with_user_event()
            .with_any_thread(true)
            .build();
        let window = WindowBuilder::new()
            .with_title("test")
            .with_inner_size(LogicalSize::new(DEFAULT_INNER_WIDTH, DEFAULT_INNER_HEIGHT))
            .with_min_inner_size(LogicalSize::new(MIN_INNER_WIDTH, MIN_INNER_HEIGHT))
            .with_decorations(false)
            .with_undecorated_shadow(true)
            .with_visible(false)
            .build(&event_loop)
            .unwrap();
        center_window(&window);
        window.set_maximized(true);
        window.set_visible(true);
        let mut step = 0;
        let mut minimized = false;
        let mut maximized = window.is_maximized();
        let mut centered_after_restore = false;
        let mut pushed_maximized_during_minimize = false;
        let mut restored_inner = None;
        event_loop.run_return(|event, _, control_flow| {
            *control_flow = ControlFlow::Poll;
            if let Event::WindowEvent {
                event: WindowEvent::Resized(_),
                ..
            } = event
            {
                let (_, maximized_change) = handle_window_resize(
                    &window,
                    &mut minimized,
                    &mut maximized,
                    &mut centered_after_restore,
                );
                if minimized && maximized_change.is_some() {
                    pushed_maximized_during_minimize = true;
                }
            }
            if matches!(event, Event::MainEventsCleared) {
                step += 1;
                match step {
                    5 => window.set_minimized(true),
                    15 => window.set_minimized(false),
                    25 => window.set_maximized(false),
                    35 => {
                        restored_inner = Some(window.inner_size());
                        *control_flow = ControlFlow::Exit;
                    }
                    _ => {}
                }
            }
        });
        assert!(!pushed_maximized_during_minimize);
        let restored = restored_inner.expect("window should complete restore");
        let scale = window.scale_factor();
        let expected_min_w = (f64::from(MIN_INNER_WIDTH) * scale).floor() as u32;
        let expected_min_h = (f64::from(MIN_INNER_HEIGHT) * scale).floor() as u32;
        assert!(
            restored.width >= expected_min_w && restored.height >= expected_min_h,
            "restored inner size collapsed to {restored:?} (min {expected_min_w}x{expected_min_h})"
        );
    }
}
