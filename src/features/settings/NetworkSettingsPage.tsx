import { ToastNotice } from "../../shared/ToastNotice";
import { useEffect, useState } from "react";
import { Check, ChevronRight, Download, Globe2, Info, LoaderCircle, MapPin, Monitor, Network, Pencil, Plus, RotateCw, ScanSearch, Save, ShieldCheck, Trash2, Upload, Wifi } from "lucide-react";
import { networkClient, networkPreviewEnabled, type PoolStatus, type ProxyCandidate, type ProxyStatus } from "../../platform/clients/network";
import { ipLocationClient } from "../../platform/clients/ip-location";
import { remoteClient } from "../../platform/clients/remote";
import type { PanelConnection } from "../../shared/types";
import { runningInTauri } from "../../platform/api";
import { SharedDialog } from "../../shared/SharedDialog";
import { SecretField } from "../../shared/SecretField";

type ProxyProtocol = "http" | "https" | "socks5" | "socks5h" | "socks4";
const PROXY_PROTOCOLS: Array<{ value: ProxyProtocol; label: string; title?: string }> = [
  { value: "http", label: "HTTP" },
  { value: "https", label: "HTTPS" },
  { value: "socks5", label: "SOCKS5", title: "SOCKS5 代理（兼容 v2rayN 等）" },
  { value: "socks5h", label: "SOCKS5H", title: "SOCKS5 远程解析域名" },
  { value: "socks4", label: "SOCKS4" },
];

type ProxyDraft = ProxyStatus & {
  username: string;
  password: string;
  protocol: ProxyProtocol;
  host: string;
  port: string;
};

const PROXY_SHARE_LINK_RE = /^(vmess|vless|trojan|ss|ssr|hysteria2?|tuic):\/\//i;
function detectProxyShareLink(raw: string): string | null {
  const match = PROXY_SHARE_LINK_RE.exec(raw.trim());
  return match ? match[1].toUpperCase() : null;
}

function parseProxyUrlParts(raw: string): {
  protocol?: ProxyProtocol;
  host: string;
  port: string;
  username?: string;
  password?: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) return { host: "", port: "" };
  if (trimmed.includes("://")) {
    try {
      const parsed = new URL(trimmed);
      const scheme = parsed.protocol.replace(/:$/, "").toLowerCase();
      const protocol: ProxyProtocol =
        scheme === "http" || scheme === "https" || scheme === "socks5" || scheme === "socks5h" || scheme === "socks4"
          ? scheme
          : "http";
      return {
        protocol,
        host: parsed.hostname,
        port: parsed.port,
        username: parsed.username ? decodeURIComponent(parsed.username) : undefined,
        password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
      };
    } catch {
      return { host: trimmed, port: "" };
    }
  }
  const ipv6Match = /^\[([^\]]+)\]:(\d{1,5})$/.exec(trimmed);
  if (ipv6Match) return { host: `[${ipv6Match[1]}]`, port: ipv6Match[2] };
  const hostPortMatch = /^([^:\s/]+):(\d{1,5})$/.exec(trimmed);
  if (hostPortMatch) return { host: hostPortMatch[1], port: hostPortMatch[2] };
  return { host: trimmed, port: "" };
}

function buildProxyUrl(protocol: ProxyProtocol, host: string, port: string): string {
  const cleanHost = host.trim();
  if (!cleanHost) return "";
  if (cleanHost.includes("://")) return cleanHost;
  const formattedHost = cleanHost.includes(":") && !cleanHost.startsWith("[") ? `[${cleanHost}]` : cleanHost;
  const cleanPort = port.trim().replace(/^:/, "");
  return cleanPort ? `${protocol}://${formattedHost}:${cleanPort}` : `${protocol}://${formattedHost}`;
}

// 全局代理通过进程环境变量生效，桌面客户端与手机 App 均可配置；浏览器预览不提供。
// 仅 dev 预览（H5 调样式）时放开为模拟数据，生产构建仍仅原生可用。
const supportsNetworkProxy = runningInTauri || networkPreviewEnabled;
const emptyDraft = (): ProxyDraft => ({
  id: crypto.randomUUID(),
  name: "",
  url: "",
  authConfigured: false,
  username: "",
  password: "",
  protocol: "http",
  host: "",
  port: "",
});

const PROXY_POOL_EXPORT_FORMAT = "cloudhub-proxy-pool";
const MAX_PROXY_POOL_SIZE = 50;

type ParsedImportItem = {
  name: string;
  url: string;
  protocol: ProxyProtocol;
  host: string;
  port: string;
  username: string;
  password: string;
  matchedPanel: boolean;
};

type ParsedImportResult = {
  items: ParsedImportItem[];
  skipped: number;
  notes: string[];
  error?: string;
};

function buildPanelHostMap(panels: PanelConnection[]): Map<string, string> {
  const map = new Map<string, string>();
  const registerHost = (rawHost: string | undefined, panelName: string) => {
    const cleanName = panelName.trim();
    if (!rawHost || !cleanName) return;
    const key = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, "");
    if (key && !map.has(key)) map.set(key, cleanName);
  };
  for (const panel of panels) {
    if (!panel.name?.trim()) continue;
    const rawUrl = (panel.panel_url || "").trim();
    if (rawUrl) {
      try {
        const parsed = new URL(rawUrl.includes("://") ? rawUrl : `http://${rawUrl}`);
        registerHost(parsed.hostname, panel.name);
      } catch {
        const hostMatch = /^\[?([^\]/:\s]+)\]?(?::\d+)?/.exec(rawUrl);
        if (hostMatch) registerHost(hostMatch[1], panel.name);
      }
    }
    const summary = panel.summary;
    if (summary && typeof summary === "object") {
      for (const field of ["ip", "public_ip", "server_ip", "host"]) {
        const val = summary[field];
        if (typeof val === "string" && val.trim()) registerHost(val, panel.name);
      }
    }
  }
  return map;
}

function normalizeProxyForCompare(raw: string): string {
  try {
    const parsed = new URL(raw.trim());
    parsed.username = "";
    parsed.password = "";
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString().replace(/\/$/, "").toLowerCase();
  } catch {
    return raw.trim().replace(/\/$/, "").toLowerCase();
  }
}

