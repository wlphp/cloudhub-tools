import { useCallback, useEffect, useMemo, useState, type FormEvent, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  Activity,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Globe,
  History,
  MapPin,
  RefreshCw,
  Search,
  Server,
  Trash2,
  X,
} from "lucide-react";
import { runningInTauri, runningOnPhone } from "../../platform/api";
import {
  ipLocationClient,
  type EgressProbeItem,
  type EgressProbeReport,
  type IpChannelItem,
  type IpChannelReport,
} from "../../platform/clients/ip-location";
import { ToastNotice } from "../../shared/ToastNotice";
import { SharedDialog } from "../../shared/SharedDialog";
import { useDialogDocument } from "../../shared/DialogDocument";
import { PLUGIN_PAGE_HEAD_EXTRA_ID } from "./PluginSurface";
import { EgressMonitorDialog } from "./EgressMonitorDialog";
import type {
  EgressMonitorConfig,
  EgressMonitorSnapshot,
} from "../../platform/clients/ip-location";
import {
  locationAddress,
  queryLocation,
  removeLocation,
  useIpLocations,
} from "../servers/ip-location-store";
import {
  IP_LOOKUP_NODES,
  normalizeIpInput,
  type IpLookupNode,
  type IpNodeRegion,
} from "./ipLookupNodes";
import "./ip-lookup.css";

const IP_HISTORY_STORAGE_KEY = "cloudhub.ip-lookup.history";
const MAX_HISTORY_ITEMS = 20;

interface IpHistoryEntry {
  ip: string;
  checkedAt: number;
  summary?: string;
}

type RegionFilter = "all" | IpNodeRegion;

interface EgressIpGroup {
  ip: string;
  count: number;
  nodes: string[];
  location?: string;
  isp?: string;
  extra?: string;
}

function summarizeRegionGroups(items: EgressProbeItem[]): EgressIpGroup[] {
  const map = new Map<string, EgressIpGroup>();
  for (const item of items) {
    if (!item.ok || !item.ip) continue;
    const existing = map.get(item.ip);
    if (existing) {
      existing.count += 1;
      existing.nodes.push(item.name);
      if (!existing.location && item.location) existing.location = item.location;
      if (!existing.isp && item.isp) existing.isp = item.isp;
      if (!existing.extra && item.extra) existing.extra = item.extra;
    } else {
      map.set(item.ip, {
        ip: item.ip,
        count: 1,
        nodes: [item.name],
        location: item.location,
        isp: item.isp,
        extra: item.extra,
      });
    }
  }
  return [...map.values()].sort((a, b) => b.count - a.count);
}

interface ChannelRegionSummary {
  okCount: number;
  totalCount: number;
  primaryLocation?: string;
  primaryIsp?: string;
  primaryAsn?: string;
  primaryExtra?: string;
  avgLatencyMs?: number;
}

function summarizeChannelRegion(items: IpChannelItem[]): ChannelRegionSummary {
  const okItems = items.filter((r) => r.ok);
  const primaryLocation = okItems.find((r) => r.location?.trim())?.location?.trim();
  const primaryIsp = okItems.find((r) => r.isp?.trim())?.isp?.trim();
  const primaryAsn = okItems.find((r) => r.asn?.trim())?.asn?.trim();
  const primaryExtra = okItems.find((r) => r.extra?.trim())?.extra?.trim();
  const avgLatencyMs =
    okItems.length > 0
      ? Math.round(okItems.reduce((sum, r) => sum + r.latencyMs, 0) / okItems.length)
      : undefined;
  return {
    okCount: okItems.length,
    totalCount: items.length,
    primaryLocation,
    primaryIsp,
    primaryAsn,
    primaryExtra,
    avgLatencyMs,
  };
}

