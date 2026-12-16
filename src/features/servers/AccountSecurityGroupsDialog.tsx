import { useCallback, useEffect, useMemo, useState } from "react";
import { Copy, RefreshCw, Search, Shield, X } from "lucide-react";
import { platformErrorMessage } from "../../platform/api";
import { serversClient } from "../../platform/clients";
import { SharedDialog } from "../../shared/SharedDialog";
import type { Account, LocalAsset } from "../../shared/types";
import { SecurityGroupDialog } from "./SecurityDialogs";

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
  /** 本地缓存 ECS 实例按安全组 ID 聚合的关联主机名称列表 */
  linkedInstancesByGroup?: Record<string, string[]>;
  onCountChange?: (count: number) => void;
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

export function AccountSecurityGroupsDialog({
  account,
  defaultRegions = [],
  linkedInstancesByGroup = {},
  onCountChange,
  onClose,
  onConfirm,
  onNotice,
}: AccountSecurityGroupsDialogProps) {
  const [groups, setGroups] = useState<AccountSecurityGroupItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [keyword, setKeyword] = useState("");
  const [regionFilter, setRegionFilter] = useState("all");
  const [activeGroup, setActiveGroup] = useState<AccountSecurityGroupItem | null>(null);

  const provider = account.cloud_type === "aliyun" ? "aliyun" : "ctyun";
  const regionKey = defaultRegions.join(",");

  const loadGroups = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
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
      const rawList = responses.flatMap((res) => res.groups || []);
      const seen = new Set<string>();
      const list = rawList
        .map((raw) => {
          const countRaw = raw.InstanceCount;
          const count =
            typeof countRaw === "number" && Number.isFinite(countRaw) ? countRaw : null;
          return {
            SecurityGroupId: text(raw.SecurityGroupId),
            SecurityGroupName: text(raw.SecurityGroupName || raw.SecurityGroupId),
            Description: text(raw.Description),
            VpcId: text(raw.VpcId),
            RegionId: text(raw.RegionId),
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
      setGroups(list);
      onCountChange?.(list.length);
    } catch (reason) {
      setError(platformErrorMessage(reason, "获取安全组列表失败"));
    } finally {
      setLoading(false);
    }
  }, [account.id, provider, regionKey, onCountChange]);

  useEffect(() => {
    void loadGroups();
  }, [loadGroups]);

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
            onClick={() => void loadGroups()}
          >
            <RefreshCw size={13} className={loading ? "spin" : ""} aria-hidden="true" />
            刷新
          </button>
        }
      >
        <div className="account-sg-panel">
          <div className="account-sg-toolbar">
            <span className="account-sg-count">
              共 <strong>{filteredGroups.length}</strong>
              {keyword.trim() || regionFilter !== "all" ? ` / ${groups.length}` : ""} 个安全组
            </span>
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
