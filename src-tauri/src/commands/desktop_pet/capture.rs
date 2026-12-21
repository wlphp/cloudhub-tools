use chrono::Local;
use serde::{Deserialize, Serialize};
use std::{
    borrow::Cow,
    fs::OpenOptions,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread::JoinHandle,
    time::{Duration, Instant},
};

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureRegion {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenshotResult {
    pub path: String,
    pub file_name: String,
    pub width: u32,
    pub height: u32,
    pub copied: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenRecordStatus {
    pub recording: bool,
    pub file_name: Option<String>,
    pub elapsed_ms: Option<u64>,
    pub backend: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenRecordResult {
    pub path: String,
    pub file_name: String,
    pub duration_ms: u64,
    pub backend: String,
}

enum RecordingDriver {
    Ffmpeg {
        child: Child,
    },
    NativeAvi {
        stop_flag: Arc<AtomicBool>,
        handle: Option<JoinHandle<Result<(), String>>>,
    },
}

struct ActiveRecording {
    started_at: Instant,
    output_path: PathBuf,
    file_name: String,
    backend: &'static str,
    driver: RecordingDriver,
}

static RECORDING: Mutex<Option<ActiveRecording>> = Mutex::new(None);

fn desktop_dir() -> Result<PathBuf, String> {
    dirs::desktop_dir().ok_or_else(|| "无法定位桌面目录。".to_string())
}

fn reserve_desktop_path(prefix: &str, ext: &str) -> Result<(PathBuf, String), String> {
    let desktop = desktop_dir()?;
    let stamp = Local::now().format("%Y%m%d-%H%M%S").to_string();
    for suffix in 0..1000u32 {
        let name = if suffix == 0 {
            format!("{prefix}-{stamp}.{ext}")
        } else {
            format!("{prefix}-{stamp}-{suffix}.{ext}")
        };
        let path = desktop.join(&name);
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(_) => return Ok((path, name)),
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(_) => return Err("无法在桌面创建输出文件，请检查桌面目录权限。".to_string()),
        }
    }
    Err("桌面同名文件过多，请先整理后重试。".to_string())
}

#[cfg(target_os = "windows")]
pub fn virtual_screen_bounds() -> (i32, i32, i32, i32) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetSystemMetrics, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN,
        SM_YVIRTUALSCREEN,
    };
    unsafe {
        (
            GetSystemMetrics(SM_XVIRTUALSCREEN),
            GetSystemMetrics(SM_YVIRTUALSCREEN),
            GetSystemMetrics(SM_CXVIRTUALSCREEN),
            GetSystemMetrics(SM_CYVIRTUALSCREEN),
        )
    }
}

#[cfg(target_os = "windows")]
fn normalize_region(region: Option<CaptureRegion>) -> Result<(i32, i32, i32, i32), String> {
    let (vx, vy, vw, vh) = virtual_screen_bounds();
    if vw <= 0 || vh <= 0 {
        return Err("无法获取有效屏幕尺寸。".to_string());
    }
    match region {
        Some(r) => {
            let x1 = r.x.max(vx);
            let y1 = r.y.max(vy);
            let x2 = (r.x.saturating_add(r.width as i32)).min(vx + vw);
            let y2 = (r.y.saturating_add(r.height as i32)).min(vy + vh);
            let w = x2 - x1;
            let h = y2 - y1;
            if w < 2 || h < 2 {
                return Err("所选区域过小，请重新框选。".to_string());
            }
            Ok((x1, y1, w, h))
        }
        None => Ok((vx, vy, vw, vh)),
    }
}

#[cfg(target_os = "windows")]
struct CapturedFrame {
    width: u32,
    height: u32,
    rgba: Vec<u8>,
}

