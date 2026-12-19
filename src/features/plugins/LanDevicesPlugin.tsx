import { ToastNotice } from "../../shared/ToastNotice";
import { useEffect, useMemo, useRef, useState } from "react";
import { Copy, Download, ExternalLink, Monitor, Network, Play, RefreshCw, RotateCw, Search, Square, Star, Trash2 } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { runningInTauri } from "../../platform/api";
import { DEFAULT_LAN_PORTS, LAN_PORT_PRESETS, lanClient, lanDeviceKey, lanService, type LanAnnotation, type LanDevice, type LanInterface, type LanLedger, type LanScan } from "../../platform/clients/lan";
import { SharedDialog } from "../../shared/SharedDialog";
import { MultiSelectFilter } from "../../shared/MultiSelectFilter";
import { PaginationBar } from "../../shared/PaginationBar";
import "./lan-devices.css";

const empty: LanLedger = { devices: [], history: [] };
const stateText = { running: "扫描中", completed: "已完成", cancelled: "已停止", failed: "未完整完成" };
const time = (value: number) => new Date(value).toLocaleString();
const interfaceKey = (i: LanInterface) => `${i.id}:${i.ip}:${i.networkKey}`;
const osText = (d: LanDevice) => d.manualOs ? `${d.manualOs} · 手动标记` : d.os ? `${d.os} · ${d.osStatus === "identified" ? "已识别（本机）" : "推测"}` : "系统未识别";
const vendorText = (d: LanDevice) => d.macKind === "local" ? "本地管理 MAC · 可能为随机地址" : d.vendor || "厂商未识别";
const HTTP_PORTS = new Set([80, 443, 8000, 8080, 8081, 8443, 8888, 9000]);
const HTTPS_PORTS = new Set([443, 8443]);
type SortMode = "default" | "latency" | "ports" | "recent";
type Connect = (ip: string, platform: "linux" | "windows", name: string) => void;

