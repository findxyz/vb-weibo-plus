use std::collections::HashMap;
use std::io::{self, Read, Write};
use std::path::Path;
use std::sync::{Arc, Mutex};
#[cfg(test)]
use std::time::Duration;

#[cfg(windows)]
use std::sync::atomic::{AtomicBool, Ordering};

pub struct HiddenProcessLauncher {
    #[cfg(windows)]
    desktop: Mutex<WindowsDesktopState>,
}

#[cfg(windows)]
struct WindowsDesktopState {
    handle: isize,
    attempted: bool,
}

impl Default for HiddenProcessLauncher {
    fn default() -> Self {
        Self::new()
    }
}

impl HiddenProcessLauncher {
    pub fn new() -> Self {
        Self {
            #[cfg(windows)]
            desktop: Mutex::new(WindowsDesktopState {
                handle: 0,
                attempted: false,
            }),
        }
    }

    pub fn start(
        &self,
        command: &[String],
        working_directory: Option<&Path>,
        extra_env: &HashMap<String, String>,
    ) -> io::Result<Arc<HiddenProcess>> {
        if command.is_empty() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "启动命令不能为空。",
            ));
        }
        #[cfg(windows)]
        {
            self.start_windows_hidden(command, working_directory, extra_env)
        }
        #[cfg(not(windows))]
        {
            start_standard(command, working_directory, extra_env)
        }
    }
}

#[cfg(windows)]
impl Drop for HiddenProcessLauncher {
    fn drop(&mut self) {
        if let Ok(mut state) = self.desktop.lock()
            && state.handle != 0
        {
            unsafe {
                win32::CloseDesktop(state.handle);
            }
            state.handle = 0;
        }
    }
}

pub struct HiddenProcess {
    inner: HiddenProcessInner,
    stdin: Mutex<Option<Box<dyn Write + Send>>>,
    stdout: Mutex<Option<Box<dyn Read + Send>>>,
    stderr: Mutex<Option<Box<dyn Read + Send>>>,
}

enum HiddenProcessInner {
    #[cfg(windows)]
    Windows(WindowsProcessInner),
    #[cfg(not(windows))]
    Standard(StandardProcessInner),
}

impl HiddenProcess {
    pub fn pid(&self) -> u32 {
        match &self.inner {
            #[cfg(windows)]
            HiddenProcessInner::Windows(inner) => inner.pid,
            #[cfg(not(windows))]
            HiddenProcessInner::Standard(inner) => inner.pid,
        }
    }

    pub fn take_stdin(&self) -> Option<Box<dyn Write + Send>> {
        self.stdin.lock().ok()?.take()
    }

    pub fn take_stdout(&self) -> Option<Box<dyn Read + Send>> {
        self.stdout.lock().ok()?.take()
    }

    pub fn take_stderr(&self) -> Option<Box<dyn Read + Send>> {
        self.stderr.lock().ok()?.take()
    }

    pub fn is_alive(&self) -> bool {
        match &self.inner {
            #[cfg(windows)]
            HiddenProcessInner::Windows(inner) => inner.is_alive(),
            #[cfg(not(windows))]
            HiddenProcessInner::Standard(inner) => inner.is_alive(),
        }
    }

    #[cfg(test)]
    pub fn wait_for(&self, timeout: Duration) -> bool {
        match &self.inner {
            #[cfg(windows)]
            HiddenProcessInner::Windows(inner) => inner.wait_for(timeout),
            #[cfg(not(windows))]
            HiddenProcessInner::Standard(inner) => inner.wait_for(timeout),
        }
    }

    #[cfg(test)]
    pub fn exit_code(&self) -> Option<i32> {
        match &self.inner {
            #[cfg(windows)]
            HiddenProcessInner::Windows(inner) => inner.exit_code(),
            #[cfg(not(windows))]
            HiddenProcessInner::Standard(inner) => inner.exit_code(),
        }
    }

    pub fn destroy_tree(&self) {
        let _ = self.take_stdin();
        let _ = self.take_stdout();
        let _ = self.take_stderr();
        match &self.inner {
            #[cfg(windows)]
            HiddenProcessInner::Windows(inner) => inner.destroy_tree(),
            #[cfg(not(windows))]
            HiddenProcessInner::Standard(inner) => inner.destroy_tree(),
        }
    }
}

