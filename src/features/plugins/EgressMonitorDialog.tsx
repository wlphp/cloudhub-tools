import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRightLeft,
  Check,
  Clock,
  Copy,
  Download,
  Globe,
  Pause,
  Play,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import type {
  EgressMonitorConfig,
  EgressMonitorLog,
  EgressMonitorRecordMode,
  EgressMonitorScope,
  EgressMonitorSnapshot,
} from "../../platform/clients/ip-location";
import { SharedDialog } from "../../shared/SharedDialog";

type Props = {
  snapshot: EgressMonitorSnapshot;
  busy: boolean;
  error: string;
  onClose: () => void;
  onRefresh: () => void;
  onUpdateConfig: (next: EgressMonitorConfig) => Promise<void> | void;
  onProbeNow: () => Promise<void> | void;
  onClearLogs: () => Promise<void> | void;
};

type LogFilter = "all" | "changed" | "issue";
type ChartWindow = 20 | 60 | 200;
type IpDistTab = "domestic" | "overseas";

const INTERVAL_OPTIONS = [
  { value: 15, label: "每 15 秒" },
  { value: 30, label: "每 30 秒" },
  { value: 60, label: "每 1 分钟" },
  { value: 300, label: "每 5 分钟" },
  { value: 900, label: "每 15 分钟" },
  { value: 1800, label: "每 30 分钟" },
  { value: 3600, label: "每 1 小时" },
];

function formatDateTime(ts?: number | null, compact = false): string {
  if (!ts) return "—";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "—";
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return compact ? `${hh}:${min}:${ss}` : `${mm}-${dd} ${hh}:${min}:${ss}`;
}

function formatCountdown(nextAt?: number | null, nowMs?: number): string {
  if (!nextAt) return "—";
  const diffSec = Math.max(0, Math.ceil((nextAt - (nowMs ?? Date.now())) / 1000));
  if (diffSec < 60) return `${diffSec} 秒后`;
  const m = Math.floor(diffSec / 60);
  const s = diffSec % 60;
  return s > 0 ? `${m} 分 ${s} 秒后` : `${m} 分钟后`;
}

function csvCell(value: unknown): string {
  const text = value == null ? "" : String(value);
  return `"${text.replace(/"/g, "\"\"")}"`;
}

