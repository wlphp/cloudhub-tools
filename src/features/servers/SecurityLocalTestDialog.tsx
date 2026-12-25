import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Copy, Play, RotateCcw, Terminal } from "lucide-react";
import { platformErrorMessage, runningInTauri, runningOnPhone } from "../../platform/api";
import { serversClient } from "../../platform/clients";
import { SharedDialog } from "../../shared/SharedDialog";
import { firstAddress } from "../../shared/utils/display";

export interface SecurityTestTargetHost {
  name: string;
  publicIp?: string;
  privateIp?: string;
}

export interface SecurityTestRuleSummary {
  direction: string;
  policy: string;
  protocol: string;
  ports: string;
  source: string;
  description?: string;
}

interface ConsoleEntry {
  id: number;
  kind: "info" | "command";
  command?: string;
  stdout: string;
  stderr?: string;
  exitCode?: number;
  durationMs?: number;
  timedOut?: boolean;
}

const HELP_OUTPUT = [
  "支持的本地测试命令：",
  "  tcping <IP/域名> <端口> [-n 次数]          TCP 端口连通性与耗时测试（推荐）",
  "  Test-NetConnection <IP/域名> -Port <端口>  Windows 风格端口探测",
  "  nc -vz <IP/域名> <端口>                    Unix 风格端口探测",
  "  ping <IP/域名> [-n 次数]                   ICMP 连通性与延迟测试",
  "  curl -I <http(s)://URL>                    HTTP/HTTPS 响应头探测",
  "  tracert <IP/域名>                          路由追踪（最多 20 跳）",
  "  nslookup <域名>                            DNS 解析查询",
  "  clear / help                               清屏 / 查看帮助",
].join("\n");

export function extractSecurityGroupIdsFromEcsPayload(payload: Record<string, unknown>): string[] {
  const sgIds = new Set<string>();
  const addIds = (raw: unknown) => {
    if (typeof raw === "string" && raw.trim()) sgIds.add(raw.trim());
    else if (Array.isArray(raw)) {
      for (const item of raw) addIds(item);
    } else if (raw && typeof raw === "object") {
      const nested = (raw as Record<string, unknown>).SecurityGroupId;
      if (nested !== undefined) addIds(nested);
    }
  };
  addIds(payload.SecurityGroupIds);
  const rawNetIfs = Array.isArray(payload.NetworkInterfaces)
    ? payload.NetworkInterfaces
    : (payload.NetworkInterfaces as Record<string, unknown> | undefined)?.NetworkInterface;
  const netIfList = Array.isArray(rawNetIfs) ? rawNetIfs : rawNetIfs && typeof rawNetIfs === "object" ? [rawNetIfs] : [];
  for (const iface of netIfList) {
    if (iface && typeof iface === "object") {
      addIds((iface as Record<string, unknown>).SecurityGroupIds);
    }
  }
  const secGroupList = Array.isArray(payload.secGroupList) ? payload.secGroupList : [];
  for (const entry of secGroupList) {
    if (entry && typeof entry === "object") {
      addIds((entry as Record<string, unknown>).securityGroupID);
    }
  }
  const nics = Array.isArray(payload.networkCardList) ? payload.networkCardList : [];
  for (const nic of nics) {
    if (nic && typeof nic === "object") {
      addIds((nic as Record<string, unknown>).securityGroup);
    }
  }
  return Array.from(sgIds);
}

export function buildTargetHostFromPayload(
  payload: Record<string, unknown>,
  fallbackName = "当前主机",
): SecurityTestTargetHost | null {
  const name = String(
    payload.DisplayName ||
      payload.displayName ||
      payload.InstanceName ||
      payload.instanceName ||
      payload.name ||
      payload.InstanceId ||
      fallbackName,
  ).trim();
  const publicIp = firstAddress(
    payload.PublicIpAddress ??
      payload.PublicAddresses ??
      payload.InternetIp ??
      payload.PublicIp ??
      payload.FloatingIP ??
      payload.publicIP ??
      payload.MainIp,
  );
  const privateIp = firstAddress(
    payload.PrivateIpAddress ??
      payload.PrivateAddresses ??
      payload.PrivateIP ??
      payload.FixedIP ??
      payload.InternalIp,
  );
  if (!publicIp && !privateIp) return null;
  return {
    name: name || fallbackName,
    ...(publicIp ? { publicIp } : {}),
    ...(privateIp ? { privateIp } : {}),
  };
}

