import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, Check, Copy, Terminal } from "lucide-react";

export type AssetSyncLogLevel = "cmd" | "info" | "fetch" | "api-ok" | "api-err" | "ok" | "warn" | "error" | "done";

export type AssetSyncLogEntry = {
  id: number;
  elapsedMs: number;
  level: AssetSyncLogLevel;
  tag: string;
  text: string;
  detail?: string;
};

export type AssetSyncProgressPayload = {
  accountId: number;
  completed: number;
  total: number;
  resourceType: string;
  status: string;
  elapsedMs?: number;
  itemCount?: number;
  message?: string;
  endpoint?: string;
  action?: string;
  region?: string;
};

export type AssetSyncTerminalPhase = "running" | "success" | "warning" | "error" | "cancelled";

type AssetSyncTerminalProps = {
  providerLabel: string;
  accountName: string;
  syncing: boolean;
  startedAt: number | null;
  finalElapsedMs: number | null;
  completed: number;
  total: number;
  saving: boolean;
  activeLabels: string[];
  entries: AssetSyncLogEntry[];
  phase: AssetSyncTerminalPhase;
  summaryLine?: string;
  commandName?: string;
  runningVerb?: string;
  activePrefix?: string;
};

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;
const PROGRESS_BAR_WIDTH = 18;