function EgressTrendChart({
  logs,
  windowSize,
}: {
  logs: EgressMonitorLog[];
  windowSize: ChartWindow;
}) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const series = useMemo(() => {
    const chronological = [...logs].reverse();
    return chronological.slice(-windowSize);
  }, [logs, windowSize]);

  const width = 620;
  const height = 188;
  const pad = { top: 18, right: 16, bottom: 26, left: 46 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  if (series.length === 0) {
    return (
      <div className="ip-monitor-chart-empty">
        暂无采样数据，开启监测或点击右上角“立即检测”即可生成趋势折线图
      </div>
    );
  }

  const latencies = series.map((item) => Math.max(0, item.avgLatencyMs ?? 0));
  const rawMax = Math.max(100, ...latencies);
  const maxY = Math.ceil(rawMax / 50) * 50;
  const stepX = series.length > 1 ? plotW / (series.length - 1) : 0;

  const coords = series.map((item, idx) => {
    const val = Math.max(0, item.avgLatencyMs ?? 0);
    const x = series.length === 1 ? pad.left + plotW / 2 : pad.left + idx * stepX;
    const y = pad.top + plotH - (val / maxY) * plotH;
    return { x, y, val, item };
  });

  const polylinePoints = coords.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(" ");
  const areaPoints =
    coords.length >= 2
      ? `${coords[0].x.toFixed(1)},${(pad.top + plotH).toFixed(1)} ${polylinePoints} ${coords[coords.length - 1].x.toFixed(1)},${(pad.top + plotH).toFixed(1)}`
      : "";

  const activePoint =
    hoveredIdx != null && coords[hoveredIdx]
      ? coords[hoveredIdx]
      : coords[coords.length - 1];

  const yTicks = [0, 0.5, 1];

  return (
    <div className="ip-monitor-chart-box">
      <svg
        className="ip-monitor-svg"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="出口探测平均延迟与 IP 变化趋势图"
        onMouseLeave={() => setHoveredIdx(null)}
      >
        <defs>
          <linearGradient id="ipMonitorLatencyFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--jb-accent)" stopOpacity="0.24" />
            <stop offset="100%" stopColor="var(--jb-accent)" stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {yTicks.map((ratio) => {
          const y = pad.top + plotH * (1 - ratio);
          const label = `${Math.round(maxY * ratio)} ms`;
          return (
            <g key={ratio}>
              <line
                x1={pad.left}
                y1={y}
                x2={width - pad.right}
                y2={y}
                stroke="var(--jb-border)"
                strokeDasharray="3 3"
                strokeWidth="1"
              />
              <text
                x={pad.left - 6}
                y={y + 3}
                textAnchor="end"
                fontSize="10"
                fill="var(--jb-muted)"
              >
                {label}
              </text>
            </g>
          );
        })}

        {areaPoints && (
          <polygon points={areaPoints} fill="url(#ipMonitorLatencyFill)" />
        )}

        {coords.length >= 2 && (
          <polyline
            fill="none"
            stroke="var(--jb-accent)"
            strokeWidth="2"
            strokeLinejoin="round"
            strokeLinecap="round"
            points={polylinePoints}
          />
        )}

        {activePoint && (
          <line
            x1={activePoint.x}
            y1={pad.top}
            x2={activePoint.x}
            y2={pad.top + plotH}
            stroke="var(--jb-border-strong, var(--jb-border))"
            strokeDasharray="2 2"
            strokeWidth="1"
          />
        )}

        {coords.map((pt, idx) => {
          const isHovered = hoveredIdx === idx;
          const isError = pt.item.status === "error";
          const isChanged = pt.item.changed;
          const fill = isError
            ? "var(--jb-danger, #d9534f)"
            : isChanged
              ? "#e6a23c"
              : "var(--jb-accent)";
          const radius = isHovered ? 5 : isChanged ? 4 : series.length > 40 ? 2.2 : 3;
          return (
            <g key={pt.item.id ?? `${pt.item.checkedAt}-${idx}`}>
              {isChanged && (
                <circle
                  cx={pt.x}
                  cy={pt.y}
                  r={radius + 3}
                  fill="none"
                  stroke="#e6a23c"
                  strokeWidth="1.5"
                  opacity="0.7"
                />
              )}
              <circle
                cx={pt.x}
                cy={pt.y}
                r={radius}
                fill={fill}
                stroke="var(--jb-surface)"
                strokeWidth="1.2"
              />
              <circle
                cx={pt.x}
                cy={pt.y}
                r={10}
                fill="transparent"
                style={{ cursor: "pointer" }}
                onMouseEnter={() => setHoveredIdx(idx)}
              />
            </g>
          );
        })}

        {/* X 轴首尾时间标注 */}
        <text x={pad.left} y={height - 6} fontSize="10" fill="var(--jb-muted)">
          {formatDateTime(series[0].checkedAt, true)}
        </text>
        {series.length > 2 && (
          <text
            x={pad.left + plotW / 2}
            y={height - 6}
            fontSize="10"
            textAnchor="middle"
            fill="var(--jb-muted)"
          >
            {formatDateTime(series[Math.floor(series.length / 2)].checkedAt, true)}
          </text>
        )}
        <text
          x={width - pad.right}
          y={height - 6}
          fontSize="10"
          textAnchor="end"
          fill="var(--jb-muted)"
        >
          {formatDateTime(series[series.length - 1].checkedAt, true)}
        </text>
      </svg>

      {activePoint && (
        <div className="ip-monitor-chart-readout">
          <span className="ip-monitor-readout-time">
            <Clock size={12} aria-hidden="true" />
            {formatDateTime(activePoint.item.checkedAt)}
          </span>
          <span>
            国内 <strong>{activePoint.item.domesticIp ?? "—"}</strong>
          </span>
          <span>
            国外 <strong>{activePoint.item.overseasIp ?? "—"}</strong>
          </span>
          <span>
            延迟 <strong>{activePoint.item.avgLatencyMs ?? "—"} ms</strong>
          </span>
          <span>
            节点 <strong>{activePoint.item.okCount}/{activePoint.item.totalCount}</strong>
          </span>
          {activePoint.item.changed && (
            <span className="ip-monitor-pill changed">IP 变化</span>
          )}
        </div>
      )}
    </div>
  );
}