function parseSingleProxyImportLine(
  rawLine: string,
  panelHostMap: Map<string, string>,
  preserveAuth: boolean,
): { item?: ParsedImportItem; note?: string } {
  const line = rawLine.trim();
  if (!line || line.startsWith("#")) return {};
  if (detectProxyShareLink(line)) {
    return { note: `已跳过不支持的节点分享链接（${detectProxyShareLink(line)}）` };
  }
  let explicitName = "";
  let urlPart = line;
  const commaIdx = line.indexOf(",");
  if (commaIdx > 0 && !line.slice(0, commaIdx).includes("://")) {
    explicitName = line.slice(0, commaIdx).trim();
    urlPart = line.slice(commaIdx + 1).trim();
  }
  if (!urlPart) return { note: "已跳过空地址" };
  if (detectProxyShareLink(urlPart)) {
    return { note: `已跳过不支持的节点分享链接（${detectProxyShareLink(urlPart)}）` };
  }
  const candidate = urlPart.includes("://") ? urlPart : `http://${urlPart}`;
  try {
    const parsed = new URL(candidate);
    const scheme = parsed.protocol.replace(/:$/, "").toLowerCase();
    if (!["http", "https", "socks5", "socks5h", "socks4", "socks4a"].includes(scheme)) {
      return { note: `已跳过不支持的协议：${scheme.toUpperCase()}` };
    }
    if (!parsed.hostname || parsed.port === "0") {
      return { note: "已跳过无效代理地址" };
    }
    const rawUser = parsed.username ? decodeURIComponent(parsed.username) : "";
    const rawPass = parsed.password ? decodeURIComponent(parsed.password) : "";
    const hasEmbeddedAuth = Boolean(rawUser || rawPass);
    const protocol: ProxyProtocol = scheme === "socks4a" ? "socks4" : (scheme as ProxyProtocol);
    const host = parsed.hostname;
    const hostKey = host.toLowerCase().replace(/^\[|\]$/g, "");
    const port = parsed.port;
    const url = buildProxyUrl(protocol, host, port);
    const panelName = panelHostMap.get(hostKey);
    const matchedPanel = !explicitName && Boolean(panelName);
    const displayName = (explicitName || panelName || `${host}${port ? `:${port}` : ""}`).slice(0, 80);
    return {
      item: {
        name: displayName,
        url,
        protocol,
        host,
        port,
        username: preserveAuth ? rawUser : "",
        password: preserveAuth ? rawPass : "",
        matchedPanel,
      },
      note: !preserveAuth && hasEmbeddedAuth ? "已剥离地址中的内嵌账密" : undefined,
    };
  } catch {
    return { note: "已跳过无法解析的地址" };
  }
}

function parseProxyImportText(rawText: string, panelHostMap: Map<string, string>): ParsedImportResult {
  const trimmed = rawText.trim();
  if (!trimmed) return { items: [], skipped: 0, notes: [] };
  const notes = new Set<string>();
  const items: ParsedImportItem[] = [];
  let skipped = 0;

  const pushEntry = (rawName: string, rawUrl: string) => {
    const line = rawName.trim() ? `${rawName.trim()},${rawUrl.trim()}` : rawUrl.trim();
    const res = parseSingleProxyImportLine(line, panelHostMap, true);
    if (res.note) notes.add(res.note);
    if (res.item) items.push(res.item);
    else skipped += 1;
  };

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      const list: unknown[] | null = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object" && Array.isArray((parsed as { proxies?: unknown }).proxies)
          ? (parsed as { proxies: unknown[] }).proxies
          : null;
      if (!list) {
        return { items: [], skipped: 0, notes: [], error: "JSON 格式需为代理数组，或包含 proxies 数组的对象。" };
      }
      for (const entry of list) {
        if (typeof entry === "string") {
          pushEntry("", entry);
        } else if (entry && typeof entry === "object") {
          const obj = entry as { name?: unknown; url?: unknown };
          if (typeof obj.url !== "string" || !obj.url.trim()) {
            skipped += 1;
            notes.add("已跳过缺少 url 字段的条目");
            continue;
          }
          pushEntry(typeof obj.name === "string" ? obj.name : "", obj.url);
        } else {
          skipped += 1;
        }
      }
      return { items, skipped, notes: Array.from(notes) };
    } catch {
      return { items: [], skipped: 0, notes: [], error: "JSON 解析失败，请检查文件内容或格式是否正确。" };
    }
  }

  for (const line of trimmed.split(/\r?\n/)) {
    const cleanLine = line.trim();
    if (!cleanLine || cleanLine.startsWith("#")) continue;
    // 若单行是“名称,地址”且只含一个地址，保留名称；否则按空白/分号拆分为多个代理地址。
    const hasSingleNamedEntry = /^[^,\s]+,\s*[^\s,;]+$/.test(cleanLine) && !cleanLine.split(",")[0].includes("://");
    if (hasSingleNamedEntry) {
      const res = parseSingleProxyImportLine(cleanLine, panelHostMap, true);
      if (res.note) notes.add(res.note);
      if (res.item) items.push(res.item);
      else skipped += 1;
      continue;
    }
    const tokens = cleanLine.split(/[\s;]+/).filter(Boolean);
    for (const token of tokens) {
      const res = parseSingleProxyImportLine(token, panelHostMap, true);
      if (res.note) notes.add(res.note);
      if (res.item) items.push(res.item);
      else skipped += 1;
    }
  }
  return { items, skipped, notes: Array.from(notes) };
}

