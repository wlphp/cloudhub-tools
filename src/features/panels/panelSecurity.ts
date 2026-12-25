import { cloudProvider } from "../cloud/catalog";
import { createAssetSecurityAdapter } from "../servers/securityAdapter";
import type { SecurityAdapter, SecurityRule } from "../servers/SecurityGroupManager";
import {
  isValidIpv4,
  isWildcardCidr,
  matchCloudServersByIps,
  normalizeIp,
  portMatchesRuleRange,
} from "../plugins/portSecurityLink";
import { panelAddress } from "./panelMetrics";
import type { Account, LocalAsset, ManagedHost, PanelConnection } from "../../shared/types";

export type QuickAllowScene = "baota" | "ssh" | "rdp";

export interface QuickAllowSceneMeta {
  scene: QuickAllowScene;
  marker: string;
  acceptedMarkers: readonly string[];
  title: string;
  portLabel: string;
  shortLabel: string;
  fallbackPort: number;
}

export const BAOTA_SECURITY_RULE_MARKER = "CloudHub-宝塔";

const SCENE_META: Record<QuickAllowScene, QuickAllowSceneMeta> = {
  baota: {
    scene: "baota",
    marker: "CloudHub-宝塔",
    acceptedMarkers: ["cloudhub-宝塔", "cloudhub-bt", "cloudhub-baota"],
    title: "宝塔面板端口一键放行",
    portLabel: "宝塔端口",
    shortLabel: "宝塔",
    fallbackPort: 8888,
  },
  ssh: {
    scene: "ssh",
    marker: "CloudHub-SSH",
    acceptedMarkers: ["cloudhub-ssh"],
    title: "SSH 端口一键放行",
    portLabel: "SSH 端口",
    shortLabel: "SSH",
    fallbackPort: 22,
  },
  rdp: {
    scene: "rdp",
    marker: "CloudHub-RDP",
    acceptedMarkers: ["cloudhub-rdp"],
    title: "RDP 端口一键放行",
    portLabel: "RDP 端口",
    shortLabel: "RDP",
    fallbackPort: 3389,
  },
};

const ALL_MANAGED_MARKERS = Object.values(SCENE_META).flatMap(item => item.acceptedMarkers);

export function getQuickAllowSceneMeta(scene: QuickAllowScene): QuickAllowSceneMeta {
  return SCENE_META[scene];
}

export interface ResolvedPanelSecurityTarget {
  account: Account;
  asset: LocalAsset;
  providerLabel: string;
  regionId: string;
  instanceId: string;
  instanceName: string;
  adapter: SecurityAdapter;
  matchedBy: "linked" | "ip";
}

export interface BaotaPortAccessAnalysis {
  /** 本软件通过备注识别出的托管入站放行规则（命中目标端口） */
  managedRules: SecurityRule[];
  /** 本软件托管规则中，来源已包含/等于当前本机 IP 的规则 */
  managedCurrentIpRule: SecurityRule | null;
  /** 本软件托管规则中，来源是其他（历史）IP 的首选待更新规则 */
  managedOutdatedRule: SecurityRule | null;
  /** 其他非本软件规则，但已覆盖当前本机 IP + 目标端口的入站放行规则 */
  otherCoveringRules: SecurityRule[];
  /** 当前本机 IP 是否已被任意入站规则放行 */
  currentIpAllowed: boolean;
}

