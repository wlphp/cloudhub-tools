import { ToastNotice } from "../../shared/ToastNotice";
import { DialogField } from "../../shared/DialogForm";
import { ExportChecklist } from "../../shared/ExportSelection";
import { SharedDialog } from "../../shared/SharedDialog";
import { GroupNameInput } from "../../shared/GroupNameInput";
import { SortSelectionControls } from "../../shared/SortSelectionControls";
import { useSortableDrag } from "../../shared/useSortableDrag";
import { MultiSelectFilter } from "../../shared/MultiSelectFilter";
import { useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type FormEvent, type ReactNode } from "react";
import { Check, ChevronDown, Copy, Download, Edit3, Eye, EyeOff, Filter, Grid2X2, GripVertical, ImagePlus, KeyRound, Layers, List, LockKeyhole, Plus, QrCode, Search, ShieldCheck, SlidersHorizontal, Star, Trash2, Upload, X } from "lucide-react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { PaginationBar, PAGE_SIZE_OPTIONS } from "../../shared/PaginationBar";
import { useGridPageSize } from "../../shared/useGridPageSize";
import { authenticatorClient as client, type AuthCode, type AuthEntry, type AuthInput, type AuthPreview } from "../../platform/clients/authenticator";
import { platformErrorMessage, runningInTauri } from "../../platform/api";
import "./authenticator.css";
import { ProviderIcon } from "./ProviderIcon";
import { Format, requestPermissions, scan } from "@tauri-apps/plugin-barcode-scanner";
import { QRCodeSVG } from "qrcode.react";

const QR_REVEAL_SECONDS = 30;
const emptyDraft = (): AuthInput => ({ issuer: "", account: "", kind: "totp", algorithm: "SHA1", digits: 6, period: 30, counter: "0", group: "", note: "", pinned: false, order: 0, secret: "" });
function buildOtpAuthUri(entry: AuthEntry, secret: string): string {
  const issuer = entry.issuer.trim();
  const account = entry.account.trim();
  const label = issuer ? `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}` : encodeURIComponent(account);
  const query = [
    `secret=${encodeURIComponent(secret.trim().replace(/\s+/g, "").toUpperCase())}`,
    ...(issuer ? [`issuer=${encodeURIComponent(issuer)}`] : []),
    `algorithm=${encodeURIComponent(entry.algorithm)}`,
    `digits=${encodeURIComponent(String(entry.digits))}`,
    entry.kind === "hotp" ? `counter=${encodeURIComponent(entry.counter)}` : `period=${encodeURIComponent(String(entry.period))}`,
  ];
  return `otpauth://${entry.kind}/${label}?${query.join("&")}`;
}
const displayCode = (code?: string) => code ? (/^\d+$/.test(code) ? code.replace(/(.{3})(?=.)/g, "$1 ") : code) : "— — —";
const issuerKey = (issuer: string) => `issuer:${issuer.trim().toLowerCase()}`;
const issuerTone = (issuer: string) => {
  let hash = 0;
  for (const character of issuerKey(issuer)) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return `auth-tone-${hash % 6}`;
};

type AuthKind = AuthInput["kind"];
type AuthAlgorithm = AuthInput["algorithm"];
const DEFAULT_OTP_PARAMS = { kind: "totp" as AuthKind, algorithm: "SHA1" as AuthAlgorithm, digits: 6, period: 30 };
// 主流服务商均按 RFC 6238 默认参数（SHA1 / 6 位 / 30 秒）签发 otpauth 地址；扫描或粘贴二维码时会自动带入真实参数。
const matchesIssuer = (issuer: string, names: readonly string[]) => {
  const value = issuer.trim().toLowerCase().replace(/\s+/g, " ");
  return names.some((name) => value === name || value.startsWith(`${name} `) || value.endsWith(` ${name}`));
};
function otpPreset(issuer: string): string {
  if (matchesIssuer(issuer, ["steam", "steam guard", "steamguard"])) return "Steam Guard（5 位字母数字，固定 SHA1 / 30 秒）";
  if (matchesIssuer(issuer, ["google", "google.com", "gmail", "github", "github.com", "gh", "openai", "openai.com", "chatgpt", "microsoft", "microsoft.com", "microsoft account", "azure", "azure ad", "office365", "office 365", "outlook", "live", "oracle", "oracle.com", "oracle cloud", "oci", "apple", "apple id", "icloud", "amazon", "aws", "amazon web services", "cloudflare", "facebook", "meta", "x", "twitter", "discord", "slack", "dropbox", "gitlab", "bitbucket", "digitalocean", "aliyun", "alibaba cloud", "腾讯云", "腾讯", "tencent", "华为云", "huawei cloud", "heroku", "npm"])) return "主流服务商（Google、GitHub、OpenAI、Microsoft、Oracle 等）默认 SHA1 / 6 位 / 30 秒";
  return "";
}

function Modal({ title, children, close, busy, mobileForm = false, footer, onSubmit, sizeStorageKey }: { title: string; children: ReactNode; close: () => void; busy: boolean; mobileForm?: boolean; footer?: ReactNode; onSubmit?: (event: FormEvent<HTMLFormElement>) => void; sizeStorageKey?: string }) {
  return <SharedDialog sizeStorageKey={sizeStorageKey} title={title} size="small" className={`auth-dialog${mobileForm ? " auth-dialog-mobile-form" : ""}`} bodyClassName={mobileForm ? "auth-mobile-form-body" : ""} closeLabel="关闭对话框" closeDisabled={busy} busy={busy} onClose={close} footer={footer} onSubmit={onSubmit}>{children}</SharedDialog>;
}