export function NetworkSettingsPage({ mobile = false }: { mobile?: boolean }) {
  const [pool, setPool] = useState<PoolStatus>({ enabled: false, selectedId: null, proxies: [] });
  const [drafts, setDrafts] = useState<ProxyDraft[]>([]);
  const [draft, setDraft] = useState<ProxyDraft | null>(null);
  const [busyAction, setBusyAction] = useState<"load" | "save" | "detect" | null>(null);
  const busy = busyAction !== null;
  const [testingIds, setTestingIds] = useState<string[]>([]);
  const [batchTesting, setBatchTesting] = useState(false);
  const isTestingProxy = (proxyId: string) => testingIds.includes(proxyId);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [candidates, setCandidates] = useState<ProxyCandidate[]>([]);
  const [latencies, setLatencies] = useState<Record<string, number>>({});
  const [testErrors, setTestErrors] = useState<Record<string, string>>({});
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [importMode, setImportMode] = useState<"merge" | "replace">("merge");
  const [importFileError, setImportFileError] = useState("");
  const [panelHostMap, setPanelHostMap] = useState<Map<string, string>>(() => new Map());
  const [ipLookupBusy, setIpLookupBusy] = useState(false);
  const [ipLookupText, setIpLookupText] = useState("");
  const [ipLookupError, setIpLookupError] = useState("");
  const shareLinkScheme = draft ? detectProxyShareLink(draft.host) : null;
  const shareLinkHint = shareLinkScheme ? `检测到 ${shareLinkScheme} 节点分享链接：当前仅支持 HTTP / HTTPS / SOCKS5 / SOCKS4。请先在 v2rayN、Clash 或 sing-box 中导入并启动该节点，再点「检测本机代理」添加本地端口（如 127.0.0.1:10808）。` : "";
  const parsedImport = importOpen ? parseProxyImportText(importText, panelHostMap) : { items: [], skipped: 0, notes: [] as string[] };

  useEffect(() => {
    if (!message && !error) return;
    const timer = window.setTimeout(() => { setMessage(""); setError(""); }, 3500);
    return () => window.clearTimeout(timer);
  }, [message, error]);

  async function load() {
    setBusyAction("load"); setError("");
    try {
      const value = await networkClient.get();
      setPool(value);
      setDrafts(value.proxies.map(proxy => {
        const parts = parseProxyUrlParts(proxy.url);
        return { ...proxy, username: "", password: "", protocol: parts.protocol ?? "http", host: parts.host, port: parts.port };
      }));
      setDraft(null);
      setTestErrors({});
    } catch (reason) { setError(reason instanceof Error ? reason.message : "读取代理池失败"); }
    finally { setBusyAction(null); }
  }
  useEffect(() => { if (supportsNetworkProxy) void load(); }, []);

  function updateDraft(id: string, patch: Partial<ProxyDraft>) {
    if ("host" in patch) {
      setIpLookupText("");
      setIpLookupError("");
      patch = { ...patch, location: "" };
    }
    setDraft(item => {
      if (!item || item.id !== id) return item;
      const next = { ...item, ...patch };
      next.url = buildProxyUrl(next.protocol, next.host, next.port);
      return next;
    });
  }
  function handleHostInput(id: string, rawValue: string) {
    if (detectProxyShareLink(rawValue)) {
      updateDraft(id, { host: rawValue });
      return;
    }
    if (rawValue.includes("://") || /^(\[[^\]]+\]|[^:\s/]+):\d{1,5}$/.test(rawValue.trim())) {
      const parts = parseProxyUrlParts(rawValue);
      updateDraft(id, {
        ...(parts.protocol ? { protocol: parts.protocol } : {}),
        host: parts.host,
        ...(parts.port ? { port: parts.port } : {}),
        ...(parts.username ? { username: parts.username } : {}),
        ...(parts.password ? { password: parts.password } : {}),
      });
      return;
    }
    updateDraft(id, { host: rawValue });
  }
  function applyCandidate(candidate: ProxyCandidate) {
    if (!draft) return;
    const parts = parseProxyUrlParts(candidate.url);
    updateDraft(draft.id, {
      protocol: parts.protocol ?? "http",
      host: parts.host,
      port: parts.port,
      name: draft.name.trim() ? draft.name : candidate.source,
    });
  }
  function edit(proxy: ProxyDraft) {
    const parts = parseProxyUrlParts(proxy.url);
    setIpLookupText(proxy.location ?? "");
    setIpLookupError("");
    setDraft({
      ...proxy,
      protocol: parts.protocol ?? proxy.protocol ?? "http",
      host: parts.host || proxy.host,
      port: parts.port || proxy.port,
      username: proxy.authConfigured ? "" : proxy.username,
      password: proxy.authConfigured ? "" : proxy.password,
    });
    if (proxy.authConfigured && pool.proxies.some(item => item.id === proxy.id)) {
      const targetId = proxy.id;
      void networkClient.revealUsername(targetId)
        .then(username => {
          if (!username) return;
          setDraft(current => (current && current.id === targetId && !current.username ? { ...current, username } : current));
        })
        .catch(() => {});
    }
  }
  async function persistPool(
    nextEnabled: boolean,
    nextSelectedId: string | null,
    nextDrafts: ProxyDraft[],
    successMessage: string,
  ): Promise<boolean> {
    const resolvedSelectedId =
      nextSelectedId && nextDrafts.some(item => item.id === nextSelectedId)
        ? nextSelectedId
        : (nextEnabled ? nextDrafts[0]?.id ?? null : nextSelectedId);
    const resolvedEnabled = nextEnabled && resolvedSelectedId !== null;
    setBusyAction("save"); setError(""); setMessage("");
    try {
      const value = await networkClient.save({
        enabled: resolvedEnabled,
        selectedId: resolvedSelectedId,
        proxies: nextDrafts.map(({ id, name, url, username, password, location }) => ({ id, name, url, username, password, location: location ?? "" })),
      });
      setPool(value);
      setDrafts(value.proxies.map(proxy => {
        const parts = parseProxyUrlParts(proxy.url);
        return { ...proxy, username: "", password: "", protocol: parts.protocol ?? "http", host: parts.host, port: parts.port };
      }));
      setMessage(successMessage);
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "保存代理池失败");
      return false;
    } finally {
      setBusyAction(null);
    }
  }
  async function applyDraft() {
    if (!draft) return;
    const builtUrl = buildProxyUrl(draft.protocol, draft.host, draft.port);
    if (detectProxyShareLink(draft.host)) {
      setError(`检测到 ${detectProxyShareLink(draft.host)} 节点分享链接：当前仅支持 HTTP / HTTPS / SOCKS5 / SOCKS4，请先在 v2rayN、Clash 或 sing-box 中启动节点，再使用「检测本机代理」添加本地端口。`);
      return;
    }
    if (!draft.name.trim() || !draft.host.trim()) { setError("请填写代理名称和 IP/主机地址。"); return; }
    if (draft.port.trim() && !/^\d{1,5}$/.test(draft.port.trim())) { setError("端口需为 1-65535 的数字。"); return; }
    const portNum = Number(draft.port.trim());
    if (draft.port.trim() && (portNum < 1 || portNum > 65535)) { setError("端口需为 1-65535 的数字。"); return; }
    const nextDraft: ProxyDraft = { ...draft, url: builtUrl };
    const isEdit = drafts.some(item => item.id === nextDraft.id);
    const nextDrafts = isEdit
      ? drafts.map(item => item.id === nextDraft.id ? nextDraft : item)
      : [...drafts, nextDraft];
    const nextSelectedId = pool.selectedId ?? nextDraft.id;
    const ok = await persistPool(pool.enabled, nextSelectedId, nextDrafts, isEdit ? "代理已更新并保存。" : "代理已加入代理池并保存。");
    if (!ok) return;
    setLatencies(current => { const next = { ...current }; delete next[nextDraft.id]; return next; });
    setTestErrors(current => { const next = { ...current }; delete next[nextDraft.id]; return next; });
    setDraft(null);
  }
  async function remove(id: string) {
    const next = drafts.filter(item => item.id !== id);
    const nextSelectedId = pool.selectedId === id ? next[0]?.id ?? null : pool.selectedId;
    const nextEnabled = pool.enabled && next.length > 0;
    const ok = await persistPool(nextEnabled, nextSelectedId, next, "代理已移除并保存。");
    if (!ok) return;
    setLatencies(current => { const value = { ...current }; delete value[id]; return value; });
    setTestErrors(current => { const value = { ...current }; delete value[id]; return value; });
    setDraft(current => current?.id === id ? null : current);
  }
  function addDraft() { setError(""); setCandidates([]); setIpLookupText(""); setIpLookupError(""); setDraft(emptyDraft()); }
  async function lookupDraftHost() {
    const host = draft?.host.trim().replace(/^\[|\]$/g, "") ?? "";
    if (!host || ipLookupBusy) return;
    setIpLookupBusy(true);
    setIpLookupText("");
    setIpLookupError("");
    try {
      const result = await ipLocationClient.query(host);
      const loc = result.location;
      const display = loc?.display?.trim()
        || [loc?.country, loc?.province, loc?.city, loc?.isp].map(v => v?.trim()).filter(Boolean).join(" · ");
      if (result.found && display) {
        setIpLookupText(display);
        setDraft(current => (current ? { ...current, location: display } : current));
      } else {
        setIpLookupError("未查到该地址的归属地信息。");
      }
    } catch (reason) {
      setIpLookupError(reason instanceof Error ? reason.message : "查询归属地失败");
    } finally {
      setIpLookupBusy(false);
    }
  }
  async function exportProxies() {
    if (!drafts.length) {
      setError("代理池为空，暂无可导出的代理。");
      return;
    }
    const payload = {
      format: PROXY_POOL_EXPORT_FORMAT,
      version: 1,
      exportedAt: new Date().toISOString(),
      proxies: drafts.map(proxy => ({
        name: proxy.name,
        url: proxy.url,
        authConfigured: proxy.authConfigured,
      })),
    };
    const fileName = `cloudhub-proxies-${new Date().toISOString().slice(0, 10)}.json`;
    const content = JSON.stringify(payload, null, 2);
    setError("");
    if (runningInTauri) {
      try {
        const savedPath = await networkClient.exportFile(fileName, content);
        if (!savedPath) return;
        setMessage(`已导出 ${drafts.length} 个代理到 ${savedPath}（不含账号和密码）。`);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : "导出代理配置失败");
      }
      return;
    }
    const blob = new Blob([content], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setMessage(`已导出 ${drafts.length} 个代理（不含账号和密码）。`);
  }
  function openImport() {
    setError("");
    setImportFileError("");
    setImportText("");
    setImportMode("merge");
    setImportOpen(true);
    void remoteClient.listPanels()
      .then(panels => setPanelHostMap(buildPanelHostMap(panels)))
      .catch(() => setPanelHostMap(new Map()));
  }
  async function handleImportFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 1024 * 1024) {
      setImportFileError("文件超过 1 MB 限制，请选择正确的代理配置文件。");
      return;
    }
    try {
      const text = await file.text();
      setImportFileError("");
      setImportText(text);
    } catch {
      setImportFileError("读取文件失败，请重试或直接粘贴内容。");
    }
  }
  async function applyImport() {
    const result = parseProxyImportText(importText, panelHostMap);
    if (result.error) {
      setImportFileError(result.error);
      return;
    }
    if (!result.items.length) {
      setImportFileError("未解析出有效的代理地址。");
      return;
    }
    const nextDrafts = importMode === "replace" ? [] : drafts.map(item => ({ ...item }));
    const indexByKey = new Map<string, number>();
    nextDrafts.forEach((item, idx) => indexByKey.set(normalizeProxyForCompare(item.url), idx));

    let addedCount = 0;
    let updatedCount = 0;
    let duplicateCount = 0;
    for (const item of result.items) {
      const key = normalizeProxyForCompare(item.url);
      const existingIdx = indexByKey.get(key);
      if (existingIdx !== undefined) {
        if (importMode === "merge") {
          const existing = nextDrafts[existingIdx];
          const shouldUpdateAuth = Boolean(item.username || item.password);
          const shouldUpdateName = item.matchedPanel && existing.name !== item.name;
          if (shouldUpdateAuth || shouldUpdateName) {
            nextDrafts[existingIdx] = {
              ...existing,
              name: shouldUpdateName ? item.name : existing.name,
              username: shouldUpdateAuth ? item.username : existing.username,
              password: shouldUpdateAuth ? item.password : existing.password,
            };
            updatedCount += 1;
          } else {
            duplicateCount += 1;
          }
        } else {
          duplicateCount += 1;
        }
        continue;
      }
      indexByKey.set(key, nextDrafts.length);
      nextDrafts.push({
        id: crypto.randomUUID(),
        name: item.name,
        url: item.url,
        authConfigured: Boolean(item.username || item.password),
        username: item.username,
        password: item.password,
        protocol: item.protocol,
        host: item.host,
        port: item.port,
      });
      addedCount += 1;
    }
    if (nextDrafts.length > MAX_PROXY_POOL_SIZE) {
      setImportFileError(`代理池最多保存 ${MAX_PROXY_POOL_SIZE} 个代理，当前导入后为 ${nextDrafts.length} 个，请删减后重试。`);
      return;
    }
    const nextSelectedId = importMode === "replace" ? (nextDrafts[0]?.id ?? null) : (pool.selectedId ?? nextDrafts[0]?.id ?? null);
    const nextEnabled = importMode === "replace" ? (pool.enabled && nextDrafts.length > 0) : pool.enabled;
    const parts = [`新增 ${addedCount} 个`];
    if (updatedCount > 0) parts.push(`更新 ${updatedCount} 个`);
    if (duplicateCount > 0) parts.push(`跳过重复 ${duplicateCount} 个`);
    if (result.skipped > 0) parts.push(`忽略无效 ${result.skipped} 条`);
    const ok = await persistPool(nextEnabled, nextSelectedId, nextDrafts, `批量导入已保存：${parts.join("，")}。`);
    if (!ok) {
      setImportFileError("保存导入结果失败，请检查代理格式和账密（用户名与密码需同时填写）后重试。");
      return;
    }
    if (importMode === "replace") {
      setLatencies({});
      setTestErrors({});
    }
    setImportOpen(false);
    setImportText("");
    setImportFileError("");
  }

  async function save() {
    const ok = await persistPool(pool.enabled, pool.selectedId, drafts, "代理池已保存；已选择的代理将作为全局代理使用。");
    if (ok) setDraft(null);
  }
  async function runSingleTest(proxy: ProxyDraft, notify = true): Promise<boolean> {
    if (!proxy.url || testingIds.includes(proxy.id)) return false;
    setTestingIds(current => (current.includes(proxy.id) ? current : [...current, proxy.id]));
    if (notify) { setError(""); setMessage(""); }
    setLatencies(current => { const next = { ...current }; delete next[proxy.id]; return next; });
    setTestErrors(current => { const next = { ...current }; delete next[proxy.id]; return next; });
    try {
      const latency = await networkClient.test({
        proxyId: proxy.id,
        url: proxy.url,
        username: proxy.username,
        password: proxy.password,
        keepAuth: proxy.authConfigured && !proxy.username && !proxy.password,
      });
      setLatencies(current => ({ ...current, [proxy.id]: latency }));
      if (notify) setMessage(`“${proxy.name || "未命名代理"}”连通性测试成功（${latency} ms）。`);
      return true;
    } catch (reason) {
      const msg = reason instanceof Error ? reason.message : "代理连接测试失败";
      setTestErrors(current => ({ ...current, [proxy.id]: msg }));
      if (notify) setError(msg);
      return false;
    } finally {
      setTestingIds(current => current.filter(id => id !== proxy.id));
    }
  }
  function test(proxy: ProxyDraft) {
    return runSingleTest(proxy, true);
  }
  async function testAll() {
    const targets = drafts.filter(proxy => Boolean(proxy.url) && !testingIds.includes(proxy.id));
    if (!targets.length || batchTesting) return;
    setBatchTesting(true);
    setError("");
    setMessage("");
    const results = await Promise.all(targets.map(proxy => runSingleTest(proxy, false)));
    const okCount = results.filter(Boolean).length;
    const failCount = results.length - okCount;
    setBatchTesting(false);
    setMessage(`批量测速完成：成功 ${okCount} 个${failCount > 0 ? `，失败 ${failCount} 个` : ""}。`);
  }
  async function detect() {
    setBusyAction("detect"); setError(""); setMessage("");
    try {
      const values = await networkClient.detect();
      setCandidates(values);
      if (!values.length) setMessage("没有检测到运行中的本地代理（如 v2rayN / Clash），可手动填写 IP 和端口。");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "读取本机代理配置失败"); }
    finally { setBusyAction(null); }
  }

  const importDialog = importOpen && (
    <SharedDialog sizeStorageKey="features/settings/network-settings-page/import-dialog"
      title="批量添加 / 导入代理"
      subtitle="支持粘贴空格/换行分隔的代理地址（含账密）或 JSON 文件；IP 匹配面板时自动使用面板名称，确认后立即保存。"
      icon={<Upload size={18} aria-hidden="true" />}
      size="small"
      className="network-proxy-dialog network-proxy-import-dialog"
      busy={busy}
      onClose={() => setImportOpen(false)}
      bodyClassName="network-proxy-dialog-body"
      footer={<><button type="button" className="secondary" onClick={() => setImportOpen(false)}>取消</button><button type="button" className="primary" disabled={busy || !parsedImport.items.length || Boolean(parsedImport.error)} onClick={() => void applyImport()}>导入并保存{parsedImport.items.length ? `（${parsedImport.items.length}）` : ""}</button></>}
    >
      <div className="network-import-top-row">
        <label className="network-import-file-btn">
          <Upload size={14} aria-hidden="true" />选择 JSON 文件
          <input type="file" accept=".json,application/json,text/plain" onChange={event => void handleImportFile(event)} />
        </label>
        <div className="network-proxy-protocol-group" role="radiogroup" aria-label="导入模式">
          <button type="button" role="radio" aria-checked={importMode === "merge"} className={importMode === "merge" ? "is-active" : ""} onClick={() => setImportMode("merge")}>合并更新</button>
          <button type="button" role="radio" aria-checked={importMode === "replace"} className={importMode === "replace" ? "is-active" : ""} onClick={() => setImportMode("replace")}>覆盖代理池</button>
        </div>
      </div>
      <label className="network-import-textarea-label">
        代理地址或 JSON 内容
        <textarea
          className="network-import-textarea"
          rows={6}
          value={importText}
          onChange={event => { setImportFileError(""); setImportText(event.target.value); }}
          placeholder={`粘贴空格/换行分隔的代理（自动匹配面板名称）：\nhttp://user:pass@1.2.3.4:4082 socks5://127.0.0.1:10808\n或：香港节点,http://127.0.0.1:7890`}
          spellCheck={false}
        />
      </label>
      <p className="network-pool-hint">账密仅在本机加密保存，导出文件不包含账密。{panelHostMap.size > 0 ? `已加载 ${panelHostMap.size} 个面板地址用于自动命名。` : "未检测到已保存面板地址，未匹配项默认使用 IP:端口命名。"}</p>
      {importText.trim() && !parsedImport.error && (
        <>
          <p className="network-import-summary">
            已识别 <strong>{parsedImport.items.length}</strong> 条有效代理{parsedImport.skipped > 0 ? `，已跳过 ${parsedImport.skipped} 条` : ""}。
          </p>
          {parsedImport.items.length > 0 && (
            <ul className="network-import-preview" aria-label="解析预览">
              {parsedImport.items.map((item, idx) => (
                <li key={`${item.url}-${idx}`}>
                  <span className="network-import-preview-name">
                    <strong>{item.name}</strong>
                    {item.matchedPanel && <em className="network-pool-badge is-active">匹配面板</em>}
                    {Boolean(item.username || item.password) && <em className="network-pool-badge is-proto">含账密</em>}
                  </span>
                  <span className="network-import-preview-url">{item.url}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {parsedImport.notes.length > 0 && (
        <ul className="network-import-notes">
          {parsedImport.notes.map((note, idx) => <li key={idx}>{note}</li>)}
        </ul>
      )}
      {(importFileError || parsedImport.error) && (
        <p className="network-settings-error" role="alert">{importFileError || parsedImport.error}</p>
      )}
    </SharedDialog>
  );

  if (mobile && !supportsNetworkProxy) return <section className="mobile-network-settings mobile-network-unavailable" aria-label="网络代理">
    <article className="mobile-network-summary">
      <div className="mobile-network-summary-head">
        <span className="mobile-network-symbol"><Network size={22} aria-hidden="true" /></span>
        <div><h2>全局出站代理</h2><span className="mobile-network-platform"><Monitor size={12} aria-hidden="true" />需原生客户端</span></div>
      </div>
      <p className="mobile-network-description">为应用的云服务请求统一配置代理，并管理多个代理节点。</p>
      <div className="mobile-network-availability"><Info size={17} aria-hidden="true" /><div><strong>当前环境暂不支持配置</strong><p>浏览器预览不提供全局代理配置，请在桌面客户端或手机 App 中设置。</p></div></div>
    </article>
    <div className="mobile-network-help"><Wifi size={17} aria-hidden="true" /><div><h3>需要通过代理连接？</h3><p>可在设备的系统设置中配置网络代理或 VPN。</p></div></div>
  </section>;

  if (mobile) return <section className="mnet-page" aria-label="网络与代理">
    <div className="mnet-head">
      <span className="mnet-head-icon"><Network size={20} aria-hidden="true" /></span>
      <div className="mnet-head-copy"><strong>全局出站代理</strong><small>账号或功能单独配置的代理优先</small></div>
      <button type="button" className="mnet-refresh" aria-label="刷新代理池" disabled={!supportsNetworkProxy || busy} onClick={() => void load()}>
        {busyAction === "load" ? <LoaderCircle size={17} className="mobile-spin" aria-hidden="true" /> : <RotateCw size={17} aria-hidden="true" />}
      </button>
    </div>
    {!supportsNetworkProxy ? <p className="mnet-notice">网络代理仅支持桌面客户端与手机 App，浏览器预览不模拟代理状态。</p> : <>
      <div className="mnet-group">
        <div className="mnet-row">
          <span className="mnet-row-icon"><Globe2 size={19} aria-hidden="true" /></span>
          <span className="mnet-row-copy"><strong>启用全局出站代理</strong><small>关闭时不额外指定代理</small></span>
          <input type="checkbox" role="switch" aria-label="启用全局出站代理" checked={pool.enabled} disabled={busy} onChange={event => setPool(current => ({ ...current, enabled: event.target.checked }))} />
        </div>
        {drafts.length === 0
          ? <div className="mnet-empty">代理池为空，添加一个 HTTP / HTTPS / SOCKS5 代理后即可选择使用。</div>
          : drafts.map(proxy => (
            <div className={"mnet-row mnet-proxy-row" + (pool.selectedId === proxy.id ? " is-selected" : "")} key={proxy.id}>
              <label className="mnet-proxy-choice">
                <input type="radio" name="mnet-global-proxy" checked={pool.selectedId === proxy.id} onChange={() => setPool(current => ({ ...current, selectedId: proxy.id }))} aria-label={`使用${proxy.name || "未命名代理"}作为全局代理`} />
                <span className="mnet-proxy-copy">
                  <strong>{proxy.name || "未命名代理"}{pool.selectedId === proxy.id && <Check size={14} className="mnet-check" aria-hidden="true" />}</strong>
                  <small>{proxy.url || "未填写地址"} · {proxy.authConfigured ? "已配置账密" : "未配置账密"}{proxy.location ? ` · ${proxy.location}` : ""}{latencies[proxy.id] !== undefined ? ` · 延迟 ${latencies[proxy.id]} ms` : ""}</small>
                  {testErrors[proxy.id] && <small className="network-pool-test-error" role="alert">{testErrors[proxy.id]}</small>}
                </span>
              </label>
              <div className="mnet-proxy-actions">
                <button type="button" aria-label={`测试${proxy.name || "代理"}`} title="测试连接" disabled={!proxy.url || isTestingProxy(proxy.id)} onClick={() => void test(proxy)}>{isTestingProxy(proxy.id) ? <LoaderCircle size={15} className="mobile-spin" aria-hidden="true" /> : <Wifi size={15} aria-hidden="true" />}</button>
                <button type="button" aria-label={`编辑${proxy.name || "代理"}`} title="编辑" disabled={busy} onClick={() => edit(proxy)}><Pencil size={15} aria-hidden="true" /></button>
                <button type="button" className="is-danger" aria-label={`移除${proxy.name || "代理"}`} title="移出代理池" disabled={busy} onClick={() => remove(proxy.id)}><Trash2 size={15} aria-hidden="true" /></button>
              </div>
            </div>
          ))}
        <button type="button" className="mnet-row mnet-add-row" disabled={busy} onClick={addDraft}>
          <span className="mnet-row-icon"><Plus size={19} aria-hidden="true" /></span>
          <span className="mnet-row-copy"><strong>添加代理</strong><small>HTTP / HTTPS / SOCKS5，可选认证</small></span>
          <ChevronRight size={18} className="mnet-chevron" aria-hidden="true" />
        </button>
        <div className="mnet-row network-pool-mobile-transfer">
          <button type="button" className="secondary" disabled={batchTesting || !drafts.some(item => Boolean(item.url))} onClick={() => void testAll()}>{batchTesting ? <LoaderCircle size={14} className="mobile-spin" aria-hidden="true" /> : <Wifi size={14} aria-hidden="true" />}{batchTesting ? "测速中" : "批量测速"}</button>
          <button type="button" className="secondary" disabled={busy} onClick={openImport}><Upload size={14} aria-hidden="true" />批量导入</button>
          <button type="button" className="secondary" disabled={busy || !drafts.length} onClick={() => void exportProxies()}><Download size={14} aria-hidden="true" />导出</button>
        </div>
      </div>
      <button type="button" className="mnet-save" disabled={busy} onClick={() => void save()}>
        {busyAction === "save" ? <LoaderCircle size={16} className="mobile-spin" aria-hidden="true" /> : null}
        <span>{busyAction === "save" ? "保存中…" : "保存代理池"}</span>
      </button>
      <p className="mnet-save-note">更改在保存后对新连接生效；凭据仅在本机加密保存，不会写入 API 日志。</p>
      <details className="mnet-help">
        <summary><ShieldCheck size={15} aria-hidden="true" /> 代理优先级与说明</summary>
        <ol>
          <li><strong>账号/功能专属代理</strong>：该请求使用自己的代理。</li>
          <li><strong>全局代理池</strong>：没有专属代理且全局已开启时，使用当前选择项。</li>
          <li><strong>直连/系统网络</strong>：前两者都未启用时，不额外指定代理；系统代理或 VPN 仍可能生效。</li>
        </ol>
        <p>支持 HTTP、HTTPS、SOCKS5 / SOCKS5H / SOCKS4（含可选账密认证）。全局代理通过当前应用进程代理环境变量生效，应用启动的兼容子进程可能继承这些变量。</p>
      </details>
      <ToastNotice message={error && !draft ? error : message} tone={error && !draft ? "error" : undefined} />
      {draft && <SharedDialog sizeStorageKey="features/settings/network-settings-page/network-settings-page"
        title={drafts.some(item => item.id === draft.id) ? "编辑代理" : "添加代理"}
        subtitle="配置后自动保存到代理池。"
        icon={<Network size={18} aria-hidden="true" />}
        size="small"
        className="network-proxy-dialog"
        busy={busy}
        onClose={() => setDraft(null)}
        bodyClassName="network-proxy-dialog-body"
        footer={<><button type="button" className="secondary" onClick={() => setDraft(null)}>取消</button><button type="button" className="primary" disabled={busy} onClick={() => void applyDraft()}>{drafts.some(item => item.id === draft.id) ? "应用修改" : "加入代理池"}</button></>}
      >
        <div className="network-proxy-credentials">
          <label>名称<input value={draft.name} onChange={event => updateDraft(draft.id, { name: event.target.value })} maxLength={80} placeholder="例如：v2rayN / 香港节点" autoFocus /></label>
          <div className="network-proxy-host-port">
            <label>IP / 主机<input value={draft.host} onChange={event => handleHostInput(draft.id, event.target.value)} placeholder="127.0.0.1 或粘贴完整代理地址" autoComplete="off" /></label>
            <label>端口<input value={draft.port} onChange={event => updateDraft(draft.id, { port: event.target.value.replace(/\D/g, "") })} inputMode="numeric" maxLength={5} placeholder="10808" /></label>
          </div>
          <div className="network-proxy-protocol-field">
            <span>协议</span>
            <div className="network-proxy-protocol-group" role="radiogroup" aria-label="代理协议">
              {PROXY_PROTOCOLS.map(item => (
                <button
                  key={item.value}
                  type="button"
                  role="radio"
                  aria-checked={draft.protocol === item.value}
                  title={item.title}
                  className={draft.protocol === item.value ? "is-active" : ""}
                  onClick={() => updateDraft(draft.id, { protocol: item.value })}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="network-pool-editor-actions">
          <button type="button" className="secondary" disabled={ipLookupBusy || !draft.host.trim()} onClick={() => void lookupDraftHost()}>{ipLookupBusy ? <LoaderCircle size={14} className="mobile-spin" /> : <MapPin size={14} />}{ipLookupBusy ? "查询中" : "查询归属地"}</button>
        </div>
        {ipLookupText && <p className="network-ip-lookup-result" role="status"><MapPin size={13} aria-hidden="true" /><span>归属地：{ipLookupText}</span></p>}
        {ipLookupError && <p className="network-ip-lookup-result is-error" role="alert">{ipLookupError}</p>}
        <div className="network-proxy-credentials"><label>账号（可选）<input value={draft.username} onChange={event => updateDraft(draft.id, { username: event.target.value })} autoComplete="off" placeholder={draft.authConfigured ? "已保存，留空保留" : "无账号请留空"} /></label><label>密码（可选）<SecretField key={draft.id} secretLabel="代理密码" value={draft.password} reveal={draft.authConfigured && pool.proxies.some(item => item.id === draft.id) ? () => networkClient.revealPassword(draft.id) : undefined} onChange={event => updateDraft(draft.id, { password: event.target.value })} autoComplete="new-password" placeholder={draft.authConfigured ? "已保存，留空保留" : "无密码请留空"} /></label></div>
        <p className="network-pool-hint">支持 HTTP / HTTPS / SOCKS5 / SOCKS4（支持粘贴完整 URL 自动拆分）。凭据仅在本机加密保存。{draft.url && !shareLinkScheme ? `当前地址：${draft.url}` : ""}</p>
        {shareLinkHint && <p className="network-settings-notice" role="status">{shareLinkHint}</p>}
        {error && <p className="network-settings-error" role="alert">{error}</p>}
      </SharedDialog>}
      {importDialog}
    </>}
  </section>;

  return <section className={`settings-grid settings-list network-settings${mobile ? " mobile-network-settings" : ""}`}>
    <div className="network-settings-heading"><div><h2><Network size={18} />全局出站代理</h2><p>为应用出站请求指定默认代理。账号或功能单独配置的代理优先；未单独配置时使用这里选择的代理。</p></div><button type="button" className="secondary" onClick={() => void load()} disabled={!supportsNetworkProxy || busy}>{busyAction === "load" ? <LoaderCircle size={14} className="spin" /> : <RotateCw size={14} />}{busyAction === "load" ? "刷新中" : "刷新"}</button></div>
    {!supportsNetworkProxy ? <p className="network-settings-notice">网络代理设置仅支持桌面客户端与手机 App，浏览器预览版不会模拟代理状态。</p> : <>
      <div className="network-settings-card">
        <div className="network-pool-toolbar"><label className="network-proxy-toggle"><input type="checkbox" role="switch" checked={pool.enabled} onChange={event => setPool(current => ({ ...current, enabled: event.target.checked }))} /><span><strong>启用全局出站代理</strong><small>从下方代理池中选择默认代理；关闭时不额外指定代理</small></span></label><div className="network-pool-toolbar-actions"><button type="button" className="secondary" onClick={() => void testAll()} disabled={batchTesting || !drafts.some(item => Boolean(item.url))}>{batchTesting ? <LoaderCircle size={14} className="spin" /> : <Wifi size={14} />}{batchTesting ? "测速中" : "批量测速"}</button><button type="button" className="secondary" onClick={openImport} disabled={busy}><Upload size={14} />批量导入</button><button type="button" className="secondary" onClick={() => void exportProxies()} disabled={busy || !drafts.length}><Download size={14} />导出</button><button type="button" className="secondary" onClick={addDraft} disabled={busy}><Plus size={14} />添加代理</button></div></div>
        {drafts.length === 0 ? <div className="network-pool-empty">代理池为空。添加一个 HTTP / HTTPS / SOCKS5 代理后即可选择使用。</div> : <div className="network-pool-list" role="radiogroup" aria-label="选择全局代理">
          {drafts.map(proxy => {
            const isSelected = pool.selectedId === proxy.id;
            const protoMatch = proxy.url.match(/^([a-z0-9]+):\/\//i);
            const protoLabel = protoMatch ? protoMatch[1].toUpperCase() : "";
            const latency = latencies[proxy.id];
            const testError = testErrors[proxy.id];
            const isRowTesting = isTestingProxy(proxy.id);
            return <article className={`network-pool-item${isSelected ? " is-selected" : ""}`} key={proxy.id}>
              <label className="network-pool-choice"><input type="radio" name="global-proxy-choice" checked={isSelected} onChange={() => setPool(current => ({ ...current, selectedId: proxy.id }))} /><span className="network-pool-details"><span className="network-pool-title"><strong>{proxy.name || "未命名代理"}</strong>{protoLabel && <em className="network-pool-badge is-proto">{protoLabel}</em>}{isSelected && <em className="network-pool-badge is-active">当前选择</em>}{latency !== undefined && <span className="network-pool-latency">{latency} ms</span>}</span><span className="network-pool-subline"><span className="network-pool-url">{proxy.url || "未填写地址"}</span><span className="network-pool-auth-tag">{proxy.authConfigured ? "已配置账密" : "未配置账密"}</span>{proxy.location && <span className="network-pool-location-tag" title={proxy.location}><MapPin size={11} aria-hidden="true" />{proxy.location}</span>}</span>{testError && <small className="network-pool-test-error" role="alert">{testError}</small>}</span></label>
              <div className="network-pool-item-actions"><button type="button" className="secondary network-pool-test-btn" aria-label={`测试${proxy.name || "代理"}`} title="测试连接" disabled={!proxy.url || isRowTesting} onClick={() => void test(proxy)}>{isRowTesting ? <LoaderCircle size={13} className="spin" /> : <Wifi size={13} />}{isRowTesting ? "测试中" : "测试"}</button><button type="button" className="secondary network-pool-icon-btn" aria-label={`编辑${proxy.name || "代理"}`} title="编辑" disabled={busy} onClick={() => edit(proxy)}><Pencil size={13} /></button><button type="button" className="secondary danger network-pool-icon-btn" aria-label={`移除${proxy.name || "代理"}`} title="移出代理池" disabled={busy} onClick={() => remove(proxy.id)}><Trash2 size={13} /></button></div>
            </article>;
          })}
        </div>}
        <div className="network-proxy-actions"><span className="network-pool-summary">共 {drafts.length} 个代理 · {pool.enabled ? "全局代理已启用" : "全局代理未启用"}</span><button type="button" className="primary" disabled={busy} onClick={() => void save()}>{busyAction === "save" ? <LoaderCircle size={14} className="spin" /> : <Save size={14} />}{busyAction === "save" ? "保存中" : "保存代理池"}</button></div>
      </div>
      <div className="network-priority-card"><h3><ShieldCheck size={15} />代理优先级</h3><ol><li><strong>账号/功能专属代理</strong><span>该请求使用自己的代理。</span></li><li><strong>全局代理池</strong><span>没有专属代理且全局已开启时，使用当前选择项。</span></li><li><strong>直连/系统网络</strong><span>前两者都未启用时，不额外指定代理；操作系统代理或 VPN 仍可能生效。</span></li></ol><p>支持 HTTP、HTTPS、SOCKS5 / SOCKS5H / SOCKS4（含可选账密认证，兼容 v2rayN、Clash、sing-box 等）。代理认证信息在本机加密保存，代理地址和认证信息不会写入 API 日志。全局代理使用当前应用进程代理环境变量，应用启动的兼容子进程可能继承这些变量。设置对新建连接生效。</p></div>
      <ToastNotice message={error && !draft ? error : message} tone={error && !draft ? "error" : undefined} />
      {draft && <SharedDialog sizeStorageKey="features/settings/network-settings-page/network-settings-page"
        title={drafts.some(item => item.id === draft.id) ? "编辑代理" : "添加代理"}
        subtitle="配置后自动保存到代理池。"
        icon={<Network size={18} aria-hidden="true" />}
        size="small"
        className="network-proxy-dialog"
        busy={busy}
        onClose={() => setDraft(null)}
        bodyClassName="network-proxy-dialog-body"
        footer={<><button type="button" className="secondary" onClick={() => setDraft(null)}>取消</button><button type="button" className="primary" disabled={busy} onClick={() => void applyDraft()}>{drafts.some(item => item.id === draft.id) ? "应用修改" : "加入代理池"}</button></>}
      >
        <div className="network-proxy-credentials">
          <label>名称<input value={draft.name} onChange={event => updateDraft(draft.id, { name: event.target.value })} maxLength={80} placeholder="例如：v2rayN / 香港节点" autoFocus /></label>
          <div className="network-proxy-host-port">
            <label>IP / 主机<input value={draft.host} onChange={event => handleHostInput(draft.id, event.target.value)} placeholder="127.0.0.1 或粘贴完整代理地址" autoComplete="off" /></label>
            <label>端口<input value={draft.port} onChange={event => updateDraft(draft.id, { port: event.target.value.replace(/\D/g, "") })} inputMode="numeric" maxLength={5} placeholder="10808" /></label>
          </div>
          <div className="network-proxy-protocol-field">
            <span>协议</span>
            <div className="network-proxy-protocol-group" role="radiogroup" aria-label="代理协议">
              {PROXY_PROTOCOLS.map(item => (
                <button
                  key={item.value}
                  type="button"
                  role="radio"
                  aria-checked={draft.protocol === item.value}
                  title={item.title}
                  className={draft.protocol === item.value ? "is-active" : ""}
                  onClick={() => updateDraft(draft.id, { protocol: item.value })}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="network-pool-editor-actions">
          {!mobile && <button type="button" className="secondary" disabled={busy} onClick={() => void detect()}>{busyAction === "detect" ? <LoaderCircle size={14} className="spin" /> : <ScanSearch size={14} />}{busyAction === "detect" ? "检测中" : "检测本机代理"}</button>}
          <button type="button" className="secondary" disabled={ipLookupBusy || !draft.host.trim()} onClick={() => void lookupDraftHost()}>{ipLookupBusy ? <LoaderCircle size={14} className="spin" /> : <MapPin size={14} />}{ipLookupBusy ? "查询中" : "查询归属地"}</button>
          {!mobile && candidates.map((candidate, index) => <button type="button" className="network-candidate-chip" key={`${candidate.url}-${index}`} onClick={() => applyCandidate(candidate)}>{candidate.url}<small>{candidate.source}{candidate.enabled ? " · 运行中/已启用" : ""}</small></button>)}
        </div>
        {ipLookupText && <p className="network-ip-lookup-result" role="status"><MapPin size={13} aria-hidden="true" /><span>归属地：{ipLookupText}</span></p>}
        {ipLookupError && <p className="network-ip-lookup-result is-error" role="alert">{ipLookupError}</p>}
        <div className="network-proxy-credentials"><label>账号（可选）<input value={draft.username} onChange={event => updateDraft(draft.id, { username: event.target.value })} autoComplete="off" placeholder={draft.authConfigured ? "已保存，留空保留" : "无账号请留空"} /></label><label>密码（可选）<SecretField key={draft.id} secretLabel="代理密码" value={draft.password} reveal={draft.authConfigured && pool.proxies.some(item => item.id === draft.id) ? () => networkClient.revealPassword(draft.id) : undefined} onChange={event => updateDraft(draft.id, { password: event.target.value })} autoComplete="new-password" placeholder={draft.authConfigured ? "已保存，留空保留" : "无密码请留空"} /></label></div>
        <p className="network-pool-hint">支持 HTTP / HTTPS / SOCKS5 / SOCKS4（支持粘贴完整 URL 自动拆分）。凭据仅在本机加密保存。{draft.url && !shareLinkScheme ? `当前地址：${draft.url}` : ""}</p>
        {shareLinkHint && <p className="network-settings-notice" role="status">{shareLinkHint}</p>}
        {error && <p className="network-settings-error" role="alert">{error}</p>}
      </SharedDialog>}
      {importDialog}
    </>}
  </section>;
}
