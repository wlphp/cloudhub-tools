import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Copy, Network, RefreshCw, Search, Shield, X } from "lucide-react";
import { platformErrorMessage, runningInTauri } from "../../platform/api";
import { resourcesClient, serversClient } from "../../platform/clients";
import { SharedDialog } from "../../shared/SharedDialog";
import { formatAssetDate } from "../../shared/utils/display";
import { formatRegionName } from "../../shared/utils/regions";
import type { Account, LocalAsset } from "../../shared/types";
import { SecurityGroupDialog } from "./SecurityDialogs";
import {
  buildTargetHostFromPayload,
  extractSecurityGroupIdsFromEcsPayload,
  type SecurityTestTargetHost,
} from "./SecurityLocalTestDialog";
import { SecurityTopologyDialog } from "./SecurityTopologyDialog";

const SECURITY_GROUP_SYNCED_AT_KEY = "cloudhub.account-security-group-synced-at";
const SECURITY_GROUP_REGION_FILTER_KEY = "cloudhub.account-security-group-region";

export function readAccountSecurityGroupRegionFilter(accountId: number): string {
  try {
    const raw = window.localStorage.getItem(SECURITY_GROUP_REGION_FILTER_KEY);
    if (!raw) return "all";
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const value = parsed[String(accountId)];
    return typeof value === "string" && value.trim() ? value.trim() : "all";
  } catch {
    return "all";
  }
}

export function saveAccountSecurityGroupRegionFilter(accountId: number, regionId: string) {
  try {
    const raw = window.localStorage.getItem(SECURITY_GROUP_REGION_FILTER_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, string>) : {};
    parsed[String(accountId)] = regionId || "all";
    window.localStorage.setItem(SECURITY_GROUP_REGION_FILTER_KEY, JSON.stringify(parsed));
  } catch {
    // 忽略本地存储写入失败
  }
}