export function AuthenticatorPanel({ mobile = false, initialOtpUri, onInitialOtpUriHandled }: { mobile?: boolean; initialOtpUri?: string; onInitialOtpUriHandled?: () => void }) {
  const [passwordRequired, setPasswordRequired] = useState(false);
  const [unlocked, setUnlocked] = useState(false);
  const [loading, setLoading] = useState(true);
  const [entries, setEntries] = useState<AuthEntry[]>([]);
  const [entryCount, setEntryCount] = useState(0);
  const [codes, setCodes] = useState<Record<string, AuthCode>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const [search, setSearch] = useState("");
  const [groupFilters, setGroupFilters] = useState<string[]>([]);
  const [category, setCategory] = useState("all");
  const [layout, setLayout] = useState<"grid" | "list">("grid");
  const [sort, setSort] = useState("custom");
  const [mobileToolsOpen, setMobileToolsOpen] = useState(false);
  const [sorting, setSorting] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(100);
  const gridPagination = useGridPageSize<HTMLDivElement>(pageSize);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const drag = useSortableDrag({
    selector: "[data-authenticator-sort-id]", attribute: "data-authenticator-sort-id", layout: layout === "list" ? "list" : "grid",
    enabled: sorting && sort === "custom" && !busy && unlocked,
    canMove: (source, target) => entries.find(entry => entry.id === source)?.pinned === entries.find(entry => entry.id === target)?.pinned,
    onMove: moveAuthenticatorEntry,
  });
  const [draft, setDraft] = useState<AuthInput | null>(null);
  const [qrStaged, setQrStaged] = useState<{ token: string; entryId: string; duplicate: boolean; issuer: string; account: string } | null>(null);
  const [qrDropActive, setQrDropActive] = useState(false);
  const [qrDecoding, setQrDecoding] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const draftSurfaceRef = useRef<HTMLDivElement>(null);
  const [modal, setModal] = useState<"import" | "export" | "delete" | "delete-all" | null>(null);
  const [uriText, setUriText] = useState("");
  const [preview, setPreview] = useState<AuthPreview | null>(null);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [exportFormat, setExportFormat] = useState<"cloudhub" | "plain">("cloudhub");
  const [acknowledgePlain, setAcknowledgePlain] = useState(false);
  const [copied, setCopied] = useState("");
  const [copyNotice, setCopyNotice] = useState<{ text: string; failed: boolean } | null>(null);
  const [showDraftSecret, setShowDraftSecret] = useState(false);
  const [savedSecret, setSavedSecret] = useState("");
  const [revealingSecret, setRevealingSecret] = useState(false);
  const [qrShare, setQrShare] = useState<{ entry: AuthEntry; uri: string; remaining: number; loading: boolean; error: string } | null>(null);
  const [qrUriCopied, setQrUriCopied] = useState(false);
  const secretRequest = useRef(0);
  const secretRevealTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const qrRequest = useRef(0);
  const qrCopyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeQrModal = useCallback(() => {
    ++qrRequest.current;
    if (qrCopyTimer.current) { clearTimeout(qrCopyTimer.current); qrCopyTimer.current = null; }
    setQrShare(null);
    setQrUriCopied(false);
  }, []);
  const openQrModal = useCallback(async (entry: AuthEntry) => {
    const request = ++qrRequest.current;
    if (qrCopyTimer.current) { clearTimeout(qrCopyTimer.current); qrCopyTimer.current = null; }
    setQrUriCopied(false);
    setQrShare({ entry, uri: "", remaining: QR_REVEAL_SECONDS, loading: true, error: "" });
    try {
      const secret = await client.revealSecret(entry.id);
      if (request !== qrRequest.current || !alive.current) return;
      setQrShare({ entry, uri: buildOtpAuthUri(entry, secret), remaining: QR_REVEAL_SECONDS, loading: false, error: "" });
    } catch {
      if (request !== qrRequest.current || !alive.current) return;
      setQrShare({ entry, uri: "", remaining: 0, loading: false, error: runningInTauri ? "读取已保存密钥失败，请确认密码库已解锁后重试" : "生成二维码仅支持 CloudHub 原生客户端" });
    }
  }, []);
  const copyQrUri = useCallback(async () => {
    if (!qrShare?.uri) return;
    try {
      await navigator.clipboard.writeText(qrShare.uri);
      if (!alive.current) return;
      setQrUriCopied(true);
      if (qrCopyTimer.current) clearTimeout(qrCopyTimer.current);
      qrCopyTimer.current = setTimeout(() => { if (alive.current) setQrUriCopied(false); }, 2500);
    } catch {
      if (alive.current) setQrShare((current) => current ? { ...current, error: "复制 OTP 链接失败，请检查剪贴板权限" } : current);
    }
  }, [qrShare?.uri]);
  const hideDraftSecret = useCallback(() => {
    ++secretRequest.current;
    if (secretRevealTimer.current) { clearTimeout(secretRevealTimer.current); secretRevealTimer.current = null; }
    setShowDraftSecret(false);
    setSavedSecret("");
    setRevealingSecret(false);
  }, []);
  const toggleDraftSecret = useCallback(async () => {
    if (showDraftSecret) { hideDraftSecret(); return; }
    if (!draft || revealingSecret) return;
    const request = ++secretRequest.current;
    setError("");
    try {
      if (draft.id && !draft.secret) {
        setRevealingSecret(true);
        const secret = await client.revealSecret(draft.id);
        if (request !== secretRequest.current) return;
        setSavedSecret(secret);
      }
      if (request !== secretRequest.current) return;
      setShowDraftSecret(true);
      secretRevealTimer.current = setTimeout(hideDraftSecret, 15_000);
    } catch {
      if (request === secretRequest.current) setError(runningInTauri ? "读取已保存密钥失败，请确认密码库已解锁后重试" : "查询已保存密钥仅支持 CloudHub 原生客户端");
    } finally {
      if (request === secretRequest.current) setRevealingSecret(false);
    }
  }, [draft, revealingSecret, showDraftSecret, hideDraftSecret]);
  useEffect(() => {
    hideDraftSecret();
    return () => { ++secretRequest.current; if (secretRevealTimer.current) clearTimeout(secretRevealTimer.current); };
  }, [draft?.id, hideDraftSecret]);
  useEffect(() => {
    if (!qrShare?.uri || qrShare.loading) return;
    const timer = setInterval(() => {
      setQrShare((current) => {
        if (!current?.uri || current.loading) return current;
        if (current.remaining <= 1) {
          ++qrRequest.current;
          return null;
        }
        return { ...current, remaining: current.remaining - 1 };
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [qrShare?.uri, qrShare?.loading]);
  useEffect(() => {
    const hideSensitive = () => { hideDraftSecret(); closeQrModal(); };
    const hideWhenBackground = () => { if (document.visibilityState === "hidden") hideSensitive(); };
    window.addEventListener("blur", hideSensitive);
    document.addEventListener("visibilitychange", hideWhenBackground);
    return () => { window.removeEventListener("blur", hideSensitive); document.removeEventListener("visibilitychange", hideWhenBackground); };
  }, [hideDraftSecret, closeQrModal]);
  const otpPresetHint = useMemo(() => draft ? otpPreset(draft.issuer) : "", [draft?.issuer]);
  const otpParamsDiffer = !!draft && (draft.kind !== DEFAULT_OTP_PARAMS.kind || draft.algorithm !== DEFAULT_OTP_PARAMS.algorithm || draft.digits !== DEFAULT_OTP_PARAMS.digits || (draft.kind !== "hotp" && draft.period !== DEFAULT_OTP_PARAMS.period));
  const alive = useRef(true);
  const epoch = useRef(0);
  const activity = useRef(0);
  const timerBusy = useRef(false);
  const actionBusy = useRef(false);
  const scanning = useRef(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearDraftQrStage = useCallback((notifyServer = false) => {
    setQrStaged((prev) => {
      if (prev && notifyServer) void client.cancel().catch(() => {});
      return null;
    });
    setDraft((current) => current ? { ...current, stageToken: undefined, stageEntryId: undefined } : current);
  }, []);
  const closeDraftDialog = useCallback(() => {
    hideDraftSecret();
    setQrDropActive(false);
    setQrDecoding(false);
    setAdvancedOpen(false);
    setQrStaged((prev) => {
      if (prev) void client.cancel().catch(() => {});
      return null;
    });
    setDraft(null);
    setError("");
  }, [hideDraftSecret]);
  const openDraftDialog = useCallback((initial: AuthInput) => {
    hideDraftSecret();
    setQrDropActive(false);
    setQrDecoding(false);
    setQrStaged((prev) => {
      if (prev) void client.cancel().catch(() => {});
      return null;
    });
    const nonDefault = initial.kind !== DEFAULT_OTP_PARAMS.kind || initial.algorithm !== DEFAULT_OTP_PARAMS.algorithm || initial.digits !== DEFAULT_OTP_PARAMS.digits || (initial.kind !== "hotp" && initial.period !== DEFAULT_OTP_PARAMS.period);
    setAdvancedOpen(nonDefault);
    setDraft(initial);
    setError("");
  }, [hideDraftSecret]);
  const parseDraftQr = useCallback(async (input: { qr: boolean; image?: number[]; path?: string; text?: string }) => {
    if (actionBusy.current || qrDecoding) return;
    actionBusy.current = true;
    setQrDecoding(true);
    setBusy(true);
    setError("");
    try {
      const data = await client.prepare(input);
      if (!alive.current || !data) return;
      if (!data.items.length) {
        setError(data.errors[0] || "未在图片中识别到有效的 OTP 二维码");
        return;
      }
      if (data.items.length > 1) {
        hideDraftSecret();
        setQrStaged(null);
        setDraft(null);
        setModal("import");
        setPreview(data);
        setChoices(Object.fromEntries(data.items.map((item) => [item.entry.id, item.duplicateId ? "skip" : "add"])));
        return;
      }
      const item = data.items[0];
      const parsed = item.entry;
      hideDraftSecret();
      setQrStaged({
        token: data.token,
        entryId: parsed.id,
        duplicate: Boolean(item.duplicateId),
        issuer: parsed.issuer,
        account: parsed.account,
      });
      setDraft((current) => {
        const base = current ?? emptyDraft();
        return {
          ...base,
          issuer: parsed.issuer || base.issuer,
          account: parsed.account || base.account,
          kind: parsed.kind,
          algorithm: parsed.algorithm,
          digits: parsed.digits,
          period: parsed.period,
          counter: parsed.counter,
          secret: "",
          stageToken: data.token,
          stageEntryId: parsed.id,
        };
      });
      const nonDefault = parsed.kind !== DEFAULT_OTP_PARAMS.kind || parsed.algorithm !== DEFAULT_OTP_PARAMS.algorithm || parsed.digits !== DEFAULT_OTP_PARAMS.digits || (parsed.kind !== "hotp" && parsed.period !== DEFAULT_OTP_PARAMS.period);
      if (nonDefault) setAdvancedOpen(true);
    } catch (reason) {
      if (alive.current) setError(reason instanceof Error ? reason.message : "二维码识别失败，请确认图片清晰包含 OTP 二维码");
    } finally {
      actionBusy.current = false;
      if (alive.current) {
        setQrDecoding(false);
        setBusy(false);
      }
    }
  }, [hideDraftSecret, qrDecoding]);
  const parseDraftImageFile = useCallback(async (file: File) => {
    if (!file.type.startsWith("image/")) {
      setError("请拖入或粘贴图片文件（支持 PNG / JPEG / GIF / WebP）");
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setError("二维码图片不能超过 10 MiB");
      return;
    }
    const bytes = [...new Uint8Array(await file.arrayBuffer())];
    await parseDraftQr({ qr: true, image: bytes });
  }, [parseDraftQr]);
  useEffect(() => {
    if (!draft) return;
    const onPaste = (event: globalThis.ClipboardEvent) => {
      if (!event.clipboardData) return;
      const files = [...event.clipboardData.files];
      const imageFile = files.find((item) => item.type.startsWith("image/"))
        ?? [...event.clipboardData.items].find((item) => item.kind === "file" && item.type.startsWith("image/"))?.getAsFile()
        ?? null;
      if (imageFile) {
        event.preventDefault();
        void parseDraftImageFile(imageFile);
        return;
      }
      const text = event.clipboardData.getData("text/plain").trim();
      if (/^otpauth(?:-migration)?:\/\//i.test(text)) {
        event.preventDefault();
        void parseDraftQr({ qr: false, text });
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [draft, parseDraftImageFile, parseDraftQr]);
  useEffect(() => {
    if (!draft || !runningInTauri || mobile) return;
    let disposed = false;
    const listener = getCurrentWebview().onDragDropEvent((event) => {
      const payload = event.payload;
      if (payload.type === "leave") {
        setQrDropActive(false);
        return;
      }
      const box = draftSurfaceRef.current?.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const x = payload.position.x / dpr;
      const y = payload.position.y / dpr;
      const inside = !box || (x >= box.left - 24 && x <= box.right + 24 && y >= box.top - 24 && y <= box.bottom + 24);
      setQrDropActive(inside && payload.type !== "drop");
      if (payload.type !== "drop" || !inside) return;
      setQrDropActive(false);
      if (payload.paths.length !== 1) {
        setError("请一次拖入一张二维码图片");
        return;
      }
      if (!disposed) void parseDraftQr({ qr: true, path: payload.paths[0] });
    }).catch(() => () => {});
    return () => {
      disposed = true;
      setQrDropActive(false);
      void listener.then((unlisten) => unlisten()).catch(() => {});
    };
  }, [draft, mobile, parseDraftQr]);
  const handleDraftDomDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (![...event.dataTransfer.types].includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    if (!qrDropActive) setQrDropActive(true);
  };
  const handleDraftDomDrop = (event: DragEvent<HTMLDivElement>) => {
    const file = [...event.dataTransfer.files].find((item) => item.type.startsWith("image/"));
    if (!file) {
      setQrDropActive(false);
      return;
    }
    event.preventDefault();
    setQrDropActive(false);
    void parseDraftImageFile(file);
  };
  const clearSecrets = useCallback(() => {
    ++epoch.current; setUnlocked(false); setEntries([]); setCodes({}); setDraft(null); setQrStaged(null); setQrDropActive(false); setQrDecoding(false); setModal(null);
    setPreview(null); setChoices({}); setSelected(new Set()); setSorting(false); setPassword("");
    setUriText("");
    setCopied(""); setCopyNotice(null); if (copyTimer.current) clearTimeout(copyTimer.current);
    hideDraftSecret();
    closeQrModal();
  }, [hideDraftSecret, closeQrModal]);
  useEffect(() => {
    alive.current = true;
    void openVault();
    return () => { alive.current = false; ++epoch.current; ++qrRequest.current; if (copyTimer.current) clearTimeout(copyTimer.current); if (qrCopyTimer.current) clearTimeout(qrCopyTimer.current); void client.lock(); };
  }, []);

  useEffect(() => {
    if (!mobile) return;
    const visibility = () => {
      // System camera and document pickers temporarily cover the WebView.
      if (actionBusy.current || scanning.current) return;
      if (document.visibilityState === "hidden") { clearSecrets(); void client.lock(); }
      else void openVault();
    };
    document.addEventListener("visibilitychange", visibility);
    return () => document.removeEventListener("visibilitychange", visibility);
  }, [mobile, clearSecrets]);

  async function openVault() {
    try { const status = await client.status(); if (alive.current) { setPasswordRequired(status.passwordRequired); setUnlocked(status.unlocked); setEntryCount(status.entryCount); } }
    catch (reason) { if (alive.current) setError(reason instanceof Error ? reason.message : "读取验证器状态失败"); }
    finally { if (alive.current) setLoading(false); }
  }

  async function refresh() {
    const request = epoch.current;
    const items = await client.list();
    if (alive.current && request === epoch.current) { setEntries(items); setEntryCount(items.length); setSelected((old) => new Set([...old].filter((id) => items.some((item) => item.id === id)))); }
  }
  useEffect(() => { if (unlocked) void refresh().catch((reason) => { setEntries([]); setSelected(new Set()); setError(platformErrorMessage(reason, "读取验证码失败")); }); }, [unlocked]);
  const groups = useMemo(() => [...new Set(entries.map((entry) => entry.group).filter(Boolean))].sort(), [entries]);
  const issuers = useMemo(() => [...new Set(entries.map((entry) => entry.issuer.trim()).filter(Boolean))].sort(), [entries]);
  const groupOptions = useMemo(() => groups.map((name) => ({ value: name, label: name, count: entries.filter((entry) => entry.group === name).length })), [groups, entries]);
  const categories = useMemo(() => {
    const counts = new Map<string, { id: string; issuer: string; label: string; count: number }>();
    for (const entry of entries) {
      const id = issuerKey(entry.issuer);
      const existing = counts.get(id);
      if (existing) existing.count++;
      else counts.set(id, { id, issuer: entry.issuer, label: entry.issuer.trim() || "未指定服务商", count: 1 });
    }
    return [...counts.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  }, [entries]);
  useEffect(() => {
    if (category !== "all" && !categories.some((item) => item.id === category)) setCategory("all");
  }, [categories, category]);
  const filtered = useMemo(() => {
    const keyword = search.trim().toLocaleLowerCase();
    return entries.filter((e) => (category === "all" || issuerKey(e.issuer) === category) && (groupFilters.length === 0 || groupFilters.includes(e.group)) && (!keyword || `${e.issuer} ${e.account} ${e.note} ${e.group}`.toLocaleLowerCase().includes(keyword)))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || (sort === "name" ? a.issuer.localeCompare(b.issuer) || a.account.localeCompare(b.account) : a.order - b.order));
  }, [entries, category, groupFilters, search, sort]);
  useEffect(() => { setPage(1); }, [category, groupFilters, search, sort]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / gridPagination.pageSize));
  const safePage = Math.min(page, pageCount);
  const visible = filtered.slice((safePage - 1) * gridPagination.pageSize, safePage * gridPagination.pageSize);
  async function moveAuthenticatorEntry(source: string, target: string) {
    if (!sorting || sort !== "custom" || actionBusy.current) return;
    const sourceEntry = entries.find(entry => entry.id === source), targetEntry = entries.find(entry => entry.id === target);
    if (!sourceEntry || !targetEntry || sourceEntry.pinned !== targetEntry.pinned) return;
    const keys = visible.filter(entry => entry.pinned === sourceEntry.pinned).map(entry => entry.id);
    const from = keys.indexOf(source), to = keys.indexOf(target);
    if (from < 0 || to < 0 || from === to) return;
    const reordered = [...keys];
    reordered.splice(from, 1); reordered.splice(to, 0, source);
    const affected = new Set(keys);
    const ordered = [...entries].sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.order - b.order);
    let cursor = 0;
    const nextIds = ordered.map(entry => affected.has(entry.id) ? reordered[cursor++] : entry.id);
    const nextEntries = nextIds.map((id, order) => ({ ...entries.find(entry => entry.id === id)!, order }));
    setEntries(nextEntries);
    await action(async () => {
      try {
        for (const entry of nextEntries) {
          const previous = entries.find(item => item.id === entry.id);
          if (previous?.order !== entry.order) await client.save(entry);
        }
        await refresh();
        setMessage("验证码顺序已保存");
      } catch (reason) {
        await refresh().catch(() => {});
        throw reason;
      }
    });
  }
  const visibleIds = visible.map((entry) => entry.id).join(",");
  useEffect(() => {
    if (!unlocked) return;
    let cancelled = false;
    const request = epoch.current;
    setCodes({});
    const tick = async () => {
      if (mobile && document.visibilityState === "hidden") return;
      if (timerBusy.current) return;
      timerBusy.current = true;
      try {
        const next = await client.codes(visibleIds ? visibleIds.split(",") : []);
        if (!cancelled && request === epoch.current) setCodes(Object.fromEntries(next.map((code) => [code.id, code])));
      } catch (reason) {
        if (!cancelled && request === epoch.current) { clearSecrets(); setError(reason instanceof Error ? reason.message : "验证器已锁定"); }
      } finally { timerBusy.current = false; }
    };
    void tick(); const timer = setInterval(() => void tick(), 1000);
    const visibility = () => { if (!mobile && document.visibilityState !== "hidden") void tick(); };
    document.addEventListener("visibilitychange", visibility);
    return () => { cancelled = true; clearInterval(timer); document.removeEventListener("visibilitychange", visibility); };
  }, [unlocked, visibleIds, clearSecrets, mobile]);

  function touch() {
    if (unlocked && Date.now() - activity.current > 15_000) { activity.current = Date.now(); void client.touch().catch(() => clearSecrets()); }
  }
  async function action(operation: () => Promise<void>) {
    if (actionBusy.current) return;
    actionBusy.current = true;
    setBusy(true); setError(""); setMessage("");
    try { await operation(); }
    catch (reason) {
      const text = reason instanceof Error ? reason.message : "操作失败"; setError(text);
      if (text.includes("锁定")) clearSecrets();
    } finally { actionBusy.current = false; if (alive.current) setBusy(false); }
  }
  async function unlock(event: FormEvent) {
    event.preventDefault();
    const value = password; setPassword("");
    await action(async () => { await client.unlock(value, false); if (alive.current) { ++epoch.current; setPasswordRequired(false); setUnlocked(true); } });
  }
  async function copyCode(entry: AuthEntry, target: "current" | "next" | "account" = "current") {
    if (actionBusy.current) return;
    actionBusy.current = true; setBusy(true);
    const request = epoch.current;
    if (copyTimer.current) clearTimeout(copyTimer.current);
    try {
      await client.copy(entry.id, target);
      if (alive.current && request === epoch.current) {
        setCopied(`${entry.id}:${target}`);
        const label = target === "account" ? "账号" : target === "next" ? "下一个验证码" : "验证码";
        setCopyNotice({ text: `${entry.issuer || "未指定服务商"} · ${entry.account || "未指定账户"}：${label}复制成功`, failed: false });
      }
    } catch (reason) {
      if (alive.current && request === epoch.current) {
        const text = reason instanceof Error ? reason.message : "请重试";
        if (text.includes("锁定")) clearSecrets();
        setCopied(""); setCopyNotice({ text: `复制失败：${text}`, failed: true });
      }
    } finally {
      actionBusy.current = false;
      if (alive.current) {
        setBusy(false);
        copyTimer.current = setTimeout(() => { setCopied(""); setCopyNotice(null); }, 3000);
      }
    }
  }
  function closeModal() {
    if (modal === "import") void client.cancel().catch(() => {});
    setModal(null); setPreview(null); setChoices({}); setUriText("");
    setAcknowledgePlain(false);
  }
  async function prepare(qr: boolean, text?: string, image?: number[]) {
    setUriText("");
    await action(async () => {
      const data = await client.prepare({ qr, text, image });
      if (data) { setPreview(data); setChoices(Object.fromEntries(data.items.map((item) => [item.entry.id, item.duplicateId ? "skip" : "add"]))); }
    });
  }
  const initialOtpImportStarted = useRef(false);
  useEffect(() => {
    if (!initialOtpUri) {
      initialOtpImportStarted.current = false;
      return;
    }
    if (!mobile || !unlocked || initialOtpImportStarted.current) return;
    initialOtpImportStarted.current = true;
    setModal("import");
    void prepare(false, initialOtpUri).finally(() => onInitialOtpUriHandled?.());
  }, [mobile, initialOtpUri, unlocked]);
  async function scanOtp() {
    if (scanning.current || actionBusy.current) return;
    scanning.current = true; setBusy(true); setError("");
    try {
      const permissions = await requestPermissions();
      if (permissions !== "granted") { setError("未获得相机权限，请在系统设置中允许后重试"); return; }
      const result = await scan({ windowed: false, formats: [Format.QRCode] });
      const scanned = result.content?.trim() || "";
      if (!/^otpauth(-migration)?:\/\//i.test(scanned)) { setError("请扫描 OTP 验证码二维码"); return; }
      await prepare(false, scanned);
    } catch { setError("扫码已取消或相机不可用，可改为导入图片或粘贴地址"); }
    finally { scanning.current = false; if (alive.current) setBusy(false); }
  }
  async function pasteImage(event: ClipboardEvent<HTMLTextAreaElement>) {
    const file = [...event.clipboardData.files].find((item) => item.type.startsWith("image/"));
    if (!file) return;
    event.preventDefault();
    if (file.size > 10 * 1024 * 1024) { setError("二维码图片不能超过 10 MiB"); return; }
    await prepare(true, undefined, [...new Uint8Array(await file.arrayBuffer())]);
  }
  const exportIds = entries.filter(entry => selected.has(entry.id)).map(entry => entry.id);
  const activeCategory = categories.find(item => item.id === category)?.label;
  const mobileToolsSummary = [search.trim(), groupFilters.length === 1 ? groupFilters[0] : groupFilters.length ? `已选 ${groupFilters.length} 个分组` : "", category !== "all" ? activeCategory : "", sort === "custom" ? "" : "名称顺序"].filter(Boolean).join(" · ") || "全部验证码";
  const alerts = <>{error && !modal && !draft && <ToastNotice message={error} tone="error" />}{message && <ToastNotice message={message} />}</>;

  const panelClassName = `auth-panel${mobile ? " auth-mobile" : ""}`;
  if (loading) return <section className={panelClassName}><p role="status">正在读取验证器状态…</p></section>;
  if (!unlocked) return <section className={panelClassName}><h2><ShieldCheck size={22} /> {mobile ? "身份验证器" : "验证器"}</h2>{passwordRequired ? <><>{alerts}</><form className="auth-unlock" onSubmit={(event) => void unlock(event)}>
    <LockKeyhole size={38} /><h3>迁移已有验证器</h3><p>已有数据由旧主密码加密。输入一次原密码后，改为打开即用，验证码保持不变。</p>
    <DialogField label="原主密码"><input type="password" autoComplete="current-password" autoFocus required maxLength={1024} value={password} onChange={(event) => setPassword(event.target.value)} /></DialogField>
    <button className="auth-primary" disabled={busy} type="submit">{busy ? "正在迁移…" : "迁移并打开"}</button>
  </form></> : <><>{alerts}</><div className="auth-empty auth-unavailable" role="status"><span className="auth-empty-icon" aria-hidden="true"><ShieldCheck size={30} /></span><h3>验证器暂时不可用</h3><p>{error || "本地服务未连接，请确认移动端调试服务已启动。"}</p><button disabled={busy} onClick={() => void action(openVault)}>{busy ? "连接中…" : "重新连接"}</button></div></>}</section>;

  return <section className={panelClassName} onPointerDown={touch} onKeyDown={touch}>
    <ToastNotice message={copyNotice?.text} tone={copyNotice?.failed ? "error" : "info"} />
    <div className="auth-header">
      <div className="auth-header-title">
        {!mobile && <span className="auth-header-badge" aria-hidden="true"><ShieldCheck size={18} /></span>}
        <div className="auth-header-copy">
          <h2>
            {mobile && <ShieldCheck size={20} />}
            <span>{mobile ? "身份验证器" : "验证器"}</span>
            {!mobile && <em className="auth-header-count" aria-label={`共 ${entryCount} 个验证码`}>{entryCount}</em>}
          </h2>
          <span>{mobile ? `${entryCount} 个验证码 · 本地加密保存` : "TOTP / HOTP 动态口令 · 密钥仅加密保存于当前设备"}</span>
        </div>
      </div>
      <div className="auth-actions">
        <button className="auth-primary" disabled={busy} onClick={() => openDraftDialog(emptyDraft())}><Plus size={15} /> 新增</button>
        <button disabled={busy} onClick={() => { setModal("import"); setError(""); }}><Upload size={14} /> 导入</button>
        <button disabled={busy || !entries.length} title="勾选验证码后可导出部分条目" onClick={() => { setModal("export"); setError(""); }}><Download size={14} /> {selected.size ? `导出所选（${selected.size}）` : "选择导出"}</button>
        {entryCount > 0 && <button className="auth-btn-danger-ghost" disabled={busy} onClick={() => setModal("delete-all")}><Trash2 size={14} /> 清空重录</button>}
      </div>
    </div>{alerts}
    {mobile && <button type="button" className="mobile-list-filter-toggle auth-mobile-tools-toggle" aria-expanded={mobileToolsOpen} aria-controls="auth-mobile-tools-panel" onClick={() => setMobileToolsOpen(open => !open)}><Filter size={15} aria-hidden="true" /><span>筛选与显示 · {mobileToolsSummary}</span><ChevronDown size={15} aria-hidden="true" /></button>}
    <div id={mobile ? "auth-mobile-tools-panel" : undefined} hidden={mobile && !mobileToolsOpen} className={mobile ? "auth-mobile-tools-panel" : "auth-desktop-shell"}>
      <div className="auth-toolbar">
        <div className="auth-search">
          <Search size={15} aria-hidden="true" />
          <input aria-label="搜索验证码" placeholder="搜索服务商、账户或备注" value={search} onChange={(event) => setSearch(event.target.value)} />
          {search && <button type="button" className="auth-search-clear" aria-label="清空搜索" title="清空搜索" onClick={() => setSearch("")}><X size={13} /></button>}
        </div>
        {groups.length > 0 && <MultiSelectFilter className="auth-group-filter" label="分组" ariaLabel="筛选验证码分组" allLabel="全部分组" total={entries.length} options={groupOptions} selected={groupFilters} onChange={setGroupFilters} />}
        <select className="auth-sort-select" aria-label="验证码排序" value={sort} onChange={(event) => setSort(event.target.value)}><option value="custom">自定义顺序</option><option value="name">按服务商名称</option></select>
        <div className="auth-view" role="group" aria-label="显示方式">
          <button aria-label="卡片视图" title="卡片视图" aria-pressed={layout === "grid"} onClick={() => setLayout("grid")}><Grid2X2 size={15} /></button>
          <button aria-label="列表视图" title="列表视图" aria-pressed={layout === "list"} onClick={() => setLayout("list")}><List size={15} /></button>
        </div>
        {!mobile && entries.length > 0 && <>
          <span className="auth-toolbar-divider" aria-hidden="true" />
          <SortSelectionControls label="验证码" keys={visible.map(entry => entry.id)} selected={selected} sorting={sorting} scope="本页" onToggleAll={() => setSelected(old => { const next = new Set(old); const all = visible.length > 0 && visible.every(entry => next.has(entry.id)); visible.forEach(entry => all ? next.delete(entry.id) : next.add(entry.id)); return next; })} onSortingChange={next => { setSorting(next); if (next && sort !== "custom") { setSort("custom"); setPage(1); } }} disabled={busy || visible.length < 1} />
        </>}
      </div>
      {entries.length > 0 && <div className="auth-filters">
        <div className="auth-categories" role="group" aria-label="服务商分类统计">
          {[{ id: "all", issuer: "", label: "全部", count: entries.length }, ...categories].map((item) => <button className={`auth-category ${item.id === "all" ? "is-all" : issuerTone(item.issuer)}`} key={item.id} aria-label={`${item.id === "all" ? "全部服务商" : item.label}，共 ${item.count} 项`} aria-pressed={category === item.id} onClick={() => setCategory(item.id)}>{item.id === "all" ? <Layers size={13} className="auth-category-all-icon" aria-hidden="true" /> : <ProviderIcon issuer={item.issuer} size={14} />}<span className="auth-category-name">{item.label}</span><strong>{item.count}</strong></button>)}
        </div>
      </div>}
      {!mobile && entries.length > 0 && (selected.size > 0 || sorting) && <div className="auth-selection-bar">
        <div className="auth-selection-summary">{sorting ? <span>拖动卡片左上角手柄调整顺序 · 置顶与未置顶条目分开排序</span> : <span>已选 <strong>{selected.size}</strong> 项验证码</span>}</div>
        {selected.size > 0 && <div className="auth-selection-actions"><button className="auth-primary" disabled={busy} onClick={() => { setModal("export"); setError(""); }}><Download size={13} /> 导出所选</button><button onClick={() => setSelected(new Set())}>取消选择</button><button className="auth-btn-danger-ghost" disabled={busy} onClick={() => setModal("delete")}><Trash2 size={13} /> 删除所选</button></div>}
      </div>}
    </div>
    {mobile && entries.length > 0 && <div className="auth-selection"><SortSelectionControls label="验证码" keys={visible.map(entry => entry.id)} selected={selected} sorting={sorting} scope="本页" onToggleAll={() => setSelected(old => { const next = new Set(old); const all = visible.length > 0 && visible.every(entry => next.has(entry.id)); visible.forEach(entry => all ? next.delete(entry.id) : next.add(entry.id)); return next; })} onSortingChange={next => { setSorting(next); if (next && sort !== "custom") { setSort("custom"); setPage(1); } }} disabled={busy || visible.length < 1} />{sorting && <span>已选 {selected.size} 项 · 置顶与未置顶条目分开排序</span>}{selected.size > 0 ? <><button className="auth-primary" disabled={busy} onClick={() => { setModal("export"); setError(""); }}><Download size={14} /> 导出所选</button><button onClick={() => setSelected(new Set())}>取消选择</button><button disabled={busy} onClick={() => setModal("delete")}><Trash2 size={14} /> 删除所选</button></> : !sorting && <span className="auth-hint">勾选验证码后可导出部分条目</span>}</div>}
    {!visible.length ? <div className="auth-empty"><KeyRound size={36} /><h3>{entries.length ? "没有匹配的验证码" : "还没有验证码"}</h3><p>{entries.length ? "调整搜索条件、服务商类别或分组。" : "导入 Ente 文件、识别二维码图片，或手动添加 OTP 密钥。"}</p></div> : <div ref={gridPagination.gridRef} className={`auth-cards ${layout === "list" ? "auth-list" : ""}`}>
      {visible.map((entry) => { const code = codes[entry.id]; return <article className={`auth-card ${code && code.remaining <= 5 && entry.kind !== "hotp" ? "auth-expiring" : ""}`} data-authenticator-sort-id={entry.id} key={entry.id}>
        <div className="auth-card-heading"><div className="auth-card-top">{sorting ? <button type="button" className="auth-drag-handle" aria-label={`拖动排序 ${entry.issuer} ${entry.account}`} title="拖动排序" disabled={busy} onPointerDown={event => drag.startDrag(event, entry.id)}><GripVertical size={16} /></button> : <label><input aria-label={`选择 ${entry.issuer} ${entry.account}`} type="checkbox" checked={selected.has(entry.id)} onChange={(event) => setSelected((old) => { const next = new Set(old); event.target.checked ? next.add(entry.id) : next.delete(entry.id); return next; })} /></label>}<div className="auth-identity"><strong title={entry.issuer}>{entry.issuer || "未指定服务商"}</strong></div>
          <button className={entry.pinned ? "auth-pinned" : ""} aria-label={`${entry.pinned ? "取消置顶" : "置顶"} ${entry.account}`} disabled={busy} onClick={() => void action(async () => { await client.save({ ...entry, pinned: !entry.pinned }); await refresh(); })}><Star size={16} fill={entry.pinned ? "currentColor" : "none"} /></button>
          <button aria-label={`编辑 ${entry.account}`} onClick={() => openDraftDialog({ ...entry, secret: "" })}><Edit3 size={15} /></button>
          <ProviderIcon issuer={entry.issuer} />
        </div><div className="auth-account"><span>{entry.account || "未指定账户"}</span><button type="button" className="auth-copy-account" aria-label={`复制账号 ${entry.account}`} title="复制账号" disabled={busy || !entry.account} onClick={() => void copyCode(entry, "account")}>{copied === `${entry.id}:account` ? <Check size={14} /> : <Copy size={14} />}</button><button type="button" className="auth-qr-account" aria-label={`显示二维码 ${entry.account || entry.issuer || "验证码"}`} title="显示二维码（扫码导入）" disabled={busy} onClick={() => void openQrModal(entry)}><QrCode size={14} /></button></div></div>
        <div className="auth-code-row"><button className="auth-code" aria-label={`复制 ${entry.account} 验证码`} title="复制当前验证码" disabled={busy || !code} onClick={() => void copyCode(entry)}>{displayCode(code?.current)}{copied === `${entry.id}:current` ? <Check size={15} /> : <Copy size={15} />}</button>
          {entry.kind !== "hotp" && <div className="auth-next"><span>下一个</span><button aria-label={`复制 ${entry.account} 下一个验证码`} title="复制下一个验证码" disabled={busy || !code?.next} onClick={() => void copyCode(entry, "next")}><strong>{displayCode(code?.next ?? undefined)}</strong>{copied === `${entry.id}:next` ? <Check size={13} /> : <Copy size={13} />}</button></div>}
        </div>
        <div className="auth-card-footer"><span>{entry.group}{entry.note && <span title={entry.note}>{entry.group ? " · " : ""}{entry.note}</span>}</span>{entry.kind === "hotp" ? <button disabled={busy} onClick={() => void action(async () => { await client.advance(entry.id); await refresh(); setCodes({}); })}>下一码 · 计数 {entry.counter}</button> : <span>{code ? `${code.remaining} 秒` : "计算中…"}</span>}</div>
        {entry.kind !== "hotp" && <div className="auth-progress" role="progressbar" aria-label={`${entry.account} 剩余时间`} aria-valuemin={0} aria-valuemax={entry.period} aria-valuenow={code?.remaining ?? 0}><i style={{ transform: `scaleX(${code ? code.remaining / code.period : 0})` }} /></div>}
      </article>; })}
    </div>}
    {filtered.length > 0 && <PaginationBar className="auth-pagination store-pagination" page={safePage} pageSize={pageSize} paginationPageSize={gridPagination.pageSize} total={filtered.length} onPageChange={setPage} onPageSizeChange={(size) => { setPageSize(size); setPage(1); }} pageSizeOptions={[...PAGE_SIZE_OPTIONS, 100]} />}

    {draft && <Modal sizeStorageKey="features/authenticator/authenticator-panel/authenticator-panel" title={draft.id ? "编辑验证码" : "新增验证码"} busy={busy} mobileForm={mobile} close={closeDraftDialog} onSubmit={(event) => { event.preventDefault(); const input = draft; hideDraftSecret(); setDraft({ ...draft, secret: "" }); void action(async () => { await client.save(input); setQrStaged(null); setDraft(null); await refresh(); setMessage("验证码已保存"); }); }} footer={<><button type="button" className="secondary" disabled={busy} onClick={closeDraftDialog}>取消</button><button className="primary" disabled={busy || qrDecoding} type="submit">{busy && !qrDecoding ? "保存中…" : "保存"}</button></>}>
      <div
        ref={draftSurfaceRef}
        className={`auth-editor-shell${qrDropActive ? " is-drop-active" : ""}`}
        onDragOver={handleDraftDomDragOver}
        onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setQrDropActive(false); }}
        onDrop={handleDraftDomDrop}
      >
        {qrStaged ? (
          <div className={`auth-qr-recognized${qrStaged.duplicate ? " is-warning" : ""}`}>
            <div className="auth-qr-recognized-main">
              <ProviderIcon issuer={draft.issuer || qrStaged.issuer} size={22} />
              <div className="auth-qr-recognized-copy">
                <strong>已从二维码识别密钥并自动填充</strong>
                <span>{qrStaged.duplicate ? "提示：密码库中可能已存在相同密钥的验证码，请核对后再保存" : "密钥仅保存在原生进程，可继续完善服务商、分组与备注后直接保存"}</span>
              </div>
            </div>
            <div className="auth-qr-recognized-actions">
              <button type="button" disabled={busy} onClick={() => void parseDraftQr({ qr: true })}>重新选图</button>
              <button type="button" disabled={busy} onClick={() => clearDraftQrStage(true)}>改用手动</button>
            </div>
          </div>
        ) : (
          <div className={`auth-qr-dropzone${qrDropActive ? " is-active" : ""}${qrDecoding ? " is-loading" : ""}`}>
            <div className="auth-qr-dropzone-icon" aria-hidden="true">
              {qrDropActive ? <ImagePlus size={18} /> : <QrCode size={18} />}
            </div>
            <div className="auth-qr-dropzone-copy">
              <strong>{qrDecoding ? "正在识别二维码…" : qrDropActive ? "松开图片即可识别二维码" : draft.id ? "拖入或粘贴新二维码可替换参数与密钥" : "拖入二维码图片，或直接 Ctrl+V 粘贴截图"}</strong>
              <span>支持 PNG / JPEG / WebP 截图与 otpauth:// 链接，自动填入服务商、账户与密钥</span>
            </div>
            <div className="auth-qr-dropzone-actions">
              {mobile && runningInTauri && <button type="button" disabled={busy} onClick={() => void scanOtp()}><QrCode size={14} /> 扫码</button>}
              <button type="button" disabled={busy} onClick={() => void parseDraftQr({ qr: true })}><ImagePlus size={14} /> 选择图片</button>
            </div>
          </div>
        )}

        <div className="auth-editor-section">
          <div className="auth-form-grid">
            <DialogField label="服务商"><GroupNameInput groups={issuers} maxLength={256} list="auth-issuer-options" placeholder="例如 Google、GitHub、OpenAI" value={draft.issuer} onChange={(event) => setDraft({ ...draft, issuer: event.target.value })} /></DialogField>
            <DialogField label="账户"><input maxLength={512} placeholder="邮箱或用户名" value={draft.account} onChange={(event) => setDraft({ ...draft, account: event.target.value })} /></DialogField>
          </div>

          {!qrStaged && (
            <>
              <DialogField label={draft.id ? "OTP 密钥（留空保留原密钥）" : "OTP 密钥"} controlAction={<button type="button" className="auth-secret-eye" disabled={revealingSecret} aria-busy={revealingSecret} aria-label={showDraftSecret ? "隐藏 OTP 密钥" : "显示 OTP 密钥"} aria-pressed={showDraftSecret} title={showDraftSecret ? "隐藏密钥（15 秒后自动清除）" : draft.id && !draft.secret ? "查询已保存密钥" : "显示密钥"} onClick={() => void toggleDraftSecret()}>{showDraftSecret ? <EyeOff size={16} /> : <Eye size={16} />}</button>}><input type={showDraftSecret ? "text" : "password"} autoComplete="off" spellCheck={false} required={!draft.id} maxLength={1024} placeholder={draft.id ? "留空则保留当前已加密密钥" : "粘贴 Base32 密钥，或直接在上方拖入/粘贴二维码"} value={savedSecret || draft.secret || ""} readOnly={!!savedSecret || revealingSecret} onChange={(event) => { setSavedSecret(""); setDraft({ ...draft, secret: event.target.value }); }} /></DialogField>
              {draft.id && <small className="auth-editor-help">{revealingSecret ? "正在读取已保存密钥…" : savedSecret ? "已保存密钥只读显示，15 秒后自动清除；隐藏后可输入新密钥。" : "点击右侧眼睛可查看已保存密钥；输入新密钥会在保存后替换原密钥。"}</small>}
            </>
          )}

          {otpPresetHint && <p className="auth-editor-preset">{otpPresetHint}</p>}

          <div className="auth-form-grid auth-editor-group-row">
            <DialogField label="分组"><GroupNameInput groups={groups} maxLength={128} list="auth-group-options" placeholder="选择已有分组或输入新分组" value={draft.group} onChange={(event) => setDraft({ ...draft, group: event.target.value })} /></DialogField>
            <DialogField label="快捷置顶">
              <label className="auth-pin-toggle">
                <input type="checkbox" checked={draft.pinned} onChange={(event) => setDraft({ ...draft, pinned: event.target.checked })} />
                <span>置顶显示在列表前列</span>
              </label>
            </DialogField>
          </div>
        </div>

        <details className={`auth-advanced-box${otpParamsDiffer ? " is-custom" : ""}`} open={advancedOpen} onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}>
          <summary>
            <span className="auth-advanced-title"><SlidersHorizontal size={13} aria-hidden="true" />高级 OTP 参数与排序</span>
            <span className="auth-advanced-summary">{draft.kind.toUpperCase()} · {draft.algorithm} · {draft.digits} 位 · {draft.kind === "hotp" ? `计数 ${draft.counter}` : `${draft.period} 秒`}</span>
          </summary>
          <div className="auth-advanced-body">
            <div className="auth-form-grid">
              <DialogField label="类型"><select value={draft.kind} onChange={(event) => { const kind = event.target.value as AuthInput["kind"]; setDraft({ ...draft, kind, digits: kind === "steam" ? 5 : 6, algorithm: "SHA1", period: 30 }); }}><option value="totp">TOTP（时间）</option><option value="hotp">HOTP（计数）</option><option value="steam">Steam</option></select></DialogField>
              <DialogField label="算法"><select disabled={draft.kind === "steam"} value={draft.algorithm} onChange={(event) => setDraft({ ...draft, algorithm: event.target.value as AuthInput["algorithm"] })}>{["SHA1", "SHA256", "SHA512"].map((value) => <option key={value} value={value}>{value === "SHA1" ? "SHA1（默认）" : value}</option>)}</select></DialogField>
              <DialogField label="位数"><select disabled={draft.kind === "steam"} value={draft.digits} onChange={(event) => setDraft({ ...draft, digits: Number(event.target.value) })}>{(draft.kind === "steam" ? [5] : [6, 7, 8]).map((value) => <option key={value}>{value}</option>)}</select></DialogField>
              <DialogField label={draft.kind === "hotp" ? "计数" : "周期（秒）"}><input type={draft.kind === "hotp" ? "text" : "number"} inputMode="numeric" pattern={draft.kind === "hotp" ? "[0-9]{1,20}" : undefined} min={1} max={3600} disabled={draft.kind === "steam"} value={draft.kind === "hotp" ? draft.counter : draft.period} onChange={(event) => setDraft({ ...draft, [draft.kind === "hotp" ? "counter" : "period"]: draft.kind === "hotp" ? event.target.value : Number(event.target.value) })} /></DialogField>
              <DialogField label="排序序号"><input type="number" min={-2147483648} max={2147483647} value={draft.order} onChange={(event) => setDraft({ ...draft, order: Number(event.target.value) })} /></DialogField>
            </div>
            <p className="auth-advanced-note">绝大多数服务商默认 SHA1 · 6 位 · 30 秒，仅在服务商明确指定特殊参数时修改。{otpParamsDiffer ? "当前为非默认参数，请确认与服务商一致。" : ""}</p>
          </div>
        </details>

        <DialogField label="备注"><textarea rows={2} maxLength={4096} placeholder="可选备注（例如账号用途、备用恢复说明）" value={draft.note} onChange={(event) => setDraft({ ...draft, note: event.target.value })} /></DialogField>
        {error && <p className="auth-error" role="alert">{error}</p>}
      </div>
    </Modal>}
    {modal === "import" && <Modal sizeStorageKey="features/authenticator/authenticator-panel/authenticator-panel/2" title="导入验证码" busy={busy} close={closeModal} footer={preview ? <><button type="button" className="secondary" disabled={busy} onClick={() => { setPreview(null); setChoices({}); void client.cancel(); }}>重新选择</button><button type="button" className="primary" disabled={busy || !preview.items.length || !Object.values(choices).some((value) => value !== "skip")} onClick={() => void action(async () => { const result = await client.confirmImport(preview.token, preview.items.map((item) => ({ id: item.entry.id, action: choices[item.entry.id] || "skip" }))); closeModal(); await refresh(); setMessage(`导入完成：新增 ${result.added}，更新 ${result.updated}，跳过 ${result.skipped}`); })}>{busy ? "导入中…" : "确认导入"}</button></> : undefined}>
      {!preview ? <><p>支持无口令 CloudHub 完整备份、Ente / OTP 明文文件及 OTP 二维码。旧版加密文件请先用原口令解密后再导入。</p>
        <div className="auth-import-buttons">{mobile && runningInTauri && <button disabled={busy} onClick={() => void scanOtp()}><Grid2X2 size={16} />扫描二维码</button>}<button disabled={busy} onClick={() => void prepare(false)}><Upload size={16} />选择导入文件</button><button disabled={busy} onClick={() => void prepare(true)}><Grid2X2 size={16} />选择二维码图片</button></div>
        <DialogField label="粘贴 OTP 地址或二维码图片"><textarea autoComplete="off" maxLength={1048576} placeholder="otpauth://…（支持多行），也可在此粘贴图片" value={uriText} onPaste={(event) => void pasteImage(event)} onChange={(event) => setUriText(event.target.value)} /></DialogField><button disabled={busy || !uriText.trim()} onClick={() => void prepare(false, uriText)}>解析粘贴内容</button><small>密钥只在原生进程解析；预览不显示密钥。</small></> : <>
        <p>{preview.format} · 有效 {preview.items.length} 项 · 无效 {preview.errors.length} 项</p><div className="auth-import-preview">{preview.items.map((item) => <div className="auth-import-row" key={item.entry.id}><div><strong>{item.entry.issuer} · {item.entry.account}</strong><span>{item.entry.kind.toUpperCase()} · {item.entry.algorithm} · {item.entry.digits} 位{item.entry.kind === "hotp" ? ` · 计数 ${item.entry.counter}` : ` · ${item.entry.period} 秒`}</span><small>{item.duplicateId ? "相同密钥和参数" : item.conflict ? "同名账户，密钥不同，将作为独立条目" : "新增"}{item.conflict && item.duplicateId ? " · 计数有差异" : ""}</small></div><select aria-label={`导入操作 ${item.entry.account}`} value={choices[item.entry.id]} onChange={(event) => setChoices({ ...choices, [item.entry.id]: event.target.value })}>{!item.duplicateId && <option value="add">新增</option>}<option value="skip">跳过</option>{item.duplicateId && <option value="update">更新重复项</option>}</select></div>)}</div>
        {preview.errors.length > 0 && <details><summary>查看无效条目（不会导入）</summary>{preview.errors.map((text, index) => <p key={index}>{text}</p>)}</details>}
      </>}{error && <p className="auth-error" role="alert">{error}</p>}</Modal>}
    {modal === "export" && <Modal sizeStorageKey="features/authenticator/authenticator-panel/authenticator-panel/3" title="导出验证码" busy={busy} close={closeModal} onSubmit={(event) => { event.preventDefault(); const input = { ids: exportIds, format: exportFormat, acknowledgePlain }; void action(async () => { const path = await client.export(input); if (path) { closeModal(); setMessage(`已导出 ${input.ids.length} 项：${path}`); } }); }} footer={<><button type="button" className="secondary" disabled={busy} onClick={closeModal}>取消</button><button disabled={busy || !exportIds.length} className="primary" type="submit">{busy ? "导出中…" : "选择位置并导出"}</button></>}>
      <ExportChecklist items={entries.map(entry => ({ id: entry.id, label: [entry.issuer, entry.account].filter(Boolean).join(' · ') }))} selected={exportIds} disabled={busy} onChange={ids => setSelected(new Set(ids))} /><p>导出所选 {exportIds.length} 项。建议使用新文件名保存备份。</p><DialogField label="导出格式"><select value={exportFormat} onChange={(event) => { setExportFormat(event.target.value as typeof exportFormat); setAcknowledgePlain(false); }}><option value="cloudhub">CloudHub 完整备份（无口令，推荐）</option><option value="plain">Ente / OTP 明文迁移文件</option></select></DialogField>
      <p className="auth-hint">{exportFormat === "cloudhub" ? "保留验证码、分组、备注、置顶和排序，可在另一台设备导入。" : "兼容迁移保留 OTP 参数；CloudHub 分组、备注、置顶及排序不会保留。"} 文件包含长期 OTP 密钥，请妥善保管。</p>
      <label className="auth-checkbox auth-error"><input type="checkbox" required checked={acknowledgePlain} onChange={(event) => setAcknowledgePlain(event.target.checked)} />我了解备份文件未加密，持有者可以生成验证码。</label>
      {error && <p className="auth-error" role="alert">{error}</p>}
    </Modal>}
    {modal === "delete" && <Modal sizeStorageKey="features/authenticator/authenticator-panel/authenticator-panel/4" title="删除验证码" busy={busy} close={closeModal} footer={<><button type="button" className="secondary" disabled={busy} onClick={closeModal}>取消</button><button type="button" className="danger" disabled={busy} onClick={() => void action(async () => { await client.remove([...selected]); closeModal(); await refresh(); setMessage("所选验证码已删除"); })}>确认删除</button></>}><p>确定删除所选 {selected.size} 个验证码？删除后可在系统设置的回收站恢复。</p>{error && <p role="alert" className="auth-error">{error}</p>}</Modal>}
    {modal === "delete-all" && <Modal sizeStorageKey="features/authenticator/authenticator-panel/authenticator-panel/5" title="清空并重新录入" busy={busy} close={closeModal} footer={<><button type="button" className="secondary" disabled={busy} onClick={closeModal}>取消</button><button type="button" className="danger" disabled={busy} onClick={() => void action(async () => { await client.removeAll(); setEntries([]); setSelected(new Set()); setEntryCount(0); closeModal(); setError(""); setMessage(`已将 ${entryCount} 条验证码移入回收站，可以重新录入`); })}>确认清空</button></>}><p>将清空当前密码库中的 {entryCount} 条记录并移入回收站，之后可重新录入。即使密文无法解密，也会按记录 ID 清理；此操作仅影响当前环境。</p>{error && <p role="alert" className="auth-error">{error}</p>}</Modal>}
    {qrShare && <Modal sizeStorageKey="features/authenticator/authenticator-panel/authenticator-panel/6" title="扫码导入验证码" busy={qrShare.loading} close={closeQrModal} footer={<>{qrShare.uri && <button type="button" className="secondary" onClick={() => void copyQrUri()}>{qrUriCopied ? <><Check size={14} /> 已复制链接</> : <><Copy size={14} /> 复制 OTP 链接</>}</button>}<button type="button" className="primary" onClick={closeQrModal}>关闭</button></>}>
      <div className="auth-qr-share">
        <div className="auth-qr-share-head">
          <ProviderIcon issuer={qrShare.entry.issuer} size={24} />
          <div className="auth-qr-share-meta">
            <strong>{qrShare.entry.issuer || "未指定服务商"}</strong>
            <span>{qrShare.entry.account || "未指定账户"}</span>
          </div>
          <span className="auth-qr-share-badge">{qrShare.entry.kind.toUpperCase()} · {qrShare.entry.digits} 位</span>
        </div>
        {qrShare.loading ? <p className="auth-qr-share-status" role="status">正在生成二维码…</p> : qrShare.uri ? <>
          <div className="auth-qr-code-box">
            <QRCodeSVG value={qrShare.uri} size={240} level="L" includeMargin />
          </div>
          <p className="auth-qr-share-tip">{qrShare.entry.kind === "steam" ? "使用云枢手机端、Ente 或 Aegis 等支持 Steam 格式的验证器扫码即可直接导入。" : "使用云枢手机端或 Google / Microsoft Authenticator、1Password、Ente 等验证器扫码即可直接导入。"}</p>
          <p className="auth-qr-share-warning">此二维码包含明文密钥，请勿截图或向他人展示 · {qrShare.remaining} 秒后自动关闭</p>
        </> : null}
        {qrShare.error && <p className="auth-error" role="alert">{qrShare.error}</p>}
      </div>
    </Modal>}
  </section>;
}
