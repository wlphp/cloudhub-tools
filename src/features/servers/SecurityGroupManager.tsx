import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { CheckCircle2, ChevronDown, Copy, Download, Globe, Info, Loader2, Network, Pencil, Plus, RefreshCw, Search, Server, Shield, ShieldAlert, ShieldCheck, SlidersHorizontal, Terminal, Trash2, Upload } from "lucide-react";
import { SharedDialog } from "../../shared/SharedDialog";
import { HelpTooltip } from "../../shared/HelpTooltip";
import { platformErrorMessage } from "../../platform/api";
import { resourcesClient } from "../../platform/clients";
import { ipLocationClient } from "../../platform/clients/ip-location";
import type { Account } from "../../shared/types";
import {
  analyzeQuickPortAccess,
  buildManagedRuleDescription,
  ensureManagedRuleDescription,
  getQuickAllowSceneMeta,
  isCloudHubManagedRule,
  type QuickAllowScene,
} from "../panels/panelSecurity";
import { IpLocation } from "./IpLocation";
import {
  buildTargetHostFromPayload,
  extractSecurityGroupIdsFromEcsPayload,
  SecurityLocalTestDialog,
  type SecurityTestTargetHost,
} from "./SecurityLocalTestDialog";
import { SecurityTopologyDialog } from "./SecurityTopologyDialog";
import type { TopologyRawRule } from "./securityTopology";

export type RuleDraft = { protocol: string; ports: string; source: string; description: string; policy: string; priority: number };
export type SecurityRule = RuleDraft & { key: string; direction: string; sourceGroup?: string; updatedAt?: string; readOnly?: boolean; raw: Record<string, unknown> };
export type SecuritySnapshot = { groups: { id: string; name: string; description?: string; nicType?: string; vpcId?: string }[]; selected: string; rules: SecurityRule[]; version?: number };
export type SecurityAdapter = {
  label: string; scope: string; protocols: string[]; ipv6?: boolean; createDeny?: boolean; references?: boolean; groupReferences?: boolean; editPolicy?: boolean; editPriority?: boolean; descriptionOnlyEdit?: boolean;
  policyHint?: string; priorityHint?: string;
  load: (group?: string) => Promise<SecuritySnapshot>;
  create: (draft: RuleDraft, snapshot: SecuritySnapshot) => Promise<unknown>;
  remove: (rule: SecurityRule, snapshot: SecuritySnapshot) => Promise<unknown>;
  update?: (original: SecurityRule, updated: RuleDraft, snapshot: SecuritySnapshot) => Promise<unknown>;
  canEdit?: (rule: SecurityRule) => boolean;
  // 某些分组（如 Oracle 子网安全列表）只读，用来关掉「添加规则」「导入」。
  canCreate?: (snapshot: SecuritySnapshot) => boolean;
};

const presets = [{ name: "Web HTTP 流量访问", short: "HTTP", port: "80" }, { name: "Web HTTPS 流量访问", short: "HTTPS", port: "443" }, { name: "SSH 远程连接", short: "SSH", port: "22" }, { name: "Telnet 远程连接", short: "Telnet", port: "23" }, { name: "RDP 远程连接", short: "RDP", port: "3389" }];
const blankDraft = (): RuleDraft => ({ protocol: "tcp", ports: "", source: "0.0.0.0/0", description: "", policy: "accept", priority: 1 });
// 云端按「备注+协议+端口+来源」判重时的失败：需要回读列表，让用户看到已经存在的那条规则。
const isDuplicateRuleError = (message: string) => /已存在|duplicated|already exist/i.test(message);
const isMissingInstanceError = (message: string) => /specified instanceid does not exist|invalidinstanceid\.notfound/i.test(message);
const formatSecurityError = (message: string) =>
  isMissingInstanceError(message)
    ? `该实例在云端已不存在（可能已过期释放），请返回服务器列表点击「拉取云端」刷新缓存。\n原始返回：${message}`
    : message;
const displayPorts = (ports: string) => ports === "-1/-1" || ports.toLowerCase() === "all" ? "ALL" : ports.split("/").every(p => p === ports.split("/")[0]) ? ports.split("/")[0] : ports.replace("/", "-");
// 云端用空端口或 -1/-1 表示 TCP/UDP 全部端口时，编辑表单按 1-65535 呈现，避免出现无法提交的 ALL。
const editorPorts = (rule: SecurityRule) => { const ports = displayPorts(rule.ports); return ports === "ALL" && !["all", "icmp", "icmpv6", "gre"].includes(rule.protocol) ? "1-65535" : ports; };

// 云端按自己的顺序返回规则，新建的规则常被插到列表中间；把本次新增的规则置顶，避免用户找不到。
const canonicalProtocol = (protocol: string) => String(protocol || "").trim().toLowerCase();
// 各家云端表示「单端口/范围/全部端口」的写法不一致（80、80/80、80-80、ALL、-1/-1、空），比对前统一。
const canonicalPorts = (ports: string) => {
  const value = String(ports || "").trim().toLowerCase();
  if (!value || value === "all" || value === "-1" || value === "-1/-1") return "-1/-1";
  const [start, end] = value.split(/[/-]/);
  if (!start) return value;
  const range = !end || end === start ? `${start}/${start}` : `${start}/${end}`;
  // 部分云把 TCP/UDP 全端口返回成 -1/-1，和界面的 1-65535 视为同一条。
  return range === "1/65535" ? "-1/-1" : range;
};
const canonicalSource = (source: string) => String(source || "").trim().toLowerCase();
const ruleContentKey = (rule: RuleDraft) => `${canonicalProtocol(rule.protocol)}|${canonicalPorts(rule.ports)}|${canonicalSource(rule.source)}|${String(rule.description || "").trim()}`;
function pinCreatedRules(rules: SecurityRule[], drafts: RuleDraft[], previous: SecurityRule[] = []) {
  if (!drafts.length) return rules;
  // 以「创建前的列表」为基线，统计每条内容出现了几次；超出基线的才是本次真正新增的规则。
  const baseline = new Map<string, number>();
  for (const rule of previous) { const key = ruleContentKey(rule); baseline.set(key, (baseline.get(key) ?? 0) + 1); }
  const seen = new Map<string, number>();
  const fresh = new Set<SecurityRule>();
  for (const rule of rules) {
    const key = ruleContentKey(rule);
    const index = seen.get(key) ?? 0; seen.set(key, index + 1);
    if (index >= (baseline.get(key) ?? 0)) fresh.add(rule);
  }
  const usable = previous.length > 0; // 没有基线时不做增量判断，避免把整张表都当成新增。
  const used = new Set<SecurityRule>();
  const pick = (test: (rule: SecurityRule) => boolean) => {
    for (const rule of rules) if (!used.has(rule) && rule.direction === "ingress" && test(rule)) { used.add(rule); return rule; }
    return undefined;
  };
  const pinned: SecurityRule[] = [];
  for (const draft of drafts) {
    const protocol = canonicalProtocol(draft.protocol);
    const ports = canonicalPorts(draft.ports);
    const source = canonicalSource(draft.source);
    const description = String(draft.description || "").trim();
    const same = (rule: SecurityRule) => canonicalProtocol(rule.protocol) === protocol && canonicalPorts(rule.ports) === ports;
    const rule = pick(rule => usable && fresh.has(rule) && same(rule) && canonicalSource(rule.source) === source && String(rule.description || "").trim() === description)
      ?? pick(rule => usable && fresh.has(rule) && same(rule) && canonicalSource(rule.source) === source)
      ?? pick(rule => usable && fresh.has(rule) && same(rule))
      // 兜底：云端可能改写描述/来源（如把 all 归一化成 0.0.0.0/0），按协议+端口+来源再试一次。
      ?? pick(rule => same(rule) && canonicalSource(rule.source) === source);
    if (rule) pinned.push(rule);
  }
  // 本次确实新出现、但字段被云端改写得匹配不上的规则，也一并置顶，别让它留在中间。
  if (usable) for (const rule of rules) if (fresh.has(rule) && !used.has(rule)) { used.add(rule); pinned.push(rule); }
  return [...pinned, ...rules.filter(rule => !used.has(rule))];
}

function isValidIpv4(ip: string): boolean {
  const parts = ip.split(".");
  return parts.length === 4 && parts.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

function isValidIpv6(ip: string): boolean {
  if (!ip.includes(":")) return false;
  try {
    new URL(`http://[${ip}]`);
    return true;
  } catch {
    return false;
  }
}

function normalizeBareIpSource(raw: string, family?: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("/")) return trimmed;
  if (family !== "IPv6" && isValidIpv4(trimmed)) return `${trimmed}/32`;
  if (family !== "IPv4" && isValidIpv6(trimmed)) return `${trimmed}/128`;
  return trimmed;
}

function buildIpCidrSuggestions(raw: string, family: string): Array<{ cidr: string; label: string }> {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const baseIp = trimmed.includes("/") ? trimmed.split("/", 1)[0].trim() : trimmed;
  if (family === "IPv4" && isValidIpv4(baseIp)) {
    const [a, b, c] = baseIp.split(".");
    const list: Array<{ cidr: string; label: string }> = [
      { cidr: `${baseIp}/32`, label: "当前输入主机 IP（/32）" },
      { cidr: `${a}.${b}.${c}.0/24`, label: "同 C 段网段（/24）" },
      { cidr: `${a}.${b}.0.0/16`, label: "同 B 段网段（/16）" },
    ];
    return Array.from(new Map(list.map(item => [item.cidr, item])).values());
  }
  if (family === "IPv6" && isValidIpv6(baseIp)) {
    const list: Array<{ cidr: string; label: string }> = [
      { cidr: `${baseIp}/128`, label: "当前输入主机 IPv6（/128）" },
    ];
    const parts = baseIp.split(":").filter(Boolean);
    if (parts.length >= 4 && !baseIp.includes("::")) {
      list.push({ cidr: `${parts.slice(0, 4).join(":")}::/64`, label: "同 /64 子网" });
    }
    return list;
  }
  return [];
}

