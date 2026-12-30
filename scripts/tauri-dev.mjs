import { execFileSync, spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// 与 src-tauri/src/core/paths.rs 中 desktop_development() 的数据目录保持一致。
export function devDataDir(platform = process.platform, env = process.env) {
  if (platform === "win32") {
    return join(env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "CloudHubTools-Dev");
  }
  if (platform === "darwin") {
    return join(homedir(), "Library", "Application Support", "CloudHubTools-Dev");
  }
  return join(env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "CloudHubTools-Dev");
}

// 调试端以读写模式打开 SQLite；若当前进程无写权限，Windows 会静默回退为只读连接，
// 之后所有保存操作都报 SQLite ReadOnly。这里在启动前主动探测并给出明确指引。
export function checkDevDataWriteAccess(dir = devDataDir(), pid = process.pid) {
  try {
    mkdirSync(dir, { recursive: true });
  } catch (error) {
    return `无法创建调试版数据目录：${error.message}`;
  }
  const probe = join(dir, `.dev-write-probe-${pid}.tmp`);
  try {
    writeFileSync(probe, "probe");
    return null;
  } catch (error) {
    return `当前进程对调试版数据目录没有写入权限（${error.code ?? error.message}），启动后所有本地保存都会失败。\n`
      + `常见原因：本终端运行在受限沙箱（如 Codex 沙箱用户组对 AppData 仅有读权限）。\n`
      + `请改用普通终端运行 run-desktop-dev.bat，或退出沙箱会话后重试。目标目录：${dir}`;
  } finally {
    // 清理失败不能覆盖上面的主错误：只读目录下 writeFileSync 失败时，
    // 这里同样可能抛错，而那正是最需要看到明确提示的场景。
    try { rmSync(probe, { force: true }); } catch { /* 探针文件不存在或无法删除都不影响结论 */ }
  }
}

function isFileWritable(filePath) {
  if (!existsSync(filePath)) return true;
  let fd;
  try {
    fd = openSync(filePath, "r+");
    return true;
  } catch (error) {
    if (error && (error.code === "EBUSY" || error.code === "EPERM" || error.code === "EACCES")) {
      return false;
    }
    return true;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }
}

export async function stopStaleWindowsDevBinary(
  target = resolve("src-tauri", "target", "debug", "cloudhub-tools.exe"),
  repoRoot = resolve("."),
) {
  if (process.platform !== "win32") return null;

  // Windows PowerShell 5.1 的 -Command 不支持将尾部参数直接绑定到 param(...)，
  // 必须通过环境变量传参，否则脚本会静默语法失败，导致旧调试进程继续锁住 .exe 引发 Cargo os error 5。
  const script = `
    $ErrorActionPreference = 'SilentlyContinue'
    $target = [IO.Path]::GetFullPath($env:CLOUDHUB_DEV_TARGET)
    $repoRoot = [IO.Path]::GetFullPath($env:CLOUDHUB_REPO_ROOT)
    $pids = @()
    Get-CimInstance Win32_Process -Filter "Name='cloudhub-tools.exe'" |
      Where-Object {
        $_.ExecutablePath -and ([IO.Path]::GetFullPath($_.ExecutablePath) -ieq $target)
      } |
      ForEach-Object {
        $pids += [int]$_.ProcessId
        Stop-Process -Id $_.ProcessId -Force
      }
    # 清理本仓库残留占用 1420 端口的 Vite 进程，避免 beforeDevCommand 报 Port 1420 is already in use。
    $portListeners = Get-NetTCPConnection -LocalPort 1420 -State Listen | Select-Object -ExpandProperty OwningProcess -Unique
    foreach ($ownerPid in $portListeners) {
      $proc = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $ownerPid)
      if ($proc -and $proc.Name -ieq 'node.exe' -and $proc.CommandLine -and $proc.CommandLine -match 'vite' -and $proc.CommandLine.IndexOf($repoRoot, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
        $pids += [int]$ownerPid
        Stop-Process -Id $ownerPid -Force
      }
    }
    if ($pids.Count -gt 0) {
      Wait-Process -Id $pids -Timeout 5
    }
  `;

  try {
    execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], {
      stdio: "ignore",
      windowsHide: true,
      env: {
        ...process.env,
        CLOUDHUB_DEV_TARGET: target,
        CLOUDHUB_REPO_ROOT: repoRoot,
      },
    });
  } catch {
    // 继续通过文件可写探测确认结果。
  }

  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (isFileWritable(target)) return null;
    await new Promise((done) => setTimeout(done, 150));
  }

  return `调试程序正被占用，无法覆盖写入：${target}\n`
    + `请先关闭正在运行的「云枢工具箱」调试窗口（若该窗口以管理员权限启动，请手动关闭或以管理员权限运行本脚本后重试）。`;
}

async function main() {
  const lockFailure = await stopStaleWindowsDevBinary();
  if (lockFailure) {
    console.error(`[tauri-dev] ${lockFailure}`);
    process.exit(1);
  }

  const failure = checkDevDataWriteAccess();
  if (failure) {
    console.error(`[tauri-dev] ${failure}`);
    process.exit(1);
  }

  const tauriCli = resolve("node_modules/@tauri-apps/cli/tauri.js");
  const child = spawn(
    process.execPath,
    [tauriCli, "dev", "--config", "src-tauri/tauri.dev.conf.json"],
    {
      stdio: "inherit",
      env: { ...process.env, CARGO_PROFILE_DEV_DEBUG: "0" },
    },
  );

  let stopping = false;
  const forwardSignal = (signal) => {
    if (stopping) return;
    stopping = true;
    child.kill(signal);
  };

  process.once("SIGINT", () => forwardSignal("SIGINT"));
  process.once("SIGTERM", () => forwardSignal("SIGTERM"));
  child.once("error", (error) => {
    console.error(`启动 Tauri 桌面调试端失败: ${error.message}`);
    process.exitCode = 1;
  });
  child.once("exit", (code, signal) => {
    if (signal && !stopping) {
      process.kill(process.pid, signal);
      return;
    }
    process.exitCode = code ?? (stopping ? 0 : 1);
  });
}

const entry = process.argv[1] ? resolve(process.argv[1]) : "";
if (entry && entry.toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  main();
}
