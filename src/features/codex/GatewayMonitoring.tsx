import { ToastNotice } from "../../shared/ToastNotice";
import { useEffect, useRef, useState } from "react";
import { Check, Copy, RefreshCw, Save, Zap } from "lucide-react";
import { SharedDialog } from "../../shared/SharedDialog";
import { codexClient, type CodexAccount, type CodexCallDetail, type CodexCallLog, type CodexGatewayState, type CodexGatewaySettings } from "../../platform/clients/codex";

import { isQuotaResetDue, quotaPresentation, quotaResetTime, quotaStatusNames, remainingPercent, useQuotaClock, windowName } from "./quotaPresentation";

export function PoolQuota({ account }: { account: CodexAccount }) {
  const now = useQuotaClock();
  const presentation = quotaPresentation(account, now);
  return <span className="codex-pool-account"><strong>{account.label}</strong><small>{quotaStatusNames[presentation.status]}</small>
    {account.authMode === "apikey" ? <small>API 账单计费 · 无订阅额度</small> : account.quota.windows.length ? account.quota.windows.map((window, index) => <small key={index}>
      {windowName(window.windowMinutes)} · {remainingPercent(window) != null ? `${Math.round(remainingPercent(window)!)}% 剩余（缓存）` : "额度未知"}<br /><span className={isQuotaResetDue(window.resetsAt, now) ? "codex-quota-reset-due" : undefined}>{quotaResetTime(window.resetsAt, now)}</span>
    </small>) : <small>尚未获取额度</small>}
    <small>额度更新：{account.quota.fetchedAt ? new Date(account.quota.fetchedAt).toLocaleString() : "未刷新"}{presentation.status === "stale" ? " · 已过期" : ""}</small>
    {account.lastError && <small className="codex-pool-warning">上次额度刷新失败</small>}
  </span>;
}

const outcomeNames: Record<string, string> = { completed: "完成", cancelled: "客户端取消", timeout: "超时", request_rejected: "授权或请求被拒绝", validation_error: "参数校验失败", affinity_required: "缺少会话标识", no_available_account: "无可用账号", upstream_error: "上游拒绝或连接失败", catalog_error: "模型目录失败", stream_error: "流中断" };
const outcomeTone = (outcome: string) => outcome === "completed" ? "is-ok" : outcome === "cancelled" || outcome === "timeout" ? "is-warn" : "is-error";