function readHistory(): IpHistoryEntry[] {
  try {
    const raw = localStorage.getItem(IP_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const list: IpHistoryEntry[] = [];
    for (const item of parsed) {
      if (typeof item === "string") {
        const ip = normalizeIpInput(item);
        if (ip && !seen.has(ip)) {
          seen.add(ip);
          list.push({ ip, checkedAt: 0 });
        }
      } else if (item && typeof item === "object" && "ip" in item) {
        const obj = item as { ip?: unknown; checkedAt?: unknown; summary?: unknown };
        const ip = typeof obj.ip === "string" ? normalizeIpInput(obj.ip) : null;
        if (ip && !seen.has(ip)) {
          seen.add(ip);
          list.push({
            ip,
            checkedAt: typeof obj.checkedAt === "number" ? obj.checkedAt : 0,
            summary: typeof obj.summary === "string" ? obj.summary : undefined,
          });
        }
      }
      if (list.length >= MAX_HISTORY_ITEMS) break;
    }
    return list;
  } catch {
    return [];
  }
}

function saveHistory(items: IpHistoryEntry[]) {
  try {
    localStorage.setItem(IP_HISTORY_STORAGE_KEY, JSON.stringify(items.slice(0, MAX_HISTORY_ITEMS)));
  } catch {
    /* 忽略本地存储写入异常 */
  }
}

const REGION_LABELS: Record<IpNodeRegion, string> = {
  domestic: "国内",
  overseas: "国外",
};

export function IpLookupPlugin() {
  const actionDocument = useDialogDocument();
  const [headExtraTarget, setHeadExtraTarget] = useState<HTMLElement | null>(null);
  const [monitorDialogOpen, setMonitorDialogOpen] = useState(false);
  const [monitorSnapshot, setMonitorSnapshot] = useState<EgressMonitorSnapshot | null>(null);
  const [monitorBusy, setMonitorBusy] = useState(false);
  const [monitorError, setMonitorError] = useState("");
  const [ipInput, setIpInput] = useState("");
  const [regionFilter, setRegionFilter] = useState<RegionFilter>("all");
  const [nodeSearch, setNodeSearch] = useState("");
  const [onlyCarryIp, setOnlyCarryIp] = useState(false);
  const [history, setHistory] = useState<IpHistoryEntry[]>(readHistory);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [activeQueryIp, setActiveQueryIp] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [egressLoading, setEgressLoading] = useState(false);
  const [egressError, setEgressError] = useState<string | null>(null);
  const [egressReport, setEgressReport] = useState<EgressProbeReport | null>(null);
  const [egressDetailsOpen, setEgressDetailsOpen] = useState(true);

  const [channelLoading, setChannelLoading] = useState(false);
  const [channelError, setChannelError] = useState<string | null>(null);
  const [channelReport, setChannelReport] = useState<IpChannelReport | null>(null);
  const [channelDetailsOpen, setChannelDetailsOpen] = useState(true);

  const locationStore = useIpLocations();
  const normalizedIp = useMemo(() => normalizeIpInput(ipInput), [ipInput]);
  const hasInvalidInput = ipInput.trim().length > 0 && normalizedIp === null;

  const displayIp = normalizedIp ?? activeQueryIp;
  const baotaAddress = displayIp ? locationAddress(displayIp) : "";
  const baotaState = baotaAddress ? locationStore.entries.get(baotaAddress) : undefined;
  const baotaData = baotaState?.data;
  const baotaLoading = Boolean(baotaState?.loading);

  const domesticCount = useMemo(
    () => IP_LOOKUP_NODES.filter((n) => n.region === "domestic").length,
    [],
  );
  const overseasCount = useMemo(
    () => IP_LOOKUP_NODES.filter((n) => n.region === "overseas").length,
    [],
  );

  const filteredNodes = useMemo(() => {
    const keyword = nodeSearch.trim().toLowerCase();
    return IP_LOOKUP_NODES.filter((node) => {
      if (regionFilter !== "all" && node.region !== regionFilter) return false;
      if (onlyCarryIp && !node.buildTargetUrl) return false;
      if (!keyword) return true;
      const haystack = [
        node.name,
        node.officialUrl,
        node.description,
        REGION_LABELS[node.region],
        ...node.tags,
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(keyword);
    });
  }, [regionFilter, nodeSearch, onlyCarryIp]);

  const domesticNodes = useMemo(
    () => filteredNodes.filter((n) => n.region === "domestic"),
    [filteredNodes],
  );
  const overseasNodes = useMemo(
    () => filteredNodes.filter((n) => n.region === "overseas"),
    [filteredNodes],
  );

  const activeChannelReport =
    channelReport && baotaAddress && channelReport.ip === baotaAddress ? channelReport : null;

  const channelSummary = useMemo(() => {
    if (!activeChannelReport) return null;
    const domesticItems = activeChannelReport.results.filter((r) => r.region === "domestic");
    const overseasItems = activeChannelReport.results.filter((r) => r.region === "overseas");
    const domestic = summarizeChannelRegion(domesticItems);
    const overseas = summarizeChannelRegion(overseasItems);
    const totalOk = domestic.okCount + overseas.okCount;
    const totalChannels = activeChannelReport.results.length;
    const headline =
      [domestic.primaryLocation || overseas.primaryLocation, domestic.primaryIsp || overseas.primaryIsp]
        .filter(Boolean)
        .join(" · ") || (totalOk > 0 ? "已获取归属地" : "暂未获取到归属地");
    return {
      domestic,
      overseas,
      totalOk,
      totalChannels,
      headline,
    };
  }, [activeChannelReport]);

  const egressSummary = useMemo(() => {
    if (!egressReport) return null;
    const domesticItems = egressReport.results.filter((r) => r.region === "domestic");
    const overseasItems = egressReport.results.filter((r) => r.region === "overseas");
    const domesticGroups = summarizeRegionGroups(domesticItems);
    const overseasGroups = summarizeRegionGroups(overseasItems);
    const domesticOk = domesticItems.filter((r) => r.ok).length;
    const overseasOk = overseasItems.filter((r) => r.ok).length;
    const totalOk = domesticOk + overseasOk;
    const primaryDomestic = domesticGroups[0]?.ip;
    const primaryOverseas = overseasGroups[0]?.ip;

    let verdict = "部分节点不可达，请查看下方明细";
    let verdictTone: "split" | "unified" | "partial" = "partial";
    if (primaryDomestic && primaryOverseas) {
      if (primaryDomestic !== primaryOverseas) {
        verdict = "分流生效：国内与国外流量走不同出口 IP";
        verdictTone = "split";
      } else {
        verdict = "全局单一出口：国内外节点返回相同 IP";
        verdictTone = "unified";
      }
    } else if (totalOk > 0) {
      verdict = primaryDomestic
        ? "仅国内探测节点可达"
        : "仅国外探测节点可达";
    }

    return {
      domesticTotal: domesticItems.length,
      overseasTotal: overseasItems.length,
      domesticOk,
      overseasOk,
      totalOk,
      totalNodes: egressReport.results.length,
      domesticGroups,
      overseasGroups,
      verdict,
      verdictTone,
    };
  }, [egressReport]);

  const pushHistory = (ip: string, summary?: string) => {
    setHistory((prev) => {
      const existing = prev.find((item) => item.ip === ip);
      const entry: IpHistoryEntry = {
        ip,
        checkedAt: Date.now(),
        summary: summary ?? existing?.summary,
      };
      const next = [entry, ...prev.filter((item) => item.ip !== ip)].slice(0, MAX_HISTORY_ITEMS);
      saveHistory(next);
      return next;
    });
  };

  const removeHistoryItem = (ip: string) => {
    setHistory((prev) => {
      const next = prev.filter((item) => item.ip !== ip);
      saveHistory(next);
      return next;
    });
  };

  const handleOpenExternal = (url: string, event?: MouseEvent) => {
    if (event) event.stopPropagation();
    if (normalizedIp) pushHistory(normalizedIp);
    if (runningInTauri) {
      if (event) event.preventDefault();
      const openTask = runningOnPhone
        ? openUrl(url)
        : ipLocationClient.openExternal(url).catch(() => openUrl(url));
      void openTask.catch((err) => {
        const reason = err instanceof Error ? err.message : String(err);
        setToast(reason ? `打开外部链接失败：${reason}` : "打开外部链接失败，请重试");
      });
      return;
    }
    if (!event) {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  };

  const handleCopy = async (text: string, id: string, label = "内容") => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setToast(`已复制${label}`);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === id ? null : prev));
      }, 1600);
    } catch {
      setToast("复制失败，请手动复制");
    }
  };

  const runAllChannels = async (target: string) => {
    setChannelLoading(true);
    setChannelError(null);
    try {
      const report = await ipLocationClient.queryChannels(target);
      setChannelReport(report);
    } catch (err) {
      setChannelError(err instanceof Error ? err.message : "全渠道查询失败");
    } finally {
      setChannelLoading(false);
    }
  };

  const handleBaotaQuery = async (targetRaw?: string) => {
    const target = targetRaw ?? normalizedIp;
    if (!target) {
      setToast("请先输入有效的 IPv4 或 IPv6 地址");
      return;
    }
    setIpInput(target);
    setActiveQueryIp(target);
    pushHistory(target);
    await Promise.all([queryLocation(target), runAllChannels(target)]);
  };

  useEffect(() => {
    if (!baotaAddress) return;
    let summary = "";
    if (baotaData?.found && baotaData.location) {
      const loc = baotaData.location;
      summary =
        (typeof loc.display === "string" && loc.display.trim()) ||
        [loc.country, loc.province, loc.city, loc.isp]
          .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
          .join(" · ");
    } else if (activeChannelReport) {
      const hit = activeChannelReport.results.find((r) => r.ok && r.location);
      if (hit?.location) {
        summary = [hit.location, hit.isp].filter(Boolean).join(" · ");
      }
    }
    if (!summary) return;
    setHistory((prev) => {
      const idx = prev.findIndex((item) => item.ip === baotaAddress);
      if (idx === -1 || prev[idx].summary === summary) return prev;
      const next = [...prev];
      next[idx] = { ...next[idx], summary };
      saveHistory(next);
      return next;
    });
  }, [baotaAddress, baotaData, activeChannelReport]);

  const handleBaotaRefresh = async () => {
    if (!baotaAddress) return;
    await removeLocation(baotaAddress);
    await Promise.all([queryLocation(baotaAddress), runAllChannels(baotaAddress)]);
  };

  const handleProbeEgress = async () => {
    if (egressLoading) return;
    setEgressLoading(true);
    setEgressError(null);
    setEgressDetailsOpen(true);
    try {
      const report = await ipLocationClient.probeEgress();
      setEgressReport(report);
    } catch (err) {
      setEgressError(err instanceof Error ? err.message : "批量探测本地出口 IP 失败，请重试");
    } finally {
      setEgressLoading(false);
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!normalizedIp) {
      setToast("请输入有效的 IPv4 或 IPv6 地址");
      return;
    }
    void handleBaotaQuery(normalizedIp);
  };

  const handleSelectIp = (ip: string) => {
    setIpInput(ip);
    setActiveQueryIp(ip);
  };

  const clearHistory = () => {
    setHistory([]);
    saveHistory([]);
  };

  const renderChannelRegionBox = (
    title: string,
    region: IpNodeRegion,
    summary: ChannelRegionSummary,
  ) => {
    const meta = [summary.primaryIsp, summary.primaryAsn, summary.primaryExtra]
      .filter(Boolean)
      .join(" · ");

    return (
      <div className={`ip-egress-region-box is-${region}`}>
        <div className="ip-egress-region-head">
          <span className={`ip-node-badge is-${region}`}>{title}</span>
          <span className="ip-egress-region-stat">
            {summary.okCount}/{summary.totalCount} 渠道可用
          </span>
        </div>
        {summary.okCount === 0 ? (
          <p className="ip-egress-region-empty">该地区渠道均未返回有效归属地</p>
        ) : (
          <div className="ip-channel-region-body">
            <div className="ip-channel-region-loc">
              {summary.primaryLocation || "暂无详细归属地"}
            </div>
            {meta && <div className="ip-egress-ip-meta">{meta}</div>}
            {summary.avgLatencyMs != null && (
              <div className="ip-egress-hit-count">平均耗时 {summary.avgLatencyMs} ms</div>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderEgressRegionBox = (
    title: string,
    region: IpNodeRegion,
    okCount: number,
    totalCount: number,
    groups: EgressIpGroup[],
  ) => (
    <div className={`ip-egress-region-box is-${region}`}>
      <div className="ip-egress-region-head">
        <span className={`ip-node-badge is-${region}`}>{title}</span>
        <span className="ip-egress-region-stat">
          {okCount}/{totalCount} 节点可用
        </span>
      </div>
      {groups.length === 0 ? (
        <p className="ip-egress-region-empty">未能测出有效出口 IP</p>
      ) : (
        <div className="ip-egress-ip-list">
          {groups.map((group) => (
            <div className="ip-egress-ip-row" key={group.ip}>
              <div className="ip-egress-ip-main">
                <code className="ip-lookup-code is-strong">{group.ip}</code>
                <span className="ip-egress-hit-count" title={group.nodes.join("、")}>
                  {group.count} 个节点一致
                </span>
              </div>
              {(group.location || group.isp || group.extra) && (
                <div className="ip-egress-ip-meta">
                  {[group.location, group.isp, group.extra].filter(Boolean).join(" · ")}
                </div>
              )}
              <div className="ip-egress-ip-actions">
                <button
                  type="button"
                  className="ip-lookup-mini-btn"
                  onClick={() => handleSelectIp(group.ip)}
                  title="填入顶部输入框，下方所有节点可直接携带此 IP 跳转"
                >
                  填入上方查询
                </button>
                <button
                  type="button"
                  className="ip-node-icon-btn"
                  onClick={() => void handleCopy(group.ip, `egress-${region}-${group.ip}`, "IP 地址")}
                  aria-label={`复制 ${group.ip}`}
                  title="复制 IP"
                >
                  {copiedId === `egress-${region}-${group.ip}` ? (
                    <Check size={13} aria-hidden="true" />
                  ) : (
                    <Copy size={13} aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  const renderNodeCard = (node: IpLookupNode) => {
    const carryUrl = normalizedIp && node.buildTargetUrl ? node.buildTargetUrl(normalizedIp) : null;
    const isBaota = Boolean(node.supportsInlineQuery);

    return (
      <article className="ip-node-card" key={node.id}>
        <div className="ip-node-head">
          <div className="ip-node-title-row">
            <h4 className="ip-node-name">{node.name}</h4>
            <div className="ip-node-badges">
              <span className={`ip-node-badge is-${node.region}`}>
                {REGION_LABELS[node.region]}
              </span>
              {node.supportsEgressProbe && (
                <span className="ip-node-badge is-neutral">支持测出口</span>
              )}
              {isBaota && <span className="ip-node-badge is-neutral">内置直查</span>}
            </div>
          </div>
          <p className="ip-node-desc">{node.description}</p>
        </div>

        <div className="ip-node-url-bar">
          <span className="ip-node-url-label">官网</span>
          <a
            className="ip-node-url-link"
            href={node.officialUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => handleOpenExternal(node.officialUrl, e)}
            title={`打开官网：${node.officialUrl}`}
          >
            <span>{node.officialUrl}</span>
            <ExternalLink size={12} aria-hidden="true" />
          </a>
          <button
            type="button"
            className="ip-node-icon-btn"
            onClick={() => void handleCopy(node.officialUrl, `${node.id}-official`, "官网地址")}
            aria-label={`复制 ${node.name} 官网地址`}
            title="复制官网地址"
          >
            {copiedId === `${node.id}-official` ? (
              <Check size={13} aria-hidden="true" />
            ) : (
              <Copy size={13} aria-hidden="true" />
            )}
          </button>
        </div>

        <div className="ip-node-footer">
          <div className="ip-node-tags">
            {node.tags.slice(0, 2).map((tag) => (
              <span className="ip-node-tag" key={tag}>
                {tag}
              </span>
            ))}
          </div>
          <div className="ip-node-actions">
            <button
              type="button"
              className="ip-lookup-btn is-sm"
              onClick={() => handleOpenExternal(node.officialUrl)}
              title={`直接打开官网：${node.officialUrl}`}
            >
              <ExternalLink size={12} aria-hidden="true" />
              打开官网
            </button>
            {isBaota ? (
              <button
                type="button"
                className="ip-lookup-btn is-sm is-primary"
                disabled={!normalizedIp || baotaLoading}
                onClick={() => void handleBaotaQuery()}
                title={normalizedIp ? `使用宝塔接口直查 ${normalizedIp}` : "请先在顶部输入有效 IP"}
              >
                {baotaLoading ? (
                  <RefreshCw size={12} className="spin" aria-hidden="true" />
                ) : (
                  <MapPin size={12} aria-hidden="true" />
                )}
                直查
              </button>
            ) : node.buildTargetUrl ? (
              <button
                type="button"
                className={`ip-lookup-btn is-sm${carryUrl ? " is-primary" : ""}`}
                disabled={!carryUrl}
                onClick={() => {
                  if (carryUrl) handleOpenExternal(carryUrl);
                }}
                title={
                  carryUrl
                    ? `携带 ${normalizedIp} 跳转至：${carryUrl}`
                    : "请先在顶部输入有效的 IP 地址"
                }
              >
                <ExternalLink size={12} aria-hidden="true" />
                携带 IP 查询
              </button>
            ) : null}
          </div>
        </div>
      </article>
    );
  };

  const refreshMonitorSnapshot = useCallback(async () => {
    try {
      const next = await ipLocationClient.monitorSnapshot(300);
      setMonitorSnapshot(next);
      setMonitorError("");
    } catch (err) {
      setMonitorError(err instanceof Error ? err.message : "读取出口监测状态失败");
    }
  }, []);

  useEffect(() => {
    setHeadExtraTarget(actionDocument.getElementById(PLUGIN_PAGE_HEAD_EXTRA_ID));
  }, [actionDocument]);

  useEffect(() => {
    void refreshMonitorSnapshot();
  }, [refreshMonitorSnapshot]);

  useEffect(() => {
    if (!monitorDialogOpen && !monitorSnapshot?.running && !monitorSnapshot?.probing) {
      return;
    }
    const intervalMs = monitorSnapshot?.probing ? 1500 : 4000;
    const timer = window.setInterval(() => {
      void refreshMonitorSnapshot();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [monitorDialogOpen, monitorSnapshot?.running, monitorSnapshot?.probing, refreshMonitorSnapshot]);

  const handleUpdateMonitorConfig = async (nextConfig: EgressMonitorConfig) => {
    setMonitorBusy(true);
    try {
      const next = await ipLocationClient.monitorUpdate(nextConfig);
      setMonitorSnapshot(next);
      setMonitorError("");
      setToast(next.config.enabled ? `已开启实时出口监测（每 ${next.config.intervalSecs} 秒）` : "已暂停实时出口监测");
    } catch (err) {
      setMonitorError(err instanceof Error ? err.message : "更新出口监测策略失败");
    } finally {
      setMonitorBusy(false);
    }
  };

  const handleMonitorProbeNow = async () => {
    setMonitorBusy(true);
    try {
      const next = await ipLocationClient.monitorProbeNow(monitorSnapshot?.config.scope);
      setMonitorSnapshot(next);
      setMonitorError("");
    } catch (err) {
      setMonitorError(err instanceof Error ? err.message : "立即出口检测失败");
    } finally {
      setMonitorBusy(false);
    }
  };

  const handleClearMonitorLogs = async () => {
    setMonitorBusy(true);
    try {
      const next = await ipLocationClient.monitorClear();
      setMonitorSnapshot(next);
      setMonitorError("");
      setToast("已清空出口监测日志");
    } catch (err) {
      setMonitorError(err instanceof Error ? err.message : "清空出口监测日志失败");
    } finally {
      setMonitorBusy(false);
    }
  };

  const latestMonitorLog = monitorSnapshot?.logs[0];

  const renderHeadExtra = () => (
    <div className="ip-monitor-head-entry">
      {(latestMonitorLog?.domesticIp || latestMonitorLog?.overseasIp) && (
        <span
          className="ip-monitor-head-latest"
          title={`最近监测：国内 ${latestMonitorLog?.domesticIp ?? "—"} / 国外 ${latestMonitorLog?.overseasIp ?? "—"}`}
        >
          <span>出口 {latestMonitorLog?.domesticIp ?? latestMonitorLog?.overseasIp}</span>
        </span>
      )}
      <button
        type="button"
        className={
          monitorSnapshot?.running
            ? "secondary ip-monitor-head-btn is-running"
            : "secondary ip-monitor-head-btn"
        }
        onClick={() => {
          setMonitorDialogOpen(true);
          void refreshMonitorSnapshot();
        }}
        title="配置实时流量出口 IP 监测策略、查看趋势折线图与监测日志"
      >
        <span
          className={`ip-monitor-status-dot ${monitorSnapshot?.running ? "running" : "idle"}`}
          aria-hidden="true"
        />
        <Activity size={14} aria-hidden="true" />
        <span>实时监测</span>
        <span className="ip-monitor-head-meta">
          {monitorSnapshot?.running
            ? `${monitorSnapshot.config.intervalSecs}s`
            : monitorSnapshot?.totalLogs
              ? `${monitorSnapshot.totalLogs} 条`
              : "未开启"}
        </span>
      </button>
    </div>
  );

  return (
    <section className="ip-lookup">
      {headExtraTarget && createPortal(renderHeadExtra(), headExtraTarget)}
      {monitorDialogOpen && (
        <EgressMonitorDialog
          snapshot={
            monitorSnapshot ?? {
              config: { enabled: false, intervalSecs: 60, scope: "both", recordMode: "all" },
              running: false,
              probing: false,
              logs: [],
              totalLogs: 0,
            }
          }
          busy={monitorBusy}
          error={monitorError}
          onClose={() => setMonitorDialogOpen(false)}
          onRefresh={() => void refreshMonitorSnapshot()}
          onUpdateConfig={handleUpdateMonitorConfig}
          onProbeNow={handleMonitorProbeNow}
          onClearLogs={handleClearMonitorLogs}
        />
      )}
      {/* 顶部工作区：IP 输入 + 宝塔直查 + 一键测本地出口 */}
      <div className="ip-lookup-panel ip-lookup-hero">
        <form className="ip-lookup-form" onSubmit={handleSubmit}>
          <div className={`ip-lookup-input-box${hasInvalidInput ? " is-invalid" : ""}`}>
            <Globe size={15} className="ip-lookup-input-icon" aria-hidden="true" />
            <input
              type="text"
              value={ipInput}
              onChange={(e) => setIpInput(e.target.value)}
              placeholder="输入要查询的 IPv4 / IPv6 地址（如 144.202.49.117）"
              aria-label="目标 IP 地址"
              spellCheck={false}
              autoComplete="off"
            />
            {ipInput && (
              <button
                type="button"
                className="ip-lookup-clear-btn"
                onClick={() => setIpInput("")}
                aria-label="清空 IP 输入"
                title="清空"
              >
                <X size={14} aria-hidden="true" />
              </button>
            )}
          </div>
          <div className="ip-lookup-hero-actions">
            <button
              type="submit"
              className="ip-lookup-btn ip-lookup-submit"
              disabled={!normalizedIp || channelLoading || baotaLoading}
              title="并发查询国内外 10 个 IP 归属地渠道并汇总对比"
            >
              {channelLoading || baotaLoading ? (
                <RefreshCw size={14} className="spin" aria-hidden="true" />
              ) : (
                <MapPin size={14} aria-hidden="true" />
              )}
              {channelLoading || baotaLoading ? "查询中…" : "查询归属"}
            </button>
            <button
              type="button"
              className="ip-lookup-btn is-primary ip-lookup-submit"
              disabled={egressLoading}
              onClick={() => void handleProbeEgress()}
              title="并发探测国内与国外共 13 个出口节点，汇总本机当前流量出口 IP"
            >
              {egressLoading ? (
                <RefreshCw size={14} className="spin" aria-hidden="true" />
              ) : (
                <Activity size={14} aria-hidden="true" />
              )}
              {egressLoading ? "正在探测…" : egressReport ? "重测本地出口" : "一键测本地出口"}
            </button>
            <button
              type="button"
              className="ip-lookup-btn ip-lookup-submit"
              onClick={() => setHistoryOpen(true)}
              title="查看历史查询记录"
            >
              <History size={14} aria-hidden="true" />
              历史记录
              {history.length > 0 && (
                <span className="ip-lookup-history-badge">{history.length}</span>
              )}
            </button>
          </div>
        </form>

        {history.length > 0 && (
          <div className="ip-lookup-quick-row">
            <div className="ip-lookup-history">
              <span className="ip-lookup-quick-label">
                <History size={12} aria-hidden="true" />
                历史
              </span>
              <div className="ip-lookup-history-items">
                {history.map((item) => (
                  <button
                    key={item.ip}
                    type="button"
                    className={`ip-lookup-chip${normalizedIp === item.ip ? " is-active" : ""}`}
                    onClick={() => handleSelectIp(item.ip)}
                    title={item.summary || "点击填入该 IP（暂无归属摘要）"}
                  >
                    {item.ip}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="ip-lookup-link-btn"
                onClick={clearHistory}
                title="清空查询历史"
              >
                清空
              </button>
            </div>
          </div>
        )}

        {hasInvalidInput && (
          <p className="ip-lookup-hint is-error" role="alert">
            请输入有效的 IPv4 或 IPv6 地址（例如 144.202.49.117 或 2001:4860:4860::8888）；仍可直接点击下方节点官网或测试本地出口。
          </p>
        )}
      </div>

      {/* 本地流量出口批量测试汇总 */}
      {(egressLoading || egressError || (egressReport && egressSummary)) && (
        <section className="ip-lookup-panel ip-egress-panel" aria-live="polite">
          <header className="ip-egress-head">
            <div className="ip-egress-title">
              <Activity size={15} aria-hidden="true" />
              <strong>本地流量出口 IP 汇总</strong>
              {egressSummary && (
                <span className={`ip-egress-verdict is-${egressSummary.verdictTone}`}>
                  {egressSummary.verdict}
                </span>
              )}
            </div>
            <div className="ip-egress-head-meta">
              {egressReport?.localIp && (
                <span className="ip-egress-meta-item">
                  内网地址：<code>{egressReport.localIp}</code>
                </span>
              )}
              {egressReport && (
                <span className="ip-egress-meta-item">
                  {new Date(egressReport.checkedAt).toLocaleTimeString("zh-CN")} · 成功{" "}
                  {egressSummary?.totalOk}/{egressSummary?.totalNodes}
                </span>
              )}
              {egressReport && (
                <button
                  type="button"
                  className="ip-lookup-mini-btn"
                  onClick={() => setEgressDetailsOpen((v) => !v)}
                >
                  {egressDetailsOpen ? (
                    <>
                      <ChevronUp size={13} aria-hidden="true" />
                      收起明细
                    </>
                  ) : (
                    <>
                      <ChevronDown size={13} aria-hidden="true" />
                      展开明细
                    </>
                  )}
                </button>
              )}
            </div>
          </header>

          {egressError && (
            <p className="ip-lookup-hint is-error" role="alert">
              {egressError}
            </p>
          )}

          {egressLoading && !egressReport && (
            <p className="ip-lookup-hint">正在并发探测国内（宝塔 IP 库 / IPIP.NET / CIP.cc / B站 / 腾讯 / 网易）与国外（IP.me / IPPure / Ping0 / IPinfo / Cloudflare 等）共 13 个节点…</p>
          )}

          {egressSummary && egressReport && (
            <>
              <div className="ip-egress-summary-grid">
                {renderEgressRegionBox(
                  "国内节点汇总",
                  "domestic",
                  egressSummary.domesticOk,
                  egressSummary.domesticTotal,
                  egressSummary.domesticGroups,
                )}
                {renderEgressRegionBox(
                  "国外节点汇总",
                  "overseas",
                  egressSummary.overseasOk,
                  egressSummary.overseasTotal,
                  egressSummary.overseasGroups,
                )}
              </div>

              {egressDetailsOpen && (
                <div className="ip-egress-table-wrap">
                  <table className="ip-egress-table">
                    <thead>
                      <tr>
                        <th>探测节点</th>
                        <th>地区</th>
                        <th>出口 IP</th>
                        <th>归属地 / 运营商 / 风控</th>
                        <th className="is-right">耗时 / 状态</th>
                      </tr>
                    </thead>
                    <tbody>
                      {egressReport.results.map((item) => (
                        <tr key={item.nodeId} className={item.ok ? "" : "is-failed"}>
                          <td className="is-name">{item.name}</td>
                          <td>
                            <span className={`ip-node-badge is-${item.region}`}>
                              {REGION_LABELS[item.region]}
                            </span>
                          </td>
                          <td className="is-mono">
                            {item.ok && item.ip ? (
                              <span className="ip-egress-cell-ip">
                                <span>{item.ip}</span>
                                <button
                                  type="button"
                                  className="ip-node-icon-btn"
                                  onClick={() => handleSelectIp(item.ip!)}
                                  title="填入顶部输入框"
                                  aria-label={`填入 ${item.ip}`}
                                >
                                  <Search size={12} aria-hidden="true" />
                                </button>
                                <button
                                  type="button"
                                  className="ip-node-icon-btn"
                                  onClick={() =>
                                    void handleCopy(item.ip!, `row-${item.nodeId}`, "IP 地址")
                                  }
                                  title="复制 IP"
                                  aria-label={`复制 ${item.ip}`}
                                >
                                  {copiedId === `row-${item.nodeId}` ? (
                                    <Check size={12} aria-hidden="true" />
                                  ) : (
                                    <Copy size={12} aria-hidden="true" />
                                  )}
                                </button>
                              </span>
                            ) : (
                              <span className="ip-egress-muted">—</span>
                            )}
                          </td>
                          <td className="is-info">
                            {item.ok ? (
                              [item.location, item.isp, item.extra].filter(Boolean).join(" · ") || (
                                <span className="ip-egress-muted">仅返回 IP</span>
                              )
                            ) : (
                              <span className="ip-egress-err-text">{item.error || "探测失败"}</span>
                            )}
                          </td>
                          <td className="is-right is-mono">
                            <span className={item.ok ? "ip-egress-latency" : "ip-egress-err-text"}>
                              {item.ok ? `${item.latencyMs} ms` : "失败"}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </section>
      )}

      {/* IP 归属地汇总与全渠道对比（对齐本地流量出口汇总布局） */}
      {baotaAddress && (channelLoading || channelError || activeChannelReport) && (
        <section className="ip-lookup-panel ip-egress-panel" aria-live="polite">
          <header className="ip-egress-head">
            <div className="ip-egress-head-title">
              <MapPin size={15} className="ip-egress-icon" aria-hidden="true" />
              <strong>IP 归属地汇总</strong>
              <code className="ip-lookup-code is-strong">{baotaAddress}</code>
              <button
                type="button"
                className="ip-node-icon-btn"
                onClick={() => void handleCopy(baotaAddress, "channel-ip", "IP 地址")}
                title="复制 IP"
                aria-label={`复制 ${baotaAddress}`}
              >
                {copiedId === "channel-ip" ? (
                  <Check size={12} aria-hidden="true" />
                ) : (
                  <Copy size={12} aria-hidden="true" />
                )}
              </button>
              {channelSummary && (
                <span
                  className={`ip-egress-verdict ${
                    channelSummary.totalOk > 0 ? "is-unified" : "is-partial"
                  }`}
                >
                  {channelSummary.headline}
                </span>
              )}
            </div>
            <div className="ip-egress-head-meta">
              {activeChannelReport && (
                <span className="ip-egress-meta-item">
                  {new Date(activeChannelReport.checkedAt).toLocaleTimeString("zh-CN")} · 成功{" "}
                  {channelSummary?.totalOk}/{channelSummary?.totalChannels}
                </span>
              )}
              <button
                type="button"
                className="ip-lookup-mini-btn"
                disabled={channelLoading || baotaLoading}
                onClick={() => void handleBaotaRefresh()}
                title="重新并发查询所有渠道"
              >
                <RefreshCw
                  size={12}
                  className={channelLoading || baotaLoading ? "spin" : ""}
                  aria-hidden="true"
                />
                重查
              </button>
              {activeChannelReport && (
                <button
                  type="button"
                  className="ip-lookup-mini-btn"
                  onClick={() => setChannelDetailsOpen((v) => !v)}
                >
                  {channelDetailsOpen ? (
                    <>
                      <ChevronUp size={13} aria-hidden="true" />
                      收起明细
                    </>
                  ) : (
                    <>
                      <ChevronDown size={13} aria-hidden="true" />
                      展开明细
                    </>
                  )}
                </button>
              )}
            </div>
          </header>

          {channelError && (
            <p className="ip-lookup-hint is-error" role="alert">
              {channelError}
            </p>
          )}

          {channelLoading && !activeChannelReport && (
            <p className="ip-lookup-hint">正在并发查询国内外 10 个 IP 归属地渠道…</p>
          )}

          {channelSummary && activeChannelReport && (
            <>
              <div className="ip-egress-summary-grid">
                {renderChannelRegionBox("国内渠道汇总", "domestic", channelSummary.domestic)}
                {renderChannelRegionBox("国外渠道汇总", "overseas", channelSummary.overseas)}
              </div>

              {channelDetailsOpen && (
                <div className="ip-egress-table-wrap">
                  <table className="ip-egress-table">
                    <thead>
                      <tr>
                        <th>查询渠道</th>
                        <th>地区</th>
                        <th>归属地</th>
                        <th>运营商 / ASN</th>
                        <th className="is-right">耗时 / 状态</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeChannelReport.results.map((item) => (
                        <tr key={item.channelId} className={item.ok ? "" : "is-failed"}>
                          <td className="is-name">{item.name}</td>
                          <td>
                            <span className={`ip-node-badge is-${item.region}`}>
                              {REGION_LABELS[item.region]}
                            </span>
                          </td>
                          <td className="is-info">
                            {item.ok ? (
                              item.location || <span className="ip-egress-muted">暂无</span>
                            ) : (
                              <span className="ip-egress-err-text">{item.error || "查询失败"}</span>
                            )}
                          </td>
                          <td className="is-info">
                            {item.ok ? (
                              [item.isp, item.asn, item.extra].filter(Boolean).join(" · ") || (
                                <span className="ip-egress-muted">—</span>
                              )
                            ) : (
                              <span className="ip-egress-muted">—</span>
                            )}
                          </td>
                          <td className="is-right is-mono">
                            <span className={item.ok ? "ip-egress-latency" : "ip-egress-err-text"}>
                              {item.ok ? `${item.latencyMs} ms` : "失败"}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </section>
      )}

      {/* 节点筛选工具栏 */}
      <div className="ip-lookup-toolbar">
        <div className="ip-lookup-segmented" role="tablist" aria-label="检测节点地区筛选">
          <button
            type="button"
            role="tab"
            aria-selected={regionFilter === "all"}
            className={regionFilter === "all" ? "is-active" : ""}
            onClick={() => setRegionFilter("all")}
          >
            全部 ({IP_LOOKUP_NODES.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={regionFilter === "domestic"}
            className={regionFilter === "domestic" ? "is-active" : ""}
            onClick={() => setRegionFilter("domestic")}
          >
            国内检测 ({domesticCount})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={regionFilter === "overseas"}
            className={regionFilter === "overseas" ? "is-active" : ""}
            onClick={() => setRegionFilter("overseas")}
          >
            国外检测 ({overseasCount})
          </button>
        </div>

        <div className="ip-lookup-toolbar-right">
          <div className="ip-lookup-search-box">
            <Search size={14} aria-hidden="true" />
            <input
              type="search"
              value={nodeSearch}
              onChange={(e) => setNodeSearch(e.target.value)}
              placeholder="筛选节点名称、域名或标签…"
              aria-label="筛选 IP 检测节点"
            />
          </div>

          <label className="ip-lookup-checkbox">
            <input
              type="checkbox"
              checked={onlyCarryIp}
              onChange={(e) => setOnlyCarryIp(e.target.checked)}
            />
            <span>仅看支持携带 IP</span>
          </label>
        </div>
      </div>

      {/* 节点分组列表 */}
      {filteredNodes.length === 0 ? (
        <div className="ip-lookup-panel ip-lookup-empty">
          <p>没有匹配的检测节点，请调整搜索关键词或地区筛选条件。</p>
        </div>
      ) : (
        <div className="ip-lookup-groups">
          {domesticNodes.length > 0 && (
            <section className="ip-lookup-group" aria-labelledby="ip-group-domestic">
              <header className="ip-lookup-group-head">
                <div className="ip-lookup-group-title">
                  <Server size={14} aria-hidden="true" />
                  <h3 id="ip-group-domestic">国内检测节点</h3>
                  <span className="ip-lookup-group-count">{domesticNodes.length}</span>
                </div>
                <span className="ip-lookup-group-sub">
                  国内视角归属地、三大运营商、分流测试与中文精准定位
                </span>
              </header>
              <div className="ip-lookup-grid">{domesticNodes.map(renderNodeCard)}</div>
            </section>
          )}

          {overseasNodes.length > 0 && (
            <section className="ip-lookup-group" aria-labelledby="ip-group-overseas">
              <header className="ip-lookup-group-head">
                <div className="ip-lookup-group-title">
                  <Globe size={14} aria-hidden="true" />
                  <h3 id="ip-group-overseas">国外检测节点</h3>
                  <span className="ip-lookup-group-count">{overseasNodes.length}</span>
                </div>
                <span className="ip-lookup-group-sub">
                  海外纯净度、风控评分、原生/广播识别、ASN/BGP 路由与黑名单审计
                </span>
              </header>
              <div className="ip-lookup-grid">{overseasNodes.map(renderNodeCard)}</div>
            </section>
          )}
        </div>
      )}

      {/* 默认收起的节点说明 */}
      <details className="ip-lookup-notes">
        <summary>节点与出口探测说明</summary>
        <ul>
          <li>
            <strong>一键测本地出口</strong>：并发请求国内（宝塔 IP 库、IPIP.NET、CIP.cc、B站、腾讯、网易）与国外（IP.me、IPPure、Ping0.cc、IPinfo.io、Cloudflare、ipify、icanhazip）共 13 个节点，自动对比并汇总国内外真实出口 IP。
          </li>
          <li>
            <strong>携带 IP 跳转</strong>：上方输入或从汇总中一键填入 IP 后，点击各节点卡片的「携带 IP 查询」即可直接带着该 IP 跳转到对应官网查看风控、ASN 或黑名单详情。
          </li>
        </ul>
      </details>

      <ToastNotice message={toast} onDismiss={() => setToast(null)} />

      {historyOpen && (
        <SharedDialog
          title="IP 查询历史记录"
          subtitle={`共保留最近 ${history.length} 条本地查询记录（最多 ${MAX_HISTORY_ITEMS} 条）`}
          icon={<History size={18} aria-hidden="true" />}
          size="small"
          sizeStorageKey="ip-lookup-history"
          onClose={() => setHistoryOpen(false)}
          footer={
            <div className="ip-history-dialog-footer">
              {history.length > 0 && (
                <button type="button" className="secondary" onClick={clearHistory}>
                  <Trash2 size={14} aria-hidden="true" />
                  清空全部
                </button>
              )}
              <button type="button" className="secondary" onClick={() => setHistoryOpen(false)}>
                关闭
              </button>
            </div>
          }
        >
          {history.length === 0 ? (
            <div className="ip-history-empty">
              <History size={22} aria-hidden="true" />
              <p>暂无 IP 查询历史记录</p>
              <small>查询归属地或携带 IP 跳转外部节点后，会自动记录到这里。</small>
            </div>
          ) : (
            <ul className="ip-history-list">
              {history.map((item) => (
                <li className="ip-history-item" key={item.ip}>
                  <div className="ip-history-item-main">
                    <div className="ip-history-item-top">
                      <code className="ip-lookup-code is-strong">{item.ip}</code>
                      {item.checkedAt > 0 && (
                        <span className="ip-history-time">
                          {new Date(item.checkedAt).toLocaleString("zh-CN")}
                        </span>
                      )}
                    </div>
                    {item.summary && <div className="ip-history-summary">{item.summary}</div>}
                  </div>
                  <div className="ip-history-item-actions">
                    <button
                      type="button"
                      className="ip-lookup-mini-btn"
                      onClick={() => {
                        handleSelectIp(item.ip);
                        setHistoryOpen(false);
                      }}
                    >
                      填入
                    </button>
                    <button
                      type="button"
                      className="ip-lookup-mini-btn"
                      onClick={() => {
                        setHistoryOpen(false);
                        void handleBaotaQuery(item.ip);
                      }}
                    >
                      查归属
                    </button>
                    <button
                      type="button"
                      className="ip-node-icon-btn"
                      onClick={() => void handleCopy(item.ip, `hist-${item.ip}`, "IP 地址")}
                      aria-label={`复制 ${item.ip}`}
                      title="复制 IP"
                    >
                      {copiedId === `hist-${item.ip}` ? (
                        <Check size={13} aria-hidden="true" />
                      ) : (
                        <Copy size={13} aria-hidden="true" />
                      )}
                    </button>
                    <button
                      type="button"
                      className="ip-node-icon-btn"
                      onClick={() => removeHistoryItem(item.ip)}
                      aria-label={`删除 ${item.ip}`}
                      title="删除此条记录"
                    >
                      <Trash2 size={13} aria-hidden="true" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </SharedDialog>
      )}
    </section>
  );
}
