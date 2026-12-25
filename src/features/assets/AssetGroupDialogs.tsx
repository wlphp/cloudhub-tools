import { useEffect, useState, type FormEvent } from "react";
import { Check, FolderOpen, FolderPlus, Pencil, Plus, RotateCcw, Trash2, X } from "lucide-react";
import { SharedDialog } from "../../shared/SharedDialog";
import { GroupNameInput } from "../../shared/GroupNameInput";

export const UNGROUPED_ASSET_LABEL = "未分组";

export interface ResolvedAssetGroup {
  group: string;
  isCustom: boolean;
  accountGroup: string;
}

export function normalizeAssetGroupName(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed === UNGROUPED_ASSET_LABEL) return "";
  return trimmed.slice(0, 40);
}

/**
 * 解析资产最终生效的分组：
 * - 若 assetGroups 中存在该资产键，优先使用自定义值（空串代表显式设为「未分组」）；
 * - 否则回退继承所属账号的分组；若账号也未分组，则归入「未分组」。
 */
export function resolveAssetGroup(
  assetKey: string,
  accountGroupName: string | null | undefined,
  assetGroups: Record<string, string>,
): ResolvedAssetGroup {
  const accountGroup = normalizeAssetGroupName(accountGroupName || "");
  if (Object.prototype.hasOwnProperty.call(assetGroups, assetKey)) {
    const custom = normalizeAssetGroupName(assetGroups[assetKey] || "");
    return {
      group: custom || UNGROUPED_ASSET_LABEL,
      isCustom: true,
      accountGroup: accountGroup || UNGROUPED_ASSET_LABEL,
    };
  }
  return {
    group: accountGroup || UNGROUPED_ASSET_LABEL,
    isCustom: false,
    accountGroup: accountGroup || UNGROUPED_ASSET_LABEL,
  };
}

export function assetTypeBadgeTone(resourceType: string): string {
  switch (resourceType) {
    case "ecs":
    case "swas":
    case "k8s":
      return "compute";
    case "domain":
    case "esa":
    case "tunnel":
      return "domain";
    case "oss":
    case "block_storage":
    case "snapshot":
      return "storage";
    case "rds":
    case "redis":
      return "database";
    case "workers":
    case "pages":
      return "edge";
    case "security_group":
    case "firewall":
    case "network":
    case "reserved_ip":
    case "load_balancer":
      return "network";
    default:
      return "default";
  }
}

export function assetStatusBadgeTone(rawStatus: unknown, formattedStatus: string): "running" | "stopped" | "warning" | "neutral" {
  const text = `${String(rawStatus ?? "")} ${formattedStatus}`.toLowerCase();
  if (!text.trim() || formattedStatus === "—" || formattedStatus === "-") return "neutral";
  if (/(running|active|normal|online|available|ok|运行中|正常|已启用|启用|生效|已激活|健康)/.test(text)) return "running";
  if (/(stopped|stop|inactive|offline|error|failed|expired|deleted|disabled|已停止|停止|关机|异常|失败|已过期|禁用|停用)/.test(text)) return "stopped";
  if (/(starting|stopping|rebooting|pending|creating|updating|warning|启动中|停止中|重启中|处理中|创建中|待|即将)/.test(text)) return "warning";
  return "neutral";
}

export interface AssetGroupSummaryItem {
  name: string;
  count: number;
  isCustomDefined: boolean;
  hasCustomAssignments: boolean;
  expiringCount: number;
}

