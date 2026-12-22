import { cloudProvider } from "../cloud/catalog";
import { createAssetSecurityAdapter } from "../servers/securityAdapter";
import type { SecurityAdapter, SecurityRule } from "../servers/SecurityGroupManager";
import type { Account, LocalAsset } from "../../shared/types";
import { extractAddresses } from "../../shared/utils/display";

export interface MatchedCloudServer {
  key: string;
  account: Account;
  asset: LocalAsset;
  providerLabel: string;
  instanceName: string;
  regionId: string;
  instanceId: string;
  matchedIp: string;
  isPrivateMatch: boolean;
  adapter: SecurityAdapter | null;
}

export type PortSecurityStatusKind = "allowed" | "restricted" | "denied" | "conflict" | "blocked";

export interface PortSecurityRuleSummary {
  key: string;
  policy: "accept" | "drop";
  protocol: string;
  ports: string;
  source: string;
  description: string;
}

export interface PortSecurityStatus {
  kind: PortSecurityStatusKind;
  acceptRules: SecurityRule[];
  dropRules: SecurityRule[];
  ruleSummaries: PortSecurityRuleSummary[];
  sources: string[];
  summary: string;
  detail: string;
}

const COMMON_PORT_SERVICES: Record<number, string> = {
  21: "FTP",
  22: "SSH",
  23: "Telnet",
  25: "SMTP",
  53: "DNS",
  69: "TFTP",
  80: "HTTP",
  110: "POP3",
  143: "IMAP",
  443: "HTTPS",
  445: "SMB",
  465: "SMTPS",
  587: "SMTP",
  888: "phpMyAdmin",
  993: "IMAPS",
  995: "POP3S",
  1080: "SOCKS",
  1158: "Oracle EM",
  1433: "SQL Server",
  1521: "Oracle",
  2100: "Oracle XDB",
  3128: "HTTP 代理",
  3306: "MySQL",
  3389: "RDP",
  5432: "PostgreSQL",
  6379: "Redis",
  7001: "WebLogic",
  8000: "HTTP 应用",
  8080: "HTTP 备用",
  8081: "HTTP 备用",
  8443: "HTTPS 备用",
  8888: "宝塔面板",
  9000: "应用服务",
  9080: "Web 服务",
  9090: "管理后台",
  9200: "Elasticsearch",
  11211: "Memcached",
  27017: "MongoDB",
};

export function commonPortService(port: number): string {
  return COMMON_PORT_SERVICES[port] ?? "";
}

const SENSITIVE_PORTS = new Set([22, 23, 135, 139, 445, 1433, 1521, 3306, 3389, 5432, 6379, 8888, 9200, 11211, 27017]);

export function isSensitivePort(port: number): boolean {
  return SENSITIVE_PORTS.has(port);
}