function validateDraft(draft: RuleDraft, protocols: string[], ipv6 = false, editing = false, createDeny = false, references = false, groupReferences = false): RuleDraft[] {
  if (!protocols.includes(draft.protocol)) throw new Error("当前云接口不支持此协议");
  if (!["accept", "drop"].includes(draft.policy) || !Number.isInteger(draft.priority) || draft.priority < 1 || draft.priority > 100) throw new Error("策略或优先级无效，优先级须为 1 至 100");
  if (!editing && draft.policy !== "accept" && !createDeny) throw new Error("当前云接口尚未接入新增拒绝规则");
  if (!editing && !createDeny && draft.priority !== 1) throw new Error("新增规则的优先级由云接口配置");
  if (draft.description.length > 80) throw new Error("描述最多 80 个字符");
  const rawSource = draft.source.trim();
  const reference = /^(sg|pl)-[a-zA-Z0-9_-]+$/.test(rawSource);
  if (reference && !references && !(groupReferences && rawSource.startsWith("sg-"))) throw new Error("当前云接口不支持引用来源");
  const source = reference ? rawSource : normalizeBareIpSource(rawSource);
  if (!reference) {
  if (source.length > 128 || !/^[\da-fA-F:.]+\/\d{1,3}$/.test(source)) throw new Error("请输入有效的 IPv4 或 IPv6 CIDR（或直接输入单个 IP）");
  const [ip, mask] = source.split("/");
  if (ip.includes(":")) {
    if (!ipv6) throw new Error("当前云接口尚未接入 IPv6 来源，请选择 IPv4");
    if (draft.protocol === "icmp") throw new Error("ICMP 仅支持 IPv4 来源，请选择 IPv4 或改用 ICMPv6");
    if (Number(mask) > 128) throw new Error("IPv6 CIDR 格式无效");
    if (!isValidIpv6(ip)) throw new Error("IPv6 CIDR 格式无效");
  } else {
    if (draft.protocol === "icmpv6") throw new Error("ICMPv6 仅支持 IPv6 来源");
    if (Number(mask) > 32 || !isValidIpv4(ip)) throw new Error("IPv4 CIDR 格式无效");
  }
  } else if (source.length > 128) throw new Error("引用 ID 过长");
  const ports = ["all", "icmp", "icmpv6", "gre"].includes(draft.protocol) ? ["-1/-1"] : [...new Set(draft.ports.split(/[,，]/).map(port => port.trim()).filter(Boolean))].map(port => {
    if (["all", "-1/-1"].includes(port.toLowerCase())) return "1/65535";
    const pair = port.split(/[-/]/).map(Number);
    const [start, end = start] = pair;
    if (pair.length > 2 || !Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end > 65535) throw new Error("端口请填写 80、20-24，多个端口用逗号分隔");
    return `${start}/${end}`;
  });
  if (!ports.length || ports.length > 20) throw new Error("请填写 1 至 20 个端口或范围");
  return ports.map(ports => ({ ...draft, ports, source, description: draft.description.trim() }));
}


function RuleFieldPicker({ id, label, value, placeholder, disabled, onChange, onBlur, children }: { id?: string; label: string; value: string; placeholder: string; disabled: boolean; onChange: (value: string) => void; onBlur?: () => void; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [above, setAbove] = useState(false);
  const picker = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open || !picker.current) return;
    const field = picker.current.getBoundingClientRect();
    const body = picker.current.closest(".modal-body")?.getBoundingClientRect();
    const menu = picker.current.querySelector(".security-port-options");
    if (body && menu) setAbove(body.bottom - field.bottom < Math.min(menu.scrollHeight, 240) + 5 && field.top - body.top > body.bottom - field.bottom);
  }, [open]);
  return <div ref={picker} className={`security-field-picker${above ? " is-above" : ""}`} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }} onKeyDown={event => {
    if (event.key === "Escape" && open) { event.preventDefault(); event.stopPropagation(); setOpen(false); }
    if (event.key === "ArrowDown" && !disabled) { event.preventDefault(); setOpen(true); }
  }}>
    <div className="security-picker-control"><input id={id} autoComplete="off" spellCheck={false} aria-label={label} aria-expanded={open && !disabled} value={value} placeholder={placeholder} disabled={disabled} onFocus={() => setOpen(true)} onBlur={onBlur} onChange={event => onChange(event.target.value)} /><button type="button" aria-label={`${label}选项`} aria-expanded={open && !disabled} disabled={disabled} onClick={() => setOpen(current => !current)}><ChevronDown size={16} style={{ transform: open && !disabled ? "rotate(180deg)" : undefined }} /></button></div>
    {open && !disabled && <div className="security-port-options" onMouseDown={event => { if ((event.target as HTMLElement).tagName !== "INPUT") event.preventDefault(); }} role="group" aria-label={`${label}快捷选项`}>{children}</div>}
  </div>;
}

const EGRESS_CACHE_KEY = "cloudhub-tools:security-egress-ip";
const EGRESS_CACHE_TTL_MS = 60 * 60 * 1000;

