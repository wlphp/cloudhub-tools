import { resourceKinds, homeShortcuts, formatHomeElapsed } from "./homeModel";
import { MonitorScopeGroups } from "./MonitorScopeGroups";
import { ToastNotice } from "../../shared/ToastNotice";
import { MultiSelectFilter } from "../../shared/MultiSelectFilter";
import { useEffect, useMemo, useRef, useState } from "react";
import { Activity, AlertOctagon, AlertTriangle, BellOff, BellRing, CheckCircle2, ChevronDown, ChevronRight, ChevronUp, Cloud, Database, ExternalLink, FolderOpen, HardDrive, Info, Layers, List, RefreshCw, ShieldAlert, Clock3, Layers3, Trash2, Search, Settings2, Star, ChartColumn, X } from "lucide-react";
import "./desktop-monitor-alerts.css";
import type { Account, LocalAsset } from "../../shared/types";
import { platformErrorMessage, runningInTauri } from "../../platform/api";
import { desktopPetClient, defaultPetSettings, petSeverityLabel, sortPetAlerts, type PetAlert, type PetSettings, type PetSnapshot } from "../../platform/clients/desktopPet";
import { useConfirmDialog } from "../../shared/useConfirmDialog";
import { PaginationBar } from "../../shared/PaginationBar";
import { SharedDialog } from "../../shared/SharedDialog";
import { resourcesClient } from "../../platform/clients/resources";
import { monitorAlertProductLabel } from "../../platform/clients/monitorAlerts";
import { useSoftwareCounts } from "./useSoftwareCounts";
import { applicationPreference, sortedApplications } from "../plugins/applicationCatalog";
import type { ApplicationPreferenceState } from "../plugins/useApplicationPreferences";

const emptySnapshot: PetSnapshot = { alerts: [], checkedAt: 0, lastError: null };

function Donut({ values, label }: { values: { label: string; value: number; color: string }[]; label: string }) {
  const total = values.reduce((sum, item) => sum + item.value, 0);
  let offset = 0;
  return <div className="desktop-overview-donut-wrap">
    <svg className="desktop-overview-donut" viewBox="0 0 120 120" role="img" aria-label={`${label}，共 ${total} 项`}>
      <circle cx="60" cy="60" r="48" fill="none" stroke="var(--jb-border)" strokeWidth="14" />
      {total > 0 && values.filter(item => item.value > 0).map(item => {
        const length = item.value / total * 301.59;
        const circle = <circle key={item.label} cx="60" cy="60" r="48" fill="none" stroke={item.color} strokeWidth="14" strokeDasharray={`${length} ${301.59 - length}`} strokeDashoffset={-offset} transform="rotate(-90 60 60)" />;
        offset += length;
        return circle;
      })}
      <text x="60" y="56" textAnchor="middle" className="desktop-overview-donut-total">{total}</text>
      <text x="60" y="74" textAnchor="middle" className="desktop-overview-donut-caption">{label}</text>
    </svg>
    <ul className="desktop-overview-legend">{values.map(item => <li key={item.label}><span><i style={{ background: item.color }} />{item.label}</span><strong>{item.value}</strong></li>)}</ul>
  </div>;
}

