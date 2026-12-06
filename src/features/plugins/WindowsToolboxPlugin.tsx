import { ToastNotice } from "../../shared/ToastNotice";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { invoke, runningInTauri, runningOnPhone } from "../../platform/api";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { AppWindow, ChevronDown, EthernetPort, Eye, FileKey2, FileType, FolderOpen, FolderSearch, Info, KeyRound, Loader2, Monitor, MonitorCog, MonitorOff, Network, RefreshCw, RotateCcw, RotateCw, ShieldAlert, Sun, Trash2 } from "lucide-react";
import { ConfirmDialog } from "../../shared/ConfirmDialog";
import "./windows-toolbox.css";

type NulResult = { scanned: number; deleted: number; failed: string[] };
type Action = "desktop-icons" | "installed-apps" | "system-proxy" | "network-connections" | "hosts" | "hosts-folder" | "flush-dns" | "display" | "saved-passkeys" | "restart-explorer";
type CredSspStatus = { currentValue: number | null; backupAvailable: boolean };
type CredSspConfirmation = "repair" | "restore";
type ExplorerPreferences = { showFileExtensions: boolean; showHiddenFiles: boolean; showSpotlightIcon: boolean };
type ExplorerSetting = "file-extensions" | "hidden-files" | "spotlight-icon";
type MonitorBrightness = { index: number; name: string; supported: boolean; current: number | null };
const actions: { id: Action; title: string; detail: string; icon: typeof Monitor; extraAction?: Action; extraLabel?: string }[] = [
  { id: "desktop-icons", title: "桌面图标设置", detail: "打开系统桌面图标配置", icon: MonitorCog },
  { id: "installed-apps", title: "已安装的应用", detail: "查看、卸载或修改本机应用", icon: AppWindow },
  { id: "system-proxy", title: "系统代理", detail: "打开 Windows 网络代理设置", icon: Network },
  { id: "network-connections", title: "网络连接", detail: "打开网络连接面板，管理网络适配器", icon: EthernetPort },
  { id: "hosts", title: "Hosts 文件", detail: "先备份，再以管理员身份打开", icon: FileKey2, extraAction: "hosts-folder", extraLabel: "打开文件夹" },
  { id: "flush-dns", title: "清理 DNS 缓存", detail: "需要确认 Windows 管理员授权", icon: RotateCw },
  { id: "display", title: "显示设置", detail: "打开屏幕与多显示器设置", icon: Monitor },
  { id: "saved-passkeys", title: "通行密钥", detail: "查看、删除保存在本机的通行密钥", icon: KeyRound },
  { id: "restart-explorer", title: "重启 Windows 资源管理器", detail: "重启桌面、任务栏和文件管理器外壳", icon: RotateCw },
];


