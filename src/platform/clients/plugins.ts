import { nativeOnly } from "./base";
import { Channel } from "@tauri-apps/api/core";

export interface WechatPluginStatus {
  supported: boolean;
  detectedPath: string | null;
  runningProcesses: number;
}

export interface WechatLaunchResult {
  requested: number;
  started: number;
  failed: number;
  autoClicked: number;
}

export interface WechatAutoClickResult {
  windowsChecked: number;
  clicked: number;
}

export interface WechatSession {
  id: string;
  label: string;
  createdAt: number;
  dataPath: string;
  recovery: boolean;
  family: "微信 3.x" | "微信 4.x";
}

export interface WechatDataDetection {
  candidates: { path: string; family: string; source: string }[];
  limited: boolean;
}

export interface HardwareInfo {
  model: string;
  os: string;
  uptime: string;
  updatedAt: string;
  wifiPasswordSupported: boolean;
  sections: { title: string; rows: { label: string; value: string }[] }[];
}

export interface WifiPasswordReveal {
  ssid: string;
  password: string;
}

export interface WslDistribution {
  name: string;
  state: string;
  version: number | null;
  isDefault: boolean;
  installedAt: number | null;
  lastStartedAt: number | null;
  remark: string;
}

export interface WslDistributionDetails extends WslDistribution {
  ipAddress: string | null;
  hostname: string | null;
  gateway: string | null;
  rootUsedBytes: number | null;
}

export interface WslDistributionNetwork {
  name: string;
  ipAddress: string | null;
  hostname: string | null;
  gateway: string | null;
}

export interface WslNetworkInfo {
  mode: string;
  configuredMode: string | null;
  bridging: string | null;
  configPath: string;
  hostName: string | null;
  hostIp: string | null;
  distributions: WslDistributionNetwork[];
  message: string | null;
}

export interface WslTopologyAdapter {
  name: string;
  description: string;
  status: string;
  ip: string | null;
  prefix: number | null;
  gateway: string | null;
  metric: number | null;
  kind: "wifi" | "ethernet" | "tun" | "vswitch" | "other";
  active: boolean;
}

export interface WslTopologyRoute {
  nextHop: string;
  adapter: string;
  metric: number;
}

export interface WslTopologyDistribution {
  name: string;
  ipAddress: string | null;
  hostname: string | null;
  gateway: string | null;
  dns: string[];
}

export interface WslNetworkTopology {
  mode: string;
  configPath: string;
  hostName: string | null;
  capturedAt: number;
  wslVersion: string | null;
  kernelVersion: string | null;
  adapters: WslTopologyAdapter[];
  defaultRoutes: WslTopologyRoute[];
  activeGateway: string | null;
  activeAdapter: string | null;
  dnsServers: string[];
  distributions: WslTopologyDistribution[];
  sharedNetworkStack: boolean;
  proxyDetected: boolean;
  proxyActive: boolean;
  message: string | null;
}

export interface WslDistroConfig {
  automountEnabled: boolean;
  mountFstab: boolean;
  mountRoot: string;
  mountOptions: string;
  generateHosts: boolean;
  generateResolvConf: boolean;
  hostname: string;
  interopEnabled: boolean;
  appendWindowsPath: boolean;
  defaultUser: string;
  systemd: boolean;
  bootCommand: string;
  protectBinfmt: boolean;
  initTimeout: number;
  useWindowsTimezone: boolean;
  gpuEnabled: boolean;
  appendGpuLibPath: boolean;
}

export interface WslOnlineDistribution {
  name: string;
  friendlyName: string;
}

export interface WslDashboardSettings {
  defaultInstallLocation: string;
}

export interface WslRuntimeInfo {
  currentVersion: string | null;
  minimumSupportedVersion: string;
  compatible: boolean | null;
  components: { name: string; version: string }[];
  message: string | null;
}

export interface WslMirrorDistro {
  id: string;
  name: string;
  version: string;
  sourceCount: number;
}

export interface WslMirrorInstallProgress {
  stage: "probing" | "downloading" | "verifying" | "importing" | "complete";
  mirror: string | null;
  downloadedBytes: number;
  totalBytes: number | null;
  bytesPerSecond: number;
}

export interface WslOperationLog {
  timestamp: number;
  action: string;
  distribution: string | null;
  success: boolean;
}

