import { ToastNotice } from "../../shared/ToastNotice";
import { useEffect, useState } from "react";
import { Check, ChevronRight, Globe2, Info, LoaderCircle, Monitor, Network, Pencil, Plus, RotateCw, ScanSearch, Save, ShieldCheck, Trash2, Wifi } from "lucide-react";
import { networkClient, networkPreviewEnabled, type PoolStatus, type ProxyCandidate, type ProxyStatus } from "../../platform/clients/network";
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

export function NetworkSettingsPage({ mobile = false }: { mobile?: boolean }) {
  const [pool, setPool] = useState<PoolStatus>({ enabled: false, selectedId: null, proxies: [] });
  const [drafts, setDrafts] = useState<ProxyDraft[]>([]);
  const [draft, setDraft] = useState<ProxyDraft | null>(null);
  const [busyAction, setBusyAction] = useState<"load" | "save" | "detect" | { type: "test"; proxyId: string } | null>(null);
  const busy = busyAction !== null;
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [candidates, setCandidates] = useState<ProxyCandidate[]>([]);
  const [latencies, setLatencies] = useState<Record<string, number>>({});
  const shareLinkScheme = draft ? detectProxyShareLink(draft.host) : null;
  const shareLinkHint = shareLinkScheme ? `检测到 ${shareLinkScheme} 节点分享链接：当前仅支持 HTTP / HTTPS / SOCKS5 / SOCKS4。请先在 v2rayN、Clash 或 sing-box 中导入并启动该节点，再点「检测本机代理」添加本地端口（如 127.0.0.1:10808）。` : "";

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
    } catch (reason) { setError(reason instanceof Error ? reason.message : "读取代理池失败"); }
    finally { setBusyAction(null); }
  }
  useEffect(() => { if (supportsNetworkProxy) void load(); }, []);

  function updateDraft(id: string, patch: Partial<ProxyDraft>) {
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
    setDraft({
      ...proxy,
      protocol: parts.protocol ?? proxy.protocol ?? "http",
      host: parts.host || proxy.host,
      port: parts.port || proxy.port,
      username: proxy.authConfigured ? "" : proxy.username,
      password: proxy.authConfigured ? "" : proxy.password,
    });
  }
  function applyDraft() {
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
    setError("");
    setDrafts(items => items.some(item => item.id === nextDraft.id)
      ? items.map(item => item.id === nextDraft.id ? nextDraft : item)
      : [...items, nextDraft]);
    setLatencies(current => { const next = { ...current }; delete next[nextDraft.id]; return next; });
    setDraft(null);
  }
  function remove(id: string) {
    const next = drafts.filter(item => item.id !== id);
    setLatencies(current => { const value = { ...current }; delete value[id]; return value; });
    setDrafts(next); setDraft(current => current?.id === id ? null : current);
    setPool(current => ({ ...current, proxies: next, selectedId: current.selectedId === id ? next[0]?.id ?? null : current.selectedId, enabled: current.enabled && next.length > 0 }));
  }
  function addDraft() { setError(""); setCandidates([]); setDraft(emptyDraft()); }

  async function save() {
    setBusyAction("save"); setError(""); setMessage("");
    try {
      const value = await networkClient.save({
        enabled: pool.enabled, selectedId: pool.selectedId,
        proxies: drafts.map(({ id, name, url, username, password }) => ({ id, name, url, username, password })),
      });
      setPool(value);
      setDrafts(value.proxies.map(proxy => {
        const parts = parseProxyUrlParts(proxy.url);
        return { ...proxy, username: "", password: "", protocol: parts.protocol ?? "http", host: parts.host, port: parts.port };
      }));
      setDraft(null); setMessage("代理池已保存；已选择的代理将作为全局代理使用。");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "保存代理池失败"); }
    finally { setBusyAction(null); }
  }
  async function test(proxy: ProxyDraft) {
    setBusyAction({ type: "test", proxyId: proxy.id }); setError(""); setMessage("");
    setLatencies(current => { const next = { ...current }; delete next[proxy.id]; return next; });
    try {
      const latency = await networkClient.test({ proxyId: proxy.id, url: proxy.url, username: proxy.username, password: proxy.password, keepAuth: proxy.authConfigured && !proxy.username && !proxy.password });
      setLatencies(current => ({ ...current, [proxy.id]: latency }));
      setMessage(`“${proxy.name || "未命名代理"}”连通性测试成功。`);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "代理连接测试失败"); }
    finally { setBusyAction(null); }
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
                  <small>{proxy.url || "未填写地址"} · {proxy.authConfigured ? "已配置认证" : "无认证"}{latencies[proxy.id] !== undefined ? ` · 延迟 ${latencies[proxy.id]} ms` : ""}</small>
                </span>
              </label>
              <div className="mnet-proxy-actions">
                <button type="button" aria-label={`测试${proxy.name || "代理"}`} title="测试连接" disabled={busy || !proxy.url} onClick={() => void test(proxy)}>{busyAction && typeof busyAction === "object" && busyAction.type === "test" && busyAction.proxyId === proxy.id ? <LoaderCircle size={15} className="mobile-spin" aria-hidden="true" /> : <Wifi size={15} aria-hidden="true" />}</button>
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
        subtitle="配置后先加入代理池，再保存代理池使更改生效。"
        icon={<Network size={18} aria-hidden="true" />}
        size="small"
        className="network-proxy-dialog"
        busy={busy}
        onClose={() => setDraft(null)}
        bodyClassName="network-proxy-dialog-body"
        footer={<><button type="button" className="secondary" onClick={() => setDraft(null)}>取消</button><button type="button" className="primary" disabled={busy} onClick={applyDraft}>{drafts.some(item => item.id === draft.id) ? "应用修改" : "加入代理池"}</button></>}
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
        <div className="network-proxy-credentials"><label>账号（可选）<input value={draft.username} onChange={event => updateDraft(draft.id, { username: event.target.value })} autoComplete="off" placeholder={draft.authConfigured ? "已保存，留空保留" : "无账号请留空"} /></label><label>密码（可选）<SecretField key={draft.id} secretLabel="代理密码" value={draft.password} reveal={draft.authConfigured && pool.proxies.some(item => item.id === draft.id) ? () => networkClient.revealPassword(draft.id) : undefined} onChange={event => updateDraft(draft.id, { password: event.target.value })} autoComplete="new-password" placeholder={draft.authConfigured ? "已保存，留空保留" : "无密码请留空"} /></label></div>
        <p className="network-pool-hint">支持 HTTP / HTTPS / SOCKS5 / SOCKS4（支持粘贴完整 URL 自动拆分）。凭据仅在本机加密保存。{draft.url && !shareLinkScheme ? `当前地址：${draft.url}` : ""}</p>
        {shareLinkHint && <p className="network-settings-notice" role="status">{shareLinkHint}</p>}
        {error && <p className="network-settings-error" role="alert">{error}</p>}
      </SharedDialog>}
    </>}
  </section>;

  return <section className={`settings-grid settings-list network-settings${mobile ? " mobile-network-settings" : ""}`}>
    <div className="network-settings-heading"><div><h2><Network size={18} />全局出站代理</h2><p>为应用出站请求指定默认代理。账号或功能单独配置的代理优先；未单独配置时使用这里选择的代理。</p></div><button type="button" className="secondary" onClick={() => void load()} disabled={!supportsNetworkProxy || busy}>{busyAction === "load" ? <LoaderCircle size={14} className="spin" /> : <RotateCw size={14} />}{busyAction === "load" ? "刷新中" : "刷新"}</button></div>
    {!supportsNetworkProxy ? <p className="network-settings-notice">网络代理设置仅支持桌面客户端与手机 App，浏览器预览版不会模拟代理状态。</p> : <>
      <div className="network-settings-card">
        <div className="network-pool-toolbar"><label className="network-proxy-toggle"><input type="checkbox" role="switch" checked={pool.enabled} onChange={event => setPool(current => ({ ...current, enabled: event.target.checked }))} /><span><strong>启用全局出站代理</strong><small>从下方代理池中选择默认代理；关闭时不额外指定代理</small></span></label><button type="button" className="secondary" onClick={addDraft} disabled={busy}><Plus size={14} />添加代理</button></div>
        {drafts.length === 0 ? <div className="network-pool-empty">代理池为空。添加一个 HTTP / HTTPS / SOCKS5 代理后即可选择使用。</div> : <div className="network-pool-list" role="radiogroup" aria-label="选择全局代理">
          {drafts.map(proxy => {
            const isSelected = pool.selectedId === proxy.id;
            const protoMatch = proxy.url.match(/^([a-z0-9]+):\/\//i);
            const protoLabel = protoMatch ? protoMatch[1].toUpperCase() : "";
            const latency = latencies[proxy.id];
            return <article className={`network-pool-item${isSelected ? " is-selected" : ""}`} key={proxy.id}>
              <label className="network-pool-choice"><input type="radio" name="global-proxy-choice" checked={isSelected} onChange={() => setPool(current => ({ ...current, selectedId: proxy.id }))} /><span className="network-pool-details"><span className="network-pool-title"><strong>{proxy.name || "未命名代理"}</strong>{protoLabel && <em className="network-pool-badge is-proto">{protoLabel}</em>}{isSelected && <em className="network-pool-badge is-active">当前选择</em>}</span><span className="network-pool-url">{proxy.url || "未填写地址"}</span><small className="network-pool-meta"><span>{proxy.authConfigured ? "已配置认证" : "无认证"}</span>{latency !== undefined && <span className="network-pool-latency">延迟 {latency} ms</span>}</small></span></label>
              <div className="network-pool-item-actions"><button type="button" className="secondary network-pool-test-btn" aria-label={`测试${proxy.name || "代理"}`} title="测试连接" disabled={busy || !proxy.url} onClick={() => void test(proxy)}>{busyAction && typeof busyAction === "object" && busyAction.type === "test" && busyAction.proxyId === proxy.id ? <LoaderCircle size={13} className="spin" /> : <Wifi size={13} />}{busyAction && typeof busyAction === "object" && busyAction.type === "test" && busyAction.proxyId === proxy.id ? "测试中" : "测试"}</button><button type="button" className="secondary network-pool-icon-btn" aria-label={`编辑${proxy.name || "代理"}`} title="编辑" disabled={busy} onClick={() => edit(proxy)}><Pencil size={13} /></button><button type="button" className="secondary danger network-pool-icon-btn" aria-label={`移除${proxy.name || "代理"}`} title="移出代理池" disabled={busy} onClick={() => remove(proxy.id)}><Trash2 size={13} /></button></div>
            </article>;
          })}
        </div>}
        <div className="network-proxy-actions"><span className="network-pool-summary">共 {drafts.length} 个代理 · {pool.enabled ? "全局代理已启用" : "全局代理未启用"}</span><button type="button" className="primary" disabled={busy} onClick={() => void save()}>{busyAction === "save" ? <LoaderCircle size={14} className="spin" /> : <Save size={14} />}{busyAction === "save" ? "保存中" : "保存代理池"}</button></div>
      </div>
      <div className="network-priority-card"><h3><ShieldCheck size={15} />代理优先级</h3><ol><li><strong>账号/功能专属代理</strong><span>该请求使用自己的代理。</span></li><li><strong>全局代理池</strong><span>没有专属代理且全局已开启时，使用当前选择项。</span></li><li><strong>直连/系统网络</strong><span>前两者都未启用时，不额外指定代理；操作系统代理或 VPN 仍可能生效。</span></li></ol><p>支持 HTTP、HTTPS、SOCKS5 / SOCKS5H / SOCKS4（含可选账密认证，兼容 v2rayN、Clash、sing-box 等）。代理认证信息在本机加密保存，代理地址和认证信息不会写入 API 日志。全局代理使用当前应用进程代理环境变量，应用启动的兼容子进程可能继承这些变量。设置对新建连接生效。</p></div>
      <ToastNotice message={error && !draft ? error : message} tone={error && !draft ? "error" : undefined} />
      {draft && <SharedDialog sizeStorageKey="features/settings/network-settings-page/network-settings-page"
        title={drafts.some(item => item.id === draft.id) ? "编辑代理" : "添加代理"}
        subtitle="配置后先加入代理池，再保存代理池使更改生效。"
        icon={<Network size={18} aria-hidden="true" />}
        size="small"
        className="network-proxy-dialog"
        busy={busy}
        onClose={() => setDraft(null)}
        bodyClassName="network-proxy-dialog-body"
        footer={<><button type="button" className="secondary" onClick={() => setDraft(null)}>取消</button><button type="button" className="primary" disabled={busy} onClick={applyDraft}>{drafts.some(item => item.id === draft.id) ? "应用修改" : "加入代理池"}</button></>}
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
        {!mobile && <div className="network-pool-editor-actions"><button type="button" className="secondary" disabled={busy} onClick={() => void detect()}>{busyAction === "detect" ? <LoaderCircle size={14} className="spin" /> : <ScanSearch size={14} />}{busyAction === "detect" ? "检测中" : "检测本机代理"}</button>{candidates.map((candidate, index) => <button type="button" className="network-candidate-chip" key={`${candidate.url}-${index}`} onClick={() => applyCandidate(candidate)}>{candidate.url}<small>{candidate.source}{candidate.enabled ? " · 运行中/已启用" : ""}</small></button>)}</div>}
        <div className="network-proxy-credentials"><label>账号（可选）<input value={draft.username} onChange={event => updateDraft(draft.id, { username: event.target.value })} autoComplete="off" placeholder={draft.authConfigured ? "已保存，留空保留" : "无账号请留空"} /></label><label>密码（可选）<SecretField key={draft.id} secretLabel="代理密码" value={draft.password} reveal={draft.authConfigured && pool.proxies.some(item => item.id === draft.id) ? () => networkClient.revealPassword(draft.id) : undefined} onChange={event => updateDraft(draft.id, { password: event.target.value })} autoComplete="new-password" placeholder={draft.authConfigured ? "已保存，留空保留" : "无密码请留空"} /></label></div>
        <p className="network-pool-hint">支持 HTTP / HTTPS / SOCKS5 / SOCKS4（支持粘贴完整 URL 自动拆分）。凭据仅在本机加密保存。{draft.url && !shareLinkScheme ? `当前地址：${draft.url}` : ""}</p>
        {shareLinkHint && <p className="network-settings-notice" role="status">{shareLinkHint}</p>}
        {error && <p className="network-settings-error" role="alert">{error}</p>}
      </SharedDialog>}
    </>}
  </section>;
}
