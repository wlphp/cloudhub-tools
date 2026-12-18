import type { LocalAsset } from "../../shared/types";
import { firstAddress } from "../../shared/utils/display.ts";
import { formatRegionName } from "../../shared/utils/regions.ts";

export interface TopologyRawRule {
  SecurityGroupRuleId?: string;
  RuleId?: string;
  Direction?: string;
  IpProtocol?: string;
  PortRange?: string;
  SourceCidrIp?: string;
  SourceGroupId?: string;
  SourcePrefixListId?: string;
  PrefixListId?: string;
  Policy?: string;
  Priority?: number;
  Description?: string;
}

export interface TopologyNormalizedRule {
  key: string;
  direction: "ingress" | "egress";
  policy: "accept" | "drop";
  protocol: string;
  ports: string;
  source: string;
  sourceKind: "internet" | "cidr" | "group" | "prefix" | "private";
  priority: number;
  description: string;
  groupIds: string[];
  groupNames: string[];
}

export interface TopologySubnetInfo {
  id: string;
  name: string;
  cidr: string;
  gatewayIp: string;
  availableIpCount: number | null;
  availabilityZones: string[];
}

export interface TopologyVpcNode {
  id: string;
  name: string;
  cidr: string;
  secondaryCidrs: string[];
  ipv6Cidrs: string[];
  regionId: string;
  regionName: string;
  description: string;
  subnets: TopologySubnetInfo[];
  subnetCount: number;
  groupIds: string[];
  serverIds: string[];
  isFallback?: boolean;
}

export interface TopologyServerNode {
  id: string;
  name: string;
  regionId: string;
  regionName: string;
  status: string;
  publicIp: string;
  privateIp: string;
  vpcId: string;
  vpcName: string;
  subnetId: string;
  subnetName: string;
  subnetCidr: string;
  groupIds: string[];
}

export interface TopologyGroupNode {
  id: string;
  name: string;
  regionId: string;
  regionName: string;
  description: string;
  vpcId: string;
  vpcName: string;
  serverIds: string[];
  rulesLoaded: boolean;
  ruleError?: string;
  allowCount: number;
  denyCount: number;
}

export interface TopologySourceNode {
  id: string;
  label: string;
  subtitle: string;
  kind: "internet" | "cidr" | "group" | "prefix" | "private";
  allowPorts: string[];
  denyPorts: string[];
  targetGroupIds: string[];
  ruleCount: number;
}

export interface TopologyEdge {
  id: string;
  from: string;
  to: string;
  policy: "accept" | "drop" | "link" | "vpc";
  label: string;
  ports: string[];
}

export interface SecurityTopologyGraph {
  vpcs: TopologyVpcNode[];
  servers: TopologyServerNode[];
  groups: TopologyGroupNode[];
  sources: TopologySourceNode[];
  sourceToGroupEdges: TopologyEdge[];
  groupToServerEdges: TopologyEdge[];
  serverToVpcEdges: TopologyEdge[];
  unionRules: TopologyNormalizedRule[];
  publicOpenPorts: string[];
  stats: {
    vpcCount: number;
    subnetCount: number;
    serverCount: number;
    groupCount: number;
    unionRuleCount: number;
    allowRuleCount: number;
    denyRuleCount: number;
    publicOpenCount: number;
  };
}

function text(value: unknown): string {
  return value == null ? "" : String(value).trim();
}

export function formatTopologyPorts(ports: string): string {
  const value = text(ports);
  if (!value || value === "-1/-1" || value.toLowerCase() === "all" || value === "1/65535" || value === "1-65535") {
    return "ALL";
  }
  const parts = value.split("/");
  if (parts.length === 2 && parts[0] === parts[1]) return parts[0];
  return value.replace("/", "-");
}

function classifySource(source: string, isGroupRef: boolean, isPrefixRef: boolean): TopologyNormalizedRule["sourceKind"] {
  if (isGroupRef) return "group";
  if (isPrefixRef) return "prefix";
  const trimmed = source.trim();
  if (trimmed === "0.0.0.0/0" || trimmed === "::/0") return "internet";
  if (
    /^10\./.test(trimmed) ||
    /^192\.168\./.test(trimmed) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(trimmed) ||
    /^100\.(6[4-9]|[7-9]\d|1[0-1]\d|12[0-7])\./.test(trimmed) ||
    /^fe80:/i.test(trimmed) ||
    /^fc00:/i.test(trimmed) ||
    /^fd/i.test(trimmed)
  ) {
    return "private";
  }
  return "cidr";
}