export function GatewayMonitoring({ accounts, state, locked, act, onState, logsOpen, onClose }: { logsOpen: boolean; onClose: () => void; accounts: CodexAccount[]; state: CodexGatewayState | null; locked: boolean; act: (run: () => Promise<void>) => Promise<void>; onState: (next: CodexGatewayState) => void }) {
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<CodexCallDetail | null>(null);
  const [detailError, setDetailError] = useState("");
  const [copiedSection, setCopiedSection] = useState<string | null>(null);
  const [logError, setLogError] = useState("");
  useEffect(() => { if (!logsOpen) { setSelected(null); setDetail(null); setDetailError(""); setCopiedSection(null); } }, [logsOpen]);
  const copyJson = (label: string, value: unknown) => {
    const text = value == null ? "" : JSON.stringify(value, null, 2);
    if (!text) return;
    void navigator.clipboard?.writeText(text).then(() => {
      setCopiedSection(label);
      window.setTimeout(() => setCopiedSection((cur) => (cur === label ? null : cur)), 1500);
    });
  };
  useEffect(() => { let cancelled=false; setDetail(null); setDetailError(""); if (logsOpen && selected) void codexClient.gatewayLogDetail(selected).then(value => { if (!cancelled) setDetail(value); }).catch(() => { if (!cancelled) setDetailError("详情不可用，日志可能已清除或过期，请刷新列表。"); }); return () => { cancelled=true; }; }, [logsOpen, selected]);
  const [logs, setLogs] = useState<CodexCallLog[]>([]);
  const [strategy, setStrategy] = useState<CodexGatewaySettings["strategy"]>("round_robin");
  const [cooldown, setCooldown] = useState("60");
  const [feedback, setFeedback] = useState("");
  const initialized = useRef(false);
  const alive = useRef(true);
  const logRevision = useRef(0);
  const supported = !!state?.settings;
  useEffect(() => { if (!initialized.current && state?.settings) { setStrategy(state.settings.strategy); setCooldown(String(state.settings.cooldownSeconds)); initialized.current = true; } }, [state?.settings]);
  useEffect(() => { alive.current=true; return () => { alive.current=false; }; }, []);
  useEffect(() => {
    if (!supported || !logsOpen) return;
    let cancelled = false;
    let reading = false;
    const read = async () => { if (reading) return; reading = true; const revision = ++logRevision.current; try { const rows = await codexClient.gatewayLogs(); if (!cancelled && alive.current && revision === logRevision.current) { setLogs(rows); setLogError(""); setSelected(current => rows.some(row => row.id === current) ? current : null); } } catch { if (!cancelled) setLogError("读取调用日志失败，请刷新重试。"); } finally { reading = false; } };
    void read(); const timer = window.setInterval(() => void read(), 3000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [supported, state?.running, logsOpen]);
  const logAct = (run: () => Promise<void>) => act(async () => { setLogError(""); try { await run(); } catch (error) { if (alive.current) setLogError("日志操作失败，请重试。"); throw error; } });
  const invalid = !/^\d+$/.test(cooldown) || +cooldown < 5 || +cooldown > 3600;
  return <>
    <section className="codex-api-card codex-routing-card"><div className="codex-routing-heading"><Zap size={27} aria-hidden="true" /><div><h3>轮询规则</h3><p>按规则分配服务账号，提高请求稳定性</p></div></div><div className="codex-gateway-rules">
      <label>账号选择规则<select aria-label="账号选择规则" value={strategy} disabled={locked || !supported} onChange={(event) => setStrategy(event.target.value as CodexGatewaySettings["strategy"])}><option value="round_robin">依次轮询</option><option value="quota_first">剩余额度优先</option><option value="ordered">按账号池顺序优先</option></select></label>
      <label>失败冷却（秒）<input aria-label="失败冷却秒数" type="number" min={5} max={3600} value={cooldown} disabled={locked || !supported} onChange={(event) => setCooldown(event.target.value)} /></label>
      <button disabled={locked || !supported || invalid} onClick={() => void act(async () => { const next = await codexClient.configureGateway({ loggingEnabled: state?.settings?.loggingEnabled ?? false, strategy, cooldownSeconds: +cooldown }); if (alive.current) { onState(next); setFeedback("轮询规则已保存并生效"); } })}><Save size={14} aria-hidden="true" />保存轮询规则</button>
    </div><details className="codex-routing-help"><summary>规则说明</summary><p className="codex-api-description">依次轮询分配新请求；顺序优先使用列表中第一个可用账号。额度优先比较各窗口最低剩余比例，15 分钟前或已过重置时间的数据视为未知，已知耗尽账号跳过，未知额度作为候补。已绑定会话保持原账号，冷却期间不切换工具上下文。</p><p className="codex-api-description">规则保存后立即生效，重启后沿用。认证失效至少冷却 300 秒，不自动重放失败请求。额度来自账号总览的上次刷新，不是实时消耗估算；刷新后重新保存规则即可更新路由使用的额度。</p></details>{!logsOpen && feedback && <ToastNotice message={feedback} />}{invalid && <p className="codex-card-error" role="alert">失败冷却时间须为 5–3600 秒。</p>}</section>
    {logsOpen && <SharedDialog sizeStorageKey="features/codex/gateway-monitoring/gateway-monitoring" title="调用日志" subtitle="仅保存在当前服务内存中；开启后最多保留最近 500 条请求与详情" className="codex-dialog codex-log-dialog" bodyClassName="codex-log-dialog-body" onClose={onClose} footer={<button type="button" className="secondary" onClick={onClose}>关闭</button>}><div className="codex-log-workspace">
      <div className="codex-log-toolbar">
        <div className="codex-log-toolbar-title"><h3>调用记录</h3><span className="codex-badge">{logs.length} 条</span></div>
        <div className="codex-log-toolbar-actions">
          <label className="codex-log-toggle"><input type="checkbox" aria-label="记录调用日志" checked={state?.settings?.loggingEnabled ?? false} disabled={locked || !supported} onChange={(event) => { const enabled = event.target.checked; void logAct(async () => { const next = await codexClient.configureGateway({ ...state!.settings!, loggingEnabled: enabled }); if (alive.current) { onState(next); setFeedback(enabled ? "调用日志已开启" : "调用日志已关闭"); } }); }} /><span>记录调用日志</span></label>
          <button type="button" disabled={locked || !supported} onClick={() => void logAct(async () => { const revision = ++logRevision.current; const rows = await codexClient.gatewayLogs(); if (alive.current && revision === logRevision.current) { setLogs(rows); setFeedback("调用日志已刷新"); } })}><RefreshCw aria-hidden="true" size={14} />刷新日志</button>
          <button type="button" disabled={locked || !logs.length} onClick={() => void logAct(async () => { await codexClient.clearGatewayLogs(); logRevision.current++; if (alive.current) { setLogs([]); setSelected(null); setDetail(null); setFeedback("调用日志已清空"); } })}>清空日志</button>
        </div>
      </div>
      <details className="codex-log-help"><summary>日志与脱敏说明</summary><p className="codex-api-description">默认关闭。开启后最多保留最近 500 条，详情总量不超过 8 MB，超过时移除旧记录。仅保存在当前服务内存中，停止服务后清除；关闭后停止记录，已有日志仍可查看。详情显示请求正文、转换后参数、回复和工具内容；认证头、密钥等凭据脱敏。详情有大小上限，流式事件最多展示 12 条（含终止事件）。流式请求结束时记录，HTTP 200 仍可能伴随流中断。</p></details>
      {logError && <p role="alert" className="codex-card-error">{logError}</p>}
      {logsOpen && feedback && <ToastNotice message={feedback} />}
      {!logs.length ? <p className="codex-log-empty" role="status">{state?.settings?.loggingEnabled ? "暂无调用日志，完成一次请求后将显示。" : "日志记录已关闭，开启后可查看调用状态。"}</p> : <div className="codex-call-log-scroll" tabIndex={0} role="region" aria-label="调用日志列表"><table className="codex-call-log"><thead><tr><th>详情</th><th>时间</th><th>接口 / 模型</th><th>账号</th><th>HTTP / 上游</th><th>结果</th><th>耗时 / Token</th></tr></thead><tbody>{logs.map((log) => <tr key={log.id} className={selected === log.id ? "codex-log-selected" : ""}><td><button type="button" className="codex-log-view-btn" aria-label={`查看调用 ${log.id} 详情`} aria-haspopup="dialog" aria-controls="codex-log-detail" onClick={() => setSelected(log.id)}>查看</button></td><td className="codex-log-time">{new Date(log.timestamp).toLocaleTimeString()}</td><td className="codex-log-endpoint"><code>{log.endpoint}</code><small>{log.model ?? "—"}{log.streaming ? " · 流式" : ""}</small></td><td className="codex-log-account">{accounts.find((account) => account.id === log.accountId)?.label ?? (log.accountId ? `账号 #${log.accountId}` : "未分配")}</td><td className="codex-log-status">{log.status} / {log.upstreamStatus ?? "—"}</td><td className="codex-log-result"><span className={`codex-log-outcome ${outcomeTone(log.outcome)}`}>{outcomeNames[log.outcome] ?? "未知"}</span></td><td className="codex-log-metrics">{log.durationMs} ms<small>输入 {log.inputTokens ?? "—"} / 输出 {log.outputTokens ?? "—"}</small></td></tr>)}</tbody></table></div>}
    </div></SharedDialog>}
    {logsOpen && selected && <SharedDialog sizeStorageKey="features/codex/gateway-monitoring/gateway-monitoring/2" title="调用详情" subtitle={`请求 ID：${selected}`} className="codex-dialog codex-log-dialog codex-log-detail-dialog" bodyClassName="codex-log-dialog-body" onClose={() => setSelected(null)} footer={<button type="button" className="secondary" onClick={() => setSelected(null)}>关闭</button>}>
    {selected && <div className="codex-log-workspace">{detailError ? <p role="alert" className="codex-card-error">{detailError}</p> : !detail ? <p role="status" className="codex-log-empty">正在读取详情…</p> : <>
      {detail.truncated && <p role="status" className="codex-api-description">内容超过展示上限，已截断；事件共 {detail.eventCount} 条。</p>}
      <div className="codex-log-parameters">{([["客户端上送参数", detail.request], ["网关上送参数（转换后）", detail.forwarded], ["返回参数", detail.response]] as const).map(([title, value]) => <details key={title} className="codex-log-detail-card" open><summary><span>{title}</span>{value != null && <button type="button" className="codex-log-copy-btn" onClick={(event) => { event.preventDefault(); event.stopPropagation(); copyJson(title, value); }}>{copiedSection === title ? <><Check size={12} aria-hidden="true" />已复制</> : <><Copy size={12} aria-hidden="true" />复制</>}</button>}</summary><pre tabIndex={0} aria-label={title}>{value == null ? "未捕获参数（请求可能在此阶段之前失败，或来自旧版记录）" : JSON.stringify(value, null, 2)}</pre></details>)}</div>
      <details className="codex-log-detail-card"><summary><span>流式事件 · {detail.events.length} / {detail.eventCount}</span>{detail.events.length > 0 && <button type="button" className="codex-log-copy-btn" onClick={(event) => { event.preventDefault(); event.stopPropagation(); copyJson("流式事件", detail.events); }}>{copiedSection === "流式事件" ? <><Check size={12} aria-hidden="true" />已复制</> : <><Copy size={12} aria-hidden="true" />复制</>}</button>}</summary><pre tabIndex={0} aria-label="流式事件">{JSON.stringify(detail.events, null, 2)}</pre></details>
    </>}</div>}
    </SharedDialog>}
  </>;
}