export function AssetGroupAssignDialog({
  assetCount,
  assetLabel,
  currentGroup,
  isCustom,
  accountGroup,
  groups,
  onSave,
  onResetToAccount,
  onClose,
}: {
  assetCount: number;
  assetLabel?: string;
  currentGroup: string;
  isCustom: boolean;
  accountGroup?: string;
  groups: string[];
  onSave: (groupName: string) => void;
  onResetToAccount?: () => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(currentGroup === UNGROUPED_ASSET_LABEL ? "" : currentGroup);

  useEffect(() => {
    setDraft(currentGroup === UNGROUPED_ASSET_LABEL ? "" : currentGroup);
  }, [currentGroup]);

  const selectableGroups = groups.filter((item) => item && item !== UNGROUPED_ASSET_LABEL);
  const title = assetCount > 1 ? `批量设置分组（已选 ${assetCount} 项）` : "设置资产分组";
  const subtitle = assetCount > 1
    ? "将所选资产统一归入指定分组；留空则设为「未分组」。"
    : assetLabel
      ? `为「${assetLabel}」指定独立资产分组，不修改所属云账号分组。`
      : "为该资产指定独立分组，留空则设为「未分组」。";

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    onSave(normalizeAssetGroupName(draft));
  }

  return (
    <SharedDialog
      title={title}
      subtitle={subtitle}
      icon={<FolderPlus size={18} />}
      size="small"
      sizeStorageKey="assets:group-assign"
      className="asset-group-assign-dialog"
      closeLabel="关闭分组设置"
      onClose={onClose}
      onSubmit={handleSubmit}
      footer={
        <>
          {onResetToAccount && (isCustom || assetCount > 1) && (
            <button
              type="button"
              className="secondary asset-group-reset-btn"
              title={accountGroup ? `恢复跟随账号分组（${accountGroup}）` : "清除自定义分组覆盖，恢复跟随账号默认分组"}
              onClick={onResetToAccount}
            >
              <RotateCcw size={13} aria-hidden="true" />
              恢复跟随账号
            </button>
          )}
          <span className="asset-group-dialog-spacer" />
          <button type="button" className="secondary" onClick={onClose}>取消</button>
          <button type="submit" className="primary">保存分组</button>
        </>
      }
    >
      <div className="asset-group-assign-body">
        <label className="asset-group-field">
          <span>目标分组</span>
          <GroupNameInput
            groups={selectableGroups}
            value={draft}
            autoFocus
            maxLength={40}
            placeholder="选择已有分组或输入新分组名（留空为未分组）"
            onChange={(event) => setDraft(event.target.value)}
          />
        </label>
        {selectableGroups.length > 0 && (
          <div className="asset-group-quick-picks">
            <span className="asset-group-quick-label">快速选择</span>
            <div className="asset-group-quick-chips">
              {selectableGroups.map((group) => (
                <button
                  key={group}
                  type="button"
                  className={`asset-group-pick-chip${draft.trim() === group ? " is-selected" : ""}`}
                  aria-pressed={draft.trim() === group}
                  onClick={() => setDraft(group)}
                >
                  <FolderOpen size={12} aria-hidden="true" />
                  <span>{group}</span>
                </button>
              ))}
              <button
                type="button"
                className={`asset-group-pick-chip${draft.trim() === "" ? " is-selected" : ""}`}
                aria-pressed={draft.trim() === ""}
                onClick={() => setDraft("")}
              >
                <span>{UNGROUPED_ASSET_LABEL}</span>
              </button>
            </div>
          </div>
        )}
        {assetCount === 1 && accountGroup && (
          <p className="asset-group-hint">
            所属账号默认分组：<strong>{accountGroup}</strong>
            {isCustom ? "（当前已单独覆盖）" : "（当前自动继承）"}
          </p>
        )}
      </div>
    </SharedDialog>
  );
}

