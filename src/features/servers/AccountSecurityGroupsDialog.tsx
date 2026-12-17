import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Copy, RefreshCw, Search, Shield, X } from "lucide-react";
import { platformErrorMessage, runningInTauri } from "../../platform/api";
import { resourcesClient, serversClient } from "../../platform/clients";
import { SharedDialog } from "../../shared/SharedDialog";
import { formatAssetDate } from "../../shared/utils/display";
import type { Account, LocalAsset } from "../../shared/types";
import { SecurityGroupDialog } from "./SecurityDialogs";

const SECURITY_GROUP_SYNCED_AT_KEY = "cloudhub.account-security-group-synced-at";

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
  if (account.cloud_type === "aliyun") return [];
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

export function buildLinkedInstancesByGroup(
  assets: LocalAsset[],
  accountId: number,
  assetDisplayNames: Record<string, string> = {},
): Record<string, string[]> {
  const map: Record<string, string[]> = {};
  const addIds = (sgIds: Set<string>, raw: unknown) => {
    if (typeof raw === "string" && raw.trim()) sgIds.add(raw.trim());
    else if (Array.isArray(raw)) {
      for (const item of raw) addIds(sgIds, item);
    } else if (raw && typeof raw === "object") {
      const nested = (raw as Record<string, unknown>).SecurityGroupId;
      if (nested !== undefined) addIds(sgIds, nested);
    }
  };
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
    const sgIds = new Set<string>();
    addIds(sgIds, payload.SecurityGroupIds);
    const netIfs = (payload.NetworkInterfaces as Record<string, unknown> | undefined)?.NetworkInterface;
    const netIfList = Array.isArray(netIfs) ? netIfs : netIfs && typeof netIfs === "object" ? [netIfs] : [];
    for (const iface of netIfList) {
      if (iface && typeof iface === "object") {
        addIds(sgIds, (iface as Record<string, unknown>).SecurityGroupIds);
      }
    }
    const secGroupList = Array.isArray(payload.secGroupList) ? payload.secGroupList : [];
    for (const entry of secGroupList) {
      if (entry && typeof entry === "object") {
        addIds(sgIds, (entry as Record<string, unknown>).securityGroupID);
      }
    }
    const nics = Array.isArray(payload.networkCardList) ? payload.networkCardList : [];
    for (const nic of nics) {
      if (nic && typeof nic === "object") {
        addIds(sgIds, (nic as Record<string, unknown>).securityGroup);
      }
    }
    for (const sgId of sgIds) {
      if (!map[sgId]) map[sgId] = [];
      if (!map[sgId].includes(hostName)) map[sgId].push(hostName);
    }
  }
  return map;
}

interface AccountSecurityGroupItem {
  SecurityGroupId: string;
  SecurityGroupName: string;
  Description: string;
  VpcId: string;
  RegionId: string;
  CreateTime: string;
  ProjectId: string;
  InstanceCount: number | null;
}