impl Drop for HiddenProcess {
    fn drop(&mut self) {
        self.destroy_tree();
    }
}

#[cfg(not(windows))]
struct StandardProcessInner {
    pid: u32,
    child: Mutex<std::process::Child>,
    exit_code: Mutex<Option<i32>>,
}

#[cfg(not(windows))]
impl StandardProcessInner {
    fn poll_exit(&self) -> Option<i32> {
        if let Ok(code) = self.exit_code.lock()
            && code.is_some()
        {
            return *code;
        }
        if let Ok(mut child) = self.child.lock()
            && let Ok(Some(status)) = child.try_wait()
        {
            let value = status.code().unwrap_or(-1);
            if let Ok(mut code) = self.exit_code.lock() {
                *code = Some(value);
            }
            return Some(value);
        }
        None
    }

    fn is_alive(&self) -> bool {
        self.poll_exit().is_none()
    }

    #[cfg(test)]
    fn wait_for(&self, timeout: Duration) -> bool {
        let deadline = std::time::Instant::now() + timeout;
        loop {
            if self.poll_exit().is_some() {
                return true;
            }
            let now = std::time::Instant::now();
            if now >= deadline {
                return false;
            }
            std::thread::sleep(Duration::from_millis(20).min(deadline - now));
        }
    }

    #[cfg(test)]
    fn exit_code(&self) -> Option<i32> {
        self.poll_exit()
    }

    fn destroy_tree(&self) {
        if let Ok(mut child) = self.child.lock() {
            let _ = child.kill();
            if let Ok(status) = child.wait()
                && let Ok(mut code) = self.exit_code.lock()
            {
                *code = Some(status.code().unwrap_or(-1));
            }
        }
    }
}

#[cfg(not(windows))]
fn start_standard(
    command: &[String],
    working_directory: Option<&Path>,
    extra_env: &HashMap<String, String>,
) -> io::Result<Arc<HiddenProcess>> {
    let mut builder = std::process::Command::new(&command[0]);
    if command.len() > 1 {
        builder.args(&command[1..]);
    }
    if let Some(dir) = working_directory {
        builder.current_dir(dir);
    }
    builder.envs(extra_env);
    builder
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    let mut child = builder.spawn()?;
    let pid = child.id();
    let stdin = child
        .stdin
        .take()
        .map(|s| Box::new(s) as Box<dyn Write + Send>);
    let stdout = child
        .stdout
        .take()
        .map(|s| Box::new(s) as Box<dyn Read + Send>);
    let stderr = child
        .stderr
        .take()
        .map(|s| Box::new(s) as Box<dyn Read + Send>);
    Ok(Arc::new(HiddenProcess {
        inner: HiddenProcessInner::Standard(StandardProcessInner {
            pid,
            child: Mutex::new(child),
            exit_code: Mutex::new(None),
        }),
        stdin: Mutex::new(stdin),
        stdout: Mutex::new(stdout),
        stderr: Mutex::new(stderr),
    }))
}

#[cfg(windows)]
const HIDDEN_DESKTOP_NAME: &str = "WeiboPlusQaHidden";

