import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Globe,
  History,
  Layers,
  Loader2,
  Pencil,
  Play,
  Plus,
  Radar,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Server,
  Shield,
  ShieldAlert,
  ShieldCheck,
  ShieldPlus,
  ShieldX,
  Terminal,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { platformErrorMessage, runningInTauri } from "../../platform/api";
import { accountsClient, resourcesClient } from "../../platform/clients";
import {
  checkDevToolboxTlsCert,
  lookupDevToolboxSiteOwnership,
  openDevToolboxNetworkToolInTerminal,
  pingDevToolboxInTerminal,
  scanDevToolboxPorts,
  type DevToolboxNetworkTool,
  type DevToolboxPortScanItem,
  type DevToolboxSiteAccountSource,
  type DevToolboxSiteOwnership,
  type DevToolboxTlsCertReport,
} from "../../platform/clients/devToolbox";
import { ipLocationClient, type EgressProbeReport } from "../../platform/clients/ip-location";
import { ConfirmDialog } from "../../shared/ConfirmDialog";
import type { Account, LocalAsset } from "../../shared/types";
import { SecurityGroupManager, type SecuritySnapshot } from "../servers/SecurityGroupManager";
import { buildTargetHostFromPayload } from "../servers/SecurityLocalTestDialog";
import { PortSecurityAllowDialog } from "./PortSecurityAllowDialog";
import {
  commonPortService,
  evaluatePortSecurity,
  isIpAddress,
  matchCloudServersByIps,
  type MatchedCloudServer,
  type PortSecurityStatus,
} from "./portSecurityLink";

const PORT_SCAN_CONCURRENCY = 8;

const DEFAULT_PORTS =
  "80,8888,888,8080,3128,8081,9080,1080,21,23,443,69,22,25,110,7001,9090,1521,1158,2100,1433,3306,3389,9011,7011,33890,9166,19011";
const MAX_SCAN_PORTS = 256;
const DOMAIN_DETECT_TIMEOUT_MS = 30000;
const ALIYUN_DETECT_WS_URL = "wss://boce.aliyun.com/detect";
const HOST_PATTERN = /^[A-Za-z0-9._:\-\[\]]+$/;
const DOMAIN_PATTERN =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

interface DnsRecord {
  type: string;
  value: string[];
  ttl: number | null;
}

type DomainFlag =
  | "valid"
  | "registrar"
  | "expired"
  | "status"
  | "authDns"
  | "authResolve"
  | "recursiveResolve"
  | "recursiveStatus"
  | "ttl"
  | "beian"
  | "miit"
  | "ping"
  | "website";

type DomainFlags = Record<DomainFlag, boolean>;

interface DomainDetectState {
  started: boolean;
  finished: boolean;
  valid: boolean | null;
  registrar: string;
  aliyunDomain: boolean | null;
  expired: boolean | null;
  statuses: string[];
  dnsServers: string[];
  includeAliDns: boolean | null;
  authRecords: DnsRecord[];
  recursiveRecords: DnsRecord[];
  recursiveOk: boolean | null;
  ttl: number | null;
  beian: boolean | null;
  icpNumber: string;
  icpBlack: boolean | null;
  miitBlack: boolean | null;
  pingOk: boolean | null;
  httpCode: number | null;
  httpTimeout: boolean | null;
  flags: DomainFlags;
}

const DOMAIN_FLAG_KEYS: DomainFlag[] = [
  "valid",
  "registrar",
  "expired",
  "status",
  "authDns",
  "authResolve",
  "recursiveResolve",
  "recursiveStatus",
  "ttl",
  "beian",
  "miit",
  "ping",
  "website",
];

function emptyFlags(): DomainFlags {
  return DOMAIN_FLAG_KEYS.reduce((flags, key) => {
    flags[key] = false;
    return flags;
  }, {} as DomainFlags);
}

function emptyDomainState(started = false): DomainDetectState {
  return {
    started,
    finished: false,
    valid: null,
    registrar: "",
    aliyunDomain: null,
    expired: null,
    statuses: [],
    dnsServers: [],
    includeAliDns: null,
    authRecords: [],
    recursiveRecords: [],
    recursiveOk: null,
    ttl: null,
    beian: null,
    icpNumber: "",
    icpBlack: null,
    miitBlack: null,
    pingOk: null,
    httpCode: null,
    httpTimeout: null,
    flags: emptyFlags(),
  };
}

function extractHost(raw: string): string {
  let value = raw.trim();
  if (!value) return "";
  value = value.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, "");
  value = value.replace(/^[^@/]*@/, "");
  value = value.replace(/\/.*$/, "");
  if (!value.startsWith("[")) value = value.replace(/:\d+$/, "");
  return value.replace(/[\[\]]/g, "").toLowerCase();
}

function extractDomain(raw: string): string {
  let value = raw.trim();
  if (!value) return "";
  value = value.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, "");
  value = value.replace(/^[^@/]*@/, "");
  value = value.replace(/\/.*$/, "");
  value = value.replace(/:\d+$/, "");
  return value.toLowerCase();
}

function parseHttpsTarget(raw: string): { isHttps: boolean; port: number } {
  const trimmed = raw.trim();
  if (!/^https:\/\//i.test(trimmed)) return { isHttps: false, port: 443 };
  try {
    const parsed = new URL(trimmed);
    const port = parsed.port ? Number(parsed.port) : 443;
    return { isHttps: true, port: Number.isInteger(port) && port >= 1 && port <= 65535 ? port : 443 };
  } catch {
    return { isHttps: true, port: 443 };
  }
}

function formatCertTime(unixSeconds: number): string {
  if (!Number.isFinite(unixSeconds) || unixSeconds <= 0) return "-";
  return new Date(unixSeconds * 1000).toLocaleString("zh-CN", { hour12: false });
}

function parsePorts(raw: string): { ports: number[]; error?: string } {
  const tokens = raw
    .split(/[\s,，;；]+/)
    .map(token => token.trim())
    .filter(Boolean);
  if (tokens.length === 0) return { ports: [], error: "请输入端口列表，例如 80,443,8080" };
  const ports = new Set<number>();
  for (const token of tokens) {
    const rangeMatch = /^(\d{1,5})-(\d{1,5})$/.exec(token);
    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      if (start < 1 || end > 65535 || start > end) {
        return { ports: [], error: `端口范围无效：${token}（应为 1-65535 且起始不大于结束）` };
      }
      if (ports.size + (end - start + 1) > MAX_SCAN_PORTS) {
        return { ports: [], error: `单次最多扫描 ${MAX_SCAN_PORTS} 个端口` };
      }
      for (let port = start; port <= end; port += 1) ports.add(port);
      continue;
    }
    if (!/^\d{1,5}$/.test(token)) {
      return { ports: [], error: `端口格式无效：${token}（支持 80,443 或 8000-8010）` };
    }
    const port = Number(token);
    if (port < 1 || port > 65535) {
      return { ports: [], error: `端口超出范围：${token}（1-65535）` };
    }
    ports.add(port);
    if (ports.size > MAX_SCAN_PORTS) {
      return { ports: [], error: `单次最多扫描 ${MAX_SCAN_PORTS} 个端口` };
    }
  }
  return { ports: [...ports].sort((a, b) => a - b) };
}

function toNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function normalizeDnsRecords(raw: unknown): DnsRecord[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(item => item && typeof item === "object")
    .map(item => {
      const record = item as Record<string, unknown>;
      const values = Array.isArray(record.value)
        ? record.value.map(entry => String(entry))
        : record.value === null || record.value === undefined
          ? []
          : [String(record.value)];
      return {
        type: String(record.type ?? ""),
        value: values,
        ttl: toNumberOrNull(record.ttl),
      };
    });
}

const ACCOUNT_SOURCE_LABELS: Record<DevToolboxSiteAccountSource, string> = {
  panel: "宝塔面板来源账号",
  managedHost: "服务器配置关联",
  domainAsset: "本地域名资产",
};

const DOMAIN_HISTORY_STORAGE_KEY = "cloudhub.dev-toolbox.site-domain-history";
const MAX_DOMAIN_HISTORY = 50;
const PORT_HISTORY_STORAGE_KEY = "cloudhub.dev-toolbox.site-port-history";
const MAX_PORT_HISTORY = 50;
const PORT_GROUPS_STORAGE_KEY = "cloudhub.dev-toolbox.site-port-groups";
const PORT_GROUP_SELECTED_KEY = "cloudhub.dev-toolbox.site-port-group-selected";
const DEFAULT_PORT_GROUP_ID = "default";
const MAX_CUSTOM_PORT_GROUPS = 50;

interface PortGroup {
  id: string;
  name: string;
  ports: string;
  builtin?: boolean;
}

const DEFAULT_PORT_GROUP: PortGroup = {
  id: DEFAULT_PORT_GROUP_ID,
  name: "默认组",
  ports: DEFAULT_PORTS,
  builtin: true,
};

function loadCustomPortGroups(): PortGroup[] {
  try {
    const raw = window.localStorage.getItem(PORT_GROUPS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is PortGroup =>
          Boolean(
            item &&
              typeof item.id === "string" &&
              item.id.trim() &&
              item.id !== DEFAULT_PORT_GROUP_ID &&
              typeof item.name === "string" &&
              item.name.trim() &&
              typeof item.ports === "string" &&
              item.ports.trim(),
          ),
      )
      .map(item => ({
        id: item.id.trim(),
        name: item.name.trim(),
        ports: item.ports.trim(),
      }))
      .slice(0, MAX_CUSTOM_PORT_GROUPS);
  } catch {
    return [];
  }
}