interface AccountSecurityGroupsDialogProps {
  account: Account;
  defaultRegions?: string[];
  /** 本地 SQLite 中缓存的安全组资产列表 */
  cachedAssets?: LocalAsset[];
  /** 本地缓存 ECS 实例按安全组 ID 聚合的关联主机名称列表 */
  linkedInstancesByGroup?: Record<string, string[]>;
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

function normalizeSecurityGroupList(rawList: Record<string, unknown>[]): AccountSecurityGroupItem[] {
  const seen = new Set<string>();
  return rawList
    .map((raw) => {
      const countRaw = raw.InstanceCount;
      const count =
        typeof countRaw === "number" && Number.isFinite(countRaw) ? countRaw : null;
      return {
        SecurityGroupId: text(raw.SecurityGroupId),
        SecurityGroupName: text(raw.SecurityGroupName || raw.SecurityGroupId),
        Description: text(raw.Description),
        VpcId: text(raw.VpcId),
        RegionId: text(raw.RegionId || raw._region_id),
        CreateTime: text(raw.CreateTime),
        ProjectId: text(raw.ProjectId || "default"),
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

function groupsFromLocalAssets(assets: LocalAsset[]): { list: AccountSecurityGroupItem[]; fetchedAt: number | null } {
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
  return { list: normalizeSecurityGroupList(rows), fetchedAt: latest };
}

export function AccountSecurityGroupsDialog({
  account,
  defaultRegions = [],
  cachedAssets,
  linkedInstancesByGroup = {},
  onCountChange,
  onSynced,
  onClose,
  onConfirm,
  onNotice,
}: AccountSecurityGroupsDialogProps) {
  const initialCache = useMemo(
    () => (cachedAssets ? groupsFromLocalAssets(cachedAssets) : { list: [], fetchedAt: null }),
    [cachedAssets],
  );
  const [groups, setGroups] = useState<AccountSecurityGroupItem[]>(() => initialCache.list);
  const [cachedAt, setCachedAt] = useState<number | null>(() => initialCache.fetchedAt ?? readAccountSecurityGroupSyncedAt(account.id));
  const [dataSource, setDataSource] = useState<"cache" | "live">("cache");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [keyword, setKeyword] = useState("");
  const [regionFilter, setRegionFilter] = useState("all");
  const [activeGroup, setActiveGroup] = useState<AccountSecurityGroupItem | null>(null);
  const initializedAccountRef = useRef<number | null>(null);

  const provider = account.cloud_type === "aliyun" ? "aliyun" : "ctyun";
  const regionKey = defaultRegions.join(",");

  const loadGroupsFromCloud = useCallback(async (manualRefresh: boolean) => {
    setLoading(true);
    setError("");
    try {
      if (runningInTauri) {
        const syncResult = await resourcesClient.sync(account.id, ["security_group"]);
        const localRows = await resourcesClient.listLocal({ accountId: account.id, resourceType: "security_group" });
        const { list, fetchedAt } = groupsFromLocalAssets(localRows);
        const now = fetchedAt ?? Date.now();
        setGroups(list);
        setCachedAt(now);
        setDataSource("live");
        if (syncResult.errors.length === 0) {
          markAccountSecurityGroupSynced(account.id, now);
        } else {
          setError(syncResult.errors.join("；"));
        }
        onCountChange?.(list.length);
        await onSynced?.();
        if (manualRefresh && syncResult.errors.length === 0) {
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
      const list = normalizeSecurityGroupList(responses.flatMap((res) => res.groups || []));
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
  }, [account.id, onCountChange, onNotice, onSynced, provider, regionKey]);

  useEffect(() => {
    if (cachedAssets === undefined) return;
    const { list, fetchedAt } = groupsFromLocalAssets(cachedAssets);
    if (list.length > 0 || fetchedAt !== null) {
      setGroups(list);
      if (fetchedAt !== null) {
        setCachedAt(fetchedAt);
        markAccountSecurityGroupSynced(account.id, fetchedAt);
      }
      onCountChange?.(list.length);
    }
  }, [account.id, cachedAssets, onCountChange]);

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
          const parsed = groupsFromLocalAssets(rows);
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
  }, [account.id, cachedAssets, initialCache.fetchedAt, initialCache.list, loadGroupsFromCloud, onCountChange]);

  const regions = useMemo(() => {
    const seen = new Set<string>();
    for (const item of groups) {
      if (item.RegionId) seen.add(item.RegionId);
    }
    return Array.from(seen);
  }, [groups]);

  const filteredGroups = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    return groups
      .filter((item) => {
        if (regionFilter !== "all" && item.RegionId !== regionFilter) return false;
        if (!query) return true;
        return [
          item.SecurityGroupName,
          item.SecurityGroupId,
          item.Description,
          item.ProjectId,
          item.RegionId,
        ].some((field) => field.toLowerCase().includes(query));
      })
      .sort((a, b) => {
        const aLinked = (linkedInstancesByGroup[a.SecurityGroupId]?.length ?? 0) > 0 ? 1 : 0;
        const bLinked = (linkedInstancesByGroup[b.SecurityGroupId]?.length ?? 0) > 0 ? 1 : 0;
        return bLinked - aLinked;
      });
  }, [groups, keyword, regionFilter, linkedInstancesByGroup]);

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
                  onChange={(event) => setRegionFilter(event.target.value)}
                >
                  <option value="all">全部地域 ({regions.length})</option>
                  {regions.map((region) => (
                    <option key={region} value={region}>
                      {region}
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
                    <th>ID</th>
                    <th className="is-num">相关云主机</th>
                    <th>{account.cloud_type === "aliyun" ? "资源组" : "企业项目"}</th>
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
                      <td data-label="地域">{item.RegionId || "-"}</td>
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
                      <td data-label={account.cloud_type === "aliyun" ? "资源组" : "企业项目"}>{!item.ProjectId || item.ProjectId === "0" ? "default" : item.ProjectId}</td>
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
          onClose={() => setActiveGroup(null)}
          onConfirm={onConfirm}
          onNotice={onNotice}
        />
      ) : null}
    </>
  );
}
