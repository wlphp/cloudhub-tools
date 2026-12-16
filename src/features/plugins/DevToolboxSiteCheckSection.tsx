import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Globe,
  History,
  Layers,
  Loader2,
  Pencil,
  Play,
  Plus,
  Radar,
  RotateCcw,
  Save,
  Search,
  Server,
  ShieldAlert,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { platformErrorMessage } from "../../platform/api";
import {
  lookupDevToolboxSiteOwnership,
  scanDevToolboxPorts,
  type DevToolboxPortScanItem,
  type DevToolboxSiteAccountSource,
  type DevToolboxSiteOwnership,
} from "../../platform/clients/devToolbox";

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
  const [scanTotal, setScanTotal] = useState(0);
  const [scanStatusText, setScanStatusText] = useState("");

  const [domainInput, setDomainInput] = useState("");
  const [detecting, setDetecting] = useState(false);
  const [domainError, setDomainError] = useState("");
  const [domainProgress, setDomainProgress] = useState({ percent: 0, text: "准备就绪" });
  const [domainResult, setDomainResult] = useState<DomainDetectState>(() => emptyDomainState(false));
  const [detectedDomain, setDetectedDomain] = useState("");
  const [ownership, setOwnership] = useState<DevToolboxSiteOwnership | null>(null);
  const [ownershipLoading, setOwnershipLoading] = useState(false);
  const [ownershipError, setOwnershipError] = useState("");
  const [domainHistory, setDomainHistory] = useState<DomainHistoryEntry[]>(() => loadDomainHistory());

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
      closeDomainSocket();
    },
    [closeDomainSocket],
  );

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
    for (const item of portResults) {
      if (item.status === "open") open += 1;
      else if (item.status === "timeout") timeout += 1;
      else closed += 1;
    }
    return { open, closed, timeout };
  }, [portResults]);

  async function handlePortScan(event: FormEvent) {
    event.preventDefault();
    if (scanning) return;
    const host = extractHost(portHost);
    setPortHost(host);
    if (!host) {
      setPortError("请输入目标主机（IP 或域名）");
      return;
    }
    if (host.length > 253 || !HOST_PATTERN.test(host)) {
      setPortError("目标主机只能是 IP 或域名");
      return;
    }
    const parsed = parsePorts(portInput);
    if (parsed.error) {
      setPortError(parsed.error);
      return;
    }
    const generation = scanGenerationRef.current + 1;
    scanGenerationRef.current = generation;
    setPortError("");
    setPortResults([]);
    setScanTotal(parsed.ports.length);
    setScanning(true);
    setScanStatusText(`准备扫描 ${parsed.ports.length} 个端口...`);
    const collected: DevToolboxPortScanItem[] = [];
    try {
      for (let index = 0; index < parsed.ports.length; index += 1) {
        if (scanGenerationRef.current !== generation) return;
        const port = parsed.ports[index];
        setScanStatusText(`正在扫描 ${index + 1}/${parsed.ports.length}：端口 ${port}...`);
        const [item] = await scanDevToolboxPorts({ host, ports: [port] });
        if (scanGenerationRef.current !== generation) return;
        if (item) {
          collected.push(item);
          setPortResults([...collected]);
        }
      }
      if (scanGenerationRef.current !== generation) return;
      setScanStatusText(`扫描完成：共 ${collected.length} 个端口`);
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

  function clearPortResults() {
    scanGenerationRef.current += 1;
    setScanning(false);
    setPortResults([]);
    setScanTotal(0);
    setPortError("");
    setScanStatusText("");
  }

  function startDomainDetect(event: FormEvent) {
    event.preventDefault();
    if (detecting) return;
    runDomainDetect(domainInput);
  }

  function runDomainDetect(rawInput: string) {
    if (detecting) return;
    const domain = extractDomain(rawInput);
    setDomainInput(domain);
    if (!domain) {
      setDomainError("请输入域名，例如 baidu.com");
      return;
    }
    if (!DOMAIN_PATTERN.test(domain)) {
      setDomainError("请输入有效的域名，例如 baidu.com");
      return;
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

  const renderDnsRecords = (records: DnsRecord[], received: boolean) => {
    if (!received) return renderReceived(false, null);
    if (records.length === 0) return "-";
    return (
      <div className="dev-toolbox-site-dns-list">
        {records.map((record, index) => (
          <div key={`${record.type}-${index}`} className="dev-toolbox-site-dns-item">
            <strong>{record.type || "记录"}</strong>
            <span>{record.value.length > 0 ? record.value.join(", ") : "-"}</span>
          </div>
        ))}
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
              <div className="dev-toolbox-site-result-head">
                <strong>扫描结果</strong>
                <div className="dev-toolbox-site-counts">
                  <span className="dev-toolbox-site-pill is-ok">开放 {portSummary.open}</span>
                  <span className="dev-toolbox-site-pill is-bad">关闭 {portSummary.closed}</span>
                  {portSummary.timeout > 0 ? (
                    <span className="dev-toolbox-site-pill is-warn">超时 {portSummary.timeout}</span>
                  ) : null}
                </div>
              </div>
              <div className="dev-toolbox-table-wrap dev-toolbox-site-table-wrap">
                <table className="dev-toolbox-table dev-toolbox-site-port-table">
                  <thead>
                    <tr>
                      <th>端口</th>
                      <th>状态</th>
                      <th>响应时间</th>
                    </tr>
                  </thead>
                  <tbody>
                    {portResults.map(item => (
                      <tr key={item.port}>
                        <td className="is-mono">{item.port}</td>
                        <td>
                          {item.status === "open" ? (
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
                        <td>{item.responseTimeMs !== null ? `${item.responseTimeMs} ms` : "-"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : !scanning && !portError && !scanStatusText ? (
            <p className="dev-toolbox-site-empty">
              输入目标主机与端口后点击「开始扫描」，将在本机直接发起 TCP 连接检测。
            </p>
          ) : null}
        </>
      ) : (
        <>
          <form className="dev-toolbox-site-form" onSubmit={startDomainDetect}>
            <div className="dev-toolbox-site-domain-row">
              <label className="dev-toolbox-form-field">
                <span>目标域名</span>
                <input
                  value={domainInput}
                  onChange={event => setDomainInput(event.target.value)}
                  placeholder="请输入域名，例如：baidu.com"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
              <button type="submit" className="dev-toolbox-btn is-primary" disabled={detecting}>
                {detecting ? (
                  <Loader2 size={14} className="dev-toolbox-site-spin" aria-hidden="true" />
                ) : (
                  <Search size={14} aria-hidden="true" />
                )}
                <span>{detecting ? "检测中..." : "检测"}</span>
              </button>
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

              <section className="dev-toolbox-site-info-card">
                <h3 className="dev-toolbox-site-info-title">域名检查</h3>
                <div className="dev-toolbox-site-info-grid">
                  <div className="dev-toolbox-site-info-item">
                    <span className="dev-toolbox-site-info-label">域名注册商</span>
                    <div className="dev-toolbox-site-info-value">
                      {renderReceived(
                        domainResult.flags.registrar,
                        domainResult.registrar || "-",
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
                            {domainResult.dnsServers.join(" / ")}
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
                      {renderDnsRecords(domainResult.authRecords, domainResult.flags.authResolve)}
                    </div>
                  </div>
                  <div className="dev-toolbox-site-info-item">
                    <span className="dev-toolbox-site-info-label">223.5.5.5 解析结果</span>
                    <div className="dev-toolbox-site-info-value">
                      {renderDnsRecords(
                        domainResult.recursiveRecords,
                        domainResult.flags.recursiveResolve,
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
                          <span className="dev-toolbox-site-pill is-ok">
                            <CheckCircle2 size={12} aria-hidden="true" />
                            网站已备案{domainResult.icpNumber ? `（${domainResult.icpNumber}）` : ""}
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
                        domainResult.pingOk ? (
                          <span className="dev-toolbox-site-pill is-ok">
                            <CheckCircle2 size={12} aria-hidden="true" />
                            Ping 检查正常
                          </span>
                        ) : (
                          <span className="dev-toolbox-site-pill is-bad">Ping 异常</span>
                        ),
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
                            <div className="dev-toolbox-site-owner-item" key={panel.panelId}>
                              <div className="dev-toolbox-site-owner-head">
                                <Server size={13} aria-hidden="true" />
                                <strong>{panel.panelName}</strong>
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
                              </div>
                              <div className="dev-toolbox-site-owner-meta">{panel.panelUrl}</div>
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
    </div>
  );
}
