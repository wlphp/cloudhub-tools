import { useEffect, useMemo, useState, type FormEvent } from "react";
import { AlertTriangle, Globe, Loader2, ShieldPlus } from "lucide-react";
import { platformErrorMessage } from "../../platform/api";
import { ipLocationClient } from "../../platform/clients/ip-location";
import { SharedDialog } from "../../shared/SharedDialog";
import type { SecurityAdapter, SecuritySnapshot } from "../servers/SecurityGroupManager";
import {
  defaultPortCheckDescription,
  isSensitivePort,
  isWildcardCidr,
  normalizeSecurityRuleSource,
  parseSecurityRulePorts,
  type MatchedCloudServer,
} from "./portSecurityLink";

interface PortSecurityAllowDialogProps {
  server: MatchedCloudServer;
  adapter: SecurityAdapter;
  snapshot: SecuritySnapshot;
  initialPorts: string;
  onChangeGroup: (groupId: string) => Promise<SecuritySnapshot | null>;
  onClose: () => void;
  onSuccess: (payload: {
    addedRanges: string[];
    reprobePorts: number[];
    shouldReprobe: boolean;
    groupId: string;
  }) => void;
}

export function PortSecurityAllowDialog({
  server,
  adapter,
  snapshot,
  initialPorts,
  onChangeGroup,
  onClose,
  onSuccess,
}: PortSecurityAllowDialogProps) {
  const allowedProtocols = useMemo(() => {
    const list = adapter.protocols.filter(proto => proto === "tcp" || proto === "udp");
    return list.length > 0 ? list : ["tcp"];
  }, [adapter.protocols]);

  const [selectedGroupId, setSelectedGroupId] = useState(snapshot.selected);
  const [activeSnapshot, setActiveSnapshot] = useState<SecuritySnapshot>(snapshot);
  const [groupSwitching, setGroupSwitching] = useState(false);
  const [protocol, setProtocol] = useState(allowedProtocols[0]);
  const [portsInput, setPortsInput] = useState(initialPorts);
  const [sourceInput, setSourceInput] = useState("0.0.0.0/0");
  const [description, setDescription] = useState(defaultPortCheckDescription);
  const [autoReprobe, setAutoReprobe] = useState(true);
  const [egressIp, setEgressIp] = useState("");
  const [egressLoading, setEgressLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setActiveSnapshot(snapshot);
    setSelectedGroupId(snapshot.selected);
  }, [snapshot]);

  const parsedSensitive = useMemo(() => {
    try {
      const parsed = parseSecurityRulePorts(portsInput);
      return parsed.ports.some(isSensitivePort);
    } catch {
      return false;
    }
  }, [portsInput]);

  const showSensitiveWarning = parsedSensitive && isWildcardCidr(sourceInput);

  async function handleFetchMyIp() {
    if (egressLoading) return;
    setEgressLoading(true);
    setError("");
    try {
      const report = await ipLocationClient.probeEgress();
      const valid = (report.results || []).filter(item => item.ok && item.ip?.trim());
      const domestic = valid.filter(item => item.region === "domestic");
      const ordered = [...domestic, ...valid.filter(item => item.region !== "domestic")];
      const ipv4 = ordered.find(item => item.ip && !item.ip.includes(":"))?.ip?.trim() || "";
      if (!ipv4) {
        setError("未能探测到本机公网 IPv4，请手动输入来源 CIDR");
        return;
      }
      setEgressIp(ipv4);
      setSourceInput(`${ipv4}/32`);
    } catch (reason) {
      setError(platformErrorMessage(reason, "获取本机公网 IP 失败"));
    } finally {
      setEgressLoading(false);
    }
  }

  async function handleSelectGroup(nextGroupId: string) {
    setSelectedGroupId(nextGroupId);
    if (!nextGroupId || nextGroupId === activeSnapshot.selected) return;
    setGroupSwitching(true);
    setError("");
    try {
      const next = await onChangeGroup(nextGroupId);
      if (next) setActiveSnapshot(next);
    } catch (reason) {
      setError(platformErrorMessage(reason, "切换安全组失败"));
    } finally {
      setGroupSwitching(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || groupSwitching) return;
    setError("");
    let parsedPorts: { ranges: string[]; ports: number[] };
    let source: string;
    try {
      parsedPorts = parseSecurityRulePorts(portsInput);
      source = normalizeSecurityRuleSource(sourceInput, Boolean(adapter.ipv6));
      if (description.trim().length > 80) {
        throw new Error("备注最多 80 个字符");
      }
      if (adapter.canCreate && !adapter.canCreate(activeSnapshot)) {
        throw new Error("当前安全组或安全列表为只读，无法新增规则");
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      return;
    }

    setSubmitting(true);
    const createdRanges: string[] = [];
    try {
      let currentSnapshot = activeSnapshot;
      for (const range of parsedPorts.ranges) {
        await adapter.create(
          {
            protocol,
            ports: range,
            source,
            description: description.trim() || defaultPortCheckDescription(),
            policy: "accept",
            priority: 1,
          },
          currentSnapshot,
        );
        createdRanges.push(range);
        if (parsedPorts.ranges.length > 1) {
          currentSnapshot = await adapter.load(selectedGroupId || currentSnapshot.selected);
        }
      }
      onSuccess({
        addedRanges: createdRanges,
        reprobePorts: parsedPorts.ports,
        shouldReprobe: autoReprobe,
        groupId: selectedGroupId || currentSnapshot.selected,
      });
    } catch (reason) {
      const message = platformErrorMessage(reason, "添加安全组放行规则失败");
      setError(
        createdRanges.length > 0
          ? `已成功添加 ${createdRanges.join(", ")}，其余规则失败：${message}`
          : message,
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <SharedDialog
      size="small"
      sizeStorageKey="plugins/dev-toolbox/port-security-allow"
      title="添加安全组放行规则"
      eyebrow={`${server.providerLabel} · ${server.account.account_name}`}
      className="dev-toolbox-sg-allow-dialog"
      detachable={false}
      closeDisabled={submitting}
      closeLabel="关闭放行规则弹层"
      onClose={onClose}
      onSubmit={handleSubmit}
      footer={
        <>
          <button type="button" className="secondary" disabled={submitting} onClick={onClose}>
            取消
          </button>
          <button
            type="submit"
            className="primary"
            disabled={submitting || groupSwitching || (adapter.canCreate ? !adapter.canCreate(activeSnapshot) : false)}
          >
            {submitting ? <Loader2 size={14} className="dev-toolbox-site-spin" aria-hidden="true" /> : <ShieldPlus size={14} aria-hidden="true" />}
            <span>{submitting ? "正在添加…" : "确认放行"}</span>
          </button>
        </>
      }
    >
      <div className="dev-toolbox-sg-allow-summary">
        <div>
          <span>目标服务器</span>
          <strong>{server.instanceName}</strong>
          <small>{server.matchedIp}{server.regionId ? ` · ${server.regionId}` : ""}</small>
        </div>
        {activeSnapshot.groups.length > 1 ? (
          <label className="dev-toolbox-sg-allow-group-field">
            <span>目标安全组</span>
            <select
              value={selectedGroupId}
              disabled={submitting || groupSwitching}
              onChange={event => void handleSelectGroup(event.target.value)}
            >
              {activeSnapshot.groups.map(group => (
                <option key={group.id} value={group.id}>
                  {group.name === group.id ? group.id : `${group.name} (${group.id})`}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <div>
            <span>安全组 / 防火墙</span>
            <strong>{activeSnapshot.groups[0]?.name || activeSnapshot.selected || adapter.label}</strong>
          </div>
        )}
      </div>

      {error ? (
        <p className="dev-toolbox-sg-allow-error" role="alert">
          {error}
        </p>
      ) : null}

      <div className="form-grid dev-toolbox-sg-allow-port-grid">
        <label>
          协议
          <select value={protocol} disabled={submitting} onChange={event => setProtocol(event.target.value)}>
            {allowedProtocols.map(item => (
              <option key={item} value={item}>
                {item.toUpperCase()}
              </option>
            ))}
          </select>
        </label>
        <label>
          端口（支持 80、8000-8010，逗号分隔）
          <input
            required
            value={portsInput}
            disabled={submitting}
            spellCheck={false}
            autoFocus
            onChange={event => setPortsInput(event.target.value)}
            placeholder="例如：80 或 80,443"
          />
        </label>
      </div>

      <label>
        来源 CIDR（留空无效；单个 IP 自动补 /32）
        <div className="dev-toolbox-sg-allow-source-row">
          <input
            required
            value={sourceInput}
            disabled={submitting}
            spellCheck={false}
            onChange={event => setSourceInput(event.target.value)}
            placeholder="0.0.0.0/0 或 1.2.3.4/32"
          />
          <button
            type="button"
            className="secondary"
            disabled={submitting || egressLoading}
            onClick={() => void handleFetchMyIp()}
            title="探测当前本机公网 IPv4 并仅放行本机"
          >
            {egressLoading ? <Loader2 size={12} className="dev-toolbox-site-spin" aria-hidden="true" /> : <Globe size={12} aria-hidden="true" />}
            <span>{egressIp ? "本机 IP" : "仅放行本机"}</span>
          </button>
          <button
            type="button"
            className="secondary"
            disabled={submitting}
            onClick={() => setSourceInput("0.0.0.0/0")}
          >
            全部 IPv4
          </button>
        </div>
      </label>

      {showSensitiveWarning ? (
        <p className="dev-toolbox-sg-allow-warn" role="note">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>当前端口属于高危管理/数据库端口，开放 <code>0.0.0.0/0</code> 风险较高，建议点击「仅放行本机」限制来源 IP。</span>
        </p>
      ) : null}

      <label>
        备注
        <input
          maxLength={80}
          value={description}
          disabled={submitting}
          onChange={event => setDescription(event.target.value)}
          placeholder="例如：端口检测放行"
        />
      </label>

      <label className="dev-toolbox-sg-allow-check">
        <input
          type="checkbox"
          checked={autoReprobe}
          disabled={submitting}
          onChange={event => setAutoReprobe(event.target.checked)}
        />
        <span>添加成功后自动刷新安全组规则并复测端口</span>
      </label>

      <p className="dev-toolbox-sg-allow-scope">{adapter.scope}</p>
    </SharedDialog>
  );
}