export function readAccountSecurityGroupSyncedAt(accountId: number): number | null {
  try {
    const raw = window.localStorage.getItem(SECURITY_GROUP_SYNCED_AT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const value = Number(parsed[String(accountId)]);
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

export function markAccountSecurityGroupSynced(accountId: number, timestamp = Date.now()) {
  try {
    const raw = window.localStorage.getItem(SECURITY_GROUP_SYNCED_AT_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, number>) : {};
    parsed[String(accountId)] = timestamp;
    window.localStorage.setItem(SECURITY_GROUP_SYNCED_AT_KEY, JSON.stringify(parsed));
  } catch {
    // 忽略本地存储写入失败
  }
}

export function accountSecurityGroupDefaultRegions(
  assets: LocalAsset[],
  account: Account,
): string[] {
  if (account.cloud_type === "aliyun" || account.cloud_type === "volcengine") return [];
  return Array.from(
    new Set(
      assets
        .filter(
          (asset) =>
            asset.account_id === account.id &&
            asset.resource_type === "ecs" &&
            Boolean(asset.region_id),
        )
        .map((asset) => asset.region_id)
        .filter((region): region is string => Boolean(region)),
    ),
  );
}

function collectGroupLinks(
  assets: LocalAsset[],
  accountId: number,
  assetDisplayNames: Record<string, string> = {},
): Array<{ sgIds: string[]; hostName: string; vpcId: string; vpcName: string; targetHost: SecurityTestTargetHost | null }> {
  const entries: Array<{ sgIds: string[]; hostName: string; vpcId: string; vpcName: string; targetHost: SecurityTestTargetHost | null }> = [];
  for (const asset of assets) {
    if (asset.account_id !== accountId || asset.resource_type !== "ecs") continue;
    const payload = (asset.payload || {}) as Record<string, unknown>;
    const hostName = String(
      assetDisplayNames[`${asset.account_id}:ecs:${asset.asset_key}`] ||
        payload.DisplayName ||
        payload.displayName ||
        payload.InstanceName ||
        payload.instanceName ||
        asset.asset_key,
    );
    const vpcAttrs = payload.VpcAttributes as Record<string, unknown> | undefined;
    const vpcId = String(payload.VpcId || payload.vpcID || payload.vpcId || vpcAttrs?.VpcId || "").trim();
    const addresses = Array.isArray(payload.addresses) ? payload.addresses : [];
    const addrVpcName = addresses
      .map((addr) => (addr && typeof addr === "object" ? String((addr as Record<string, unknown>).vpcName || "").trim() : ""))
      .find(Boolean) || "";
    const vpcName = String(payload.VpcName || payload.vpcName || addrVpcName || "").trim();
    const sgIds = extractSecurityGroupIdsFromEcsPayload(payload);
    if (sgIds.length > 0) {
      entries.push({
        sgIds,
        hostName,
        vpcId,
        vpcName,
        targetHost: buildTargetHostFromPayload(payload, hostName),
      });
    }
  }
  return entries;
}

export function buildLinkedInstancesByGroup(
  assets: LocalAsset[],
  accountId: number,
  assetDisplayNames: Record<string, string> = {},
): Record<string, string[]> {
  const map: Record<string, string[]> = {};
  for (const entry of collectGroupLinks(assets, accountId, assetDisplayNames)) {
    for (const sgId of entry.sgIds) {
      if (!map[sgId]) map[sgId] = [];
      if (!map[sgId].includes(entry.hostName)) map[sgId].push(entry.hostName);
    }
  }
  return map;
}

export function buildLinkedHostsByGroup(
  assets: LocalAsset[],
  accountId: number,
  assetDisplayNames: Record<string, string> = {},
): Record<string, SecurityTestTargetHost[]> {
  const map: Record<string, SecurityTestTargetHost[]> = {};
  for (const entry of collectGroupLinks(assets, accountId, assetDisplayNames)) {
    if (!entry.targetHost) continue;
    for (const sgId of entry.sgIds) {
      if (!map[sgId]) map[sgId] = [];
      const exists = map[sgId].some(
        (host) =>
          host.name === entry.targetHost?.name &&
          host.publicIp === entry.targetHost?.publicIp &&
          host.privateIp === entry.targetHost?.privateIp,
      );
      if (!exists) map[sgId].push(entry.targetHost);
    }
  }
  return map;
}

export function buildLinkedVpcsByGroup(
  assets: LocalAsset[],
  accountId: number,
): Record<string, { vpcId: string; vpcName: string }> {
  const map: Record<string, { vpcId: string; vpcName: string }> = {};
  for (const entry of collectGroupLinks(assets, accountId)) {
    if (!entry.vpcId) continue;
    for (const sgId of entry.sgIds) {
      const existing = map[sgId];
      if (!existing) {
        map[sgId] = { vpcId: entry.vpcId, vpcName: entry.vpcName };
      } else if (!existing.vpcName && entry.vpcName && existing.vpcId === entry.vpcId) {
        existing.vpcName = entry.vpcName;
      }
    }
  }
  return map;
}

interface AccountSecurityGroupItem {
  SecurityGroupId: string;
  SecurityGroupName: string;
  Description: string;
  VpcId: string;
  VpcName: string;
  RegionId: string;
  RegionName: string;
  CreateTime: string;
  ProjectId: string;
  InstanceCount: number | null;
}

interface AccountSecurityGroupsDialogProps {
  account: Account;
  defaultRegions?: string[];
  /** 本地 SQLite 中缓存的安全组资产列表 */
  cachedAssets?: LocalAsset[];
  /** 本地 SQLite 中缓存的私有网络（VPC）资产列表 */
  cachedNetworkAssets?: LocalAsset[];
  /** 本地缓存 ECS 实例按安全组 ID 聚合的关联主机名称列表 */
  linkedInstancesByGroup?: Record<string, string[]>;
  /** 本地缓存 ECS 实例按安全组 ID 聚合的关联主机 IP 列表 */
  linkedHostsByGroup?: Record<string, SecurityTestTargetHost[]>;
  /** 本地缓存 ECS 实例按安全组 ID 聚合的所属 VPC 兜底映射 */
  linkedVpcsByGroup?: Record<string, { vpcId: string; vpcName: string }>;
  onCountChange?: (count: number) => void;
  /** 手动刷新写入本地缓存后通知父级重新加载本地资产 */
  onSynced?: () => Promise<void> | void;
  onClose: () => void;
  onConfirm: (message: string) => Promise<boolean>;
  onNotice: (message: string) => void;
}

const text = (value: unknown) => (value == null ? "" : String(value));
const formatCreateTime = (value: string) => {
  if (!value) return "-";
  if (/^\d{4}-\d{2}-\d{2}T/.test(value)) {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return date.toLocaleString("zh-CN");
  }
  return value;
};

function normalizeSecurityGroupList(
  rawList: Record<string, unknown>[],
  cloudType?: string,
): AccountSecurityGroupItem[] {
  const seen = new Set<string>();
  return rawList
    .map((raw) => {
      const countRaw = raw.InstanceCount;
      const count =
        typeof countRaw === "number" && Number.isFinite(countRaw) ? countRaw : null;
      const regionId = text(raw.RegionId || raw._region_id);
      const regionName = formatRegionName(
        regionId,
        cloudType,
        text(raw.RegionName || raw._region_name),
      );
      return {
        SecurityGroupId: text(raw.SecurityGroupId),
        SecurityGroupName: text(raw.SecurityGroupName || raw.SecurityGroupId),
        Description: text(raw.Description),
        VpcId: text(raw.VpcId || raw.vpcID || raw.vpcId),
        VpcName: text(raw.VpcName || raw.vpcName),
        RegionId: regionId,
        RegionName: regionName || regionId,
        CreateTime: text(raw.CreateTime || raw.CreationTime || raw.creationTime),
        ProjectId: text(raw.ProjectId || raw.ProjectName || "default"),
        InstanceCount: count,
      };
    })
    .filter((item) => {
      const key = `${item.RegionId}:${item.SecurityGroupId}`;
      if (!item.SecurityGroupId || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function groupsFromLocalAssets(
  assets: LocalAsset[],
  cloudType?: string,
): { list: AccountSecurityGroupItem[]; fetchedAt: number | null } {
  let latest: number | null = null;
  const rows = assets.map((asset) => {
    if (typeof asset.fetched_at === "number" && Number.isFinite(asset.fetched_at)) {
      latest = latest === null ? asset.fetched_at : Math.max(latest, asset.fetched_at);
    }
    const payload = (asset.payload && typeof asset.payload === "object" ? asset.payload : {}) as Record<string, unknown>;
    return {
      ...payload,
      RegionId: payload.RegionId || payload._region_id || asset.region_id || "",
    };
  });
  return { list: normalizeSecurityGroupList(rows, cloudType), fetchedAt: latest };
}

export function AccountSecurityGroupsDialog({
  account,
  defaultRegions = [],
  cachedAssets,
  cachedNetworkAssets,
  linkedInstancesByGroup = {},
  linkedHostsByGroup,
  linkedVpcsByGroup,
  onCountChange,
  onSynced,
  onClose,
  onConfirm,
  onNotice,
}: AccountSecurityGroupsDialogProps) {
  const initialCache = useMemo(
    () => (cachedAssets ? groupsFromLocalAssets(cachedAssets, account.cloud_type) : { list: [], fetchedAt: null }),
    [account.cloud_type, cachedAssets],
  );
  const [groups, setGroups] = useState<AccountSecurityGroupItem[]>(() => initialCache.list);
  const [localNetworkAssets, setLocalNetworkAssets] = useState<LocalAsset[]>([]);
  const [cachedAt, setCachedAt] = useState<number | null>(() => initialCache.fetchedAt ?? readAccountSecurityGroupSyncedAt(account.id));
  const [dataSource, setDataSource] = useState<"cache" | "live">("cache");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [keyword, setKeyword] = useState("");
  const [regionFilter, setRegionFilter] = useState(() => readAccountSecurityGroupRegionFilter(account.id));
  const [vpcFilter, setVpcFilter] = useState("all");
  const [activeGroup, setActiveGroup] = useState<AccountSecurityGroupItem | null>(null);
  const [topologyOpen, setTopologyOpen] = useState(false);
  const [fallbackHostsByGroup, setFallbackHostsByGroup] = useState<Record<string, SecurityTestTargetHost[]>>({});
  const [fallbackVpcsByGroup, setFallbackVpcsByGroup] = useState<Record<string, { vpcId: string; vpcName: string }>>({});
  const initializedAccountRef = useRef<number | null>(null);

  useEffect(() => {
    if (cachedNetworkAssets !== undefined) return;
    let cancelled = false;
    void resourcesClient
      .listLocal({ accountId: account.id, resourceType: "network" })
      .then((rows) => {
        if (!cancelled) setLocalNetworkAssets(rows);
      })
      .catch(() => {
        // 忽略本地 VPC 缓存读取异常
      });
    return () => {
      cancelled = true;
    };
  }, [account.id, cachedNetworkAssets]);

  const resolvedNetworkAssets = cachedNetworkAssets ?? localNetworkAssets;
  const vpcLookup = useMemo(() => {
    const map = new Map<string, { id: string; name: string; cidr: string; subnetCount: number }>();
    for (const asset of resolvedNetworkAssets) {
      if (asset.account_id !== account.id || asset.resource_type !== "network") continue;
      const payload = (asset.payload || {}) as Record<string, unknown>;
      const id = text(payload.VpcId || payload.vpcID || payload.AssetId || asset.asset_key).trim();
      if (!id) continue;
      const name = text(payload.Name || payload.name || id).trim();
      const cidr = text(payload.CidrBlock || payload.CIDR || payload.cidr).trim();
      const subnets = Array.isArray(payload.Subnets) ? payload.Subnets : [];
      const countRaw = Number(payload.SubnetCount);
      const subnetCount = subnets.length || (Number.isFinite(countRaw) ? countRaw : 0);
      map.set(id, { id, name, cidr, subnetCount });
    }
    return map;
  }, [account.id, resolvedNetworkAssets]);

  useEffect(() => {
    if (linkedHostsByGroup !== undefined && linkedVpcsByGroup !== undefined) return;
    let cancelled = false;
    void resourcesClient
      .listLocal({ accountId: account.id, resourceType: "ecs" })
      .then((rows) => {
        if (cancelled) return;
        if (linkedHostsByGroup === undefined) setFallbackHostsByGroup(buildLinkedHostsByGroup(rows, account.id));
        if (linkedVpcsByGroup === undefined) setFallbackVpcsByGroup(buildLinkedVpcsByGroup(rows, account.id));
      })
      .catch(() => {
        // 忽略本地 ECS 主机 IP/VPC 兜底读取异常
      });
    return () => {
      cancelled = true;
    };
  }, [account.id, linkedHostsByGroup, linkedVpcsByGroup]);

  const resolvedHostsByGroup = linkedHostsByGroup ?? fallbackHostsByGroup;
  const resolvedVpcsByGroup = linkedVpcsByGroup ?? fallbackVpcsByGroup;

  const resolveGroupVpc = useCallback(
    (item: AccountSecurityGroupItem) => {
      const linked = resolvedVpcsByGroup[item.SecurityGroupId];
      const vpcId = item.VpcId || linked?.vpcId || "";
      const vpcInfo = vpcId ? vpcLookup.get(vpcId) : undefined;
      const name = vpcInfo?.name || item.VpcName || linked?.vpcName || vpcId;
      return {
        vpcId,
        name,
        cidr: vpcInfo?.cidr || "",
        subnetCount: vpcInfo?.subnetCount ?? 0,
      };
    },
    [resolvedVpcsByGroup, vpcLookup],
  );

  const provider = account.cloud_type === "aliyun" ? "aliyun" : account.cloud_type === "volcengine" ? "volcengine" : "ctyun";
  const regionKey = defaultRegions.join(",");

  useEffect(() => {
    setRegionFilter(readAccountSecurityGroupRegionFilter(account.id));
    setVpcFilter("all");
  }, [account.id]);

  const loadGroupsFromCloud = useCallback(async (manualRefresh: boolean) => {
    setLoading(true);
    setError("");
    try {
      const hasNetwork = account.cloud_type === "ctyun" || account.cloud_type === "volcengine";
      if (!runningInTauri && !manualRefresh) {
        const [localRows, networkRows] = await Promise.all([
          resourcesClient.listLocal({ accountId: account.id, resourceType: "security_group" }),
          hasNetwork && cachedNetworkAssets === undefined
            ? resourcesClient.listLocal({ accountId: account.id, resourceType: "network" })
            : Promise.resolve(null),
        ]);
        if (networkRows) setLocalNetworkAssets(networkRows);
        const { list, fetchedAt } = groupsFromLocalAssets(localRows, account.cloud_type);
        setGroups(list);
        if (fetchedAt !== null) {
          setCachedAt(fetchedAt);
          markAccountSecurityGroupSynced(account.id, fetchedAt);
        }
        setDataSource("cache");
        onCountChange?.(list.length);
        return;
      }

      if (runningInTauri || account.cloud_type === "volcengine") {
        const syncTypes = hasNetwork ? ["security_group", "network"] : ["security_group"];
        const syncResult = await resourcesClient.sync(account.id, syncTypes);
        const [localRows, networkRows] = await Promise.all([
          resourcesClient.listLocal({ accountId: account.id, resourceType: "security_group" }),
          hasNetwork && cachedNetworkAssets === undefined
            ? resourcesClient.listLocal({ accountId: account.id, resourceType: "network" })
            : Promise.resolve(null),
        ]);
        if (networkRows) setLocalNetworkAssets(networkRows);
        const { list, fetchedAt } = groupsFromLocalAssets(localRows, account.cloud_type);
        const now = fetchedAt ?? Date.now();
        setGroups(list);
        setCachedAt(now);
        setDataSource("live");
        const sgErrors = syncResult.errors.filter((msg) => !msg.startsWith("network:"));
        if (sgErrors.length === 0) {
          markAccountSecurityGroupSynced(account.id, now);
        } else {
          setError(sgErrors.join("；"));
        }
        onCountChange?.(list.length);
        await onSynced?.();
        if (manualRefresh && sgErrors.length === 0) {
          onNotice(`已实时同步 ${list.length} 个安全组并更新本地缓存`);
        }
        return;
      }

      const targetRegions = regionKey ? regionKey.split(",").filter(Boolean) : [""];
      const responses = await Promise.all(
        targetRegions.map((reg) =>
          serversClient.listSecurityGroups<{
            groups?: Record<string, unknown>[];
          }>(provider, {
            id: account.id,
            regionId: reg,
            instanceId: "",
            securityGroupId: null,
          }),
        ),
      );
      const list = normalizeSecurityGroupList(responses.flatMap((res) => res.groups || []), account.cloud_type);
      const now = Date.now();
      setGroups(list);
      setCachedAt(now);
      setDataSource("live");
      markAccountSecurityGroupSynced(account.id, now);
      onCountChange?.(list.length);
    } catch (reason) {
      setError(platformErrorMessage(reason, "获取安全组列表失败"));
    } finally {
      setLoading(false);
    }
  }, [account.cloud_type, account.id, onCountChange, onNotice, onSynced, provider, regionKey]);

  useEffect(() => {
    if (cachedAssets === undefined) return;
    const { list, fetchedAt } = groupsFromLocalAssets(cachedAssets, account.cloud_type);
    if (list.length > 0 || fetchedAt !== null) {
      setGroups(list);
      if (fetchedAt !== null) {
        setCachedAt(fetchedAt);
        markAccountSecurityGroupSynced(account.id, fetchedAt);
      }
      onCountChange?.(list.length);
    }
  }, [account.cloud_type, account.id, cachedAssets, onCountChange]);

  useEffect(() => {
    if (initializedAccountRef.current === account.id) return;
    initializedAccountRef.current = account.id;
    let cancelled = false;
    const init = async () => {
      // 优先展示本地 SQLite 缓存，避免每次打开重复拉取云端 API。
      let localList = initialCache.list;
      let localTime = initialCache.fetchedAt ?? readAccountSecurityGroupSyncedAt(account.id);
      if (localList.length === 0 && cachedAssets === undefined) {
        try {
          const rows = await resourcesClient.listLocal({ accountId: account.id, resourceType: "security_group" });
          if (cancelled) return;
          const parsed = groupsFromLocalAssets(rows, account.cloud_type);
          localList = parsed.list;
          localTime = parsed.fetchedAt ?? localTime;
        } catch {
          // 忽略缓存读取异常，回退实时拉取
        }
      }
      if (cancelled) return;
      if (localList.length > 0 || localTime !== null) {
        setGroups(localList);
        setCachedAt(localTime);
        setDataSource("cache");
        onCountChange?.(localList.length);
        return;
      }
      await loadGroupsFromCloud(false);
    };
    void init();
    return () => {
      cancelled = true;
    };
  }, [account.cloud_type, account.id, cachedAssets, initialCache.fetchedAt, initialCache.list, loadGroupsFromCloud, onCountChange]);

  const regions = useMemo(() => {
    const map = new Map<string, { id: string; label: string; count: number }>();
    for (const item of groups) {
      if (!item.RegionId) continue;
      const existing = map.get(item.RegionId);
      const label = item.RegionName || item.RegionId;
      if (existing) {
        existing.count += 1;
        if (existing.label === existing.id && label !== existing.id) {
          existing.label = label;
        }
      } else {
        map.set(item.RegionId, { id: item.RegionId, label, count: 1 });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.label.localeCompare(b.label, "zh-CN"));
  }, [groups]);

  useEffect(() => {
    if (loading || groups.length === 0 || regionFilter === "all") return;
    if (!regions.some((region) => region.id === regionFilter)) {
      setRegionFilter("all");
      saveAccountSecurityGroupRegionFilter(account.id, "all");
    }
  }, [account.id, groups.length, loading, regionFilter, regions]);

  const vpcs = useMemo(() => {
    const map = new Map<string, { id: string; label: string; count: number }>();
    for (const item of groups) {
      if (regionFilter !== "all" && item.RegionId !== regionFilter) continue;
      const vpc = resolveGroupVpc(item);
      if (!vpc.vpcId) continue;
      const label = vpc.cidr ? `${vpc.name} (${vpc.cidr})` : vpc.name;
      const existing = map.get(vpc.vpcId);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(vpc.vpcId, { id: vpc.vpcId, label, count: 1 });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.label.localeCompare(b.label, "zh-CN"));
  }, [groups, regionFilter, resolveGroupVpc]);

  useEffect(() => {
    if (vpcFilter === "all") return;
    if (!vpcs.some((vpc) => vpc.id === vpcFilter)) {
      setVpcFilter("all");
    }
  }, [vpcFilter, vpcs]);

  const filteredGroups = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    return groups
      .filter((item) => {
        if (regionFilter !== "all" && item.RegionId !== regionFilter) return false;
        const vpc = resolveGroupVpc(item);
        if (vpcFilter !== "all" && vpc.vpcId !== vpcFilter) return false;
        if (!query) return true;
        return [
          item.SecurityGroupName,
          item.SecurityGroupId,
          item.Description,
          item.ProjectId,
          item.RegionId,
          item.RegionName,
          vpc.vpcId,
          vpc.name,
          vpc.cidr,
        ].some((field) => field.toLowerCase().includes(query));
      })
      .sort((a, b) => {
        const aLinked = (linkedInstancesByGroup[a.SecurityGroupId]?.length ?? 0) > 0 ? 1 : 0;
        const bLinked = (linkedInstancesByGroup[b.SecurityGroupId]?.length ?? 0) > 0 ? 1 : 0;
        return bLinked - aLinked;
      });
  }, [groups, keyword, regionFilter, vpcFilter, resolveGroupVpc, linkedInstancesByGroup]);

  const copyId = async (id: string) => {
    try {
      await navigator.clipboard.writeText(id);
      onNotice(`已复制安全组 ID：${id}`);
    } catch {
      onNotice("复制失败，请手动复制");
    }
  };

  return (
    <>
      <SharedDialog
        sizeStorageKey="features/servers/account-security-groups-dialog"
        title="安全组"
        subtitle={account.account_name}
        className="account-sg-dialog"
        onClose={onClose}
        headerActions={
          <>
            <button
              type="button"
              className="secondary"
              onClick={() => setTopologyOpen(true)}
              title="查看该账号安全组并集与服务器流量拓扑图"
            >
              <Network size={13} aria-hidden="true" />
              拓扑图
            </button>
            <button
              type="button"
              className="secondary"
              disabled={loading}
              onClick={() => void loadGroupsFromCloud(true)}
              title="从云端实时拉取最新安全组并更新本地缓存"
            >
              <RefreshCw size={13} className={loading ? "spin" : ""} aria-hidden="true" />
              {loading ? "拉取中…" : "实时拉取"}
            </button>
          </>
        }
      >
        <div className="account-sg-panel">
          <div className="account-sg-toolbar">
            <div className="account-sg-summary">
              <span className="account-sg-count">
                共 <strong>{filteredGroups.length}</strong>
                {keyword.trim() || regionFilter !== "all" ? ` / ${groups.length}` : ""} 个安全组
              </span>
              <span className="account-sg-cache-note">
                {loading
                  ? "正在同步云端安全组…"
                  : dataSource === "live"
                    ? `已实时同步并缓存${cachedAt ? ` · ${formatAssetDate(cachedAt)}` : ""}`
                    : cachedAt
                      ? `本地缓存 · 更新于 ${formatAssetDate(cachedAt)}`
                      : "本地缓存"}
              </span>
            </div>
            <div className="account-sg-toolbar-right">
              {regions.length > 1 ? (
                <select
                  aria-label="按地域筛选安全组"
                  value={regionFilter}
                  onChange={(event) => {
                    const next = event.target.value;
                    setRegionFilter(next);
                    saveAccountSecurityGroupRegionFilter(account.id, next);
                  }}
                >
                  <option value="all">全部地域 ({regions.length})</option>
                  {regions.map((region) => (
                    <option key={region.id} value={region.id}>
                      {region.label} ({region.count})
                    </option>
                  ))}
                </select>
              ) : null}
              {vpcs.length > 1 ? (
                <select
                  aria-label="按 VPC 筛选安全组"
                  value={vpcFilter}
                  onChange={(event) => setVpcFilter(event.target.value)}
                >
                  <option value="all">全部 VPC ({vpcs.length})</option>
                  {vpcs.map((vpc) => (
                    <option key={vpc.id} value={vpc.id}>
                      {vpc.label} ({vpc.count})
                    </option>
                  ))}
                </select>
              ) : null}
              <label className="server-search">
                <Search size={14} aria-hidden="true" />
                <input
                  aria-label="搜索安全组名称或 ID"
                  value={keyword}
                  onChange={(event) => setKeyword(event.target.value)}
                  placeholder="请输入名称 / ID / 描述"
                />
                {keyword ? (
                  <button
                    type="button"
                    aria-label="清除搜索"
                    onClick={() => setKeyword("")}
                  >
                    <X size={13} />
                  </button>
                ) : null}
              </label>
            </div>
          </div>

          {error ? (
            <div className="account-sg-error" role="alert">
              {error}
            </div>
          ) : null}

          {loading && groups.length === 0 ? (
            <div className="account-sg-empty">正在加载安全组列表…</div>
          ) : filteredGroups.length === 0 ? (
            <div className="account-sg-empty">
              <Shield size={28} aria-hidden="true" />
              <p>{keyword.trim() ? `未找到匹配「${keyword.trim()}」的安全组` : "该账号下暂无安全组"}</p>
            </div>
          ) : (
            <div className="account-sg-table-wrap">
              <table className="account-sg-table">
                <thead>
                  <tr>
                    <th>安全组名称</th>
                    <th>地域</th>
                    <th>所属 VPC</th>
                    <th>ID</th>
                    <th className="is-num">相关云主机</th>
                    <th>{account.cloud_type === "aliyun" ? "资源组" : account.cloud_type === "volcengine" ? "所属项目" : "企业项目"}</th>
                    <th>描述</th>
                    <th>创建时间</th>
                    <th className="is-ops">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredGroups.map((item) => (
                    <tr key={`${item.RegionId}:${item.SecurityGroupId}`}>
                      <td data-label="安全组名称">
                        <button
                          type="button"
                          className="account-sg-name-btn"
                          onClick={() => setActiveGroup(item)}
                          title="点击查看或管理安全组规则"
                        >
                          {item.SecurityGroupName}
                        </button>
                      </td>
                      <td
                        data-label="地域"
                        title={
                          item.RegionName && item.RegionName !== item.RegionId
                            ? `${item.RegionName} (${item.RegionId})`
                            : undefined
                        }
                      >
                        {item.RegionName || item.RegionId || "-"}
                      </td>
                      <td data-label="所属 VPC">
                        {(() => {
                          const vpc = resolveGroupVpc(item);
                          if (!vpc.vpcId) return "-";
                          const titleParts = [
                            vpc.name,
                            vpc.cidr ? `网段 ${vpc.cidr}` : "",
                            vpc.subnetCount ? `${vpc.subnetCount} 个子网` : "",
                            `ID: ${vpc.vpcId}`,
                          ].filter(Boolean);
                          return (
                            <span title={titleParts.join(" · ")}>
                              {vpc.name}
                              {vpc.cidr ? <small style={{ display: "block", color: "var(--jb-muted)", fontSize: "11px" }}>{vpc.cidr}</small> : null}
                            </span>
                          );
                        })()}
                      </td>
                      <td data-label="ID">
                        <div className="account-sg-id-cell">
                          <code>{item.SecurityGroupId}</code>
                          <button
                            type="button"
                            className="account-sg-copy-btn"
                            title="复制安全组 ID"
                            aria-label={`复制安全组 ID ${item.SecurityGroupId}`}
                            onClick={() => void copyId(item.SecurityGroupId)}
                          >
                            <Copy size={12} />
                          </button>
                        </div>
                      </td>
                      <td className="is-num" data-label="相关云主机">
                        {(() => {
                          const linked = linkedInstancesByGroup[item.SecurityGroupId] || [];
                          const count = linked.length > 0 ? linked.length : item.InstanceCount;
                          if (count === null) return "-";
                          return (
                            <span title={linked.length > 0 ? linked.join("、") : undefined}>
                              {count}
                            </span>
                          );
                        })()}
                      </td>
                      <td data-label={account.cloud_type === "aliyun" ? "资源组" : account.cloud_type === "volcengine" ? "所属项目" : "企业项目"}>{!item.ProjectId || item.ProjectId === "0" ? "default" : item.ProjectId}</td>
                      <td className="account-sg-desc" data-label="描述" title={item.Description}>
                        {item.Description || "-"}
                      </td>
                      <td className="account-sg-time" data-label="创建时间">{formatCreateTime(item.CreateTime)}</td>
                      <td className="is-ops" data-label="操作">
                        <button
                          type="button"
                          className="account-sg-action-link"
                          onClick={() => setActiveGroup(item)}
                        >
                          管理规则
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </SharedDialog>

      {activeGroup ? (
        <SecurityGroupDialog
          account={account}
          regionId={activeGroup.RegionId}
          instanceId=""
          initialSecurityGroupId={activeGroup.SecurityGroupId}
          targetHostsByGroup={resolvedHostsByGroup}
          onClose={() => setActiveGroup(null)}
          onConfirm={onConfirm}
          onNotice={onNotice}
        />
      ) : null}

      {topologyOpen ? (
        <SecurityTopologyDialog
          account={account}
          securityGroupAssets={cachedAssets}
          networkAssets={resolvedNetworkAssets}
          initialRegionId={regionFilter !== "all" ? regionFilter : undefined}
          initialVpcId={vpcFilter !== "all" ? vpcFilter : undefined}
          onClose={() => setTopologyOpen(false)}
        />
      ) : null}
    </>
  );
}