function errorText(reason: unknown) {
  if (typeof reason === "string" && reason.trim()) return reason;
  if (reason instanceof Error && reason.message.trim()) return reason.message;
  if (typeof reason === "object" && reason !== null && "message" in reason) {
    const message = (reason as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message;
  }
  return "无法完成 Windows 工具箱操作，请检查权限或系统设置。";
}

export function WindowsToolboxPlugin() {
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [credSsp, setCredSsp] = useState<CredSspStatus | null>(null);
  const [credSspLoading, setCredSspLoading] = useState(runningInTauri && !runningOnPhone);
  const [credSspBusy, setCredSspBusy] = useState(false);
  const [credSspConfirmation, setCredSspConfirmation] = useState<CredSspConfirmation | null>(null);
  const [credSspPhase, setCredSspPhase] = useState("");
  const [credSspError, setCredSspError] = useState("");
  const [credSspMessage, setCredSspMessage] = useState("");
  const [credSspStatusError, setCredSspStatusError] = useState("");
  const [explorerConfirmation, setExplorerConfirmation] = useState(false);
  const [explorerPhase, setExplorerPhase] = useState("");
  const [explorerPreferences, setExplorerPreferences] = useState<ExplorerPreferences | null>(null);
  const [explorerPreferencesLoading, setExplorerPreferencesLoading] = useState(runningInTauri && !runningOnPhone);
  const [explorerPreferencesError, setExplorerPreferencesError] = useState("");
  const [explorerPreferencesBusy, setExplorerPreferencesBusy] = useState(false);
  const [explorerPreferencesMessage, setExplorerPreferencesMessage] = useState("");
  const [explorerSettingConfirmation, setExplorerSettingConfirmation] = useState<{ setting: ExplorerSetting; enabled: boolean } | null>(null);
  const [explorerSettingError, setExplorerSettingError] = useState("");
  const [monitors, setMonitors] = useState<MonitorBrightness[] | null>(null);
  const [monitorsLoading, setMonitorsLoading] = useState(runningInTauri && !runningOnPhone);
  const [monitorsError, setMonitorsError] = useState("");
  const [settingIndex, setSettingIndex] = useState<number | null>(null);
  const [pendingValues, setPendingValues] = useState<Record<number, number>>({});
  const pendingValuesRef = useRef<Record<number, number>>({});
  const [displayOffConfirmation, setDisplayOffConfirmation] = useState(false);
  const [displayOffBusy, setDisplayOffBusy] = useState(false);
  const [displayOffError, setDisplayOffError] = useState("");
  const [nulMode, setNulMode] = useState<"folder" | "file">("folder");
  const [nulPath, setNulPath] = useState("");
  const [nulFiles, setNulFiles] = useState<string[]>([]);
  const [nulBusy, setNulBusy] = useState(false);
  const [nulResult, setNulResult] = useState("");
  const [nulResultIsError, setNulResultIsError] = useState(false);

  async function refreshCredSsp() {
    if (!runningInTauri || runningOnPhone) return;
    setCredSspLoading(true); setCredSspStatusError("");
    try { setCredSsp(await invoke<CredSspStatus>("windows_toolbox_credssp_status")); }
    catch (reason) { setCredSspStatusError(errorText(reason)); }
    finally { setCredSspLoading(false); }
  }

  async function refreshExplorerPreferences() {
    if (!runningInTauri || runningOnPhone) return;
    setExplorerPreferencesLoading(true); setExplorerPreferencesError("");
    try { setExplorerPreferences(await invoke<ExplorerPreferences>("windows_toolbox_explorer_preferences")); }
    catch (reason) { setExplorerPreferencesError(errorText(reason)); }
    finally { setExplorerPreferencesLoading(false); }
  }

  async function refreshMonitors() {
    if (!runningInTauri || runningOnPhone) return;
    setMonitorsLoading(true); setMonitorsError("");
    try { setMonitors(await invoke<MonitorBrightness[]>("windows_toolbox_monitor_brightness")); }
    catch (reason) { setMonitorsError(errorText(reason)); }
    finally { setMonitorsLoading(false); }
  }

  function setPendingBrightness(index: number, value: number) {
    pendingValuesRef.current = { ...pendingValuesRef.current, [index]: value };
    setPendingValues(pendingValuesRef.current);
  }

  function clearPendingBrightness(index: number) {
    const next = { ...pendingValuesRef.current };
    delete next[index];
    pendingValuesRef.current = next;
    setPendingValues(next);
  }

  async function commitBrightness(monitor: MonitorBrightness, percent: number) {
    if (!runningInTauri || runningOnPhone) return;
    setSettingIndex(monitor.index); setMonitorsError("");
    try {
      const next = await invoke<MonitorBrightness>("windows_toolbox_set_monitor_brightness", { index: monitor.index, percent });
      setMonitors(current => current ? current.map(item => item.index === next.index ? next : item) : current);
    } catch (reason) { setMonitorsError(errorText(reason)); }
    finally { setSettingIndex(null); clearPendingBrightness(monitor.index); }
  }

  useEffect(() => { void refreshCredSsp(); void refreshExplorerPreferences(); void refreshMonitors(); }, []);

  async function applyExplorerPreference(setting: ExplorerSetting, enabled: boolean) {
    setExplorerPreferencesBusy(true); setExplorerSettingError(""); setExplorerPreferencesMessage(""); setError(""); setMessage("");
    try {
      const next = await invoke<ExplorerPreferences>("windows_toolbox_set_explorer_preference", { setting, enabled });
      setExplorerPreferences(next); setExplorerSettingConfirmation(null);
      setExplorerPreferencesMessage(setting === "spotlight-icon"
        ? "桌面图标设置已写入并复查成功；如果桌面图标未立即更新，请重新登录或重启 Windows 资源管理器。"
        : "设置已写入并复查成功；如果已有文件窗口未更新，请重新打开该窗口。隐藏系统文件的选项未作修改。");
    } catch (reason) { setExplorerSettingError(errorText(reason)); }
    finally { setExplorerPreferencesBusy(false); }
  }

  async function applyCredSsp(confirmation: CredSspConfirmation) {
    setCredSspBusy(true); setCredSspError(""); setCredSspMessage("");
    setCredSspPhase(confirmation === "repair"
      ? "已确认方案。正在请求 Windows 管理员授权并应用策略；请在系统授权提示中选择“是”，之后会自动复查设置。"
      : "已确认恢复。正在请求 Windows 管理员授权并还原修复前保存的策略；之后会自动复查设置。");
    try {
      const next = await invoke<CredSspStatus>("windows_toolbox_credssp_apply", { restore: confirmation === "restore" });
      setCredSsp(next);
      setCredSspConfirmation(null);
      setCredSspPhase("");
      setCredSspMessage(confirmation === "restore"
        ? "已恢复修复前保存的 CredSSP 设置，并确认系统当前值一致。"
        : next.currentValue === 2
          ? next.backupAvailable
            ? "兼容策略已应用并复查成功。原始设置已保存，可随时恢复。请重新尝试远程桌面连接。"
            : "系统当前已处于兼容策略（易受攻击）状态；本工具没有修复前的备份，因此不能自动恢复。"
          : "系统当前值已复查；没有检测到需要应用的策略变更。");
    } catch (reason) {
      setCredSspError(errorText(reason));
      setCredSspPhase("");
      try { setCredSsp(await invoke<CredSspStatus>("windows_toolbox_credssp_status")); } catch { /* 保留原错误，并允许用户稍后重试读取 */ }
    } finally { setCredSspBusy(false); }
  }

  async function open(action: Action) {
    if (!runningInTauri || runningOnPhone || busy || credSspBusy || explorerPreferencesBusy) return;
    if (action === "restart-explorer") {
      setExplorerConfirmation(true); setError(""); setMessage(""); setExplorerPreferencesMessage(""); setExplorerSettingError("");
      return;
    }
    setBusy(action); setError(""); setExplorerPreferencesMessage(""); setExplorerSettingError("");
    setMessage(action === "flush-dns" ? "正在清理 DNS 缓存…" : "");
    try {
      const backupPath = await invoke<string>("windows_toolbox_open", { action });
      setMessage(action === "hosts"
        ? "Hosts 备份已保存：" + backupPath + "。记事本已请求管理员权限打开原文件。"
        : action === "hosts-folder"
          ? "已打开 Windows hosts 文件所在文件夹。"
        : action === "flush-dns"
          ? backupPath || "DNS 缓存清理完成。"
          : "已向 Windows 请求打开对应设置。");
    } catch (reason) { setMessage(""); setError(errorText(reason)); }
    finally { setBusy(null); }
  }

  const credSspStatusText = !runningInTauri || runningOnPhone ? "仅支持 Windows 桌面端" : credSspLoading ? "正在读取本机策略…" : credSspStatusError ? "读取失败" : credSsp?.currentValue === 2 ? "易受攻击（兼容模式）" : credSsp?.currentValue === 0 ? "强制更新客户端" : credSsp?.currentValue === 1 ? "已缓解" : credSsp ? "未显式配置（采用系统默认策略）" : "状态未知";
  const toastMessage = credSspMessage || explorerPreferencesMessage || (message && busy !== "flush-dns" ? message : "");

  return <section className="windows-toolbox" aria-busy={Boolean(busy) || credSspBusy}>
    <ToastNotice message={toastMessage} />
    <details className="windows-toolbox-help">
      <summary>
        <span className="windows-toolbox-help-summary-main">
          <Info size={15} className="windows-toolbox-help-icon" aria-hidden="true" />
          <strong>使用说明</strong>
          <span className="windows-toolbox-help-brief">所有操作均由桌面端调用 Windows 原生能力，不执行任意命令</span>
        </span>
        <ChevronDown size={15} className="windows-toolbox-help-chevron" aria-hidden="true" />
      </summary>
      <div className="windows-toolbox-help-content">
        <p>这些按钮由桌面端调用 Windows 系统功能，不会执行任意命令；浏览器预览不支持本机操作。</p>
        <ul>
          <li><strong>桌面图标设置：</strong>打开 Windows 桌面图标配置面板。</li>
          <li><strong>已安装的应用、系统代理、显示设置：</strong>跳转到对应的 Windows 设置页面。</li>
          <li><strong>网络连接：</strong>打开 Windows 网络连接面板（ncpa.cpl），可查看和管理网络适配器。</li>
          <li><strong>通行密钥：</strong>打开 Windows「设置 → 账户 → 通行密钥」，可查看并删除保存在本机的通行密钥；删除后需重新绑定，Critical 操作前请确认仍能用其他方式登录。</li>
          <li><strong>Hosts 文件：</strong>“打开文件夹”定位到 Hosts 所在目录；“打开”会先在应用本地数据目录创建备份，再请求管理员权限用记事本打开原文件。</li>
          <li><strong>清理 DNS 缓存：</strong>请求管理员授权后运行 Windows 的 <code>ipconfig /flushdns</code>。</li>
          <li><strong>重启 Windows 资源管理器：</strong>确认后重启桌面外壳进程，桌面和任务栏可能短暂消失；通常数秒后恢复。</li>
          <li><strong>屏幕亮度：</strong>拖动滑块调节对应显示器的亮度，松开鼠标或按键后生效；外接显示器需在其 OSD 菜单开启 DDC/CI。</li>
          <li><strong>关闭显示器：</strong>确认后立即关闭全部显示器；移动鼠标或按任意键即可唤醒，不会丢失数据。</li>
        </ul>
      </div>
    </details>
    {(!runningInTauri || runningOnPhone) && <p className="windows-toolbox-notice" role="status">{runningOnPhone ? "Windows 工具箱仅支持 Windows 桌面端，手机端暂不支持。" : "Windows 工具箱仅支持 Windows 桌面端；浏览器预览不会执行本机操作。"}</p>}
    <ToastNotice message={error} tone="error" />
    {busy === "flush-dns" && <div className="windows-toolbox-feedback is-pending windows-toolbox-progress" role="status" aria-live="polite">
      <strong>{message}</strong>
      <ol aria-label="DNS 缓存清理过程">
        <li className="is-active">请求 Windows 管理员授权</li>
        <li>运行 <code>ipconfig /flushdns</code> 刷新本机 DNS 缓存</li>
        <li>等待 Windows 返回清理结果</li>
      </ol>
      <span className="windows-toolbox-progress-indicator" aria-hidden="true" />
    </div>}
    {busy === "restart-explorer" && <div className="windows-toolbox-feedback is-pending windows-toolbox-progress" role="status" aria-live="polite">
      <strong>正在重新启动 Windows 资源管理器…</strong>
      <ol aria-label="资源管理器重启过程">
        <li className="is-active">关闭当前桌面外壳进程</li>
        <li>重新启动 explorer.exe</li>
        <li>Windows 桌面和任务栏重新出现</li>
      </ol>
      <span className="windows-toolbox-progress-indicator" aria-hidden="true" />
    </div>}
    {explorerPreferencesBusy && <p className="windows-toolbox-feedback is-pending" role="status" aria-live="polite">正在更新文件资源管理器显示设置并复查结果…</p>}
    {explorerPreferencesError && <p className="windows-toolbox-feedback is-error" role="alert">读取文件资源管理器设置失败：{explorerPreferencesError}</p>}
    {explorerSettingError && explorerSettingConfirmation && <p className="windows-toolbox-feedback is-error" role="alert">{explorerSettingError}</p>}
    <div className="windows-toolbox-panels">
      <section className="windows-toolbox-panel" aria-label="屏幕亮度与电源">
        <div className="windows-toolbox-panel-head">
          <div className="windows-toolbox-panel-heading">
            <span className="windows-toolbox-icon" aria-hidden="true"><Sun size={18} /></span>
            <div className="windows-toolbox-panel-title">
              <strong>屏幕亮度与电源</strong>
              <span>调节各显示器亮度（外接需开启 DDC/CI）；熄屏后移动鼠标或按任意键即可唤醒。</span>
            </div>
          </div>
          <div className="windows-toolbox-panel-actions">
            <button type="button" className="windows-toolbox-btn" disabled={!runningInTauri || runningOnPhone || displayOffBusy} title="关闭全部显示器，移动鼠标或按任意键即可唤醒" onClick={() => { setDisplayOffError(""); setDisplayOffConfirmation(true); }}><MonitorOff size={13} aria-hidden="true" />关闭显示器</button>
            <button type="button" className="windows-toolbox-btn" disabled={!runningInTauri || runningOnPhone || monitorsLoading} onClick={() => void refreshMonitors()}><RefreshCw size={13} className={monitorsLoading ? "spin" : undefined} aria-hidden="true" />刷新</button>
          </div>
        </div>
        <div className="windows-toolbox-panel-body">
          {(!runningInTauri || runningOnPhone) ? <p className="windows-toolbox-display-empty">仅支持 Windows 桌面端。</p>
            : monitorsLoading ? <p className="windows-toolbox-display-empty">正在读取显示器亮度…</p>
            : monitors && monitors.length > 0 ? <div className="windows-toolbox-monitor-list">
              {monitorsError && <p className="windows-toolbox-feedback is-error" role="alert">{monitorsError}</p>}
              {monitors.map(monitor => {
                const value = pendingValues[monitor.index] ?? monitor.current ?? 0;
                const isSetting = settingIndex === monitor.index;
                return <div className={`windows-toolbox-monitor-item${monitor.supported ? "" : " is-unsupported"}`} key={monitor.index}>
                  <div className="windows-toolbox-monitor-top">
                    <span className="windows-toolbox-monitor-name" title={monitor.name}>
                      <Monitor size={14} aria-hidden="true" />
                      <strong>{monitor.name}</strong>
                    </span>
                    <span className={`windows-toolbox-monitor-badge${monitor.supported ? " is-active" : ""}`}>
                      {monitor.supported ? (isSetting ? "设置中…" : `${value}%`) : "未开启 DDC/CI"}
                    </span>
                  </div>
                  {monitor.supported ? (
                    <div className="windows-toolbox-slider-row">
                      <input
                        type="range"
                        className="windows-toolbox-slider"
                        min={0}
                        max={100}
                        step={1}
                        value={value}
                        style={{ "--slider-percent": `${value}%` } as CSSProperties}
                        aria-label={`${monitor.name}亮度`}
                        disabled={settingIndex !== null}
                        onChange={event => setPendingBrightness(monitor.index, Number(event.target.value))}
                        onPointerUp={() => {
                          const pending = pendingValuesRef.current[monitor.index];
                          if (pending !== undefined && pending !== monitor.current) void commitBrightness(monitor, pending);
                        }}
                        onKeyUp={() => {
                          const pending = pendingValuesRef.current[monitor.index];
                          if (pending !== undefined && pending !== monitor.current) void commitBrightness(monitor, pending);
                        }}
                      />
                    </div>
                  ) : (
                    <p className="windows-toolbox-monitor-hint">不支持亮度调节，请在外接显示器 OSD 菜单中开启 DDC/CI。</p>
                  )}
                </div>;
              })}
            </div>
            : <p className="windows-toolbox-display-empty">未检测到显示器。</p>}
        </div>
      </section>

      <section className="windows-toolbox-panel" aria-label="删除 NUL 文件">
        <div className="windows-toolbox-panel-head">
          <div className="windows-toolbox-panel-heading">
            <span className="windows-toolbox-icon" aria-hidden="true"><Trash2 size={18} /></span>
            <div className="windows-toolbox-panel-title">
              <strong>删除 NUL 文件</strong>
              <span>扫描文件夹或从结果中单选删除 Windows 保留名 NUL 文件；删除前会再次确认。</span>
            </div>
          </div>
          <div className="windows-toolbox-segmented" role="radiogroup" aria-label="NUL 文件删除模式">
            <button
              type="button"
              role="radio"
              aria-checked={nulMode === "folder"}
              className={nulMode === "folder" ? "is-active" : undefined}
              onClick={() => { setNulMode("folder"); setNulFiles([]); setNulResult(""); setNulResultIsError(false); }}
            >扫描文件夹</button>
            <button
              type="button"
              role="radio"
              aria-checked={nulMode === "file"}
              className={nulMode === "file" ? "is-active" : undefined}
              onClick={() => { setNulMode("file"); setNulFiles([]); setNulResult(""); setNulResultIsError(false); }}
            >选择单个文件</button>
          </div>
        </div>
        <div className="windows-toolbox-panel-body">
          <div className="windows-toolbox-nul-bar">
            <div className={`windows-toolbox-nul-path-box${nulPath ? "" : " is-empty"}`} title={nulPath || "尚未选择文件夹"}>
              <FolderOpen size={14} aria-hidden="true" />
              <span>{nulPath || "请选择要扫描的文件夹…"}</span>
            </div>
            <div className="windows-toolbox-nul-actions">
              <button type="button" className="windows-toolbox-btn" disabled={!runningInTauri || runningOnPhone || nulBusy} onClick={async () => {
                try { const selected = await openDialog({ directory: true, multiple: false, title: "选择要扫描的文件夹" }); if (typeof selected === "string") { setNulPath(selected); setNulFiles([]); setNulResult(""); setNulResultIsError(false); } } catch (reason) { setNulResult(errorText(reason)); setNulResultIsError(true); }
              }}><FolderSearch size={13} aria-hidden="true" />选择文件夹</button>
              <button type="button" className="windows-toolbox-btn is-primary" disabled={!runningInTauri || runningOnPhone || !nulPath || nulBusy} onClick={async () => {
                setNulBusy(true); setNulResult(""); setNulResultIsError(false);
                try { const found = await invoke<string[]>("windows_toolbox_scan_nul_files", { path: nulPath }); setNulFiles(found); setNulResult(`扫描完成：找到 ${found.length} 个文件名为 NUL 的文件。`); setNulResultIsError(false); }
                catch (reason) { setNulResult(`扫描失败：${errorText(reason)}`); setNulResultIsError(true); } finally { setNulBusy(false); }
              }}>{nulBusy ? <><Loader2 size={13} className="spin" aria-hidden="true" />扫描中…</> : "扫描"}</button>
            </div>
          </div>
          {nulFiles.length > 0 && <>
            <div className="windows-toolbox-nul-list">
              {nulFiles.map(file => <label key={file} className="windows-toolbox-nul-item">
                <input type={nulMode === "file" ? "radio" : "checkbox"} name="nul-file" checked={nulMode === "file" ? nulPath === file : true} onChange={() => { if (nulMode === "file") setNulPath(file); }} />
                <span title={file}>{file}</span>
              </label>)}
            </div>
            <div className="windows-toolbox-nul-footer">
              <span>{nulMode === "file" ? "请在上方列表中点选要删除的单个文件" : `将删除以上 ${nulFiles.length} 个 NUL 文件`}</span>
              <button type="button" className="windows-toolbox-btn is-danger" disabled={nulBusy || (nulMode === "file" && !nulFiles.includes(nulPath))} onClick={async () => {
                const targets = nulMode === "file" ? [nulPath] : nulFiles;
                if (!window.confirm(`将永久删除 ${targets.length} 个 NUL 文件，是否继续？`)) return;
                setNulBusy(true);
                try { const result = await invoke<NulResult>("windows_toolbox_delete_nul_files", { paths: targets }); setNulResult(`已删除 ${result.deleted}/${targets.length} 个；失败 ${result.failed.length} 个。通过 Windows DeleteFileW 扩展路径（\\\\?\\）删除，绕过 Win32 保留设备名 NUL 的常规路径解析。`); setNulResultIsError(result.failed.length > 0); setNulFiles(result.failed); }
                catch (reason) { setNulResult(`删除失败：${errorText(reason)}`); setNulResultIsError(true); } finally { setNulBusy(false); }
              }}><Trash2 size={13} aria-hidden="true" />删除所选 NUL 文件</button>
            </div>
          </>}
          {nulResult && <p className={`windows-toolbox-feedback windows-toolbox-nul-result${nulResultIsError ? " is-error" : ""}`} role={nulResultIsError ? "alert" : "status"}>{nulResult}</p>}
        </div>
      </section>
    </div>
    <div className="windows-toolbox-grid">
      {actions.map(({ id, title, detail, icon: Icon, extraAction, extraLabel }) => <article className="windows-toolbox-card" key={id}>
        <span className="windows-toolbox-icon" aria-hidden="true"><Icon size={18} /></span>
        <div className="windows-toolbox-card-copy"><strong>{title}</strong><span>{detail}</span></div>
        <div className="windows-toolbox-card-actions">
          {extraAction && <button type="button" className="secondary" disabled={!runningInTauri || Boolean(busy) || credSspBusy || explorerPreferencesBusy} onClick={() => void open(extraAction)}>{busy === extraAction ? "正在打开…" : extraLabel}</button>}
          <button type="button" className="secondary" disabled={!runningInTauri || Boolean(busy) || credSspBusy || explorerPreferencesBusy} onClick={() => void open(id)}>{busy === id ? id === "flush-dns" ? "正在清理…" : id === "restart-explorer" ? "正在重启…" : "正在打开…" : id === "restart-explorer" ? "重启" : "打开"}</button>
        </div>
      </article>)}
      {([
        { setting: "file-extensions" as const, title: "显示文件扩展名", detail: "显示或隐藏文件名后缀，如 .txt、.jpg", icon: FileType, enabled: explorerPreferences?.showFileExtensions },
        { setting: "hidden-files" as const, title: "显示隐藏文件和文件夹", detail: "不影响受保护的操作系统文件设置", icon: Eye, enabled: explorerPreferences?.showHiddenFiles },
        { setting: "spotlight-icon" as const, title: "了解有关此图片的信息", detail: "隐藏或显示 Windows 聚焦桌面图标", icon: Eye, enabled: explorerPreferences?.showSpotlightIcon },
      ]).map(({ setting, title, detail, icon: Icon, enabled }) => <article className="windows-toolbox-card" key={setting}>
        <span className="windows-toolbox-icon" aria-hidden="true"><Icon size={18} /></span>
        <div className="windows-toolbox-card-copy"><strong>{title}</strong><span>当前状态：{!runningInTauri || runningOnPhone ? "仅支持 Windows 桌面端" : explorerPreferencesLoading ? "正在读取…" : explorerPreferencesError ? "读取失败" : setting === "spotlight-icon" ? enabled ? "桌面图标：显示" : "桌面图标：隐藏" : enabled ? "已开启" : "已关闭"}</span><span>{detail}</span></div>
        <div className="windows-toolbox-card-actions">
          {explorerPreferencesError
            ? <button type="button" className="secondary" disabled={!runningInTauri || explorerPreferencesLoading || explorerPreferencesBusy || Boolean(busy) || credSspBusy} onClick={() => void refreshExplorerPreferences()}><RefreshCw size={13} aria-hidden="true" />重试读取</button>
            : <button type="button" className="secondary" disabled={!runningInTauri || explorerPreferencesLoading || explorerPreferencesBusy || Boolean(busy) || credSspBusy || enabled === undefined} onClick={() => { setExplorerSettingError(""); setExplorerSettingConfirmation({ setting, enabled: !enabled }); }}>{enabled ? "关闭" : "开启"}</button>}
        </div>
      </article>)}
      <article className="windows-toolbox-card windows-toolbox-credssp-card">
        <span className="windows-toolbox-icon" aria-hidden="true"><ShieldAlert size={18} /></span>
        <div className="windows-toolbox-card-copy"><strong>远程桌面身份验证修复</strong><span>CredSSP 策略：{credSspStatusText}</span><span>兼容旧服务器可能降低本机认证保护</span></div>
        <div className="windows-toolbox-card-actions windows-toolbox-credssp-actions">
          {credSsp && credSsp.currentValue === 2
            ? <button type="button" className="secondary" disabled title="CredSSP 已处于兼容模式，无需重复应用。">方案已生效</button>
            : credSsp && <button type="button" className="secondary" disabled={!runningInTauri || credSspBusy || busy !== null || explorerPreferencesBusy || credSspLoading || Boolean(credSspStatusError)} onClick={() => { setCredSspError(""); setCredSspConfirmation("repair"); }}>按方案修复</button>}
          {credSsp?.backupAvailable && <button type="button" className="secondary" disabled={!runningInTauri || credSspBusy || busy !== null || explorerPreferencesBusy} onClick={() => { setCredSspError(""); setCredSspConfirmation("restore"); }}><RotateCcw size={13} aria-hidden="true" />恢复原设置</button>}
          {credSspStatusError && <button type="button" className="secondary" disabled={!runningInTauri || credSspBusy || busy !== null} onClick={() => void refreshCredSsp()}><RefreshCw size={13} aria-hidden="true" />重试读取</button>}
          {credSspBusy && <span className="windows-toolbox-credssp-working"><Loader2 size={14} aria-hidden="true" />处理中…</span>}
        </div>
      </article>
    </div>
    {credSspStatusError && <p className="windows-toolbox-feedback is-error" role="alert">读取远程桌面策略失败：{credSspStatusError}</p>}
    {credSspError && !credSspConfirmation && <p className="windows-toolbox-feedback is-error" role="alert">{credSspError}</p>}
    {explorerSettingConfirmation && <ConfirmDialog
      title={`确认${explorerSettingConfirmation.enabled ? "开启" : "关闭"}${explorerSettingConfirmation.setting === "file-extensions" ? "文件扩展名显示" : explorerSettingConfirmation.setting === "hidden-files" ? "显示隐藏文件和文件夹" : "了解有关此图片的信息桌面图标"}`}
      message={explorerSettingConfirmation.setting === "spotlight-icon"
        ? `确认${explorerSettingConfirmation.enabled ? "显示" : "隐藏"}桌面上的“了解有关此图片的信息”图标？此设置只影响当前 Windows 用户。`
        : explorerSettingConfirmation.setting === "file-extensions"
        ? `确认${explorerSettingConfirmation.enabled ? "显示" : "隐藏"}常见文件扩展名？这只改变文件资源管理器的显示方式，不会重命名或修改文件。`
        : `确认${explorerSettingConfirmation.enabled ? "显示" : "隐藏"}具有隐藏属性的文件和文件夹？此操作不会更改文件内容，也不会显示受保护的操作系统文件。`}
      confirmLabel={`确认${explorerSettingConfirmation.enabled ? "开启" : "关闭"}`}
      busy={explorerPreferencesBusy}
      error={explorerSettingError}
      onResolve={confirmed => {
        if (confirmed) void applyExplorerPreference(explorerSettingConfirmation.setting, explorerSettingConfirmation.enabled);
        else if (!explorerPreferencesBusy) { setExplorerSettingConfirmation(null); setExplorerSettingError(""); }
      }}
    >
      <div className="windows-toolbox-credssp-confirm-note">
        <strong><ShieldAlert size={15} aria-hidden="true" />操作说明</strong>
        <p>确认后仅修改当前 Windows 用户的文件资源管理器首选项，不需要管理员权限；完成后会重新读取系统值进行验证。</p>
      </div>
    </ConfirmDialog>}
    {explorerConfirmation && <ConfirmDialog
      title="确认重启 Windows 资源管理器"
      message="此操作会关闭并重新启动 explorer.exe。桌面、任务栏和文件管理器窗口可能短暂消失或关闭，通常数秒后会自动恢复。"
      confirmLabel="确认重启"
      busy={busy === "restart-explorer"}
      error={error}
      onResolve={confirmed => {
        if (!confirmed || busy === "restart-explorer") { if (!busy) setExplorerConfirmation(false); return; }
        setBusy("restart-explorer"); setError(""); setMessage("");
        setExplorerPhase("正在关闭资源管理器并重新启动 Windows 桌面外壳…");
        void invoke<string>("windows_toolbox_open", { action: "restart-explorer" })
          .then(result => { setMessage(result || "已请求重新启动 Windows 资源管理器；桌面和任务栏应很快恢复。"); setExplorerConfirmation(false); })
          .catch(reason => setError(errorText(reason)))
          .finally(() => { setBusy(null); setExplorerPhase(""); });
      }}
    >
      <div className="windows-toolbox-credssp-confirm-note">
        <strong><RotateCw size={15} aria-hidden="true" />执行步骤</strong>
        <ol><li>结束当前用户的 Windows 资源管理器进程。</li><li>重新启动系统自带的 <code>explorer.exe</code>。</li></ol>
        <p>不需要管理员权限。建议先保存正在进行的文件操作；此功能不会重启 Windows，也不会删除文件。</p>
      </div>
      {explorerPhase && <p className="windows-toolbox-credssp-phase" role="status"><Loader2 size={14} aria-hidden="true" />{explorerPhase}</p>}
    </ConfirmDialog>}
    {credSspConfirmation && <ConfirmDialog
      title={credSspConfirmation === "repair" ? "确认远程桌面兼容修复" : "确认恢复 CredSSP 原设置"}
      message={credSspConfirmation === "repair"
        ? "此操作会修改本机 Windows CredSSP 策略，以兼容文章所述的旧版远程桌面服务器。"
        : "此操作会将 CredSSP 策略恢复到本工具首次修复前保存的状态。"}
      confirmLabel={credSspConfirmation === "repair" ? "确认并继续" : "确认恢复"}
      busy={credSspBusy}
      error={credSspError}
      onResolve={confirmed => {
        if (confirmed) void applyCredSsp(credSspConfirmation);
        else if (!credSspBusy) { setCredSspConfirmation(null); setCredSspError(""); setCredSspPhase(""); }
      }}
    >
      {credSspConfirmation === "repair" ? <div className="windows-toolbox-credssp-confirm-note">
        <strong><ShieldAlert size={15} aria-hidden="true" />安全影响与执行步骤</strong>
        <ol><li>先把当前原始策略保存在本机，供之后恢复。</li><li>请求 Windows 管理员授权。</li><li>仅将 <code>AllowEncryptionOracle</code> 设置为 2（易受攻击），然后重新读取策略验证结果。</li></ol>
        <p>该设置会降低 CredSSP 的认证保护。仅在确实需要连接可信的旧服务器时使用；确认后请在 Windows 管理员授权提示中选择“是”。</p>
      </div> : <div className="windows-toolbox-credssp-confirm-note">
        <strong><RotateCcw size={15} aria-hidden="true" />恢复过程</strong>
        <p>将请求 Windows 管理员授权，把该策略恢复为首次修复前的 DWORD 值；如果当时未显式配置，则移除本工具添加的策略值。只处理此项，不删除同一注册表位置的其他设置。</p>
      </div>}
      {credSspPhase && <p className="windows-toolbox-credssp-phase" role="status"><Loader2 size={14} aria-hidden="true" />{credSspPhase}</p>}
    </ConfirmDialog>}
    {displayOffConfirmation && <ConfirmDialog
      title="确认关闭显示器"
      message="全部显示器将立即关闭。移动鼠标或按任意键盘按键即可重新点亮，不会丢失任何数据。"
      confirmLabel="立即关闭"
      busy={displayOffBusy}
      error={displayOffError}
      onResolve={confirmed => {
        if (!confirmed || displayOffBusy) { if (!displayOffBusy) setDisplayOffConfirmation(false); return; }
        setDisplayOffBusy(true); setDisplayOffError("");
        void invoke<void>("windows_toolbox_turn_off_display")
          .then(() => { setDisplayOffConfirmation(false); setMessage("已请求关闭显示器；移动鼠标或按任意键即可唤醒。"); })
          .catch(reason => setDisplayOffError(errorText(reason)))
          .finally(() => setDisplayOffBusy(false));
      }}
    >
      <div className="windows-toolbox-credssp-confirm-note">
        <strong><MonitorOff size={15} aria-hidden="true" />执行说明</strong>
        <p>此操作通过 Windows 显示器电源消息关闭全部显示器，立即生效且随时可唤醒；不会关闭计算机，也不影响正在运行的程序。</p>
      </div>
    </ConfirmDialog>}
  </section>;
}
