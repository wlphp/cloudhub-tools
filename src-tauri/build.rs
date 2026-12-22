fn main() {
    // 桌面端 tauri::generate_handler! 与 run() 闭包在 debug 构建（opt-level=0）下合计栈帧超过 1 MB，
    // Windows MSVC 默认 1 MB 主线程栈会触发 STATUS_STACK_OVERFLOW (0xc00000fd)。
    // 提高主程序栈保留空间至 8 MB（与 macOS/Linux 默认主线程栈一致，按需提交物理内存）。
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let target_env = std::env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();
    if target_os == "windows" && target_env == "msvc" {
        println!("cargo:rustc-link-arg-bin=cloudhub-tools=/STACK:8388608");
    }
    tauri_build::build()
}