export function EgressMonitorDialog({
  snapshot,
  busy,
  error,
  onClose,
  onRefresh,
  onUpdateConfig,
  onProbeNow,
  onClearLogs,
}: Props) {
  const [filter, setFilter] = useState<LogFilter>("all");
  const [search, setSearch] = useState("");
  const [chartWindow, setChartWindow] = useState<ChartWindow>(60);
  const [distTab, setDistTab] = useState<IpDistTab>("domestic");
  const [copiedKey, setCopiedKey] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!snapshot.running) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [snapshot.running]);

  useEffect(() => {
    if (!copiedKey) return;
    const timer = window.setTimeout(() => setCopiedKey(""), 1600);
    return () => window.clearTimeout(timer);
  }, [copiedKey]);

  useEffect(() => {
    if (!confirmClear) return;
    const timer = window.setTimeout(() => setConfirmClear(false), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmClear]);

  const logs = snapshot.logs;

  const stats = useMemo(() => {
    const latestDomestic = logs.find((item) => Boolean(item.domesticIp));
    const latestOverseas = logs.find((item) => Boolean(item.overseasIp));
    const changeCount = logs.filter((item) => item.changed).length;
    const distinctDomestic = new Set(logs.map((item) => item.domesticIp).filter(Boolean)).size;
    const distinctOverseas = new Set(logs.map((item) => item.overseasIp).filter(Boolean)).size;

    const latencyValues = logs
      .map((item) => item.avgLatencyMs)
      .filter((val): val is number => typeof val === "number" && val >= 0);
    const avgLatency = latencyValues.length
      ? Math.round(latencyValues.reduce((sum, val) => sum + val, 0) / latencyValues.length)
      : null;

    const totalProbes = logs.reduce((sum, item) => sum + item.totalCount, 0);
    const okProbes = logs.reduce((sum, item) => sum + item.okCount, 0);
    const availability = totalProbes > 0 ? Math.round((okProbes / totalProbes) * 100) : null;

    return {
      latestDomestic,
      latestOverseas,
      changeCount,
      distinctDomestic,
      distinctOverseas,
      avgLatency,
      availability,
    };
  }, [logs]);

  const ipDistribution = useMemo(() => {
    const map = new Map<
      string,
      { ip: string; count: number; location?: string | null; isp?: string | null; lastSeen: number }
    >();
    let totalWithIp = 0;
    for (const item of logs) {
      const ip = distTab === "domestic" ? item.domesticIp : item.overseasIp;
      if (!ip) continue;
      totalWithIp += 1;
      const existing = map.get(ip);
      if (existing) {
        existing.count += 1;
        if (!existing.location) {
          existing.location = distTab === "domestic" ? item.domesticLocation : item.overseasLocation;
        }
        if (!existing.isp) {
          existing.isp = distTab === "domestic" ? item.domesticIsp : item.overseasIsp;
        }
      } else {
        map.set(ip, {
          ip,
          count: 1,
          location: distTab === "domestic" ? item.domesticLocation : item.overseasLocation,
          isp: distTab === "domestic" ? item.domesticIsp : item.overseasIsp,
          lastSeen: item.checkedAt,
        });
      }
    }
    const items = Array.from(map.values())
      .sort((a, b) => b.count - a.count || b.lastSeen - a.lastSeen)
      .slice(0, 8);
    return { items, totalWithIp };
  }, [logs, distTab]);

  const filteredLogs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return logs.filter((item) => {
      if (filter === "changed" && !item.changed) return false;
      if (filter === "issue" && item.status === "ok") return false;
      if (!q) return true;
      const haystack = [
        item.domesticIp,
        item.domesticLocation,
        item.domesticIsp,
        item.overseasIp,
        item.overseasLocation,
        item.overseasIsp,
        item.localIp,
        item.error,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [logs, filter, search]);

  const copyIp = async (ip: string, key: string) => {
    try {
      await navigator.clipboard.writeText(ip);
      setCopiedKey(key);
    } catch {
      /* 忽略剪贴板权限拒绝 */
    }
  };

  const exportCsv = () => {
    if (filteredLogs.length === 0) return;
    const header = [
      "检测时间",
      "国内出口IP",
      "国内归属地",
      "国内运营商",
      "国外出口IP",
      "国外归属地",
      "国外运营商",
      "本机IP",
      "成功节点数",
      "总节点数",
      "平均延迟ms",
      "IP是否变化",
      "状态",
      "错误信息",
    ];
    const rows = filteredLogs.map((item) =>
      [
        new Date(item.checkedAt).toISOString(),
        item.domesticIp ?? "",
        item.domesticLocation ?? "",
        item.domesticIsp ?? "",
        item.overseasIp ?? "",
        item.overseasLocation ?? "",
        item.overseasIsp ?? "",
        item.localIp ?? "",
        item.okCount,
        item.totalCount,
        item.avgLatencyMs ?? "",
        item.changed ? "是" : "否",
        item.status,
        item.error ?? "",
      ]
        .map(csvCell)
        .join(","),
    );
    const csv = `\uFEFF${header.map(csvCell).join(",")}\n${rows.join("\n")}`;
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `egress-ip-logs-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.csv`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const cfg = snapshot.config;

  const updateStrategy = (patch: Partial<EgressMonitorConfig>) => {
    void onUpdateConfig({ ...cfg, ...patch });
  };

  return (
    <SharedDialog
      title="流量出口 IP 实时监测"
      subtitle="后台按策略定时探测国内外出口 IP，记录变化轨迹、耗时折线与统计分布"
      icon={<Activity size={18} aria-hidden="true" />}
      size="large"
      sizeStorageKey="ip-egress-monitor"
      className="ip-monitor-dialog"
      onClose={onClose}
      footer={
        <div className="ip-monitor-footer">
          <span className="muted">
            {snapshot.running
              ? `后台监测运行中 · 下次检测 ${formatCountdown(snapshot.nextCheckAt, nowMs)}`
              : "后台监测当前已暂停（仍保留历史记录与统计分析）"}
          </span>
          <button type="button" className="secondary" onClick={onClose}>
            关闭
          </button>
        </div>
      }
    >
      <div className="ip-monitor-body">
        {/* 1. 策略配置与运行开关条 */}
        <section className="ip-monitor-strategy" aria-label="监测策略配置">
          <div className="ip-monitor-strategy-actions">
            <button
              type="button"
              className={cfg.enabled ? "primary ip-monitor-toggle active" : "secondary ip-monitor-toggle"}
              disabled={busy}
              onClick={() => updateStrategy({ enabled: !cfg.enabled })}
            >
              {cfg.enabled ? <Pause size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
              {cfg.enabled ? "停止监测" : "开启监测"}
            </button>
            <button
              type="button"
              className="primary ip-monitor-toggle"
              disabled={busy || snapshot.probing}
              onClick={() => void onProbeNow()}
            >
              <Activity size={14} className={snapshot.probing ? "ip-spin" : ""} aria-hidden="true" />
              {snapshot.probing ? "正在探测..." : "立即检测"}
            </button>
            <button
              type="button"
              className="secondary ip-monitor-toggle"
              disabled={busy}
              onClick={onRefresh}
              title="刷新最新监测数据"
            >
              <RefreshCw size={14} className={busy ? "ip-spin" : ""} aria-hidden="true" />
              刷新
            </button>
          </div>
          <div className="ip-monitor-strategy-row">

            <label className="ip-monitor-field">
              <span>检测频率</span>
              <select
                value={cfg.intervalSecs}
                disabled={busy}
                onChange={(e) => updateStrategy({ intervalSecs: Number(e.target.value) })}
              >
                {INTERVAL_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="ip-monitor-field">
              <span>监测范围</span>
              <select
                value={cfg.scope}
                disabled={busy}
                onChange={(e) => updateStrategy({ scope: e.target.value as EgressMonitorScope })}
              >
                <option value="both">国内外双线 (13 节点)</option>
                <option value="domestic">仅国内出口 (6 节点)</option>
                <option value="overseas">仅国外出口 (7 节点)</option>
              </select>
            </label>

            <label className="ip-monitor-field">
              <span>记录策略</span>
              <select
                value={cfg.recordMode}
                disabled={busy}
                onChange={(e) => updateStrategy({ recordMode: e.target.value as EgressMonitorRecordMode })}
              >
                <option value="all">每次检测都写入日志</option>
                <option value="changes">仅记录 IP 变化事件</option>
              </select>
            </label>
          </div>

          <div className="ip-monitor-status-bar">
            <span className={`ip-monitor-status-dot ${snapshot.running ? "running" : "idle"}`} aria-hidden="true" />
            <span>
              {snapshot.probing
                ? "正在并发探测出口节点..."
                : snapshot.running
                  ? `后台监测已开启 · ${INTERVAL_OPTIONS.find((x) => x.value === cfg.intervalSecs)?.label ?? `${cfg.intervalSecs} 秒`}`
                  : "后台监测未开启"}
            </span>
            {snapshot.lastCheckedAt && (
              <span className="muted">最近采样 {formatDateTime(snapshot.lastCheckedAt)}</span>
            )}
            {snapshot.running && snapshot.nextCheckAt && (
              <span className="muted">下次检测 {formatCountdown(snapshot.nextCheckAt, nowMs)}</span>
            )}
            {(error || snapshot.lastError) && (
              <span className="ip-monitor-err-inline">
                <AlertTriangle size={12} aria-hidden="true" />
                {error || snapshot.lastError}
              </span>
            )}
          </div>

          <details className="ip-monitor-hint">
            <summary>后台持续监测说明：关闭本弹层或切换页面后仍会在本地继续执行</summary>
            <p>
              开启后由桌面端 Rust 后台任务按设定频率调度并发探测，并将每次主流出口 IP、归属地与平均耗时写入本地 SQLite（最多保留最近 2,000 条），不同步到远端设备。
            </p>
          </details>
        </section>

        {/* 2. 核心指标汇总 */}
        <section className="ip-monitor-kpis" aria-label="监测统计汇总">
          <div className="ip-monitor-kpi">
            <div className="ip-monitor-kpi-label">最近国内出口 IP</div>
            <div className="ip-monitor-kpi-value">
              <code>{stats.latestDomestic?.domesticIp ?? "—"}</code>
              {stats.latestDomestic?.domesticIp && (
                <button
                  type="button"
                  className="ip-monitor-copy-btn"
                  title="复制国内 IP"
                  onClick={() => void copyIp(stats.latestDomestic!.domesticIp!, "kpi-dom")}
                >
                  {copiedKey === "kpi-dom" ? <Check size={12} /> : <Copy size={12} />}
                </button>
              )}
            </div>
            <div className="ip-monitor-kpi-sub">
              {stats.latestDomestic?.domesticLocation || stats.latestDomestic?.domesticIsp
                ? [stats.latestDomestic.domesticLocation, stats.latestDomestic.domesticIsp].filter(Boolean).join(" · ")
                : "尚无国内出口采样"}
            </div>
          </div>

          <div className="ip-monitor-kpi">
            <div className="ip-monitor-kpi-label">最近国外出口 IP</div>
            <div className="ip-monitor-kpi-value">
              <code>{stats.latestOverseas?.overseasIp ?? "—"}</code>
              {stats.latestOverseas?.overseasIp && (
                <button
                  type="button"
                  className="ip-monitor-copy-btn"
                  title="复制国外 IP"
                  onClick={() => void copyIp(stats.latestOverseas!.overseasIp!, "kpi-ov")}
                >
                  {copiedKey === "kpi-ov" ? <Check size={12} /> : <Copy size={12} />}
                </button>
              )}
            </div>
            <div className="ip-monitor-kpi-sub">
              {stats.latestOverseas?.overseasLocation || stats.latestOverseas?.overseasIsp
                ? [stats.latestOverseas.overseasLocation, stats.latestOverseas.overseasIsp].filter(Boolean).join(" · ")
                : "尚无国外出口采样"}
            </div>
          </div>

          <div className="ip-monitor-kpi">
            <div className="ip-monitor-kpi-label">累计采样 / IP 切换</div>
            <div className="ip-monitor-kpi-value">
              <strong>{snapshot.totalLogs}</strong>
              <span className="ip-monitor-kpi-unit">次记录</span>
              <span className="ip-monitor-kpi-badge">
                <ArrowRightLeft size={11} aria-hidden="true" />
                {stats.changeCount} 次变化
              </span>
            </div>
            <div className="ip-monitor-kpi-sub">
              去重后国内 {stats.distinctDomestic} 个 / 国外 {stats.distinctOverseas} 个 IP
            </div>
          </div>

          <div className="ip-monitor-kpi">
            <div className="ip-monitor-kpi-label">平均探测耗时 / 可用率</div>
            <div className="ip-monitor-kpi-value">
              <strong>{stats.avgLatency ?? "—"}</strong>
              {stats.avgLatency != null && <span className="ip-monitor-kpi-unit">ms</span>}
              {stats.availability != null && (
                <span className="ip-monitor-kpi-badge ok">{stats.availability}% 可用</span>
              )}
            </div>
            <div className="ip-monitor-kpi-sub">
              基于当前已加载 {logs.length} 条记录统计
            </div>
          </div>
        </section>

        {/* 3. 折线图与出口 IP 分布 */}
        <section className="ip-monitor-charts" aria-label="出口延迟趋势与 IP 分布统计">
          <div className="ip-monitor-panel">
            <div className="ip-monitor-panel-head">
              <div className="ip-monitor-panel-title">
                <Activity size={14} aria-hidden="true" />
                探测耗时折线与 IP 切换轨迹
              </div>
              <div className="ip-monitor-chip-group">
                {([20, 60, 200] as ChartWindow[]).map((win) => (
                  <button
                    key={win}
                    type="button"
                    className={chartWindow === win ? "ip-monitor-chip active" : "ip-monitor-chip"}
                    onClick={() => setChartWindow(win)}
                  >
                    近 {win} 次
                  </button>
                ))}
              </div>
            </div>
            <EgressTrendChart logs={logs} windowSize={chartWindow} />
          </div>

          <div className="ip-monitor-panel">
            <div className="ip-monitor-panel-head">
              <div className="ip-monitor-panel-title">
                <Globe size={14} aria-hidden="true" />
                出口 IP 分布占比
              </div>
              <div className="ip-monitor-chip-group">
                <button
                  type="button"
                  className={distTab === "domestic" ? "ip-monitor-chip active" : "ip-monitor-chip"}
                  onClick={() => setDistTab("domestic")}
                >
                  国内 IP
                </button>
                <button
                  type="button"
                  className={distTab === "overseas" ? "ip-monitor-chip active" : "ip-monitor-chip"}
                  onClick={() => setDistTab("overseas")}
                >
                  国外 IP
                </button>
              </div>
            </div>
            {ipDistribution.items.length === 0 ? (
              <div className="ip-monitor-chart-empty">
                当前尚无{distTab === "domestic" ? "国内" : "国外"}出口 IP 记录
              </div>
            ) : (
              <div className="ip-monitor-dist-list">
                {ipDistribution.items.map((entry) => {
                  const pct =
                    ipDistribution.totalWithIp > 0
                      ? Math.max(2, Math.round((entry.count / ipDistribution.totalWithIp) * 100))
                      : 0;
                  return (
                    <div key={entry.ip} className="ip-monitor-dist-item">
                      <div className="ip-monitor-dist-meta">
                        <button
                          type="button"
                          className="ip-monitor-dist-ip"
                          title="点击复制 IP"
                          onClick={() => void copyIp(entry.ip, `dist-${entry.ip}`)}
                        >
                          <code>{entry.ip}</code>
                          {copiedKey === `dist-${entry.ip}` ? <Check size={11} /> : <Copy size={11} />}
                        </button>
                        <span className="ip-monitor-dist-loc">
                          {[entry.location, entry.isp].filter(Boolean).join(" · ") || "未知归属"}
                        </span>
                        <span className="ip-monitor-dist-count">
                          {entry.count} 次 ({pct}%)
                        </span>
                      </div>
                      <div className="ip-monitor-dist-track">
                        <div className="ip-monitor-dist-bar" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* 4. 监测日志列表 */}
        <section className="ip-monitor-panel ip-monitor-logs-panel" aria-label="出口监测历史日志">
          <div className="ip-monitor-logs-toolbar">
            <div className="ip-monitor-search">
              <Search size={14} aria-hidden="true" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="检索 IP、归属地、运营商或错误信息..."
                aria-label="筛选出口监测日志"
              />
            </div>
            <div className="ip-monitor-chip-group">
              <button
                type="button"
                className={filter === "all" ? "ip-monitor-chip active" : "ip-monitor-chip"}
                onClick={() => setFilter("all")}
              >
                全部 ({logs.length})
              </button>
              <button
                type="button"
                className={filter === "changed" ? "ip-monitor-chip active" : "ip-monitor-chip"}
                onClick={() => setFilter("changed")}
              >
                IP 变化 ({stats.changeCount})
              </button>
              <button
                type="button"
                className={filter === "issue" ? "ip-monitor-chip active" : "ip-monitor-chip"}
                onClick={() => setFilter("issue")}
              >
                非全绿 ({logs.filter((x) => x.status !== "ok").length})
              </button>
            </div>
            <div className="ip-monitor-logs-actions">
              <button
                type="button"
                className="secondary"
                disabled={filteredLogs.length === 0}
                onClick={exportCsv}
              >
                <Download size={13} aria-hidden="true" />
                导出 CSV
              </button>
              {confirmClear ? (
                <button
                  type="button"
                  className="danger"
                  disabled={busy}
                  onClick={() => {
                    setConfirmClear(false);
                    void onClearLogs();
                  }}
                >
                  <Trash2 size={13} aria-hidden="true" />
                  确认清空
                </button>
              ) : (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy || logs.length === 0}
                  onClick={() => setConfirmClear(true)}
                >
                  <Trash2 size={13} aria-hidden="true" />
                  清空日志
                </button>
              )}
            </div>
          </div>

          {filteredLogs.length === 0 ? (
            <div className="ip-monitor-chart-empty">没有符合当前筛选条件的出口监测记录</div>
          ) : (
            <div className="ip-monitor-table-wrap">
              <table className="ip-monitor-table">
                <thead>
                  <tr>
                    <th>检测时间</th>
                    <th>国内出口 IP / 归属</th>
                    <th>国外出口 IP / 归属</th>
                    <th>节点</th>
                    <th>平均耗时</th>
                    <th>状态</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredLogs.map((row) => (
                    <tr key={row.id} className={row.changed ? "is-changed" : ""}>
                      <td className="ip-monitor-col-time" data-label="检测时间">{formatDateTime(row.checkedAt)}</td>
                      <td data-label="国内出口">
                        {row.domesticIp ? (
                          <div className="ip-monitor-cell-ip">
                            <button
                              type="button"
                              className="ip-monitor-inline-copy"
                              onClick={() => void copyIp(row.domesticIp!, `row-d-${row.id}`)}
                              title="点击复制 IP"
                            >
                              <code>{row.domesticIp}</code>
                              {copiedKey === `row-d-${row.id}` ? <Check size={11} /> : <Copy size={11} />}
                            </button>
                            {(row.domesticLocation || row.domesticIsp) && (
                              <span className="ip-monitor-cell-sub">
                                {[row.domesticLocation, row.domesticIsp].filter(Boolean).join(" · ")}
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td data-label="国外出口">
                        {row.overseasIp ? (
                          <div className="ip-monitor-cell-ip">
                            <button
                              type="button"
                              className="ip-monitor-inline-copy"
                              onClick={() => void copyIp(row.overseasIp!, `row-o-${row.id}`)}
                              title="点击复制 IP"
                            >
                              <code>{row.overseasIp}</code>
                              {copiedKey === `row-o-${row.id}` ? <Check size={11} /> : <Copy size={11} />}
                            </button>
                            {(row.overseasLocation || row.overseasIsp) && (
                              <span className="ip-monitor-cell-sub">
                                {[row.overseasLocation, row.overseasIsp].filter(Boolean).join(" · ")}
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td className="ip-monitor-col-num" data-label="节点">
                        {row.okCount}/{row.totalCount}
                      </td>
                      <td className="ip-monitor-col-num" data-label="耗时">
                        {row.avgLatencyMs != null ? `${row.avgLatencyMs} ms` : "—"}
                      </td>
                      <td data-label="状态">
                        <div className="ip-monitor-badges">
                          {row.changed && <span className="ip-monitor-pill changed">IP 变化</span>}
                          <span className={`ip-monitor-pill ${row.status}`}>
                            {row.status === "ok"
                              ? "全绿"
                              : row.status === "partial"
                                ? "部分可用"
                                : "失败"}
                          </span>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </SharedDialog>
  );
}