function defaultPortForRule(rule: SecurityTestRuleSummary): string {
  const proto = rule.protocol.toLowerCase();
  if (["icmp", "icmpv6", "gre"].includes(proto)) return "";
  const raw = String(rule.ports || "").trim();
  if (!raw || raw === "-1/-1" || raw.toLowerCase() === "all") {
    return proto === "tcp" ? "80" : "";
  }
  const first = raw.split(/[/-]/)[0]?.trim() || "";
  const num = Number(first);
  if (Number.isInteger(num) && num >= 1 && num <= 65535) {
    return String(num);
  }
  return "";
}

function formatRulePortLabel(ports: string): string {
  const raw = String(ports || "").trim();
  if (!raw || raw === "-1/-1" || raw.toLowerCase() === "all") return "ALL";
  const parts = raw.split("/");
  if (parts.length === 2 && parts[0] === parts[1]) return parts[0];
  return raw.replace("/", "-");
}

function buildPresetCommand(
  kind: "tcping" | "tnc" | "ping" | "curl" | "tracert",
  host: string,
  port: string,
): string {
  const target = host.trim() || "<目标IP>";
  const normalizedPort = port.trim();
  switch (kind) {
    case "tcping":
      return `tcping ${target} ${normalizedPort || "80"}`;
    case "tnc":
      return `Test-NetConnection ${target} -Port ${normalizedPort || "80"}`;
    case "ping":
      return `ping ${target}`;
    case "curl": {
      if (normalizedPort === "443" || normalizedPort === "8443") {
        const suffix = normalizedPort === "443" ? "" : `:${normalizedPort}`;
        return `curl -I https://${target}${suffix}`;
      }
      const suffix = !normalizedPort || normalizedPort === "80" ? "" : `:${normalizedPort}`;
      return `curl -I http://${target}${suffix}`;
    }
    case "tracert":
      return `tracert ${target}`;
  }
}