export function DesktopHomePage({ accounts, assets, applicationSettings, favoriteCount, panelCount, serverCount, onNavigate, onOpenSoftware }: { accounts: Account[]; assets: LocalAsset[]; applicationSettings: ApplicationPreferenceState; favoriteCount: number; panelCount: number; serverCount: number; onNavigate: (section: "accounts" | "resources" | "monitorAlerts" | "servers" | "flow" | "favorites" | "panels" | "certificates") => void; onOpenSoftware: (id?: string) => void }) {
  const [activeAlerts, setActiveAlerts] = useState<number | null>(null);
  useEffect(() => {
    if (!runningInTauri) return;
    let active = true;
    void desktopPetClient.snapshot().then(snapshot => { if (active) setActiveAlerts(snapshot.alerts.filter(alert => alert.active).length); }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  const counts = resourceKinds.map(kind => ({ ...kind, value: kind.key === "other" ? assets.filter(asset => !["ecs", "swas", "domain", "oss"].includes(asset.resource_type)).length : assets.filter(asset => asset.resource_type === kind.key).length }));
  const shortcutCounts: Partial<Record<(typeof homeShortcuts)[number]["section"], number>> = { accounts: accounts.length, resources: assets.length, monitorAlerts: activeAlerts ?? undefined, servers: serverCount, favorites: favoriteCount, panels: panelCount };
  const providers = Array.from(accounts.reduce((map, account) => map.set(account.cloud_type, (map.get(account.cloud_type) ?? 0) + 1), new Map<string, number>())).sort((a, b) => b[1] - a[1]);
  const maxProviderCount = Math.max(1, ...providers.map(([, count]) => count));
  const homeApplications = useMemo(() => sortedApplications(applicationSettings.preferences).filter(app => applicationPreference(app, applicationSettings.preferences).home), [applicationSettings.preferences]);
  const homeApplicationIds = homeApplications.map(app => app.id).join(",");
  const { softwareCounts, softwareCountsLoaded } = useSoftwareCounts(homeApplicationIds);
  const now = Date.now();
  const latestFetch = assets.reduce((latest, asset) => Math.max(latest, asset.fetched_at || 0), 0);
  const softwareCountItems = homeApplications.flatMap(app => softwareCounts[app.id] ? [{ id: app.id, name: app.name, count: softwareCounts[app.id] }] : []);
  const maxSoftwareCount = Math.max(1, ...softwareCountItems.map(item => item.count));
  const formatFetchedAt = (timestamp: number) => timestamp > 0 ? new Date(timestamp).toLocaleString() : "暂无采集记录";
  return <section className="desktop-overview-page">
    <header className="desktop-overview-header"><div className="desktop-overview-home-heading"><div><span className="eyebrow">LOCAL CONSOLE</span><h1>首页</h1><p>云账号与本机已保存资源概况</p></div><div className="desktop-overview-collection-meta" aria-label="本机资源采集信息"><span><Clock3 size={14} aria-hidden="true" />最近采集</span><strong>{latestFetch ? `${formatFetchedAt(latestFetch)} · ${formatHomeElapsed(latestFetch, now)}` : "暂无采集记录"}</strong><small>仅统计本机已保存的采集记录</small></div></div></header>
    <div className="desktop-overview-kpis">
      <button type="button" onClick={() => onNavigate("accounts")}><span><Cloud size={17} />云账号</span><strong>{accounts.length}</strong><small>已启用 {accounts.filter(account => account.enabled).length}</small></button>
      <button type="button" onClick={() => onNavigate("resources")}><span><HardDrive size={17} />已保存资源</span><strong>{assets.length}</strong><small>本机资产清单</small></button>
      <button type="button" onClick={() => onNavigate("favorites")}><span><Star size={17} />已收藏</span><strong>{favoriteCount}</strong><small>已收藏的资源</small></button>
      <button type="button" onClick={() => onNavigate("monitorAlerts")}><span><BellRing size={17} />未解除预警</span><strong className="is-warning">{activeAlerts === null ? "—" : activeAlerts}</strong><small>{activeAlerts === null ? "本机监控状态" : "查看监控预警明细"}</small></button>
    </div>
    <div className="desktop-overview-grid">
      <article className="desktop-overview-card"><div className="desktop-overview-card-heading"><div><h2>资源类型分布</h2><p>按本机已保存的云资源统计</p></div><Database size={18} aria-hidden="true" /></div><Donut values={counts.map(({ label, value, color }) => ({ label, value, color }))} label="资源" /></article>
      <article className="desktop-overview-card"><div className="desktop-overview-card-heading"><div><h2>快捷入口</h2><p>常用管理页面 · 最多显示 8 项</p></div><Activity size={18} aria-hidden="true" /></div><div className="desktop-overview-shortcuts">{homeShortcuts.slice(0, 8).map(({ label, description, section, icon: Icon }) => <button type="button" key={section} title={label} onClick={() => onNavigate(section)}><Icon aria-hidden="true" /><strong>{label}</strong>{shortcutCounts[section] !== undefined && <em aria-label={`${shortcutCounts[section]}项`}>{shortcutCounts[section]}</em>}<span>{description}</span></button>)}</div></article>
    </div>
    <article className="desktop-overview-card desktop-overview-software-card"><div className="desktop-overview-card-heading"><div><h2>常用软件</h2><p>与移动端一致，按软件商店的首页显示设置</p></div><Layers3 size={18} aria-hidden="true" /></div>
      {homeApplications.length ? <div className="desktop-overview-software-grid">{homeApplications.map(app => { const Icon = app.icon; const count = softwareCounts[app.id]; return <button type="button" key={app.id} onClick={() => onOpenSoftware(app.id)} aria-label={`打开${app.name}${count === undefined ? "" : `，${count}项`}`}><Icon size={19} aria-hidden="true" /><span>{app.name}</span>{count !== undefined && count > 0 && <em>{count}</em>}</button>; })}</div> : <p className="desktop-overview-muted">暂无首页常用软件。<button type="button" className="desktop-overview-inline-link" onClick={() => onOpenSoftware()}>前往软件商店设置</button></p>}
    </article>
    <div className="desktop-overview-grid desktop-overview-details">
      <article className="desktop-overview-card"><div className="desktop-overview-card-heading"><div><h2>云厂商账号</h2><p>{providers.length} 个厂商 · {accounts.filter(account => !account.enabled).length} 个未启用</p></div><Layers3 size={18} aria-hidden="true" /></div>
        {providers.length ? <ul className="desktop-overview-provider-list" aria-label="云厂商账号数量分布">{providers.map(([provider, count]) => <li key={provider}><span>{provider}</span><div className="desktop-overview-provider-track" role="img" aria-label={`${provider}：${count} 个账号`}><i style={{ width: `${Math.max(4, count / maxProviderCount * 100)}%` }} /></div><strong>{count}</strong></li>)}</ul> : <p className="desktop-overview-muted">添加云账号后，这里会显示各厂商账号分布。</p>}
      </article>
      <article className="desktop-overview-card"><div className="desktop-overview-card-heading"><div><h2>软件数据统计</h2><p>首页常用软件中可读取的本地记录数量</p></div><ChartColumn size={18} aria-hidden="true" /></div>
        {softwareCountItems.length ? <ul className="desktop-overview-software-count-chart" aria-label="常用软件本地记录数量">{softwareCountItems.map(item => <li key={item.id}><span>{item.name}</span><div className="desktop-overview-software-count-track" role="img" aria-label={`${item.name}：${item.count} 项`}><i style={{ height: `${Math.max(3, item.count / maxSoftwareCount * 100)}%` }} /></div><strong>{item.count}</strong></li>)}</ul> : <p className="desktop-overview-muted">{softwareCountsLoaded ? "暂无可统计的软件记录" : "正在读取本地软件数量…"}</p>}
      </article>
    </div>
  </section>;
}

type AlertProductSection = PetAlert["section"];
const alertProductLabels: Record<AlertProductSection, string> = { panels: "面板", resources: "资源", certificates: "证书", notes: "备忘录" };

const monitoredAssetTypes = new Set(["ecs", "cvm", "lighthouse", "swas", "server", "instance", "domain", "rds", "redis"]);
const assetTypeLabels: Record<string, string> = { ecs: "服务器", cvm: "服务器", lighthouse: "轻量服务器", swas: "轻量服务器", server: "服务器", instance: "服务器", domain: "域名", rds: "云数据库", redis: "Redis", oss: "对象存储" };
const assetStrategyEnabled = (settings: PetSettings, resourceType: string) => {
  if (["ecs", "cvm", "server", "instance"].includes(resourceType)) return settings.servers;
  if (["lighthouse", "swas"].includes(resourceType)) return settings.lightServers;
  if (resourceType === "domain") return settings.domains;
  if (resourceType === "rds") return settings.databases;
  if (resourceType === "redis") return settings.redis;
  return false;
};
const assetAlertKey = (asset: LocalAsset) => `asset:${asset.account_id}:${asset.resource_type}:${asset.asset_key}`;
const assetDisplayName = (asset: LocalAsset) => ["InstanceName", "Name", "name", "DomainName", "BucketName"].map(key => asset.payload[key]).find(value => typeof value === "string" && value.trim()) as string | undefined ?? asset.asset_key;

type AlertViewMode = "list" | "by-product" | "by-severity";
type AlertSeverityFilterKey = "emergency" | "critical" | "warning" | "ignored";

function formatAlertDateTime(timestamp: number): string {
  if (!timestamp || !Number.isFinite(timestamp)) return "尚无记录";
  const date = new Date(timestamp * 1000);
  if (Number.isNaN(date.getTime())) return "尚无记录";
  return date.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function alertSeverityFilterKey(alert: PetAlert): AlertSeverityFilterKey {
  if (alert.active && alert.ignored) return "ignored";
  return alert.severity;
}

function alertGroupTone(alert: PetAlert): "emergency" | "critical" | "warning" | "ignored" | "recovered" {
  if (!alert.active) return "recovered";
  if (alert.ignored) return "ignored";
  return alert.severity;
}

export function DesktopMonitorAlertsPage({ onNavigate, accounts }: { onNavigate: (section: AlertProductSection) => void; accounts: Account[] }) {
  const [snapshot, setSnapshot] = useState<PetSnapshot>(emptySnapshot);
  const [status, setStatus] = useState<"active" | "recovered">("active");
  const [range, setRange] = useState<"today" | "yesterday" | "7days" | "all">("7days");
  const [productFilter, setProductFilter] = useState("all");
  const [severityFilters, setSeverityFilters] = useState<string[]>([]);
  const [keyword, setKeyword] = useState("");
  const [viewMode, setViewMode] = useState<AlertViewMode>("list");
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState(false);
  const [busyKey, setBusyKey] = useState("");
  const [error, setError] = useState("");
  const [clearing, setClearing] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set());
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [strategiesOpen, setStrategiesOpen] = useState(false);
  const [strategyLoading, setStrategyLoading] = useState(false);
  const [strategySaving, setStrategySaving] = useState("");
  const [strategyError, setStrategyError] = useState("");
  const [strategyQuery, setStrategyQuery] = useState("");
  const [strategyTypes, setStrategyTypes] = useState<string[]>([]);
  const [strategySettings, setStrategySettings] = useState<PetSettings>(defaultPetSettings);
  const [strategyAssets, setStrategyAssets] = useState<LocalAsset[]>([]);
  const { confirm, confirmationDialog } = useConfirmDialog();
  const selectAllRef = useRef<HTMLInputElement>(null);

  const clearSelectedAlerts = async () => {
    const keys = [...selectedKeys];
    if (!keys.length || clearing) return;
    const accepted = await confirm({ title: "清理所选预警", message: `将永久清理选中的 ${keys.length} 条预警记录，包括未解除或已解除记录。此操作无法撤销。`, confirmLabel: "清理所选" });
    if (!accepted) return;
    setClearing(true); setError("");
    try { setSnapshot(await desktopPetClient.clearSelected(keys)); setSelectedKeys(new Set()); }
    catch (reason) { setError(platformErrorMessage(reason, "清理预警失败，请稍后重试。")); }
    finally { setClearing(false); }
  };

  const batchIgnoreAlerts = async (keys: string[], ignored: boolean) => {
    if (!keys.length || busyKey || clearing) return;
    setBusyKey(keys.length === 1 ? keys[0] : "__batch__"); setError("");
    try {
      setSnapshot(await desktopPetClient.ignore(keys, ignored));
      if (keys.length > 1) setSelectedKeys(new Set());
    } catch (reason) {
      setError(platformErrorMessage(reason, "更新预警静音状态失败。"));
    } finally {
      setBusyKey("");
    }
  };

  const openStrategies = async () => {
    setStrategiesOpen(true); setStrategyLoading(true); setStrategyError(""); setStrategyQuery(""); setStrategyTypes([]);
    if (!runningInTauri) { setStrategyError("预警策略仅支持桌面客户端。"); setStrategyLoading(false); return; }
    try {
      const [settings, assets] = await Promise.all([desktopPetClient.settings(), resourcesClient.listLocal()]);
      setStrategySettings(settings); setStrategyAssets(assets);
    } catch (reason) { setStrategyError(platformErrorMessage(reason, "读取资产预警策略失败。")); }
    finally { setStrategyLoading(false); }
  };
  const toggleAssetStrategy = async (asset: LocalAsset, enabled: boolean) => {
    const key = assetAlertKey(asset);
    const excludedAssetAlerts = enabled ? strategySettings.excludedAssetAlerts.filter(item => item !== key) : [...strategySettings.excludedAssetAlerts, key];
    const next = { ...strategySettings, excludedAssetAlerts };
    setStrategySaving(key); setStrategyError("");
    try { await desktopPetClient.save(next); setStrategySettings(next); }
    catch (reason) { setStrategyError(platformErrorMessage(reason, "保存资产预警策略失败。")); }
    finally { setStrategySaving(""); }
  };
  const updateStrategySettings = async (patch: Partial<PetSettings>) => {
    const next = { ...strategySettings, ...patch };
    setStrategySaving("settings"); setStrategyError("");
    try { await desktopPetClient.save(next); setStrategySettings(next); }
    catch (reason) { setStrategyError(platformErrorMessage(reason, "保存预警策略失败。")); }
    finally { setStrategySaving(""); }
  };
  const refresh = async () => {
    if (!runningInTauri) { setError("浏览器预览无法读取本机运维预警，请在桌面客户端中查看。"); return; }
    setLoading(true); setError("");
    try { setSnapshot(await desktopPetClient.snapshot()); }
    catch (reason) { setError(platformErrorMessage(reason, "读取监控预警失败，请稍后重试。")); }
    finally { setLoading(false); }
  };
  const runInspection = async () => {
    if (!runningInTauri || checking) return;
    setChecking(true); setError("");
    try {
      await desktopPetClient.check();
      setSnapshot(await desktopPetClient.snapshot());
    } catch (reason) { setError(platformErrorMessage(reason, "立即巡检失败，请稍后重试。")); }
    finally { setChecking(false); }
  };
  useEffect(() => { void refresh(); }, []);

  const activeAlertsAll = useMemo(() => snapshot.alerts.filter(alert => alert.active), [snapshot.alerts]);
  const activeCount = activeAlertsAll.length;
  const emergencyCount = activeAlertsAll.filter(alert => !alert.ignored && alert.severity === "emergency").length;
  const criticalWarningCount = activeAlertsAll.filter(alert => !alert.ignored && (alert.severity === "critical" || alert.severity === "warning")).length;
  const ignoredCount = activeAlertsAll.filter(alert => alert.ignored).length;
  const recoveredCount = snapshot.alerts.filter(alert => !alert.active).length;

  const rangeAlerts = useMemo(() => {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() / 1000;
    const tomorrow = today + 86400;
    const start = range === "today" ? today : range === "yesterday" ? today - 86400 : range === "7days" ? today - 6 * 86400 : 0;
    const end = range === "yesterday" ? today : range === "today" ? tomorrow : Infinity;
    return snapshot.alerts.filter(alert => alert.updatedAt >= start && alert.updatedAt < end);
  }, [snapshot.alerts, range]);

  const statusAlerts = useMemo(() => sortPetAlerts(rangeAlerts.filter(alert => status === "active" ? alert.active : !alert.active)), [rangeAlerts, status]);
  const productCounts = useMemo(
    () => [...new Set(statusAlerts.map(monitorAlertProductLabel))].map(label => ({ label, count: statusAlerts.filter(alert => monitorAlertProductLabel(alert) === label).length })),
    [statusAlerts],
  );
  const severityFilterOptions = useMemo(() => {
    const defs: { value: AlertSeverityFilterKey; label: string }[] = status === "active"
      ? [
          { value: "emergency", label: "超级严重" },
          { value: "critical", label: "紧急" },
          { value: "warning", label: "提醒" },
          { value: "ignored", label: "已静音" },
        ]
      : [
          { value: "emergency", label: "超级严重" },
          { value: "critical", label: "紧急" },
          { value: "warning", label: "提醒" },
        ];
    return defs.map(item => ({
      ...item,
      count: statusAlerts.filter(alert => alertSeverityFilterKey(alert) === item.value).length,
    }));
  }, [statusAlerts, status]);

  const filteredAlerts = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    return statusAlerts.filter(alert => {
      if (productFilter !== "all" && monitorAlertProductLabel(alert) !== productFilter) return false;
      if (severityFilters.length > 0 && !severityFilters.includes(alertSeverityFilterKey(alert))) return false;
      if (query) {
        const hay = `${alert.title} ${alert.detail} ${monitorAlertProductLabel(alert)} ${petSeverityLabel(alert.severity)}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });
  }, [statusAlerts, productFilter, severityFilters, keyword]);

  const groupedAlerts = useMemo(() => {
    if (viewMode === "list") return [];
    const map = new Map<string, { id: string; label: string; tone?: string; alerts: PetAlert[] }>();
    if (viewMode === "by-severity") {
      const order: { id: string; label: string; tone: string }[] = status === "active"
        ? [
            { id: "emergency", label: "超级严重", tone: "emergency" },
            { id: "critical", label: "紧急", tone: "critical" },
            { id: "warning", label: "提醒", tone: "warning" },
            { id: "ignored", label: "已静音", tone: "ignored" },
          ]
        : [
            { id: "emergency", label: "原级别 · 超级严重", tone: "recovered" },
            { id: "critical", label: "原级别 · 紧急", tone: "recovered" },
            { id: "warning", label: "原级别 · 提醒", tone: "recovered" },
          ];
      for (const item of order) map.set(item.id, { ...item, alerts: [] });
      for (const alert of filteredAlerts) {
        const bucketKey = status === "active" ? alertSeverityFilterKey(alert) : alert.severity;
        map.get(bucketKey)?.alerts.push(alert);
      }
      return [...map.values()].filter(group => group.alerts.length > 0);
    }
    for (const alert of filteredAlerts) {
      const label = monitorAlertProductLabel(alert);
      const existing = map.get(label);
      if (existing) existing.alerts.push(alert);
      else map.set(label, { id: label, label, alerts: [alert] });
    }
    return [...map.values()];
  }, [filteredAlerts, viewMode, status]);

  const activeFilterCount = (productFilter !== "all" ? 1 : 0) + (severityFilters.length > 0 ? 1 : 0) + (keyword.trim() ? 1 : 0);
  const selectedFilteredAlerts = filteredAlerts.filter(alert => selectedKeys.has(alert.key));
  const selectedCount = selectedFilteredAlerts.length;
  const allSelected = filteredAlerts.length > 0 && selectedCount === filteredAlerts.length;
  const someSelected = selectedCount > 0 && !allSelected;
  useEffect(() => { if (selectAllRef.current) selectAllRef.current.indeterminate = someSelected; }, [someSelected]);
  const pageCount = Math.max(1, Math.ceil(filteredAlerts.length / pageSize));
  const safePage = Math.min(page, pageCount);
  const pageAlerts = filteredAlerts.slice((safePage - 1) * pageSize, safePage * pageSize);
  useEffect(() => { setSelectedKeys(current => new Set([...current].filter(key => snapshot.alerts.some(alert => alert.key === key)))); }, [snapshot.alerts]);
  const checkedLabel = formatAlertDateTime(snapshot.checkedAt);
  const assetTypes = [...new Set(strategyAssets.map(asset => asset.resource_type))].sort((a, b) => (assetTypeLabels[a] ?? a).localeCompare(assetTypeLabels[b] ?? b, "zh-CN"));
  const strategyTypeOptions = assetTypes.map(type => ({ value: type, label: assetTypeLabels[type] ?? type, count: strategyAssets.filter(asset => asset.resource_type === type).length }));
  const visibleStrategyAssets = strategyAssets.filter(asset => (strategyTypes.length === 0 || strategyTypes.includes(asset.resource_type)) && `${assetDisplayName(asset)} ${asset.asset_key} ${assetTypeLabels[asset.resource_type] ?? asset.resource_type} ${accounts.find(account => account.id === asset.account_id)?.account_name ?? ""}`.toLowerCase().includes(strategyQuery.trim().toLowerCase()));
  const selectableStrategyAssets = visibleStrategyAssets.filter(asset => monitoredAssetTypes.has(asset.resource_type) && assetStrategyEnabled(strategySettings, asset.resource_type));
  const allVisibleParticipating = selectableStrategyAssets.length > 0 && selectableStrategyAssets.every(asset => !strategySettings.excludedAssetAlerts.includes(assetAlertKey(asset)));
  const toggleVisibleStrategies = async (enabled: boolean) => {
    const visibleKeys = new Set(selectableStrategyAssets.map(assetAlertKey));
    const excludedAssetAlerts = enabled
      ? strategySettings.excludedAssetAlerts.filter(key => !visibleKeys.has(key))
      : [...new Set([...strategySettings.excludedAssetAlerts, ...visibleKeys])];
    const next = { ...strategySettings, excludedAssetAlerts };
    setStrategySaving("all"); setStrategyError("");
    try { await desktopPetClient.save(next); setStrategySettings(next); }
    catch (reason) { setStrategyError(platformErrorMessage(reason, "保存资产预警策略失败。")); }
    finally { setStrategySaving(""); }
  };

  const toggleGroupSelection = (keys: string[]) => {
    setSelectedKeys(current => {
      const next = new Set(current);
      const all = keys.length > 0 && keys.every(key => next.has(key));
      for (const key of keys) { if (all) next.delete(key); else next.add(key); }
      return next;
    });
  };

  const renderSeverityIcon = (tone: ReturnType<typeof alertGroupTone>) => {
    if (tone === "recovered") return <CheckCircle2 size={15} aria-hidden="true" />;
    if (tone === "ignored") return <BellOff size={15} aria-hidden="true" />;
    if (tone === "emergency") return <AlertOctagon size={15} aria-hidden="true" />;
    if (tone === "critical") return <AlertTriangle size={15} aria-hidden="true" />;
    return <Info size={15} aria-hidden="true" />;
  };

  const renderAlertRow = (alert: PetAlert) => {
    const expanded = expandedKeys.has(alert.key);
    const tone = alertGroupTone(alert);
    const isChecked = selectedKeys.has(alert.key);
    const productLabel = monitorAlertProductLabel(alert);
    const severityLabel = !alert.active ? "已解除" : alert.ignored ? "已静音" : petSeverityLabel(alert.severity);
    const updatedText = formatAlertDateTime(alert.updatedAt);
    return (
      <article key={alert.key} className={`monitor-alert-row tone-${tone}${isChecked ? " is-selected" : ""}${expanded ? " is-expanded" : ""}`}>
        <div className="monitor-alert-row-main">
          <input
            type="checkbox"
            className="monitor-alert-checkbox"
            aria-label={`选择预警：${alert.title}`}
            checked={isChecked}
            disabled={clearing || !!busyKey}
            onChange={event => setSelectedKeys(current => {
              const next = new Set(current);
              if (event.target.checked) next.add(alert.key);
              else next.delete(alert.key);
              return next;
            })}
          />
          <button
            type="button"
            className="monitor-alert-content-trigger"
            aria-expanded={expanded}
            onClick={() => setExpandedKeys(current => {
              const next = new Set(current);
              if (next.has(alert.key)) next.delete(alert.key);
              else next.add(alert.key);
              return next;
            })}
          >
            <span className={`monitor-alert-icon tone-${tone}`}>{renderSeverityIcon(tone)}</span>
            <div className="monitor-alert-copy">
              <div className="monitor-alert-title-line">
                <strong title={alert.title}>{alert.title}</strong>
                <span className="monitor-alert-product-badge">{productLabel}</span>
                <span className={`monitor-alert-severity-badge tone-${tone}`}>{severityLabel}</span>
                {alert.occurrences > 1 && <span className="monitor-alert-count-badge" title={`累计触发 ${alert.occurrences} 次`}>×{alert.occurrences}</span>}
              </div>
              {alert.detail && !expanded && <p className="monitor-alert-preview" title={alert.detail}>{alert.detail}</p>}
            </div>
          </button>
          <div className="monitor-alert-row-right">
            <time className="monitor-alert-time" dateTime={new Date(alert.updatedAt * 1000).toISOString()}>{updatedText}</time>
            <div className="monitor-alert-quick-actions">
              <button
                type="button"
                className="monitor-alert-quick-btn is-link"
                title={`前往${alertProductLabels[alert.section]}处理`}
                aria-label={`查看${alertProductLabels[alert.section]}：${alert.title}`}
                onClick={() => onNavigate(alert.section)}
              >
                <span>查看{alertProductLabels[alert.section]}</span>
                <ExternalLink size={12} aria-hidden="true" />
              </button>
              {alert.active && (
                <button
                  type="button"
                  className={`monitor-alert-quick-btn${alert.ignored ? " is-active" : ""}`}
                  title={alert.ignored ? "取消静音提醒" : "静音此条提醒"}
                  aria-label={alert.ignored ? `取消静音：${alert.title}` : `静音提醒：${alert.title}`}
                  disabled={!!busyKey || clearing}
                  onClick={() => void batchIgnoreAlerts([alert.key], !alert.ignored)}
                >
                  {alert.ignored ? <BellRing size={13} aria-hidden="true" /> : <BellOff size={13} aria-hidden="true" />}
                  <span>{busyKey === alert.key ? "处理中…" : alert.ignored ? "恢复提醒" : "静音"}</span>
                </button>
              )}
              <button
                type="button"
                className="monitor-alert-expand-btn"
                aria-expanded={expanded}
                aria-label={expanded ? "收起详情" : "展开详情"}
                title={expanded ? "收起详情" : "展开详情"}
                onClick={() => setExpandedKeys(current => {
                  const next = new Set(current);
                  if (next.has(alert.key)) next.delete(alert.key);
                  else next.add(alert.key);
                  return next;
                })}
              >
                {expanded ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
              </button>
            </div>
          </div>
        </div>
        {expanded && (
          <div className="monitor-alert-expanded">
            {alert.active && alert.ignored && (
              <div className="monitor-alert-muted-banner">
                <BellOff size={13} aria-hidden="true" />
                <span>该预警仍在持续监控中，但已静音，不再重复弹窗或气泡提醒。</span>
              </div>
            )}
            <p className="monitor-alert-detail-text">{alert.detail || "暂无详细描述"}</p>
            <div className="monitor-alert-meta-row">
              <span>首次发现：<strong>{formatAlertDateTime(alert.firstSeen)}</strong></span>
              <span>最近更新：<strong>{updatedText}</strong></span>
              <span>触发次数：<strong>{alert.occurrences} 次</strong></span>
            </div>
          </div>
        )}
      </article>
    );
  };

  return <section className="desktop-overview-page desktop-monitor-alerts-page">
    <header className="monitor-page-header">
      <div className="monitor-header-copy">
        <div className="monitor-header-title-row">
          <h1><BellRing size={19} aria-hidden="true" />监控预警</h1>
          <span className="monitor-header-checked"><Clock3 size={12} aria-hidden="true" />最近巡检：{checkedLabel}</span>
          {loading && <span className="monitor-header-syncing" role="status">同步中…</span>}
        </div>
        <p>实时汇总本机运维巡检、宝塔面板与云资源到期告警事件。</p>
      </div>
      <div className="monitor-page-actions">
        <button className="monitor-action-btn is-primary" type="button" disabled={checking || loading} onClick={() => void runInspection()}>
          <Activity size={14} className={checking ? "desktop-overview-spin" : undefined} aria-hidden="true" />
          <span>{checking ? "巡检中…" : "立即巡检"}</span>
        </button>
        <button className="monitor-action-btn" type="button" onClick={() => void openStrategies()}>
          <Settings2 size={14} aria-hidden="true" />
          <span>预警策略</span>
        </button>
        <button className="monitor-action-btn" type="button" disabled={loading || checking} onClick={() => void refresh()}>
          <RefreshCw size={14} className={loading ? "desktop-overview-spin" : undefined} aria-hidden="true" />
          <span>{loading ? "读取中…" : "刷新"}</span>
        </button>
      </div>
    </header>

    {error && <ToastNotice message={error} tone="error" />}
    {snapshot.lastError && !error && <p className="monitor-last-error" role="status">{snapshot.lastError}</p>}

    <div className="monitor-kpi-strip" role="group" aria-label="告警态势概览">
      <button
        type="button"
        className={`monitor-kpi-card${status === "active" && severityFilters.length === 0 ? " is-active" : ""}`}
        aria-pressed={status === "active" && severityFilters.length === 0}
        onClick={() => { setStatus("active"); setSeverityFilters([]); setProductFilter("all"); setPage(1); setSelectedKeys(new Set()); }}
      >
        <div className="monitor-kpi-label"><ShieldAlert size={14} aria-hidden="true" /><span>未解除预警</span></div>
        <div className="monitor-kpi-value-row"><strong>{activeCount}</strong><small>{ignoredCount > 0 ? `含 ${ignoredCount} 条已静音` : "全部激活中"}</small></div>
      </button>
      <button
        type="button"
        className={`monitor-kpi-card tone-emergency${status === "active" && severityFilters.length === 1 && severityFilters[0] === "emergency" ? " is-active" : ""}`}
        aria-pressed={status === "active" && severityFilters.length === 1 && severityFilters[0] === "emergency"}
        onClick={() => { setStatus("active"); setSeverityFilters(current => current.length === 1 && current[0] === "emergency" ? [] : ["emergency"]); setPage(1); setSelectedKeys(new Set()); }}
      >
        <div className="monitor-kpi-label"><AlertOctagon size={14} aria-hidden="true" /><span>超级严重</span></div>
        <div className="monitor-kpi-value-row"><strong>{emergencyCount}</strong><small>需立即处理</small></div>
      </button>
      <button
        type="button"
        className={`monitor-kpi-card tone-critical${status === "active" && severityFilters.length === 2 && severityFilters.includes("critical") && severityFilters.includes("warning") ? " is-active" : ""}`}
        aria-pressed={status === "active" && severityFilters.length === 2 && severityFilters.includes("critical") && severityFilters.includes("warning")}
        onClick={() => {
          setStatus("active");
          setSeverityFilters(current => current.length === 2 && current.includes("critical") && current.includes("warning") ? [] : ["critical", "warning"]);
          setPage(1);
          setSelectedKeys(new Set());
        }}
      >
        <div className="monitor-kpi-label"><AlertTriangle size={14} aria-hidden="true" /><span>紧急 / 提醒</span></div>
        <div className="monitor-kpi-value-row"><strong>{criticalWarningCount}</strong><small>到期与阈值预警</small></div>
      </button>
      <button
        type="button"
        className={`monitor-kpi-card tone-recovered${status === "recovered" ? " is-active" : ""}`}
        aria-pressed={status === "recovered"}
        onClick={() => { setStatus("recovered"); setSeverityFilters([]); setProductFilter("all"); setPage(1); setSelectedKeys(new Set()); }}
      >
        <div className="monitor-kpi-label"><CheckCircle2 size={14} aria-hidden="true" /><span>已解除历史</span></div>
        <div className="monitor-kpi-value-row"><strong>{recoveredCount}</strong><small>自动恢复记录</small></div>
      </button>
    </div>

    <section className="monitor-main-panel">
      <div className="monitor-top-bar">
        <div className="monitor-top-left">
          <div className="monitor-segmented" role="group" aria-label="预警状态切换">
            {([["active", "未解除", activeCount], ["recovered", "已解除", recoveredCount]] as const).map(([value, label, count]) => (
              <button
                type="button"
                key={value}
                className={status === value ? "is-active" : undefined}
                aria-pressed={status === value}
                onClick={() => { setStatus(value); setProductFilter("all"); setSeverityFilters([]); setPage(1); setSelectedKeys(new Set()); }}
              >
                <span>{label}</span>
                <em>{count}</em>
              </button>
            ))}
          </div>
          <div className="monitor-product-tabs" role="group" aria-label="按预警产品筛选">
            <button
              type="button"
              className={productFilter === "all" ? "is-active" : undefined}
              aria-pressed={productFilter === "all"}
              onClick={() => { setProductFilter("all"); setPage(1); setSelectedKeys(new Set()); }}
            >
              <span>全部</span>
              <em>{statusAlerts.length}</em>
            </button>
            {productCounts.map(item => (
              <button
                type="button"
                key={item.label}
                className={productFilter === item.label ? "is-active" : undefined}
                aria-pressed={productFilter === item.label}
                onClick={() => { setProductFilter(current => current === item.label ? "all" : item.label); setPage(1); setSelectedKeys(new Set()); }}
              >
                <span>{item.label}</span>
                <em>{item.count}</em>
              </button>
            ))}
          </div>
        </div>
        <div className="monitor-top-right">
          <div className="monitor-segmented" role="group" aria-label="预警时间范围">
            {([["today", "今日"], ["yesterday", "昨天"], ["7days", "7天"], ["all", "全部"]] as const).map(([value, label]) => (
              <button
                type="button"
                key={value}
                className={range === value ? "is-active" : undefined}
                aria-pressed={range === value}
                onClick={() => { setRange(value); setProductFilter("all"); setPage(1); setSelectedKeys(new Set()); }}
              >
                <span>{label}</span>
              </button>
            ))}
          </div>
          <div className="monitor-segmented" role="group" aria-label="告警展示模式">
            <button type="button" className={viewMode === "list" ? "is-active" : undefined} aria-pressed={viewMode === "list"} title="平铺列表展示" onClick={() => setViewMode("list")}>
              <List size={12} aria-hidden="true" />
              <span>列表</span>
            </button>
            <button type="button" className={viewMode === "by-product" ? "is-active" : undefined} aria-pressed={viewMode === "by-product"} title="按产品类型分组展示" onClick={() => setViewMode("by-product")}>
              <FolderOpen size={12} aria-hidden="true" />
              <span>按产品</span>
            </button>
            <button type="button" className={viewMode === "by-severity" ? "is-active" : undefined} aria-pressed={viewMode === "by-severity"} title="按严重级别分组展示" onClick={() => setViewMode("by-severity")}>
              <Layers size={12} aria-hidden="true" />
              <span>按级别</span>
            </button>
          </div>
        </div>
      </div>

      <div className="monitor-filter-bar">
        <div className="monitor-search-box">
          <Search size={14} aria-hidden="true" />
          <input
            aria-label="搜索监控预警"
            value={keyword}
            onChange={event => { setKeyword(event.target.value); setPage(1); }}
            placeholder="搜索告警标题、详情或产品名称"
          />
          {keyword && (
            <button type="button" className="monitor-search-clear" title="清空搜索" aria-label="清空搜索" onClick={() => { setKeyword(""); setPage(1); }}>
              <X size={13} aria-hidden="true" />
            </button>
          )}
        </div>
        <MultiSelectFilter
          className="monitor-severity-filter"
          label="级别"
          ariaLabel="按严重级别筛选预警"
          allLabel="全部级别"
          total={statusAlerts.length}
          options={severityFilterOptions}
          selected={severityFilters}
          onChange={next => { setSeverityFilters(next); setPage(1); setSelectedKeys(new Set()); }}
        />
        <div className="monitor-filter-end">
          <label className="monitor-select-all">
            <input
              ref={selectAllRef}
              type="checkbox"
              checked={allSelected}
              disabled={!filteredAlerts.length || clearing}
              aria-label="全选当前筛选结果"
              onChange={event => setSelectedKeys(current => {
                const next = new Set(current);
                for (const alert of filteredAlerts) {
                  if (event.target.checked) next.add(alert.key);
                  else next.delete(alert.key);
                }
                return next;
              })}
            />
            <span>全选结果（{filteredAlerts.length}）</span>
          </label>
          <button
            type="button"
            className="monitor-filter-clear"
            disabled={activeFilterCount === 0}
            onClick={() => { setProductFilter("all"); setSeverityFilters([]); setKeyword(""); setPage(1); }}
          >
            清除筛选
          </button>
        </div>
      </div>

      {selectedCount > 0 && (
        <div className="monitor-batch-bar" role="region" aria-label="预警批量操作">
          <span className="monitor-batch-summary">已选择 <strong>{selectedCount}</strong> 条预警</span>
          <div className="monitor-batch-actions">
            {status === "active" && (
              <>
                <button
                  type="button"
                  disabled={!!busyKey || clearing}
                  onClick={() => void batchIgnoreAlerts(selectedFilteredAlerts.map(a => a.key), true)}
                >
                  <BellOff size={13} aria-hidden="true" />
                  <span>批量静音</span>
                </button>
                <button
                  type="button"
                  disabled={!!busyKey || clearing}
                  onClick={() => void batchIgnoreAlerts(selectedFilteredAlerts.map(a => a.key), false)}
                >
                  <BellRing size={13} aria-hidden="true" />
                  <span>取消静音</span>
                </button>
              </>
            )}
            <button
              type="button"
              className="is-danger"
              disabled={clearing || !!busyKey}
              onClick={() => void clearSelectedAlerts()}
            >
              <Trash2 size={13} aria-hidden="true" />
              <span>{clearing ? "清理中…" : "清理所选"}</span>
            </button>
            <button type="button" onClick={() => setSelectedKeys(new Set())}>
              <span>取消选择</span>
            </button>
          </div>
        </div>
      )}

      {filteredAlerts.length === 0 ? (
        <div className="monitor-alert-empty">
          <CheckCircle2 size={28} aria-hidden="true" />
          <strong>{activeFilterCount > 0 ? "没有符合筛选条件的预警" : status === "active" ? "当前没有未解除预警" : "暂无已解除历史记录"}</strong>
          <span>{activeFilterCount > 0 ? "可以尝试切换时间范围或清除筛选条件。" : "未获取到数据的资源不会被视为正常。"}</span>
        </div>
      ) : viewMode === "list" ? (
        <div className="monitor-alert-list">{pageAlerts.map(renderAlertRow)}</div>
      ) : (
        <div className="monitor-alert-groups">
          {groupedAlerts.map(group => {
            const collapsed = collapsedGroups.has(`${viewMode}:${group.id}`);
            const groupKeys = group.alerts.map(a => a.key);
            const allGroupSelected = groupKeys.length > 0 && groupKeys.every(k => selectedKeys.has(k));
            return (
              <section className="monitor-alert-group" key={`${viewMode}:${group.id}`}>
                <div className={`monitor-alert-group-head${group.tone ? ` tone-${group.tone}` : ""}`}>
                  <button
                    type="button"
                    className="monitor-alert-group-toggle"
                    aria-expanded={!collapsed}
                    onClick={() => setCollapsedGroups(current => {
                      const next = new Set(current);
                      const id = `${viewMode}:${group.id}`;
                      if (next.has(id)) next.delete(id);
                      else next.add(id);
                      return next;
                    })}
                  >
                    {collapsed ? <ChevronRight size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
                    <span>{group.label}</span>
                    <em className="monitor-alert-group-count">{group.alerts.length} 条</em>
                  </button>
                  <button type="button" className="monitor-alert-group-select" onClick={() => toggleGroupSelection(groupKeys)}>
                    {allGroupSelected ? "取消本组" : "全选本组"}
                  </button>
                </div>
                {!collapsed && <div className="monitor-alert-list">{group.alerts.map(renderAlertRow)}</div>}
              </section>
            );
          })}
        </div>
      )}

      {viewMode === "list" && filteredAlerts.length > 0 && (
        <PaginationBar className="monitor-alert-pagination" page={safePage} pageSize={pageSize} total={filteredAlerts.length} onPageChange={setPage} onPageSizeChange={size => { setPageSize(size); setPage(1); }} />
      )}
    </section>

    {confirmationDialog}
    {strategiesOpen && <SharedDialog sizeStorageKey="features/overview/desktop-overview-pages/desktop-monitor-alerts-page" title="预警策略" subtitle="查看所有本地资产的监控参与状态与当前规则。调整仅影响后续巡检，不会删除历史预警。" icon={<Settings2 size={19} aria-hidden="true" />} className="desktop-alert-strategy-dialog" closeLabel="关闭预警策略" onClose={() => setStrategiesOpen(false)} footer={<button type="button" className="primary" onClick={() => setStrategiesOpen(false)}>完成</button>}>
      {strategyError && <p className="desktop-overview-message" role="alert">{strategyError}</p>}
      <div className="desktop-alert-strategy-global"><strong>当前策略摘要</strong><span>运维预警：{strategySettings.monitoring ? "已开启" : "已关闭"}</span><span>到期提醒：提前 {strategySettings.expiryDays} 天</span><span>宝塔面板：CPU {strategySettings.panels ? `${strategySettings.cpuThreshold}%` : "关闭"} · 磁盘 {strategySettings.panelDisk ? `${strategySettings.diskThreshold}%` : "关闭"} · 服务 {strategySettings.panelServices ? "开启" : "关闭"} · 访问异常 {strategySettings.panelAccess ? "开启" : "关闭"}</span></div>
      <section className="desktop-alert-strategy-config" aria-label="巡检范围与提醒规则">
        <div className="desktop-alert-strategy-config-heading"><strong>巡检范围与提醒规则</strong><label><span>启用运维预警</span><input type="checkbox" aria-label="启用运维预警" checked={strategySettings.monitoring} disabled={!!strategySaving} onChange={event => void updateStrategySettings({ monitoring: event.target.checked })} /></label></div>
        <MonitorScopeGroups settings={strategySettings} disabled={!strategySettings.monitoring || !!strategySaving} onChange={patch => void updateStrategySettings(patch)} />
        <div className="desktop-alert-strategy-tunings">
          <label>巡检间隔<select aria-label="策略巡检间隔" value={strategySettings.intervalSeconds} disabled={!strategySettings.monitoring || !!strategySaving} onChange={event => void updateStrategySettings({ intervalSeconds: Number(event.target.value) })}><option value={60}>1 分钟</option><option value={300}>5 分钟</option><option value={900}>15 分钟</option></select></label>
          <label>到期提醒<select aria-label="策略到期提醒" value={strategySettings.expiryDays} disabled={!strategySettings.monitoring || !!strategySaving} onChange={event => void updateStrategySettings({ expiryDays: Number(event.target.value) })}><option value={7}>提前 7 天</option><option value={30}>提前 30 天</option><option value={60}>提前 60 天</option></select></label>
          {(["cpuThreshold", "diskThreshold"] as const).map(key => <label key={key}>{key === "cpuThreshold" ? "CPU" : "磁盘"}告警阈值<select aria-label={`策略${key === "cpuThreshold" ? "CPU" : "磁盘"}告警阈值`} value={strategySettings[key]} disabled={!strategySettings.monitoring || !!strategySaving} onChange={event => void updateStrategySettings({ [key]: Number(event.target.value) })}>{[70, 80, 90, 95].map(value => <option key={value} value={value}>{value}%</option>)}</select></label>)}
        </div>
        <div className="desktop-alert-strategy-preferences">{([["quiet", "免打扰", "暂停运维及生活气泡"], ["keepInTray", "关闭后驻留托盘", "后台继续提醒，从托盘退出"]] as const).map(([key, label, hint]) => <label key={key}><span>{label}<small>{hint}</small></span><input type="checkbox" checked={strategySettings[key]} disabled={!!strategySaving} onChange={event => void updateStrategySettings({ [key]: event.target.checked })} /></label>)}</div>
      </section>
      <div className="desktop-alert-strategy-filters"><MultiSelectFilter className="desktop-alert-strategy-type" label="类型" ariaLabel="按资产类型筛选" allLabel="全部类型" total={strategyAssets.length} options={strategyTypeOptions} selected={strategyTypes} onChange={setStrategyTypes} /><label className="desktop-alert-strategy-search"><Search size={15} aria-hidden="true" /><input type="search" value={strategyQuery} onChange={event => setStrategyQuery(event.target.value)} placeholder="搜索资产名称、ID 或账号" aria-label="搜索预警策略资产" /></label></div>
      <div className="desktop-alert-strategy-selection"><label><input type="checkbox" checked={allVisibleParticipating} disabled={!selectableStrategyAssets.length || !!strategySaving || !strategySettings.monitoring} onChange={event => void toggleVisibleStrategies(event.target.checked)} aria-label="全选当前筛选资产参与监控" /><span>全选当前筛选结果（{selectableStrategyAssets.length}）</span></label><small>仅全选支持到期监控的资产</small></div>
      <div className="desktop-alert-strategy-list" aria-busy={strategyLoading}>{strategyLoading ? <p role="status">正在读取资产与策略…</p> : visibleStrategyAssets.length ? visibleStrategyAssets.map(asset => {
        const supported = monitoredAssetTypes.has(asset.resource_type);
        const key = assetAlertKey(asset);
        const productEnabled = assetStrategyEnabled(strategySettings, asset.resource_type);
        const participating = strategySettings.monitoring && productEnabled && !strategySettings.excludedAssetAlerts.includes(key);
        const accountName = accounts.find(account => account.id === asset.account_id)?.account_name ?? `账号 ${asset.account_id}`;
        const ruleLabel = `${assetTypeLabels[asset.resource_type] ?? asset.resource_type}到期提醒 · 提前 ${strategySettings.expiryDays} 天${asset.resource_type === "domain" ? "（以采集到的有效期为准）" : ""}`;
        return <article className="desktop-alert-strategy-row" key={key}><div className="desktop-alert-strategy-asset"><strong>{assetDisplayName(asset)}</strong><span>{accountName} · {assetTypeLabels[asset.resource_type] ?? asset.resource_type}</span><small>{supported ? ruleLabel : "当前版本暂无此类资产的预警规则"}</small></div>{supported ? <label className="desktop-alert-strategy-toggle"><input type="checkbox" checked={participating} disabled={!!strategySaving || !strategySettings.monitoring || !productEnabled} onChange={event => void toggleAssetStrategy(asset, event.target.checked)} aria-label={`${assetDisplayName(asset)}参与${assetTypeLabels[asset.resource_type] ?? asset.resource_type}到期监控`} /><span>{strategySaving === key ? "保存中…" : !strategySettings.monitoring ? "全局策略已关闭" : !productEnabled ? "产品策略已关闭" : participating ? "监控中" : "未参与"}</span></label> : <span className="desktop-alert-strategy-unavailable">未支持</span>}</article>;
      }) : <p className="desktop-alert-strategy-empty">{strategyAssets.length ? "没有匹配的资产。" : "本机暂无已保存资产。"}</p>}</div>
    </SharedDialog>}
  </section>;
}