#[cfg(windows)]
impl HiddenProcessLauncher {
    fn ensure_hidden_desktop(&self) -> Option<&'static str> {
        let mut state = self.desktop.lock().ok()?;
        if !state.attempted {
            state.attempted = true;
            let name = to_utf16_null(HIDDEN_DESKTOP_NAME);
            state.handle = unsafe {
                win32::CreateDesktopW(
                    name.as_ptr(),
                    std::ptr::null(),
                    std::ptr::null(),
                    0,
                    win32::DESKTOP_ACCESS,
                    std::ptr::null(),
                )
            };
        }
        if state.handle != 0 {
            Some(HIDDEN_DESKTOP_NAME)
        } else {
            None
        }
    }

    fn start_windows_hidden(
        &self,
        command: &[String],
        working_directory: Option<&Path>,
        extra_env: &HashMap<String, String>,
    ) -> io::Result<Arc<HiddenProcess>> {
        let mut inherit_attrs = win32::SecurityAttributes {
            length: std::mem::size_of::<win32::SecurityAttributes>() as u32,
            security_descriptor: std::ptr::null_mut(),
            inherit_handle: 1,
        };

        let (stdin_read, stdin_write) = create_pipe(&mut inherit_attrs, "创建标准输入管道失败")?;
        let stdin_read = WinHandleGuard::new(stdin_read);
        let stdin_write = WinHandleGuard::new(stdin_write);
        unsafe {
            win32::SetHandleInformation(stdin_write.raw(), win32::HANDLE_FLAG_INHERIT, 0);
        }

        let (stdout_read, stdout_write) = create_pipe(&mut inherit_attrs, "创建标准输出管道失败")?;
        let stdout_read = WinHandleGuard::new(stdout_read);
        let stdout_write = WinHandleGuard::new(stdout_write);
        unsafe {
            win32::SetHandleInformation(stdout_read.raw(), win32::HANDLE_FLAG_INHERIT, 0);
        }

        let (stderr_read, stderr_write) = create_pipe(&mut inherit_attrs, "创建标准错误管道失败")?;
        let stderr_read = WinHandleGuard::new(stderr_read);
        let stderr_write = WinHandleGuard::new(stderr_write);
        unsafe {
            win32::SetHandleInformation(stderr_read.raw(), win32::HANDLE_FLAG_INHERIT, 0);
        }

        let mut desktop_utf16 = self.ensure_hidden_desktop().map(to_utf16_null);
        let mut startup_info = win32::StartupInfoW {
            cb: std::mem::size_of::<win32::StartupInfoW>() as u32,
            reserved: std::ptr::null_mut(),
            desktop: desktop_utf16
                .as_mut()
                .map_or(std::ptr::null_mut(), Vec::as_mut_ptr),
            title: std::ptr::null_mut(),
            pos_x: 0,
            pos_y: 0,
            width_size: 0,
            height_size: 0,
            width_count_chars: 0,
            height_count_chars: 0,
            fill_attribute: 0,
            flags: win32::STARTF_USESTDHANDLES | win32::STARTF_USESHOWWINDOW,
            show_window: win32::SW_HIDE,
            cb_reserved2: 0,
            reserved2: std::ptr::null_mut(),
            std_input: stdin_read.raw(),
            std_output: stdout_write.raw(),
            std_error: stderr_write.raw(),
        };

        let resolved = resolve_windows_command(command);
        let mut cmd_line = to_utf16_null(&build_command_line(&resolved));
        let mut env_block = build_environment_block(extra_env);
        let cwd_utf16 = working_directory.map(|dir| to_utf16_null(&dir.to_string_lossy()));
        let mut proc_info = win32::ProcessInformation {
            process: 0,
            thread: 0,
            process_id: 0,
            thread_id: 0,
        };

        let ok = unsafe {
            win32::CreateProcessW(
                std::ptr::null(),
                cmd_line.as_mut_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1,
                win32::CREATE_NO_WINDOW | win32::CREATE_UNICODE_ENVIRONMENT,
                env_block.as_mut_ptr().cast(),
                cwd_utf16.as_ref().map_or(std::ptr::null(), Vec::as_ptr),
                &mut startup_info,
                &mut proc_info,
            )
        };
        if ok == 0 {
            let code = unsafe { win32::GetLastError() };
            return Err(win32_error(
                &format!("CreateProcessW 启动失败（{}）", resolved[0]),
                code,
            ));
        }

        drop(stdin_read);
        drop(stdout_write);
        drop(stderr_write);
        if proc_info.thread != 0 {
            unsafe {
                win32::CloseHandle(proc_info.thread);
            }
        }

        let stdin_handle = Arc::new(WinHandle::new(stdin_write.into_raw()));
        let stdout_handle = Arc::new(WinHandle::new(stdout_read.into_raw()));
        let stderr_handle = Arc::new(WinHandle::new(stderr_read.into_raw()));
        let process_handle = Arc::new(WinHandle::new(proc_info.process));

        Ok(Arc::new(HiddenProcess {
            inner: HiddenProcessInner::Windows(WindowsProcessInner {
                process: process_handle,
                pid: proc_info.process_id,
                stdin: Arc::clone(&stdin_handle),
                stdout: Arc::clone(&stdout_handle),
                stderr: Arc::clone(&stderr_handle),
                destroyed: AtomicBool::new(false),
            }),
            stdin: Mutex::new(Some(Box::new(WinPipeWriter {
                handle: stdin_handle,
            }))),
            stdout: Mutex::new(Some(Box::new(WinPipeReader {
                handle: stdout_handle,
            }))),
            stderr: Mutex::new(Some(Box::new(WinPipeReader {
                handle: stderr_handle,
            }))),
        }))
    }
}

