import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw, Shield, Terminal } from "lucide-react";
import { platformErrorMessage, runningInTauri } from "../../platform/api";
import { serversClient } from "../../platform/clients";
import { ipLocationClient } from "../../platform/clients/ip-location";
import { SharedDialog } from "../../shared/SharedDialog";
import type { Account, LocalAsset, ManagedHost } from "../../shared/types";
import { firstAddress } from "../../shared/utils/display";
import { createAssetSecurityAdapter } from "./securityAdapter";
import type { SecurityRule, SecuritySnapshot } from "./SecurityGroupManager";
import "./ssh-preflight.css";

const AUTO_RULE_PREFIX = "CloudHub-SSH";

function defaultAutoDescription(): string {
  const now = new Date();
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");
  const hh = String(now.getHours()).padStart(2, "0");
  const min = String(now.getMinutes()).padStart(2, "0");
  return `${AUTO_RULE_PREFIX}-${mm}${dd}-${hh}${min}`;
}

function isWildcardSource(source: string): boolean {
  const trimmed = source.trim();
  return trimmed === "0.0.0.0/0" || trimmed === "::/0";
}

function isSingleHostCidr(source: string): boolean {
  const trimmed = source.trim();
  if (!trimmed) return false;
  if (trimmed.endsWith("/32") || trimmed.endsWith("/128")) return true;
  return !trimmed.includes("/");
}

function normalizeCidr(source: string): string {
  const trimmed = source.trim();
  if (!trimmed) return "";
  if (trimmed.includes("/")) return trimmed;
  return trimmed.includes(":") ? `${trimmed}/128` : `${trimmed}/32`;
}

function portRangeMatches(ports: string, targetPort: number): boolean {
  const raw = String(ports || "").trim().toLowerCase();
  if (!raw || raw === "all" || raw === "-1" || raw === "-1/-1") return true;
  const parts = raw.split(/[/-]/).map((item) => Number(item.trim()));
  if (parts.length === 1 && Number.isFinite(parts[0])) {
    return parts[0] === targetPort || parts[0] === -1;
  }
  if (parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
    const start = Math.min(parts[0], parts[1]);
    const end = Math.max(parts[0], parts[1]);
    return targetPort >= start && targetPort <= end;
  }
  return false;
}