function formatLogStamp(ms: number): string {
  const safe = Math.max(0, Math.floor(ms));
  const totalSeconds = Math.floor(safe / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const tenths = Math.floor((safe % 1000) / 100);
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${tenths}`;
}

function formatDuration(ms: number): string {
  const safe = Math.max(0, ms);
  if (safe < 60_000) return `${(safe / 1000).toFixed(1)}s`;
  const minutes = Math.floor(safe / 60_000);
  const seconds = ((safe % 60_000) / 1000).toFixed(1).padStart(4, "0");
  return `${minutes}m${seconds}s`;
}

export function AssetSyncTerminal({
  providerLabel,
  accountName,
  syncing,
  startedAt,
  finalElapsedMs,
  completed,
  total,
  saving,
  activeLabels,
  entries,
  phase,
  summaryLine,
  commandName = "cloudhub-sync",
  runningVerb = "同步中",
  activePrefix = "正在获取",
}: AssetSyncTerminalProps) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [tick, setTick] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [followTail, setFollowTail] = useState(true);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!syncing || startedAt === null) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setTick((value) => (value + 1) % SPINNER_FRAMES.length);
      setNowMs(Date.now());
    }, 100);
    return () => window.clearInterval(timer);
  }, [syncing, startedAt]);

  useEffect(() => {
    if (!followTail) return;
    const node = bodyRef.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
  }, [entries.length, followTail, syncing, saving]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const elapsedMs = useMemo(() => {
    if (syncing && startedAt !== null) return Math.max(0, nowMs - startedAt);
    if (finalElapsedMs !== null) return Math.max(0, finalElapsedMs);
    if (entries.length > 0) return entries[entries.length - 1].elapsedMs;
    return 0;
  }, [entries, finalElapsedMs, nowMs, startedAt, syncing]);

  const percent = useMemo(() => {
    if (total <= 0) return syncing ? 0 : 100;
    if (!syncing && phase === "success") return 100;
    const ratio = Math.min(1, Math.max(0, completed / total));
    return Math.round(ratio * 100);
  }, [completed, phase, syncing, total]);

  const filledBlocks = Math.round((percent / 100) * PROGRESS_BAR_WIDTH);
  const barFilled = "█".repeat(filledBlocks);
  const barEmpty = "░".repeat(Math.max(0, PROGRESS_BAR_WIDTH - filledBlocks));

  const statusText = phase === "running"
    ? (saving ? "写入本地" : runningVerb)
    : phase === "success"
      ? "已完成"
      : phase === "warning"
        ? "部分失败"
        : phase === "cancelled"
          ? "已取消"
          : "失败";

  function handleScroll() {
    const node = bodyRef.current;
    if (!node) return;
    const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
    setFollowTail(distance <= 24);
  }

  function jumpToBottom() {
    setFollowTail(true);
    const node = bodyRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }

  async function copyLogs() {
    const plain = entries
      .map((entry) => {
        if (entry.level === "cmd") return entry.text;
        const prefix = `[${formatLogStamp(entry.elapsedMs)}] ${entry.tag}`;
        return entry.detail ? `${prefix} ${entry.text} — ${entry.detail}` : `${prefix} ${entry.text}`;
      })
      .join("\n");
    try {
      await navigator.clipboard.writeText(plain);
      setCopied(true);
    } catch {
      // Clipboard unavailable in restricted contexts; keep UI quiet.
    }
  }

  const runningSummary = saving
    ? "正在写入本地 SQLite 数据库..."
    : activeLabels.length > 0
      ? `${activePrefix}: ${activeLabels.join("、")}`
      : "正在连接云端接口...";

  return (
    <section
      className={`asset-sync-terminal is-${phase}`}
      aria-label="资产同步实时终端输出"
      aria-busy={syncing}
    >
      <div className="asset-sync-terminal-head">
        <div className="asset-sync-terminal-title">
          <Terminal size={13} aria-hidden="true" />
          <span className="asset-sync-terminal-cmd">{commandName}</span>
          <span className="asset-sync-terminal-sep" aria-hidden="true">/</span>
          <span className="asset-sync-terminal-target" title={`${providerLabel} · ${accountName}`}>
            {providerLabel} · {accountName}
          </span>
        </div>
        <div className="asset-sync-terminal-meta">
          <span className={`asset-sync-terminal-badge is-${phase}`}>
            <span className="asset-sync-terminal-dot" aria-hidden="true" />
            {statusText}
          </span>
          <span className="asset-sync-terminal-stat">{completed}/{total}</span>
          <span className="asset-sync-terminal-stat">{formatDuration(elapsedMs)}</span>
          <button
            type="button"
            className="asset-sync-terminal-copy"
            onClick={() => void copyLogs()}
            disabled={entries.length === 0}
            aria-label={copied ? "已复制同步日志" : "复制同步日志"}
            title={copied ? "已复制" : "复制日志"}
          >
            {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
            <span>{copied ? "已复制" : "复制"}</span>
          </button>
        </div>
      </div>

      <div className="asset-sync-terminal-body-wrap">
        <div
          ref={bodyRef}
          className="asset-sync-terminal-body"
          role="log"
          aria-live="polite"
          aria-relevant="additions"
          onScroll={handleScroll}
        >
          {entries.map((entry) => (
            <div key={entry.id} className={`asset-sync-log-line is-${entry.level}`}>
              {entry.level === "cmd" ? (
                <span className="asset-sync-log-cmd">{entry.text}</span>
              ) : (
                <>
                  <span className="asset-sync-log-time">[{formatLogStamp(entry.elapsedMs)}]</span>
                  <span className="asset-sync-log-tag">{entry.tag}</span>
                  <span className="asset-sync-log-text">
                    {entry.text}
                    {entry.detail ? <span className="asset-sync-log-detail"> · {entry.detail}</span> : null}
                  </span>
                </>
              )}
            </div>
          ))}
        </div>
        {!followTail && entries.length > 0 && (
          <button
            type="button"
            className="asset-sync-terminal-tail"
            onClick={jumpToBottom}
            aria-label="滚动到最新同步日志"
          >
            <ArrowDown size={12} aria-hidden="true" />
            <span>最新输出</span>
          </button>
        )}
      </div>

      <div className="asset-sync-terminal-foot" role="status" aria-live="polite">
        {syncing ? (
          <>
            <span className="asset-sync-terminal-spinner" aria-hidden="true">
              {SPINNER_FRAMES[tick]}
            </span>
            <span className="asset-sync-terminal-bar" aria-hidden="true">
              [<span className="is-filled">{barFilled}</span><span className="is-empty">{barEmpty}</span>]
            </span>
            <span className="asset-sync-terminal-pct">{String(percent).padStart(3, " ")}%</span>
            <span className="asset-sync-terminal-activity" title={runningSummary}>{runningSummary}</span>
            <span className="asset-sync-terminal-cursor" aria-hidden="true" />
          </>
        ) : (
          <>
            <span className={`asset-sync-terminal-exit is-${phase}`} aria-hidden="true">
              {phase === "success" ? "✓" : phase === "warning" || phase === "cancelled" ? "!" : "✗"}
            </span>
            <span className="asset-sync-terminal-activity">
              {summaryLine || `处理结束 (${completed}/${total} · ${formatDuration(elapsedMs)})`}
            </span>
          </>
        )}
      </div>
    </section>
  );
}