#[cfg(windows)]
struct WinHandleGuard {
    handle: isize,
}

#[cfg(windows)]
impl WinHandleGuard {
    fn new(handle: isize) -> Self {
        Self { handle }
    }

    fn raw(&self) -> isize {
        self.handle
    }

    fn into_raw(mut self) -> isize {
        let value = self.handle;
        self.handle = 0;
        value
    }
}

#[cfg(windows)]
impl Drop for WinHandleGuard {
    fn drop(&mut self) {
        if self.handle != 0 {
            unsafe {
                win32::CloseHandle(self.handle);
            }
            self.handle = 0;
        }
    }
}

#[cfg(windows)]
struct WinHandle {
    handle: isize,
    closed: AtomicBool,
}

#[cfg(windows)]
impl WinHandle {
    fn new(handle: isize) -> Self {
        Self {
            handle,
            closed: AtomicBool::new(false),
        }
    }

    fn is_closed(&self) -> bool {
        self.closed.load(Ordering::Acquire)
    }

    fn raw(&self) -> isize {
        self.handle
    }

    fn close(&self) {
        if !self.closed.swap(true, Ordering::AcqRel) && self.handle != 0 {
            unsafe {
                win32::CloseHandle(self.handle);
            }
        }
    }
}

#[cfg(windows)]
impl Drop for WinHandle {
    fn drop(&mut self) {
        self.close();
    }
}

#[cfg(windows)]
struct WindowsProcessInner {
    process: Arc<WinHandle>,
    pid: u32,
    stdin: Arc<WinHandle>,
    stdout: Arc<WinHandle>,
    stderr: Arc<WinHandle>,
    destroyed: AtomicBool,
}

#[cfg(windows)]
impl WindowsProcessInner {
    fn is_alive(&self) -> bool {
        if self.destroyed.load(Ordering::Acquire) || self.process.is_closed() {
            return false;
        }
        unsafe { win32::WaitForSingleObject(self.process.raw(), 0) == win32::WAIT_TIMEOUT }
    }

    #[cfg(test)]
    fn wait_for(&self, timeout: Duration) -> bool {
        let deadline = std::time::Instant::now() + timeout;
        loop {
            if self.destroyed.load(Ordering::Acquire) || self.process.is_closed() {
                return true;
            }
            let now = std::time::Instant::now();
            let remaining_ms = deadline.saturating_duration_since(now).as_millis().min(200) as u32;
            let wait = unsafe { win32::WaitForSingleObject(self.process.raw(), remaining_ms) };
            if wait == win32::WAIT_OBJECT_0 {
                return true;
            }
            if now >= deadline {
                return false;
            }
        }
    }

    #[cfg(test)]
    fn exit_code(&self) -> Option<i32> {
        if self.process.is_closed() {
            return None;
        }
        let mut code: u32 = 0;
        let ok = unsafe { win32::GetExitCodeProcess(self.process.raw(), &mut code) };
        if ok == 0 || code == win32::STILL_ACTIVE {
            return None;
        }
        Some(code as i32)
    }

    fn destroy_tree(&self) {
        if self.destroyed.swap(true, Ordering::AcqRel) {
            return;
        }
        terminate_descendants(self.pid);
        if !self.process.is_closed() {
            unsafe {
                win32::TerminateProcess(self.process.raw(), 1);
            }
        }
        self.stdin.close();
        self.stdout.close();
        self.stderr.close();
        self.process.close();
    }
}