export function SshPreflightDialog({
  asset,
  account,
  accounts,
  linkedHost,
  onClose,
  onProceedConnect,
  onNotice,
}: {
  asset: LocalAsset;
  account: Account;
  accounts: Account[];
  linkedHost?: ManagedHost;
  onClose: () => void;
  onProceedConnect: (host: string, port: number) => void;
  onNotice: (message: string) => void;
}) {
  const payload = asset.payload || {};
  const instanceName = String(payload.InstanceName || asset.asset_key);
  const initialHost =
    linkedHost?.host ||
    firstAddress(payload.PublicIpAddress || payload.PublicAddresses || payload.PublicIp || payload.InternetIp || payload.EipAddress) ||
    "";
  const osText = String(payload.OsName || payload.OSName || payload.Platform || "").toLowerCase();
  const defaultPort = linkedHost?.port || (osText.includes("windows") ? 3389 : 22);

  const [targetHost, setTargetHost] = useState(initialHost);
  const [portText, setPortText] = useState(String(defaultPort));
  const [probeStatus, setProbeStatus] = useState<"idle" | "checking" | "reachable" | "unreachable">("idle");
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [probeError, setProbeError] = useState("");

  const sameProviderAccounts = useMemo(
    () => accounts.filter((item) => item.cloud_type === account.cloud_type),
    [accounts, account.cloud_type],
  );
  const [selectedAccountId, setSelectedAccountId] = useState<number>(account.id);
  const selectedAccount = useMemo(
    () => sameProviderAccounts.find((item) => item.id === selectedAccountId) || account,
    [sameProviderAccounts, selectedAccountId, account],
  );
  const adapter = useMemo(
    () => createAssetSecurityAdapter(selectedAccount, asset),
    [selectedAccount, asset],
  );

  const [snapshot, setSnapshot] = useState<SecuritySnapshot | null>(null);
  const [sgLoading, setSgLoading] = useState(false);
  const [sgError, setSgError] = useState("");
  const [egressIp, setEgressIp] = useState("");
  const [egressLoading, setEgressLoading] = useState(false);
  const [allowCurrentIp, setAllowCurrentIp] = useState(true);
  const [ruleDescription, setRuleDescription] = useState(defaultAutoDescription);
  const [deleteRuleKeys, setDeleteRuleKeys] = useState<string[]>([]);
  const [applying, setApplying] = useState(false);
  const [applyMessage, setApplyMessage] = useState("");

  const parsedPort = useMemo(() => {
    const num = Number(portText.trim());
    return Number.isInteger(num) && num >= 1 && num <= 65535 ? num : 22;
  }, [portText]);

  const runProbe = useCallback(async (hostToProbe: string, portToProbe: number) => {
    const host = hostToProbe.trim();
    if (!host) {
      setProbeStatus("unreachable");
      setLatencyMs(null);
      setProbeError("该服务器没有可检测的公网 IP，请先手动填写目标地址。");
      return;
    }
    if (!runningInTauri) {
      setProbeStatus("unreachable");
      setLatencyMs(null);
      setProbeError("浏览器预览模式无法执行原生 TCP 端口探测，已展示安全组放行与清理交互供调试。");
      return;
    }
    setProbeStatus("checking");
    setProbeError("");
    try {
      const result = await serversClient.probeTcpPort(host, portToProbe, 2500);
      if (result.reachable) {
        setProbeStatus("reachable");
        setLatencyMs(result.latencyMs ?? null);
        setProbeError("");
      } else {
        setProbeStatus("unreachable");
        setLatencyMs(null);
        setProbeError(result.error || `端口 ${portToProbe} 不可达`);
      }
    } catch (error) {
      setProbeStatus("unreachable");
      setLatencyMs(null);
      setProbeError(platformErrorMessage(error));
    }
  }, []);

  useEffect(() => {
    void runProbe(initialHost, defaultPort);
  }, [initialHost, defaultPort, runProbe]);

  const loadEgress = useCallback(async () => {
    setEgressLoading(true);
    try {
      const report = await ipLocationClient.probeEgress();
      const valid = (report.results || []).filter((item) => item.ok && item.ip?.trim());
      const domestic = valid.filter((item) => item.region === "domestic");
      const ordered = [...domestic, ...valid.filter((item) => item.region !== "domestic")];
      const ipv4 = ordered.find((item) => item.ip && !item.ip.includes(":"))?.ip?.trim() || "";
      if (ipv4) setEgressIp(ipv4);
    } catch {
      // 忽略出口 IP 探测失败，保留手动/已有值
    } finally {
      setEgressLoading(false);
    }
  }, []);

  const loadSecuritySnapshot = useCallback(
    async (groupId?: string) => {
      if (!adapter) {
        setSnapshot(null);
        return;
      }
      setSgLoading(true);
      setSgError("");
      try {
        const next = await adapter.load(groupId);
        setSnapshot(next);
      } catch (error) {
        setSgError(platformErrorMessage(error));
      } finally {
        setSgLoading(false);
      }
    },
    [adapter],
  );

  useEffect(() => {
    if (probeStatus !== "unreachable") return;
    if (!egressIp) void loadEgress();
    if (adapter) void loadSecuritySnapshot();
  }, [probeStatus, adapter, egressIp, loadEgress, loadSecuritySnapshot]);

  const matchingPortRules = useMemo(() => {
    if (!snapshot) return [];
    return snapshot.rules.filter(
      (rule) =>
        rule.direction === "ingress" &&
        rule.policy === "accept" &&
        (rule.protocol === "tcp" || rule.protocol === "all") &&
        portRangeMatches(rule.ports, parsedPort),
    );
  }, [snapshot, parsedPort]);

  const currentCidr = useMemo(() => (egressIp ? `${egressIp}/32` : ""), [egressIp]);
  const currentIpAlreadyAllowed = useMemo(() => {
    if (!currentCidr) return false;
    return matchingPortRules.some((rule) => normalizeCidr(rule.source) === currentCidr);
  }, [matchingPortRules, currentCidr]);

  useEffect(() => {
    if (!matchingPortRules.length) {
      setDeleteRuleKeys([]);
      return;
    }
    const autoKeys = matchingPortRules
      .filter((rule) => {
        if (rule.readOnly) return false;
        const source = normalizeCidr(rule.source);
        if (!source || isWildcardSource(source)) return false;
        if (currentCidr && source === currentCidr) return false;
        return isSingleHostCidr(rule.source) && rule.description.toLowerCase().includes(AUTO_RULE_PREFIX.toLowerCase());
      })
      .map((rule) => rule.key);
    setDeleteRuleKeys(autoKeys);
    setAllowCurrentIp(!currentIpAlreadyAllowed);
  }, [matchingPortRules, currentCidr, currentIpAlreadyAllowed]);

  async function applySecurityChangesAndReprobe() {
    if (!adapter || !snapshot) return;
    const rulesToDelete = matchingPortRules.filter((rule) => deleteRuleKeys.includes(rule.key) && !rule.readOnly);
    const shouldAdd = allowCurrentIp && Boolean(currentCidr) && !currentIpAlreadyAllowed;
    if (!shouldAdd && rulesToDelete.length === 0) {
      onNotice("请先勾选需要放行的当前 IP 或需要清理的旧 IP 规则");
      return;
    }
    setApplying(true);
    setSgError("");
    setApplyMessage("");
    try {
      if (shouldAdd) {
        setApplyMessage(`正在放行当前本机 IP (${currentCidr})…`);
        await adapter.create(
          {
            protocol: "tcp",
            ports: String(parsedPort),
            source: currentCidr,
            description: ruleDescription.trim() || defaultAutoDescription(),
            policy: "accept",
            priority: 1,
          },
          snapshot,
        );
      }
      if (rulesToDelete.length > 0) {
        setApplyMessage(`正在清理 ${rulesToDelete.length} 条旧 IP 规则…`);
        for (const rule of rulesToDelete) {
          await adapter.remove(rule, snapshot);
        }
      }
      onNotice(
        `安全组已更新${shouldAdd ? `（已放行 ${currentCidr}）` : ""}${rulesToDelete.length ? `，并清理 ${rulesToDelete.length} 条旧规则` : ""}`,
      );
      setApplyMessage("规则已下发，正在等待生效并复测端口…");
      await new Promise((resolve) => window.setTimeout(resolve, 1200));
      await loadSecuritySnapshot(snapshot.selected);
      await runProbe(targetHost, parsedPort);
    } catch (error) {
      setSgError(platformErrorMessage(error));
    } finally {
      setApplying(false);
      setApplyMessage("");
    }
  }

  return (
    <SharedDialog
      title="SSH 连接前检测"
      eyebrow={`${account.account_name} · ${instanceName}`}
      className="ssh-preflight-dialog"
      onClose={onClose}
      closeDisabled={applying}
      footer={
        <div className="ssh-preflight-footer">
          <button
            type="button"
            className="secondary"
            disabled={applying || probeStatus === "checking"}
            onClick={() => void runProbe(targetHost, parsedPort)}
          >
            <RefreshCw size={13} className={probeStatus === "checking" ? "ssh-preflight-spin" : undefined} />
            复测端口
          </button>
          <div className="ssh-preflight-footer-actions">
            <button type="button" className="secondary" disabled={applying} onClick={onClose}>
              取消
            </button>
            {probeStatus !== "reachable" && (
              <button
                type="button"
                className="secondary"
                disabled={applying || !targetHost.trim()}
                onClick={() => onProceedConnect(targetHost.trim(), parsedPort)}
              >
                仍尝试连接
              </button>
            )}
            <button
              type="button"
              className="primary"
              disabled={applying || !targetHost.trim() || probeStatus === "checking"}
              onClick={() => onProceedConnect(targetHost.trim(), parsedPort)}
            >
              <Terminal size={14} />
              {probeStatus === "reachable" ? "立即连接 SSH" : "跳过检测并连接"}
            </button>
          </div>
        </div>
      }
    >
      <div className="ssh-preflight-body">
        <div
          className={`ssh-preflight-banner ${
            probeStatus === "checking"
              ? "is-checking"
              : probeStatus === "reachable"
                ? "is-reachable"
                : "is-unreachable"
          }`}
        >
          <div className="ssh-preflight-banner-main">
            {probeStatus === "checking" ? (
              <Loader2 size={17} className="ssh-preflight-banner-icon ssh-preflight-spin" />
            ) : probeStatus === "reachable" ? (
              <CheckCircle2 size={17} className="ssh-preflight-banner-icon" />
            ) : (
              <AlertTriangle size={17} className="ssh-preflight-banner-icon" />
            )}
            <div>
              <div className="ssh-preflight-banner-title">
                {probeStatus === "checking"
                  ? `正在探测 ${targetHost}:${parsedPort} …`
                  : probeStatus === "reachable"
                    ? `目标端口已通 · ${targetHost}:${parsedPort}${latencyMs != null ? `（延迟 ${latencyMs} ms）` : ""}`
                    : `端口 ${parsedPort} 暂不可达`}
              </div>
              <div className="ssh-preflight-banner-sub">
                {probeStatus === "checking"
                  ? "正在检查目标主机 TCP 连通性，请稍候。"
                  : probeStatus === "reachable"
                    ? "网络可达，可以安全发起 SSH 会话；如需测试其他端口，可修改下方端口号后复测。"
                    : probeError || "可能是云安全组未放行当前本机 IP，或服务器内部防火墙/SSH 服务未开启。"}
              </div>
            </div>
          </div>
        </div>

        <div className="ssh-preflight-target-row">
          <label className="ssh-preflight-field">
            <span>目标主机 / IP</span>
            <input
              value={targetHost}
              disabled={applying}
              onChange={(event) => setTargetHost(event.target.value)}
              placeholder="例如 118.145.130.170"
            />
          </label>
          <label className="ssh-preflight-field">
            <span>SSH 端口</span>
            <input
              type="number"
              min={1}
              max={65535}
              value={portText}
              disabled={applying}
              onChange={(event) => setPortText(event.target.value)}
            />
          </label>
          <button
            type="button"
            className="secondary ssh-preflight-reprobe-btn"
            disabled={applying || probeStatus === "checking" || !targetHost.trim()}
            onClick={() => void runProbe(targetHost, parsedPort)}
          >
            <RefreshCw size={13} className={probeStatus === "checking" ? "ssh-preflight-spin" : undefined} />
            重新检测
          </button>
        </div>

        <div className="ssh-preflight-summary">
          <div className="ssh-preflight-summary-item">
            <span>关联实例</span>
            <strong>{instanceName}</strong>
          </div>
          <div className="ssh-preflight-summary-item">
            <span>SSH 凭据状态</span>
            <strong>
              {linkedHost
                ? `已保存（${linkedHost.username || "root"}@${linkedHost.host}:${linkedHost.port}）`
                : "未保存凭据，下一步将打开 SSH 配置"}
            </strong>
          </div>
        </div>

        {probeStatus === "unreachable" && (
          <div className="ssh-preflight-sg-card">
            <div className="ssh-preflight-sg-header">
              <span className="ssh-preflight-sg-title">
                <Shield size={14} />
                安全组快速放行与旧 IP 清理
              </span>
              {adapter && (
                <button
                  type="button"
                  className="secondary"
                  disabled={sgLoading || applying}
                  onClick={() => void loadSecuritySnapshot(snapshot?.selected)}
                >
                  <RefreshCw size={12} className={sgLoading ? "ssh-preflight-spin" : undefined} />
                  刷新规则
                </button>
              )}
            </div>

            {!adapter ? (
              <div className="ssh-preflight-banner-sub">
                当前云厂商（{account.cloud_type}）暂未接入安全组自动放行接口，请登录云控制台检查端口 {parsedPort} 的入方向规则。
              </div>
            ) : (
              <>
                <div className="ssh-preflight-sg-grid">
                  <label className="ssh-preflight-field">
                    <span>执行账号（AK 配置）</span>
                    <select
                      aria-label="执行账号"
                      value={selectedAccount.id}
                      disabled={applying || sgLoading || sameProviderAccounts.length < 2}
                      onChange={(event) => {
                        setSelectedAccountId(Number(event.target.value));
                        setSnapshot(null);
                      }}
                    >
                      {sameProviderAccounts.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.account_name}
                          {item.id === account.id ? "（当前服务器账号）" : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="ssh-preflight-field">
                    <span>目标安全组 / 防火墙</span>
                    <select
                      aria-label="目标安全组"
                      value={snapshot?.selected || ""}
                      disabled={applying || sgLoading || !snapshot || snapshot.groups.length < 2}
                      onChange={(event) => void loadSecuritySnapshot(event.target.value)}
                    >
                      {snapshot?.groups.length ? (
                        snapshot.groups.map((group) => (
                          <option key={group.id} value={group.id}>
                            {group.name}（{group.id}）
                          </option>
                        ))
                      ) : (
                        <option value="">{sgLoading ? "正在读取安全组…" : "未读取到安全组"}</option>
                      )}
                    </select>
                  </label>
                </div>

                <div className="ssh-preflight-egress-box">
                  <label className="ssh-preflight-check-row">
                    <input
                      type="checkbox"
                      checked={allowCurrentIp && !currentIpAlreadyAllowed}
                      disabled={applying || !egressIp || currentIpAlreadyAllowed}
                      onChange={(event) => setAllowCurrentIp(event.target.checked)}
                    />
                    <span>
                      {currentIpAlreadyAllowed ? (
                        <>
                          当前本机 IP <code className="ssh-preflight-ip-code">{currentCidr}</code> 已在放行规则中
                        </>
                      ) : (
                        <>
                          放行当前本机 IP{" "}
                          <code className="ssh-preflight-ip-code">
                            {egressLoading ? "探测中…" : currentCidr || "未获取到公网 IP"}
                          </code>
                        </>
                      )}
                    </span>
                  </label>
                  <button
                    type="button"
                    className="secondary"
                    disabled={egressLoading || applying}
                    onClick={() => void loadEgress()}
                  >
                    <RefreshCw size={12} className={egressLoading ? "ssh-preflight-spin" : undefined} />
                    刷新 IP
                  </button>
                </div>

                {!currentIpAlreadyAllowed && (
                  <label className="ssh-preflight-field">
                    <span>新增规则备注（用于后续自动识别历史 IP）</span>
                    <input
                      value={ruleDescription}
                      disabled={applying}
                      onChange={(event) => setRuleDescription(event.target.value)}
                      placeholder={defaultAutoDescription()}
                    />
                  </label>
                )}

                <div className="ssh-preflight-rules-section">
                  <div className="ssh-preflight-rules-head">
                    <span>
                      安全组中命中端口 {parsedPort} 的现有入方向规则（勾选可随本次操作一并删除）
                    </span>
                    <span>已选清理 {deleteRuleKeys.length} 条</span>
                  </div>
                  <div className="ssh-preflight-rules-list">
                    {sgLoading ? (
                      <div className="ssh-preflight-banner-sub" style={{ padding: "8px 6px" }}>
                        正在拉取安全组入方向规则…
                      </div>
                    ) : matchingPortRules.length === 0 ? (
                      <div className="ssh-preflight-banner-sub" style={{ padding: "8px 6px" }}>
                        当前安全组暂无命中端口 {parsedPort} 的入方向放行规则。
                      </div>
                    ) : (
                      matchingPortRules.map((rule: SecurityRule) => {
                        const normalized = normalizeCidr(rule.source);
                        const wildcard = isWildcardSource(normalized);
                        const isCurrent = Boolean(currentCidr && normalized === currentCidr);
                        const isAutoTagged = rule.description
                          .toLowerCase()
                          .includes(AUTO_RULE_PREFIX.toLowerCase());
                        const checked = deleteRuleKeys.includes(rule.key);
                        const disabled = applying || rule.readOnly || isCurrent;
                        return (
                          <label
                            key={rule.key}
                            className={`ssh-preflight-rule-item${isAutoTagged ? " is-auto-tag" : ""}${isCurrent ? " is-current-ip" : ""}`}
                          >
                            <div className="ssh-preflight-rule-left">
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={disabled}
                                onChange={(event) => {
                                  setDeleteRuleKeys((current) =>
                                    event.target.checked
                                      ? [...current, rule.key]
                                      : current.filter((key) => key !== rule.key),
                                  );
                                }}
                              />
                              <div className="ssh-preflight-rule-meta">
                                <div className="ssh-preflight-rule-source">
                                  <code className="ssh-preflight-ip-code">
                                    {rule.source || rule.sourceGroup || "—"}
                                  </code>
                                  <span>
                                    {rule.protocol.toUpperCase()} / {rule.ports || "ALL"}
                                  </span>
                                  {isCurrent && (
                                    <span className="ssh-preflight-tag is-ok">当前本机</span>
                                  )}
                                  {!isCurrent && isAutoTagged && (
                                    <span className="ssh-preflight-tag is-warn">历史自动放行</span>
                                  )}
                                  {wildcard && (
                                    <span className="ssh-preflight-tag is-danger">全网规则·谨慎删除</span>
                                  )}
                                  {rule.readOnly && <span className="ssh-preflight-tag">只读</span>}
                                </div>
                                <div className="ssh-preflight-rule-desc">
                                  备注：{rule.description || "无"}
                                </div>
                              </div>
                            </div>
                          </label>
                        );
                      })
                    )}
                  </div>
                </div>

                {sgError && (
                  <p role="alert" className="ssh-preflight-error">
                    {sgError}
                  </p>
                )}
                {applyMessage && <div className="ssh-preflight-banner-sub">{applyMessage}</div>}

                <div style={{ display: "flex", justifyContent: "flex-end" }}>
                  <button
                    type="button"
                    className="primary"
                    disabled={
                      applying ||
                      sgLoading ||
                      !snapshot ||
                      ((!allowCurrentIp || !currentCidr || currentIpAlreadyAllowed) &&
                        deleteRuleKeys.length === 0)
                    }
                    onClick={() => void applySecurityChangesAndReprobe()}
                  >
                    {applying ? (
                      <Loader2 size={14} className="ssh-preflight-spin" />
                    ) : (
                      <Shield size={14} />
                    )}
                    {applying ? "正在执行安全组更新…" : "放行并清理所选，然后复测"}
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </SharedDialog>
  );
}
