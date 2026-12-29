import { ToastNotice } from "../../shared/ToastNotice";
import { useDialogDocument } from "../../shared/DialogDocument";
import { SelectionCheckbox, SortSelectionControls, useItemSelection } from "../../shared/SortSelectionControls";
import { useSortableDrag } from "../../shared/useSortableDrag";
import { preferencesClient } from "../../platform/clients/preferences";
import { runningInTauri } from "../../platform/api";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Bell, BellOff, Check, ChevronDown, ChevronRight, ChevronUp, Copy, Edit3, Eye, EyeOff, Folder, FolderCog, GripVertical, KeyRound, Layers, NotebookPen, Pin, PinOff, Plus, Save, Search, StickyNote, Tag, Trash2, X } from "lucide-react";
import { ConfirmDialog } from "../../shared/ConfirmDialog";
import { SharedDialog } from "../../shared/SharedDialog";
import { GroupNameInput } from "../../shared/GroupNameInput";
import { RecycleBin, type TrashKind } from "../../shared/RecycleBin";
import { SecretField } from "../../shared/SecretField";
import { notesClient, type Note, type NoteInput } from "../../platform/clients/notes";
import "./notes.css";

const REPEATS = [
  { value: "none", label: "不重复" },
  { value: "daily", label: "每天" },
  { value: "weekly", label: "每周" },
  { value: "monthly", label: "每月" },
] as const;
type Repeat = (typeof REPEATS)[number]["value"];