#[cfg(windows)]
struct WinPipeReader {
    handle: Arc<WinHandle>,
}

#[cfg(windows)]
impl Read for WinPipeReader {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.handle.is_closed() {
            return Ok(0);
        }
        if buf.is_empty() {
            return Ok(0);
        }
        let to_read = buf.len().min(u32::MAX as usize) as u32;
        let mut bytes_read: u32 = 0;
        let ok = unsafe {
            win32::ReadFile(
                self.handle.raw(),
                buf.as_mut_ptr(),
                to_read,
                &mut bytes_read,
                std::ptr::null_mut(),
            )
        };
        if ok == 0 {
            let err = unsafe { win32::GetLastError() };
            if err == win32::ERROR_BROKEN_PIPE || self.handle.is_closed() {
                return Ok(0);
            }
            return Err(win32_error("读取子进程管道失败", err));
        }
        Ok(bytes_read as usize)
    }
}

#[cfg(windows)]
impl Drop for WinPipeReader {
    fn drop(&mut self) {
        self.handle.close();
    }
}

#[cfg(windows)]
struct WinPipeWriter {
    handle: Arc<WinHandle>,
}

#[cfg(windows)]
impl Write for WinPipeWriter {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if self.handle.is_closed() {
            return Err(io::Error::new(
                io::ErrorKind::BrokenPipe,
                "子进程输入管道已关闭。",
            ));
        }
        if buf.is_empty() {
            return Ok(0);
        }
        let to_write = buf.len().min(u32::MAX as usize) as u32;
        let mut written: u32 = 0;
        let ok = unsafe {
            win32::WriteFile(
                self.handle.raw(),
                buf.as_ptr(),
                to_write,
                &mut written,
                std::ptr::null_mut(),
            )
        };
        if ok == 0 {
            let err = unsafe { win32::GetLastError() };
            return Err(win32_error("写入子进程管道失败", err));
        }
        if written == 0 {
            return Err(io::Error::new(
                io::ErrorKind::WriteZero,
                "写入子进程管道返回 0 字节。",
            ));
        }
        Ok(written as usize)
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[cfg(windows)]
impl Drop for WinPipeWriter {
    fn drop(&mut self) {
        self.handle.close();
    }
}

#[cfg(windows)]
fn create_pipe(
    attrs: &mut win32::SecurityAttributes,
    error_message: &str,
) -> io::Result<(isize, isize)> {
    let mut read_handle: isize = 0;
    let mut write_handle: isize = 0;
    let ok = unsafe { win32::CreatePipe(&mut read_handle, &mut write_handle, attrs, 0) };
    if ok == 0 {
        let code = unsafe { win32::GetLastError() };
        return Err(win32_error(error_message, code));
    }
    Ok((read_handle, write_handle))
}

#[cfg(windows)]
fn terminate_descendants(root_pid: u32) {
    let snapshot = unsafe { win32::CreateToolhelp32Snapshot(win32::TH32CS_SNAPPROCESS, 0) };
    if snapshot == 0 || snapshot == win32::INVALID_HANDLE_VALUE {
        return;
    }
    let _guard = WinHandleGuard::new(snapshot);
    let mut children_by_parent: HashMap<u32, Vec<u32>> = HashMap::new();
    let mut entry = win32::ProcessEntry32W {
        dw_size: std::mem::size_of::<win32::ProcessEntry32W>() as u32,
        cnt_usage: 0,
        th32_process_id: 0,
        th32_default_heap_id: 0,
        th32_module_id: 0,
        cnt_threads: 0,
        th32_parent_process_id: 0,
        pc_pri_class_base: 0,
        dw_flags: 0,
        sz_exe_file: [0; 260],
    };
    let mut has_entry = unsafe { win32::Process32FirstW(snapshot, &mut entry) != 0 };
    while has_entry {
        children_by_parent
            .entry(entry.th32_parent_process_id)
            .or_default()
            .push(entry.th32_process_id);
        has_entry = unsafe { win32::Process32NextW(snapshot, &mut entry) != 0 };
    }

    let mut stack = vec![root_pid];
    let mut to_kill = Vec::new();
    while let Some(parent) = stack.pop() {
        if let Some(children) = children_by_parent.remove(&parent) {
            for child in children {
                if child != root_pid {
                    to_kill.push(child);
                    stack.push(child);
                }
            }
        }
    }
    for pid in to_kill.into_iter().rev() {
        let handle = unsafe { win32::OpenProcess(win32::PROCESS_TERMINATE, 0, pid) };
        if handle != 0 {
            unsafe {
                win32::TerminateProcess(handle, 1);
                win32::CloseHandle(handle);
            }
        }
    }
}

#[cfg(windows)]
fn resolve_windows_command(command: &[String]) -> Vec<String> {
    let lower = command[0].to_ascii_lowercase();
    if lower.ends_with(".cmd") || lower.ends_with(".bat") {
        let mut wrapped = Vec::with_capacity(command.len() + 2);
        wrapped.push("cmd.exe".to_owned());
        wrapped.push("/c".to_owned());
        wrapped.extend(command.iter().cloned());
        return wrapped;
    }
    command.to_vec()
}

#[cfg(windows)]
fn build_environment_block(extra_env: &HashMap<String, String>) -> Vec<u16> {
    let mut merged: HashMap<String, (String, String)> = HashMap::new();
    for (key, value) in std::env::vars() {
        if !key.is_empty() {
            merged.insert(key.to_ascii_lowercase(), (key, value));
        }
    }
    for (key, value) in extra_env {
        if !key.is_empty() {
            merged.insert(key.to_ascii_lowercase(), (key.clone(), value.clone()));
        }
    }
    let mut entries: Vec<(String, String)> = merged.into_values().collect();
    entries.sort_by(|left, right| {
        left.0
            .to_ascii_lowercase()
            .cmp(&right.0.to_ascii_lowercase())
    });
    let mut out = Vec::new();
    for (key, value) in entries {
        out.extend(key.encode_utf16());
        out.push(b'=' as u16);
        out.extend(value.encode_utf16());
        out.push(0);
    }
    out.push(0);
    out
}

#[cfg(windows)]
fn to_utf16_null(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
fn win32_error(message: &str, error_code: u32) -> io::Error {
    io::Error::other(format!("{message}，Win32 错误码 = {error_code}"))
}

pub(crate) fn build_command_line(command: &[String]) -> String {
    let mut out = String::new();
    for (index, arg) in command.iter().enumerate() {
        if index > 0 {
            out.push(' ');
        }
        out.push_str(&quote_arg(arg));
    }
    out
}

pub(crate) fn quote_arg(arg: &str) -> String {
    if arg.is_empty() {
        return "\"\"".to_owned();
    }
    let needs_quotes = arg.chars().any(|ch| ch == ' ' || ch == '\t' || ch == '"');
    if !needs_quotes {
        return arg.to_owned();
    }
    let mut out = String::with_capacity(arg.len() + 4);
    out.push('"');
    let mut backslashes = 0usize;
    for ch in arg.chars() {
        if ch == '\\' {
            backslashes += 1;
        } else if ch == '"' {
            for _ in 0..(backslashes * 2 + 1) {
                out.push('\\');
            }
            out.push('"');
            backslashes = 0;
        } else {
            for _ in 0..backslashes {
                out.push('\\');
            }
            backslashes = 0;
            out.push(ch);
        }
    }
    for _ in 0..(backslashes * 2) {
        out.push('\\');
    }
    out.push('"');
    out
}

#[cfg(windows)]
mod win32 {
    use std::ffi::c_void;

    pub const HANDLE_FLAG_INHERIT: u32 = 0x0000_0001;
    pub const STARTF_USESHOWWINDOW: u32 = 0x0000_0001;
    pub const STARTF_USESTDHANDLES: u32 = 0x0000_0100;
    pub const SW_HIDE: u16 = 0;
    pub const CREATE_UNICODE_ENVIRONMENT: u32 = 0x0000_0400;
    pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    pub const DESKTOP_ACCESS: u32 = 0x01FF;
    #[cfg(test)]
    pub const WAIT_OBJECT_0: u32 = 0x0000_0000;
    pub const WAIT_TIMEOUT: u32 = 0x0000_0102;
    pub const ERROR_BROKEN_PIPE: u32 = 109;
    #[cfg(test)]
    pub const STILL_ACTIVE: u32 = 259;
    pub const TH32CS_SNAPPROCESS: u32 = 0x0000_0002;
    pub const INVALID_HANDLE_VALUE: isize = -1;
    pub const PROCESS_TERMINATE: u32 = 0x0001;

    #[repr(C)]
    pub struct SecurityAttributes {
        pub length: u32,
        pub security_descriptor: *mut c_void,
        pub inherit_handle: i32,
    }

    #[repr(C)]
    pub struct StartupInfoW {
        pub cb: u32,
        pub reserved: *mut u16,
        pub desktop: *mut u16,
        pub title: *mut u16,
        pub pos_x: u32,
        pub pos_y: u32,
        pub width_size: u32,
        pub height_size: u32,
        pub width_count_chars: u32,
        pub height_count_chars: u32,
        pub fill_attribute: u32,
        pub flags: u32,
        pub show_window: u16,
        pub cb_reserved2: u16,
        pub reserved2: *mut u8,
        pub std_input: isize,
        pub std_output: isize,
        pub std_error: isize,
    }

    #[repr(C)]
    pub struct ProcessInformation {
        pub process: isize,
        pub thread: isize,
        pub process_id: u32,
        pub thread_id: u32,
    }

    #[repr(C)]
    pub struct ProcessEntry32W {
        pub dw_size: u32,
        pub cnt_usage: u32,
        pub th32_process_id: u32,
        pub th32_default_heap_id: usize,
        pub th32_module_id: u32,
        pub cnt_threads: u32,
        pub th32_parent_process_id: u32,
        pub pc_pri_class_base: i32,
        pub dw_flags: u32,
        pub sz_exe_file: [u16; 260],
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        pub fn CreatePipe(
            read_pipe: *mut isize,
            write_pipe: *mut isize,
            pipe_attributes: *mut SecurityAttributes,
            size: u32,
        ) -> i32;

        pub fn SetHandleInformation(object: isize, mask: u32, flags: u32) -> i32;

        pub fn CreateProcessW(
            application_name: *const u16,
            command_line: *mut u16,
            process_attributes: *const c_void,
            thread_attributes: *const c_void,
            inherit_handles: i32,
            creation_flags: u32,
            environment: *mut c_void,
            current_directory: *const u16,
            startup_info: *mut StartupInfoW,
            process_information: *mut ProcessInformation,
        ) -> i32;

        pub fn ReadFile(
            file: isize,
            buffer: *mut u8,
            number_of_bytes_to_read: u32,
            number_of_bytes_read: *mut u32,
            overlapped: *mut c_void,
        ) -> i32;

        pub fn WriteFile(
            file: isize,
            buffer: *const u8,
            number_of_bytes_to_write: u32,
            number_of_bytes_written: *mut u32,
            overlapped: *mut c_void,
        ) -> i32;

        pub fn WaitForSingleObject(handle: isize, milliseconds: u32) -> u32;
        #[cfg(test)]
        pub fn GetExitCodeProcess(process: isize, exit_code: *mut u32) -> i32;
        pub fn TerminateProcess(process: isize, exit_code: u32) -> i32;
        pub fn CloseHandle(object: isize) -> i32;
        pub fn GetLastError() -> u32;
        pub fn CreateToolhelp32Snapshot(flags: u32, process_id: u32) -> isize;
        pub fn Process32FirstW(snapshot: isize, entry: *mut ProcessEntry32W) -> i32;
        pub fn Process32NextW(snapshot: isize, entry: *mut ProcessEntry32W) -> i32;
        pub fn OpenProcess(desired_access: u32, inherit_handle: i32, process_id: u32) -> isize;
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        pub fn CreateDesktopW(
            desktop: *const u16,
            device: *const u16,
            devmode: *const c_void,
            flags: u32,
            desired_access: u32,
            security_attributes: *const c_void,
        ) -> isize;

        pub fn CloseDesktop(desktop: isize) -> i32;
    }
}