/** 从宝塔面板 URL 解析端口号（无显式端口时按协议回退 443 / 80）。 */
export function extractPanelPort(panelUrl: string): number | null {
  if (typeof panelUrl !== "string" || !panelUrl.trim()) return null;
  const raw = panelUrl.trim();
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.port) {
      const num = Number(parsed.port);
      return Number.isInteger(num) && num >= 1 && num <= 65535 ? num : null;
    }
    if (parsed.protocol === "https:") return 443;
    if (parsed.protocol === "http:") return 80;
    return null;
  } catch {
    const match = raw.match(/:(\d{1,5})(?:\/|\?|#|$)/);
    if (!match) return null;
    const num = Number(match[1]);
    return Number.isInteger(num) && num >= 1 && num <= 65535 ? num : null;
  }
}

/** 生成带统一可识别前缀的默认备注（严格限制在 80 字符内，兼容全云厂商）。 */
export function buildManagedRuleDescription(
  scene: QuickAllowScene,
  port: number,
  targetName?: string,
): string {
  const { marker } = SCENE_META[scene];
  const base = `${marker}:${port}`;
  const cleanName = (targetName || "").replace(/[\r\n\t]+/g, " ").trim();
  if (!cleanName) return base;
  const maxNameLen = Math.max(0, 64 - base.length - 1);
  if (maxNameLen < 2) return base;
  const trimmedName = cleanName.length > maxNameLen ? cleanName.slice(0, maxNameLen).trim() : cleanName;
  return trimmedName ? `${base} ${trimmedName}` : base;
}

export function buildBaotaRuleDescription(port: number, panelName?: string): string {
  return buildManagedRuleDescription("baota", port, panelName);
}

/** 判断规则备注是否带有指定场景（或任意本软件快捷放行）标识。 */
export function hasCloudHubRuleMarker(
  description: string | undefined | null,
  scene?: QuickAllowScene,
): boolean {
  const text = String(description || "").trim().toLowerCase();
  if (!text) return false;
  const markers = scene ? SCENE_META[scene].acceptedMarkers : ALL_MANAGED_MARKERS;
  return markers.some(marker => text.includes(marker));
}

export function hasCloudHubBaotaMarker(description: string | undefined | null): boolean {
  return hasCloudHubRuleMarker(description, "baota");
}

/** 确保自定义备注中保留软件可识别前缀，避免后续无法识别。 */
export function ensureManagedRuleDescription(
  scene: QuickAllowScene,
  raw: string,
  port: number,
  targetName?: string,
): string {
  const trimmed = raw.replace(/[\r\n]+/g, " ").trim();
  if (!trimmed) return buildManagedRuleDescription(scene, port, targetName);
  if (hasCloudHubRuleMarker(trimmed, scene)) return trimmed.slice(0, 80);
  const { marker } = SCENE_META[scene];
  const prefixed = `${marker}:${port} ${trimmed}`;
  return prefixed.slice(0, 80);
}

export function isCloudHubManagedRule(rule: SecurityRule, scene?: QuickAllowScene): boolean {
  return rule.direction === "ingress" && rule.policy === "accept" && hasCloudHubRuleMarker(rule.description, scene);
}

export function isCloudHubManagedBaotaRule(rule: SecurityRule): boolean {
  return isCloudHubManagedRule(rule, "baota");
}

function ipv4ToInt(ip: string): number | null {
  if (!isValidIpv4(ip)) return null;
  const parts = ip.split(".").map(Number);
  return (((parts[0] << 24) >>> 0) + ((parts[1] << 16) >>> 0) + ((parts[2] << 8) >>> 0) + (parts[3] >>> 0)) >>> 0;
}

/** 判断规则来源 CIDR 是否覆盖目标 IPv4（精确匹配 /32、网段包含或 0.0.0.0/0）。 */
export function sourceCoversIpv4(source: string, targetIpv4: string): boolean {
  const cleanTarget = normalizeIp(targetIpv4);
  if (!isValidIpv4(cleanTarget)) return false;
  const trimmed = String(source || "").trim().toLowerCase();
  if (!trimmed) return false;
  if (isWildcardCidr(trimmed)) return true;
  if (trimmed === cleanTarget || trimmed === `${cleanTarget}/32`) return true;
  const parts = trimmed.split("/");
  if (parts.length !== 2) return false;
  const [baseIp, maskStr] = parts;
  const prefix = Number(maskStr);
  if (!isValidIpv4(baseIp) || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false;
  if (prefix === 0) return true;
  const baseInt = ipv4ToInt(baseIp);
  const targetInt = ipv4ToInt(cleanTarget);
  if (baseInt === null || targetInt === null) return false;
  const mask = prefix === 32 ? 0xffffffff : (~((1 << (32 - prefix)) - 1) >>> 0);
  return (baseInt & mask) === (targetInt & mask);
}

export function isExactHostSource(source: string, targetIpv4: string): boolean {
  const cleanTarget = normalizeIp(targetIpv4);
  if (!isValidIpv4(cleanTarget)) return false;
  const trimmed = String(source || "").trim().toLowerCase();
  return trimmed === cleanTarget || trimmed === `${cleanTarget}/32`;
}

/** 分析当前安全组规则中，针对指定端口 + 当前本机 IP 的放行及本软件托管状态。 */
export function analyzeQuickPortAccess(
  rules: SecurityRule[],
  port: number | null,
  currentIpv4: string,
  scene: QuickAllowScene,
): BaotaPortAccessAnalysis {
  if (!port || port < 1 || port > 65535) {
    return {
      managedRules: [],
      managedCurrentIpRule: null,
      managedOutdatedRule: null,
      otherCoveringRules: [],
      currentIpAllowed: false,
    };
  }

  const matchingAccept = rules.filter(
    rule =>
      rule.direction === "ingress" &&
      rule.policy === "accept" &&
      (rule.protocol === "tcp" || rule.protocol === "all") &&
      portMatchesRuleRange(rule.ports, port),
  );

  // 优先匹配当前场景标识；若未匹配，再兜底识别其他本软件托管标识（例如同端口共用）
  const sceneManaged = matchingAccept.filter(rule => hasCloudHubRuleMarker(rule.description, scene));
  const managedRules = sceneManaged.length
    ? sceneManaged
    : matchingAccept.filter(rule => hasCloudHubRuleMarker(rule.description));
  const managedSet = new Set(managedRules.map(rule => rule.key));
  const otherRules = matchingAccept.filter(rule => !managedSet.has(rule.key));

  const cleanIp = normalizeIp(currentIpv4);
  const hasIp = isValidIpv4(cleanIp);

  const managedCurrentIpRule = hasIp
    ? managedRules.find(rule => isExactHostSource(rule.source, cleanIp))
      ?? managedRules.find(rule => sourceCoversIpv4(rule.source, cleanIp))
      ?? null
    : null;

  const managedOutdatedRule =
    managedRules.find(rule => rule.key !== managedCurrentIpRule?.key && !rule.readOnly)
    ?? managedRules.find(rule => rule.key !== managedCurrentIpRule?.key)
    ?? null;

  const otherCoveringRules = hasIp
    ? otherRules.filter(rule => sourceCoversIpv4(rule.source, cleanIp))
    : [];

  return {
    managedRules,
    managedCurrentIpRule,
    managedOutdatedRule,
    otherCoveringRules,
    currentIpAllowed: Boolean(managedCurrentIpRule) || otherCoveringRules.length > 0,
  };
}

export function analyzeBaotaPortAccess(
  rules: SecurityRule[],
  port: number | null,
  currentIpv4: string,
): BaotaPortAccessAnalysis {
  return analyzeQuickPortAccess(rules, port, currentIpv4, "baota");
}

function resolveSecurityTargetByHostAndLink(
  hostRaw: string,
  sourceAccountId: number | null | undefined,
  sourceAssetKey: string | null | undefined,
  accounts: Account[],
  localAssets: LocalAsset[],
): ResolvedPanelSecurityTarget | null {
  if (!accounts.length || !localAssets.length) return null;

  const accountMap = new Map<number, Account>(accounts.map(account => [account.id, account]));
  const host = hostRaw.trim().replace(/^\[|\]$/g, "");
  const ipMatched =
    host && host !== "-"
      ? matchCloudServersByIps([host], accounts, localAssets).find(item => Boolean(item.adapter))
      : undefined;

  if (sourceAccountId && sourceAssetKey) {
    const account = accountMap.get(sourceAccountId);
    if (account) {
      const asset = localAssets.find(
        item => item.account_id === account.id && item.asset_key === sourceAssetKey,
      );
      if (asset && (asset.resource_type === "ecs" || asset.resource_type === "swas")) {
        // 若用户把草稿主机/URL 改成了另一台已同步云主机的 IP，则优先按新 IP 对应实例打开安全组
        if (
          ipMatched &&
          ipMatched.adapter &&
          (ipMatched.account.id !== account.id || ipMatched.asset.asset_key !== asset.asset_key)
        ) {
          return {
            account: ipMatched.account,
            asset: ipMatched.asset,
            providerLabel: ipMatched.providerLabel,
            regionId: ipMatched.regionId,
            instanceId: ipMatched.instanceId,
            instanceName: ipMatched.instanceName,
            adapter: ipMatched.adapter,
            matchedBy: "ip",
          };
        }
        const adapter = createAssetSecurityAdapter(account, asset);
        if (adapter) {
          const payload = asset.payload || {};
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
          return {
            account,
            asset,
            providerLabel: cloudProvider(account.cloud_type).label,
            regionId,
            instanceId,
            instanceName,
            adapter,
            matchedBy: "linked",
          };
        }
      }
    }
  }

  if (!ipMatched || !ipMatched.adapter) return null;

  return {
    account: ipMatched.account,
    asset: ipMatched.asset,
    providerLabel: ipMatched.providerLabel,
    regionId: ipMatched.regionId,
    instanceId: ipMatched.instanceId,
    instanceName: ipMatched.instanceName,
    adapter: ipMatched.adapter,
    matchedBy: "ip",
  };
}

/** 为宝塔面板（含新增/编辑草稿）解析关联的云账号、云主机及安全组适配器。 */
export function resolvePanelSecurityTarget(
  panel: Pick<PanelConnection, "panel_url" | "source_account_id" | "source_asset_key">,
  accounts: Account[],
  localAssets: LocalAsset[],
): ResolvedPanelSecurityTarget | null {
  return resolveSecurityTargetByHostAndLink(
    panelAddress(panel.panel_url),
    panel.source_account_id,
    panel.source_asset_key,
    accounts,
    localAssets,
  );
}

/** 为终端管理服务器（含新增/编辑草稿）解析关联的云账号、云主机及安全组适配器。 */
export function resolveHostSecurityTarget(
  hostEntry: Pick<ManagedHost, "host" | "source_account_id" | "source_asset_key">,
  accounts: Account[],
  localAssets: LocalAsset[],
): ResolvedPanelSecurityTarget | null {
  return resolveSecurityTargetByHostAndLink(
    hostEntry.host || "",
    hostEntry.source_account_id,
    hostEntry.source_asset_key,
    accounts,
    localAssets,
  );
}
