import { useMemo, useState, type ReactNode } from "react";
import {
  Bot,
  Cloud,
  GitBranch,
  KeyRound,
  Monitor,
  NotebookPen,
  RotateCcw,
  Search,
  ShieldCheck,
  Terminal,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";
import { ConfirmDialog } from "./ConfirmDialog";

/** Credential retention options offered in the settings panel. */
const SCRUB_DAY_OPTIONS = [
  { value: 0, label: "永久保留" },
  { value: 7, label: "7 天" },
  { value: 30, label: "30 天" },
  { value: 90, label: "90 天" },
  { value: 365, label: "1 年" },
];

export type TrashKind = {
  /** Stable machine id, e.g. `notes`. */
  id: string;
  label: string;
  items: TrashItem[];
};

type TrashItem = {
  id: string;
  title: string;
  detail?: string;
  deletedAt: number;
};

export type TrashActions = {
  restore: (kindId: string, ids: string[]) => Promise<void>;
  purge: (kindId: string, ids: string[]) => Promise<void>;
  /** Called after a successful restore so the host can close the panel. */
  onRestored?: (kindId: string, count: number) => void;
};

const KIND_ICONS: Record<string, ReactNode> = {
  panel_connections: <Monitor size={14} aria-hidden="true" />,
  managed_hosts: <Terminal size={14} aria-hidden="true" />,
  flow_connections: <GitBranch size={14} aria-hidden="true" />,
  memo_notes: <NotebookPen size={14} aria-hidden="true" />,
  notes: <NotebookPen size={14} aria-hidden="true" />,
  cloud_accounts: <Cloud size={14} aria-hidden="true" />,
  certificates: <ShieldCheck size={14} aria-hidden="true" />,
  authenticator_entries: <KeyRound size={14} aria-hidden="true" />,
  codex_accounts: <Bot size={14} aria-hidden="true" />,
};

function formatWhen(timestamp: number): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * Shared recycle bin surface. Every soft-deleted data type renders one entry in
 * `kinds`; the panel groups them, and restore/purge dispatch back through the
 * owning feature so each type keeps its own command contract.
 */
export function RecycleBin({ kinds, actions, busy, hideHeader, onClose, scrubDays, onScrubDaysChange, onScrubNow, scrubbedNow }: {
  kinds: TrashKind[];
  actions: TrashActions;
  busy: boolean;
  /** Hide the inner heading when hosted inside a dialog that already shows title + subtitle. */
  hideHeader?: boolean;
  /** Provided by dialog hosts; inline embeds render without a close button. */
  onClose?: () => void;
  /** Credential retention in days; `0` keeps them forever. */
  scrubDays?: number;
  onScrubDaysChange?: (days: number) => void;
  onScrubNow?: () => void;
  /** Rows whose credentials were cleared by the last list call. */
  scrubbedNow?: number;
}) {
  const [selected, setSelected] = useState<Record<string, Set<string>>>({});
  const [error, setError] = useState("");
  const [keyword, setKeyword] = useState("");
  const [activeKind, setActiveKind] = useState<string>("all");
  const [working, setWorking] = useState(false);
  const [pendingPurge, setPendingPurge] = useState<{ batches: { kindId: string; ids: string[] }[]; totalCount: number; message: string } | null>(null);
  const disabled = busy || working;
  const nonEmptyKinds = useMemo(() => kinds.filter(kind => kind.items.length > 0), [kinds]);
  const total = nonEmptyKinds.reduce((sum, kind) => sum + kind.items.length, 0);
  const effectiveKind = activeKind === "all" || nonEmptyKinds.some(kind => kind.id === activeKind) ? activeKind : "all";

  const groups = useMemo(() => {
    const query = keyword.trim().toLocaleLowerCase();
    return nonEmptyKinds
      .filter(kind => effectiveKind === "all" || kind.id === effectiveKind)
      .map(kind => ({
        ...kind,
        items: query
          ? kind.items.filter(item => `${kind.label} ${item.title} ${item.detail ?? ""}`.toLocaleLowerCase().includes(query))
          : kind.items,
      }))
      .filter(kind => kind.items.length > 0);
  }, [nonEmptyKinds, effectiveKind, keyword]);

  const visibleCount = groups.reduce((sum, kind) => sum + kind.items.length, 0);
  const selectedCount = groups.reduce((sum, kind) => sum + kind.items.filter(item => selected[kind.id]?.has(item.id)).length, 0);
  const allSelected = visibleCount > 0 && selectedCount === visibleCount;

  const executePurgeBatches = async (batches: { kindId: string; ids: string[] }[]) => {
    if (!batches.length) return;
    setError("");
    setWorking(true);
    let completed = 0;
    try {
      for (const batch of batches) {
        await actions.purge(batch.kindId, batch.ids);
        completed += batch.ids.length;
        setSelected(current => ({ ...current, [batch.kindId]: new Set() }));
      }
    } catch (reason) {
      setError(
        completed > 0
          ? `已彻底删除 ${completed} 项，其余未完成，可重试。`
          : reason instanceof Error ? reason.message : "彻底删除失败",
      );
    } finally {
      setWorking(false);
    }
  };

  const execute = async (kindId: string, ids: string[], mode: "restore" | "purge") => {
    if (mode === "purge") {
      await executePurgeBatches([{ kindId, ids }]);
      return;
    }
    setError("");
    setWorking(true);
    try {
      await actions.restore(kindId, ids);
      actions.onRestored?.(kindId, ids.length);
      setSelected(current => ({ ...current, [kindId]: new Set() }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "恢复失败");
    } finally {
      setWorking(false);
    }
  };

  const run = (kindId: string, mode: "restore" | "purge", explicitIds?: string[]) => {
    if (disabled) return;
    const ids = explicitIds ?? (groups.find(kind => kind.id === kindId)?.items.filter(item => selected[kindId]?.has(item.id)).map(item => item.id) ?? []);
    if (!ids.length) return;
    if (mode === "purge") {
      setPendingPurge({
        batches: [{ kindId, ids }],
        totalCount: ids.length,
        message: `彻底删除 ${ids.length} 项后无法恢复，确定继续吗？`,
      });
    } else {
      void execute(kindId, ids, mode);
    }
  };

  const requestToolbarPurge = () => {
    if (disabled || visibleCount === 0) return;
    const useSelected = selectedCount > 0 && selectedCount < visibleCount;
    const batches = groups
      .map(kind => ({
        kindId: kind.id,
        ids: (useSelected
          ? kind.items.filter(item => selected[kind.id]?.has(item.id))
          : kind.items
        ).map(item => item.id),
      }))
      .filter(batch => batch.ids.length > 0);
    const totalCount = batches.reduce((sum, batch) => sum + batch.ids.length, 0);
    if (!totalCount) return;
    setPendingPurge({
      batches,
      totalCount,
      message: useSelected
        ? `彻底删除已选的 ${totalCount} 项数据后无法恢复，确定继续吗？`
        : `彻底删除当前列表中的全部 ${totalCount} 项数据后无法恢复，确定继续吗？`,
    });
  };

  const toggle = (kindId: string, id: string) => setSelected(current => {
    const next = new Set(current[kindId] ?? []);
    if (next.has(id)) next.delete(id); else next.add(id);
    return { ...current, [kindId]: next };
  });

  const toggleGroup = (kind: TrashKind, allChecked: boolean) => setSelected(current => ({
    ...current,
    [kind.id]: allChecked ? new Set() : new Set(kind.items.map(item => item.id)),
  }));

  const restoreSelected = async () => {
    if (disabled || selectedCount === 0) return;
    const batches = groups.map(kind => ({ kindId: kind.id, ids: kind.items.filter(item => selected[kind.id]?.has(item.id)).map(item => item.id) })).filter(batch => batch.ids.length > 0);
    setError("");
    setWorking(true);
    try {
      for (const batch of batches) {
        await actions.restore(batch.kindId, batch.ids);
        setSelected(current => ({ ...current, [batch.kindId]: new Set() }));
      }
      actions.onRestored?.(batches[0].kindId, batches.reduce((sum, batch) => sum + batch.ids.length, 0));
    } catch {
      setError("批量恢复未全部完成，已恢复的项目无需重复操作，剩余选中项目可重试。");
    } finally {
      setWorking(false);
    }
  };

  return <div className="recycle-bin">
    {!hideHeader && <div className="recycle-bin-head">
      <strong>回收站</strong>
      <span>{total === 0 ? "暂无已删除的数据" : `${total} 项已删除数据 · 永久保留，手动清空`}</span>
    </div>}
    {total > 0 && <div className="recycle-bin-controls">
      <div className="recycle-bin-toolbar">
        <label className="recycle-bin-search">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            aria-label="检索回收站"
            placeholder="检索名称、分组或类型"
            value={keyword}
            disabled={disabled}
            onChange={event => { setKeyword(event.target.value); setSelected({}); }}
          />
          {keyword ? (
            <button type="button" className="recycle-bin-search-clear" aria-label="清除搜索" onClick={() => { setKeyword(""); setSelected({}); }}>
              <X size={13} aria-hidden="true" />
            </button>
          ) : null}
        </label>
        <label className="recycle-bin-select-all">
          <input
            type="checkbox"
            checked={allSelected}
            ref={element => { if (element) element.indeterminate = selectedCount > 0 && !allSelected; }}
            disabled={disabled || visibleCount === 0}
            onChange={() => setSelected(allSelected ? {} : Object.fromEntries(groups.map(kind => [kind.id, new Set(kind.items.map(item => item.id))])))}
          />
          全选当前结果
        </label>
        <span className="recycle-bin-selection" role="status">{visibleCount} 项{selectedCount > 0 ? ` · 已选 ${selectedCount} 项` : ""}</span>
        <div className="recycle-bin-toolbar-actions">
          <button type="button" className="recycle-bin-bulk-restore" disabled={disabled || selectedCount === 0} onClick={() => void restoreSelected()}>
            <RotateCcw size={13} aria-hidden="true" />
            恢复所选{selectedCount > 0 ? ` (${selectedCount})` : ""}
          </button>
          <button type="button" className="recycle-bin-bulk-purge" disabled={disabled || visibleCount === 0} onClick={requestToolbarPurge}>
            <TriangleAlert size={13} aria-hidden="true" />
            {selectedCount > 0 && selectedCount < visibleCount ? `删除所选 (${selectedCount})` : `全部删除 (${visibleCount})`}
          </button>
        </div>
      </div>
      {nonEmptyKinds.length > 1 && <div className="recycle-bin-tabs" role="group" aria-label="按类型筛选回收站">
        <button type="button" className={effectiveKind === "all" ? "is-active" : ""} aria-pressed={effectiveKind === "all"} onClick={() => { setActiveKind("all"); setSelected({}); }}>
          全部<span>{total}</span>
        </button>
        {nonEmptyKinds.map(kind => (
          <button
            key={kind.id}
            type="button"
            className={effectiveKind === kind.id ? "is-active" : ""}
            aria-pressed={effectiveKind === kind.id}
            onClick={() => { setActiveKind(kind.id); setSelected({}); }}
          >
            {KIND_ICONS[kind.id] ?? <Trash2 size={13} aria-hidden="true" />}
            {kind.label}
            <span>{kind.items.length}</span>
          </button>
        ))}
      </div>}
    </div>}
    {error && <p className="notes-error" role="alert">{error}</p>}
    <div className="recycle-bin-body">
      {groups.length === 0 ? (
        <div className="recycle-bin-empty">
          <Trash2 size={26} aria-hidden="true" />
          <p>{total > 0 ? "没有匹配的已删除数据，请调整检索或筛选条件。" : "删除的云账号、面板、证书和备忘录会出现在这里，可随时恢复。"}</p>
        </div>
      ) : (
        <div className="recycle-bin-groups">
          {groups.map(kind => {
            const chosen = new Set(kind.items.filter(item => selected[kind.id]?.has(item.id)).map(item => item.id));
            const all = kind.items.length;
            const groupAllSelected = all > 0 && chosen.size === all;
            return <section key={kind.id} className="recycle-bin-group">
              <header>
                <label className="recycle-bin-kind-toggle">
                  <input
                    type="checkbox"
                    checked={groupAllSelected}
                    ref={element => { if (element) element.indeterminate = chosen.size > 0 && !groupAllSelected; }}
                    disabled={disabled}
                    aria-label={`全选${kind.label}`}
                    onChange={() => toggleGroup(kind, groupAllSelected)}
                  />
                  <span className="recycle-bin-kind">{KIND_ICONS[kind.id] ?? <Trash2 size={14} aria-hidden="true" />}{kind.label}<small>{all}</small></span>
                </label>
                <span className="recycle-bin-group-actions">
                  <button type="button" className="secondary" disabled={disabled || chosen.size === 0} onClick={() => void run(kind.id, "restore")}><RotateCcw size={13} aria-hidden="true" />批量恢复{chosen.size > 0 ? ` (${chosen.size})` : ""}</button>
                  <button type="button" className="secondary notes-danger" disabled={disabled || chosen.size === 0} onClick={() => void run(kind.id, "purge")}><TriangleAlert size={13} aria-hidden="true" />彻底删除{chosen.size > 0 ? ` (${chosen.size})` : ""}</button>
                </span>
              </header>
              <ul>
                {kind.items.map(item => {
                  const checked = chosen.has(item.id);
                  return <li key={item.id} className={checked ? "is-selected" : undefined}>
                    <div className="recycle-bin-item">
                      <label className="recycle-bin-item-main">
                        <input type="checkbox" checked={checked} disabled={disabled} onChange={() => toggle(kind.id, item.id)} aria-label={`选择 ${item.title}`} />
                        <span className="recycle-bin-item-copy">
                          <strong>{item.title}</strong>
                          {item.detail && <small>{item.detail}</small>}
                        </span>
                      </label>
                      <div className="recycle-bin-item-meta">
                        <time dateTime={new Date(item.deletedAt).toISOString()}>{formatWhen(item.deletedAt)}</time>
                        <span className="recycle-bin-row-actions">
                          <button type="button" className="recycle-bin-row-btn" disabled={disabled} onClick={() => run(kind.id, "restore", [item.id])} title={`恢复 ${item.title}`}>恢复</button>
                          <button type="button" className="recycle-bin-row-btn is-danger" disabled={disabled} onClick={() => run(kind.id, "purge", [item.id])} title={`彻底删除 ${item.title}`}>删除</button>
                        </span>
                      </div>
                    </div>
                  </li>;
                })}
              </ul>
            </section>;
          })}
        </div>
      )}
      {onScrubDaysChange && onScrubNow && scrubDays !== undefined && <section className="recycle-bin-scrub">
        <div className="recycle-bin-scrub-row">
          <div className="recycle-bin-scrub-copy">
            <strong>凭据自动清理</strong>
            <small>超时后仅清空密钥并保留记录本身，降低本机密钥留存面。</small>
          </div>
          <div className="recycle-bin-scrub-actions">
            <select aria-label="凭据保留天数" value={scrubDays} disabled={busy} onChange={event => onScrubDaysChange(Number(event.target.value))}>
              {SCRUB_DAY_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
            <button type="button" className="secondary" disabled={busy} onClick={onScrubNow} title="立即清空回收站中所有数据的密钥字段">立即清理密钥</button>
          </div>
        </div>
        <details className="recycle-bin-scrub-details">
          <summary>清理规则说明</summary>
          <p>已删除的数据会永久保留，但其中的账号密钥、证书私钥和登录令牌会在删除超过所选天数后自动清空；清理后仍可恢复记录名称与配置，密钥需要重新填写。</p>
        </details>
        {scrubbedNow ? <p className="recycle-bin-scrub-note" role="status">本次打开时已清理 {scrubbedNow} 项过期密钥。</p> : null}
      </section>}
    </div>
    {onClose && <footer className="recycle-bin-foot">
      <button type="button" className="secondary" onClick={onClose}>关闭</button>
    </footer>}
    {pendingPurge && <ConfirmDialog title="彻底删除回收站数据" message={pendingPurge.message} confirmLabel="彻底删除" busy={disabled} onResolve={confirmed => {
      const target = pendingPurge;
      setPendingPurge(null);
      if (confirmed) void executePurgeBatches(target.batches);
    }} />}
  </div>;
}