#[cfg(target_os = "windows")]
fn capture_region_rgba(x: i32, y: i32, width: i32, height: i32) -> Result<CapturedFrame, String> {
    use std::ffi::c_void;
    use windows_sys::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC,
        GetDIBits, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, CAPTUREBLT,
        DIB_RGB_COLORS, SRCCOPY,
    };

    if width <= 0 || height <= 0 {
        return Err("无效的截图区域尺寸。".to_string());
    }

    unsafe {
        let screen_dc = GetDC(std::ptr::null_mut());
        if screen_dc.is_null() {
            return Err("无法获取屏幕绘制上下文。".to_string());
        }
        let mem_dc = CreateCompatibleDC(screen_dc);
        if mem_dc.is_null() {
            ReleaseDC(std::ptr::null_mut(), screen_dc);
            return Err("无法创建内存绘制上下文。".to_string());
        }
        let bitmap = CreateCompatibleBitmap(screen_dc, width, height);
        if bitmap.is_null() {
            DeleteDC(mem_dc);
            ReleaseDC(std::ptr::null_mut(), screen_dc);
            return Err("无法创建屏幕位图缓冲区。".to_string());
        }

        let old_obj = SelectObject(mem_dc, bitmap as *mut c_void);
        let blt_ok = BitBlt(
            mem_dc,
            0,
            0,
            width,
            height,
            screen_dc,
            x,
            y,
            SRCCOPY | CAPTUREBLT,
        );

        let mut rgba = vec![0u8; (width as usize) * (height as usize) * 4];
        let dib_ok = if blt_ok != 0 {
            let mut bmi: BITMAPINFO = std::mem::zeroed();
            bmi.bmiHeader = BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB,
                biSizeImage: 0,
                biXPelsPerMeter: 0,
                biYPelsPerMeter: 0,
                biClrUsed: 0,
                biClrImportant: 0,
            };
            GetDIBits(
                mem_dc,
                bitmap,
                0,
                height as u32,
                rgba.as_mut_ptr() as *mut c_void,
                &mut bmi,
                DIB_RGB_COLORS,
            )
        } else {
            0
        };

        SelectObject(mem_dc, old_obj);
        DeleteObject(bitmap as *mut c_void);
        DeleteDC(mem_dc);
        ReleaseDC(std::ptr::null_mut(), screen_dc);

        if blt_ok == 0 || dib_ok == 0 {
            return Err("捕获屏幕画面失败。".to_string());
        }

        for px in rgba.chunks_exact_mut(4) {
            px.swap(0, 2);
            px[3] = 255;
        }

        Ok(CapturedFrame {
            width: width as u32,
            height: height as u32,
            rgba,
        })
    }
}

fn copy_rgba_to_clipboard(width: u32, height: u32, rgba: &[u8]) -> Result<(), String> {
    let mut clipboard = arboard::Clipboard::new().map_err(|e| format!("打开剪贴板失败：{e}"))?;
    clipboard
        .set_image(arboard::ImageData {
            width: width as usize,
            height: height as usize,
            bytes: Cow::Borrowed(rgba),
        })
        .map_err(|e| format!("写入剪贴板失败：{e}"))
}

pub fn take_screenshot(
    region: Option<CaptureRegion>,
    copy_only: bool,
) -> Result<ScreenshotResult, String> {
    #[cfg(target_os = "windows")]
    {
        let (x, y, width, height) = normalize_region(region)?;
        let frame = capture_region_rgba(x, y, width, height)?;

        if copy_only {
            copy_rgba_to_clipboard(frame.width, frame.height, &frame.rgba)?;
            return Ok(ScreenshotResult {
                path: String::new(),
                file_name: String::new(),
                width: frame.width,
                height: frame.height,
                copied: true,
            });
        }

        let (path, file_name) = reserve_desktop_path("CloudHub-截图", "png")?;
        let img = image::RgbaImage::from_raw(frame.width, frame.height, frame.rgba.clone())
            .ok_or_else(|| {
                let _ = std::fs::remove_file(&path);
                "构建截图图像失败。".to_string()
            })?;
        if let Err(err) = img.save_with_format(&path, image::ImageFormat::Png) {
            let _ = std::fs::remove_file(&path);
            return Err(format!("保存截图失败：{err}"));
        }
        let copied = copy_rgba_to_clipboard(frame.width, frame.height, &frame.rgba).is_ok();
        return Ok(ScreenshotResult {
            path: path.to_string_lossy().into_owned(),
            file_name,
            width: frame.width,
            height: frame.height,
            copied,
        });
    }

    #[cfg(target_os = "macos")]
    {
        let _ = region;
        let _ = copy_only;
        let (path, file_name) = reserve_desktop_path("CloudHub-截图", "png")?;
        let status = Command::new("screencapture")
            .args(["-x"])
            .arg(&path)
            .status()
            .map_err(|_| {
                let _ = std::fs::remove_file(&path);
                "无法调用系统截图工具 screencapture。".to_string()
            })?;
        if !status.success() {
            let _ = std::fs::remove_file(&path);
            return Err("系统截图未完成或被取消。".to_string());
        }
        let (width, height) = image::image_dimensions(&path).unwrap_or((0, 0));
        return Ok(ScreenshotResult {
            path: path.to_string_lossy().into_owned(),
            file_name,
            width,
            height,
            copied: false,
        });
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = (region, copy_only);
        Err("当前系统暂不支持快捷截图。".to_string())
    }
}