export function AssetGroupManageDialog({
  groups,
  onCreate,
  onRename,
  onDelete,
  onClose,
}: {
  groups: AssetGroupSummaryItem[];
  onCreate: (name: string) => string | null;
  onRename: (oldName: string, newName: string) => string | null;
  onDelete: (name: string) => void;
  onClose: () => void;
}) {
  const [newName, setNewName] = useState("");
  const [editingGroup, setEditingGroup] = useState<string | null>(null);
  const [editingValue, setEditingValue] = useState("");
  const [error, setError] = useState("");

  const namedGroups = groups.filter((item) => item.name !== UNGROUPED_ASSET_LABEL);
  const ungrouped = groups.find((item) => item.name === UNGROUPED_ASSET_LABEL);

  function handleCreate(event: FormEvent) {
    event.preventDefault();
    const cleaned = normalizeAssetGroupName(newName);
    if (!cleaned) {
      setError("请输入有效的分组名称（不能为“未分组”）");
      return;
    }
    const err = onCreate(cleaned);
    if (err) {
      setError(err);
      return;
    }
    setNewName("");
    setError("");
  }

  function commitRename(oldName: string) {
    const cleaned = normalizeAssetGroupName(editingValue);
    if (!cleaned) {
      setError("分组名称不能为空或“未分组”");
      return;
    }
    if (cleaned === oldName) {
      setEditingGroup(null);
      setError("");
      return;
    }
    const err = onRename(oldName, cleaned);
    if (err) {
      setError(err);
      return;
    }
    setEditingGroup(null);
    setError("");
  }

  return (
    <SharedDialog
      title="管理资产分组"
      subtitle="创建、重命名或删除本地资产分组；未单独分组的资产会自动继承所属账号分组。"
      icon={<FolderOpen size={18} />}
      size="small"
      sizeStorageKey="assets:group-manage"
      className="asset-group-manage-dialog"
      closeLabel="关闭分组管理"
      onClose={onClose}
      footer={<button type="button" className="primary" onClick={onClose}>完成</button>}
    >
      <div className="asset-group-manage-body">
        <form className="asset-group-create-row" onSubmit={handleCreate}>
          <input
            value={newName}
            maxLength={40}
            aria-label="新建分组名称"
            placeholder="输入新分组名称，如：生产核心 / 测试环境 / 客户A"
            onChange={(event) => { setNewName(event.target.value); if (error) setError(""); }}
          />
          <button type="submit" className="primary" disabled={!newName.trim()}>
            <Plus size={14} aria-hidden="true" />
            新建分组
          </button>
        </form>
        {error && <p className="asset-group-error" role="alert">{error}</p>}
        <div className="asset-group-manage-list" role="list" aria-label="资产分组列表">
          {namedGroups.length === 0 ? (
            <div className="asset-group-manage-empty">
              <FolderOpen size={22} aria-hidden="true" />
              <span>暂无自定义分组，请在上方新建，或直接点击资产行中的分组标签分配。</span>
            </div>
          ) : (
            namedGroups.map((item) => {
              const isEditing = editingGroup === item.name;
              const canDelete = item.isCustomDefined || item.hasCustomAssignments;
              return (
                <div className="asset-group-manage-row" role="listitem" key={item.name}>
                  {isEditing ? (
                    <div className="asset-group-rename-form">
                      <input
                        value={editingValue}
                        maxLength={40}
                        autoFocus
                        aria-label={`重命名分组 ${item.name}`}
                        onChange={(event) => { setEditingValue(event.target.value); if (error) setError(""); }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") { event.preventDefault(); commitRename(item.name); }
                          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setEditingGroup(null); setError(""); }
                        }}
                      />
                      <button type="button" className="asset-group-icon-btn is-confirm" title="保存名称" aria-label="保存名称" onClick={() => commitRename(item.name)}>
                        <Check size={14} aria-hidden="true" />
                      </button>
                      <button type="button" className="asset-group-icon-btn" title="取消重命名" aria-label="取消重命名" onClick={() => { setEditingGroup(null); setError(""); }}>
                        <X size={14} aria-hidden="true" />
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="asset-group-manage-info">
                        <FolderOpen size={14} aria-hidden="true" />
                        <strong>{item.name}</strong>
                        <span className="asset-group-manage-count">{item.count} 项</span>
                        {!item.isCustomDefined && !item.hasCustomAssignments && (
                          <span className="asset-group-origin-tag" title="来自账号分组">账号分组</span>
                        )}
                      </div>
                      <div className="asset-group-manage-actions">
                        <button
                          type="button"
                          className="asset-group-icon-btn"
                          title="重命名分组"
                          aria-label={`重命名分组 ${item.name}`}
                          onClick={() => { setEditingGroup(item.name); setEditingValue(item.name); setError(""); }}
                        >
                          <Pencil size={13} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="asset-group-icon-btn is-danger"
                          disabled={!canDelete}
                          title={canDelete ? "移除自定义分组（资产将恢复跟随所属账号分组）" : "该分组仅由云账号继承产生，请在账号管理中调整"}
                          aria-label={`删除分组 ${item.name}`}
                          onClick={() => onDelete(item.name)}
                        >
                          <Trash2 size={13} aria-hidden="true" />
                        </button>
                      </div>
                    </>
                  )}
                </div>
              );
            })
          )}
          {ungrouped && (
            <div className="asset-group-manage-row is-system" role="listitem">
              <div className="asset-group-manage-info">
                <FolderOpen size={14} aria-hidden="true" />
                <strong>{UNGROUPED_ASSET_LABEL}</strong>
                <span className="asset-group-manage-count">{ungrouped.count} 项</span>
                <span className="asset-group-origin-tag">默认</span>
              </div>
            </div>
          )}
        </div>
      </div>
    </SharedDialog>
  );
}
