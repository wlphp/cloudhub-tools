export type Account = {
  id: number;
  account_name: string;
  cloud_type: string;
  group_name?: string;
  access_key_id: string;
  credential_meta?: string | null;
  region_id?: string;
  proxy_id?: string | null;
  enabled: boolean;
  remark?: string;
  sort_order: number;
  created_at: number;
  updated_at: number;
};

export type FlowConnection = { id: number; name: string; edition: "central" | "region"; organizationId?: string | null; domain: string; tokenSaved: boolean; createdAt: number; updatedAt: number };
type FrpHttps2HttpPlugin = { type: "https2http"; localAddr: string; crtPath: string; keyPath: string };
export type FrpProxy = { id?: number | null; serverId: number; name: string; kind: "tcp" | "udp" | "http" | "https"; localIp: string; localPort: number; remotePort?: number | null; customDomain?: string | null; customDomains?: string[]; plugin?: FrpHttps2HttpPlugin | null; enabled: boolean };
export type FrpServer = { id: number; name: string; serverAddr: string; serverPort: number; tokenSaved: boolean; panelUrl: string | null; panelUsername: string | null; panelPasswordSaved: boolean; adminPort: number; proxies: FrpProxy[]; updatedAt: number };
export type FrpServerInput = { id?: number | null; name: string; serverAddr: string; serverPort: number; token?: string | null; panelUrl?: string | null; panelUsername?: string | null; panelPassword?: string | null; proxies: FrpProxy[] };
export type FrpGlobalSettings = { adminUser: string; adminPasswordSaved: boolean };
export type FrpGlobalSettingsInput = { adminUser: string; adminPassword?: string | null };
type FrpProxyRuntime = { name: string; status: "running" | "wait" | "error" | string };
export type FrpRuntime = { serverId: number; installed: boolean; configPresent: boolean; configCurrent: boolean; running: boolean; connected: boolean; version?: string | null; proxies: FrpProxyRuntime[] };
export type FlowConnectionInput = { id?: number; name: string; edition: "central" | "region"; organizationId?: string | null; domain?: string | null; token?: string | null };
export type FlowGroup = { groupId: string; groupName: string };
export type FlowPipeline = { pipelineId: string; pipelineName: string; createTime?: number | null; latestStatus?: string | null };
export type FlowPipelineCache = { pipelines: FlowPipeline[]; updatedAt: number | null };
export type FlowRun = { pipelineRunId: string; startTime?: number | null; endTime?: number | null; status?: string | null; triggerMode?: number | null; creatorAccountId?: string | null };
export type FlowStep = { stepIndex?: number | null; buildId?: number | null; name?: string | null; status?: string | null };
export type FlowLogPage = { logs: string; more: boolean; nextOffset: number };
export type FlowJob = { id?: string | null; name?: string | null; status?: string | null; startTime?: number | null; endTime?: number | null; steps: FlowStep[] };
type FlowStage = { name?: string | null; status?: string | null; startTime?: number | null; endTime?: number | null; jobs: FlowJob[] };
type FlowSource = { sourceType?: string | null; repository?: string | null; branch?: string | null; commitId?: string | null; commitMessage?: string | null };
export type FlowRunDetail = { pipelineRunId: string; status?: string | null; startTime?: number | null; endTime?: number | null; triggerMode?: number | null; creatorAccountId?: string | null; creatorEmail?: string | null; sources: FlowSource[]; stages: FlowStage[] };

export type Draft = {
  id?: number;
  account_name: string;
  cloud_type: string;
  group_name: string;
  access_key_id: string;
  access_key_secret: string;
  tenancy_ocid: string;
  key_fingerprint: string;
  tenant_id: string;
  subscription_id: string;
  project_id: string;
  region_id: string;
  proxy_id: string;
  enabled: boolean;
  remark: string;
  sort_order: number;
};

export type TransferAccount = Draft & { id?: number };

export type ResourceResponse = {
  resource_type: string;
  items: Record<string, unknown>[];
  errors: string[];
  fetched_at: number;
};

export type SshFileEntry = {
  name: string;
  path: string;
  isDir: boolean;
  isFile: boolean;
  size: number;
  mode: string;
  owner: string;
  group: string;
  modified: string;
};

export type SshDirectoryListing = { path: string; entries: SshFileEntry[] };

export type ManagedHost = {
  id: number;
  name: string;
  host: string;
  port: number;
  username: string;
  platform: "linux" | "windows" | string;
  auth_method: "password" | "private_key" | "private_key_file" | string;
  group_name?: string | null;
  tags?: string | null;
  source_account_id?: number | null;
  source_asset_key?: string | null;
  password_saved: boolean;
  private_key_saved: boolean;
  inline_private_key_saved?: boolean;
  key_passphrase_saved?: boolean;
  private_key_file_saved?: boolean;
  private_key_file_passphrase_saved?: boolean;
  private_key_path?: string | null;
  last_login_auth_method?: string | null;
  last_login_at?: number | null;
  host_key_fingerprint?: string | null;
  status: "online" | "offline" | "unknown" | string;
  last_latency_ms?: number | null;
  metrics: Record<string, unknown>;
  last_checked_at?: number | null;
  last_error?: string | null;
  remark?: string | null;
  proxy_id?: string | null;
  created_at: number;
  updated_at: number;
};