pub fn screen_record_status() -> ScreenRecordStatus {
    let guard = RECORDING.lock().unwrap_or_else(|e| e.into_inner());
    match guard.as_ref() {
        Some(active) => ScreenRecordStatus {
            recording: true,
            file_name: Some(active.file_name.clone()),
            elapsed_ms: Some(active.started_at.elapsed().as_millis() as u64),
            backend: Some(active.backend.to_string()),
        },
        None => ScreenRecordStatus {
            recording: false,
            file_name: None,
            elapsed_ms: None,
            backend: None,
        },
    }
}

#[cfg(target_os = "windows")]
fn find_ffmpeg_executable() -> Option<PathBuf> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let mut candidates = vec![PathBuf::from("ffmpeg")];
    if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
        candidates.push(
            PathBuf::from(local_app_data)
                .join("Microsoft")
                .join("WinGet")
                .join("Links")
                .join("ffmpeg.exe"),
        );
    }
    for candidate in candidates {
        let ok = Command::new(&candidate)
            .arg("-version")
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if ok {
            return Some(candidate);
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn try_start_ffmpeg_recording(
    output_path: &Path,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
) -> Option<Child> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let ffmpeg = find_ffmpeg_executable()?;
    let even_w = (width & !1).max(2);
    let even_h = (height & !1).max(2);
    let size_arg = format!("{even_w}x{even_h}");
    let offset_x_arg = x.to_string();
    let offset_y_arg = y.to_string();

    let mut child = Command::new(ffmpeg)
        .args([
            "-y",
            "-f",
            "gdigrab",
            "-framerate",
            "15",
            "-offset_x",
            &offset_x_arg,
            "-offset_y",
            &offset_y_arg,
            "-video_size",
            &size_arg,
            "-i",
            "desktop",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
        ])
        .arg(output_path)
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;

    std::thread::sleep(Duration::from_millis(320));
    match child.try_wait() {
        Ok(None) => Some(child),
        _ => None,
    }
}

#[cfg(target_os = "windows")]
fn record_native_avi_loop(
    output_path: PathBuf,
    x: i32,
    y: i32,
    raw_width: i32,
    raw_height: i32,
    stop_flag: Arc<AtomicBool>,
) -> Result<(), String> {
    use image::codecs::jpeg::JpegEncoder;
    use std::io::{Seek, SeekFrom, Write};

    let width = ((raw_width as u32) & !1).max(2);
    let height = ((raw_height as u32) & !1).max(2);
    let first = capture_region_rgba(x, y, width as i32, height as i32)?;
    let fps: u32 = 10;

    let mut file = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .open(&output_path)
        .map_err(|_| "无法写入桌面录屏文件。".to_string())?;

    file.write_all(b"RIFF\0\0\0\0AVI ").map_err(|e| e.to_string())?;
    file.write_all(b"LIST").map_err(|e| e.to_string())?;
    file.write_all(&192u32.to_le_bytes()).map_err(|e| e.to_string())?;
    file.write_all(b"hdrlavih").map_err(|e| e.to_string())?;
    file.write_all(&56u32.to_le_bytes()).map_err(|e| e.to_string())?;

    let avih_pos = file.stream_position().map_err(|e| e.to_string())?;
    let mut avih = [0u8; 56];
    let us_per_frame = 1_000_000u32 / fps;
    avih[0..4].copy_from_slice(&us_per_frame.to_le_bytes());
    avih[12..16].copy_from_slice(&0x10u32.to_le_bytes());
    avih[20..24].copy_from_slice(&1u32.to_le_bytes());
    avih[32..36].copy_from_slice(&width.to_le_bytes());
    avih[36..40].copy_from_slice(&height.to_le_bytes());
    file.write_all(&avih).map_err(|e| e.to_string())?;

    file.write_all(b"LIST").map_err(|e| e.to_string())?;
    file.write_all(&116u32.to_le_bytes()).map_err(|e| e.to_string())?;
    file.write_all(b"strlstrh").map_err(|e| e.to_string())?;
    file.write_all(&56u32.to_le_bytes()).map_err(|e| e.to_string())?;

    let strh_pos = file.stream_position().map_err(|e| e.to_string())?;
    let mut strh = [0u8; 56];
    strh[0..4].copy_from_slice(b"vids");
    strh[4..8].copy_from_slice(b"MJPG");
    strh[20..24].copy_from_slice(&1u32.to_le_bytes());
    strh[24..28].copy_from_slice(&fps.to_le_bytes());
    file.write_all(&strh).map_err(|e| e.to_string())?;

    file.write_all(b"strf").map_err(|e| e.to_string())?;
    file.write_all(&40u32.to_le_bytes()).map_err(|e| e.to_string())?;
    let mut strf = [0u8; 40];
    strf[0..4].copy_from_slice(&40u32.to_le_bytes());
    strf[4..8].copy_from_slice(&(width as i32).to_le_bytes());
    strf[8..12].copy_from_slice(&(height as i32).to_le_bytes());
    strf[12..14].copy_from_slice(&1u16.to_le_bytes());
    strf[14..16].copy_from_slice(&24u16.to_le_bytes());
    strf[16..20].copy_from_slice(b"MJPG");
    strf[20..24].copy_from_slice(&(width * height * 3).to_le_bytes());
    file.write_all(&strf).map_err(|e| e.to_string())?;

    let movi_list_pos = file.stream_position().map_err(|e| e.to_string())?;
    file.write_all(b"LIST\0\0\0\0movi").map_err(|e| e.to_string())?;
    let movi_data_start = movi_list_pos + 8;

    let mut indices: Vec<(u32, u32)> = Vec::new();
    let mut rgb_buf = vec![0u8; (width as usize) * (height as usize) * 3];
    let mut jpeg_buf: Vec<u8> = Vec::with_capacity(256 * 1024);
    let mut frame_count: u32 = 0;

    let mut encode_and_write = |frame: CapturedFrame| -> Result<(), String> {
        let src_w = frame.width as usize;
        let dst_w = width as usize;
        let dst_h = height as usize;
        for row_idx in 0..dst_h {
            let src_row = &frame.rgba[row_idx * src_w * 4..(row_idx * src_w + dst_w) * 4];
            let dst_row = &mut rgb_buf[row_idx * dst_w * 3..(row_idx + 1) * dst_w * 3];
            for (src_px, dst_px) in src_row.chunks_exact(4).zip(dst_row.chunks_exact_mut(3)) {
                dst_px[0] = src_px[0];
                dst_px[1] = src_px[1];
                dst_px[2] = src_px[2];
            }
        }
        jpeg_buf.clear();
        let mut encoder = JpegEncoder::new_with_quality(&mut jpeg_buf, 78);
        encoder
            .encode(&rgb_buf, width, height, image::ExtendedColorType::Rgb8)
            .map_err(|e| format!("编码录屏帧失败：{e}"))?;

        let chunk_offset =
            (file.stream_position().map_err(|e| e.to_string())? - movi_data_start) as u32;
        let chunk_len = jpeg_buf.len() as u32;
        file.write_all(b"00dc").map_err(|e| e.to_string())?;
        file.write_all(&chunk_len.to_le_bytes()).map_err(|e| e.to_string())?;
        file.write_all(&jpeg_buf).map_err(|e| e.to_string())?;
        if chunk_len % 2 == 1 {
            file.write_all(&[0u8]).map_err(|e| e.to_string())?;
        }
        indices.push((chunk_offset, chunk_len));
        frame_count += 1;
        Ok(())
    };

    encode_and_write(first)?;
    let frame_interval = Duration::from_millis(1000 / fps as u64);
    while !stop_flag.load(Ordering::Relaxed) {
        let tick_start = Instant::now();
        if let Ok(frame) = capture_region_rgba(x, y, width as i32, height as i32) {
            encode_and_write(frame)?;
        }
        let elapsed = tick_start.elapsed();
        if elapsed < frame_interval {
            std::thread::sleep(frame_interval - elapsed);
        }
    }

    let movi_end = file.stream_position().map_err(|e| e.to_string())?;
    let movi_size = (movi_end - movi_data_start) as u32;

    file.write_all(b"idx1").map_err(|e| e.to_string())?;
    let idx1_size = (indices.len() * 16) as u32;
    file.write_all(&idx1_size.to_le_bytes()).map_err(|e| e.to_string())?;
    for (offset, size) in &indices {
        file.write_all(b"00dc").map_err(|e| e.to_string())?;
        file.write_all(&0x10u32.to_le_bytes()).map_err(|e| e.to_string())?;
        file.write_all(&offset.to_le_bytes()).map_err(|e| e.to_string())?;
        file.write_all(&size.to_le_bytes()).map_err(|e| e.to_string())?;
    }

    let total_end = file.stream_position().map_err(|e| e.to_string())?;
    let riff_size = (total_end - 8) as u32;

    file.seek(SeekFrom::Start(4)).map_err(|e| e.to_string())?;
    file.write_all(&riff_size.to_le_bytes()).map_err(|e| e.to_string())?;

    file.seek(SeekFrom::Start(avih_pos + 16)).map_err(|e| e.to_string())?;
    file.write_all(&frame_count.to_le_bytes()).map_err(|e| e.to_string())?;

    file.seek(SeekFrom::Start(strh_pos + 32)).map_err(|e| e.to_string())?;
    file.write_all(&frame_count.to_le_bytes()).map_err(|e| e.to_string())?;

    file.seek(SeekFrom::Start(movi_list_pos + 4)).map_err(|e| e.to_string())?;
    file.write_all(&movi_size.to_le_bytes()).map_err(|e| e.to_string())?;

    file.flush().map_err(|e| e.to_string())?;
    Ok(())
}

pub fn start_screen_recording(region: Option<CaptureRegion>) -> Result<ScreenRecordStatus, String> {
    #[cfg(not(target_os = "windows"))]
    {
        let _ = region;
        return Err("快捷录屏目前仅支持 Windows 桌面端。".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        let (x, y, width, height) = normalize_region(region)?;
        let mut guard = RECORDING.lock().unwrap_or_else(|e| e.into_inner());
        if guard.is_some() {
            return Err("当前正在录屏中。".to_string());
        }

        let (mp4_path, mp4_name) = reserve_desktop_path("CloudHub-录屏", "mp4")?;
        if let Some(child) = try_start_ffmpeg_recording(&mp4_path, x, y, width, height) {
            let active = ActiveRecording {
                started_at: Instant::now(),
                output_path: mp4_path,
                file_name: mp4_name.clone(),
                backend: "ffmpeg",
                driver: RecordingDriver::Ffmpeg { child },
            };
            *guard = Some(active);
            return Ok(ScreenRecordStatus {
                recording: true,
                file_name: Some(mp4_name),
                elapsed_ms: Some(0),
                backend: Some("ffmpeg".to_string()),
            });
        }
        let _ = std::fs::remove_file(&mp4_path);

        let (avi_path, avi_name) = reserve_desktop_path("CloudHub-录屏", "avi")?;
        let stop_flag = Arc::new(AtomicBool::new(false));
        let thread_flag = Arc::clone(&stop_flag);
        let thread_path = avi_path.clone();
        let handle = std::thread::spawn(move || {
            record_native_avi_loop(thread_path, x, y, width, height, thread_flag)
        });
        let active = ActiveRecording {
            started_at: Instant::now(),
            output_path: avi_path,
            file_name: avi_name.clone(),
            backend: "native-avi",
            driver: RecordingDriver::NativeAvi {
                stop_flag,
                handle: Some(handle),
            },
        };
        *guard = Some(active);
        Ok(ScreenRecordStatus {
            recording: true,
            file_name: Some(avi_name),
            elapsed_ms: Some(0),
            backend: Some("native-avi".to_string()),
        })
    }
}

pub fn stop_screen_recording() -> Result<ScreenRecordResult, String> {
    let mut active = {
        let mut guard = RECORDING.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .take()
            .ok_or_else(|| "当前没有正在进行的录屏。".to_string())?
    };

    let duration_ms = active.started_at.elapsed().as_millis() as u64;
    match &mut active.driver {
        RecordingDriver::Ffmpeg { child } => {
            use std::io::Write;
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(b"q\n");
                let _ = stdin.flush();
            }
            let deadline = Instant::now() + Duration::from_secs(5);
            loop {
                match child.try_wait() {
                    Ok(Some(_)) => break,
                    Ok(None) if Instant::now() < deadline => {
                        std::thread::sleep(Duration::from_millis(50));
                    }
                    _ => {
                        let _ = child.kill();
                        let _ = child.wait();
                        break;
                    }
                }
            }
        }
        RecordingDriver::NativeAvi { stop_flag, handle } => {
            stop_flag.store(true, Ordering::Relaxed);
            if let Some(h) = handle.take() {
                h.join()
                    .map_err(|_| "录屏线程异常退出。".to_string())??;
            }
        }
    }

    let meta = std::fs::metadata(&active.output_path)
        .map_err(|_| "录屏文件未生成，请重试。".to_string())?;
    if meta.len() == 0 {
        let _ = std::fs::remove_file(&active.output_path);
        return Err("录屏文件内容为空，未保存。".to_string());
    }

    Ok(ScreenRecordResult {
        path: active.output_path.to_string_lossy().into_owned(),
        file_name: active.file_name,
        duration_ms,
        backend: active.backend.to_string(),
    })
}
