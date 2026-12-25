import { useEffect, useMemo, useState, type FormEvent } from "react";
import { AlertCircle, ArrowLeft, Copy, Globe, KeyRound, Loader2, Mail, MapPin, Monitor, RefreshCw, ShieldCheck, Square } from "lucide-react";
import { memberClient, type Member, type MemberLoginRecord } from "../platform/clients/member";
import { readRememberedMemberEmail, rememberMemberEmail } from "../features/member/memberEmail";
import { PaginationBar } from "../shared/PaginationBar";
import { IpLocation } from "../features/servers/IpLocation";
import { locationAddress, startLocationBatch, stopLocationBatch, useIpLocations } from "../features/servers/ip-location-store";

const LOGIN_EVENT_LABELS: Record<MemberLoginRecord["event"], string> = {
  login: "登录",
  register: "注册",
  logout: "退出",
  send_code: "发送验证码",
};

function formatBeijingTime(value: string) {
  const normalized = value.includes("T") ? value : value.replace(" ", "T");
  const date = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized) ? normalized : `${normalized}Z`);
  if (Number.isNaN(date.getTime())) return value;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("zh-CN", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    })
      .formatToParts(date)
      .map(part => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

export function MobileMemberPage({ member, onMember, onBack, onNotice, openInbox = false, onInboxOpened, onUnreadCount }: { member: Member | null; onMember: (member: Member | null) => void; onBack: () => void; onNotice: (message: string) => void; openInbox?: boolean; onInboxOpened?: () => void; onUnreadCount?: (count: number) => void }) {
  const [email, setEmail] = useState(readRememberedMemberEmail);
  const [code, setCode] = useState("");
  const [remaining, setRemaining] = useState(0);
  const [busy, setBusy] = useState(false);
  const [sendingCode, setSendingCode] = useState(false);
  const [error, setError] = useState("");
  const [invalidField, setInvalidField] = useState<"email" | "code" | null>(null);
  const [logsOpen, setLogsOpen] = useState(false);
  const [logs, setLogs] = useState<MemberLoginRecord[]>([]);
  const [logsPage, setLogsPage] = useState(1);
  const [logsHasNext, setLogsHasNext] = useState(false);
  const [logsBusy, setLogsBusy] = useState(false);
  const [logsError, setLogsError] = useState("");
  const locationStore = useIpLocations();

  const missingIpTargets = useMemo(() => {
    const seen = new Set<string>();
    const targets: { ip: string; name: string }[] = [];
    for (const record of logs) {
      const address = locationAddress(record.ip || "");
      if (!address || address === "-" || seen.has(address)) continue;
      seen.add(address);
      if (!locationStore.entries.get(address)?.data) {
        targets.push({ ip: address, name: address });
      }
    }
    return targets;
  }, [logs, locationStore.entries]);

  const batchRunning = locationStore.batch.phase === "running";

  async function loadLoginLogs(page = logsPage) {
    setLogsBusy(true);
    setLogsError("");
    try {
      const items = await memberClient.loginLogs(page);
      setLogs(items);
      setLogsHasNext(items.length >= 20);
      onUnreadCount?.(0);
    } catch (reason) {
      setLogsError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLogsBusy(false);
    }
  }

  useEffect(() => {
    if (!remaining) return;
    const timer = window.setTimeout(() => setRemaining(value => Math.max(0, value - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [remaining]);

  useEffect(() => {
    if (!member) {
      setLogs([]);
      setLogsPage(1);
      setLogsHasNext(false);
      setLogsError("");
      setLogsOpen(false);
    }
  }, [member?.id]);

  useEffect(() => {
    if (!openInbox || !member) return;
    setLogsOpen(true);
    setLogsPage(1);
    onInboxOpened?.();
    void loadLoginLogs(1);
  }, [openInbox, member?.id]);

  const validateEmailValue = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return "请输入邮箱地址";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) return "请输入有效的邮箱地址";
    return "";
  };

  const handleLogin = async (event: FormEvent) => {
    event.preventDefault();
    const emailErr = validateEmailValue(email);
    if (emailErr) {
      setError(emailErr);
      setInvalidField("email");
      document.getElementById("mobile-member-email")?.focus();
      return;
    }
    const trimmedCode = code.trim();
    if (!trimmedCode) {
      setError("请输入 6 位邮箱验证码");
      setInvalidField("code");
      document.getElementById("mobile-member-code")?.focus();
      return;
    }
    if (!/^[0-9]{6}$/.test(trimmedCode)) {
      setError("验证码须为 6 位数字");
      setInvalidField("code");
      document.getElementById("mobile-member-code")?.focus();
      return;
    }
    rememberMemberEmail(email);
    setBusy(true);
    setError("");
    setInvalidField(null);
    try {
      onMember(await memberClient.login(email.trim(), trimmedCode));
      onNotice("登录成功");
      onBack();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const handlePageChange = (nextPage: number) => {
    setLogsPage(nextPage);
    void loadLoginLogs(nextPage);
  };

  const copyIp = async (ip: string) => {
    if (!ip) return;
    try {
      await navigator.clipboard.writeText(ip);
      onNotice(`已复制 IP：${ip}`);
    } catch {
      onNotice("复制失败，请手动长按复制");
    }
  };

  return <div className="mobile-member-page">
    {member ? logsOpen ? <section className="mobile-member-section mobile-member-inbox mobile-member-logs-view">
      <header className="mobile-member-logs-topbar">
        <button type="button" className="mobile-member-logs-back" aria-label="返回" onClick={onBack}><ArrowLeft size={20} aria-hidden="true" /></button>
        <h1>最近登录记录</h1>
        <button type="button" className="mobile-member-logs-icon-btn" aria-label="刷新最近登录记录" title="刷新" disabled={logsBusy} onClick={() => void loadLoginLogs(logsPage)}>
          <RefreshCw size={17} className={logsBusy ? "mobile-spin" : ""} aria-hidden="true" />
        </button>
      </header>

      <div className="mobile-member-logs-subbar">
        <span className="mobile-member-logs-caption">北京时间{logs.length > 0 ? ` · 第 ${logsPage} 页 · ${logs.length} 条` : ""}</span>
        {logs.length > 0 && (
          batchRunning ? (
            <button type="button" className="mobile-member-logs-batch is-running" disabled={locationStore.batch.stopping} onClick={() => stopLocationBatch()}>
              <Square size={11} aria-hidden="true" />
              <span>{locationStore.batch.stopping ? "停止中…" : `查询中 ${locationStore.batch.current}/${locationStore.batch.total} · 停止`}</span>
            </button>
          ) : missingIpTargets.length > 0 ? (
            <button type="button" className="mobile-member-logs-batch" onClick={() => void startLocationBatch(missingIpTargets)}>
              <MapPin size={12} aria-hidden="true" />
              <span>一键查归属地 ({missingIpTargets.length})</span>
            </button>
          ) : (
            <span className="mobile-member-logs-cached">本页归属地已缓存</span>
          )
        )}
      </div>

      {logsBusy && logs.length === 0 ? <p className="mobile-member-empty" role="status">正在读取登录记录…</p>
        : logsError && logs.length === 0 ? <div className="mobile-member-load-error" role="alert"><AlertCircle size={20} aria-hidden="true" /><strong>登录记录暂时无法加载</strong><p>{logsError}</p><button type="button" onClick={() => void loadLoginLogs(logsPage)} disabled={logsBusy}><RefreshCw size={15} aria-hidden="true" />重试</button></div>
        : logs.length > 0 ? <>
          {logsError && <p className="mobile-member-error" role="alert">{logsError}</p>}
          <ul className="mobile-member-login-logs" aria-label="最近登录记录列表">
            {logs.map((record, index) => {
              const ok = record.result === "success";
              return (
                <li key={`${record.created_at}-${record.event}-${index}`} className={`mobile-member-log-card${ok ? "" : " is-failed"}`}>
                  <div className="mobile-member-log-head">
                    <div className="mobile-member-log-event">
                      <span className={`mobile-member-log-dot${ok ? " is-success" : " is-failed"}`} aria-hidden="true" />
                      <strong>{LOGIN_EVENT_LABELS[record.event] ?? record.event}</strong>
                      <span className="mobile-member-log-source">
                        {record.client_type === "native" ? <Monitor size={11} aria-hidden="true" /> : <Globe size={11} aria-hidden="true" />}
                        {record.client_type === "native" ? "客户端" : "网站"}
                      </span>
                      {!ok && <span className="mobile-member-log-fail-tag">失败</span>}
                    </div>
                    <time className="mobile-member-log-time">{formatBeijingTime(record.created_at)}</time>
                  </div>
                  <div className="mobile-member-log-ipbox">
                    <button type="button" className="mobile-member-log-ip-copy" title={`复制 IP：${record.ip}`} onClick={() => void copyIp(record.ip)}>
                      <code>{record.ip}</code>
                      <Copy size={12} aria-hidden="true" />
                    </button>
                    <div className="mobile-member-log-location">
                      <IpLocation ip={record.ip} />
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
          <PaginationBar className="mobile-member-log-pagination" page={logsPage} pageSize={20} hasNext={logsHasNext} disabled={logsBusy} onPageChange={handlePageChange} />
        </> : <p className="mobile-member-empty" role="status">暂无登录记录</p>}
    </section> : <div className="mobile-member-empty" role="status">正在返回…</div> : <>
      <header className="mobile-member-heading"><button type="button" className="mobile-member-back" onClick={onBack} aria-label="返回"><ArrowLeft size={19} /></button><div><p>账户与身份</p><h1>登录 / 注册</h1></div></header>
      <p className="mobile-member-login-hint">同步昵称、头像与会员身份。本机云资源与凭据始终保存在本机。</p>
      <form className="mobile-member-login" noValidate onSubmit={event => void handleLogin(event)}>
        <label htmlFor="mobile-member-email">邮箱</label><div className={`mobile-member-input${invalidField === "email" ? " is-invalid" : ""}`}><Mail size={17} aria-hidden="true" /><input id="mobile-member-email" type="email" autoComplete="email" maxLength={254} value={email} disabled={busy} onChange={event => { setEmail(event.target.value); if (invalidField === "email") { setInvalidField(null); setError(""); } }} onBlur={event => rememberMemberEmail(event.currentTarget.value)} placeholder="输入你的邮箱" /></div>
        <label htmlFor="mobile-member-code">邮箱验证码</label><div className={`mobile-member-input${invalidField === "code" ? " is-invalid" : ""}`}><KeyRound size={17} aria-hidden="true" /><input id="mobile-member-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} disabled={busy} onChange={event => { setCode(event.target.value); if (invalidField === "code") { setInvalidField(null); setError(""); } }} placeholder="6 位验证码" /><button type="button" aria-busy={sendingCode} disabled={busy || sendingCode || remaining > 0} onClick={async () => {
          const emailErr = validateEmailValue(email);
          if (emailErr) {
            setError(emailErr);
            setInvalidField("email");
            document.getElementById("mobile-member-email")?.focus();
            return;
          }
          rememberMemberEmail(email);
          setSendingCode(true);
          setError("");
          setInvalidField(null);
          try {
            setRemaining(await memberClient.sendCode(email.trim()));
            onNotice("验证码已发送，请检查收件箱和垃圾邮件。");
          } catch (reason) {
            setError(reason instanceof Error ? reason.message : String(reason));
          } finally {
            setSendingCode(false);
          }
        }}>{sendingCode ? <><Loader2 size={14} className="mobile-spin" aria-hidden="true" /><span>发送中…</span></> : remaining ? `${remaining} 秒` : "获取验证码"}</button></div>
        {error && <p className="mobile-member-error" role="alert">{error}</p>}
        <p className="mobile-member-security"><ShieldCheck size={16} />新邮箱验证后自动注册 · 无需密码</p>
        <button type="submit" className="mobile-member-submit" aria-busy={busy} disabled={busy}>{busy ? <><Loader2 size={16} className="mobile-spin" aria-hidden="true" /><span>登录中…</span></> : "登录 / 注册"}</button>
      </form>
    </>}
  </div>;
}