export function SecurityLocalTestDialog({
  rule,
  groupName,
  targetHosts = [],
  onClose,
  onNotice,
}: {
  rule: SecurityTestRuleSummary;
  groupName?: string;
  targetHosts?: SecurityTestTargetHost[];
  onClose: () => void;
  onNotice: (message: string) => void;
}) {
  const hostOptions = useMemo(() => {
    const options: { id: string; label: string; ip: string }[] = [];
    const seen = new Set<string>();
    for (const host of targetHosts) {
      if (host.publicIp && !seen.has(host.publicIp)) {
        seen.add(host.publicIp);
        options.push({
          id: `${host.name}:pub:${host.publicIp}`,
          label: `${host.name} · ${host.publicIp}（公网）`,
          ip: host.publicIp,
        });
      }
      if (host.privateIp && !seen.has(host.privateIp)) {
        seen.add(host.privateIp);
        options.push({
          id: `${host.name}:priv:${host.privateIp}`,
          label: `${host.name} · ${host.privateIp}（私网）`,
          ip: host.privateIp,
        });
      }
    }
    return options;
  }, [targetHosts]);

  const initialIp = hostOptions[0]?.ip || "";
  const initialPort = useMemo(() => defaultPortForRule(rule), [rule]);
  const initialPresetKind: "tcping" | "ping" =
    initialPort && !["icmp", "icmpv6", "udp"].includes(rule.protocol.toLowerCase())
      ? "tcping"
      : "ping";

  const [targetIp, setTargetIp] = useState(initialIp);
  const [targetPort, setTargetPort] = useState(initialPort);
  const [commandInput, setCommandInput] = useState(() =>
    initialIp ? buildPresetCommand(initialPresetKind, initialIp, initialPort) : "",
  );
  const [running, setRunning] = useState(false);
  const [entries, setEntries] = useState<ConsoleEntry[]>(() => [
    {
      id: 1,
      kind: "info",
      stdout: initialIp
        ? `已关联目标 ${initialIp}${initialPort ? `，默认按规则端口 ${initialPort} 初始化测试命令` : ""}。输入 help 查看可用命令。`
        : "未检测到当前安全组关联主机的可用 IP，请在上方输入目标 IP 或域名后执行测试命令（输入 help 查看可用命令）。",
    },
  ]);
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);

  const nextIdRef = useRef(2);
  const autoRanRef = useRef(false);
  const viewportRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const targetIpInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (viewportRef.current) {
      viewportRef.current.scrollTop = viewportRef.current.scrollHeight;
    }
  }, [entries, running]);

  const executeCommand = useCallback(
    async (rawCommand: string) => {
      const trimmed = rawCommand.trim();
      if (!trimmed || running) return;

      const lower = trimmed.toLowerCase();
      if (lower === "clear" || lower === "cls") {
        setEntries([]);
        setCommandInput("");
        setHistoryIndex(-1);
        return;
      }

      if (lower === "help" || lower === "?") {
        setEntries((current) => [
          ...current,
          {
            id: nextIdRef.current++,
            kind: "command",
            command: trimmed,
            stdout: HELP_OUTPUT,
            exitCode: 0,
            durationMs: 0,
          },
        ]);
        setHistory((current) => [...current, trimmed]);
        setHistoryIndex(-1);
        setCommandInput("");
        return;
      }

      setRunning(true);
      setHistory((current) =>
        current[current.length - 1] === trimmed ? current : [...current, trimmed],
      );
      setHistoryIndex(-1);

      try {
        if (runningOnPhone) {
          const tcpMatch =
            trimmed.match(/^(?:tcping|nc(?:\s+-[vz]+)?)\s+(\S+)\s+(\d+)(?:\s+-n\s+(\d+))?$/i) ||
            trimmed.match(/^Test-NetConnection\s+(\S+)\s+-Port\s+(\d+)$/i);
          if (!tcpMatch) {
            throw new Error("手机端原生支持 TCP 端口探测（tcping / nc / Test-NetConnection），ping / tracert / curl 等系统命令需在桌面客户端执行。");
          }
          const probeHost = tcpMatch[1];
          const probePort = Number(tcpMatch[2]);
          const count = Math.min(Math.max(Number(tcpMatch[3] || 3), 1), 10);
          if (!Number.isInteger(probePort) || probePort < 1 || probePort > 65535) {
            throw new Error(`无效端口号：${tcpMatch[2]}`);
          }
          const lines: string[] = [`正在对 ${probeHost}:${probePort} 执行 ${count} 次原生 TCP 连通测试…`];
          let okCount = 0;
          const startedAt = Date.now();
          for (let i = 1; i <= count; i++) {
            const probe = await serversClient.probeTcpPort(probeHost, probePort, 2500);
            if (probe.reachable) {
              okCount++;
              lines.push(`#${i} 连接成功 → ${probe.resolvedIp || probeHost}:${probePort} · 耗时 ${probe.latencyMs ?? 0} ms`);
            } else {
              lines.push(`#${i} 连接失败 → ${probe.resolvedIp || probeHost}:${probePort} · ${probe.error || "连接超时或被拒绝"}`);
            }
          }
          const durationMs = Date.now() - startedAt;
          lines.push(`完成：成功 ${okCount}/${count} 次`);
          setEntries((current) => [
            ...current,
            {
              id: nextIdRef.current++,
              kind: "command",
              command: trimmed,
              stdout: lines.join("\n"),
              exitCode: okCount > 0 ? 0 : 1,
              durationMs,
            },
          ]);
          return;
        }
        const result = await serversClient.runSecurityLocalTest(trimmed);
        setEntries((current) => [
          ...current,
          {
            id: nextIdRef.current++,
            kind: "command",
            command: result.command || trimmed,
            stdout: result.stdout,
            stderr: result.stderr,
            exitCode: result.exitCode,
            durationMs: result.durationMs,
            timedOut: result.timedOut,
          },
        ]);
      } catch (reason) {
        const message = runningInTauri
          ? platformErrorMessage(reason, "命令执行失败")
          : "当前为浏览器预览环境，无法调用本机系统命令或发起原生 TCP 探测；请在桌面客户端中打开后执行。";
        setEntries((current) => [
          ...current,
          {
            id: nextIdRef.current++,
            kind: "command",
            command: trimmed,
            stdout: "",
            stderr: message,
            exitCode: 1,
          },
        ]);
      } finally {
        setRunning(false);
        setCommandInput("");
        window.setTimeout(() => inputRef.current?.focus(), 0);
      }
    },
    [running],
  );

  useEffect(() => {
    if (autoRanRef.current) return;
    autoRanRef.current = true;
    if (initialIp) {
      const cmd = buildPresetCommand(initialPresetKind, initialIp, initialPort);
      void executeCommand(cmd);
    } else {
      window.setTimeout(() => targetIpInputRef.current?.focus(), 0);
    }
  }, [executeCommand, initialIp, initialPort, initialPresetKind]);

  const applyPreset = (kind: "tcping" | "tnc" | "ping" | "curl" | "tracert") => {
    const cmd = buildPresetCommand(kind, targetIp, targetPort);
    setCommandInput(cmd);
    window.setTimeout(() => inputRef.current?.focus(), 0);
  };

  const handleTargetChange = (nextIp: string, nextPort = targetPort) => {
    setTargetIp(nextIp);
    setTargetPort(nextPort);
    if (nextIp.trim()) {
      const preferredKind: "tcping" | "ping" =
        nextPort.trim() && !["icmp", "icmpv6", "udp"].includes(rule.protocol.toLowerCase())
          ? "tcping"
          : "ping";
      setCommandInput(buildPresetCommand(preferredKind, nextIp, nextPort));
    }
  };

  const copyTranscript = async () => {
    const text = entries
      .map((entry) => {
        if (entry.kind === "info") return entry.stdout;
        const parts = [`$ ${entry.command || ""}`];
        if (entry.stdout) parts.push(entry.stdout);
        if (entry.stderr) parts.push(entry.stderr);
        return parts.join("\n");
      })
      .join("\n\n");
    if (!text.trim()) {
      onNotice("暂无可复制的输出内容");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      onNotice("已复制命令行测试记录");
    } catch {
      onNotice("复制失败，请手动选中复制");
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void executeCommand(commandInput);
  };

  return (
    <SharedDialog
      sizeStorageKey="security-local-test"
      title="本地测试"
      eyebrow={groupName ? `安全组 · ${groupName}` : "安全组本地网络测试"}
      className="security-local-test-dialog"
      onClose={onClose}
      closeDisabled={running}
      footer={
        <>
          <span className="security-manager-total">
            规则：{rule.direction === "ingress" ? "入方向" : "出方向"} ·{" "}
            {rule.policy === "accept" ? "允许" : "拒绝"} · {rule.protocol.toUpperCase()}{" "}
            {formatRulePortLabel(rule.ports)} · {rule.source || "—"}
          </span>
          <button type="button" className="secondary" onClick={onClose} disabled={running}>
            关闭
          </button>
        </>
      }
    >
      <div className="security-local-test-body">
        <div className="security-local-test-targets">
          {hostOptions.length > 0 && (
            <label className="security-local-test-field">
              <span>关联主机</span>
              <select
                aria-label="选择关联主机"
                value={hostOptions.some((item) => item.ip === targetIp) ? targetIp : ""}
                disabled={running}
                onChange={(event) => {
                  if (event.target.value) handleTargetChange(event.target.value);
                }}
              >
                {!hostOptions.some((item) => item.ip === targetIp) && (
                  <option value="">自定义目标</option>
                )}
                {hostOptions.map((option) => (
                  <option key={option.id} value={option.ip}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="security-local-test-field is-ip">
            <span>目标 IP / 域名</span>
            <input
              ref={targetIpInputRef}
              aria-label="测试目标主机"
              value={targetIp}
              disabled={running}
              placeholder="例如：27.187.77.233 或 example.com"
              onChange={(event) => handleTargetChange(event.target.value, targetPort)}
            />
          </label>
          <label className="security-local-test-field is-port">
            <span>测试端口</span>
            <input
              aria-label="测试端口"
              value={targetPort}
              disabled={running}
              placeholder="例如：80"
              onChange={(event) => handleTargetChange(targetIp, event.target.value)}
            />
          </label>
        </div>

        <div className="security-local-test-presets">
          <span>快捷命令：</span>
          <button type="button" disabled={running} onClick={() => applyPreset("tcping")}>
            端口连通 (tcping)
          </button>
          <button type="button" disabled={running} onClick={() => applyPreset("tnc")}>
            Test-NetConnection
          </button>
          <button type="button" disabled={running} onClick={() => applyPreset("ping")}>
            Ping 探测
          </button>
          <button type="button" disabled={running} onClick={() => applyPreset("curl")}>
            HTTP 头探测 (curl)
          </button>
          <button type="button" disabled={running} onClick={() => applyPreset("tracert")}>
            路由追踪
          </button>
          <button type="button" disabled={running} onClick={() => void executeCommand("help")}>
            帮助 (help)
          </button>
        </div>

        <div className="security-console-box">
          <div className="security-console-topbar">
            <span>
              <Terminal size={13} aria-hidden="true" />
              本地测试控制台
            </span>
            <div className="security-console-topbar-actions">
              <button
                type="button"
                title="复制全部控制台输出"
                onClick={() => void copyTranscript()}
              >
                <Copy size={12} aria-hidden="true" />
                复制
              </button>
              <button
                type="button"
                disabled={running}
                title="清空屏幕输出"
                onClick={() => setEntries([])}
              >
                <RotateCcw size={12} aria-hidden="true" />
                清屏
              </button>
            </div>
          </div>

          <div
            ref={viewportRef}
            className="security-console-output"
            role="log"
            aria-label="本地测试命令行输出"
            onClick={() => {
              const selection = window.getSelection()?.toString();
              if (!selection) inputRef.current?.focus();
            }}
          >
            {entries.length === 0 ? (
              <div className="security-console-muted">
                屏幕已清空。输入测试命令（例如 tcping {targetIp || "1.2.3.4"}{" "}
                {targetPort || "80"}）后按回车执行。
              </div>
            ) : (
              entries.map((entry) => (
                <div key={entry.id} className="security-console-entry">
                  {entry.kind === "info" ? (
                    <div className="security-console-info">{entry.stdout}</div>
                  ) : (
                    <>
                      <div className="security-console-cmd">
                        <span className="security-console-prompt">$</span>
                        <span>{entry.command}</span>
                      </div>
                      {entry.stdout && (
                        <pre className="security-console-stdout">{entry.stdout}</pre>
                      )}
                      {entry.stderr && (
                        <pre className="security-console-stderr">{entry.stderr}</pre>
                      )}
                      <div
                        className={`security-console-meta ${
                          entry.exitCode === 0 ? "is-ok" : "is-fail"
                        }`}
                      >
                        {entry.timedOut
                          ? "执行超时已终止"
                          : entry.exitCode === 0
                            ? "执行完成 · 退出码 0"
                            : `执行失败 · 退出码 ${entry.exitCode ?? 1}`}
                        {typeof entry.durationMs === "number" ? ` · ${entry.durationMs} ms` : ""}
                      </div>
                    </>
                  )}
                </div>
              ))
            )}
            {running && <div className="security-console-running">正在执行命令，请稍候…</div>}
          </div>

          <form className="security-console-prompt-row" onSubmit={handleSubmit}>
            <span className="security-console-prompt" aria-hidden="true">
              &gt;
            </span>
            <input
              ref={inputRef}
              aria-label="输入本地测试命令"
              value={commandInput}
              disabled={running}
              autoComplete="off"
              spellCheck={false}
              placeholder="输入命令后按回车执行，例如：tcping 1.2.3.4 80 或 ping 1.2.3.4"
              onChange={(event) => setCommandInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "ArrowUp" && history.length > 0) {
                  event.preventDefault();
                  const nextIndex =
                    historyIndex === -1 ? history.length - 1 : Math.max(0, historyIndex - 1);
                  setHistoryIndex(nextIndex);
                  setCommandInput(history[nextIndex] || "");
                } else if (event.key === "ArrowDown" && history.length > 0) {
                  event.preventDefault();
                  if (historyIndex === -1) return;
                  if (historyIndex >= history.length - 1) {
                    setHistoryIndex(-1);
                    setCommandInput("");
                  } else {
                    const nextIndex = historyIndex + 1;
                    setHistoryIndex(nextIndex);
                    setCommandInput(history[nextIndex] || "");
                  }
                } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "l") {
                  event.preventDefault();
                  setEntries([]);
                }
              }}
            />
            <button
              type="submit"
              className="security-console-run-btn"
              disabled={running || !commandInput.trim()}
            >
              <Play size={12} aria-hidden="true" />
              {running ? "执行中…" : "执行"}
            </button>
          </form>
        </div>
      </div>
    </SharedDialog>
  );
}