export function isValidIpv4(ip: string): boolean {
  const parts = ip.trim().split(".");
  return parts.length === 4 && parts.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

export function isValidIpv6(ip: string): boolean {
  const trimmed = ip.trim();
  if (!trimmed.includes(":")) return false;
  try {
    new URL(`http://[${trimmed}]`);
    return true;
  } catch {
    return false;
  }
}

export function isIpAddress(value: string): boolean {
  const trimmed = value.trim().replace(/^\[|\]$/g, "");
  return isValidIpv4(trimmed) || isValidIpv6(trimmed);
}

export function normalizeIp(value: string): string {
  return value.trim().replace(/^\[|\]$/g, "").toLowerCase();
}

export function isWildcardCidr(source: string): boolean {
  const trimmed = source.trim().toLowerCase();
  return trimmed === "0.0.0.0/0" || trimmed === "::/0" || trimmed === "all";
}

export function portMatchesRuleRange(rulePorts: string, targetPort: number): boolean {
  const raw = String(rulePorts || "").trim().toLowerCase();
  if (!raw || raw === "all" || raw === "*" || raw === "-1" || raw === "-1/-1") return true;
  const segments = raw.split(/[,，]/).map(item => item.trim()).filter(Boolean);
  for (const segment of segments) {
    if (segment === "all" || segment === "*" || segment === "-1" || segment === "-1/-1") return true;
    const parts = segment.split(/[/-]/).map(item => Number(item.trim()));
    if (parts.length === 1 && Number.isInteger(parts[0])) {
      if (parts[0] === targetPort || parts[0] === -1) return true;
      continue;
    }
    if (parts.length >= 2 && Number.isInteger(parts[0]) && Number.isInteger(parts[1])) {
      const start = Math.min(parts[0], parts[1]);
      const end = Math.max(parts[0], parts[1]);
      if (targetPort >= start && targetPort <= end) return true;
    }
  }
  return false;
}

function toRuleSummary(rule: SecurityRule): PortSecurityRuleSummary {
  const portsText = !rule.ports || rule.ports === "-1/-1" || rule.ports.toLowerCase() === "all"
    ? "ALL"
    : rule.ports.split("/").every((part, _, arr) => part === arr[0])
      ? rule.ports.split("/")[0]
      : rule.ports.replace("/", "-");
  return {
    key: rule.key,
    policy: rule.policy === "accept" ? "accept" : "drop",
    protocol: (rule.protocol || "all").toUpperCase(),
    ports: portsText,
    source: (rule.source || rule.sourceGroup || "-").trim(),
    description: (rule.description || "").trim(),
  };
}

function formatRuleSummaryLine(rule: SecurityRule): string {
  const summary = toRuleSummary(rule);
  const policyText = summary.policy === "accept" ? "允许" : "拒绝";
  const descText = summary.description ? ` (${summary.description})` : "";
  return `${policyText} ${summary.protocol} ${summary.ports} ← ${summary.source}${descText}`;
}

export function evaluatePortSecurity(
  rules: SecurityRule[],
  port: number,
  options: { hasPriority?: boolean } = {},
): PortSecurityStatus {
  const matching = rules.filter(
    rule =>
      rule.direction === "ingress" &&
      (rule.protocol === "tcp" || rule.protocol === "all") &&
      portMatchesRuleRange(rule.ports, port),
  );
  const acceptRules = matching.filter(rule => rule.policy === "accept");
  const dropRules = matching.filter(rule => rule.policy !== "accept");
  const ruleSummaries = [...acceptRules, ...dropRules].map(toRuleSummary);

  if (acceptRules.length === 0) {
    if (dropRules.length > 0) {
      return {
        kind: "denied",
        acceptRules,
        dropRules,
        ruleSummaries,
        sources: [],
        summary: "安全组拒绝",
        detail: dropRules.map(formatRuleSummaryLine).join("\n"),
      };
    }
    return {
      kind: "blocked",
      acceptRules: [],
      dropRules: [],
      ruleSummaries: [],
      sources: [],
      summary: "未放行",
      detail: `当前安全组没有命中 TCP ${port} 的入方向放行规则`,
    };
  }

  const sources = Array.from(
    new Set(acceptRules.map(rule => (rule.source || rule.sourceGroup || "").trim()).filter(Boolean)),
  );
  const wildcardAccept = acceptRules.some(rule => isWildcardCidr(rule.source));
  const detailLines = [
    ...acceptRules.map(formatRuleSummaryLine),
    ...dropRules.map(formatRuleSummaryLine),
  ].join("\n");

  if (options.hasPriority && dropRules.length > 0) {
    const minAcceptPriority = Math.min(...acceptRules.map(rule => rule.priority || 1));
    const overridingWildcardDrop = dropRules.some(
      rule => isWildcardCidr(rule.source) && (rule.priority || 1) <= minAcceptPriority,
    );
    if (overridingWildcardDrop) {
      return {
        kind: "conflict",
        acceptRules,
        dropRules,
        ruleSummaries,
        sources,
        summary: "存在优先拒绝",
        detail: detailLines,
      };
    }
  }

  if (wildcardAccept) {
    return {
      kind: "allowed",
      acceptRules,
      dropRules,
      ruleSummaries,
      sources,
      summary: "已放行",
      detail: detailLines,
    };
  }

  return {
    kind: "restricted",
    acceptRules,
    dropRules,
    ruleSummaries,
    sources,
    summary: sources.length === 1 ? "限定放行" : `限定放行 (${sources.length})`,
    detail: detailLines,
  };
}

function collectPayloadIps(payload: Record<string, unknown>, fields: readonly string[]): string[] {
  const result = new Set<string>();
  for (const field of fields) {
    for (const candidate of extractAddresses(payload[field])) {
      const normalized = normalizeIp(candidate);
      if (isIpAddress(normalized)) result.add(normalized);
    }
  }
  return [...result];
}

const PUBLIC_IP_FIELDS = [
  "PublicIpAddress",
  "PublicAddresses",
  "PublicIp",
  "InternetIp",
  "EipAddress",
  "FloatingIP",
  "publicIP",
  "MainIp",
] as const;

const PRIVATE_IP_FIELDS = [
  "PrivateIpAddress",
  "PrivateAddresses",
  "PrivateIP",
  "FixedIP",
  "InternalIp",
  "InnerIpAddress",
] as const;

export function matchCloudServersByIps(
  rawIps: string[],
  accounts: Account[],
  assets: LocalAsset[],
): MatchedCloudServer[] {
  const targetIps = Array.from(new Set(rawIps.map(normalizeIp).filter(isIpAddress)));
  if (targetIps.length === 0 || assets.length === 0 || accounts.length === 0) return [];
  const accountMap = new Map<number, Account>(accounts.map(account => [account.id, account]));
  const matches: MatchedCloudServer[] = [];
  const seen = new Set<string>();

  for (const asset of assets) {
    if (asset.resource_type !== "ecs" && asset.resource_type !== "swas") continue;
    const account = accountMap.get(asset.account_id);
    if (!account) continue;
    const payload = asset.payload || {};
    const publicIps = collectPayloadIps(payload, PUBLIC_IP_FIELDS);
    const matchedPublic = targetIps.find(ip => publicIps.includes(ip));
    let matchedIp = matchedPublic ?? "";
    let isPrivateMatch = false;
    if (!matchedIp) {
      const privateIps = collectPayloadIps(payload, PRIVATE_IP_FIELDS);
      const matchedPrivate = targetIps.find(ip => privateIps.includes(ip));
      if (matchedPrivate) {
        matchedIp = matchedPrivate;
        isPrivateMatch = true;
      }
    }
    if (!matchedIp) continue;
    const key = `${asset.account_id}:${asset.resource_type}:${asset.asset_key}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const regionId = String(asset.region_id || payload._region_id || payload.RegionId || account.region_id || "");
    const instanceId = String(payload.InstanceId || asset.asset_key || "");
    const instanceName = String(
      payload.DisplayName ||
        payload.displayName ||
        payload.InstanceName ||
        payload.instanceName ||
        payload.name ||
        instanceId,
    ).trim() || instanceId;

    matches.push({
      key,
      account,
      asset,
      providerLabel: cloudProvider(account.cloud_type).label,
      instanceName,
      regionId,
      instanceId,
      matchedIp,
      isPrivateMatch,
      adapter: createAssetSecurityAdapter(account, asset),
    });
  }

  return matches.sort((a, b) => Number(a.isPrivateMatch) - Number(b.isPrivateMatch));
}

export function normalizeSecurityRuleSource(raw: string, allowIpv6: boolean): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("请输入来源 CIDR 或 IP（例如 0.0.0.0/0 或 1.2.3.4/32）");
  const normalized = trimmed.includes("/")
    ? trimmed
    : isValidIpv4(trimmed)
      ? `${trimmed}/32`
      : isValidIpv6(trimmed)
        ? `${trimmed}/128`
        : trimmed;
  if (normalized.length > 128 || !/^[\da-fA-F:.]+\/\d{1,3}$/.test(normalized)) {
    throw new Error("来源格式无效，请输入有效的 IPv4/IPv6 CIDR 或单个 IP");
  }
  const [ip, maskText] = normalized.split("/");
  const mask = Number(maskText);
  if (ip.includes(":")) {
    if (!allowIpv6) throw new Error("当前云安全组接口仅支持 IPv4 来源");
    if (!isValidIpv6(ip) || !Number.isInteger(mask) || mask < 0 || mask > 128) {
      throw new Error("IPv6 CIDR 格式无效");
    }
  } else {
    if (!isValidIpv4(ip) || !Number.isInteger(mask) || mask < 0 || mask > 32) {
      throw new Error("IPv4 CIDR 格式无效");
    }
  }
  return normalized;
}

export function parseSecurityRulePorts(raw: string): { ranges: string[]; ports: number[] } {
  const tokens = raw
    .split(/[,，\s;；]+/)
    .map(token => token.trim())
    .filter(Boolean);
  if (tokens.length === 0) throw new Error("请输入要放行的端口，例如 80 或 8000-8010");
  if (tokens.length > 20) throw new Error("单次最多添加 20 条端口或范围规则");
  const ranges = new Set<string>();
  const singlePorts = new Set<number>();
  for (const token of tokens) {
    const pair = token.split(/[-/]/).map(item => Number(item.trim()));
    const [start, end = start] = pair;
    if (
      pair.length > 2 ||
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 1 ||
      end < start ||
      end > 65535
    ) {
      throw new Error(`端口格式无效：${token}（支持 80、8000-8010，多个用逗号分隔）`);
    }
    ranges.add(`${start}/${end}`);
    if (end - start <= 16) {
      for (let p = start; p <= end; p += 1) singlePorts.add(p);
    } else {
      singlePorts.add(start);
    }
  }
  return { ranges: [...ranges], ports: [...singlePorts] };
}

export function defaultPortCheckDescription(): string {
  const now = new Date();
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");
  const hh = String(now.getHours()).padStart(2, "0");
  const min = String(now.getMinutes()).padStart(2, "0");
  return `CloudHub-PortCheck-${mm}${dd}-${hh}${min}`;
}