export function LanDevicesPlugin({ onConnect }: { onConnect?: Connect }) {
  const [interfaces, setInterfaces] = useState<LanInterface[]>([]);
  const [selected, setSelected] = useState("");
  const [range, setRange] = useState("");
  const [portText, setPortText] = useState(DEFAULT_LAN_PORTS);
  const [scan, setScan] = useState<LanScan | null>(null);
  const [ledger, setLedger] = useState<LanLedger>(empty);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  const [deviceFilters, setDeviceFilters] = useState<string[]>([]);
  const [sortBy, setSortBy] = useState<SortMode>("default");
  const [tab, setTab] = useState("devices");
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState<LanDevice | null>(null);
  const [editing, setEditing] = useState<LanAnnotation | null>(null);
  const [historyDetail, setHistoryDetail] = useState<LanScan | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const selectedRef = useRef(selected); selectedRef.current = selected;
  const networkRequest = useRef(0);
  const mounted = useRef(true);
  const operationLock = useRef(false);
  const scanGeneration = useRef(0);
  const network = interfaces.find(i => interfaceKey(i) === selected);
  const networkRef = useRef(network); networkRef.current = network;
  const running = scan?.status === "running";
  const currentScan = scan?.networkKey === network?.networkKey ? scan : null;

  async function loadLedger(key: string) {
    const generation = ++networkRequest.current;
    const result = await lanClient.ledger(key);
    if (mounted.current && generation === networkRequest.current && key === networkRef.current?.networkKey) setLedger(result);
  }
  async function refresh() {
    const rows = await lanClient.interfaces();
    if (!mounted.current) return;
    setInterfaces(rows);
    const next = rows.find(i => interfaceKey(i) === selectedRef.current) ?? rows[0];
    setSelected(next ? interfaceKey(next) : "");
    if (next) setRange(next.suggestedRange);
  }
  async function operate(action: () => Promise<void>) {
    if (operationLock.current) return;
    operationLock.current = true;
    setBusy(true); setError(""); setNotice("");
    try { await action(); } catch (reason) { if (mounted.current) setError(String(reason)); }
    finally { operationLock.current = false; if (mounted.current) setBusy(false); }
  }

  useEffect(() => {
    mounted.current = true;
    if (!runningInTauri) { setLoading(false); return; }
    let timer: ReturnType<typeof setTimeout>;
    let disposed = false;
    let finishedId = "";
    const poll = async () => {
      try {
        const generation = scanGeneration.current;
        const current = await lanClient.status();
        if (disposed) return;
        if (generation === scanGeneration.current) setScan(current);
        if (generation === scanGeneration.current && current && current.status !== "running" && finishedId !== current.id) {
          if (current.networkKey === networkRef.current?.networkKey) await loadLedger(current.networkKey);
          finishedId = current.id;
        }
      } catch (reason) { if (!disposed) setError(`刷新扫描状态失败：${String(reason)}`); }
      if (!disposed) timer = setTimeout(poll, 900);
    };
    void refresh().catch(reason => { if (!disposed) setError(String(reason)); }).finally(() => { if (!disposed) setLoading(false); });
    void poll();
    return () => { disposed = true; mounted.current = false; clearTimeout(timer); };
  }, []);

  useEffect(() => {
    setLedger(empty); setPage(1); setDetail(null); setEditing(null); setHistoryDetail(null); setConfirmClear(false);
    networkRequest.current++;
    if (network) void loadLedger(network.networkKey).catch(reason => { if (mounted.current && networkRef.current?.networkKey === network.networkKey) setError(String(reason)); });
  }, [network?.networkKey]);
  useEffect(() => setPage(1), [query, deviceFilters, sortBy, tab]);

  const rows = useMemo(() => {
    const map = new Map(ledger.devices.map(d => [lanDeviceKey(d), d]));
    for (const found of currentScan?.devices ?? []) {
      const key = lanDeviceKey(found);
      // During probing MAC may not yet be known; reconcile by IP only for this display.
      const previous = map.get(key) ?? ledger.devices.find(d => d.ip === found.ip && (!found.mac || !d.mac));
      if (previous) map.delete(lanDeviceKey(previous));
      map.set(key, previous ? { ...found, alias: previous.alias, note: previous.note, tags: previous.tags, favorite: previous.favorite, manualKind: previous.manualKind, manualOs: previous.manualOs } : found);
    }
    const seen = new Set((currentScan?.devices ?? []).map(d => d.ip));
    return [...map.values()].map(d => ({ ...d, seen: seen.has(d.ip) && (currentScan?.devices.some(v => v.ip === d.ip && (!v.mac || !d.mac || v.mac === d.mac)) ?? false) })).sort((a, b) => {
      if (sortBy === "latency") {
        const la = a.seen && a.latencyMs !== null ? a.latencyMs : Number.MAX_SAFE_INTEGER;
        const lb = b.seen && b.latencyMs !== null ? b.latencyMs : Number.MAX_SAFE_INTEGER;
        return la - lb || a.ip.localeCompare(b.ip, undefined, { numeric: true });
      }
      if (sortBy === "ports") {
        return b.ports.length - a.ports.length || Number(b.favorite) - Number(a.favorite) || a.ip.localeCompare(b.ip, undefined, { numeric: true });
      }
      if (sortBy === "recent") {
        return b.lastSeen - a.lastSeen || a.ip.localeCompare(b.ip, undefined, { numeric: true });
      }
      return Number(b.favorite) - Number(a.favorite) || a.ip.localeCompare(b.ip, undefined, { numeric: true });
    });
  }, [ledger.devices, currentScan, sortBy]);
  const deviceFilterOptions = [
    { value: "seen", label: "本次发现", count: rows.filter(d => d.seen).length },
    { value: "unseen", label: "本次未发现 / 历史", count: rows.filter(d => !d.seen).length },
    { value: "favorite", label: "已收藏", count: rows.filter(d => d.favorite).length },
    { value: "services", label: "有开放服务", count: rows.filter(d => d.ports.length > 0).length },
  ];
  const filtered = rows.filter(d => (deviceFilters.length === 0 || deviceFilters.some(item => item === "seen" && d.seen || item === "unseen" && !d.seen || item === "favorite" && d.favorite || item === "services" && d.ports.length > 0)) && `${d.ip} ${d.mac} ${d.hostname} ${d.vendor} ${d.kind} ${d.manualKind} ${d.os ?? ""} ${d.manualOs ?? ""} ${d.model ?? ""} ${d.alias} ${d.note} ${d.tags} ${d.ports.map(p => `${p} ${lanService(p)}`).join(" ")}`.toLowerCase().includes(query.trim().toLowerCase()));
  const shown = filtered.slice((page - 1) * 20, page * 20);

  function parsePorts(): number[] {
    const tokens = portText.split(/[,，\s]+/).filter(Boolean);
    if (!tokens.length || tokens.length > 32 || tokens.some(t => !/^\d+$/.test(t) || Number(t) < 1 || Number(t) > 65535)) {
      throw new Error("请输入 1–32 个 TCP 端口，范围 1–65535，用逗号分隔");
    }
    return tokens.map(Number);
  }
  async function start() {
    if (!network) return;
    const ports = parsePorts();
    scanGeneration.current++;
    const next = await lanClient.start(network, range.trim(), ports);
    scanGeneration.current++;
    if (mounted.current) { setScan(next); setTab("devices"); setPage(1); }
  }
  async function toggleFavorite(d: LanDevice) {
    if (!network) return;
    const inLedger = ledger.devices.some(item => lanDeviceKey(item) === lanDeviceKey(d));
    if (!inLedger) throw new Error("请等待扫描保存后再收藏");
    await lanClient.annotate({
      networkKey: network.networkKey,
      deviceKey: lanDeviceKey(d),
      alias: d.alias,
      note: d.note,
      tags: d.tags,
      favorite: !d.favorite,
      manualKind: d.manualKind,
      manualOs: d.manualOs ?? "",
    });
    await loadLedger(network.networkKey);
    setNotice(!d.favorite ? `已收藏 ${d.alias || d.ip}` : `已取消收藏 ${d.alias || d.ip}`);
  }
  async function probeSingle(d: LanDevice) {
    if (!network) return;
    const ports = parsePorts();
    const updated = await lanClient.probeDevice(network, d.ip, ports);
    await loadLedger(network.networkKey);
    if (updated) {
      if (detail && detail.ip === updated.ip) setDetail(updated);
      setNotice(`已复测 ${updated.ip}${updated.latencyMs !== null ? ` · ${updated.latencyMs} ms` : ""}`);
    } else {
      setNotice(`${d.ip} 本次复测未响应`);
    }
  }
  async function removeDevice(d: LanDevice) {
    if (!network) return;
    await lanClient.deleteDevice(network.networkKey, lanDeviceKey(d));
    await loadLedger(network.networkKey);
    if (detail && lanDeviceKey(detail) === lanDeviceKey(d)) setDetail(null);
    setNotice(`已从台账移除 ${d.alias || d.ip}`);
  }
  async function copyText(text: string, label: string) {
    await navigator.clipboard.writeText(text);
    setNotice(label);
  }
  function edit(device: LanDevice) {
    setEditing({ networkKey: network!.networkKey, deviceKey: lanDeviceKey(device), alias: device.alias, note: device.note, tags: device.tags, favorite: device.favorite, manualKind: device.manualKind, manualOs: device.manualOs ?? "" });
    setDetail(null);
  }
  function connect(d: LanDevice, platform: "linux" | "windows") { onConnect?.(d.ip, platform, d.alias || d.hostname || d.ip); }
  async function website(d: LanDevice, port: number) {
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(d.ip) || !d.ports.includes(port)) throw new Error("设备地址或端口无效");
    await openUrl(`${HTTPS_PORTS.has(port) ? "https" : "http"}://${d.ip}:${port}/`);
  }
  function actions(d: LanDevice, showDetail = true) {
    const isLocal = d.kind === "本机";
    const inLedger = ledger.devices.some(item => lanDeviceKey(item) === lanDeviceKey(d));
    return <div className="lan-actions">
      {showDetail && <button type="button" className="table-link" onClick={() => setDetail(d)}>详情</button>}
      {showDetail && network && !running && <button type="button" className="table-link" title={`复测 ${d.ip}`} onClick={() => void operate(() => probeSingle(d))}><RotateCw size={12} aria-hidden="true" />复测</button>}
      {d.ports.filter(p => HTTP_PORTS.has(p)).slice(0, 2).map(p => <button type="button" className="table-link" key={p} title={`打开 ${d.ip}:${p}`} onClick={() => void operate(() => website(d, p))}><ExternalLink size={12} aria-hidden="true" />{lanService(p)}{p !== 80 && p !== 443 ? ` ${p}` : ""}</button>)}
      {d.ports.includes(445) && !isLocal && <button type="button" className="table-link" title={`复制共享路径 \\\\${d.ip}`} onClick={() => void operate(() => copyText(`\\\\${d.ip}`, `已复制共享路径 \\\\${d.ip}`))}>SMB</button>}
      {onConnect && d.ports.includes(22) && <button type="button" className="table-link" onClick={() => connect(d, "linux")}>SSH</button>}
      {onConnect && d.ports.includes(3389) && !isLocal && <button type="button" className="table-link" onClick={() => connect(d, "windows")}>RDP</button>}
      {showDetail && inLedger && !running && <button type="button" className="table-link lan-link-danger" title="从台账删除" onClick={() => void operate(() => removeDevice(d))}><Trash2 size={12} aria-hidden="true" /></button>}
    </div>;
  }

  return <section className="lan-devices" aria-label="局域网设备扫描">
    <div className="lan-scanner-card">
      <div className="lan-intro">
        <span className="lan-intro-icon" aria-hidden="true"><Network size={17} /></span>
        <div className="lan-intro-text">
          <strong>发现设备，连接服务</strong>
          <p>选择本机网络后主动扫描，设备台账仅保存在本地。</p>
        </div>
        {network && <span className="lan-net-badge" title={`本机 ${network.ip} · 网关 ${network.gateway || "未获取"}`}>{network.ip}/{network.prefix}</span>}
      </div>
      <form className="lan-scan-form" onSubmit={e => { e.preventDefault(); void operate(start); }}>
        <label>网络接口<select aria-label="网络接口" disabled={busy || running || loading} value={selected} onChange={e => { const next = interfaces.find(i => interfaceKey(i) === e.target.value); setSelected(e.target.value); setRange(next?.suggestedRange ?? ""); }}><option value="" disabled>选择网络接口</option>{interfaces.map(i => <option key={interfaceKey(i)} value={interfaceKey(i)}>{i.name} · {i.ip}/{i.prefix}{i.network ? ` · ${i.network}` : ""}</option>)}</select></label>
        <label>扫描范围<input aria-label="扫描范围" disabled={busy || running} value={range} maxLength={100} onChange={e => setRange(e.target.value)} placeholder="192.168.1.0/24 或完整起止 IP" /></label>
        <label className="lan-ports">TCP 端口<input aria-label="TCP 端口" disabled={busy || running} value={portText} maxLength={200} onChange={e => setPortText(e.target.value)} /></label>
        <div className="lan-actions"><button type="submit" className="lan-btn-primary" disabled={!network || busy || running || loading}><Play size={14} aria-hidden="true" />开始扫描</button><button type="button" className="secondary" disabled={busy || !running} onClick={() => void operate(async () => { await lanClient.cancel(scan!.id); setNotice("已请求停止，正在整理已发现结果。"); })}><Square size={13} aria-hidden="true" />停止</button><button type="button" className="secondary" disabled={busy || running || loading} onClick={() => void operate(refresh)}><RefreshCw size={14} aria-hidden="true" />刷新网卡</button></div>
      </form>
      <div className="lan-port-presets" aria-label="常用端口预设">
        <span>端口预设：</span>
        {LAN_PORT_PRESETS.map(p => (
          <button
            type="button"
            key={p.id}
            className={`lan-preset-chip${portText.replace(/\s+/g, "") === p.ports ? " is-active" : ""}`}
            disabled={busy || running}
            onClick={() => setPortText(p.ports)}
          >
            {p.label}
          </button>
        ))}
      </div>
      {network && <p className="lan-muted">本机 {network.ip} · 网关 {network.gateway || "未获取"} · 单次最多 1024 个地址，已结合 ICMP、TCP、UDP 探针与 ARP 邻居可达性发现禁 Ping 设备。</p>}
    </div>
    {loading && <p role="status">正在读取网卡…</p>}
    {!loading && !interfaces.length && <p className="lan-muted" role="status">未发现可扫描的私有 IPv4 网络，请连接 Wi-Fi / 有线网络后刷新。当前仅支持 Windows、macOS。</p>}
    {scan && <div className="lan-progress" role="status"><span>{currentScan ? "" : "其他网络："}{stateText[scan.status]} · {scan.completed}/{scan.total} 个地址 · 发现 {scan.devices.length} 台{scan.finishedAt ? ` · 耗时 ${((scan.finishedAt - scan.startedAt) / 1000).toFixed(1)}s` : ""}</span>{running && <progress aria-label="扫描进度" value={scan.completed} max={scan.total} />}</div>}
    {error && <ToastNotice message={error} tone="error" />}{notice && <ToastNotice message={notice} />}
    {currentScan?.warnings.map(w => <p className="lan-error" role="status" key={w}>{w}</p>)}
    <nav className="lan-tabs" aria-label="设备视图"><button type="button" className={tab === "devices" ? "is-active" : ""} aria-pressed={tab === "devices"} onClick={() => setTab("devices")}><span>设备台账</span><span className="lan-tab-count">{rows.length}</span></button><button type="button" className={tab === "history" ? "is-active" : ""} aria-pressed={tab === "history"} onClick={() => setTab("history")}><span>扫描历史</span><span className="lan-tab-count">{ledger.history.length}</span></button></nav>
    {tab === "devices" ? <>
      <div className="lan-toolbar"><div className="lan-search"><Search size={15} aria-hidden="true" /><input type="search" className="lan-search-input" aria-label="搜索设备" value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索 IP、名称、类型、服务或标签" /></div><MultiSelectFilter className="lan-device-filter" label="设备状态" ariaLabel="筛选设备" allLabel="全部设备" total={rows.length} options={deviceFilterOptions} selected={deviceFilters} onChange={setDeviceFilters} /><select className="lan-sort-select" aria-label="排序方式" value={sortBy} onChange={e => setSortBy(e.target.value as SortMode)}><option value="default">排序：收藏 + IP</option><option value="latency">排序：延迟从低到高</option><option value="ports">排序：开放端口数</option><option value="recent">排序：最近发现时间</option></select><div className="lan-actions">{(["csv","json"] as const).map(format => <button type="button" className="secondary" key={format} disabled={busy || running || !network || !ledger.devices.length} onClick={() => void operate(async () => { const file = await lanClient.export(network!.networkKey,format); if (file) setNotice(`设备台账已导出：${file}`); })}><Download size={13} aria-hidden="true" />{format.toUpperCase()}</button>)}<button type="button" className="secondary" disabled={busy || running || !network || (!ledger.devices.length && !ledger.history.length)} onClick={() => setConfirmClear(true)}><Trash2 size={13} aria-hidden="true" />清空台账</button></div></div>
      <div className="lan-table-wrap">
        <table className="lan-table">
          <caption className="lan-table-caption">当前网络设备台账</caption>
          <thead><tr><th>设备 / 地址</th><th>类型 / 系统 / 厂商</th><th>本次状态</th><th>TCP 服务</th><th>最近发现</th><th>操作</th></tr></thead>
          <tbody>{shown.map(d => {
            const inLedger = ledger.devices.some(item => lanDeviceKey(item) === lanDeviceKey(d));
            return <tr key={lanDeviceKey(d)}>
              <td data-label="设备 / 地址">
                <div className="lan-name-row">
                  {inLedger ? (
                    <button type="button" className={`lan-fav-btn${d.favorite ? " is-active" : ""}`} title={d.favorite ? "取消收藏" : "收藏设备"} aria-label={d.favorite ? "取消收藏" : "收藏设备"} disabled={busy || running} onClick={() => void operate(() => toggleFavorite(d))}>
                      <Star size={13} fill={d.favorite ? "currentColor" : "none"} />
                    </button>
                  ) : d.favorite ? <Star size={12} aria-label="已收藏" /> : null}
                  <strong>{d.alias || d.hostname || d.ip}</strong>
                </div>
                <div className="lan-ip-row">
                  {(d.alias || d.hostname) && <small>{d.ip}</small>}
                  <button type="button" className="lan-copy-btn" title={`复制 ${d.ip}`} aria-label={`复制 ${d.ip}`} onClick={() => void operate(() => copyText(d.ip, `已复制 IP：${d.ip}`))}><Copy size={11} /></button>
                </div>
                <small className="lan-mac">{d.mac || "MAC 未获取"}</small>
                {d.tags && <small>{d.tags}</small>}
              </td>
              <td data-label="类型 / 系统 / 厂商">{d.manualKind || d.kind}<small className={`lan-os${d.os || d.manualOs ? " has-os" : ""}`}>{osText(d)}</small><small>{vendorText(d)}</small>{d.model && <small>{d.model}</small>}</td>
              <td data-label="本次状态">
                <span className={`lan-state${d.seen ? " is-seen" : ""}`}><i aria-hidden="true" />{d.seen ? "本次发现" : currentScan?.status === "running" ? "尚未发现" : "历史 / 本次未发现"}</span>
                {d.seen && d.latencyMs !== null && <small>{d.latencyMs} ms</small>}
              </td>
              <td data-label="TCP 服务"><div className="lan-services">{d.ports.length ? d.ports.map(p => <span key={p}>{lanService(p)} <em>{p}</em></span>) : <small>未检测到开放端口</small>}</div></td>
              <td data-label="最近发现" title={time(d.lastSeen)}><span>{new Date(d.lastSeen).toLocaleDateString()}</span><small>{new Date(d.lastSeen).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</small></td>
              <td data-label="操作">{actions(d)}</td>
            </tr>;
          })}</tbody>
        </table>
        {!filtered.length && <div className="lan-empty" role="status"><span className="lan-empty-icon" aria-hidden="true"><Network size={22} /></span><strong>{rows.length ? "没有匹配的设备" : "还没有设备记录"}</strong><p>{rows.length ? "调整搜索关键词或设备状态筛选后重试。" : "在上方选择本机网络接口并点击“开始扫描”，发现的设备将保存在本地台账中。"}</p></div>}
      </div>
      {filtered.length > 0 && <PaginationBar className="store-pagination" page={page} pageSize={20} total={filtered.length} onPageChange={setPage} />}
    </> : <div className="lan-history">{ledger.history.map(s => <button type="button" className="secondary" key={s.id} onClick={() => setHistoryDetail(s)}><span>{time(s.startedAt)}</span><span>{s.range} · {stateText[s.status]} · {s.devices.length} 台 · {s.completed}/{s.total} 地址</span></button>)}{!ledger.history.length && <p role="status">暂无扫描历史，每个网络保留最近 20 次。</p>}</div>}
    <details className="lan-help"><summary>扫描说明 · 未响应不代表离线</summary><p>防火墙、休眠和 Wi-Fi 客户端隔离可能影响发现。设备类型为端口推测，厂商使用小型离线 OUI 表，未命中时留空。网络档案按网卡、网关、子网等信息区分；配置相同的不同网络可能共用台账。扫描期间关闭页面仍会在客户端继续，可重新打开查看或停止。</p></details>
    {detail && <SharedDialog sizeStorageKey="features/plugins/lan-devices-plugin/lan-devices-plugin" title="设备详情" subtitle="设备信息与服务" icon={<Network size={18} aria-hidden="true" />} className="lan-device-dialog" onClose={() => setDetail(null)} footer={<><button type="button" className="secondary" disabled={busy} onClick={() => void operate(() => copyText(detail.ip, "IP 已复制"))}><Copy size={14} aria-hidden="true" />复制 IP</button><button type="button" className="secondary" disabled={busy || running || !network} onClick={() => void operate(() => probeSingle(detail))}><RotateCw size={14} aria-hidden="true" />复测设备</button>{ledger.devices.some(d => lanDeviceKey(d) === lanDeviceKey(detail)) && <button type="button" className="secondary" disabled={busy || running} onClick={() => void operate(() => removeDevice(detail))}><Trash2 size={14} aria-hidden="true" />删除记录</button>}<button type="button" disabled={busy || running || !ledger.devices.some(d => lanDeviceKey(d) === lanDeviceKey(detail))} onClick={() => edit(detail)}>编辑台账</button></>}>
      <div className="lan-device-summary">
        <span className="lan-device-symbol"><Monitor size={24} aria-hidden="true" /></span>
        <div><strong>{detail.alias || detail.hostname || detail.ip}</strong><span className="lan-device-address">{detail.ip}</span></div>
        {detail.favorite && <Star size={16} aria-label="已收藏" />}
      </div>
      <div className="lan-device-columns">
        <section className="lan-device-section" aria-label="基本信息"><h3>基本信息</h3>
          <dl className="lan-details">
            <dt>主机名</dt><dd>{detail.hostname || "未获取"}</dd>
            <dt>MAC 地址</dt><dd className="lan-device-mono">{detail.mac || "未获取"}</dd>
            <dt>设备类型</dt><dd>{detail.manualKind || detail.kind}</dd>
            <dt>厂商</dt><dd>{vendorText(detail)}</dd>
            <dt>设备型号</dt><dd>{detail.model || "未获取"}</dd>
          </dl>
        </section>
        <section className="lan-device-section" aria-label="系统识别"><h3>系统识别</h3>
          <span className={`lan-device-os${detail.os || detail.manualOs ? " has-os" : ""}`}>{osText(detail)}</span>
          <p className="lan-device-hint">{detail.osStatus === "identified" ? "自动识别来自本机平台信息。" : detail.os ? "自动识别来自远端声明，仅供参考。" : "暂无可靠系统信息，支持手动标记。"}</p>
          {detail.manualOs && <p className="lan-device-hint">自动识别：{detail.os || "未识别"}</p>}
          <p className="lan-device-hint">开放 SSH、SMB 或 RDP 端口不代表特定操作系统。</p>
        </section>
      </div>
      <section className="lan-device-section lan-device-services" aria-label="开放服务"><h3>开放服务 <span>{detail.ports.length}</span></h3>
        <div className="lan-device-port-list">{detail.ports.length ? detail.ports.map(p => <span key={p}><strong>{lanService(p)}</strong><code>{p}</code></span>) : <p className="lan-device-hint">未检测到开放的 TCP 端口</p>}</div>
        {actions(detail, false)}
      </section>
      <section className="lan-device-section lan-device-evidence" aria-label="识别依据"><h3>识别依据</h3><ul className="lan-evidence">{detail.evidence.length ? detail.evidence.map((e, i) => <li key={i}>{e}</li>) : <li>暂无识别依据</li>}</ul></section>
      {(detail.note || detail.tags) && <section className="lan-device-section lan-device-notes" aria-label="台账记录"><h3>台账记录</h3>{detail.tags && <p>标签 · {detail.tags}</p>}{detail.note && <p>{detail.note}</p>}</section>}
      <p className="lan-device-updated">最近发现 · {time(detail.lastSeen)}</p>
    </SharedDialog>}
    {editing && <SharedDialog sizeStorageKey="features/plugins/lan-devices-plugin/lan-devices-plugin/2" title="编辑设备台账" onClose={() => setEditing(null)} busy={busy} closeDisabled={busy} onSubmit={e => { e.preventDefault(); void operate(async () => { await lanClient.annotate(editing); await loadLedger(editing.networkKey); setEditing(null); setNotice("设备台账已保存"); }); }} footer={<><button type="button" className="secondary" disabled={busy} onClick={() => setEditing(null)}>取消</button><button type="submit" disabled={busy}>{busy ? "保存中…" : "保存"}</button></>}><div className="lan-edit"><label>设备别名<input maxLength={80} value={editing.alias} onChange={e => setEditing({ ...editing, alias:e.target.value })} /></label><label>设备类型（手动标记）<input maxLength={40} value={editing.manualKind} placeholder="例如 NAS、打印机" onChange={e => setEditing({ ...editing, manualKind:e.target.value })} /></label><label>操作系统（手动标记）<input maxLength={80} value={editing.manualOs ?? ""} placeholder="Windows、macOS、Linux；留空恢复自动识别" onChange={e => setEditing({ ...editing, manualOs:e.target.value })} /></label><label>标签<input maxLength={160} value={editing.tags} placeholder="例如 公司、机房" onChange={e => setEditing({ ...editing, tags:e.target.value })} /></label><label>备注<textarea rows={4} maxLength={1000} value={editing.note} onChange={e => setEditing({ ...editing, note:e.target.value })} /></label><label className="lan-checkbox"><input type="checkbox" checked={editing.favorite} onChange={e => setEditing({ ...editing, favorite:e.target.checked })} />收藏设备</label></div></SharedDialog>}
    {historyDetail && <SharedDialog sizeStorageKey="features/plugins/lan-devices-plugin/lan-devices-plugin/3" title="扫描历史详情" subtitle={`${time(historyDetail.startedAt)} · ${stateText[historyDetail.status]}`} onClose={() => setHistoryDetail(null)}><p>{historyDetail.range} · {historyDetail.completed}/{historyDetail.total} 地址 · 发现 {historyDetail.devices.length} 台</p>{historyDetail.warnings.map(w => <p key={w}>{w}</p>)}<ul className="lan-history-devices">{historyDetail.devices.map(d => <li key={lanDeviceKey(d)}><strong>{d.ip}</strong> · {d.mac || "MAC 未获取"} · {d.kind} · {d.ports.map(p => `${lanService(p)} ${p}`).join("、") || "无开放端口"}</li>)}</ul>{!historyDetail.devices.length && <p>本次未发现设备。</p>}</SharedDialog>}
    {confirmClear && network && <SharedDialog sizeStorageKey="features/plugins/lan-devices-plugin/lan-devices-plugin/4" title="清空当前网络台账" subtitle={`${network.name} · ${network.ip}/${network.prefix}`} onClose={() => setConfirmClear(false)} busy={busy} closeDisabled={busy} footer={<><button type="button" className="secondary" disabled={busy} onClick={() => setConfirmClear(false)}>取消</button><button type="button" disabled={busy} onClick={() => void operate(async () => { await lanClient.clearLedger(network.networkKey); await loadLedger(network.networkKey); setConfirmClear(false); setNotice("已清空当前网络的设备台账与扫描历史"); })}>确认清空</button></>}><p>将删除当前网络已保存的 {ledger.devices.length} 条设备台账与 {ledger.history.length} 条扫描历史，其他网络的台账不受影响。此操作不可恢复。</p></SharedDialog>}
  </section>;
}