function saveCustomPortGroups(groups: PortGroup[]) {
  try {
    const payload = groups
      .filter(group => !group.builtin && group.id !== DEFAULT_PORT_GROUP_ID)
      .slice(0, MAX_CUSTOM_PORT_GROUPS)
      .map(({ id, name, ports }) => ({ id, name, ports }));
    window.localStorage.setItem(PORT_GROUPS_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // 忽略本地存储写入失败
  }
}

function loadSelectedPortGroupId(customGroups: PortGroup[]): string {
  try {
    const saved = window.localStorage.getItem(PORT_GROUP_SELECTED_KEY)?.trim();
    if (!saved) return DEFAULT_PORT_GROUP_ID;
    if (saved === DEFAULT_PORT_GROUP_ID) return DEFAULT_PORT_GROUP_ID;
    if (customGroups.some(group => group.id === saved)) return saved;
    return DEFAULT_PORT_GROUP_ID;
  } catch {
    return DEFAULT_PORT_GROUP_ID;
  }
}

function saveSelectedPortGroupId(id: string) {
  try {
    window.localStorage.setItem(PORT_GROUP_SELECTED_KEY, id);
  } catch {
    // 忽略本地存储写入失败
  }
}

function normalizeSiteDomain(value: string): string {
  return value.trim().replace(/^\*\./, "").replace(/\.+$/, "").toLowerCase();
}

interface DomainHistoryEntry {
  id: string;
  domain: string;
  createdAt: number;
  registrar: string;
  expired: boolean | null;
  statuses: string[];
  recursiveOk: boolean | null;
  httpCode: number | null;
  httpTimeout: boolean | null;
  beian: boolean | null;
  icpNumber: string;
  resolvedIps: string[];
}

function loadDomainHistory(): DomainHistoryEntry[] {
  try {
    const raw = window.localStorage.getItem(DOMAIN_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is DomainHistoryEntry =>
          Boolean(item && typeof item.domain === "string" && typeof item.createdAt === "number"),
      )
      .map(item => ({
        id: String(item.id ?? `${item.createdAt}`),
        domain: normalizeSiteDomain(item.domain),
        createdAt: item.createdAt,
        registrar: typeof item.registrar === "string" ? item.registrar : "",
        expired: typeof item.expired === "boolean" ? item.expired : null,
        statuses: Array.isArray(item.statuses) ? item.statuses.map(String) : [],
        recursiveOk: typeof item.recursiveOk === "boolean" ? item.recursiveOk : null,
        httpCode: toNumberOrNull(item.httpCode),
        httpTimeout: typeof item.httpTimeout === "boolean" ? item.httpTimeout : null,
        beian: typeof item.beian === "boolean" ? item.beian : null,
        icpNumber: typeof item.icpNumber === "string" ? item.icpNumber : "",
        resolvedIps: Array.isArray(item.resolvedIps) ? item.resolvedIps.map(String) : [],
      }))
      .filter(item => item.domain)
      .slice(0, MAX_DOMAIN_HISTORY);
  } catch {
    return [];
  }
}

function saveDomainHistory(entries: DomainHistoryEntry[]) {
  try {
    window.localStorage.setItem(
      DOMAIN_HISTORY_STORAGE_KEY,
      JSON.stringify(entries.slice(0, MAX_DOMAIN_HISTORY)),
    );
  } catch {
    // 忽略本地存储写入失败
  }
}

function formatSiteHistoryTime(ts: number): string {
  return new Date(ts).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function domainHistorySummary(entry: DomainHistoryEntry): string {
  const parts: string[] = [];
  if (entry.expired === false) parts.push("有效期内");
  else if (entry.expired === true) parts.push("已过期");
  if (entry.recursiveOk === true) parts.push("DNS 正常");
  else if (entry.recursiveOk === false) parts.push("DNS 异常");
  if (entry.httpTimeout) parts.push("HTTP 超时");
  else if (entry.httpCode !== null) parts.push(`HTTP ${entry.httpCode}`);
  if (entry.beian === true) parts.push(entry.icpNumber ? `已备案 ${entry.icpNumber}` : "已备案");
  else if (entry.beian === false) parts.push("未备案");
  if (entry.statuses.length > 0) parts.push(entry.statuses.join(", "));
  if (entry.resolvedIps.length > 0) parts.push(entry.resolvedIps.join(" / "));
  return parts.join(" · ") || "-";
}

interface PortHistoryEntry {
  id: string;
  host: string;
  ports: string;
  totalPorts: number;
  openCount: number;
  closedCount: number;
  timeoutCount: number;
  openPorts: number[];
  resolvedIp: string | null;
  tunnelSuspected: boolean;
  createdAt: number;
}

function loadPortHistory(): PortHistoryEntry[] {
  try {
    const raw = window.localStorage.getItem(PORT_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is PortHistoryEntry =>
          Boolean(item && typeof item.host === "string" && typeof item.createdAt === "number"),
      )
      .map(item => ({
        id: String(item.id ?? `${item.createdAt}`),
        host: item.host.trim(),
        ports: typeof item.ports === "string" && item.ports.trim() ? item.ports.trim() : DEFAULT_PORTS,
        totalPorts: typeof item.totalPorts === "number" ? item.totalPorts : 0,
        openCount: typeof item.openCount === "number" ? item.openCount : 0,
        closedCount: typeof item.closedCount === "number" ? item.closedCount : 0,
        timeoutCount: typeof item.timeoutCount === "number" ? item.timeoutCount : 0,
        openPorts: Array.isArray(item.openPorts)
          ? item.openPorts.filter((p): p is number => typeof p === "number" && Number.isFinite(p))
          : [],
        resolvedIp: typeof item.resolvedIp === "string" && item.resolvedIp.trim() ? item.resolvedIp.trim() : null,
        tunnelSuspected: item.tunnelSuspected === true,
        createdAt: item.createdAt,
      }))
      .filter(item => item.host)
      .slice(0, MAX_PORT_HISTORY);
  } catch {
    return [];
  }
}

function savePortHistory(entries: PortHistoryEntry[]) {
  try {
    window.localStorage.setItem(
      PORT_HISTORY_STORAGE_KEY,
      JSON.stringify(entries.slice(0, MAX_PORT_HISTORY)),
    );
  } catch {
    // 忽略本地存储写入失败
  }
}

function portHistorySummary(entry: PortHistoryEntry): string {
  const parts: string[] = [];
  if (entry.resolvedIp) parts.push(`IP ${entry.resolvedIp}`);
  parts.push(`共 ${entry.totalPorts} 个端口`);
  if (entry.tunnelSuspected) {
    parts.push(`代理接管（假开放 ${entry.openCount}）`);
  } else if (entry.openCount > 0) {
    const preview = entry.openPorts.slice(0, 6).join(", ");
    const suffix = entry.openPorts.length > 6 ? ` 等 ${entry.openCount} 个` : "";
    parts.push(`开放 ${entry.openCount}${preview ? `（${preview}${suffix}）` : ""}`);
  } else {
    parts.push("开放 0");
  }
  if (entry.timeoutCount > 0) parts.push(`超时 ${entry.timeoutCount}`);
  return parts.join(" · ");
}

function collectResolvedIps(state: DomainDetectState): string[] {
  const seen = new Set<string>();
  const ips: string[] = [];
  for (const record of [...state.authRecords, ...state.recursiveRecords]) {
    const type = record.type.trim().toUpperCase();
    if (type !== "A" && type !== "AAAA") continue;
    for (const raw of record.value) {
      const value = raw.trim().toLowerCase();
      if (!value) continue;
      const parts = value.split(".");
      const isIpv4 =
        parts.length === 4 &&
        parts.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255);
      const isIpv6 = value.includes(":") && /^[0-9a-f:.]+$/.test(value);
      if (!isIpv4 && !isIpv6) continue;
      if (seen.has(value)) continue;
      seen.add(value);
      ips.push(value);
      if (ips.length >= 32) return ips;
    }
  }
  return ips;
}

function panelStatusLabel(status: string): string {
  switch (status) {
    case "online":
      return "在线";
    case "offline":
      return "离线";
    case "error":
      return "异常";
    case "unknown":
      return "未检测";
    default:
      return status || "-";
  }
}

function applyDomainMessage(prev: DomainDetectState, message: Record<string, unknown>): DomainDetectState {
  const action = typeof message.action === "string" ? message.action : "";
  const ok = Number(message.code) === 200;
  const data = (message.data ?? {}) as Record<string, unknown>;
  const mark = (patch: Partial<DomainDetectState>, flag: DomainFlag): DomainDetectState => ({
    ...prev,
    ...patch,
    flags: { ...prev.flags, [flag]: true },
  });

  switch (action) {
    case "DOMAIN_VALID":
      return mark({ valid: ok }, "valid");
    case "DOMAIN_REGISTRAR":
      if (!ok) return prev;
      return mark(
        {
          registrar: String(data.registrar ?? ""),
          aliyunDomain: data.aliyunDomain === true,
        },
        "registrar",
      );
    case "DOMAIN_EXPIRED_STATUS":
      if (!ok) return prev;
      return mark({ expired: data.expired === true }, "expired");
    case "DOMAIN_STATUS": {
      if (!ok) return prev;
      const list = Array.isArray(data.status)
        ? data.status
        : Array.isArray(data.domainStatus)
          ? data.domainStatus
          : [];
      return mark({ statuses: list.map(entry => String(entry)) }, "status");
    }
    case "AUTHORITATIVE_DNS":
      if (!ok) return prev;
      return mark(
        {
          dnsServers: Array.isArray(data.dnsServer) ? data.dnsServer.map(entry => String(entry)) : [],
          includeAliDns: data.includeAliDns === true,
        },
        "authDns",
      );
    case "AUTHORITATIVE_DNS_RESOLVE_RESULT":
      if (!ok) return prev;
      return mark({ authRecords: normalizeDnsRecords(data) }, "authResolve");
    case "RECURSIVE_DNS_RESOLVE_RESULT":
      if (!ok) return prev;
      return mark({ recursiveRecords: normalizeDnsRecords(data) }, "recursiveResolve");
    case "RECURSIVE_STATUS":
      if (!ok) return prev;
      return mark({ recursiveOk: data.status === "OK" }, "recursiveStatus");
    case "TTL":
      if (!ok) return prev;
      return mark({ ttl: toNumberOrNull(data.ttl) ?? 0 }, "ttl");
    case "BEIAN_STATUS":
      if (!ok) return prev;
      return mark(
        {
          beian: data.beian === true,
          icpNumber: String(data.icpNumber ?? ""),
          icpBlack: data.icpBlack === true,
        },
        "beian",
      );
    case "MIIT_BLACK_LIST":
      if (!ok) return prev;
      return mark({ miitBlack: data.inMiitBlackList === true }, "miit");
    case "PING_STATUS":
      if (!ok) return prev;
      return mark({ pingOk: data.status === "OK" }, "ping");
    case "WEBSITE_STATUS":
      if (!ok) return prev;
      return mark(
        {
          httpCode: toNumberOrNull(data.httpCode),
          httpTimeout: data.timeout === true,
        },
        "website",
      );
    default:
      return prev;
  }
}

const DOMAIN_PROGRESS_STEPS: Record<string, { percent: number; text: string }> = {
  DOMAIN_EXPIRED_STATUS: { percent: 20, text: "检查域名信息..." },
  AUTHORITATIVE_DNS: { percent: 40, text: "检查 DNS 信息..." },
  RECURSIVE_DNS_RESOLVE_RESULT: { percent: 50, text: "DNS 递归解析..." },
  BEIAN_STATUS: { percent: 70, text: "检查备案信息..." },
  WEBSITE_STATUS: { percent: 90, text: "检查网站状态..." },
};

export function DevToolboxSiteCheckSection() {
  const [mode, setMode] = useState<"port" | "domain">("port");

  const [portHost, setPortHost] = useState("");
  const [customPortGroups, setCustomPortGroups] = useState<PortGroup[]>(() => loadCustomPortGroups());
  const [selectedPortGroupId, setSelectedPortGroupId] = useState<string>(() =>
    loadSelectedPortGroupId(loadCustomPortGroups()),
  );
  const [portInput, setPortInput] = useState<string>(() => {
    const groups = loadCustomPortGroups();
    const selectedId = loadSelectedPortGroupId(groups);
    const found = groups.find(group => group.id === selectedId);
    return found ? found.ports : DEFAULT_PORTS;
  });
  const [groupEditorMode, setGroupEditorMode] = useState<"closed" | "create" | "edit">("closed");
  const [groupDraftName, setGroupDraftName] = useState("");
  const [groupDraftPorts, setGroupDraftPorts] = useState("");
  const [groupEditorError, setGroupEditorError] = useState("");
  const [scanning, setScanning] = useState(false);
  const [portError, setPortError] = useState("");
  const [portResults, setPortResults] = useState<DevToolboxPortScanItem[]>([]);
  const [activeScanHost, setActiveScanHost] = useState("");
  const [portStatusFilter, setPortStatusFilter] = useState<"all" | "open" | "closed" | "timeout" | "sg_allowed" | "sg_blocked">("all");
  const [ipGeoState, setIpGeoState] = useState<{ ip: string; loading: boolean; text: string; error: string } | null>(null);
  const [dnsIpGeoMap, setDnsIpGeoMap] = useState<Record<string, { loading: boolean; text: string; error: string }>>({});
  const [scanTotal, setScanTotal] = useState(0);
  const [scanStatusText, setScanStatusText] = useState("");

  const [cloudAccounts, setCloudAccounts] = useState<Account[]>([]);
  const [cloudServerAssets, setCloudServerAssets] = useState<LocalAsset[]>([]);
  const [cloudInventoryLoaded, setCloudInventoryLoaded] = useState(false);
  const [cloudInventoryLoading, setCloudInventoryLoading] = useState(false);
  const [selectedServerKey, setSelectedServerKey] = useState("");
  const [sgSnapshot, setSgSnapshot] = useState<SecuritySnapshot | null>(null);
  const [sgLoading, setSgLoading] = useState(false);
  const [sgError, setSgError] = useState("");
  const [sgNotice, setSgNotice] = useState("");
  const [allowDialogPorts, setAllowDialogPorts] = useState<string | null>(null);
  const [fullSgManagerOpen, setFullSgManagerOpen] = useState(false);
  const [sgConfirmState, setSgConfirmState] = useState<{ message: string; resolve: (confirmed: boolean) => void } | null>(null);
  const [reprobingPorts, setReprobingPorts] = useState<number[]>([]);
  const sgGenerationRef = useRef(0);
  const sgNoticeTimerRef = useRef<number | null>(null);

  const [domainInput, setDomainInput] = useState("");
  const [parsedDomainInput, setParsedDomainInput] = useState("");
  const [tlsCert, setTlsCert] = useState<DevToolboxTlsCertReport | null>(null);
  const [tlsCertLoading, setTlsCertLoading] = useState(false);
  const [tlsCertError, setTlsCertError] = useState("");
  const [tlsCertRequested, setTlsCertRequested] = useState(false);
  const [egressReport, setEgressReport] = useState<EgressProbeReport | null>(null);
  const [egressLoading, setEgressLoading] = useState(false);
  const [egressError, setEgressError] = useState("");
  const tlsGenerationRef = useRef(0);
  const [detecting, setDetecting] = useState(false);
  const [domainError, setDomainError] = useState("");
  const [domainProgress, setDomainProgress] = useState({ percent: 0, text: "准备就绪" });
  const [domainResult, setDomainResult] = useState<DomainDetectState>(() => emptyDomainState(false));
  const [detectedDomain, setDetectedDomain] = useState("");
  const [ownership, setOwnership] = useState<DevToolboxSiteOwnership | null>(null);
  const [ownershipLoading, setOwnershipLoading] = useState(false);
  const [ownershipError, setOwnershipError] = useState("");
  const [domainHistory, setDomainHistory] = useState<DomainHistoryEntry[]>(() => loadDomainHistory());
  const [portHistory, setPortHistory] = useState<PortHistoryEntry[]>(() => loadPortHistory());
  const [copiedKey, setCopiedKey] = useState("");
  const copyTimerRef = useRef<number | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const domainTimerRef = useRef<number | null>(null);
  const domainFinishedRef = useRef(false);
  const domainGenerationRef = useRef(0);
  const ownershipGenerationRef = useRef(0);
  const scanGenerationRef = useRef(0);

  const closeDomainSocket = useCallback(() => {
    if (domainTimerRef.current !== null) {
      window.clearTimeout(domainTimerRef.current);
      domainTimerRef.current = null;
    }
    const socket = wsRef.current;
    wsRef.current = null;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      try {
        socket.close();
      } catch {
        // 忽略关闭异常
      }
    }
  }, []);

  useEffect(
    () => () => {
      domainGenerationRef.current += 1;
      ownershipGenerationRef.current += 1;
      scanGenerationRef.current += 1;
      sgGenerationRef.current += 1;
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (sgNoticeTimerRef.current !== null) window.clearTimeout(sgNoticeTimerRef.current);
      closeDomainSocket();
    },
    [closeDomainSocket],
  );

  const handleCopyText = useCallback((key: string, text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    void navigator.clipboard?.writeText(trimmed).then(() => {
      setCopiedKey(key);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedKey(current => (current === key ? "" : current));
      }, 1500);
    });
  }, []);

  const renderCopyButton = (key: string, text: string, label = "复制") => {
    if (!text.trim()) return null;
    const copied = copiedKey === key;
    return (
      <button
        type="button"
        className={`dev-toolbox-site-copy-btn ${copied ? "is-copied" : ""}`}
        title={copied ? "已复制" : `${label}：${text}`}
        aria-label={copied ? "已复制" : `${label}：${text}`}
        onClick={event => {
          event.stopPropagation();
          handleCopyText(key, text);
        }}
      >
        {copied ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
        <span>{copied ? "已复制" : "复制"}</span>
      </button>
    );
  };

  async function handleOpenTerminalTool(tool: DevToolboxNetworkTool, target?: string) {
    setDomainError("");
    try {
      if (tool === "ping") await pingDevToolboxInTerminal(target?.trim() ?? "");
      else await openDevToolboxNetworkToolInTerminal(tool, target?.trim());
    } catch (reason) {
      const label = tool === "flushdns" ? "清理本机 DNS" : tool === "tracert" ? "路由追踪" : "命令行 Ping";
      setDomainError(platformErrorMessage(reason, `打开${label}失败`));
    }
  }

  async function handleOpenTerminalPing(target: string) {
    const host = target.trim();
    if (!host) return;
    await handleOpenTerminalTool("ping", host);
  }

  function handleNavigateToPanel(panelId: number, panelName: string) {
    window.dispatchEvent(
      new CustomEvent("cloudhub-navigate-panel", {
        detail: { panelId, panelName },
      }),
    );
  }

  const resolvedIps = useMemo(() => collectResolvedIps(domainResult), [domainResult]);
  const lastSavedDomainRef = useRef("");

  useEffect(() => {
    if (!domainResult.finished || !detectedDomain) return;
    const saveKey = `${domainGenerationRef.current}:${detectedDomain}`;
    if (lastSavedDomainRef.current === saveKey) return;
    lastSavedDomainRef.current = saveKey;
    const entry: DomainHistoryEntry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      domain: detectedDomain,
      createdAt: Date.now(),
      registrar: domainResult.registrar,
      expired: domainResult.expired,
      statuses: domainResult.statuses,
      recursiveOk: domainResult.recursiveOk,
      httpCode: domainResult.httpCode,
      httpTimeout: domainResult.httpTimeout,
      beian: domainResult.beian,
      icpNumber: domainResult.icpNumber,
      resolvedIps,
    };
    setDomainHistory(prev => {
      const next = [entry, ...prev.filter(item => item.domain !== entry.domain)].slice(
        0,
        MAX_DOMAIN_HISTORY,
      );
      saveDomainHistory(next);
      return next;
    });
  }, [domainResult, detectedDomain, resolvedIps]);

  useEffect(() => {
    if (!domainResult.finished || !detectedDomain) return;
    const generation = ownershipGenerationRef.current;
    setOwnershipLoading(true);
    setOwnershipError("");
    setOwnership(null);
    lookupDevToolboxSiteOwnership({ domain: detectedDomain, resolvedIps })
      .then(result => {
        if (ownershipGenerationRef.current !== generation) return;
        setOwnership(result);
      })
      .catch(reason => {
        if (ownershipGenerationRef.current !== generation) return;
        setOwnershipError(platformErrorMessage(reason, "查询宝塔面板归属失败"));
      })
      .finally(() => {
        if (ownershipGenerationRef.current === generation) setOwnershipLoading(false);
      });
  }, [domainResult.finished, detectedDomain, resolvedIps]);

  const allPortGroups = useMemo(
    () => [DEFAULT_PORT_GROUP, ...customPortGroups],
    [customPortGroups],
  );

  const activePortGroup = useMemo(
    () => allPortGroups.find(group => group.id === selectedPortGroupId) ?? DEFAULT_PORT_GROUP,
    [allPortGroups, selectedPortGroupId],
  );

  const isPortInputModified =
    !activePortGroup.builtin && portInput.trim() !== activePortGroup.ports.trim();

  const selectPortGroup = (group: PortGroup) => {
    setSelectedPortGroupId(group.id);
    saveSelectedPortGroupId(group.id);
    setPortInput(group.ports);
    setPortError("");
    setGroupEditorMode("closed");
    setGroupEditorError("");
  };

  const openCreatePortGroup = () => {
    setGroupEditorMode("create");
    setGroupDraftName("");
    setGroupDraftPorts(portInput.trim() || DEFAULT_PORTS);
    setGroupEditorError("");
  };

  const openEditPortGroup = () => {
    if (activePortGroup.builtin) return;
    setGroupEditorMode("edit");
    setGroupDraftName(activePortGroup.name);
    setGroupDraftPorts(portInput.trim() || activePortGroup.ports);
    setGroupEditorError("");
  };

  const closePortGroupEditor = () => {
    setGroupEditorMode("closed");
    setGroupEditorError("");
  };

  const handleSavePortGroup = () => {
    const name = groupDraftName.trim();
    const portsText = groupDraftPorts.trim();
    if (!name) {
      setGroupEditorError("请输入分组名称");
      return;
    }
    const parsed = parsePorts(portsText);
    if (parsed.error) {
      setGroupEditorError(parsed.error);
      return;
    }
    const duplicate = allPortGroups.some(
      group =>
        group.name === name && (groupEditorMode === "create" || group.id !== activePortGroup.id),
    );
    if (duplicate) {
      setGroupEditorError(`已存在同名分组「${name}」`);
      return;
    }

    if (groupEditorMode === "create") {
      if (customPortGroups.length >= MAX_CUSTOM_PORT_GROUPS) {
        setGroupEditorError(`最多支持创建 ${MAX_CUSTOM_PORT_GROUPS} 个自定义分组`);
        return;
      }
      const created: PortGroup = {
        id: `pg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        name,
        ports: portsText,
      };
      const next = [...customPortGroups, created];
      setCustomPortGroups(next);
      saveCustomPortGroups(next);
      setSelectedPortGroupId(created.id);
      saveSelectedPortGroupId(created.id);
      setPortInput(created.ports);
    } else if (groupEditorMode === "edit" && !activePortGroup.builtin) {
      const next = customPortGroups.map(group =>
        group.id === activePortGroup.id ? { ...group, name, ports: portsText } : group,
      );
      setCustomPortGroups(next);
      saveCustomPortGroups(next);
      setPortInput(portsText);
    }
    setPortError("");
    setGroupEditorMode("closed");
    setGroupEditorError("");
  };

  const handleSyncActivePortGroup = () => {
    if (activePortGroup.builtin) return;
    const portsText = portInput.trim();
    const parsed = parsePorts(portsText);
    if (parsed.error) {
      setPortError(parsed.error);
      return;
    }
    const next = customPortGroups.map(group =>
      group.id === activePortGroup.id ? { ...group, ports: portsText } : group,
    );
    setCustomPortGroups(next);
    saveCustomPortGroups(next);
    setPortError("");
  };

  const handleDeleteActivePortGroup = () => {
    if (activePortGroup.builtin) return;
    const next = customPortGroups.filter(group => group.id !== activePortGroup.id);
    setCustomPortGroups(next);
    saveCustomPortGroups(next);
    setSelectedPortGroupId(DEFAULT_PORT_GROUP_ID);
    saveSelectedPortGroupId(DEFAULT_PORT_GROUP_ID);
    setPortInput(DEFAULT_PORTS);
    setGroupEditorMode("closed");
    setGroupEditorError("");
  };

  const portSummary = useMemo(() => {
    let open = 0;
    let closed = 0;
    let timeout = 0;
    let tunnelSuspected = false;
    let resolvedIp: string | null = null;
    for (const item of portResults) {
      if (item.status === "open") open += 1;
      else if (item.status === "timeout") timeout += 1;
      else closed += 1;
      if (item.tunnelSuspected) tunnelSuspected = true;
      if (!resolvedIp && item.resolvedIp) resolvedIp = item.resolvedIp;
    }
    return { open, closed, timeout, tunnelSuspected, resolvedIp };
  }, [portResults]);

  const showSgNotice = useCallback((message: string) => {
    setSgNotice(message);
    if (sgNoticeTimerRef.current !== null) window.clearTimeout(sgNoticeTimerRef.current);
    sgNoticeTimerRef.current = window.setTimeout(() => {
      setSgNotice(current => (current === message ? "" : current));
    }, 4500);
  }, []);

  const loadCloudInventory = useCallback(async () => {
    setCloudInventoryLoading(true);
    try {
      const [accounts, ecsAssets, swasAssets] = await Promise.all([
        accountsClient.list(),
        resourcesClient.listLocal({ resourceType: "ecs" }),
        resourcesClient.listLocal({ resourceType: "swas" }),
      ]);
      setCloudAccounts(accounts);
      setCloudServerAssets([...ecsAssets, ...swasAssets]);
      setCloudInventoryLoaded(true);
    } catch {
      // 忽略本地资产缓存读取异常，避免阻断正常端口扫描
    } finally {
      setCloudInventoryLoading(false);
    }
  }, []);

  useEffect(() => {
    if (mode !== "port" || cloudInventoryLoaded || cloudInventoryLoading) return;
    void loadCloudInventory();
  }, [mode, cloudInventoryLoaded, cloudInventoryLoading, loadCloudInventory]);

  const matchedCloudServers = useMemo<MatchedCloudServer[]>(() => {
    const candidateIps: string[] = [];
    if (portSummary.resolvedIp) candidateIps.push(portSummary.resolvedIp);
    if (activeScanHost && isIpAddress(activeScanHost)) candidateIps.push(activeScanHost);
    if (candidateIps.length === 0) return [];
    return matchCloudServersByIps(candidateIps, cloudAccounts, cloudServerAssets);
  }, [portSummary.resolvedIp, activeScanHost, cloudAccounts, cloudServerAssets]);

  const selectedCloudServer = useMemo<MatchedCloudServer | null>(() => {
    if (matchedCloudServers.length === 0) return null;
    return matchedCloudServers.find(item => item.key === selectedServerKey) ?? matchedCloudServers[0];
  }, [matchedCloudServers, selectedServerKey]);

  const loadSecuritySnapshot = useCallback(
    async (server: MatchedCloudServer | null, groupId?: string): Promise<SecuritySnapshot | null> => {
      const generation = sgGenerationRef.current + 1;
      sgGenerationRef.current = generation;
      if (!server || !server.adapter) {
        setSgSnapshot(null);
        setSgLoading(false);
        setSgError("");
        return null;
      }
      setSgLoading(true);
      setSgError("");
      try {
        const snapshot = await server.adapter.load(groupId);
        if (sgGenerationRef.current !== generation) return null;
        setSgSnapshot(snapshot);
        return snapshot;
      } catch (reason) {
        if (sgGenerationRef.current !== generation) return null;
        setSgError(platformErrorMessage(reason, "读取安全组规则失败"));
        return null;
      } finally {
        if (sgGenerationRef.current === generation) setSgLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (!selectedCloudServer) {
      sgGenerationRef.current += 1;
      setSgSnapshot(null);
      setSgLoading(false);
      setSgError("");
      setAllowDialogPorts(null);
      setFullSgManagerOpen(false);
      return;
    }
    setSelectedServerKey(selectedCloudServer.key);
    void loadSecuritySnapshot(selectedCloudServer);
  }, [selectedCloudServer, loadSecuritySnapshot]);

  const portSecurityMap = useMemo(() => {
    const map = new Map<number, PortSecurityStatus>();
    if (!sgSnapshot || !selectedCloudServer?.adapter) return map;
    const hasPriority = Boolean(
      selectedCloudServer.adapter.editPriority || selectedCloudServer.account.cloud_type === "tencent",
    );
    for (const item of portResults) {
      map.set(item.port, evaluatePortSecurity(sgSnapshot.rules, item.port, { hasPriority }));
    }
    return map;
  }, [sgSnapshot, selectedCloudServer, portResults]);

  const sgSummary = useMemo(() => {
    let allowed = 0;
    let restricted = 0;
    let blocked = 0;
    for (const status of portSecurityMap.values()) {
      if (status.kind === "allowed") allowed += 1;
      else if (status.kind === "restricted") restricted += 1;
      else blocked += 1;
    }
    return { allowed, restricted, blocked };
  }, [portSecurityMap]);

  const showSgColumn = Boolean(selectedCloudServer?.adapter);

  const filteredPortResults = useMemo(() => {
    if (portStatusFilter === "all") return portResults;
    if (portStatusFilter === "sg_allowed") {
      return portResults.filter(item => {
        const sg = portSecurityMap.get(item.port);
        return sg ? sg.kind === "allowed" || sg.kind === "restricted" : false;
      });
    }
    if (portStatusFilter === "sg_blocked") {
      return portResults.filter(item => {
        const sg = portSecurityMap.get(item.port);
        return sg ? sg.kind === "blocked" || sg.kind === "denied" || sg.kind === "conflict" : false;
      });
    }
    return portResults.filter(item => {
      if (portStatusFilter === "open") return item.status === "open";
      if (portStatusFilter === "timeout") return item.status === "timeout";
      return item.status !== "open" && item.status !== "timeout";
    });
  }, [portResults, portStatusFilter, portSecurityMap]);

  const reprobeScannedPorts = useCallback(
    async (host: string, ports: number[]) => {
      if (!host || ports.length === 0) return;
      setReprobingPorts(ports);
      try {
        const refreshed = await scanDevToolboxPorts({ host, ports });
        setPortResults(current => {
          if (current.length === 0) return current;
          const byPort = new Map(current.map(item => [item.port, item]));
          for (const item of refreshed) byPort.set(item.port, item);
          return [...byPort.values()].sort((a, b) => a.port - b.port);
        });
      } catch {
        // 复测失败不阻断已成功添加的安全组规则反馈
      } finally {
        setReprobingPorts([]);
      }
    },
    [],
  );

  const handleAllowRuleSuccess = useCallback(
    (payload: { addedRanges: string[]; reprobePorts: number[]; shouldReprobe: boolean; groupId: string }) => {
      setAllowDialogPorts(null);
      const addedText = payload.addedRanges.map(range => {
        const [start, end] = range.split("/");
        return end && end !== start ? `${start}-${end}` : start;
      }).join("、");
      showSgNotice(
        payload.shouldReprobe
          ? `安全组已放行端口 ${addedText}，正在刷新规则并复测…`
          : `安全组已放行端口 ${addedText}，正在刷新规则…`,
      );
      void (async () => {
        await new Promise(resolve => window.setTimeout(resolve, 1200));
        await loadSecuritySnapshot(selectedCloudServer, payload.groupId);
        if (payload.shouldReprobe && activeScanHost && payload.reprobePorts.length > 0) {
          await reprobeScannedPorts(activeScanHost, payload.reprobePorts);
          showSgNotice(`安全组已放行端口 ${addedText}，已完成规则刷新与端口复测`);
        } else {
          showSgNotice(`安全组已放行端口 ${addedText}`);
        }
      })();
    },
    [selectedCloudServer, activeScanHost, loadSecuritySnapshot, reprobeScannedPorts, showSgNotice],
  );

  const requestSgConfirm = useCallback((message: string) => {
    return new Promise<boolean>(resolve => {
      setSgConfirmState({ message, resolve });
    });
  }, []);

  async function handleLookupResolvedIp(ip: string) {
    if (!ip || (ipGeoState?.ip === ip && ipGeoState.loading)) return;
    setIpGeoState({ ip, loading: true, text: "", error: "" });
    try {
      const result = await ipLocationClient.query(ip);
      const loc = result?.location;
      const parts = [loc?.country, loc?.province, loc?.city, loc?.isp].filter(Boolean);
      const text = loc?.display || parts.join(" ") || (result?.found ? "已查询，暂无归属地详情" : "未查询到归属地");
      setIpGeoState(current => current && current.ip === ip ? { ip, loading: false, text, error: "" } : current);
    } catch (reason) {
      setIpGeoState(current => current && current.ip === ip ? { ip, loading: false, text: "", error: platformErrorMessage(reason, "归属地查询失败") } : current);
    }
  }

  function handlePortScan(event: FormEvent) {
    event.preventDefault();
    if (scanning) return;
    void runPortScan(portHost, portInput);
  }

  async function runPortScan(rawHost: string, rawPorts: string) {
    if (scanning) return;
    const host = extractHost(rawHost);
    const portsText = rawPorts.trim() || DEFAULT_PORTS;
    setPortHost(host);
    setPortInput(portsText);
    if (!host) {
      setPortError("请输入目标主机（IP 或域名）");
      return;
    }
    if (host.length > 253 || !HOST_PATTERN.test(host)) {
      setPortError("目标主机只能是 IP 或域名");
      return;
    }
    const parsed = parsePorts(portsText);
    if (parsed.error) {
      setPortError(parsed.error);
      return;
    }
    const generation = scanGenerationRef.current + 1;
    scanGenerationRef.current = generation;
    setActiveScanHost(host);
    setPortError("");
    setPortResults([]);
    setPortStatusFilter("all");
    setIpGeoState(null);
    setSgNotice("");
    setScanTotal(parsed.ports.length);
    setScanning(true);
    if (!cloudInventoryLoaded && !cloudInventoryLoading) {
      void loadCloudInventory();
    }
    const workers = Math.min(PORT_SCAN_CONCURRENCY, parsed.ports.length);
    setScanStatusText(`正在并行扫描（${workers} 并发）：0/${parsed.ports.length}...`);
    const collected: DevToolboxPortScanItem[] = [];
    let nextIndex = 0;
    let firstError: unknown = null;
    try {
      const runWorker = async () => {
        while (true) {
          if (scanGenerationRef.current !== generation || firstError !== null) return;
          const currentIndex = nextIndex;
          nextIndex += 1;
          if (currentIndex >= parsed.ports.length) return;
          const port = parsed.ports[currentIndex];
          try {
            const [item] = await scanDevToolboxPorts({ host, ports: [port] });
            if (scanGenerationRef.current !== generation) return;
            if (item) {
              collected.push(item);
              const snapshot = [...collected].sort((a, b) => a.port - b.port);
              setPortResults(snapshot);
              setScanStatusText(`正在并行扫描（${workers} 并发）：已完成 ${collected.length}/${parsed.ports.length}（最近：${port}）`);
            }
          } catch (reason) {
            if (firstError === null) firstError = reason;
            return;
          }
        }
      };
      await Promise.all(Array.from({ length: workers }, () => runWorker()));
      if (scanGenerationRef.current !== generation) return;
      if (firstError !== null) throw firstError;
      setScanStatusText(`扫描完成：共 ${collected.length} 个端口（${workers} 并发）`);
      const sorted = [...collected].sort((a, b) => a.port - b.port);
      const openPorts = sorted.filter(item => item.status === "open").map(item => item.port);
      const timeoutCount = sorted.filter(item => item.status === "timeout").length;
      const closedCount = sorted.length - openPorts.length - timeoutCount;
      const resolvedIp = sorted.find(item => item.resolvedIp)?.resolvedIp ?? null;
      const tunnelSuspected = sorted.some(item => item.tunnelSuspected);
      const historyEntry: PortHistoryEntry = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        host,
        ports: portsText,
        totalPorts: sorted.length,
        openCount: openPorts.length,
        closedCount,
        timeoutCount,
        openPorts,
        resolvedIp,
        tunnelSuspected,
        createdAt: Date.now(),
      };
      setPortHistory(prev => {
        const next = [historyEntry, ...prev.filter(item => item.host !== historyEntry.host)].slice(
          0,
          MAX_PORT_HISTORY,
        );
        savePortHistory(next);
        return next;
      });
    } catch (reason) {
      if (scanGenerationRef.current !== generation) return;
      setPortError(platformErrorMessage(reason, "端口扫描失败"));
      setScanStatusText(
        collected.length > 0
          ? `扫描中断：已完成 ${collected.length}/${parsed.ports.length} 个端口`
          : "",
      );
    } finally {
      if (scanGenerationRef.current === generation) setScanning(false);
    }
  }

  function removePortHistoryEntry(id: string) {
    setPortHistory(prev => {
      const next = prev.filter(item => item.id !== id);
      savePortHistory(next);
      return next;
    });
  }

  function clearPortHistory() {
    setPortHistory([]);
    savePortHistory([]);
  }

  function clearPortResults() {
    scanGenerationRef.current += 1;
    sgGenerationRef.current += 1;
    setScanning(false);
    setActiveScanHost("");
    setPortResults([]);
    setPortStatusFilter("all");
    setIpGeoState(null);
    setSgSnapshot(null);
    setSgError("");
    setSgNotice("");
    setAllowDialogPorts(null);
    setFullSgManagerOpen(false);
    setScanTotal(0);
    setPortError("");
    setScanStatusText("");
  }

  function handleOpenBaotaPing() {
    const domain = extractDomain(parsedDomainInput.trim() ? parsedDomainInput : domainInput);
    if (!domain || !DOMAIN_PATTERN.test(domain)) {
      setDomainError("请先输入有效的域名后再打开宝塔检测");
      return;
    }
    const url = `https://t.bt.cn/ping/${encodeURIComponent(domain)}.html`;
    setDomainError("");
    if (runningInTauri) {
      void ipLocationClient
        .openExternal(url)
        .catch(() => openUrl(url))
        .catch((error) => {
          setDomainError(error instanceof Error ? error.message : "无法打开系统浏览器");
        });
    } else {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  }

  function handleDomainRawChange(nextRaw: string) {
    setDomainInput(nextRaw);
    setParsedDomainInput(extractDomain(nextRaw));
  }

  async function runEgressProbe() {
    if (egressLoading) return;
    setEgressLoading(true);
    setEgressError("");
    try {
      const report = await ipLocationClient.probeEgress();
      setEgressReport(report);
    } catch (reason) {
      setEgressError(platformErrorMessage(reason, "出口 IP 检测失败"));
    } finally {
      setEgressLoading(false);
    }
  }

  async function runTlsCertCheck(domain: string, port: number, generation: number) {
    setTlsCertRequested(true);
    setTlsCertLoading(true);
    setTlsCert(null);
    setTlsCertError("");
    try {
      const report = await checkDevToolboxTlsCert({ domain, port });
      if (tlsGenerationRef.current !== generation) return;
      setTlsCert(report);
    } catch (reason) {
      if (tlsGenerationRef.current !== generation) return;
      setTlsCertError(platformErrorMessage(reason, "SSL 证书检测失败"));
    } finally {
      if (tlsGenerationRef.current === generation) setTlsCertLoading(false);
    }
  }

  function startDomainDetect(event: FormEvent) {
    event.preventDefault();
    if (detecting) return;
    runDomainDetect(domainInput, parsedDomainInput);
  }

  function runDomainDetect(rawInput: string, overrideDomain?: string) {
    if (detecting) return;
    const domain = extractDomain(overrideDomain?.trim() ? overrideDomain : rawInput);
    setDomainInput(rawInput);
    setParsedDomainInput(domain);
    if (!domain) {
      setDomainError("请输入域名，例如 baidu.com");
      return;
    }
    if (!DOMAIN_PATTERN.test(domain)) {
      setDomainError("请输入有效的域名，例如 baidu.com");
      return;
    }

    const httpsTarget = parseHttpsTarget(rawInput);
    const tlsGen = tlsGenerationRef.current + 1;
    tlsGenerationRef.current = tlsGen;
    if (httpsTarget.isHttps) {
      void runTlsCertCheck(domain, httpsTarget.port, tlsGen);
    } else {
      setTlsCertRequested(false);
      setTlsCertLoading(false);
      setTlsCert(null);
      setTlsCertError("");
    }

    closeDomainSocket();
    const generation = domainGenerationRef.current + 1;
    domainGenerationRef.current = generation;
    ownershipGenerationRef.current += 1;
    domainFinishedRef.current = false;
    setDetectedDomain(domain);
    setOwnership(null);
    setOwnershipError("");
    setOwnershipLoading(false);
    setDomainError("");
    setDnsIpGeoMap({});
    setDetecting(true);
    setDomainProgress({ percent: 10, text: "正在连接检测服务..." });
    setDomainResult(emptyDomainState(true));

    let socket: WebSocket;
    try {
      socket = new WebSocket(ALIYUN_DETECT_WS_URL);
    } catch {
      setDetecting(false);
      setDomainError("无法初始化域名检测连接，请稍后重试");
      return;
    }
    wsRef.current = socket;
    domainTimerRef.current = window.setTimeout(() => {
      if (domainGenerationRef.current !== generation || domainFinishedRef.current) return;
      closeDomainSocket();
      setDetecting(false);
      setDomainError("域名检测超时，请检查网络后重试");
    }, DOMAIN_DETECT_TIMEOUT_MS);

    socket.onopen = () => {
      if (domainGenerationRef.current !== generation) return;
      setDomainProgress({ percent: 30, text: "已连接，发送检测请求..." });
      socket.send(JSON.stringify({ type: "search", data: domain }));
    };
    socket.onmessage = event => {
      if (domainGenerationRef.current !== generation) return;
      let message: unknown;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (!message || typeof message !== "object") return;
      const parsed = message as Record<string, unknown>;
      const action = typeof parsed.action === "string" ? parsed.action : "";
      if (action === "DOMAIN_VALID" && Number(parsed.code) !== 200) {
        setDomainError("域名格式无效或无法检测，请检查后重试");
      }
      setDomainResult(prev => applyDomainMessage(prev, parsed));
      const step = DOMAIN_PROGRESS_STEPS[action];
      if (step) setDomainProgress(step);
      if (action === "CLOSE") {
        domainFinishedRef.current = true;
        setDomainResult(prev => ({ ...prev, finished: true }));
        setDetecting(false);
        setDomainProgress({ percent: 100, text: "检测完成" });
        closeDomainSocket();
      }
    };
    socket.onerror = () => {
      if (domainGenerationRef.current !== generation || domainFinishedRef.current) return;
      setDomainError("连接域名检测服务失败，请检查网络后重试");
    };
    socket.onclose = () => {
      if (domainGenerationRef.current !== generation) return;
      if (domainTimerRef.current !== null) {
        window.clearTimeout(domainTimerRef.current);
        domainTimerRef.current = null;
      }
      if (!domainFinishedRef.current) {
        setDetecting(false);
        setDomainError(prev => prev || "检测连接已断开，请重试");
      }
      wsRef.current = null;
    };
  }

  function removeDomainHistoryEntry(id: string) {
    setDomainHistory(prev => {
      const next = prev.filter(item => item.id !== id);
      saveDomainHistory(next);
      return next;
    });
  }

  function clearDomainHistory() {
    setDomainHistory([]);
    saveDomainHistory([]);
  }

  const renderReceived = (received: boolean, content: ReactNode) => {
    if (received) return content;
    return <span className="dev-toolbox-site-pending">{detecting ? "检测中…" : "-"}</span>;
  };

  async function handleLookupDnsIp(rawIp: string) {
    const ip = rawIp.trim();
    if (!ip || dnsIpGeoMap[ip]?.loading) return;
    setDnsIpGeoMap(current => ({ ...current, [ip]: { loading: true, text: "", error: "" } }));
    try {
      const result = await ipLocationClient.query(ip);
      const loc = result?.location;
      const parts = [loc?.country, loc?.province, loc?.city, loc?.isp].filter(Boolean);
      const text = loc?.display || parts.join(" ") || (result?.found ? "已查询，暂无详情" : "未查询到");
      setDnsIpGeoMap(current => ({ ...current, [ip]: { loading: false, text, error: "" } }));
    } catch (reason) {
      setDnsIpGeoMap(current => ({ ...current, [ip]: { loading: false, text: "", error: platformErrorMessage(reason, "查询失败") } }));
    }
  }

  const renderDnsRecords = (records: DnsRecord[], received: boolean, groupKey: string) => {
    if (!received) return renderReceived(false, null);
    if (records.length === 0) return "-";
    return (
      <div className="dev-toolbox-site-dns-list">
        {records.map((record, index) => {
          const isIpRecord = ["A", "AAAA"].includes((record.type || "").toUpperCase());
          return (
          <div key={`${record.type}-${index}`} className="dev-toolbox-site-dns-item">
            <strong>{record.type || "记录"}</strong>
            {record.value.length > 0 ? (
              <span className="dev-toolbox-site-dns-values">
                {record.value.map((val, valIdx) => {
                  const geo = isIpRecord ? dnsIpGeoMap[val.trim()] : undefined;
                  return (
                  <span key={`${val}-${valIdx}`} className="dev-toolbox-site-inline-copy">
                    <span className="is-mono">{val}</span>
                    {renderCopyButton(`${groupKey}-${index}-${valIdx}`, val, `复制 ${record.type || "DNS"} 记录`)}
                    {isIpRecord ? (
                      <button
                        type="button"
                        className={`dev-toolbox-site-copy-btn${geo?.text ? " is-geo" : geo?.error ? " is-geo-error" : ""}`}
                        title={`查询 ${val} 的 IP 归属地`}
                        disabled={geo?.loading}
                        onClick={() => void handleLookupDnsIp(val)}
                      >
                        {geo?.loading ? <Loader2 size={11} className="dev-toolbox-site-spin" aria-hidden="true" /> : <Globe size={11} aria-hidden="true" />}
                        <span>{geo?.loading ? "查询中" : geo?.text ? geo.text : geo?.error ? geo.error : "归属地"}</span>
                      </button>
                    ) : null}
                  </span>
                  );
                })}
              </span>
            ) : (
              <span>-</span>
            )}
          </div>
          );
        })}
      </div>
    );
  };

  const domainSummary = [
    {
      label: "域名状态",
      value: renderReceived(
        domainResult.flags.status,
        domainResult.statuses.length === 0 ? (
          <span className="dev-toolbox-site-pill is-ok">
            <CheckCircle2 size={12} aria-hidden="true" />
            域名状态正常
          </span>
        ) : (
          <span className="dev-toolbox-site-tags">
            {domainResult.statuses.map(status => (
              <span key={status} className="dev-toolbox-site-pill is-warn">
                {status}
              </span>
            ))}
          </span>
        ),
      ),
    },
    {
      label: "DNS 解析",
      value: renderReceived(
        domainResult.flags.recursiveStatus,
        domainResult.recursiveOk ? (
          <span className="dev-toolbox-site-pill is-ok">
            <CheckCircle2 size={12} aria-hidden="true" />
            域名递归解析正常
          </span>
        ) : (
          <span className="dev-toolbox-site-pill is-bad">异常</span>
        ),
      ),
    },
    {
      label: "网站状态",
      value: renderReceived(
        domainResult.flags.website,
        domainResult.httpTimeout ? (
          <span className="dev-toolbox-site-pill is-warn">HTTP 请求超时</span>
        ) : domainResult.httpCode !== null ? (
          <span className="dev-toolbox-site-pill is-ok">
            <CheckCircle2 size={12} aria-hidden="true" />
            HTTP {domainResult.httpCode}
          </span>
        ) : (
          "-"
        ),
      ),
    },
    {
      label: "有效期",
      value: renderReceived(
        domainResult.flags.expired,
        domainResult.expired === false ? (
          <span className="dev-toolbox-site-pill is-ok">
            <CheckCircle2 size={12} aria-hidden="true" />
            域名在有效期内
          </span>
        ) : (
          <span className="dev-toolbox-site-pill is-bad">域名已过期</span>
        ),
      ),
    },
  ];

  return (
    <div className="dev-toolbox-panel dev-toolbox-site-panel">
      <div className="dev-toolbox-segmented" role="tablist" aria-label="网站检测功能切换">
        <button
          type="button"
          role="tab"
          aria-selected={mode === "port"}
          className={mode === "port" ? "is-active" : ""}
          onClick={() => setMode("port")}
        >
          <Radar size={14} aria-hidden="true" />
          <span>端口扫描</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "domain"}
          className={mode === "domain" ? "is-active" : ""}
          onClick={() => setMode("domain")}
        >
          <Globe size={14} aria-hidden="true" />
          <span>阿里云域名检测</span>
        </button>
      </div>

      {mode === "port" ? (
        <>
          <p className="dev-toolbox-site-tip">
            <ShieldAlert size={14} aria-hidden="true" />
            <span>请仅扫描你拥有或明确获准测试的主机。扫描由本机直接发起 TCP 连接，结果仅供排查参考。</span>
          </p>
          <div className="dev-toolbox-site-groups">
            <div className="dev-toolbox-site-groups-head">
              <span className="dev-toolbox-site-groups-label">
                <Layers size={13} aria-hidden="true" />
                <span>端口分组</span>
              </span>
              <div className="dev-toolbox-site-groups-chips" role="group" aria-label="端口分组列表">
                {allPortGroups.map(group => (
                  <button
                    key={group.id}
                    type="button"
                    className={`dev-toolbox-site-group-chip ${
                      group.id === activePortGroup.id ? "is-active" : ""
                    }`}
                    onClick={() => selectPortGroup(group)}
                    disabled={scanning}
                    title={group.ports}
                  >
                    {group.name}
                  </button>
                ))}
              </div>
              <div className="dev-toolbox-site-groups-actions">
                {isPortInputModified ? (
                  <button
                    type="button"
                    className="dev-toolbox-link-btn"
                    onClick={handleSyncActivePortGroup}
                    disabled={scanning}
                    title="将当前端口列表保存到选中的分组"
                  >
                    <Save size={13} aria-hidden="true" />
                    <span>更新到当前组</span>
                  </button>
                ) : null}
                <button
                  type="button"
                  className="dev-toolbox-link-btn"
                  onClick={openCreatePortGroup}
                  disabled={scanning}
                >
                  <Plus size={13} aria-hidden="true" />
                  <span>新建分组</span>
                </button>
                {!activePortGroup.builtin ? (
                  <>
                    <button
                      type="button"
                      className="dev-toolbox-link-btn"
                      onClick={openEditPortGroup}
                      disabled={scanning}
                    >
                      <Pencil size={13} aria-hidden="true" />
                      <span>编辑</span>
                    </button>
                    <button
                      type="button"
                      className="dev-toolbox-link-btn is-danger"
                      onClick={handleDeleteActivePortGroup}
                      disabled={scanning}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                      <span>删除</span>
                    </button>
                  </>
                ) : null}
              </div>
            </div>
            {groupEditorMode !== "closed" ? (
              <div className="dev-toolbox-site-group-editor">
                <div className="dev-toolbox-site-group-editor-row">
                  <label className="dev-toolbox-form-field">
                    <span>{groupEditorMode === "create" ? "新分组名称" : "分组名称"}</span>
                    <input
                      value={groupDraftName}
                      onChange={event => {
                        setGroupDraftName(event.target.value);
                        if (groupEditorError) setGroupEditorError("");
                      }}
                      placeholder="例如：Web 常用 / 数据库 / 运维管理"
                      maxLength={32}
                      autoComplete="off"
                    />
                  </label>
                  <label className="dev-toolbox-form-field">
                    <span>分组端口列表（逗号分隔，支持 8000-8010）</span>
                    <input
                      value={groupDraftPorts}
                      onChange={event => {
                        setGroupDraftPorts(event.target.value);
                        if (groupEditorError) setGroupEditorError("");
                      }}
                      placeholder="80,443,8080"
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </label>
                  <div className="dev-toolbox-site-form-actions">
                    <button
                      type="button"
                      className="dev-toolbox-btn is-primary"
                      onClick={handleSavePortGroup}
                    >
                      <Check size={14} aria-hidden="true" />
                      <span>保存分组</span>
                    </button>
                    <button
                      type="button"
                      className="dev-toolbox-btn"
                      onClick={closePortGroupEditor}
                    >
                      <X size={14} aria-hidden="true" />
                      <span>取消</span>
                    </button>
                  </div>
                </div>
                {groupEditorError ? (
                  <p className="dev-toolbox-error" role="alert">
                    {groupEditorError}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
          <form className="dev-toolbox-site-form" onSubmit={handlePortScan}>
            <div className="dev-toolbox-site-form-row">
              <label className="dev-toolbox-form-field">
                <span>目标主机（IP 或域名）</span>
                <input
                  value={portHost}
                  onChange={event => setPortHost(event.target.value)}
                  placeholder="example.com"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <label className="dev-toolbox-form-field">
                <span>端口列表（逗号分隔，支持 8000-8010）</span>
                <input
                  value={portInput}
                  onChange={event => setPortInput(event.target.value)}
                  placeholder="80,443,8080"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <div className="dev-toolbox-site-form-actions">
                <button type="submit" className="dev-toolbox-btn is-primary" disabled={scanning}>
                  {scanning ? (
                    <Loader2 size={14} className="dev-toolbox-site-spin" aria-hidden="true" />
                  ) : (
                    <Play size={14} aria-hidden="true" />
                  )}
                  <span>{scanning ? "扫描中..." : "开始扫描"}</span>
                </button>
                <button
                  type="button"
                  className="dev-toolbox-btn"
                  onClick={clearPortResults}
                  disabled={scanning || (portResults.length === 0 && !portError && !scanStatusText)}
                >
                  <Trash2 size={14} aria-hidden="true" />
                  <span>清空结果</span>
                </button>
              </div>
            </div>
          </form>
          {portError ? (
            <p className="dev-toolbox-error" role="alert">
              {portError}
            </p>
          ) : null}

          {scanning || portResults.length > 0 ? (
            <div className="dev-toolbox-site-progress">
              <div
                className="dev-toolbox-site-progress-track"
                role="progressbar"
                aria-label="端口扫描进度"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={
                  scanTotal > 0
                    ? Math.min(100, Math.round((portResults.length / scanTotal) * 100))
                    : 100
                }
              >
                <span
                  style={{
                    width: `${
                      scanTotal > 0
                        ? Math.min(100, Math.round((portResults.length / scanTotal) * 100))
                        : 100
                    }%`,
                  }}
                />
              </div>
              <span className="dev-toolbox-site-progress-text">{scanStatusText}</span>
            </div>
          ) : null}

          {portResults.length > 0 ? (
            <div className="dev-toolbox-site-results">
              {portSummary.tunnelSuspected ? (
                <div className="dev-toolbox-site-tunnel-alert" role="status">
                  <AlertTriangle size={15} aria-hidden="true" />
                  <span>
                    检测到本机可能开启了 <strong>TUN / 虚拟网卡透明代理</strong> 或 <strong>Fake-IP</strong>
                    {portSummary.resolvedIp ? `（解析地址：${portSummary.resolvedIp}）` : ""}
                    ：出站 TCP 握手被代理接管直接返回成功，以下“代理接管”结果<strong>不代表目标服务器真实开放</strong>。请临时关闭代理客户端的 TUN 模式后重试。
                  </span>
                </div>
              ) : null}
              <div className="dev-toolbox-site-result-head">
                <strong>扫描结果</strong>
                <div className="dev-toolbox-site-counts">
                  {portSummary.resolvedIp ? (
                    <span className="dev-toolbox-site-inline-copy">
                      <button
                        type="button"
                        className={`dev-toolbox-site-pill is-info is-mono is-clickable${ipGeoState?.ip === portSummary.resolvedIp && ipGeoState.text ? " is-active" : ""}`}
                        title="点击查询 IP 归属地"
                        onClick={() => void handleLookupResolvedIp(portSummary.resolvedIp!)}
                      >
                        {ipGeoState?.ip === portSummary.resolvedIp && ipGeoState.loading ? (
                          <Loader2 size={11} className="dev-toolbox-site-spin" aria-hidden="true" />
                        ) : (
                          <Globe size={11} aria-hidden="true" />
                        )}
                        <span>IP {portSummary.resolvedIp}</span>
                        {ipGeoState?.ip === portSummary.resolvedIp && ipGeoState.text ? (
                          <span className="dev-toolbox-site-ip-geo">· {ipGeoState.text}</span>
                        ) : ipGeoState?.ip === portSummary.resolvedIp && ipGeoState.error ? (
                          <span className="dev-toolbox-site-ip-geo is-error">· {ipGeoState.error}</span>
                        ) : null}
                      </button>
                      {renderCopyButton("port-resolved-ip", portSummary.resolvedIp, "复制解析 IP")}
                    </span>
                  ) : null}
                  {portSummary.tunnelSuspected ? (
                    <button
                      type="button"
                      aria-pressed={portStatusFilter === "open"}
                      className={`dev-toolbox-site-pill is-warn is-clickable${portStatusFilter === "open" ? " is-active" : ""}`}
                      title="点击筛选代理接管端口"
                      onClick={() => setPortStatusFilter(current => current === "open" ? "all" : "open")}
                    >
                      代理接管 {portSummary.open}
                    </button>
                  ) : (
                    <button
                      type="button"
                      aria-pressed={portStatusFilter === "open"}
                      className={`dev-toolbox-site-pill is-ok is-clickable${portStatusFilter === "open" ? " is-active" : ""}`}
                      title="点击筛选开放端口"
                      onClick={() => setPortStatusFilter(current => current === "open" ? "all" : "open")}
                    >
                      开放 {portSummary.open}
                    </button>
                  )}
                  <button
                    type="button"
                    aria-pressed={portStatusFilter === "closed"}
                    className={`dev-toolbox-site-pill is-bad is-clickable${portStatusFilter === "closed" ? " is-active" : ""}`}
                    title="点击筛选关闭端口"
                    onClick={() => setPortStatusFilter(current => current === "closed" ? "all" : "closed")}
                  >
                    关闭 {portSummary.closed}
                  </button>
                  {portSummary.timeout > 0 ? (
                    <button
                      type="button"
                      aria-pressed={portStatusFilter === "timeout"}
                      className={`dev-toolbox-site-pill is-warn is-clickable${portStatusFilter === "timeout" ? " is-active" : ""}`}
                      title="点击筛选超时端口"
                      onClick={() => setPortStatusFilter(current => current === "timeout" ? "all" : "timeout")}
                    >
                      超时 {portSummary.timeout}
                    </button>
                  ) : null}
                  {!selectedCloudServer && cloudInventoryLoaded && (portSummary.resolvedIp || isIpAddress(activeScanHost)) ? (
                    <span
                      className="dev-toolbox-site-pill is-info"
                      title="未在本地云账号服务器资产（ECS/轻量）中匹配到该 IP；可在「资产管理」同步云端服务器后自动联动安全组检测"
                    >
                      <Server size={11} aria-hidden="true" />
                      未匹配云资产
                    </span>
                  ) : null}
                </div>
              </div>
              {selectedCloudServer ? (
                <div className="dev-toolbox-site-sg-bar" role="region" aria-label="云服务器安全组联动">
                  <div className="dev-toolbox-site-sg-server">
                    <span className="dev-toolbox-site-sg-icon" aria-hidden="true">
                      <Shield size={14} />
                    </span>
                    <div className="dev-toolbox-site-sg-identity">
                      <div className="dev-toolbox-site-sg-title-row">
                        <span className="dev-toolbox-site-pill is-info">{selectedCloudServer.providerLabel}</span>
                        <strong>{selectedCloudServer.instanceName}</strong>
                        <span className="dev-toolbox-site-sg-meta">
                          {selectedCloudServer.account.account_name}
                          {selectedCloudServer.regionId ? ` · ${selectedCloudServer.regionId}` : ""}
                          {` · ${selectedCloudServer.matchedIp}${selectedCloudServer.isPrivateMatch ? " (内网)" : ""}`}
                        </span>
                      </div>
                      {matchedCloudServers.length > 1 ? (
                        <label className="dev-toolbox-site-sg-select">
                          <span>匹配实例</span>
                          <select
                            value={selectedCloudServer.key}
                            onChange={event => setSelectedServerKey(event.target.value)}
                          >
                            {matchedCloudServers.map(item => (
                              <option key={item.key} value={item.key}>
                                {item.providerLabel} / {item.account.account_name} / {item.instanceName} ({item.matchedIp})
                              </option>
                            ))}
                          </select>
                        </label>
                      ) : null}
                    </div>
                  </div>
                  {selectedCloudServer.adapter ? (
                    <div className="dev-toolbox-site-sg-controls">
                      {sgSnapshot && sgSnapshot.groups.length > 1 ? (
                        <label className="dev-toolbox-site-sg-select">
                          <span>安全组</span>
                          <select
                            value={sgSnapshot.selected}
                            disabled={sgLoading}
                            onChange={event => void loadSecuritySnapshot(selectedCloudServer, event.target.value)}
                          >
                            {sgSnapshot.groups.map(group => (
                              <option key={group.id} value={group.id}>
                                {group.name === group.id ? group.id : `${group.name} (${group.id})`}
                              </option>
                            ))}
                          </select>
                        </label>
                      ) : sgSnapshot?.groups[0] ? (
                        <span className="dev-toolbox-site-sg-group-name" title={sgSnapshot.groups[0].id}>
                          安全组：{sgSnapshot.groups[0].name}
                        </span>
                      ) : null}

                      {sgLoading ? (
                        <span className="dev-toolbox-site-pill is-info">
                          <Loader2 size={11} className="dev-toolbox-site-spin" aria-hidden="true" />
                          读取安全组规则中…
                        </span>
                      ) : sgSnapshot ? (
                        <>
                          <button
                            type="button"
                            aria-pressed={portStatusFilter === "sg_allowed"}
                            className={`dev-toolbox-site-pill is-ok is-clickable${portStatusFilter === "sg_allowed" ? " is-active" : ""}`}
                            title="点击筛选安全组已放行的端口"
                            onClick={() => setPortStatusFilter(current => current === "sg_allowed" ? "all" : "sg_allowed")}
                          >
                            已放行 {sgSummary.allowed}
                          </button>
                          {sgSummary.restricted > 0 ? (
                            <span className="dev-toolbox-site-pill is-warn">限定放行 {sgSummary.restricted}</span>
                          ) : null}
                          <button
                            type="button"
                            aria-pressed={portStatusFilter === "sg_blocked"}
                            className={`dev-toolbox-site-pill is-bad is-clickable${portStatusFilter === "sg_blocked" ? " is-active" : ""}`}
                            title="点击筛选安全组未放行的端口"
                            onClick={() => setPortStatusFilter(current => current === "sg_blocked" ? "all" : "sg_blocked")}
                          >
                            未放行 {sgSummary.blocked}
                          </button>
                        </>
                      ) : null}

                      <div className="dev-toolbox-site-sg-actions">
                        <button
                          type="button"
                          className="dev-toolbox-link-btn"
                          disabled={sgLoading}
                          onClick={() => void loadSecuritySnapshot(selectedCloudServer, sgSnapshot?.selected)}
                          title="重新拉取云端安全组规则"
                        >
                          <RefreshCw size={12} className={sgLoading ? "dev-toolbox-site-spin" : undefined} aria-hidden="true" />
                          <span>刷新规则</span>
                        </button>
                        {sgSnapshot && (!selectedCloudServer.adapter.canCreate || selectedCloudServer.adapter.canCreate(sgSnapshot)) ? (
                          <button
                            type="button"
                            className="dev-toolbox-link-btn"
                            disabled={sgLoading}
                            onClick={() => {
                              const blockedPorts = portResults
                                .filter(item => {
                                  const status = portSecurityMap.get(item.port);
                                  return status && (status.kind === "blocked" || status.kind === "denied");
                                })
                                .slice(0, 10)
                                .map(item => String(item.port))
                                .join(",");
                              setAllowDialogPorts(blockedPorts || String(portResults[0]?.port ?? 80));
                            }}
                            title="手动添加安全组放行规则"
                          >
                            <ShieldPlus size={12} aria-hidden="true" />
                            <span>添加规则</span>
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="dev-toolbox-link-btn"
                          onClick={() => setFullSgManagerOpen(true)}
                          title="打开完整的安全组规则管理弹层"
                        >
                          <Shield size={12} aria-hidden="true" />
                          <span>管理全部规则</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <span className="dev-toolbox-site-sg-unsupported">
                      当前云厂商（{selectedCloudServer.providerLabel}）暂未接入安全组接口，请登录云控制台检查放行规则。
                    </span>
                  )}
                  {sgError ? (
                    <p className="dev-toolbox-site-sg-error" role="alert">
                      {sgError}
                    </p>
                  ) : null}
                  {sgNotice ? (
                    <p className="dev-toolbox-site-sg-notice" role="status">
                      <CheckCircle2 size={13} aria-hidden="true" />
                      <span>{sgNotice}</span>
                    </p>
                  ) : null}
                </div>
              ) : null}
              <div className="dev-toolbox-table-wrap dev-toolbox-site-table-wrap">
                <table className={`dev-toolbox-table dev-toolbox-site-port-table${showSgColumn ? " has-sg-col" : ""}`}>
                  <thead>
                    <tr>
                      <th className="col-port">端口</th>
                      <th className="col-status">探测状态</th>
                      {showSgColumn ? <th className="col-sg-status">安全组</th> : null}
                      {showSgColumn ? <th className="col-sg-rules">命中规则 / 说明</th> : <th className="col-service">常见服务</th>}
                      <th className="col-latency">响应时间</th>
                      {showSgColumn ? <th className="col-sg-ops">操作</th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {filteredPortResults.length > 0 ? filteredPortResults.map(item => {
                      const sgStatus = showSgColumn ? portSecurityMap.get(item.port) : undefined;
                      const serviceName = commonPortService(item.port);
                      const isReprobing = reprobingPorts.includes(item.port);
                      const canAddRule = Boolean(
                        selectedCloudServer?.adapter &&
                          sgSnapshot &&
                          (!selectedCloudServer.adapter.canCreate || selectedCloudServer.adapter.canCreate(sgSnapshot)),
                      );
                      const visibleRules = sgStatus ? sgStatus.ruleSummaries.slice(0, 2) : [];
                      const extraRulesCount = sgStatus ? Math.max(0, sgStatus.ruleSummaries.length - visibleRules.length) : 0;
                      return (
                      <tr key={item.port}>
                        <td className="col-port">
                          <div className="dev-toolbox-site-port-cell">
                            <span className="is-mono dev-toolbox-site-port-num">{item.port}</span>
                            {showSgColumn && serviceName ? (
                              <span className="dev-toolbox-site-port-service">{serviceName}</span>
                            ) : null}
                          </div>
                        </td>
                        <td className="col-status">
                          {isReprobing ? (
                            <span className="dev-toolbox-site-pill is-info">
                              <Loader2 size={11} className="dev-toolbox-site-spin" aria-hidden="true" />
                              复测中…
                            </span>
                          ) : item.status === "open" && item.tunnelSuspected ? (
                            <span
                              className="dev-toolbox-site-pill is-warn"
                              title={item.detail ?? "疑似本机 TUN/透明代理接管"}
                            >
                              <AlertTriangle size={12} aria-hidden="true" />
                              代理接管 (假开放)
                            </span>
                          ) : item.status === "open" ? (
                            <span className="dev-toolbox-site-pill is-ok">
                              <CheckCircle2 size={12} aria-hidden="true" />
                              开放
                            </span>
                          ) : item.status === "timeout" ? (
                            <span className="dev-toolbox-site-pill is-warn">
                              <AlertTriangle size={12} aria-hidden="true" />
                              超时
                            </span>
                          ) : (
                            <span className="dev-toolbox-site-pill is-bad">
                              <XCircle size={12} aria-hidden="true" />
                              关闭
                            </span>
                          )}
                        </td>
                        {showSgColumn ? (
                          <td className="col-sg-status">
                            {sgLoading && !sgSnapshot ? (
                              <span className="dev-toolbox-site-pill is-info">
                                <Loader2 size={11} className="dev-toolbox-site-spin" aria-hidden="true" />
                                检测中…
                              </span>
                            ) : sgStatus ? (
                              sgStatus.kind === "allowed" ? (
                                <span className="dev-toolbox-site-pill is-ok" title={sgStatus.detail}>
                                  <ShieldCheck size={12} aria-hidden="true" />
                                  {sgStatus.summary}
                                </span>
                              ) : sgStatus.kind === "restricted" ? (
                                <span className="dev-toolbox-site-pill is-warn" title={sgStatus.detail}>
                                  <Shield size={12} aria-hidden="true" />
                                  {sgStatus.summary}
                                </span>
                              ) : sgStatus.kind === "conflict" ? (
                                <span className="dev-toolbox-site-pill is-warn" title={sgStatus.detail}>
                                  <AlertTriangle size={12} aria-hidden="true" />
                                  {sgStatus.summary}
                                </span>
                              ) : (
                                <span className="dev-toolbox-site-pill is-bad" title={sgStatus.detail}>
                                  <ShieldX size={12} aria-hidden="true" />
                                  {sgStatus.summary}
                                </span>
                              )
                            ) : (
                              <span className="dev-toolbox-site-sg-muted">-</span>
                            )}
                          </td>
                        ) : null}
                        {showSgColumn ? (
                          <td className="col-sg-rules">
                            {sgLoading && !sgSnapshot ? (
                              <span className="dev-toolbox-site-sg-muted">正在读取安全组入方向规则…</span>
                            ) : sgStatus && visibleRules.length > 0 ? (
                              <div className="dev-toolbox-site-sg-rule-list" title={sgStatus.detail}>
                                {visibleRules.map(rule => (
                                  <span
                                    key={rule.key}
                                    className={`dev-toolbox-site-sg-rule-item${rule.policy === "drop" ? " is-drop" : ""}`}
                                  >
                                    <code className="dev-toolbox-site-sg-rule-proto">
                                      {rule.policy === "drop" ? "拒绝 " : ""}
                                      {rule.protocol} {rule.ports}
                                    </code>
                                    <code className="dev-toolbox-site-sg-rule-source">{rule.source}</code>
                                    {rule.description ? (
                                      <span className="dev-toolbox-site-sg-rule-desc">{rule.description}</span>
                                    ) : null}
                                  </span>
                                ))}
                                {extraRulesCount > 0 ? (
                                  <span className="dev-toolbox-site-sg-rule-more">+{extraRulesCount} 条</span>
                                ) : null}
                              </div>
                            ) : sgStatus ? (
                              <span className="dev-toolbox-site-sg-muted">当前安全组无入方向放行规则</span>
                            ) : (
                              <span className="dev-toolbox-site-sg-muted">-</span>
                            )}
                          </td>
                        ) : (
                          <td className="col-service">
                            <span className="dev-toolbox-site-sg-muted">{serviceName || "-"}</span>
                          </td>
                        )}
                        <td className="col-latency is-mono">
                          {item.responseTimeMs !== null ? `${item.responseTimeMs} ms` : "-"}
                        </td>
                        {showSgColumn ? (
                          <td className="col-sg-ops">
                            {sgStatus && sgStatus.kind !== "allowed" && canAddRule ? (
                              <button
                                type="button"
                                className="dev-toolbox-site-sg-action"
                                title={`在安全组中放行 TCP ${item.port}`}
                                onClick={() => setAllowDialogPorts(String(item.port))}
                              >
                                <ShieldPlus size={12} aria-hidden="true" />
                                <span>{sgStatus.kind === "restricted" ? "补充放行" : "放行"}</span>
                              </button>
                            ) : sgStatus?.kind === "allowed" ? (
                              <span className="dev-toolbox-site-sg-muted">已覆盖</span>
                            ) : (
                              <span className="dev-toolbox-site-sg-muted">-</span>
                            )}
                          </td>
                        ) : null}
                      </tr>
                      );
                    }) : (
                      <tr>
                        <td colSpan={showSgColumn ? 6 : 4} className="dev-toolbox-site-filter-empty">
                          <span>当前筛选条件下没有端口结果</span>
                          <button type="button" className="dev-toolbox-link-btn" onClick={() => setPortStatusFilter("all")}>显示全部</button>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          ) : !scanning && !portError && !scanStatusText ? (
            <p className="dev-toolbox-site-empty">
              输入目标主机与端口后点击「开始扫描」，将在本机直接发起 TCP 连接检测。
            </p>
          ) : null}

          <section className="dev-toolbox-site-history">
            <div className="dev-toolbox-io-head">
              <span className="dev-toolbox-site-history-heading">
                <History size={14} aria-hidden="true" />
                <span>检测历史（{portHistory.length}）</span>
              </span>
              {portHistory.length > 0 ? (
                <button type="button" className="dev-toolbox-link-btn" onClick={clearPortHistory}>
                  <Trash2 size={13} aria-hidden="true" />
                  <span>清空历史</span>
                </button>
              ) : null}
            </div>
            {portHistory.length === 0 ? (
              <div className="dev-toolbox-site-history-empty">
                暂无检测历史，端口扫描完成后会自动记录最近 {MAX_PORT_HISTORY} 条结果
              </div>
            ) : (
              <div className="dev-toolbox-table-wrap dev-toolbox-site-history-list">
                <table className="dev-toolbox-table">
                  <thead>
                    <tr>
                      <th className="is-time">时间</th>
                      <th className="is-domain">目标主机</th>
                      <th>结果摘要</th>
                      <th className="is-ops">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {portHistory.map(item => (
                      <tr key={item.id}>
                        <td className="dev-toolbox-site-history-time">
                          {formatSiteHistoryTime(item.createdAt)}
                        </td>
                        <td className="dev-toolbox-site-history-domain">
                          <button
                            type="button"
                            className="dev-toolbox-site-history-domain-btn"
                            title={`填入主机与端口并重新扫描（${item.ports}）`}
                            disabled={scanning}
                            onClick={() => void runPortScan(item.host, item.ports)}
                          >
                            {item.host}
                          </button>
                        </td>
                        <td
                          className="dev-toolbox-site-history-summary"
                          title={portHistorySummary(item)}
                        >
                          {portHistorySummary(item)}
                        </td>
                        <td className="is-ops">
                          <div className="dev-toolbox-row-actions">
                            <button
                              type="button"
                              className="dev-toolbox-icon-btn"
                              title="重新扫描"
                              aria-label="重新扫描"
                              disabled={scanning}
                              onClick={() => void runPortScan(item.host, item.ports)}
                            >
                              <RotateCcw size={14} />
                            </button>
                            <button
                              type="button"
                              className="dev-toolbox-icon-btn is-danger"
                              title="删除记录"
                              aria-label="删除记录"
                              onClick={() => removePortHistoryEntry(item.id)}
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      ) : (
        <>
          <form className="dev-toolbox-site-form" onSubmit={startDomainDetect}>
            <div className="dev-toolbox-site-domain-dual-row">
              <label className="dev-toolbox-form-field">
                <span>原始输入（支持粘贴 URL，https:// 将自动检测证书）</span>
                <input
                  value={domainInput}
                  onChange={event => handleDomainRawChange(event.target.value)}
                  placeholder="例如：https://www.wlphp.com/path 或 wlphp.com"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <label className="dev-toolbox-form-field">
                <span>解析域名（实际检测目标）</span>
                <input
                  value={parsedDomainInput}
                  onChange={event => setParsedDomainInput(event.target.value)}
                  placeholder="自动提取域名"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <div className="dev-toolbox-site-form-actions">
                <button type="submit" className="dev-toolbox-btn is-primary" disabled={detecting}>
                  {detecting ? (
                    <Loader2 size={14} className="dev-toolbox-site-spin" aria-hidden="true" />
                  ) : (
                    <Search size={14} aria-hidden="true" />
                  )}
                  <span>{detecting ? "检测中..." : "检测"}</span>
                </button>
                <button
                  type="button"
                  className="dev-toolbox-btn"
                  title="打开宝塔多地 Ping 检测（https://t.bt.cn/ping/<域名>.html）"
                  onClick={handleOpenBaotaPing}
                >
                  <ExternalLink size={14} aria-hidden="true" />
                  <span>宝塔检测</span>
                </button>
              </div>
            </div>
            <div className="dev-toolbox-site-egress-bar">
              <button
                type="button"
                className="dev-toolbox-btn dev-toolbox-site-egress-btn"
                disabled={egressLoading}
                onClick={() => void runEgressProbe()}
              >
                {egressLoading ? (
                  <Loader2 size={13} className="dev-toolbox-site-spin" aria-hidden="true" />
                ) : (
                  <Globe size={13} aria-hidden="true" />
                )}
                <span>{egressLoading ? "获取出口 IP..." : egressReport ? "刷新本机出口 IP" : "查询本机出口 IP"}</span>
              </button>
              {egressError ? <span className="dev-toolbox-site-egress-error">{egressError}</span> : null}
              {egressReport ? (
                <div className="dev-toolbox-site-egress-chips">
                  {Object.values(
                    egressReport.results
                      .filter(item => item.ok && item.ip)
                      .reduce<Record<string, (typeof egressReport.results)[number]>>((acc, item) => {
                        const key = `${item.region}:${item.ip}`;
                        const existing = acc[key];
                        if (!existing || (item.location?.length ?? 0) > (existing.location?.length ?? 0)) {
                          acc[key] = item;
                        }
                        return acc;
                      }, {}),
                  ).map(item => (
                    <span key={item.nodeId} className="dev-toolbox-site-pill is-info is-mono">
                      <span>{item.region === "domestic" ? "国内" : "海外"} {item.ip}</span>
                      {item.location ? <span className="dev-toolbox-site-ip-geo">· {item.location}</span> : null}
                    </span>
                  ))}
                </div>
              ) : (
                <span className="dev-toolbox-site-egress-hint">点击可对比本机当前出口 IP（排查 DNS 分流 / 代理影响）</span>
              )}
            </div>
          </form>
          {domainError ? (
            <p className="dev-toolbox-error" role="alert">
              {domainError}
            </p>
          ) : null}

          {domainResult.started ? (
            <>
              <div className="dev-toolbox-site-progress">
                <div
                  className="dev-toolbox-site-progress-track"
                  role="progressbar"
                  aria-label="域名检测进度"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={domainProgress.percent}
                >
                  <span style={{ width: `${domainProgress.percent}%` }} />
                </div>
                <span className="dev-toolbox-site-progress-text">{domainProgress.text}</span>
              </div>

              <div className="dev-toolbox-site-summary-grid">
                {domainSummary.map(item => (
                  <div key={item.label} className="dev-toolbox-site-summary-card">
                    <span>{item.label}</span>
                    <div className="dev-toolbox-site-summary-value">{item.value}</div>
                  </div>
                ))}
              </div>

              {tlsCertRequested ? (
                <section className="dev-toolbox-site-info-card">
                  <h3 className="dev-toolbox-site-info-title">SSL / TLS 证书检查</h3>
                  {tlsCertLoading ? (
                    <p className="dev-toolbox-site-empty">
                      <Loader2 size={13} className="dev-toolbox-site-spin" aria-hidden="true" /> 正在检测 HTTPS 证书...
                    </p>
                  ) : tlsCertError ? (
                    <p className="dev-toolbox-error" role="alert">{tlsCertError}</p>
                  ) : tlsCert ? (
                    <div className="dev-toolbox-site-info-grid">
                      <div className="dev-toolbox-site-info-item">
                        <span className="dev-toolbox-site-info-label">证书校验</span>
                        <div className="dev-toolbox-site-info-value">
                          {tlsCert.verified ? (
                            <span className="dev-toolbox-site-pill is-ok"><CheckCircle2 size={12} aria-hidden="true" />受信任</span>
                          ) : (
                            <span className="dev-toolbox-site-pill is-bad" title={tlsCert.verifyError ?? undefined}><XCircle size={12} aria-hidden="true" />校验未通过</span>
                          )}
                          {tlsCert.verifyError ? <small className="dev-toolbox-site-cert-note">{tlsCert.verifyError}</small> : null}
                        </div>
                      </div>
                      <div className="dev-toolbox-site-info-item">
                        <span className="dev-toolbox-site-info-label">有效期状态</span>
                        <div className="dev-toolbox-site-info-value">
                          {tlsCert.expired ? (
                            <span className="dev-toolbox-site-pill is-bad">已过期</span>
                          ) : tlsCert.notYetValid ? (
                            <span className="dev-toolbox-site-pill is-warn">尚未生效</span>
                          ) : (
                            <span className={`dev-toolbox-site-pill ${tlsCert.daysRemaining <= 14 ? "is-warn" : "is-ok"}`}>
                              有效 · 剩余 {tlsCert.daysRemaining} 天
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="dev-toolbox-site-info-item">
                        <span className="dev-toolbox-site-info-label">生效 / 到期</span>
                        <div className="dev-toolbox-site-info-value is-mono">{formatCertTime(tlsCert.notBefore)} ~ {formatCertTime(tlsCert.notAfter)}</div>
                      </div>
                      <div className="dev-toolbox-site-info-item">
                        <span className="dev-toolbox-site-info-label">连接端点</span>
                        <div className="dev-toolbox-site-info-value is-mono">{tlsCert.domain}:{tlsCert.port}{tlsCert.resolvedIp ? ` (${tlsCert.resolvedIp})` : ""}</div>
                      </div>
                      <div className="dev-toolbox-site-info-item">
                        <span className="dev-toolbox-site-info-label">颁发者</span>
                        <div className="dev-toolbox-site-info-value">{tlsCert.issuer}</div>
                      </div>
                      <div className="dev-toolbox-site-info-item">
                        <span className="dev-toolbox-site-info-label">主题</span>
                        <div className="dev-toolbox-site-info-value">{tlsCert.subject}</div>
                      </div>
                      {tlsCert.sans.length > 0 ? (
                        <div className="dev-toolbox-site-info-item is-wide">
                          <span className="dev-toolbox-site-info-label">SAN 域名</span>
                          <div className="dev-toolbox-site-info-value">
                            <div className="dev-toolbox-site-sans">
                              {tlsCert.sans.map(san => <span key={san} className="dev-toolbox-site-pill is-info is-mono">{san}</span>)}
                            </div>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </section>
              ) : null}

              <section className="dev-toolbox-site-info-card">
                <h3 className="dev-toolbox-site-info-title">域名检查</h3>
                <div className="dev-toolbox-site-info-grid">
                  <div className="dev-toolbox-site-info-item">
                    <span className="dev-toolbox-site-info-label">域名注册商</span>
                    <div className="dev-toolbox-site-info-value">
                      {renderReceived(
                        domainResult.flags.registrar,
                        domainResult.registrar ? (
                          <span className="dev-toolbox-site-inline-copy">
                            <span>{domainResult.registrar}</span>
                            {renderCopyButton("domain-registrar", domainResult.registrar, "复制注册商")}
                          </span>
                        ) : (
                          "-"
                        ),
                      )}
                    </div>
                  </div>
                  <div className="dev-toolbox-site-info-item">
                    <span className="dev-toolbox-site-info-label">域名有效期</span>
                    <div className="dev-toolbox-site-info-value">
                      {renderReceived(
                        domainResult.flags.expired,
                        domainResult.expired === false ? (
                          <span className="dev-toolbox-site-pill is-ok">
                            <CheckCircle2 size={12} aria-hidden="true" />
                            域名在有效期内
                          </span>
                        ) : (
                          <span className="dev-toolbox-site-pill is-bad">
                            <XCircle size={12} aria-hidden="true" />
                            域名已过期
                          </span>
                        ),
                      )}
                    </div>
                  </div>
                  <div className="dev-toolbox-site-info-item is-wide">
                    <span className="dev-toolbox-site-info-label">域名状态</span>
                    <div className="dev-toolbox-site-info-value">
                      {renderReceived(
                        domainResult.flags.status,
                        domainResult.statuses.length === 0 ? (
                          <span className="dev-toolbox-site-pill is-ok">
                            <CheckCircle2 size={12} aria-hidden="true" />
                            域名状态正常
                          </span>
                        ) : (
                          <span className="dev-toolbox-site-tags">
                            {domainResult.statuses.map(status => (
                              <span key={status} className="dev-toolbox-site-pill is-warn">
                                {status}
                              </span>
                            ))}
                          </span>
                        ),
                      )}
                    </div>
                  </div>
                </div>
              </section>

              <section className="dev-toolbox-site-info-card">
                <h3 className="dev-toolbox-site-info-title">DNS 检查</h3>
                <div className="dev-toolbox-site-info-grid">
                  <div className="dev-toolbox-site-info-item">
                    <span className="dev-toolbox-site-info-label">DNS 服务商</span>
                    <div className="dev-toolbox-site-info-value">
                      {renderReceived(
                        domainResult.flags.authDns,
                        domainResult.dnsServers.length > 0 ? (
                          <>
                            <span className="dev-toolbox-site-inline-copy">
                              <span>{domainResult.dnsServers.join(" / ")}</span>
                              {renderCopyButton("dns-servers", domainResult.dnsServers.join(" / "), "复制 DNS 服务商")}
                            </span>
                            {domainResult.includeAliDns ? (
                              <span className="dev-toolbox-site-hint">（阿里云提供 DNS 服务）</span>
                            ) : null}
                          </>
                        ) : (
                          "-"
                        ),
                      )}
                    </div>
                  </div>
                  <div className="dev-toolbox-site-info-item">
                    <span className="dev-toolbox-site-info-label">DNS 服务商解析结果</span>
                    <div className="dev-toolbox-site-info-value">
                      {renderDnsRecords(domainResult.authRecords, domainResult.flags.authResolve, "auth-dns")}
                    </div>
                  </div>
                  <div className="dev-toolbox-site-info-item">
                    <span className="dev-toolbox-site-info-label">223.5.5.5 解析结果</span>
                    <div className="dev-toolbox-site-info-value">
                      {renderDnsRecords(
                        domainResult.recursiveRecords,
                        domainResult.flags.recursiveResolve,
                        "rec-dns",
                      )}
                    </div>
                  </div>
                  <div className="dev-toolbox-site-info-item">
                    <span className="dev-toolbox-site-info-label">递归解析追踪</span>
                    <div className="dev-toolbox-site-info-value">
                      {renderReceived(
                        domainResult.flags.recursiveStatus,
                        domainResult.recursiveOk ? (
                          <span className="dev-toolbox-site-pill is-ok">
                            <CheckCircle2 size={12} aria-hidden="true" />
                            域名递归解析正常
                          </span>
                        ) : (
                          <span className="dev-toolbox-site-pill is-bad">异常</span>
                        ),
                      )}
                    </div>
                  </div>
                  <div className="dev-toolbox-site-info-item is-wide">
                    <span className="dev-toolbox-site-info-label">TTL 生效时间</span>
                    <div className="dev-toolbox-site-info-value">
                      {renderReceived(
                        domainResult.flags.ttl,
                        <>
                          域名 TTL 生效时间为 {domainResult.ttl ?? 0} 秒
                          <span className="dev-toolbox-site-hint">
                            若域名记录修改不久，请等待 TTL 生效时间后再次检测
                          </span>
                        </>,
                      )}
                    </div>
                  </div>
                </div>
              </section>

              <section className="dev-toolbox-site-info-card">
                <h3 className="dev-toolbox-site-info-title">网站检查</h3>
                <div className="dev-toolbox-site-info-grid">
                  <div className="dev-toolbox-site-info-item">
                    <span className="dev-toolbox-site-info-label">备案检查</span>
                    <div className="dev-toolbox-site-info-value">
                      {renderReceived(
                        domainResult.flags.beian,
                        domainResult.beian ? (
                          <span className="dev-toolbox-site-inline-copy">
                            <span className="dev-toolbox-site-pill is-ok">
                              <CheckCircle2 size={12} aria-hidden="true" />
                              网站已备案{domainResult.icpNumber ? `（${domainResult.icpNumber}）` : ""}
                            </span>
                            {domainResult.icpNumber
                              ? renderCopyButton("icp-number", domainResult.icpNumber, "复制备案号")
                              : null}
                          </span>
                        ) : (
                          <span className="dev-toolbox-site-pill is-muted">未备案</span>
                        ),
                      )}
                    </div>
                  </div>
                  <div className="dev-toolbox-site-info-item">
                    <span className="dev-toolbox-site-info-label">工信部黑名单网站</span>
                    <div className="dev-toolbox-site-info-value">
                      {renderReceived(
                        domainResult.flags.miit,
                        domainResult.miitBlack ? (
                          <span className="dev-toolbox-site-pill is-bad">
                            <XCircle size={12} aria-hidden="true" />
                            网站存在工信部黑名单记录
                          </span>
                        ) : (
                          <span className="dev-toolbox-site-pill is-ok">
                            <CheckCircle2 size={12} aria-hidden="true" />
                            网站不在工信部黑名单中
                          </span>
                        ),
                      )}
                    </div>
                  </div>
                  <div className="dev-toolbox-site-info-item">
                    <span className="dev-toolbox-site-info-label">Ping 检查</span>
                    <div className="dev-toolbox-site-info-value">
                      {renderReceived(
                        domainResult.flags.ping,
                        <span className="dev-toolbox-site-inline-copy">
                          {domainResult.pingOk ? (
                            <span className="dev-toolbox-site-pill is-ok">
                              <CheckCircle2 size={12} aria-hidden="true" />
                              Ping 检查正常
                            </span>
                          ) : (
                            <span className="dev-toolbox-site-pill is-bad">Ping 异常</span>
                          )}
                          <button
                            type="button"
                            className="dev-toolbox-site-action-btn"
                            title={`打开命令行执行 ping ${detectedDomain || extractDomain(domainInput)}`}
                            onClick={() => void handleOpenTerminalPing(detectedDomain || extractDomain(domainInput))}
                          >
                            <Terminal size={12} aria-hidden="true" />
                            <span>命令行 Ping</span>
                          </button>
                          <button
                            type="button"
                            className="dev-toolbox-site-action-btn"
                            title="打开命令行执行 ipconfig /flushdns 清理本机 DNS 缓存"
                            onClick={() => void handleOpenTerminalTool("flushdns")}
                          >
                            <RotateCcw size={12} aria-hidden="true" />
                            <span>清理本机 DNS</span>
                          </button>
                          <button
                            type="button"
                            className="dev-toolbox-site-action-btn"
                            title={`打开命令行执行 tracert ${detectedDomain || extractDomain(domainInput)} 检测跳数`}
                            onClick={() => void handleOpenTerminalTool("tracert", detectedDomain || extractDomain(domainInput))}
                          >
                            <Radar size={12} aria-hidden="true" />
                            <span>检测跳数</span>
                          </button>
                        </span>,
                      )}
                    </div>
                  </div>
                  <div className="dev-toolbox-site-info-item">
                    <span className="dev-toolbox-site-info-label">网站状态检查</span>
                    <div className="dev-toolbox-site-info-value">
                      {renderReceived(
                        domainResult.flags.website,
                        domainResult.httpTimeout ? (
                          <span className="dev-toolbox-site-pill is-warn">HTTP 请求超时</span>
                        ) : domainResult.httpCode !== null ? (
                          <span className="dev-toolbox-site-pill is-ok">
                            <CheckCircle2 size={12} aria-hidden="true" />
                            Http 网站状态码：{domainResult.httpCode}
                          </span>
                        ) : (
                          "-"
                        ),
                      )}
                    </div>
                  </div>
                </div>
              </section>

              <section className="dev-toolbox-site-info-card">
                <h3 className="dev-toolbox-site-info-title">归属与关联</h3>
                <div className="dev-toolbox-site-info-grid">
                  <div className="dev-toolbox-site-info-item is-wide">
                    <span className="dev-toolbox-site-info-label">所属宝塔面板</span>
                    <div className="dev-toolbox-site-info-value">
                      {!domainResult.finished ? (
                        <span className="dev-toolbox-site-pending">
                          {detecting ? "检测完成后查询…" : "-"}
                        </span>
                      ) : ownershipLoading ? (
                        <span className="dev-toolbox-site-pending">
                          <Loader2 size={12} className="dev-toolbox-site-spin" aria-hidden="true" />{" "}
                          正在查询本地宝塔面板…
                        </span>
                      ) : ownershipError ? (
                        <span className="dev-toolbox-site-owner-error">{ownershipError}</span>
                      ) : ownership && ownership.panels.length > 0 ? (
                        <div className="dev-toolbox-site-owner-list">
                          {ownership.panels.map(panel => (
                            <div
                              className="dev-toolbox-site-owner-item is-clickable"
                              key={panel.panelId}
                              role="button"
                              tabIndex={0}
                              title={`点击跳转到宝塔面板：${panel.panelName}`}
                              onClick={() => handleNavigateToPanel(panel.panelId, panel.panelName)}
                              onKeyDown={event => {
                                if (event.key === "Enter" || event.key === " ") {
                                  event.preventDefault();
                                  handleNavigateToPanel(panel.panelId, panel.panelName);
                                }
                              }}
                            >
                              <div className="dev-toolbox-site-owner-head">
                                <Server size={13} aria-hidden="true" />
                                <strong>{panel.panelName}</strong>
                                {renderCopyButton(`panel-name-${panel.panelId}`, panel.panelName, "复制面板名称")}
                                <span
                                  className={`dev-toolbox-site-pill ${
                                    panel.panelStatus === "online"
                                      ? "is-ok"
                                      : panel.panelStatus === "offline" || panel.panelStatus === "error"
                                        ? "is-bad"
                                        : "is-muted"
                                  }`}
                                >
                                  {panelStatusLabel(panel.panelStatus)}
                                </span>
                                {panel.groupName ? (
                                  <span className="dev-toolbox-site-owner-group">{panel.groupName}</span>
                                ) : null}
                                <span className="dev-toolbox-site-owner-jump">
                                  <span>前往面板</span>
                                  <ArrowUpRight size={12} aria-hidden="true" />
                                </span>
                              </div>
                              <div className="dev-toolbox-site-owner-meta">
                                <span className="dev-toolbox-site-inline-copy">
                                  <span className="is-mono">{panel.panelUrl}</span>
                                  {renderCopyButton(`panel-url-${panel.panelId}`, panel.panelUrl, "复制面板地址")}
                                </span>
                              </div>
                              <div className="dev-toolbox-site-owner-meta">
                                匹配依据：
                                {panel.matchSource === "siteDomain" ? "宝塔站点域名" : "面板地址 / 解析 IP"}
                                {panel.matchedSiteName ? ` · 站点：${panel.matchedSiteName}` : ""}
                                {panel.matchedDomains.length > 0
                                  ? ` · 域名：${panel.matchedDomains.join("、")}`
                                  : ""}
                              </div>
                              {panel.linkedAccounts.length > 0 ? (
                                <div className="dev-toolbox-site-tags">
                                  {panel.linkedAccounts.map(account => (
                                    <span key={account.id} className="dev-toolbox-site-pill is-ok">
                                      <CheckCircle2 size={12} aria-hidden="true" />
                                      云账号：{account.accountName}
                                      {account.groupName ? `（${account.groupName}）` : ""}
                                    </span>
                                  ))}
                                </div>
                              ) : (
                                <div className="dev-toolbox-site-hint">
                                  未关联云账号，可在宝塔面板配置中绑定来源云账号。
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      ) : (
                        <>
                          未在本地宝塔面板中找到该域名
                          <span className="dev-toolbox-site-hint">
                            需先在宝塔站点证书巡检中同步站点域名，或确保面板地址与解析 IP 一致。
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="dev-toolbox-site-info-item is-wide">
                    <span className="dev-toolbox-site-info-label">关联云账号</span>
                    <div className="dev-toolbox-site-info-value">
                      {!domainResult.finished ? (
                        <span className="dev-toolbox-site-pending">
                          {detecting ? "检测完成后查询…" : "-"}
                        </span>
                      ) : ownershipLoading ? (
                        <span className="dev-toolbox-site-pending">
                          <Loader2 size={12} className="dev-toolbox-site-spin" aria-hidden="true" />{" "}
                          正在查询关联云账号…
                        </span>
                      ) : ownershipError ? (
                        <span className="dev-toolbox-site-owner-error">{ownershipError}</span>
                      ) : ownership && ownership.accounts.length > 0 ? (
                        <div className="dev-toolbox-site-owner-accounts">
                          {ownership.accounts.map(account => (
                            <div className="dev-toolbox-site-owner-account" key={account.id}>
                              <strong>{account.accountName}</strong>
                              {renderCopyButton(`owner-account-${account.id}`, account.accountName, "复制账号名称")}
                              <span>
                                {[account.cloudType, account.groupName].filter(Boolean).join(" · ") || "-"}
                              </span>
                              <span className="dev-toolbox-site-owner-source">
                                {ACCOUNT_SOURCE_LABELS[account.source]}
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <>
                          未找到关联云账号
                          <span className="dev-toolbox-site-hint">
                            可在宝塔面板配置中绑定来源云账号，或在域名管理中同步该域名所属账号。
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              </section>
            </>
          ) : null}

          <section className="dev-toolbox-site-history">
            <div className="dev-toolbox-io-head">
              <span className="dev-toolbox-site-history-heading">
                <History size={14} aria-hidden="true" />
                <span>检测历史（{domainHistory.length}）</span>
              </span>
              {domainHistory.length > 0 ? (
                <button type="button" className="dev-toolbox-link-btn" onClick={clearDomainHistory}>
                  <Trash2 size={13} aria-hidden="true" />
                  <span>清空历史</span>
                </button>
              ) : null}
            </div>
            {domainHistory.length === 0 ? (
              <div className="dev-toolbox-site-history-empty">
                暂无检测历史，域名检测完成后会自动记录最近 {MAX_DOMAIN_HISTORY} 条结果
              </div>
            ) : (
              <div className="dev-toolbox-table-wrap dev-toolbox-site-history-list">
                <table className="dev-toolbox-table">
                  <thead>
                    <tr>
                      <th className="is-time">时间</th>
                      <th className="is-domain">域名</th>
                      <th>结果摘要</th>
                      <th className="is-ops">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {domainHistory.map(item => (
                      <tr key={item.id}>
                        <td className="dev-toolbox-site-history-time">
                          {formatSiteHistoryTime(item.createdAt)}
                        </td>
                        <td className="dev-toolbox-site-history-domain">
                          <button
                            type="button"
                            className="dev-toolbox-site-history-domain-btn"
                            title="填入并重新检测"
                            disabled={detecting}
                            onClick={() => runDomainDetect(item.domain)}
                          >
                            {item.domain}
                          </button>
                        </td>
                        <td
                          className="dev-toolbox-site-history-summary"
                          title={domainHistorySummary(item)}
                        >
                          {domainHistorySummary(item)}
                        </td>
                        <td className="is-ops">
                          <div className="dev-toolbox-row-actions">
                            <button
                              type="button"
                              className="dev-toolbox-icon-btn"
                              title="重新检测"
                              aria-label="重新检测"
                              disabled={detecting}
                              onClick={() => runDomainDetect(item.domain)}
                            >
                              <RotateCcw size={14} />
                            </button>
                            <button
                              type="button"
                              className="dev-toolbox-icon-btn is-danger"
                              title="删除记录"
                              aria-label="删除记录"
                              onClick={() => removeDomainHistoryEntry(item.id)}
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
      {allowDialogPorts !== null && selectedCloudServer && selectedCloudServer.adapter && sgSnapshot ? (
        <PortSecurityAllowDialog
          server={selectedCloudServer}
          adapter={selectedCloudServer.adapter}
          snapshot={sgSnapshot}
          initialPorts={allowDialogPorts}
          onChangeGroup={groupId => loadSecuritySnapshot(selectedCloudServer, groupId)}
          onClose={() => setAllowDialogPorts(null)}
          onSuccess={handleAllowRuleSuccess}
        />
      ) : null}
      {fullSgManagerOpen && selectedCloudServer && selectedCloudServer.adapter ? (() => {
        const targetHost = buildTargetHostFromPayload(selectedCloudServer.asset.payload || {}, selectedCloudServer.instanceName);
        return (
          <SecurityGroupManager
            account={selectedCloudServer.account}
            adapter={selectedCloudServer.adapter}
            resourceKey={`${selectedCloudServer.key}:${sgSnapshot?.selected || ""}`}
            targetHosts={targetHost ? [targetHost] : undefined}
            onClose={() => {
              setFullSgManagerOpen(false);
              void loadSecuritySnapshot(selectedCloudServer, sgSnapshot?.selected);
            }}
            onConfirm={requestSgConfirm}
            onNotice={showSgNotice}
          />
        );
      })() : null}
      {sgConfirmState ? (
        <ConfirmDialog
          message={sgConfirmState.message}
          tone="danger"
          confirmLabel="确认删除"
          onResolve={confirmed => {
            const pending = sgConfirmState;
            setSgConfirmState(null);
            pending.resolve(confirmed);
          }}
        />
      ) : null}
    </div>
  );
}