function extractServerGroupIds(payload: Record<string, unknown>): string[] {
  const sgIds = new Set<string>();
  const addIds = (raw: unknown) => {
    if (typeof raw === "string" && raw.trim()) sgIds.add(raw.trim());
    else if (Array.isArray(raw)) {
      for (const item of raw) addIds(item);
    } else if (raw && typeof raw === "object") {
      const obj = raw as Record<string, unknown>;
      if (obj.SecurityGroupId !== undefined) addIds(obj.SecurityGroupId);
      if (obj.securityGroupID !== undefined) addIds(obj.securityGroupID);
      if (obj.id !== undefined) addIds(obj.id);
    }
  };
  addIds(payload.SecurityGroupIds);
  const netIfs = (payload.NetworkInterfaces as Record<string, unknown> | undefined)?.NetworkInterface;
  const netIfList = Array.isArray(netIfs) ? netIfs : netIfs && typeof netIfs === "object" ? [netIfs] : [];
  for (const iface of netIfList) {
    if (iface && typeof iface === "object") {
      addIds((iface as Record<string, unknown>).SecurityGroupIds);
    }
  }
  const secGroupList = Array.isArray(payload.secGroupList) ? payload.secGroupList : [];
  for (const entry of secGroupList) addIds(entry);
  const nics = Array.isArray(payload.networkCardList) ? payload.networkCardList : [];
  for (const nic of nics) {
    if (nic && typeof nic === "object") {
      addIds((nic as Record<string, unknown>).securityGroup);
    }
  }
  return Array.from(sgIds);
}