export type ManagedHostAuthLog = {
  id: number;
  managed_host_id: number;
  action: "login" | "test" | "rdp" | string;
  auth_method: "password" | "private_key" | "private_key_file" | "rdp" | string;
  host: string;
  port: number;
  username: string;
  success: boolean;
  message?: string | null;
  created_at: number;
};

export type ManagedHostDraft = {
  id?: number;
  name: string;
  host: string;
  port: number;
  username: string;
  password: string;
  platform: "linux" | "windows";
  auth_method: "password" | "private_key" | "private_key_file";
  private_key: string;
  key_passphrase?: string;
  private_key_file_path?: string;
  private_key_file_passphrase?: string;
  group_name: string;
  tags: string;
  source_account_id?: number | null;
  source_asset_key?: string | null;
  remark: string;
  proxy_id?: string | null;
};

export type PanelConnection = {
  id: number;
  name: string;
  panel_url: string;
  sort_order: number;
  allow_insecure_tls: boolean;
  /** 是否参与监控预警巡检；关闭后面板仍可刷新查看，但不产生面板相关预警。 */
  monitor_enabled: boolean;
  group_name?: string | null;
  source_account_id?: number | null;
  source_asset_key?: string | null;
  api_key_saved: boolean;
  status: "online" | "offline" | "unknown" | string;
  summary: Record<string, unknown>;
  last_checked_at?: number | null;
  last_error?: string | null;
  remark?: string | null;
  proxy_id?: string | null;
  created_at: number;
  updated_at: number;
};

export type PanelConnectionDraft = {
  id?: number;
  name: string;
  panel_url: string;
  sort_order: number;
  api_key: string;
  allow_insecure_tls: boolean;
  monitor_enabled: boolean;
  group_name: string;
  source_account_id?: number | null;
  source_asset_key?: string | null;
  remark: string;
  proxy_id?: string | null;
  ssh_port?: number;
  ssh_username?: string;
  ssh_auth_method?: SshAuthMethod;
  ssh_password?: string;
  ssh_private_key?: string;
  ssh_key_passphrase?: string;
  ssh_password_saved?: boolean;
  ssh_private_key_saved?: boolean;
  ssh_managed_host_id?: number;
};

type EsaTrendPoint = { time: string; value: number };

export type EsaOverview = {
  traffic: number;
  requests: number;
  defence_requests: number | null;
  site_count: number;
  active_count: number;
  range_label: string;
  trend: Record<"traffic" | "requests" | "page_view", EsaTrendPoint[]>;
  site_options: { id: string; name: string }[];
};

export type LocalAsset = {
  account_id: number;
  resource_type: string;
  asset_key: string;
  region_id?: string | null;
  payload: Record<string, unknown>;
  fetched_at: number;
};

export type Certificate = {
  id: number;
  accountId: number | null;
  sourceKind?: "acme" | "manual" | "baota";
  fingerprint?: string | null;
  sourceSites?: Array<{ id: number; panelName: string; siteName: string; siteDomains: string[] }>;
  provider: "letsencrypt" | "litessl" | string;
  primaryDomain: string;
  domains: string[];
  status: string;
  certificateUrl?: string | null;
  serialNumber?: string | null;
  issuer?: string | null;
  notBefore?: number | null;
  notAfter?: number | null;
  dnsZone: string;
  lastError?: string | null;
  createdAt: number;
  updatedAt: number;
};

export type ApiLog = {
  id: number;
  account_id?: number | null;
  account_name?: string | null;
  endpoint: string;
  action: string;
  request_params: string;
  response_params?: string | null;
  status: string;
  message?: string | null;
  created_at: number;
};

export type View =
  | "summary"
  | "ecs"
  | "domain"
  | "oss"
  | "rds"
  | "redis"
  | "swas"
  | "esa";

export type DomainTool = {
  kind: "dns" | "logs" | "whois";
  account: Account;
  domain: string;
};

export type SshTarget = {
  account: Account;
  asset: LocalAsset;
  managedHostId?: number;
  direct?: boolean;
};

export type TerminalWorkspaceTab = {
  id: string;
  target: SshTarget;
  host: string;
  port: number;
  username: string;
  sessionId: string;
  output: string;
  authMethod?: SshAuthMethod;
  credentialsSaved?: boolean;
  disconnected?: boolean;
};

export type SavedSshConnection = {
  host: string;
  port: number;
  username: string;
  passwordSaved: boolean;
};

export type SavedRdpConnection = {
  host: string;
  port: number;
  username: string;
  passwordSaved: boolean;
};

export type SshConnectResult = {
  sessionId: string;
  hostKeyFingerprint: string;
};

export type ConfirmRequest = {
  message: string;
  title?: string;
  confirmLabel?: string;
  resolve: (confirmed: boolean) => void;
};

export type PromptRequest = {
  message: string;
  resolve: (value: string | null) => void;
};

export type SshAuthMethod = "password" | "private_key" | "private_key_file";