export const pluginsClient = {
  hardwareInfo: () => nativeOnly<HardwareInfo>("hardware_info_get"),
  wslList: () => nativeOnly<WslDistribution[]>("wsl_dashboard_list"),
  wslDetails: (name: string) => nativeOnly<WslDistributionDetails>("wsl_dashboard_details", { name }),
  wslNetworkInfo: () => nativeOnly<WslNetworkInfo>("wsl_dashboard_network_info"),
  wslNetworkTopology: () => nativeOnly<WslNetworkTopology>("wsl_dashboard_network_topology"),
  wslSaveNetworkMode: (mode: string, shutdown: boolean) => nativeOnly<void>("wsl_dashboard_network_save", { mode, shutdown }),
  wslDistroConfig: (name: string) => nativeOnly<WslDistroConfig>("wsl_dashboard_config_get", { name }),
  wslSaveDistroConfig: (name: string, config: WslDistroConfig, restart: boolean) => nativeOnly<void>("wsl_dashboard_config_save", { name, config, restart }),
  wslControl: (name: string, action: "start" | "stop" | "default" | "unregister", confirmationName?: string) => nativeOnly<void>("wsl_dashboard_control", { name, action, confirmationName: confirmationName ?? null }),
  wslBackup: (name: string) => nativeOnly<string | null>("wsl_dashboard_backup", { name }),
  wslMove: (name: string, location: string) => nativeOnly<void>("wsl_dashboard_move", { name, location }),
  wslShutdown: () => nativeOnly<void>("wsl_dashboard_shutdown"),
  wslUpdate: (proxyUrl: string | null = null) => nativeOnly<void>("wsl_dashboard_update", { proxyUrl }),
  wslRuntimeInfo: () => nativeOnly<WslRuntimeInfo>("wsl_dashboard_runtime_info"),
  wslMirrorList: () => nativeOnly<WslMirrorDistro[]>("wsl_dashboard_mirror_list"),
  async wslMirrorInstall(input: { distribution: string; version: string; instanceName: string; installLocation: string }, onProgress: (progress: WslMirrorInstallProgress) => void): Promise<void> {
    let active = true;
    const channel = new Channel<WslMirrorInstallProgress>(progress => { if (active) onProgress(progress); });
    try { await nativeOnly<void>("wsl_dashboard_mirror_install", { ...input, onProgress: channel }); }
    finally { active = false; channel.onmessage = () => {}; }
  },
  wslSettings: () => nativeOnly<WslDashboardSettings>("wsl_dashboard_settings_get"),
  wslSaveSettings: (defaultInstallLocation: string, name?: string, remark?: string) => nativeOnly<void>("wsl_dashboard_save_settings", { defaultInstallLocation, name: name ?? null, remark: remark ?? null }),
  wslSelectInstallLocation: () => nativeOnly<string | null>("wsl_dashboard_select_install_location"),
  wslSelectMoveLocation: () => nativeOnly<string | null>("wsl_dashboard_select_move_location"),
  wslSelectRootfsFile: () => nativeOnly<string | null>("wsl_dashboard_select_rootfs_file"),
  wslImportRootfs: (distribution: string, installLocation: string, filePath: string) => nativeOnly<void>("wsl_dashboard_import_rootfs", { distribution, installLocation, filePath }),
  wslLogs: () => nativeOnly<WslOperationLog[]>("wsl_dashboard_logs_get"),
  wslClearLogs: () => nativeOnly<void>("wsl_dashboard_logs_clear"),
  wslInstall: (distribution: string, location: string) => nativeOnly<void>("wsl_dashboard_install", { distribution, location }),
  wslCloneDistribution: (source: string, distribution: string, installLocation: string) => nativeOnly<void>("wsl_dashboard_clone", { source, distribution, installLocation }),
  wslOnlineList: () => nativeOnly<WslOnlineDistribution[]>("wsl_dashboard_online_list"),
  wslOpenTerminal: (name: string) => nativeOnly<void>("wsl_dashboard_open_terminal", { name }),
  wslOpenFolder: (name: string) => nativeOnly<void>("wsl_dashboard_open_folder", { name }),
  revealWifiPassword: () => nativeOnly<WifiPasswordReveal>("hardware_wifi_password_reveal"),
  exportHardwareImage: (dataUrl: string) => nativeOnly<string | null>("hardware_info_export_png", { dataUrl }),
  deleteWechatSession: (id: string) => nativeOnly<void>("wechat_sessions_delete", { id }),
  detectWechatData: (browse = false) => nativeOnly<WechatDataDetection | null>("wechat_sessions_detect", { browse }),
  wechatSessions: () => nativeOnly<WechatSession[]>("wechat_sessions_list"),
  selectWechatData: () => nativeOnly<string | null>("wechat_sessions_select"),
  captureWechatSession: (dataPath: string, label: string, path: string) => nativeOnly<WechatSession>("wechat_sessions_capture", { dataPath, label, path }),
  launchWechatSession: (id: string, path: string, quickIntervalMs?: number, autoClickLogin?: boolean) => nativeOnly<WechatAutoClickResult>("wechat_sessions_launch", { id, path, ...(quickIntervalMs === undefined ? {} : { quickIntervalMs }), ...(autoClickLogin === undefined ? {} : { autoClickLogin }) }),
  clickWechatLoginButtons: (waitMs?: number, expectedCount?: number) => nativeOnly<WechatAutoClickResult>("wechat_sessions_click_login", { ...(waitMs === undefined ? {} : { waitMs }), ...(expectedCount === undefined ? {} : { expectedCount }) }),
  restoreWechatBackup: (id: string) => nativeOnly<void>("wechat_sessions_restore", { id }),
  wechatStatus: () => nativeOnly<WechatPluginStatus>("wechat_plugin_status"),
  selectWechat: () => nativeOnly<string | null>("wechat_plugin_select"),
  launchWechat: (path: string, count: number, autoClickLogin?: boolean) => nativeOnly<WechatLaunchResult>("wechat_plugin_launch", { path, count, ...(autoClickLogin === undefined ? {} : { autoClickLogin }) }),
  createDesktopShortcut: (pluginId: string, appName: string) => nativeOnly<string>("desktop_shortcut_create", { pluginId, appName }),
};