function parseIpv4Cidr(cidr: string): { ip: number; mask: number } | null {
  const parts = cidr.trim().split("/");
  if (parts.length !== 2) return null;
  const octets = parts[0].split(".").map((part) => Number(part));
  const maskBits = Number(parts[1]);
  if (
    octets.length !== 4 ||
    !Number.isInteger(maskBits) ||
    maskBits < 0 ||
    maskBits > 32 ||
    octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
  ) {
    return null;
  }
  const ip =
    (((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0);
  const mask = maskBits === 0 ? 0 : ((0xffffffff << (32 - maskBits)) >>> 0);
  return { ip: (ip & mask) >>> 0, mask };
}

function ipv4CidrOverlapsOrContains(parentCidr: string, targetCidr: string): boolean {
  const parent = parseIpv4Cidr(parentCidr);
  const target = parseIpv4Cidr(targetCidr);
  if (!parent || !target) return false;
  return parent.mask <= target.mask && ((target.ip & parent.mask) >>> 0) === parent.ip;
}

function extractServerVpcId(payload: Record<string, unknown>): string {
  const vpcAttrs = payload.VpcAttributes as Record<string, unknown> | undefined;
  return text(payload.VpcId || payload.vpcID || payload.vpcId || vpcAttrs?.VpcId);
}

function extractServerVpcName(payload: Record<string, unknown>): string {
  const direct = text(payload.VpcName || payload.vpcName);
  if (direct) return direct;
  const addresses = Array.isArray(payload.addresses) ? payload.addresses : [];
  for (const addr of addresses) {
    if (addr && typeof addr === "object") {
      const name = text((addr as Record<string, unknown>).vpcName);
      if (name) return name;
    }
  }
  return "";
}

function extractServerSubnet(payload: Record<string, unknown>): { id: string; cidr: string } {
  const vpcAttrs = payload.VpcAttributes as Record<string, unknown> | undefined;
  const nics = Array.isArray(payload.networkCardList) ? payload.networkCardList : [];
  const firstNic = nics.find((nic) => nic && typeof nic === "object") as Record<string, unknown> | undefined;
  const subnetIds = Array.isArray(payload.subnetIDList) ? payload.subnetIDList : [];
  const id = text(
    payload.SubnetId ||
      payload.subnetID ||
      payload.subnetId ||
      vpcAttrs?.VSwitchId ||
      subnetIds[0] ||
      firstNic?.subnetID,
  );
  const cidr = text(firstNic?.subnetCidr);
  return { id, cidr };
}

/**
 * 从本地 ECS、安全组与私有网络（VPC）资产构建标准节点输入。
 */
export function extractTopologySeeds(params: {
  accountId: number;
  cloudType: string;
  ecsAssets: LocalAsset[];
  securityGroupAssets: LocalAsset[];
  networkAssets?: LocalAsset[];
  assetDisplayNames?: Record<string, string>;
}): {
  vpcs: Omit<TopologyVpcNode, "groupIds" | "serverIds">[];
  servers: TopologyServerNode[];
  groups: Omit<TopologyGroupNode, "serverIds" | "rulesLoaded" | "ruleError" | "allowCount" | "denyCount">[];
  regions: { id: string; label: string; serverCount: number; groupCount: number; vpcCount: number }[];
} {
  const {
    accountId,
    cloudType,
    ecsAssets,
    securityGroupAssets,
    networkAssets = [],
    assetDisplayNames = {},
  } = params;
  const vpcMap = new Map<string, Omit<TopologyVpcNode, "groupIds" | "serverIds">>();
  const subnetLookup = new Map<string, TopologySubnetInfo>();

  for (const asset of networkAssets) {
    if (asset.account_id !== accountId || asset.resource_type !== "network") continue;
    const payload = (asset.payload || {}) as Record<string, unknown>;
    const id = text(payload.VpcId || payload.vpcID || payload.AssetId || asset.asset_key);
    if (!id) continue;
    const regionId = text(payload.RegionId || payload._region_id || asset.region_id);
    const regionName = formatRegionName(regionId, cloudType, text(payload.RegionName || payload._region_name));
    const rawSubnets = Array.isArray(payload.Subnets) ? payload.Subnets : [];
    const subnets: TopologySubnetInfo[] = rawSubnets
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
      .map((item) => {
        const subId = text(item.SubnetId || item.subnetID || item.id);
        const info: TopologySubnetInfo = {
          id: subId,
          name: text(item.Name || item.name || subId),
          cidr: text(item.CidrBlock || item.CIDR || item.cidr),
          gatewayIp: text(item.GatewayIp || item.gatewayIP),
          availableIpCount:
            typeof item.AvailableIpCount === "number" && Number.isFinite(item.AvailableIpCount)
              ? item.AvailableIpCount
              : null,
          availabilityZones: Array.isArray(item.AvailabilityZones)
            ? item.AvailabilityZones.map((az) => text(az)).filter(Boolean)
            : [],
        };
        if (info.id) subnetLookup.set(info.id, info);
        return info;
      })
      .filter((item) => Boolean(item.id));
    const subnetIds = Array.isArray(payload.SubnetIds) ? payload.SubnetIds : [];
    const countRaw = Number(payload.SubnetCount);
    const subnetCount = subnets.length || (Number.isFinite(countRaw) ? countRaw : subnetIds.length);
    vpcMap.set(id, {
      id,
      name: text(payload.Name || payload.name || id),
      cidr: text(payload.CidrBlock || payload.CIDR || payload.cidr || payload.vpc_subnet),
      secondaryCidrs: Array.isArray(payload.SecondaryCidrs)
        ? payload.SecondaryCidrs.map((c) => text(c)).filter(Boolean)
        : [],
      ipv6Cidrs: Array.isArray(payload.Ipv6Cidrs)
        ? payload.Ipv6Cidrs.map((c) => text(c)).filter(Boolean)
        : [],
      regionId,
      regionName: regionName || regionId,
      description: text(payload.Description || payload.description),
      subnets,
      subnetCount,
      isFallback: false,
    });
  }

  const ensureFallbackVpc = (vpcId: string, regionId: string, regionName: string, vpcName = "") => {
    if (!vpcId) return;
    const existing = vpcMap.get(vpcId);
    if (existing) {
      if (vpcName && existing.name === existing.id) existing.name = vpcName;
      return;
    }
    vpcMap.set(vpcId, {
      id: vpcId,
      name: vpcName || vpcId,
      cidr: "",
      secondaryCidrs: [],
      ipv6Cidrs: [],
      regionId,
      regionName: regionName || regionId,
      description: "",
      subnets: [],
      subnetCount: 0,
      isFallback: true,
    });
  };

  const groupMap = new Map<
    string,
    Omit<TopologyGroupNode, "serverIds" | "rulesLoaded" | "ruleError" | "allowCount" | "denyCount">
  >();

  for (const asset of securityGroupAssets) {
    if (asset.account_id !== accountId || asset.resource_type !== "security_group") continue;
    const payload = (asset.payload || {}) as Record<string, unknown>;
    const id = text(payload.SecurityGroupId || asset.asset_key);
    if (!id) continue;
    const regionId = text(payload.RegionId || payload._region_id || asset.region_id);
    const regionName = formatRegionName(regionId, cloudType, text(payload.RegionName || payload._region_name));
    const vpcId = text(payload.VpcId || payload.vpcID || payload.vpcId);
    const sgVpcName = text(payload.VpcName || payload.vpcName);
    if (vpcId) ensureFallbackVpc(vpcId, regionId, regionName, sgVpcName);
    groupMap.set(id, {
      id,
      name: text(payload.SecurityGroupName || id),
      regionId,
      regionName: regionName || regionId,
      description: text(payload.Description),
      vpcId,
      vpcName: (vpcId && vpcMap.get(vpcId)?.name) || sgVpcName || vpcId,
    });
  }

  const servers: TopologyServerNode[] = [];
  for (const asset of ecsAssets) {
    if (asset.account_id !== accountId || asset.resource_type !== "ecs") continue;
    const payload = (asset.payload || {}) as Record<string, unknown>;
    const id = text(payload.InstanceId || payload.instanceID || asset.asset_key);
    if (!id) continue;
    const regionId = text(asset.region_id || payload._region_id || payload.RegionId);
    const regionName = formatRegionName(regionId, cloudType, text(payload._region_name || payload.RegionName));
    const name =
      assetDisplayNames[`${accountId}:ecs:${asset.asset_key}`] ||
      text(payload.DisplayName || payload.displayName || payload.InstanceName || payload.instanceName || id);
    const rawStatus = text(payload.Status || payload.InstanceStatus || payload.instanceStatus).toUpperCase();
    const status = ["RUNNING", "ACTIVE", "ON"].includes(rawStatus)
      ? "Running"
      : ["STOPPED", "OFF", "INACTIVE"].includes(rawStatus)
        ? "Stopped"
        : rawStatus || "Unknown";
    const publicIp = firstAddress(
      payload.PublicIpAddress ??
        payload.PublicAddresses ??
        payload.InternetIp ??
        payload.PublicIp ??
        payload.FloatingIP ??
        payload.publicIP,
    );
    const privateIp = firstAddress(
      payload.PrivateIpAddress ??
        payload.PrivateAddresses ??
        payload.PrivateIP ??
        payload.FixedIP ??
        payload.InternalIp,
    );
    const vpcId = extractServerVpcId(payload);
    const extractedVpcName = extractServerVpcName(payload);
    if (vpcId) ensureFallbackVpc(vpcId, regionId, regionName, extractedVpcName);
    const resolvedVpcName = (vpcId && vpcMap.get(vpcId)?.name) || extractedVpcName || vpcId;
    const subnet = extractServerSubnet(payload);
    const matchedSubnet = subnet.id ? subnetLookup.get(subnet.id) : undefined;
    const groupIds = extractServerGroupIds(payload);

    // 某些服务器绑定的安全组尚未同步到本地 security_group 缓存，自动补齐占位节点；
    // 若安全组缓存缺少 vpcId，也从已绑定的服务器补齐其所属 VPC。
    const secGroupList = Array.isArray(payload.secGroupList) ? payload.secGroupList : [];
    for (const sgId of groupIds) {
      const existingGroup = groupMap.get(sgId);
      if (!existingGroup) {
        const matched = secGroupList.find(
          (entry) => entry && typeof entry === "object" && text((entry as Record<string, unknown>).securityGroupID) === sgId,
        ) as Record<string, unknown> | undefined;
        groupMap.set(sgId, {
          id: sgId,
          name: text(matched?.securityGroupName || sgId),
          regionId,
          regionName: regionName || regionId,
          description: "",
          vpcId,
          vpcName: resolvedVpcName,
        });
      } else if (!existingGroup.vpcId && vpcId) {
        existingGroup.vpcId = vpcId;
        existingGroup.vpcName = resolvedVpcName;
      }
    }

    servers.push({
      id,
      name,
      regionId,
      regionName: regionName || regionId,
      status,
      publicIp,
      privateIp,
      vpcId,
      vpcName: resolvedVpcName,
      subnetId: subnet.id,
      subnetName: matchedSubnet?.name || subnet.id,
      subnetCidr: matchedSubnet?.cidr || subnet.cidr,
      groupIds,
    });
  }

  // 用已识别的 VPC 名称补全安全组的 vpcName
  for (const group of groupMap.values()) {
    if (group.vpcId) {
      group.vpcName = vpcMap.get(group.vpcId)?.name || group.vpcId;
    }
  }

  const regionStats = new Map<
    string,
    { id: string; label: string; serverCount: number; groupCount: number; vpcCount: number }
  >();
  const ensureRegion = (regionId: string, regionName: string) => {
    if (!regionId) return;
    const current = regionStats.get(regionId);
    if (current) {
      if (current.label === current.id && regionName && regionName !== current.id) {
        current.label = regionName;
      }
      return current;
    }
    const created = { id: regionId, label: regionName || regionId, serverCount: 0, groupCount: 0, vpcCount: 0 };
    regionStats.set(regionId, created);
    return created;
  };

  for (const server of servers) {
    const entry = ensureRegion(server.regionId, server.regionName);
    if (entry) entry.serverCount += 1;
  }
  for (const group of groupMap.values()) {
    const entry = ensureRegion(group.regionId, group.regionName);
    if (entry) entry.groupCount += 1;
  }
  for (const vpc of vpcMap.values()) {
    const entry = ensureRegion(vpc.regionId, vpc.regionName);
    if (entry) entry.vpcCount += 1;
  }

  const regions = Array.from(regionStats.values()).sort(
    (a, b) => b.serverCount - a.serverCount || a.label.localeCompare(b.label, "zh-CN"),
  );

  return {
    vpcs: Array.from(vpcMap.values()),
    servers,
    groups: Array.from(groupMap.values()),
    regions,
  };
}

export const UNASSIGNED_VPC_ID = "__unassigned_vpc__";

/**
 * 将多个安全组的规则取并集（按 方向 + 策略 + 协议 + 端口 + 来源 去重合并，记录来源安全组并保留最高优先级），
 * 并生成 流量来源 →（VPC 虚拟私有云底座）→ 安全组 → 云主机 的拓扑模型。
 */
export function buildSecurityTopologyGraph(params: {
  vpcs?: Omit<TopologyVpcNode, "groupIds" | "serverIds">[];
  servers: TopologyServerNode[];
  groups: Omit<TopologyGroupNode, "serverIds" | "rulesLoaded" | "ruleError" | "allowCount" | "denyCount">[];
  rulesByGroup: Record<string, TopologyRawRule[]>;
  ruleErrorsByGroup?: Record<string, string>;
  direction?: "ingress" | "egress";
  policyFilter?: "all" | "accept" | "drop" | "public";
  onlyLinkedGroups?: boolean;
}): SecurityTopologyGraph {
  const {
    vpcs: rawVpcs = [],
    servers,
    groups: rawGroups,
    rulesByGroup,
    ruleErrorsByGroup = {},
    direction = "ingress",
    policyFilter = "all",
    onlyLinkedGroups = false,
  } = params;

  const groupNameById = new Map(rawGroups.map((g) => [g.id, g.name]));
  const serverIdsByGroup = new Map<string, string[]>();
  for (const server of servers) {
    for (const sgId of server.groupIds) {
      const list = serverIdsByGroup.get(sgId) || [];
      if (!list.includes(server.id)) list.push(server.id);
      serverIdsByGroup.set(sgId, list);
    }
  }

  const candidateGroups = onlyLinkedGroups
    ? rawGroups.filter((g) => (serverIdsByGroup.get(g.id)?.length || 0) > 0)
    : rawGroups;

  const unionMap = new Map<string, TopologyNormalizedRule>();
  const groupAllowCounts = new Map<string, number>();
  const groupDenyCounts = new Map<string, number>();

  for (const group of candidateGroups) {
    const rawRules = rulesByGroup[group.id] || [];
    for (const raw of rawRules) {
      const ruleDirection = text(raw.Direction || "ingress").toLowerCase() === "egress" ? "egress" : "ingress";
      if (ruleDirection !== direction) continue;

      const rawPolicy = text(raw.Policy || "accept").toLowerCase();
      const policy: "accept" | "drop" = ["accept", "allow"].includes(rawPolicy) ? "accept" : "drop";
      const protocol = (text(raw.IpProtocol || "all").toLowerCase() || "all").toUpperCase();
      const ports = formatTopologyPorts(text(raw.PortRange || "-1/-1"));
      const sourceGroup = text(raw.SourceGroupId);
      const sourcePrefix = text(raw.SourcePrefixListId || raw.PrefixListId);
      const sourceCidr = text(raw.SourceCidrIp);
      const source = sourceGroup || sourcePrefix || sourceCidr || "0.0.0.0/0";
      const sourceKind = classifySource(source, Boolean(sourceGroup), Boolean(sourcePrefix));

      if (policyFilter === "accept" && policy !== "accept") continue;
      if (policyFilter === "drop" && policy !== "drop") continue;
      if (policyFilter === "public" && !(sourceKind === "internet" && policy === "accept")) continue;

      if (policy === "accept") {
        groupAllowCounts.set(group.id, (groupAllowCounts.get(group.id) || 0) + 1);
      } else {
        groupDenyCounts.set(group.id, (groupDenyCounts.get(group.id) || 0) + 1);
      }

      const priority = typeof raw.Priority === "number" && Number.isFinite(raw.Priority) ? raw.Priority : 1;
      const description = text(raw.Description);
      const unionKey = `${ruleDirection}|${policy}|${protocol}|${ports}|${source.toLowerCase()}`;
      const existing = unionMap.get(unionKey);
      if (existing) {
        if (!existing.groupIds.includes(group.id)) {
          existing.groupIds.push(group.id);
          existing.groupNames.push(group.name);
        }
        existing.priority = Math.min(existing.priority, priority);
        if (!existing.description && description) {
          existing.description = description;
        }
      } else {
        unionMap.set(unionKey, {
          key: unionKey,
          direction: ruleDirection,
          policy,
          protocol,
          ports,
          source,
          sourceKind,
          priority,
          description,
          groupIds: [group.id],
          groupNames: [group.name],
        });
      }
    }
  }

  const unionRules = Array.from(unionMap.values()).sort((a, b) => {
    const kindOrder = { internet: 0, cidr: 1, group: 2, prefix: 3, private: 4 };
    if (a.sourceKind !== b.sourceKind) return kindOrder[a.sourceKind] - kindOrder[b.sourceKind];
    if (a.policy !== b.policy) return a.policy === "accept" ? -1 : 1;
    return a.priority - b.priority || a.ports.localeCompare(b.ports);
  });

  // 按流量来源聚合左侧入口节点
  const sourceNodeMap = new Map<string, TopologySourceNode>();
  const sourceToGroupEdgeMap = new Map<string, TopologyEdge>();
  const publicOpenPortSet = new Set<string>();

  for (const rule of unionRules) {
    const portTag = rule.ports === "ALL" ? `${rule.protocol} ALL` : `${rule.protocol} ${rule.ports}`;
    if (rule.sourceKind === "internet" && rule.policy === "accept") {
      publicOpenPortSet.add(portTag);
    }

    let sourceId: string;
    let sourceLabel: string;
    let sourceSubtitle: string;
    if (rule.sourceKind === "internet") {
      sourceId = "src:internet";
      sourceLabel = "公网任意来源";
      sourceSubtitle = "0.0.0.0/0 · ::/0";
    } else if (rule.sourceKind === "group") {
      const refName = groupNameById.get(rule.source);
      sourceId = `src:group:${rule.source}`;
      sourceLabel = refName ? `安全组：${refName}` : `安全组引用`;
      sourceSubtitle = rule.source;
    } else if (rule.sourceKind === "private") {
      const matchedVpc = rawVpcs.find(
        (vpc) =>
          (vpc.cidr && ipv4CidrOverlapsOrContains(vpc.cidr, rule.source)) ||
          vpc.subnets.some((sub) => sub.cidr && ipv4CidrOverlapsOrContains(sub.cidr, rule.source)),
      );
      sourceId = `src:private:${rule.source}`;
      sourceLabel = matchedVpc ? `VPC 内网 · ${matchedVpc.name}` : "VPC / 内网网段";
      sourceSubtitle = rule.source;
    } else if (rule.sourceKind === "prefix") {
      sourceId = `src:prefix:${rule.source}`;
      sourceLabel = "前缀列表";
      sourceSubtitle = rule.source;
    } else {
      sourceId = `src:cidr:${rule.source}`;
      sourceLabel = rule.description ? `${rule.source}` : "指定公网白名单";
      sourceSubtitle = rule.description ? `${rule.description}` : rule.source;
    }

    const srcNode = sourceNodeMap.get(sourceId) || {
      id: sourceId,
      label: sourceLabel,
      subtitle: sourceSubtitle,
      kind: rule.sourceKind,
      allowPorts: [],
      denyPorts: [],
      targetGroupIds: [],
      ruleCount: 0,
    };
    srcNode.ruleCount += 1;
    if (rule.policy === "accept" && !srcNode.allowPorts.includes(portTag)) {
      srcNode.allowPorts.push(portTag);
    }
    if (rule.policy === "drop" && !srcNode.denyPorts.includes(portTag)) {
      srcNode.denyPorts.push(portTag);
    }
    for (const gid of rule.groupIds) {
      if (!srcNode.targetGroupIds.includes(gid)) srcNode.targetGroupIds.push(gid);
      const edgeKey = `${sourceId}->${gid}:${rule.policy}`;
      const edge = sourceToGroupEdgeMap.get(edgeKey) || {
        id: edgeKey,
        from: sourceId,
        to: gid,
        policy: rule.policy,
        label: "",
        ports: [],
      };
      if (!edge.ports.includes(portTag)) edge.ports.push(portTag);
      edge.label = edge.ports.slice(0, 3).join(", ") + (edge.ports.length > 3 ? ` +${edge.ports.length - 3}` : "");
      sourceToGroupEdgeMap.set(edgeKey, edge);
    }
    sourceNodeMap.set(sourceId, srcNode);
  }

  const groups: TopologyGroupNode[] = candidateGroups
    .map((group) => ({
      ...group,
      serverIds: serverIdsByGroup.get(group.id) || [],
      rulesLoaded: Object.prototype.hasOwnProperty.call(rulesByGroup, group.id),
      ruleError: ruleErrorsByGroup[group.id],
      allowCount: groupAllowCounts.get(group.id) || 0,
      denyCount: groupDenyCounts.get(group.id) || 0,
    }))
    .sort((a, b) => b.serverIds.length - a.serverIds.length || a.name.localeCompare(b.name, "zh-CN"));

  const visibleGroupIds = new Set(groups.map((g) => g.id));
  const groupToServerEdges: TopologyEdge[] = [];
  for (const server of servers) {
    for (const sgId of server.groupIds) {
      if (!visibleGroupIds.has(sgId)) continue;
      groupToServerEdges.push({
        id: `${sgId}->${server.id}`,
        from: sgId,
        to: server.id,
        policy: "link",
        label: "已绑定",
        ports: [],
      });
    }
  }

  const sources = Array.from(sourceNodeMap.values()).sort((a, b) => {
    const order = { internet: 0, cidr: 1, group: 2, prefix: 3, private: 4 };
    return order[a.kind] - order[b.kind] || b.ruleCount - a.ruleCount || a.label.localeCompare(b.label, "zh-CN");
  });

  const allowRuleCount = unionRules.filter((r) => r.policy === "accept").length;
  const denyRuleCount = unionRules.filter((r) => r.policy === "drop").length;

  const vpcEntryMap = new Map<string, TopologyVpcNode>();
  for (const vpc of rawVpcs) {
    vpcEntryMap.set(vpc.id, {
      ...vpc,
      groupIds: [],
      serverIds: [],
    });
  }
  const getOrCreateVpcBucket = (vpcId: string, regionId: string, regionName: string, vpcName: string) => {
    const resolvedId = vpcId || UNASSIGNED_VPC_ID;
    const existing = vpcEntryMap.get(resolvedId);
    if (existing) return existing;
    const created: TopologyVpcNode = {
      id: resolvedId,
      name: resolvedId === UNASSIGNED_VPC_ID ? "未关联 VPC / 经典网络" : vpcName || resolvedId,
      cidr: "",
      secondaryCidrs: [],
      ipv6Cidrs: [],
      regionId,
      regionName,
      description: "",
      subnets: [],
      subnetCount: 0,
      groupIds: [],
      serverIds: [],
      isFallback: true,
    };
    vpcEntryMap.set(resolvedId, created);
    return created;
  };
  for (const group of groups) {
    const bucket = getOrCreateVpcBucket(group.vpcId, group.regionId, group.regionName, group.vpcName);
    if (!bucket.groupIds.includes(group.id)) bucket.groupIds.push(group.id);
  }
  for (const server of servers) {
    const bucket = getOrCreateVpcBucket(server.vpcId, server.regionId, server.regionName, server.vpcName);
    if (!bucket.serverIds.includes(server.id)) bucket.serverIds.push(server.id);
  }

  const vpcs = Array.from(vpcEntryMap.values())
    .filter((vpc) => {
      if (vpc.id === UNASSIGNED_VPC_ID) return vpc.groupIds.length > 0 || vpc.serverIds.length > 0;
      if (onlyLinkedGroups) return vpc.groupIds.length > 0 || vpc.serverIds.length > 0;
      return true;
    })
    .sort((a, b) => {
      if (a.id === UNASSIGNED_VPC_ID) return 1;
      if (b.id === UNASSIGNED_VPC_ID) return -1;
      return (
        b.serverIds.length + b.groupIds.length - (a.serverIds.length + a.groupIds.length) ||
        a.name.localeCompare(b.name, "zh-CN")
      );
    });

  const realVpcs = vpcs.filter((v) => v.id !== UNASSIGNED_VPC_ID);
  const totalSubnetCount = realVpcs.reduce((sum, vpc) => sum + (vpc.subnetCount || vpc.subnets.length), 0);
  const visibleVpcs = realVpcs.length > 0
    ? vpcs.filter((v) => v.id !== UNASSIGNED_VPC_ID || v.serverIds.length > 0)
    : [];
  const visibleVpcIdSet = new Set(visibleVpcs.map((v) => v.id));
  const serverToVpcEdges: TopologyEdge[] = [];
  for (const server of servers) {
    const targetVpcId = server.vpcId || UNASSIGNED_VPC_ID;
    if (!visibleVpcIdSet.has(targetVpcId)) continue;
    serverToVpcEdges.push({
      id: `${server.id}->${targetVpcId}`,
      from: server.id,
      to: targetVpcId,
      policy: "vpc",
      label: server.subnetCidr || "所属 VPC",
      ports: [],
    });
  }

  return {
    vpcs: visibleVpcs,
    servers,
    groups,
    sources,
    sourceToGroupEdges: Array.from(sourceToGroupEdgeMap.values()),
    groupToServerEdges,
    serverToVpcEdges,
    unionRules,
    publicOpenPorts: Array.from(publicOpenPortSet),
    stats: {
      vpcCount: realVpcs.length,
      subnetCount: totalSubnetCount,
      serverCount: servers.length,
      groupCount: groups.length,
      unionRuleCount: unionRules.length,
      allowRuleCount,
      denyRuleCount,
      publicOpenCount: publicOpenPortSet.size,
    },
  };
}