function readEgressCache(): { v4: string; v6: string; ts: number } | null {
  try {
    const raw = localStorage.getItem(EGRESS_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { v4?: string; v6?: string; ts?: number };
    if (typeof parsed.ts !== "number" || Date.now() - parsed.ts >= EGRESS_CACHE_TTL_MS) return null;
    const v4 = typeof parsed.v4 === "string" ? parsed.v4 : "";
    const v6 = typeof parsed.v6 === "string" ? parsed.v6 : "";
    return v4 || v6 ? { v4, v6, ts: parsed.ts } : null;
  } catch {
    return null;
  }
}

function writeEgressCache(v4: string, v6: string) {
  try {
    if (v4 || v6) localStorage.setItem(EGRESS_CACHE_KEY, JSON.stringify({ v4, v6, ts: Date.now() }));
  } catch { /* ignore */ }
}

function EgressIpBar({ egressIpv4, egressIpv6, egressLoading, egressError, onRefreshEgress, onNotice }: { egressIpv4: string; egressIpv6: string; egressLoading: boolean; egressError: string; onRefreshEgress: () => void; onNotice: (message: string) => void }) {
  return <div className="security-egress-bar">
    <span className="security-egress-label"><Globe size={13} aria-hidden="true" />当前出口 IP：</span>
    {egressLoading && !egressIpv4 && !egressIpv6 ? (
      <span className="security-egress-status">获取中…</span>
    ) : egressIpv4 || egressIpv6 ? (
      <>
        <button
          type="button"
          className="security-egress-ip-btn"
          title="点击复制当前出口 IP"
          onClick={() => {
            const ip = egressIpv4 || egressIpv6;
            void navigator.clipboard.writeText(ip).then(() => onNotice(`已复制当前出口 IP：${ip}`)).catch(() => onNotice("复制失败"));
          }}
        >
          <code>{egressIpv4 || egressIpv6}</code>
          <Copy size={12} aria-hidden="true" />
        </button>
        <button type="button" className="security-egress-refresh" title="重新获取当前出口 IP" aria-label="重新获取当前出口 IP" disabled={egressLoading} onClick={onRefreshEgress}>
          <RefreshCw size={12} className={egressLoading ? "spin" : ""} aria-hidden="true" />
        </button>
        <IpLocation ip={egressIpv4 || egressIpv6} />
      </>
    ) : (
      <button type="button" className="security-text-button" disabled={egressLoading} onClick={onRefreshEgress}>
        {egressError ? "重新获取出口 IP" : "获取出口 IP"}
      </button>
    )}
  </div>;
}

type VpcCidrPreset = { cidr: string; label: string; isIpv6: boolean };

function RuleEditor({ initial, copying, editing, adapter, busy, error, egressIpv4, egressIpv6, egressLoading, egressError, vpcCidrPresets, onRefreshEgress, onNotice, onClose, onSave }: { initial?: SecurityRule; copying: boolean; editing: boolean; adapter: SecurityAdapter; busy: boolean; error: string; egressIpv4: string; egressIpv6: string; egressLoading: boolean; egressError: string; vpcCidrPresets: VpcCidrPreset[]; onRefreshEgress: () => void; onNotice: (message: string) => void; onClose: () => void; onSave: (drafts: RuleDraft[]) => Promise<void> }) {
  const [draft, setDraft] = useState<RuleDraft>(initial ? { ...initial, ports: editorPorts(initial), policy: editing || adapter.createDeny ? initial.policy : "accept", priority: editing || adapter.references ? initial.priority : 1 } : blankDraft());
  const [sources, setSources] = useState([{ family: initial?.source.startsWith("sg-") ? "安全组" : initial?.source.startsWith("pl-") ? "前缀列表" : initial?.source.includes(":") ? "IPv6" : "IPv4", address: initial?.source || "0.0.0.0/0" }]);
  const [validation, setValidation] = useState("");
  const patch = (value: Partial<RuleDraft>) => setDraft(current => ({ ...current, ...value }));
  // 该云接口是否可能拒绝策略：新增支持拒绝，或修改时可改策略。否则不摆一个永远点不亮的按钮。
  const canDeny = Boolean(adapter.createDeny || (editing && adapter.editPolicy));
  const priorityEditable = Boolean(adapter.references || (editing && adapter.editPriority));
  const noPorts = ["all", "icmp", "icmpv6", "gre"].includes(draft.protocol);
  const choosePort = (port: string) => {
    if (editing && adapter.descriptionOnlyEdit) { patch({ ports: port }); return; }
    if (port === "1-65535") { patch({ ports: draft.ports === port ? "" : port }); return; }
    const values = draft.ports.split(/[,，]/).map(value => value.trim()).filter(value => Boolean(value) && value !== "1-65535");
    patch({ ports: (values.includes(port) ? values.filter(value => value !== port) : [...values, port]).join(", ") });
  };
  async function submit(event: FormEvent) {
    event.preventDefault(); setValidation("");
    try {
      const candidates = sources.flatMap((source, index) => {
        if (["IPv4", "IPv6"].includes(source.family) && source.address.trim() && source.address.includes(":") !== (source.family === "IPv6")) throw new Error(`源地址 ${index + 1} 与所选 ${source.family} 类型不一致`);
        if (source.family === "安全组" && !source.address.startsWith("sg-") || source.family === "前缀列表" && !source.address.startsWith("pl-")) throw new Error("来源类型与引用 ID 不匹配");
        return validateDraft({ ...draft, source: source.address }, adapter.protocols, adapter.ipv6, editing && sources.length === 1, adapter.createDeny, adapter.references, adapter.groupReferences);
      });
      const values = [...new Map(candidates.map(rule => [`${rule.protocol}:${rule.ports}:${rule.source}`, rule])).values()];
      if (editing && adapter.descriptionOnlyEdit && values.length !== 1) throw new Error("此云接口只支持修改当前规则描述");
      if (values.length > 50) throw new Error("每次最多提交 50 条规则");
      await onSave(values);
    } catch (reason) { setValidation(platformErrorMessage(reason)); }
  }
  return <SharedDialog sizeStorageKey="security-rule-editor" title={editing ? "修改入方向规则" : copying ? "复制入方向规则" : "添加入方向规则"} className="security-rule-editor" onClose={onClose} closeDisabled={busy} busy={busy} onSubmit={event => void submit(event)} footer={<><button type="submit" className="primary" disabled={busy}>{busy ? "提交中…" : "确定"}</button><button type="button" className="secondary" disabled={busy} onClick={onClose}>取消</button></>}>
    <div className="security-editor-info"><div className="security-editor-info-text"><Info size={16} /><span>{editing && adapter.descriptionOnlyEdit ? "此云接口只支持修改规则描述，其余字段为只读。提交前会再次确认。" : "指定协议、来源地址和端口范围。规则变更前会再次确认。"}</span></div><EgressIpBar egressIpv4={egressIpv4} egressIpv6={egressIpv6} egressLoading={egressLoading} egressError={egressError} onRefreshEgress={onRefreshEgress} onNotice={onNotice} /></div>
    <div className="security-editor-layout"><div className="security-editor-fields">
      <div className="security-editor-row"><span className="security-field-label is-required"><label htmlFor="security-rule-priority">优先级</label><HelpTooltip label="优先级说明">{adapter.priorityHint || <>取值 1～100，数字越小优先级越高。修改时保留原优先级；{adapter.references ? "新增与复制均可设置优先级。" : "当前新增接口由云接口配置优先级。"}</>}</HelpTooltip></span>{priorityEditable ? <input id="security-rule-priority" aria-label="优先级" type="number" min={1} max={100} value={draft.priority} disabled={busy || (editing && adapter.descriptionOnlyEdit)} onChange={event => patch({ priority: Number(event.target.value) })} /> : <div className="security-fixed-value"><span>—</span><small>{adapter.priorityHint ? "该云无优先级" : editing ? "该规则不支持调整" : "新增时由云接口配置"}</small></div>}</div>
      <div className="security-editor-row"><span className="security-field-label is-required"><span>策略</span><HelpTooltip label="策略说明">{adapter.policyHint || <>允许表示放行匹配流量，拒绝表示阻止匹配流量。{editing && adapter.editPolicy || adapter.createDeny ? "当前接口支持允许与拒绝策略。" : "当前云接口尚未接入拒绝策略。"}</>}</HelpTooltip></span>{canDeny ? <div className="security-segments" role="group" aria-label="策略"><button type="button" className={draft.policy === "accept" ? "active" : ""} aria-pressed={draft.policy === "accept"} disabled={busy || (editing && adapter.descriptionOnlyEdit)} onClick={() => patch({ policy: "accept" })}>允许</button><button type="button" className={draft.policy === "drop" ? "active" : ""} aria-pressed={draft.policy === "drop"} disabled={busy || (editing && adapter.descriptionOnlyEdit)} title="拒绝匹配流量" onClick={() => patch({ policy: "drop" })}>拒绝</button></div> : <div className="security-fixed-value"><span className="security-fixed-allow">允许</span><small>该云接口仅支持允许策略</small></div>}</div>
      <div className="security-editor-row"><span className="security-field-label is-required"><span>协议类型</span><HelpTooltip label="协议类型说明">TCP、UDP 用于按端口控制访问；ICMP 用于网络探测。ALL 表示该云支持的全部协议。灰色协议表示当前接口尚未接入。</HelpTooltip></span><div className="security-segments security-protocols" role="group" aria-label="协议类型">{["tcp", "udp", "icmp", "all", "icmpv6", "gre"].map(protocol => <button type="button" key={protocol} className={draft.protocol === protocol ? "active" : ""} disabled={busy || (editing && adapter.descriptionOnlyEdit) || !adapter.protocols.includes(protocol)} aria-pressed={draft.protocol === protocol} onClick={() => patch({ protocol })}>{protocol === "icmpv6" ? "ICMPv6" : protocol.toUpperCase()}</button>)}</div></div>
      <div className="security-editor-row security-editor-sources"><span className="security-field-label is-required"><span>源地址</span><HelpTooltip label="源地址说明">每行分别选择 IPv4 或 IPv6 并填写 CIDR；直接输入单个 IP 会自动补全 /32（IPv6 为 /128）。0.0.0.0/0 表示任意 IPv4 来源，::/0 表示任意 IPv6 来源。类型须与地址匹配。{adapter.references ? "也可选择安全组或前缀列表，填写引用 ID。" : adapter.groupReferences ? "也可选择安全组，填写 sg- 开头的引用 ID。" : ""}</HelpTooltip></span><div className="security-source-list">{sources.map((source, index) => <div className="security-source-entry" key={index}><select aria-label={`源地址类型 ${index + 1}`} value={source.family} disabled={busy || Boolean(editing && adapter.descriptionOnlyEdit)} onChange={event => setSources(current => current.map((value, n) => n === index ? { family: event.target.value, address: "" } : value))}><option>IPv4</option><option disabled={!adapter.ipv6}>IPv6</option>{adapter.references ? <><option>安全组</option><option>前缀列表</option></> : adapter.groupReferences ? <option>安全组</option> : null}</select><RuleFieldPicker label={`源地址 ${index + 1}`} value={source.address} disabled={busy || Boolean(editing && adapter.descriptionOnlyEdit)} placeholder={source.family === "安全组" ? "请输入 sg- 开头的安全组 ID" : source.family === "前缀列表" ? "请输入 pl- 开头的前缀列表 ID" : source.family === "IPv6" ? "例如：2001:db8::1（自动补 /128）或 ::/0" : "例如：10.0.0.186（自动补 /32）或 10.0.0.0/24"} onBlur={() => {
          if (!["IPv4", "IPv6"].includes(source.family)) return;
          const next = normalizeBareIpSource(source.address, source.family);
          if (next !== source.address) {
            setSources(current => current.map((value, n) => n === index ? { ...value, address: next } : value));
          }
        }} onChange={address => {
          setValidation("");
          setSources(current => current.map((value, n) => n === index ? { ...value, address } : value));
        }}>{["IPv4", "IPv6"].includes(source.family) ? (() => {
          const isV6 = source.family === "IPv6";
          const typedOptions = buildIpCidrSuggestions(source.address, source.family);
          const egressIp = isV6 ? egressIpv6 : egressIpv4;
          const egressCidr = egressIp ? `${egressIp}${isV6 ? "/128" : "/32"}` : "";
          const egressSubnet = (() => {
            if (!egressIp) return "";
            if (isV6) {
              const parts = egressIp.split(":").filter(Boolean);
              return parts.length >= 4 ? `${parts.slice(0, 4).join(":")}::/64` : "";
            }
            const octets = egressIp.split(".");
            return octets.length === 4 ? `${octets[0]}.${octets[1]}.${octets[2]}.0/24` : "";
          })();
          const accountVpcs = vpcCidrPresets.filter(item => item.isIpv6 === isV6);
          const privatePresets = isV6
            ? [{ cidr: "fc00::/7", label: "ULA 私网段" }]
            : [
                { cidr: "10.0.0.0/8", label: "A 类私网 / VPC 常用段" },
                { cidr: "172.16.0.0/12", label: "B 类私网 / 容器常用段" },
                { cidr: "192.168.0.0/16", label: "C 类私网 / 经典内网段" },
              ];
          const pick = (nextAddr: string) => setSources(current => current.map((value, n) => n === index ? { ...value, address: nextAddr } : value));
          return <>
            {typedOptions.length > 0 && <>
              <div className="security-options-group">根据当前输入扩展</div>
              {typedOptions.map(opt => (
                <label key={`typed-${opt.cidr}`}>
                  <input type="checkbox" checked={source.address === opt.cidr} disabled={busy || Boolean(editing && adapter.descriptionOnlyEdit)} onChange={() => pick(opt.cidr)} />
                  {opt.cidr}（{opt.label}）
                </label>
              ))}
            </>}
            <div className="security-options-group">常用来源</div>
            <label><input type="checkbox" checked={source.address === (isV6 ? "::/0" : "0.0.0.0/0")} disabled={busy || Boolean(editing && adapter.descriptionOnlyEdit)} onChange={() => pick(isV6 ? "::/0" : "0.0.0.0/0")} />{isV6 ? "::/0" : "0.0.0.0/0"}（任何位置）</label>
            {egressCidr ? <>
              <label><input type="checkbox" checked={source.address === egressCidr} disabled={busy || Boolean(editing && adapter.descriptionOnlyEdit)} onChange={() => pick(egressCidr)} />{egressCidr}（当前出口 IP）</label>
              {egressSubnet ? <label><input type="checkbox" checked={source.address === egressSubnet} disabled={busy || Boolean(editing && adapter.descriptionOnlyEdit)} onChange={() => pick(egressSubnet)} />{egressSubnet}（当前出口{isV6 ? " /64 网段" : " C 段"}）</label> : null}
            </> : <button type="button" className="security-egress-pick-btn" disabled={egressLoading || busy || Boolean(editing && adapter.descriptionOnlyEdit)} onClick={onRefreshEgress}>{egressLoading ? "正在获取当前出口 IP…" : `获取当前出口 ${source.family}`}</button>}
            {accountVpcs.length > 0 && <>
              <div className="security-options-group">当前账号 VPC 网段</div>
              {accountVpcs.map(vpc => (
                <label key={`vpc-${vpc.cidr}`}>
                  <input type="checkbox" checked={source.address === vpc.cidr} disabled={busy || Boolean(editing && adapter.descriptionOnlyEdit)} onChange={() => pick(vpc.cidr)} />
                  {vpc.cidr}（{vpc.label}）
                </label>
              ))}
            </>}
            <div className="security-options-group">内网私有网段</div>
            {privatePresets.map(preset => (
              <label key={`priv-${preset.cidr}`}>
                <input type="checkbox" checked={source.address === preset.cidr} disabled={busy || Boolean(editing && adapter.descriptionOnlyEdit)} onChange={() => pick(preset.cidr)} />
                {preset.cidr}（{preset.label}）
              </label>
            ))}
          </>;
        })() : <span className="security-reference-hint">填写同一 VPC 内的引用 ID</span>}</RuleFieldPicker><button type="button" className="security-source-remove" aria-label={`删除源地址 ${index + 1}`} disabled={busy || sources.length === 1 || Boolean(editing && adapter.descriptionOnlyEdit)} onClick={() => setSources(current => current.filter((_, n) => n !== index))}><Trash2 size={15} /></button></div>)}<button type="button" className="security-text-button" disabled={busy || Boolean(editing && adapter.descriptionOnlyEdit) || sources.length >= 10} onClick={() => setSources(current => [...current, { family: "IPv4", address: "" }])}><Plus size={14} />添加源地址</button></div></div>
      <div className="security-editor-row"><span className="security-field-label is-required"><label htmlFor="security-editor-ports">端口范围</label><HelpTooltip label="端口范围说明">可填写单端口（80）或范围（20-24），多个用逗号分隔。TCP/UDP 全端口为 1-65535；ALL、ICMP、GRE 等协议不按端口限制。</HelpTooltip></span><RuleFieldPicker id="security-editor-ports" label="端口范围" value={noPorts ? "ALL" : draft.ports} disabled={busy || noPorts || Boolean(editing && adapter.descriptionOnlyEdit)} placeholder="例如：80 或 20-24，多个用逗号分隔" onChange={ports => patch({ ports })}>{[...presets, { short: "全部端口", port: "1-65535" }].map(preset => <label key={preset.port}><input type="checkbox" checked={draft.ports.split(/[,，]/).map(value => value.trim()).includes(preset.port)} disabled={busy || Boolean(editing && adapter.descriptionOnlyEdit)} onChange={() => choosePort(preset.port)} />{preset.short}（{preset.port}）</label>)}</RuleFieldPicker></div>
      <div className="security-editor-row"><span className="security-field-label"><label htmlFor="security-rule-description">描述</label><HelpTooltip label="描述说明">可选，用于说明规则用途，最多 80 个字符。请勿填写密码或密钥。</HelpTooltip></span><textarea autoComplete="off" id="security-rule-description" aria-label="描述" value={draft.description} disabled={busy} maxLength={80} rows={3} placeholder="请输入规则用途（可选）" onChange={event => patch({ description: event.target.value })} /></div>
      <details className="security-capability-details"><summary>接口兼容说明</summary><p>{editing ? "保存前检查原规则是否已变化。IPv6/ICMPv6 修改采用替换方式，规则可能短暂变化，失败时尝试恢复原规则。" : adapter.createDeny ? "支持允许与拒绝、IPv4/IPv6、安全组和前缀列表引用。五元组扩展规则暂保留只读。" : `当前新增接口使用允许策略${adapter.references ? "，可设置优先级" : "，优先级由云接口配置"}。${adapter.groupReferences && !adapter.references ? "支持安全组引用来源；" : ""}灰色协议尚未接入，复杂规则保留只读。`}</p></details>
    </div><aside className="security-port-presets"><strong>端口范围快捷配置</strong><button type="button" disabled={busy || (editing && adapter.descriptionOnlyEdit)} title={adapter.protocols.includes("all") ? "选择全部协议和全部端口，保留当前来源地址" : "设置当前 TCP 或 UDP 的 1-65535 端口，保留当前来源地址"} onClick={() => { patch({ protocol: adapter.protocols.includes("all") ? "all" : draft.protocol === "udp" ? "udp" : "tcp", ports: "1-65535", policy: "accept" }); }}>全部端口开放</button><span>Web 访问</span>{presets.slice(0, 2).map(preset => <button type="button" key={preset.port} disabled={busy || (editing && adapter.descriptionOnlyEdit)} onClick={() => patch({ protocol: "tcp", ports: preset.port })}>{preset.name}</button>)}<span>远程登录</span>{presets.slice(2).map(preset => <button type="button" key={preset.port} disabled={busy || (editing && adapter.descriptionOnlyEdit)} onClick={() => patch({ protocol: "tcp", ports: preset.port })}>{preset.name}</button>)}</aside></div>
    {(validation || error) && <p role="alert" className="security-manager-error">{validation || error}</p>}
  </SharedDialog>;
}

export type QuickPortAllowConfig = {
  scene?: QuickAllowScene;
  targetName: string;
  defaultPort: number | null;
};

export function SecurityGroupManager({
  account,
  regionId,
  adapter,
  resourceKey,
  targetHosts = [],
  targetHostsByGroup,
  portQuickAllow,
  onClose,
  onConfirm,
  onNotice,
}: {
  account?: Account;
  regionId?: string;
  adapter: SecurityAdapter;
  resourceKey: string;
  targetHosts?: SecurityTestTargetHost[];
  targetHostsByGroup?: Record<string, SecurityTestTargetHost[]>;
  portQuickAllow?: QuickPortAllowConfig;
  onClose: () => void;
  onConfirm: (message: string) => Promise<boolean>;
  onNotice: (message: string) => void;
}) {
  const [snapshot, setSnapshot] = useState<SecuritySnapshot>({ groups: [], selected: "", rules: [] });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [direction, setDirection] = useState("ingress");
  const [searchField, setSearchField] = useState("protocol");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [editor, setEditor] = useState<{ initial?: SecurityRule; editing?: boolean } | null>(null);
  const [imported, setImported] = useState<RuleDraft[] | null>(null);
  const [inlineDescEdit, setInlineDescEdit] = useState<{ key: string; value: string } | null>(null);
  const [localTestRule, setLocalTestRule] = useState<SecurityRule | null>(null);
  const [topologyOpen, setTopologyOpen] = useState(false);
  const [egressIpv4, setEgressIpv4] = useState(() => readEgressCache()?.v4 || "");
  const [egressIpv6, setEgressIpv6] = useState(() => readEgressCache()?.v6 || "");
  const [egressLoading, setEgressLoading] = useState(false);
  const [egressError, setEgressError] = useState("");
  const [vpcCidrPresets, setVpcCidrPresets] = useState<VpcCidrPreset[]>([]);
  const [fallbackHostsByGroup, setFallbackHostsByGroup] = useState<Record<string, SecurityTestTargetHost[]>>({});
  const [showAllBoundIps, setShowAllBoundIps] = useState(false);
  const quickScene: QuickAllowScene = portQuickAllow?.scene ?? "baota";
  const quickMeta = getQuickAllowSceneMeta(quickScene);
  const [quickPortText, setQuickPortText] = useState(() =>
    portQuickAllow?.defaultPort ? String(portQuickAllow.defaultPort) : String(quickMeta.fallbackPort),
  );
  const [quickDescTouched, setQuickDescTouched] = useState(false);
  const [quickDescText, setQuickDescText] = useState(() =>
    buildManagedRuleDescription(quickScene, portQuickAllow?.defaultPort || quickMeta.fallbackPort, portQuickAllow?.targetName),
  );
  const [quickCustomizeOpen, setQuickCustomizeOpen] = useState(false);
  const egressRef = useRef({ v4: egressIpv4, v6: egressIpv6 });
  egressRef.current = { v4: egressIpv4, v6: egressIpv6 };
  useEffect(() => {
    if (!portQuickAllow) return;
    const meta = getQuickAllowSceneMeta(portQuickAllow.scene ?? "baota");
    const port = portQuickAllow.defaultPort || meta.fallbackPort;
    setQuickPortText(String(port));
    setQuickDescTouched(false);
    setQuickDescText(buildManagedRuleDescription(meta.scene, port, portQuickAllow.targetName));
    setQuickCustomizeOpen(false);
  }, [portQuickAllow?.scene, portQuickAllow?.targetName, portQuickAllow?.defaultPort]);
  const parsedQuickPort = useMemo(() => {
    const num = Number(quickPortText.trim());
    return Number.isInteger(num) && num >= 1 && num <= 65535 ? num : null;
  }, [quickPortText]);
  useEffect(() => {
    if (!portQuickAllow || quickDescTouched || !parsedQuickPort) return;
    setQuickDescText(buildManagedRuleDescription(quickScene, parsedQuickPort, portQuickAllow.targetName));
  }, [portQuickAllow, quickScene, parsedQuickPort, quickDescTouched]);
  const quickPortAnalysis = useMemo(
    () => (portQuickAllow ? analyzeQuickPortAccess(snapshot.rules, parsedQuickPort, egressIpv4, quickScene) : null),
    [portQuickAllow, snapshot.rules, parsedQuickPort, egressIpv4, quickScene],
  );
  useEffect(() => {
    if (!account) { setVpcCidrPresets([]); setFallbackHostsByGroup({}); return; }
    let cancelled = false;
    void resourcesClient
      .listLocal({ accountId: account.id, resourceType: "network" })
      .then((rows) => {
        if (cancelled) return;
        const map = new Map<string, VpcCidrPreset>();
        for (const asset of rows) {
          if (regionId && asset.region_id && asset.region_id !== regionId) continue;
          const payload = (asset.payload || {}) as Record<string, unknown>;
          const vpcName = String(payload.Name || payload.name || payload.VpcId || asset.asset_key || "").trim();
          const addCidr = (rawCidr: unknown, suffix = "") => {
            const cidr = typeof rawCidr === "string" ? rawCidr.trim() : "";
            if (!cidr || map.has(cidr)) return;
            map.set(cidr, {
              cidr,
              label: vpcName ? `VPC：${vpcName}${suffix}` : `VPC 网段${suffix}`,
              isIpv6: cidr.includes(":"),
            });
          };
          addCidr(payload.CidrBlock || payload.CIDR || payload.cidr);
          if (Array.isArray(payload.SecondaryCidrs)) {
            for (const c of payload.SecondaryCidrs) addCidr(c, " · 附加网段");
          }
          if (Array.isArray(payload.Ipv6Cidrs)) {
            for (const c of payload.Ipv6Cidrs) addCidr(c, " · IPv6");
          }
          if (Array.isArray(payload.Subnets)) {
            for (const sub of payload.Subnets) {
              if (sub && typeof sub === "object") {
                const subObj = sub as Record<string, unknown>;
                const subName = String(subObj.Name || subObj.name || "").trim();
                addCidr(subObj.CidrBlock || subObj.CIDR || subObj.cidr, subName ? ` · 子网 ${subName}` : " · 子网");
              }
            }
          }
        }
        setVpcCidrPresets(Array.from(map.values()));
      })
      .catch(() => {
        if (!cancelled) setVpcCidrPresets([]);
      });
    if (!targetHostsByGroup) {
      void resourcesClient
        .listLocal({ accountId: account.id, resourceType: "ecs" })
        .then((rows) => {
          if (cancelled) return;
          const map: Record<string, SecurityTestTargetHost[]> = {};
          for (const asset of rows) {
            const payload = (asset.payload || {}) as Record<string, unknown>;
            const sgIds = extractSecurityGroupIdsFromEcsPayload(payload);
            if (!sgIds.length) continue;
            const host = buildTargetHostFromPayload(payload, asset.asset_key);
            if (!host) continue;
            for (const sgId of sgIds) {
              if (!map[sgId]) map[sgId] = [];
              if (!map[sgId].some((item) => item.name === host.name && item.publicIp === host.publicIp && item.privateIp === host.privateIp)) {
                map[sgId].push(host);
              }
            }
          }
          setFallbackHostsByGroup(map);
        })
        .catch(() => {
          if (!cancelled) setFallbackHostsByGroup({});
        });
    }
    return () => {
      cancelled = true;
    };
  }, [account, regionId, targetHostsByGroup]);
  useEffect(() => { setShowAllBoundIps(false); }, [snapshot.selected]);
  const request = useRef(0);
  // 本次会话新建过的规则，之后每次刷新都继续置顶，避免点刷新后又跳回中间。
  const created = useRef<RuleDraft[]>([]);
  const importInput = useRef<HTMLInputElement>(null);
  const probeEgress = useCallback(async (options?: { silent?: boolean }) => {
    const silent = Boolean(options?.silent);
    if (!silent) {
      setEgressLoading(true);
      setEgressError("");
    }
    try {
      const report = await ipLocationClient.probeEgress();
      const valid = (report.results || []).filter(item => item.ok && item.ip?.trim());
      const domestic = valid.filter(item => item.region === "domestic");
      const ordered = [...domestic, ...valid.filter(item => item.region !== "domestic")];
      const v4 = ordered.find(item => item.ip && !item.ip.includes(":"))?.ip?.trim() || "";
      const v6 = ordered.find(item => item.ip && item.ip.includes(":"))?.ip?.trim() || "";
      if (v4 || v6) writeEgressCache(v4, v6);
      if (silent) {
        if ((v4 || v6) && (v4 !== egressRef.current.v4 || v6 !== egressRef.current.v6)) {
          setEgressIpv4(v4);
          setEgressIpv6(v6);
          onNotice(`当前出口 IP 已变更为 ${v4 || v6}`);
        }
      } else {
        setEgressIpv4(v4);
        setEgressIpv6(v6);
        if (!v4 && !v6) setEgressError("未获取到出口 IP");
      }
    } catch (reason) {
      if (!silent) setEgressError(platformErrorMessage(reason, "获取出口 IP 失败"));
    } finally {
      if (!silent) setEgressLoading(false);
    }
  }, [onNotice]);
  useEffect(() => {
    if (!readEgressCache()) {
      void probeEgress();
      return;
    }
    const timer = window.setTimeout(() => { void probeEgress({ silent: true }); }, 5000);
    return () => window.clearTimeout(timer);
  }, [probeEgress]);
  async function reload(group?: string, pin?: RuleDraft[], previous?: SecurityRule[]) {
    if (pin?.length) created.current = [...created.current, ...pin];
    const run = ++request.current; setLoading(true); setError("");
    try {
      const result = await adapter.load(group);
      if (run === request.current) { setSnapshot(created.current.length ? { ...result, rules: pinCreatedRules(result.rules, created.current, previous) } : result); setSelected([]); }
    }
    catch (reason) { if (run === request.current) setError(formatSecurityError(platformErrorMessage(reason))); }
    finally { if (run === request.current) setLoading(false); }
  }
  useEffect(() => { void reload(); return () => { request.current++; }; }, [resourceKey]);
  const rows = snapshot.rules.filter(rule => rule.direction === direction && String(searchField === "source" ? rule.source || rule.sourceGroup : searchField === "ports" ? displayPorts(rule.ports) : rule[searchField as keyof RuleDraft] ?? "").toLowerCase().includes(search.trim().toLowerCase()));
  const canRemove = (rule: SecurityRule) => direction === "ingress" && !rule.readOnly;
  const canEditRule = (rule: SecurityRule) =>
    direction === "ingress" && Boolean(adapter.update) && !rule.readOnly && (!adapter.canEdit || adapter.canEdit(rule));
  const canCreate = adapter.canCreate ? adapter.canCreate(snapshot) : true;
  async function saveInlineDescription(rule: SecurityRule, nextValue: string) {
    const trimmed = nextValue.trim();
    setInlineDescEdit(null);
    if (busy || !adapter.update || !canEditRule(rule) || trimmed === (rule.description || "").trim()) return;
    setBusy(true); setError("");
    try {
      const updated: RuleDraft = {
        protocol: rule.protocol,
        ports: editorPorts(rule),
        source: rule.source,
        description: trimmed,
        policy: rule.policy,
        priority: rule.priority,
      };
      await adapter.update(rule, updated, snapshot);
      setSnapshot(current => ({
        ...current,
        rules: current.rules.map(item => item.key === rule.key ? { ...item, description: trimmed } : item),
      }));
      onNotice("已更新规则描述");
    } catch (reason) {
      setError(platformErrorMessage(reason));
    } finally {
      setBusy(false);
    }
  }
  async function saveEdit(drafts: RuleDraft[]) {
    if (busy || !editor?.initial || !adapter.update || drafts.length < 1) return;
    const original = editor.initial;
    const [updated, ...extras] = drafts;
    setBusy(true); setError("");
    let updatedDone = false;
    let createdCount = 0;
    try {
      const confirmation = adapter.descriptionOnlyEdit
        ? `确认修改这条规则的描述？\n${original.protocol.toUpperCase()} ${displayPorts(original.ports)} · ${original.source}\n新描述：${updated.description || "（清空）"}\n${adapter.scope}`
        : extras.length > 0
          ? `确认修改原规则并额外新增 ${extras.length} 条入方向规则？\n原规则修改为：${updated.protocol.toUpperCase()} ${displayPorts(updated.ports)} · ${updated.source}\n额外新增：\n${extras.slice(0, 5).map(rule => `${rule.policy === "accept" ? "允许" : "拒绝"} ${rule.protocol.toUpperCase()} ${displayPorts(rule.ports)} · ${rule.source}`).join("\n")}\n策略：${updated.policy === "accept" ? "允许" : "拒绝"}，优先级：${updated.priority}\n${adapter.scope}`
          : `确认修改这条安全组规则？\n${original.protocol.toUpperCase()} ${displayPorts(original.ports)} · ${original.source} → ${updated.protocol.toUpperCase()} ${displayPorts(updated.ports)} · ${updated.source}\n${original.source.includes(":") || updated.source.includes(":") || original.protocol === "icmpv6" || updated.protocol === "icmpv6" ? "IPv6 修改将替换原规则，可能短暂影响访问；失败时尝试恢复。\n" : ""}策略：${updated.policy === "accept" ? "允许" : "拒绝"}，优先级：${updated.priority}\n${adapter.scope}`;
      if (!(await onConfirm(confirmation))) return;
      await adapter.update(original, updated, snapshot);
      updatedDone = true;
      for (const extra of extras) {
        await adapter.create(extra, snapshot);
        createdCount++;
      }
      setEditor(null);
      onNotice(extras.length > 0 ? `已修改原规则并新增 ${createdCount} 条规则，请稍后刷新确认云端结果` : "安全组规则修改请求已提交，请稍后刷新确认云端结果");
      await reload(snapshot.selected, createdCount > 0 ? extras.slice(0, createdCount) : undefined, snapshot.rules);
    } catch (reason) {
      const message = platformErrorMessage(reason);
      const prefix = updatedDone
        ? (createdCount > 0 ? `原规则已修改且已新增 ${createdCount} 条，其余未完成。` : "原规则已修改，额外规则未完成。")
        : "";
      setError(`${prefix}${message}`);
      if (updatedDone || createdCount > 0 || isDuplicateRuleError(message)) await refreshAfterPartial();
    }
    finally { setBusy(false); }
  }
  async function save(drafts: RuleDraft[]) {
    if (busy) return;
    setBusy(true); setError("");
    let completed = 0;
    try {
      if (!(await onConfirm(`确认在安全组中添加 ${drafts.length} 条入方向规则？\n${adapter.references ? "按表单设置的优先级提交。" : "新增规则的优先级由云接口配置。"}\n${adapter.scope}\n${drafts.slice(0, 5).map(rule => `${rule.policy === "accept" ? "允许" : "拒绝"} ${rule.protocol.toUpperCase()} ${displayPorts(rule.ports)} · ${rule.source}`).join("\n")}`))) return;
      for (const draft of drafts) { await adapter.create(draft, snapshot); completed++; }
      setEditor(null); setImported(null); onNotice(`已添加 ${completed} 条安全组规则`); await reload(snapshot.selected, drafts.slice(0, completed), snapshot.rules);
    } catch (reason) {
      const message = platformErrorMessage(reason);
      setError(`${completed ? `已添加 ${completed} 条，其余未完成。` : ""}${message}`);
      if (completed || isDuplicateRuleError(message)) await refreshAfterPartial();
    }
    finally { setBusy(false); }
  }
  async function refreshAfterPartial() {
    // Preserve the operation error while refreshing any changes already accepted.
    try {
      const result = await adapter.load(snapshot.selected);
      setSnapshot(created.current.length ? { ...result, rules: pinCreatedRules(result.rules, created.current, snapshot.rules) } : result);
      setSelected([]);
    } catch { /* The original mutation error stays visible. */ }
  }
  async function remove(rules: SecurityRule[]) {
    if (busy || !rules.length) return;
    setBusy(true); setError(""); let completed = 0;
    try {
      if (!(await onConfirm(`确认删除 ${rules.length} 条安全组规则？\n${adapter.scope}\n删除后，对应流量将按剩余安全组规则重新匹配。`))) return;
      const keys = new Set(rules.map(rule => rule.key));
      for (const rule of rules) { await adapter.remove(rule, snapshot); completed++; }
      setSnapshot(current => ({ ...current, rules: current.rules.filter(rule => !keys.has(rule.key)) }));
      setSelected(current => current.filter(key => !keys.has(key)));
      onNotice(`已删除 ${completed} 条安全组规则`);
    } catch (reason) { setError(`${completed ? `已删除 ${completed} 条，其余未完成。` : ""}${platformErrorMessage(reason)}`); if (completed) await refreshAfterPartial(); }
    finally { setBusy(false); }
  }
  function exportRules() {
    const rules = rows.filter(rule => !selected.length || selected.includes(rule.key));
    const data = { version: 1, direction, rules: rules.map(({ protocol, ports, source, sourceGroup, description, policy, priority }) => ({ protocol, ports, source, sourceGroup, description, policy, priority })) };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "安全组规则.json";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  async function importRules(file?: File) {
    if (!file) return;
    setError("");
    try {
      if (file.size > 256 * 1024) throw new Error("规则文件不能超过 256 KB");
      const data: unknown = JSON.parse(await file.text());
      if (!data || typeof data !== "object" || !("rules" in data) || !Array.isArray(data.rules) || data.rules.length < 1 || data.rules.length > 50 || !("direction" in data) || data.direction !== "ingress") throw new Error("请选择包含 1 至 50 条入方向规则的导出文件");
      const rules = data.rules.flatMap((rule: unknown) => {
        if (!rule || typeof rule !== "object") throw new Error("导入规则格式无效");
        const value = rule as Record<string, unknown>;
        if (["protocol", "ports", "source", "description", "policy"].some(key => typeof value[key] !== "string") || typeof value.priority !== "number") throw new Error("导入规则字段无效");
        return validateDraft({ protocol: value.protocol as string, ports: value.ports as string, source: value.source as string, description: value.description as string, policy: value.policy as string, priority: value.priority }, adapter.protocols, adapter.ipv6, false, adapter.createDeny, adapter.references, adapter.groupReferences);
      });
      if (rules.length > 50) throw new Error("每次最多导入 50 条规则");
      setImported(rules);
    } catch (reason) { setError(platformErrorMessage(reason)); }
    finally { if (importInput.current) importInput.current.value = ""; }
  }
  async function handleQuickPortAction(mode: "create" | "update", targetRule?: SecurityRule | null) {
    if (!portQuickAllow || busy || loading || !snapshot.selected) return;
    if (!parsedQuickPort) {
      setError(`请输入有效的${quickMeta.portLabel}号（1-65535）`);
      return;
    }
    if (!egressIpv4) {
      void probeEgress();
      return;
    }
    if (!canCreate) {
      setError("当前安全组或安全列表为只读，无法新增或更新规则");
      return;
    }
    const sourceCidr = `${egressIpv4}/32`;
    const portsRange = `${parsedQuickPort}/${parsedQuickPort}`;
    const baseDescription =
      mode === "update" && targetRule && !quickDescTouched && targetRule.description?.trim()
        ? targetRule.description.trim()
        : quickDescText;
    const finalDescription = ensureManagedRuleDescription(quickScene, baseDescription, parsedQuickPort, portQuickAllow.targetName);
    const draft: RuleDraft = {
      protocol: "tcp",
      ports: portsRange,
      source: sourceCidr,
      description: finalDescription,
      policy: "accept",
      priority: targetRule?.priority || 1,
    };

    setBusy(true);
    setError("");
    try {
      if (mode === "update" && targetRule) {
        const canInPlaceUpdate = Boolean(
          adapter.update &&
            !adapter.descriptionOnlyEdit &&
            !targetRule.readOnly &&
            (!adapter.canEdit || adapter.canEdit(targetRule)),
        );
        const confirmText = canInPlaceUpdate
          ? `确认将本软件添加的${quickMeta.shortLabel}放行规则更新为当前 IP？\n原规则：TCP ${displayPorts(targetRule.ports)} · ${targetRule.source || "—"}（${targetRule.description || "无备注"}）\n新规则：允许 TCP ${parsedQuickPort} · ${sourceCidr}\n备注：${finalDescription}\n${adapter.scope}`
          : `当前云接口不支持原位修改来源 IP，将先新增新 IP 规则再删除旧规则：\n原规则：TCP ${displayPorts(targetRule.ports)} · ${targetRule.source || "—"}\n新规则：允许 TCP ${parsedQuickPort} · ${sourceCidr}\n备注：${finalDescription}\n${adapter.scope}`;
        if (!(await onConfirm(confirmText))) return;

        if (canInPlaceUpdate && adapter.update) {
          await adapter.update(targetRule, draft, snapshot);
          onNotice(`已将${quickMeta.portLabel} ${parsedQuickPort} 放行 IP 更新为 ${sourceCidr}`);
          await reload(snapshot.selected, [draft], snapshot.rules);
        } else {
          await adapter.create(draft, snapshot);
          let cleanupWarning = "";
          if (!targetRule.readOnly) {
            try {
              const latestSnapshot = await adapter.load(snapshot.selected);
              const refreshedOld = latestSnapshot.rules.find(
                item =>
                  item.key === targetRule.key ||
                  (item.direction === "ingress" &&
                    canonicalProtocol(item.protocol) === canonicalProtocol(targetRule.protocol) &&
                    canonicalPorts(item.ports) === canonicalPorts(targetRule.ports) &&
                    canonicalSource(item.source) === canonicalSource(targetRule.source) &&
                    String(item.description || "").trim() === String(targetRule.description || "").trim()),
              );
              await adapter.remove(refreshedOld || targetRule, latestSnapshot);
            } catch (cleanupErr) {
              cleanupWarning = `（旧规则删除失败：${platformErrorMessage(cleanupErr)}，请手动清理）`;
            }
          }
          onNotice(`已为当前 IP ${sourceCidr} 放行 TCP ${parsedQuickPort}${cleanupWarning}`);
          await reload(snapshot.selected, [draft], snapshot.rules);
        }
        return;
      }

      const confirmText = `确认一键放行当前本机 IP 访问${quickMeta.portLabel}？\n规则：允许 TCP ${parsedQuickPort} ← ${sourceCidr}\n备注：${finalDescription}（后续可通过备注识别并一键更新 IP）\n${adapter.scope}`;
      if (!(await onConfirm(confirmText))) return;
      await adapter.create(draft, snapshot);
      onNotice(`已放行当前 IP ${sourceCidr} 访问${quickMeta.portLabel} TCP ${parsedQuickPort}`);
      await reload(snapshot.selected, [draft], snapshot.rules);
    } catch (reason) {
      const message = platformErrorMessage(reason);
      setError(message);
      if (isDuplicateRuleError(message)) await refreshAfterPartial();
    } finally {
      setBusy(false);
    }
  }

  return <>
    <SharedDialog sizeStorageKey="security-group-manager" title={portQuickAllow ? `安全组 · ${portQuickAllow.targetName}` : "安全组"} eyebrow={adapter.label} className="security-group-manager" onClose={onClose} closeDisabled={busy} footer={<><span className="security-manager-total">共 {rows.length} 条{selected.length > 0 ? `，已选 ${selected.length} 条` : ""}</span><button type="button" className="secondary" onClick={onClose} disabled={busy}>关闭</button></>}>
      <div className="security-manager-group">
        <div className="security-manager-group-main">
          <label>安全组<select aria-label="安全组" value={snapshot.selected} disabled={busy || loading || snapshot.groups.length < 2} onChange={event => void reload(event.target.value)}>{snapshot.groups.length ? snapshot.groups.map(group => <option key={group.id} value={group.id}>{group.name}（{group.id}）</option>) : <option value="">{loading ? "正在读取安全组…" : error ? (isMissingInstanceError(error) ? "实例已不存在" : "安全组读取失败") : "暂无可用安全组"}</option>}</select></label>
          <span>{snapshot.groups.find(group => group.id === snapshot.selected)?.description || adapter.scope}</span>
        </div>
        <EgressIpBar egressIpv4={egressIpv4} egressIpv6={egressIpv6} egressLoading={egressLoading} egressError={egressError} onRefreshEgress={() => void probeEgress()} onNotice={onNotice} />
      </div>
      {portQuickAllow && quickPortAnalysis && (() => {
        const currentManaged = quickPortAnalysis.managedCurrentIpRule;
        const outdatedManaged = quickPortAnalysis.managedOutdatedRule;
        const otherRules = quickPortAnalysis.otherCoveringRules;
        const canEditManaged = Boolean(
          currentManaged &&
            adapter.update &&
            !currentManaged.readOnly &&
            (!adapter.canEdit || adapter.canEdit(currentManaged)),
        );
        const stateTone = loading
          ? "is-loading"
          : currentManaged
            ? "is-ok"
            : outdatedManaged
              ? "is-outdated"
              : otherRules.length > 0
                ? "is-covered"
                : "is-blocked";
        return (
          <section className={`security-baota-quickbar ${stateTone}`} aria-label={quickMeta.title}>
            <div className="security-baota-quickbar-main">
              <div className="security-baota-quickbar-info">
                <div className="security-baota-quickbar-title">
                  {currentManaged ? (
                    <ShieldCheck size={15} className="is-ok" aria-hidden="true" />
                  ) : outdatedManaged ? (
                    <ShieldAlert size={15} className="is-warn" aria-hidden="true" />
                  ) : (
                    <Shield size={15} className="is-accent" aria-hidden="true" />
                  )}
                  <strong>{quickMeta.title}</strong>
                  <span className="security-baota-pill">TCP {parsedQuickPort ?? "无效端口"}</span>
                  <span className="security-baota-pill is-ip">
                    {egressIpv4 ? `当前 IP：${egressIpv4}/32` : egressLoading ? "正在探测本机 IP…" : "本机 IP 未获取"}
                  </span>
                </div>
                <p className="security-baota-quickbar-desc">
                  {loading ? (
                    "正在读取安全组规则并匹配本软件备注…"
                  ) : !parsedQuickPort ? (
                    `未能解析出有效${quickMeta.portLabel}，请点击右侧「端口与备注」手动指定。`
                  ) : !egressIpv4 ? (
                    "未检测到本机公网 IPv4，请先点击右侧「获取当前 IP」探测出口地址。"
                  ) : currentManaged ? (
                    <>
                      <CheckCircle2 size={12} aria-hidden="true" />
                      <span>
                        当前 IP 已由本软件放行（来源 <code>{currentManaged.source}</code>，备注：<code>{currentManaged.description}</code>），支持随时修改。
                      </span>
                    </>
                  ) : outdatedManaged ? (
                    <span>
                      已通过备注识别到本软件历史规则（旧来源 <code>{outdatedManaged.source || "—"}</code>，备注：<code>{outdatedManaged.description}</code>），当前本机 IP 已变更，可一键更新为 <code>{egressIpv4}/32</code>。
                    </span>
                  ) : otherRules.length > 0 ? (
                    <span>
                      已有其他规则放行此端口（来源 <code>{otherRules[0].source}</code>），暂未发现带 <code>{quickMeta.marker}</code> 备注的托管规则；可新增一条本机专属规则便于后续自动维护。
                    </span>
                  ) : (
                    <span>
                      当前安全组尚未放行本机 IP 访问{quickMeta.portLabel} <code>TCP {parsedQuickPort}</code>；一键开启将自动写入 <code>{quickMeta.marker}</code> 备注，后续换 IP 可直接识别更新。
                    </span>
                  )}
                </p>
              </div>
              <div className="security-baota-quickbar-actions">
                {!egressIpv4 ? (
                  <button
                    type="button"
                    className="primary"
                    disabled={busy || egressLoading}
                    onClick={() => void probeEgress()}
                  >
                    {egressLoading ? <Loader2 size={13} className="spin" aria-hidden="true" /> : <Globe size={13} aria-hidden="true" />}
                    <span>{egressLoading ? "探测中…" : "获取当前 IP"}</span>
                  </button>
                ) : currentManaged ? (
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy || loading || !canEditManaged}
                    title={canEditManaged ? `编辑本软件添加的这条${quickMeta.shortLabel}放行规则` : "当前云接口不支持编辑此规则"}
                    onClick={() => { setError(""); setEditor({ initial: currentManaged, editing: true }); }}
                  >
                    <Pencil size={13} aria-hidden="true" />
                    <span>修改此规则</span>
                  </button>
                ) : outdatedManaged ? (
                  <button
                    type="button"
                    className="primary"
                    disabled={busy || loading || !snapshot.selected || !parsedQuickPort || !canCreate}
                    onClick={() => void handleQuickPortAction("update", outdatedManaged)}
                  >
                    {busy ? <Loader2 size={13} className="spin" aria-hidden="true" /> : <RefreshCw size={13} aria-hidden="true" />}
                    <span>更新为当前 IP</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="primary"
                    disabled={busy || loading || !snapshot.selected || !parsedQuickPort || !canCreate}
                    onClick={() => void handleQuickPortAction("create")}
                  >
                    {busy ? <Loader2 size={13} className="spin" aria-hidden="true" /> : <ShieldCheck size={13} aria-hidden="true" />}
                    <span>{otherRules.length > 0 ? "新增本机专属放行" : "一键开启当前 IP 放行"}</span>
                  </button>
                )}
                <button
                  type="button"
                  className={`secondary security-baota-tune-btn${quickCustomizeOpen ? " is-open" : ""}`}
                  aria-expanded={quickCustomizeOpen}
                  disabled={busy}
                  onClick={() => setQuickCustomizeOpen(open => !open)}
                >
                  <SlidersHorizontal size={13} aria-hidden="true" />
                  <span>端口与备注</span>
                </button>
              </div>
            </div>
            {quickCustomizeOpen && (
              <div className="security-baota-quickbar-editor">
                <label className="security-baota-field-port">
                  <span>{quickMeta.portLabel}</span>
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    value={quickPortText}
                    disabled={busy}
                    onChange={event => setQuickPortText(event.target.value)}
                    placeholder={String(quickMeta.fallbackPort)}
                  />
                </label>
                <label className="security-baota-field-desc">
                  <span>规则备注（保留 <code>{quickMeta.marker}</code> 便于后续识别更新）</span>
                  <input
                    type="text"
                    maxLength={80}
                    value={quickDescText}
                    disabled={busy}
                    onChange={event => { setQuickDescTouched(true); setQuickDescText(event.target.value); }}
                    placeholder={buildManagedRuleDescription(quickScene, parsedQuickPort || quickMeta.fallbackPort, portQuickAllow.targetName)}
                  />
                </label>
                {currentManaged && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={busy || loading || !parsedQuickPort || !canCreate}
                    title="按上述端口与备注更新这条托管规则"
                    onClick={() => void handleQuickPortAction("update", currentManaged)}
                  >
                    保存修改
                  </button>
                )}
              </div>
            )}
          </section>
        );
      })()}
      <div className="security-direction-bar">
        <div className="security-direction-tabs" role="tablist" aria-label="规则方向">{[["ingress", "入方向规则"], ["egress", "出方向规则"]].map(([value, label]) => <button type="button" key={value} role="tab" disabled={busy} aria-selected={direction === value} onClick={() => { setDirection(value); setSelected([]); }}>{label}</button>)}</div>
        {(() => {
          const groupHosts = (snapshot.selected && (targetHostsByGroup?.[snapshot.selected] || fallbackHostsByGroup[snapshot.selected])) || [];
          const resolvedHosts = groupHosts.length > 0 ? groupHosts : targetHosts;
          const uniqueHosts: SecurityTestTargetHost[] = [];
          for (const host of resolvedHosts) {
            if (!uniqueHosts.some((item) => item.name === host.name && item.publicIp === host.publicIp && item.privateIp === host.privateIp)) {
              uniqueHosts.push(host);
            }
          }
          const publicHosts = uniqueHosts.filter((host) => Boolean(host.publicIp));
          const noPublicCount = uniqueHosts.length - publicHosts.length;
          const visibleHosts = showAllBoundIps ? publicHosts : publicHosts.slice(0, 3);
          const hiddenCount = publicHosts.length - visibleHosts.length;
          return (
            <div className="security-bound-ips" aria-label="关联服务器公网 IP">
              <span className="security-bound-ips-label"><Server size={13} aria-hidden="true" />关联公网 IP</span>
              {publicHosts.length > 0 ? (
                <div className="security-bound-ip-list">
                  {visibleHosts.map((host) => (
                    <button
                      type="button"
                      key={`${host.name}:${host.publicIp}`}
                      className="security-bound-ip-chip"
                      title={`点击复制 ${host.name} 的公网 IP：${host.publicIp}${host.privateIp ? `（内网 ${host.privateIp}）` : ""}`}
                      onClick={() => {
                        void navigator.clipboard.writeText(host.publicIp!).then(
                          () => onNotice(`已复制 ${host.name} 公网 IP：${host.publicIp}`),
                          () => onNotice("复制公网 IP 失败"),
                        );
                      }}
                    >
                      <span className="security-bound-ip-host">{host.name}</span>
                      <code>{host.publicIp}</code>
                      <Copy size={11} aria-hidden="true" />
                    </button>
                  ))}
                  {publicHosts.length > 3 && (
                    <button
                      type="button"
                      className="security-bound-ip-more"
                      aria-expanded={showAllBoundIps}
                      onClick={() => setShowAllBoundIps((open) => !open)}
                    >
                      {showAllBoundIps ? "收起" : `+${hiddenCount} 台`}
                    </button>
                  )}
                  {noPublicCount > 0 && <span className="security-bound-ips-note">另有 {noPublicCount} 台仅内网</span>}
                </div>
              ) : (
                <span className="security-bound-ips-empty">
                  {uniqueHosts.length > 0 ? `已关联 ${uniqueHosts.length} 台仅内网主机（无公网 IP）` : loading ? "读取中…" : "暂未关联云主机"}
                </span>
              )}
            </div>
          );
        })()}
      </div>
      <div className="security-manager-toolbar"><div className="security-manager-tools"><button type="button" className="primary" disabled={busy || loading || !snapshot.selected || direction !== "ingress" || !canCreate} onClick={() => { setError(""); setEditor({}); }}><Plus size={14} />添加规则</button><button type="button" className="secondary" disabled={busy || loading || !snapshot.selected || direction !== "ingress" || !canCreate} onClick={() => importInput.current?.click()}><Upload size={14} />导入</button><input ref={importInput} type="file" accept=".json,application/json" hidden onChange={event => void importRules(event.target.files?.[0])} /><button type="button" className="secondary" disabled={busy || !rows.length} onClick={exportRules}><Download size={14} />导出</button>{account && <button type="button" className="secondary" disabled={busy || loading || !snapshot.selected} title="查看当前安全组的入方向流量入口与关联主机拓扑图" onClick={() => setTopologyOpen(true)}><Network size={14} />网络拓扑图</button>}{selected.length > 0 && <button type="button" className="secondary" disabled={busy} onClick={() => void remove(rows.filter(rule => selected.includes(rule.key) && canRemove(rule)))}><Trash2 size={14} />删除所选</button>}</div><div className="security-manager-filter"><select aria-label="筛选字段" value={searchField} onChange={event => setSearchField(event.target.value)}><option value="protocol">协议类型</option><option value="ports">端口范围</option><option value="source">源地址</option><option value="description">描述</option></select><label className="security-manager-search"><Search size={14} /><input aria-label="搜索安全组规则" placeholder="请输入" value={search} onChange={event => setSearch(event.target.value)} /></label><button type="button" className="security-icon-button" aria-label="刷新规则" disabled={loading || busy} onClick={() => void reload(snapshot.selected)}><RefreshCw size={15} /></button></div></div>
      {direction === "egress" && <p className="security-manager-note">当前接口尚未接入出方向写操作，仅展示接口已返回的出方向规则。</p>}
      {error && <p role="alert" className="security-manager-error">{error}</p>}
      <div className="security-rules-table-wrap"><table className="security-rules-table"><thead><tr><th><input type="checkbox" aria-label="选择全部可删除规则" disabled={busy || !rows.some(canRemove)} checked={rows.some(canRemove) && rows.filter(canRemove).every(rule => selected.includes(rule.key))} onChange={event => setSelected(event.target.checked ? rows.filter(canRemove).map(rule => rule.key) : [])} /></th><th>优先级</th><th>策略</th><th>协议类型</th><th>端口范围</th><th>{direction === "ingress" ? "源地址" : "目的地址"}</th><th>描述</th><th>修改时间</th><th>操作</th></tr></thead><tbody>{loading ? <tr><td colSpan={9} className="security-table-empty">正在读取安全组规则…</td></tr> : rows.length ? rows.map(rule => {
          const managedByApp = isCloudHubManagedRule(rule);
          return <tr key={rule.key} className={managedByApp ? "is-managed-rule" : undefined}><td data-label="选择"><input type="checkbox" aria-label={`选择规则 ${rule.protocol.toUpperCase()} ${displayPorts(rule.ports)} ${rule.source || rule.sourceGroup}`} disabled={busy || !canRemove(rule)} checked={selected.includes(rule.key)} onChange={event => setSelected(current => event.target.checked ? [...current, rule.key] : current.filter(key => key !== rule.key))} /></td><td data-label="优先级">{rule.raw.Priority == null ? "—" : rule.priority}</td><td data-label="策略"><span className={`security-policy ${rule.policy === "accept" ? "allow" : "deny"}`}>{rule.policy === "accept" ? "允许" : "拒绝"}</span></td><td data-label="协议类型">{rule.protocol.toUpperCase()}</td><td data-label="端口范围">{displayPorts(rule.ports)}</td><td data-label={direction === "ingress" ? "源地址" : "目的地址"} className="security-rule-source">{rule.source || rule.sourceGroup || "—"}{rule.sourceGroup && <small>{rule.sourceGroup.startsWith("pl-") ? "前缀引用" : "组引用"}</small>}</td><td data-label="描述" className={`security-rule-description${canEditRule(rule) ? " is-editable" : ""}`} title={canEditRule(rule) ? `${rule.description || "无描述"}（双击修改描述）` : rule.description} onDoubleClick={() => { if (!busy && canEditRule(rule)) setInlineDescEdit({ key: rule.key, value: rule.description || "" }); }}>{inlineDescEdit?.key === rule.key ? <input className="security-inline-desc-input" aria-label="修改规则描述" autoFocus value={inlineDescEdit.value} disabled={busy} onChange={event => setInlineDescEdit({ key: rule.key, value: event.target.value })} onBlur={() => void saveInlineDescription(rule, inlineDescEdit.value)} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); void saveInlineDescription(rule, inlineDescEdit.value); } else if (event.key === "Escape") { event.preventDefault(); setInlineDescEdit(null); } }} /> : <span className="security-rule-desc-wrap">{managedByApp && <em className="security-managed-badge" title="由本软件通过备注识别的快捷放行规则">本软件</em>}<span>{rule.description || "—"}</span></span>}</td><td data-label="修改时间">{rule.updatedAt || "—"}</td><td data-label="操作"><div className="security-rule-actions"><button type="button" className="security-text-button" disabled={busy || direction !== "ingress" || !adapter.update || rule.readOnly || (adapter.canEdit && !adapter.canEdit(rule))} title={adapter.update ? "按规则 ID 修改，五元组扩展规则仍为只读" : "当前云接口尚未接入原位修改"} onClick={() => { setError(""); setEditor({ initial: rule, editing: true }); }}>修改</button><button type="button" className="security-text-button" disabled={busy || direction !== "ingress" || !rule.source || rule.readOnly || (rule.policy !== "accept" && !adapter.createDeny) || !adapter.protocols.includes(rule.protocol)} title={rule.policy !== "accept" && !adapter.createDeny ? "当前新增接口无法复制拒绝规则" : rule.readOnly ? "复杂规则不能按简化表单复制" : "复制为新规则"} onClick={() => { setError(""); setEditor({ initial: rule }); }}><Copy size={12} />复制</button><button type="button" className="security-text-button" disabled={busy || !canRemove(rule)} title={rule.readOnly ? "五元组扩展规则暂为只读" : "删除规则"} onClick={() => void remove([rule])}>删除</button><button type="button" className="security-text-button" disabled={busy} title="打开本地命令行黑框执行网络连通测试" onClick={() => setLocalTestRule(rule)}><Terminal size={12} />本地测试</button></div></td></tr>;
        }) : <tr><td colSpan={9} className="security-table-empty">{error ? "规则未读取成功，请查看错误并重试" : direction === "egress" ? "接口未返回出方向规则" : search ? "没有匹配的规则" : "暂无入方向规则"}</td></tr>}</tbody></table></div>
      <details className="security-capability-details"><summary>操作范围与兼容说明</summary><p>{adapter.scope} 新增支持的策略以表单可选项为准；不支持的协议不可选择。修改时间未返回时显示“—”，{adapter.update ? "支持 CIDR 与引用来源修改；IPv6 使用替换与失败恢复。" : "原位修改尚未接入。"}复制会新建规则，删除需要再次确认。</p></details>
    </SharedDialog>
    {editor && <RuleEditor initial={editor.initial} copying={Boolean(editor.initial) && !editor.editing} editing={Boolean(editor.editing)} adapter={adapter} busy={busy} error={error} egressIpv4={egressIpv4} egressIpv6={egressIpv6} egressLoading={egressLoading} egressError={egressError} vpcCidrPresets={vpcCidrPresets} onRefreshEgress={() => void probeEgress()} onNotice={onNotice} onClose={() => setEditor(null)} onSave={editor.editing ? saveEdit : save} />}
    {imported && <SharedDialog title="导入安全组规则" className="security-rule-import" onClose={() => setImported(null)} closeDisabled={busy} footer={<><button type="button" className="primary" disabled={busy} onClick={() => void save(imported)}>确认导入 {imported.length} 条规则</button><button type="button" className="secondary" disabled={busy} onClick={() => setImported(null)}>取消</button></>}><p>文件校验通过，将添加以下入方向规则。提交前会再次确认。</p><div className="security-import-preview">{imported.map((rule, index) => <div key={index}>{rule.protocol.toUpperCase()} · {displayPorts(rule.ports)} · {rule.source} · {rule.description || "无描述"}</div>)}</div>{error && <p role="alert" className="security-manager-error">{error}</p>}</SharedDialog>}
    {localTestRule && (
      <SecurityLocalTestDialog
        rule={localTestRule}
        groupName={
          snapshot.groups.find((group) => group.id === snapshot.selected)?.name || snapshot.selected
        }
        targetHosts={
          (snapshot.selected && targetHostsByGroup?.[snapshot.selected]) || targetHosts
        }
        onClose={() => setLocalTestRule(null)}
        onNotice={onNotice}
      />
    )}
    {topologyOpen && account && snapshot.selected && (() => {
      const currentGroup = snapshot.groups.find((group) => group.id === snapshot.selected);
      const currentHosts =
        (snapshot.selected && targetHostsByGroup?.[snapshot.selected]) || targetHosts;
      const initialRules: TopologyRawRule[] = snapshot.rules.map((rule) => ({
        Direction: rule.direction,
        Policy: rule.policy,
        IpProtocol: rule.protocol,
        PortRange: rule.ports,
        SourceCidrIp: rule.sourceGroup ? "" : rule.source,
        SourceGroupId: rule.sourceGroup && !rule.sourceGroup.startsWith("pl-") ? rule.sourceGroup : "",
        SourcePrefixListId: rule.sourceGroup?.startsWith("pl-") ? rule.sourceGroup : "",
        Priority: rule.priority,
        Description: rule.description,
      }));
      return (
        <SecurityTopologyDialog
          account={account}
          initialRegionId={regionId}
          focusGroupId={snapshot.selected}
          fallbackGroup={{
            id: snapshot.selected,
            name: currentGroup?.name || snapshot.selected,
            regionId: regionId || "",
            description: currentGroup?.description || "",
            vpcId: currentGroup?.vpcId || "",
          }}
          fallbackHosts={currentHosts}
          initialRulesByGroup={{ [snapshot.selected]: initialRules }}
          onClose={() => setTopologyOpen(false)}
        />
      );
    })()}
  </>;
}