const pad = (value: number) => String(value).padStart(2, "0");
/** `<input type="datetime-local">` expects local wall-clock time without a zone. */
function toLocalInput(timestamp: number | null): string {
  if (!timestamp) return "";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
function fromLocalInput(value: string): number | null {
  if (!value) return null;
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? null : time;
}
function formatTime(timestamp: number): string {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
const repeatLabel = (value: string) => REPEATS.find(item => item.value === value)?.label ?? "不重复";

// 卡片等高偏好：默认同行卡片拉伸对齐；存 "0" 表示按内容自适应高度（仅 PC 头部提供开关）。
const uniformHeightStorageKey = "cloudhub.notes.uniformHeight";
const noteOrderStorageKey = "cloudhub.notes.order";
function parseNoteOrder(value: string | null | undefined): string[] {
  try {
    const parsed: unknown = JSON.parse(value || "[]");
    return Array.isArray(parsed) ? [...new Set(parsed.filter((id): id is string => typeof id === "string" && /^\d+$/.test(id)))] : [];
  } catch { return []; }
}
function savedUniformHeight(): boolean {
  try { return localStorage.getItem(uniformHeightStorageKey) !== "0"; } catch { return true; }
}

// 正文检索词偏好：按笔记记住上次的检索词，重新打开时自动回填并定位首个命中。
const viewerSearchStoragePrefix = "cloudhub.notes.viewerSearch.";
function savedViewerSearch(noteId: number): string {
  try { return localStorage.getItem(`${viewerSearchStoragePrefix}${noteId}`) ?? ""; } catch { return ""; }
}
function storeViewerSearch(noteId: number, query: string) {
  try {
    if (query) localStorage.setItem(`${viewerSearchStoragePrefix}${noteId}`, query);
    else localStorage.removeItem(`${viewerSearchStoragePrefix}${noteId}`);
  } catch { /* 存储不可用时仅本次会话生效 */ }
}

const emptyDraft = (group: string): NoteInput => ({
  title: "", body: "", group, tags: [], account: "", password: "", pinned: false, remindAt: null, remindRepeat: "none",
});
const draftOf = (note: Note): NoteInput => ({
  id: note.id, title: note.title, body: note.body, group: note.group, tags: note.tags, account: note.account,
  password: note.password, pinned: note.pinned, remindAt: note.remindAt, remindRepeat: note.remindRepeat,
});

/** Shared dialog base: `.modal-backdrop` + `.modal.modal-form-layout` + `.modal-head` / `.modal-body` / `.modal-actions`. */
function Dialog({ title, titleExtra, subtitle, icon, children, onClose, footer, onSubmit, wide = false, resizable, sizeStorageKey }: { title: string; titleExtra?: ReactNode; subtitle?: string; icon: ReactNode; children: ReactNode; onClose: () => void; footer?: ReactNode; onSubmit?: (event: FormEvent<HTMLFormElement>) => void; wide?: boolean; resizable?: boolean; sizeStorageKey?: string }) {
  return <SharedDialog title={title} titleExtra={titleExtra} subtitle={subtitle} icon={icon} className={wide ? "notes-dialog notes-dialog-wide" : "notes-dialog"} bodyClassName="notes-dialog-content" onClose={onClose} footer={footer} onSubmit={onSubmit} resizable={resizable} sizeStorageKey={sizeStorageKey}>{children}</SharedDialog>;
}

const IPV4_REGEX = /(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?![\d.])/g;
function extractIps(text: string): string[] {
  if (!text) return [];
  const seen = new Set<string>();
  const ips: string[] = [];
  for (const match of text.matchAll(IPV4_REGEX)) {
    const ip = match[0];
    if (!seen.has(ip)) {
      seen.add(ip);
      ips.push(ip);
    }
  }
  return ips;
}

async function copyText(value: string, setMessage: (text: string) => void, what: string) {
  try {
    await navigator.clipboard.writeText(value);
    setMessage(`已复制${what}`);
  } catch {
    setMessage(`无法复制${what}，请手动选择文本`);
  }
}

type EditorProps = { draft: NoteInput; groups: string[]; onClose: () => void; onSaved: (id: number) => void };

function NoteEditor({ draft: initial, groups, onClose, onSaved }: EditorProps) {
  const [draft, setDraft] = useState(initial);
  const [tagText, setTagText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const patch = (value: Partial<NoteInput>) => setDraft(current => ({ ...current, ...value }));
  const addTag = () => {
    const tag = tagText.trim();
    if (!tag) return;
    if (!draft.tags.includes(tag)) patch({ tags: [...draft.tags, tag] });
    setTagText("");
  };
  const toggleRepeat = (remindRepeat: Repeat) => patch({ remindRepeat, remindAt: remindRepeat === "none" ? null : draft.remindAt });

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (!draft.title.trim()) { setError("请填写标题"); return; }
    if (!draft.group.trim()) { setError("请选择或填写分组"); return; }
    setBusy(true); setError("");
    try {
      const id = await notesClient.save({ ...draft, remindAt: draft.remindRepeat === "none" ? null : draft.remindAt });
      onSaved(id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "保存备忘录失败");
    } finally { setBusy(false); }
  }

  const hasCredentials = !!(draft.account.trim() || draft.password);
  const hasReminder = !!(draft.remindAt || draft.remindRepeat !== "none");

  return <Dialog sizeStorageKey="features/notes/notes-panel/note-editor" title={initial.id ? "编辑备忘录" : "新建备忘录"} subtitle="内容与凭据仅保存在本机数据库" icon={<StickyNote size={20} aria-hidden="true" />} onClose={onClose} onSubmit={event => void submit(event)}
    footer={<><button type="button" className="secondary" onClick={onClose} disabled={busy}>取消</button><button type="submit" className="primary" disabled={busy}>{busy ? "保存中…" : "保存"}</button></>}>
      <div className="notes-dialog-body">
        <label className="notes-field">标题<input value={draft.title} maxLength={200} required autoFocus onChange={event => patch({ title: event.target.value })} placeholder="例如：生产环境 SSH 账号" /></label>
        <label className="notes-field">正文<textarea className="notes-body-input" aria-label="正文" value={draft.body} maxLength={200000} onChange={event => patch({ body: event.target.value })} placeholder="记录详情、命令、注意事项……" /></label>
        <div className="notes-field-row">
          <label className="notes-field">分组<GroupNameInput groups={groups} value={draft.group} maxLength={20} onChange={event => patch({ group: event.target.value })} /></label>
          <label className="notes-check"><input type="checkbox" checked={draft.pinned} onChange={event => patch({ pinned: event.target.checked })} /><span>置顶显示</span></label>
        </div>
        <details className="notes-editor-collapsible">
          <summary>
            <ChevronRight size={14} className="notes-collapsible-chevron" aria-hidden="true" />
            <Tag size={13} aria-hidden="true" />
            <span id="notes-tag-label">标签</span>
            <small className={draft.tags.length > 0 ? "is-active" : undefined}>{draft.tags.length > 0 ? `已添加 ${draft.tags.length} 个` : "可选，最多 20 个"}</small>
          </summary>
          <div className="notes-editor-collapsible-body">
            <div className="notes-field notes-field-block">
              <div className="notes-tag-input">
                <input aria-labelledby="notes-tag-label" value={tagText} maxLength={16} onChange={event => setTagText(event.target.value)} onKeyDown={event => { if (event.key === "Enter" || event.key === ",") { event.preventDefault(); addTag(); } }} placeholder="输入后按回车添加，如 代码、账号密码" />
                <button type="button" className="secondary" onClick={addTag} disabled={!tagText.trim() || draft.tags.length >= 20}><Tag size={14} aria-hidden="true" />添加</button>
              </div>
              {draft.tags.length > 0 ? <div className="notes-tags" aria-label="已添加标签">{draft.tags.map(tag => <span key={tag} className="notes-tag is-removable">{tag}<button type="button" aria-label={`移除标签 ${tag}`} title="移除标签" onClick={() => patch({ tags: draft.tags.filter(item => item !== tag) })}><X size={11} aria-hidden="true" /></button></span>)}</div>
                : <small className="notes-field-help">最多 20 个标签，用于检索时快速定位。</small>}
            </div>
          </div>
        </details>
        <details className="notes-editor-collapsible">
          <summary>
            <ChevronRight size={14} className="notes-collapsible-chevron" aria-hidden="true" />
            <KeyRound size={13} aria-hidden="true" />
            <span>账号密码</span>
            <small className={hasCredentials ? "is-active" : undefined}>{hasCredentials ? "已填写" : "可选，明文保存在本机"}</small>
          </summary>
          <div className="notes-editor-collapsible-body">
            <small className="notes-field-help">明文保存在本地数据库，不做加密；请勿存放生产环境高权限凭据。</small>
            <div className="notes-field-row">
              <label className="notes-field">账号<input value={draft.account} maxLength={512} autoComplete="off" spellCheck={false} onChange={event => patch({ account: event.target.value })} placeholder="可选" /></label>
              <label className="notes-field">密码<SecretField secretLabel="密码" value={draft.password} maxLength={2048} autoComplete="new-password" spellCheck={false} onChange={event => patch({ password: event.target.value })} placeholder="可选" /></label>
            </div>
          </div>
        </details>
        <details className="notes-editor-collapsible">
          <summary>
            <ChevronRight size={14} className="notes-collapsible-chevron" aria-hidden="true" />
            <Bell size={13} aria-hidden="true" />
            <span>定时提醒</span>
            <small className={hasReminder ? "is-active" : undefined}>{hasReminder ? "已设置提醒" : "可选，到点桌宠提醒"}</small>
          </summary>
          <div className="notes-editor-collapsible-body">
            <div className="notes-schedule-row">
              <label className="notes-field">提醒时间<input type="datetime-local" aria-label="提醒时间" value={toLocalInput(draft.remindAt)} onChange={event => patch({ remindAt: fromLocalInput(event.target.value) })} /></label>
              <label className="notes-field">重复<select aria-label="提醒重复方式" value={draft.remindRepeat} onChange={event => toggleRepeat(event.target.value as Repeat)}>{REPEATS.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
              <button type="button" className="secondary" onClick={() => patch({ remindAt: Date.now() + 60 * 60 * 1000 })}>一小时后</button>
              {hasReminder && <button type="button" className="secondary" onClick={() => patch({ remindAt: null, remindRepeat: "none" })}><BellOff size={14} aria-hidden="true" />清除</button>}
            </div>
            <small className="notes-field-help">到点通过桌宠提醒。提醒时间需晚于当前时间；在桌宠提醒里点“完成”后，重复提醒会自动安排下一次。</small>
          </div>
        </details>
        {error && <p className="notes-error" role="alert">{error}</p>}
      </div>
  </Dialog>;
}

function NoteViewer({ note, due, onClose, onSaved, setMessage }: { note: Note; due: boolean; onClose: () => void; onSaved: (closed?: boolean) => void | Promise<void>; setMessage: (text: string) => void }) {
  const [revealed, setRevealed] = useState(false);
  const [body, setBody] = useState(note.body);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [justSaved, setJustSaved] = useState(false);
  const [ipCopied, setIpCopied] = useState(false);
  const [notice, setNotice] = useState<{ id: number; text: string } | null>(null);
  const [query, setQuery] = useState(() => savedViewerSearch(note.id));
  const [active, setActive] = useState(0);
  const [searchSeq, setSearchSeq] = useState(() => (query ? 1 : 0));
  const [discardHint, setDiscardHint] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const savedTimerRef = useRef<number | null>(null);
  const ipCopiedTimerRef = useRef<number | null>(null);
  const noticeSeqRef = useRef(0);
  const dirty = body !== note.body;
  const extractedIps = useMemo(() => extractIps(body), [body]);

  useEffect(() => () => {
    if (savedTimerRef.current !== null) window.clearTimeout(savedTimerRef.current);
    if (ipCopiedTimerRef.current !== null) window.clearTimeout(ipCopiedTimerRef.current);
  }, []);

  const showNotice = useCallback((text: string) => {
    noticeSeqRef.current += 1;
    setNotice({ id: noticeSeqRef.current, text });
  }, []);

  const clearSavedFlag = useCallback(() => {
    if (savedTimerRef.current !== null) {
      window.clearTimeout(savedTimerRef.current);
      savedTimerRef.current = null;
    }
    setJustSaved(false);
  }, []);

  // 正文随内容自动增高，超过 62vh 后在文本框内部滚动。
  const syncHeight = useCallback(() => {
    const el = textRef.current;
    if (!el) return;
    const editor = el.closest<HTMLElement>(".notes-view-editor");
    if (editor?.closest(".dialog-size-expanded, .dialog-user-size")) {
      el.style.height = "";
      editor.style.height = "";
      return;
    }
    el.style.height = "auto";
    const desiredHeight = el.scrollHeight;
    const maxHeight = Math.floor(window.innerHeight * 0.62);
    const height = Math.min(desiredHeight, maxHeight);
    el.style.height = `${height}px`;
    if (editor) editor.style.height = `${height + 2}px`;
  }, []);
  useEffect(() => { syncHeight(); }, [body, syncHeight]);
  // 记住该笔记上次的检索词，下次打开时自动回填并定位首个命中。
  useEffect(() => { storeViewerSearch(note.id, query); }, [note.id, query]);
  useEffect(() => {
    const el = textRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(syncHeight);
    observer.observe(el);
    return () => observer.disconnect();
  }, [syncHeight]);

  // 悬浮检索：大小写不敏感，记录每个命中的起止偏移并在正文上绘制高亮。
  const trimmed = query.trim();
  const matches = useMemo<Array<[number, number]>>(() => {
    if (!trimmed || !body) return [];
    const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const found: Array<[number, number]> = [];
    for (const hit of body.matchAll(new RegExp(escaped, "gi"))) {
      if (hit.index === undefined) continue;
      found.push([hit.index, hit.index + hit[0].length]);
      if (found.length >= 10000) break;
    }
    return found;
  }, [body, trimmed]);
  const total = matches.length;
  const activeIndex = total ? Math.min(active, total - 1) : 0;
  const highlightedBody = useMemo<ReactNode>(() => {
    if (!matches.length) return body;
    const parts: ReactNode[] = [];
    let cursor = 0;
    matches.forEach(([start, end], index) => {
      if (start > cursor) parts.push(body.slice(cursor, start));
      parts.push(<mark key={`${start}-${end}`} className={index === activeIndex ? "is-active" : undefined}>{body.slice(start, end)}</mark>);
      cursor = end;
    });
    if (cursor < body.length) parts.push(body.slice(cursor));
    return parts;
  }, [activeIndex, body, matches]);
  const step = (delta: number) => { if (total) { setActive(current => (current + delta + total) % total); setSearchSeq(seq => seq + 1); } };

  const syncEditorLayers = useCallback((el: HTMLTextAreaElement | null) => {
    if (!el) return;
    const editor = el.closest(".notes-view-editor");
    const gutter = editor?.querySelector<HTMLElement>(".notes-view-line-numbers");
    const highlightWrap = editor?.querySelector<HTMLElement>(".notes-view-search-layer");
    const highlightLayer = highlightWrap?.querySelector<HTMLElement>("pre");
    if (gutter) gutter.scrollTop = el.scrollTop;
    if (highlightWrap) highlightWrap.style.right = `${Math.max(0, el.offsetWidth - el.clientWidth)}px`;
    if (highlightLayer) highlightLayer.style.transform = `translateY(-${el.scrollTop}px)`;
  }, []);

  useEffect(() => {
    const el = textRef.current;
    if (!el) return;
    syncEditorLayers(el);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => syncEditorLayers(el));
    observer.observe(el);
    return () => observer.disconnect();
  }, [body, query, syncEditorLayers]);

  // 仅在检索动作（输入、跳转）后定位命中行；正文编辑不触发，避免打断输入。
  // 依赖保持最小：searchSeq 变化触发的这次渲染已持有最新 matches/activeIndex。
  useEffect(() => {
    if (!searchSeq) return;
    const el = textRef.current;
    const match = matches[activeIndex];
    if (!el || !match) return;
    const activeMark = el.closest(".notes-view-editor")?.querySelector<HTMLElement>(".notes-view-search-layer mark.is-active");
    if (activeMark) {
      el.scrollTop = Math.max(0, Math.round(activeMark.offsetTop - el.clientHeight / 2 + activeMark.offsetHeight / 2));
    } else {
      const lineHeight = Number.parseFloat(getComputedStyle(el).lineHeight) || 20;
      const line = body.slice(0, match[0]).split("\n").length - 1;
      el.scrollTop = Math.max(0, Math.round(line * lineHeight - el.clientHeight / 2));
    }
    syncEditorLayers(el);
  }, [searchSeq, syncEditorLayers]);

  async function handleExtractIps() {
    if (!extractedIps.length) {
      showNotice("正文中未检测到 IP 地址");
      return;
    }
    try {
      await navigator.clipboard.writeText(extractedIps.join("\n"));
      setIpCopied(true);
      if (ipCopiedTimerRef.current !== null) window.clearTimeout(ipCopiedTimerRef.current);
      ipCopiedTimerRef.current = window.setTimeout(() => {
        ipCopiedTimerRef.current = null;
        setIpCopied(false);
      }, 1800);
      showNotice(extractedIps.length === 1 ? `已提取并复制 IP：${extractedIps[0]}` : `已提取并复制 ${extractedIps.length} 个 IP（已去重）`);
    } catch {
      showNotice("无法复制 IP，请手动选择文本");
    }
  }

  async function save(closeAfter = false) {
    if (busy) return;
    if (!dirty) {
      if (closeAfter) onClose();
      else showNotice("内容未变更，无需保存");
      return;
    }
    setBusy(true); setError("");
    try {
      await notesClient.save({ ...draftOf(note), body });
      await onSaved(closeAfter);
      setDiscardHint(false);
      if (closeAfter) {
        onClose();
      } else {
        setJustSaved(true);
        if (savedTimerRef.current !== null) window.clearTimeout(savedTimerRef.current);
        savedTimerRef.current = window.setTimeout(() => {
          savedTimerRef.current = null;
          setJustSaved(false);
        }, 2000);
        showNotice("备忘录已保存");
      }
    } catch (reason) { setError(reason instanceof Error ? reason.message : "保存失败"); } finally { setBusy(false); }
  }

  // 有未保存修改时先提示，再按一次 Esc 或再次点击关闭才真正退出，避免误触丢失内容。
  const requestClose = () => { if (dirty && !discardHint) setDiscardHint(true); else onClose(); };

  return <Dialog wide title={note.title} titleExtra={note.pinned && <span className="notes-view-flag"><Pin size={11} aria-hidden="true" />已置顶</span>} subtitle={`${note.group} · 更新于 ${formatTime(note.updatedAt)}`} icon={<StickyNote size={20} aria-hidden="true" />} onClose={onClose} resizable sizeStorageKey="notes-viewer"
    footer={<><button type="button" className="secondary" onClick={requestClose}>关闭</button><button type="button" className={`secondary${justSaved ? " notes-save-done" : ""}`} disabled={busy} onClick={() => void save(false)}>{justSaved ? <Check size={14} aria-hidden="true" /> : <Save size={14} aria-hidden="true" />}{busy ? "保存中…" : justSaved ? "已保存" : "保存"}</button><button type="button" className="primary" disabled={busy} onClick={() => void save(true)}><Save size={14} aria-hidden="true" />{busy ? "保存中…" : "保存并关闭"}</button></>}>
    <div className="notes-view-body" onKeyDown={event => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f") {
        event.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      }
    }}>
      {body !== "" && <div className="notes-view-toolbar">
        <button type="button" className={`notes-view-ip-btn${ipCopied ? " is-copied" : ""}`} aria-label="一键提取 IP"
          title={extractedIps.length ? `一键提取并复制正文中的 ${extractedIps.length} 个 IP（已去重）` : "一键提取正文中的 IP 并复制"}
          onClick={() => void handleExtractIps()}>
          {ipCopied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
          <span>{ipCopied ? "已复制 IP" : extractedIps.length > 0 ? `提取 IP (${extractedIps.length})` : "提取 IP"}</span>
        </button>
        <div className="notes-view-search" role="search">
          <Search size={13} aria-hidden="true" />
          <input ref={searchRef} value={query} aria-label="检索正文" placeholder="检索正文…" autoComplete="off" spellCheck={false}
            onChange={event => { setQuery(event.target.value); setActive(0); setSearchSeq(seq => seq + 1); }}
            onKeyDown={event => {
              if (event.key === "Escape") {
                if (query) { event.stopPropagation(); setQuery(""); }
                else if (dirty && !discardHint) { event.stopPropagation(); setDiscardHint(true); }
              } else if (event.key === "Enter") { event.preventDefault(); step(event.shiftKey ? -1 : 1); }
            }} />
          {query.trim() !== "" && <small className="notes-view-search-count" aria-live="polite">{total ? `${activeIndex + 1}/${total}` : "无匹配"}</small>}
          <button type="button" aria-label="上一个匹配" title="上一个（Shift+Enter）" disabled={!total} onClick={() => step(-1)}><ChevronUp size={13} aria-hidden="true" /></button>
          <button type="button" aria-label="下一个匹配" title="下一个（Enter）" disabled={!total} onClick={() => step(1)}><ChevronDown size={13} aria-hidden="true" /></button>
          {query !== "" && <button type="button" aria-label="清除检索" title="清除检索" onClick={() => { setQuery(""); setActive(0); searchRef.current?.focus(); }}><X size={13} aria-hidden="true" /></button>}
        </div>
      </div>}
      <div className="notes-view-meta">
        {due && <span className="notes-badge"><Bell size={11} aria-hidden="true" />待提醒</span>}
        {note.remindAt && <span className="notes-view-flag"><Bell size={12} aria-hidden="true" />{repeatLabel(note.remindRepeat)} {formatTime(note.remindAt)}</span>}
        {note.tags.map(tag => <span key={tag} className="notes-tag">{tag}</span>)}
      </div>
      <div className="notes-view-editor">
        <pre className="notes-view-line-numbers" aria-hidden="true">{Array.from({ length: Math.max(1, body.split("\n").length) }, (_, index) => index + 1).join("\n")}</pre>
        <div className="notes-view-search-layer" aria-hidden="true"><pre>{highlightedBody}</pre></div>
        <textarea ref={textRef} className="notes-view-text" value={body} aria-label={`正文 ${note.title}`} placeholder="正文为空，点击这里输入…" spellCheck={false} rows={2}
        onScroll={event => syncEditorLayers(event.currentTarget)}
        onChange={event => { setBody(event.target.value); setDiscardHint(false); if (justSaved) clearSavedFlag(); }}
        onKeyDown={event => { if (event.key === "Escape" && dirty && !discardHint) { event.stopPropagation(); setDiscardHint(true); } }} />
      </div>
      {discardHint && <small className="notes-field-help" role="status">有未保存的修改：再按一次 Esc 或点击“关闭”放弃修改，点击“保存”保留。</small>}
      {error && <p className="notes-error" role="alert">{error}</p>}
      {(note.account || note.password) && <div className="notes-view-secrets">
        <small className="notes-field-help">账号密码为明文保存在本机数据库，不做加密。</small>
        {note.account && <div className="notes-secret">
          <KeyRound size={13} aria-hidden="true" /><span className="notes-secret-label">账号</span>
          <code>{note.account}</code>
          <button type="button" aria-label={`复制账号 ${note.title}`} title="复制账号" onClick={() => void copyText(note.account, setMessage, "账号")}><Copy size={13} aria-hidden="true" /></button>
        </div>}
        {note.password && <div className="notes-secret">
          <Eye size={13} aria-hidden="true" /><span className="notes-secret-label">密码</span>
          <code className={revealed ? "" : "is-masked"}>{revealed ? note.password : "••••••••"}</code>
          <button type="button" aria-label={revealed ? `隐藏密码 ${note.title}` : `显示密码 ${note.title}`} title={revealed ? "隐藏密码" : "显示密码"} aria-pressed={revealed} onClick={() => setRevealed(value => !value)}>{revealed ? <EyeOff size={13} aria-hidden="true" /> : <Eye size={13} aria-hidden="true" />}</button>
          <button type="button" aria-label={`复制密码 ${note.title}`} title="复制密码" onClick={() => void copyText(note.password, setMessage, "密码")}><Copy size={13} aria-hidden="true" /></button>
        </div>}
      </div>}
    </div>
    {notice && <ToastNotice key={notice.id} message={notice.text} duration={2400} onDismiss={() => setNotice(null)} />}
  </Dialog>;
}

function GroupManager({ groups, onClose, onChanged }: { groups: string[]; onClose: () => void; onChanged: () => Promise<void> }) {
  const [name, setName] = useState("");
  const [target, setTarget] = useState(groups.find(group => group !== "") ?? "");
  const [pending, setPending] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const targets = groups.filter(group => group !== pending && group !== name.trim());

  async function run(action: () => Promise<void>, failure: string) {
    if (busy) return;
    setBusy(true); setError("");
    try { await action(); await onChanged(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : failure); }
    finally { setBusy(false); }
  }

  return <Dialog sizeStorageKey="features/notes/notes-panel/group-manager" title="管理分组" subtitle="删除分组时，其备忘录会迁移到目标分组" icon={<FolderCog size={20} aria-hidden="true" />} onClose={onClose}
    onSubmit={event => { event.preventDefault(); void run(async () => { await notesClient.saveGroup(name); setName(""); }, "保存分组失败"); }}
    footer={<button type="button" className="secondary" onClick={onClose}>关闭</button>}>
      <div className="notes-dialog-body notes-group-manager">
        <div className="notes-field-row notes-field-row-tight">
          <label className="notes-field">新建分组<input value={name} maxLength={20} onChange={event => setName(event.target.value)} placeholder="例如：公司、个人、运维" /></label>
          <button type="submit" className="primary" disabled={busy || !name.trim()}><Plus size={14} aria-hidden="true" />创建分组</button>
        </div>
        <ul className="notes-group-list" aria-label="分组列表">
          {groups.map(group => <li key={group} className="notes-group-item">
            {pending === group ? <>
              <strong>删除“{group}”，笔记移动到</strong>
              <div className="notes-schedule-row">
                <select aria-label="目标分组" value={target} onChange={event => setTarget(event.target.value)}>{targets.map(item => <option key={item} value={item}>{item}</option>)}</select>
                <button type="button" className="notes-danger" disabled={busy || !target || targets.length === 0} onClick={() => void run(async () => { await notesClient.deleteGroup(group, target); setPending(""); }, "删除分组失败")}>确认删除</button>
                <button type="button" className="secondary" disabled={busy} onClick={() => setPending("")}>取消</button>
              </div>
            </> : <>
              <span className="notes-group-name">{group}</span>
              <button type="button" className="secondary" aria-label={`删除分组 ${group}`} disabled={busy || groups.length <= 1} title={groups.length <= 1 ? "至少保留一个分组" : "删除分组并迁移笔记"} onClick={() => { setTarget(groups.find(item => item !== group) ?? ""); setPending(group); }}><Trash2 size={14} aria-hidden="true" />删除</button>
            </>}
          </li>)}
        </ul>
        {error && <p className="notes-error" role="alert">{error}</p>}
      </div>
  </Dialog>;
}

function ReminderActions({ busy, complete, snooze }: { busy: boolean; complete: () => void; snooze: (minutes: number) => void }) {
  return <div className="notes-reminder-actions">
    <span className="notes-badge"><Bell size={11} aria-hidden="true" />待提醒</span>
    <button type="button" className="secondary" disabled={busy} onClick={complete}>完成</button>
    <button type="button" className="secondary" disabled={busy} onClick={() => snooze(10)}>10 分钟后</button>
    <button type="button" className="secondary" disabled={busy} onClick={() => snooze(60)}>1 小时后</button>
  </div>;
}

interface NotesPanelProps { mobile?: boolean; openSignal?: number }

export function NotesPanel({ mobile = false, openSignal = 0 }: NotesPanelProps) {
  const document = useDialogDocument();
  const window = document.defaultView!;
  const [notes, setNotes] = useState<Note[]>([]);
  const [groups, setGroups] = useState<string[]>([]);
  const [dueIds, setDueIds] = useState<number[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [toast, setToast] = useState("");
  const [keyword, setKeyword] = useState("");
  // 隐私遮罩：默认对列表卡片正文与账号做毛玻璃遮挡，检索时自动显露。
  const [privacy, setPrivacy] = useState(true);
  // 卡片等高：默认开启，同行卡片拉伸对齐；关闭后按内容自适应高度。
  const [uniform, setUniform] = useState(savedUniformHeight);
  const [group, setGroup] = useState("all");
  const [editor, setEditor] = useState<NoteInput | null>(null);
  const [viewerId, setViewerId] = useState<number | null>(null);
  const [managing, setManaging] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<Note | null>(null);
  const [trashed, setTrashed] = useState<Note[]>([]);
  const [showTrash, setShowTrash] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sorting, setSorting] = useState(false);
  const selection = useItemSelection<number>();
  const [noteOrder, setNoteOrder] = useState<string[]>(() => {
    try { return parseNoteOrder(window.localStorage.getItem(noteOrderStorageKey)); } catch { return []; }
  });
  const [orderReady, setOrderReady] = useState(!runningInTauri);
  const drag = useSortableDrag({
    selector: "[data-note-sort-id]", attribute: "data-note-sort-id", layout: "grid", enabled: sorting && !busy && orderReady,
    canMove: (source, target) => notes.find(note => String(note.id) === source)?.pinned === notes.find(note => String(note.id) === target)?.pinned,
    onMove: moveNoteBefore,
  });
  const alive = useRef(true);

  useEffect(() => {
    if (!runningInTauri) return;
    let active = true;
    void preferencesClient.list().then(preferences => {
      if (active && preferences[noteOrderStorageKey] !== undefined) setNoteOrder(parseNoteOrder(preferences[noteOrderStorageKey]));
    }).catch(() => {}).finally(() => { if (active) setOrderReady(true); });
    return () => { active = false; };
  }, []);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const snapshot = await notesClient.snapshot();
      if (!alive.current) return;
      setNotes(snapshot.notes);
      setGroups(snapshot.groups);
      setDueIds(snapshot.reminders.map(item => item.noteId));
      setTrashed(snapshot.trashed ?? []);
      setError("");
    } catch (reason) {
      if (alive.current) setError(reason instanceof Error ? reason.message : "读取备忘录失败");
    } finally { if (alive.current) setLoading(false); }
  }, []);

  useEffect(() => {
    alive.current = true;
    void load();
    return () => { alive.current = false; };
  }, [load]);

  // Coming back from the pet alert refreshes the reminder badges.
  useEffect(() => { if (openSignal > 0) void load(true); }, [openSignal, load]);
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === "visible") void load(true); };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [load, document, window]);
  useEffect(() => {
    if (!message && !error) return;
    const timer = window.setTimeout(() => { setMessage(""); setError(""); }, error ? 10000 : 6000);
    return () => window.clearTimeout(timer);
  }, [message, error]);


  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const note of notes) map.set(note.group, (map.get(note.group) ?? 0) + 1);
    return map;
  }, [notes]);
  const tags = useMemo(() => [...new Set(notes.flatMap(note => note.tags))].sort((a, b) => a.localeCompare(b, "zh-CN")), [notes]);
  const orderedNotes = useMemo(() => {
    const positions = new Map(noteOrder.map((id, index) => [id, index]));
    return [...notes].sort((left, right) => Number(right.pinned) - Number(left.pinned) || (positions.get(String(left.id)) ?? Number.MAX_SAFE_INTEGER) - (positions.get(String(right.id)) ?? Number.MAX_SAFE_INTEGER));
  }, [notes, noteOrder]);
  const visible = useMemo(() => {
    const needle = keyword.trim().toLowerCase();
    const inGroup = orderedNotes.filter(note => group === "all" || note.group === group);
    if (!needle) return inGroup;
    const terms = needle.split(/\s+/);
    return inGroup.filter(note => {
      const haystack = [note.title, note.body, note.account, ...note.tags].join("\n").toLowerCase();
      return terms.every(term => haystack.includes(term));
    });
  }, [orderedNotes, keyword, group]);

  async function moveNoteBefore(source: string, target: string) {
    if (!sorting || busy || !orderReady) return;
    const sourceNote = notes.find(note => String(note.id) === source), targetNote = notes.find(note => String(note.id) === target);
    if (!sourceNote || !targetNote || sourceNote.pinned !== targetNote.pinned) return;
    const keys = visible.filter(note => note.pinned === sourceNote.pinned).map(note => String(note.id));
    const from = keys.indexOf(source), to = keys.indexOf(target);
    if (from < 0 || to < 0 || from === to) return;
    const reordered = [...keys];
    reordered.splice(from, 1); reordered.splice(to, 0, source);
    const affected = new Set(keys);
    const complete = [...new Set([...noteOrder, ...orderedNotes.map(note => String(note.id))])];
    let index = 0;
    const next = complete.map(id => affected.has(id) ? reordered[index++] : id);
    const previous = noteOrder;
    setNoteOrder(next); setBusy(true); setError(""); setMessage("");
    try {
      window.localStorage.setItem(noteOrderStorageKey, JSON.stringify(next));
      if (runningInTauri) await preferencesClient.save(noteOrderStorageKey, JSON.stringify(next));
      if (alive.current) setMessage("备忘录顺序已保存");
    } catch {
      if (alive.current) { setNoteOrder(previous); setError("保存备忘录排序失败，请重试。"); }
      try { window.localStorage.setItem(noteOrderStorageKey, JSON.stringify(previous)); } catch { /* Original order remains in memory. */ }
    } finally { if (alive.current) setBusy(false); }
  }

  async function act(action: () => Promise<unknown>, failure: string, done?: string) {
    if (busy) return false;
    setBusy(true);
    try {
      await action();
      if (done) setMessage(done);
      await load(true);
      return true;
    } catch (reason) { setError(reason instanceof Error ? reason.message : failure); return false; }
    finally { setBusy(false); }
  }

  const startEdit = (note: Note) => setEditor(draftOf(note));
  const startCreate = () => setEditor(emptyDraft(group === "all" ? groups[0] ?? "" : group));
  const toggleUniform = () => setUniform(value => {
    const next = !value;
    try { localStorage.setItem(uniformHeightStorageKey, next ? "1" : "0"); } catch { /* 隐私模式下写入失败可忽略 */ }
    return next;
  });
  // Resolved at render so the viewer always shows the latest loaded copy after a refresh.
  const viewer = viewerId === null ? null : notes.find(note => note.id === viewerId) ?? null;
  // 有检索条件时自动解除遮挡，便于看到命中内容；清空检索后恢复遮挡。
  const masked = privacy && keyword.trim() === "";

  return <section className={`notes-panel${mobile ? " notes-mobile" : ""}${masked ? " notes-privacy" : ""}`} aria-busy={loading}>
    <header className="notes-header">
      <div className="notes-heading">
        {!mobile && <span className="notes-header-badge" aria-hidden="true"><NotebookPen size={18} /></span>}
        <div className="notes-heading-copy">
          <h1>
            {mobile && <NotebookPen size={19} aria-hidden="true" />}
            <span>备忘录</span>
            {!mobile && <em className="notes-header-count" aria-label={`共 ${notes.length} 条笔记`}>{notes.length}</em>}
          </h1>
          <p>{mobile ? `本机存储 · ${notes.length} 条笔记 · ${groups.length} 个分组` : `本机存储 · ${groups.length} 个分组`}{notes.some(note => note.password) && " · 账号密码为明文存储"}</p>
        </div>
      </div>
      {mobile && <button type="button" className="primary notes-create" onClick={startCreate}><Plus size={16} aria-hidden="true" />新建备忘录</button>}
      <div className="notes-header-actions">
        {mobile && <label className="notes-header-switch" title="同行卡片高度对齐；关闭后卡片按内容自适应高度">
          <input type="checkbox" role="switch" aria-label="卡片高度一致" checked={uniform} onChange={toggleUniform} />
          <span aria-hidden="true" />
          高度一致
        </label>}
        <button type="button" className={`secondary${!privacy ? " is-active-toggle" : ""}`} aria-pressed={!privacy} onClick={() => setPrivacy(value => !value)} aria-label={privacy ? "显示隐私内容" : "隐藏隐私内容"}>{privacy ? <Eye size={14} aria-hidden="true" /> : <EyeOff size={14} aria-hidden="true" />}{privacy ? "显示隐私" : "隐藏隐私"}</button>
        <button type="button" className="secondary" onClick={() => setShowTrash(true)} aria-label={`回收站，${trashed.length} 项`}><Trash2 size={14} aria-hidden="true" />回收站{trashed.length > 0 ? ` (${trashed.length})` : ""}</button>
        <button type="button" className="secondary" onClick={() => setManaging(true)}><FolderCog size={14} aria-hidden="true" />管理分组</button>
        {!mobile && <button type="button" className="primary" onClick={startCreate}><Plus size={14} aria-hidden="true" />新建备忘录</button>}
      </div>
    </header>
    {mobile ? <>
      <div className="notes-toolbar">
        <label className="notes-search"><Search size={14} aria-hidden="true" /><input type="search" aria-label="检索备忘录" value={keyword} onChange={event => setKeyword(event.target.value)} placeholder="检索标题、正文、账号和标签" /></label>
        <span className="notes-result-count" role="status">{visible.length} / {notes.length}</span>
      </div>
      <div className="notes-selection-bar"><SortSelectionControls label="备忘录" keys={visible.map(note => note.id)} selected={selection.selected} sorting={sorting} scope="当前结果" onToggleAll={() => selection.toggleAll(visible.map(note => note.id))} onSortingChange={setSorting} disabled={busy || !orderReady} />{sorting && <span className="notes-sort-hint">置顶优先，同类卡片内拖动排序。</span>}</div>
      {(groups.length > 0 || tags.length > 0) && <div className="notes-filter-bar">
        {groups.length > 0 && <div className="notes-filters" role="group" aria-label="按分组筛选">
          <button type="button" className="notes-chip" aria-pressed={group === "all"} onClick={() => setGroup("all")}>全部 <small>{notes.length}</small></button>
          {groups.map(item => <button type="button" key={item} className="notes-chip" aria-pressed={group === item} onClick={() => setGroup(item)}>{item} <small>{counts.get(item) ?? 0}</small></button>)}
        </div>}
        {tags.length > 0 && <div className="notes-filters notes-tag-filters" aria-label="按标签筛选">
          <span className="notes-filter-label"><Tag size={12} aria-hidden="true" />标签</span>
          {tags.map(tag => <button type="button" key={tag} className="notes-chip" aria-pressed={keyword === tag} onClick={() => setKeyword(current => current === tag ? "" : tag)}>{tag}</button>)}
        </div>}
      </div>}
    </> : <div className="notes-desktop-shell">
      <div className="notes-toolbar">
        <div className="notes-search">
          <Search size={15} aria-hidden="true" />
          <input type="text" aria-label="检索备忘录" value={keyword} onChange={event => setKeyword(event.target.value)} placeholder="检索标题、正文、账号和标签" />
          {keyword && <button type="button" className="notes-search-clear" aria-label="清空检索" title="清空检索" onClick={() => setKeyword("")}><X size={13} /></button>}
        </div>
        <span className="notes-result-count" role="status" title="当前显示 / 总笔记数">{visible.length} / {notes.length}</span>
        <span className="notes-toolbar-divider" aria-hidden="true" />
        <label className="notes-toolbar-switch" title="同行卡片高度对齐；关闭后卡片按内容自适应高度">
          <input type="checkbox" role="switch" aria-label="卡片高度一致" checked={uniform} onChange={toggleUniform} />
          <span aria-hidden="true" />
          高度一致
        </label>
        <span className="notes-toolbar-divider" aria-hidden="true" />
        <SortSelectionControls label="备忘录" keys={visible.map(note => note.id)} selected={selection.selected} sorting={sorting} scope="当前结果" onToggleAll={() => selection.toggleAll(visible.map(note => note.id))} onSortingChange={setSorting} disabled={busy || !orderReady} />
      </div>
      {(groups.length > 0 || tags.length > 0) && <div className="notes-filter-bar">
        {groups.length > 0 && <div className="notes-filters" role="group" aria-label="按分组筛选">
          <button type="button" className="notes-chip" aria-pressed={group === "all"} onClick={() => setGroup("all")}><Layers size={12.5} aria-hidden="true" /><span>全部</span><small>{notes.length}</small></button>
          {groups.map(item => <button type="button" key={item} className="notes-chip" aria-pressed={group === item} onClick={() => setGroup(item)}><Folder size={12.5} aria-hidden="true" /><span>{item}</span><small>{counts.get(item) ?? 0}</small></button>)}
        </div>}
        {tags.length > 0 && <div className="notes-filters notes-tag-filters" aria-label="按标签筛选">
          <span className="notes-filter-label"><Tag size={12} aria-hidden="true" />标签</span>
          {tags.map(tag => <button type="button" key={tag} className="notes-chip is-tag" aria-pressed={keyword === tag} onClick={() => setKeyword(current => current === tag ? "" : tag)}><span>{tag}</span></button>)}
        </div>}
      </div>}
      {sorting && <div className="notes-sort-banner">拖动卡片左上角手柄调整顺序 · 置顶优先，同类卡片内拖动排序</div>}
    </div>}
    <ToastNotice message={error || message} tone={error ? "error" : undefined} onDismiss={() => { setError(""); setMessage(""); }} />
    {loading && notes.length === 0 ? <div className="notes-empty">
      <StickyNote size={26} aria-hidden="true" />
      <strong>正在读取备忘录…</strong>
    </div> : visible.length === 0 ? <div className="notes-empty">
      <StickyNote size={26} aria-hidden="true" />
      <strong>{notes.length === 0 ? "还没有备忘录" : "没有符合条件的备忘录"}</strong>
      <p>{notes.length === 0 ? "新建第一条笔记，按分组整理，并用标签检索。" : "尝试调整检索词、切换分组或取消标签筛选。"}</p>
      {notes.length === 0 && <button type="button" className="primary" onClick={startCreate}><Plus size={14} aria-hidden="true" />新建备忘录</button>}
    </div> : <div className={`notes-grid${uniform ? " is-uniform" : ""}`}>
      {visible.map(note => <article key={note.id} data-note-sort-id={note.id} className={`notes-card${note.pinned ? " is-pinned" : ""}`}>
        <div className="notes-card-head">
          {sorting ? <button type="button" className="notes-drag-handle" aria-label={`拖动排序 ${note.title}`} title="拖动排序" disabled={busy} onPointerDown={event => drag.startDrag(event, String(note.id))}><GripVertical size={16} /></button> : <SelectionCheckbox label={`选择备忘录 ${note.title}`} checked={selection.selected.has(note.id)} onChange={() => selection.toggle(note.id)} />}
          <div className="notes-card-title">
            {note.pinned && <Pin size={13} aria-hidden="true" />}
            <strong>{note.title}</strong>
          </div>
          {dueIds.includes(note.id) && <span className="notes-badge"><Bell size={11} aria-hidden="true" />待提醒</span>}
        </div>
        <div className="notes-card-meta">
          <span className="notes-card-group">{note.group}</span>
          <span aria-hidden="true">·</span>
          <time dateTime={new Date(note.updatedAt).toISOString()}>{formatTime(note.updatedAt)}</time>
          {note.remindAt && <><span aria-hidden="true">·</span><span className="notes-card-remind"><Bell size={11} aria-hidden="true" />{repeatLabel(note.remindRepeat)} {formatTime(note.remindAt)}</span></>}
        </div>
        {note.body && <p className="notes-card-body">{note.body}</p>}
        {note.tags.length > 0 && <div className="notes-tags">{note.tags.map(tag => <span key={tag} className="notes-tag">{tag}</span>)}</div>}
        {(note.account || note.password) && <div className="notes-secrets">
          {note.account && <div className="notes-secret"><KeyRound size={12} aria-hidden="true" /><code>{note.account}</code><button type="button" aria-label={`复制账号 ${note.title}`} title="复制账号" onClick={() => void copyText(note.account, setMessage, "账号")}><Copy size={12} aria-hidden="true" /></button></div>}
          {note.password && <div className="notes-secret"><Eye size={12} aria-hidden="true" /><code aria-label="密码已隐藏">••••••••</code><button type="button" aria-label={`复制密码 ${note.title}`} title="复制密码" onClick={() => void copyText(note.password, setMessage, "密码")}><Copy size={12} aria-hidden="true" /></button></div>}
        </div>}
        {!mobile && dueIds.includes(note.id) && <ReminderActions busy={busy} complete={() => void act(() => notesClient.completeReminder(note.id), "完成提醒失败", "已完成本次提醒")} snooze={minutes => void act(() => notesClient.snoozeReminder(note.id, minutes), "稍后提醒失败", `已推迟 ${minutes} 分钟`)} />}
        <div className="notes-card-actions">
          <button type="button" className="secondary" aria-label={`查看 ${note.title}`} onClick={() => setViewerId(note.id)}><Eye size={13} aria-hidden="true" />查看</button>
          <button type="button" className="secondary" aria-label={`编辑 ${note.title}`} disabled={busy} onClick={() => startEdit(note)}><Edit3 size={13} aria-hidden="true" />编辑</button>
          <button type="button" className="secondary" aria-label={note.pinned ? `取消置顶 ${note.title}` : `置顶 ${note.title}`} disabled={busy} onClick={() => void act(() => notesClient.save({ ...draftOf(note), pinned: !note.pinned }), "更新置顶失败")}>{note.pinned ? <PinOff size={13} aria-hidden="true" /> : <Pin size={13} aria-hidden="true" />}{note.pinned ? "取消置顶" : "置顶"}</button>
          <button type="button" className="secondary notes-danger" aria-label={`删除 ${note.title}`} disabled={busy} onClick={() => setConfirmDelete(note)}><Trash2 size={13} aria-hidden="true" />删除</button>
        </div>
      </article>)}
    </div>}
    {editor && <NoteEditor draft={editor} groups={groups} onClose={() => setEditor(null)} onSaved={() => { setEditor(null); setMessage("已保存备忘录"); void load(true); }} />}
    {viewer && <NoteViewer key={viewer.id} note={viewer} due={dueIds.includes(viewer.id)} setMessage={setMessage} onClose={() => setViewerId(null)} onSaved={(closed = false) => { if (closed) setToast("保存成功"); void load(true); }} />}
    {managing && <GroupManager groups={groups} onClose={() => setManaging(false)} onChanged={() => load(true)} />}
    {showTrash && <Dialog sizeStorageKey="features/notes/notes-panel/notes-panel" title="回收站" subtitle="删除的数据永久保留，可恢复或彻底删除" icon={<Trash2 size={20} aria-hidden="true" />} onClose={() => setShowTrash(false)}>
      <RecycleBin
        busy={busy}
        kinds={[{ id: "notes", label: "备忘录", items: trashed.map(note => ({ id: String(note.id), title: note.title, detail: note.group, deletedAt: note.deletedAt ?? note.updatedAt })) } satisfies TrashKind]}
        actions={{
          restore: async (_kind, ids) => { if (!await act(() => notesClient.restore(ids.map(Number)), "恢复备忘录失败", "已恢复备忘录")) throw new Error("恢复备忘录失败，请重试"); },
          purge: async (_kind, ids) => { if (!await act(() => notesClient.purge(ids.map(Number)), "彻底删除失败", "已彻底删除")) throw new Error("彻底删除失败，请重试"); },
          // Restoring is the terminal action here, so the bin closes itself.
          onRestored: () => setShowTrash(false),
        }}
        onClose={() => setShowTrash(false)} />
    </Dialog>}
    {confirmDelete && createPortal(<ConfirmDialog title="删除备忘录" message={`确定删除“${confirmDelete.title}”吗？删除后会进入回收站，可以随时恢复。`} confirmLabel="移到回收站" busy={busy} error={error || undefined}
      onResolve={confirmed => {
        if (!confirmed) { setConfirmDelete(null); return; }
        void act(() => notesClient.remove([confirmDelete.id]), "删除备忘录失败", "已删除备忘录").then(() => setConfirmDelete(null));
      }} />, document.body)}
    <ToastNotice message={toast} onDismiss={() => setToast("")} />
  </section>;
}
