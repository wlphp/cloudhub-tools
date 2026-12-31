import { MobileAssetExpirySummary } from "./MobileAssetExpirySummary";
import { formatAssetDate } from "../shared/utils/display";
import { panelEditionInfo } from "../shared/utils/panelEdition";
import { ToastNotice } from "../shared/ToastNotice";
import { CloudflareManager } from "../features/cloud/CloudflareManager";
import { GroupNameInput } from "../shared/GroupNameInput";
import { DialogField, DialogNotice } from "../shared/DialogForm";
import { SharedDialog } from "../shared/SharedDialog";
import { useDialogDragging } from "../shared/useDialogDragging";
import { Copy, KeyRound, LockKeyhole } from "lucide-react";
import { AuthenticatorPanel } from "../features/authenticator/AuthenticatorPanel";
import { MobileQrScannerOverlay } from "./MobileQrScannerOverlay";
import { AiAssistButton } from "../features/ai/AiAssistButton";
import { panelAiFields } from "../features/ai/panelDraft";
import { parseDnsPaste } from "../features/domains/parseDnsPaste";
import { normalizeDnsHost } from "../features/domains/dnsHost";
import type { AiFields } from "../platform/clients/ai";
import { MobileCertificateRequest } from "./MobileCertificateRequest";
import { MobileCertificates } from "./MobileCertificates";
import { AppLockScreen } from "./AppLockScreen";
import { MobileAppLockSettings } from "./MobileAppLockSettings";
import { MobileAppLockPinSettings } from "./MobileAppLockPinSettings";
import { MobileAppLockPatternSettings } from "./MobileAppLockPatternSettings";
import { appLockClient, type AppLockStatus } from "../platform/clients/app_lock";
import type { CertificateSummary } from "../platform/clients/certificates";
import { SecretField } from "../shared/SecretField";
import { ConfirmDialog } from "../shared/ConfirmDialog";
import { ContextMenu } from "../shared/ContextMenu";
import { useConfirmDialog } from "../shared/useConfirmDialog";
import { ListSortHandle } from "../shared/ListSortHandle";
import { useSortableDrag } from "../shared/useSortableDrag";
import { applyStoredOrder, moveStoredKeys, persistStoredOrder, readStoredOrder } from "./mobile-list-order";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type Dispatch, type FormEvent, type SetStateAction } from "react";
import { listen } from "@tauri-apps/api/event";
import { Activity, ArrowDownUp, ArrowLeft, BadgeCheck, CloudDownload, Crown, House, BellRing, Mail, MoreHorizontal, Store, UserRound, ScanLine, ArrowDownToLine, ArrowUpDown, ChevronDown, ChevronRight, Cloud, Database, File, FileText, Filter, Folder, Globe2, GripVertical, HardDrive, Plus, Power, RefreshCw, RotateCw, Search, Server, Shield, ShieldCheck, SunMoon, Trash2, Award, Terminal, Pencil, ExternalLink, Monitor, Upload, Sparkles, Settings, Star, Vibrate, Wallet, X } from "lucide-react";
import { getMobileHapticsEnabled, isMobileHapticsSupported, MOBILE_HAPTICS_PREF_KEY, setMobileHapticsEnabled, triggerMobileHaptic } from "./mobileButtonFeedback";
import type { Account, ApiLog, LocalAsset, ManagedHost, PanelConnection, PanelConnectionDraft, TransferAccount } from "../shared/types";
import packageJson from "../../package.json";
import { accountsClient, balancesClient, certificatesClient, domainsClient, logsClient, preferencesClient, remoteClient, resourcesClient, storageClient } from "../platform/clients";
import { networkClient, type PoolStatus } from "../platform/clients/network";
import type { OssObjectListing } from "../platform/clients/storage";
import { assetTypes, cloudProvider, cloudProviders, matchCloudTypeFromText, resolveAccountProxyBadge, resourceLabels, syncAssetTypes } from "../features/cloud/catalog";
import { financeAmount, financeCapability, financeStatusLabel, supportLabel, type AccountFinance } from "../features/cloud/finance";
import { cloudHubAccountOrderStorageKey, cloudHubAssetOrderStorageKey, cloudHubFavoriteAssetOrderStorageKey, cloudHubFavoriteAssetsStorageKey, cloudHubManagedHostOrderStorageKey, cloudHubUiThemeStorageKey, readUiTheme } from "../features/app/constants";
import { assetFavoriteKey, savedFavoriteAssetKeys, stringListFromValue } from "../features/assets/preferences";
import { assetExpiryTimestamp, assetExpiryTone, withinAssetExpiry } from "../features/assets/aiSearch";
import type { AccountSaveInput } from "../platform/clients/accounts";
import { serversClient, type InstanceAction } from "../platform/clients/servers";
import { SyncTransferPanel } from "../features/accounts/SyncTransferPanel";
import { AssetSyncTerminal, type AssetSyncLogEntry, type AssetSyncLogLevel, type AssetSyncProgressPayload, type AssetSyncTerminalPhase } from "../features/accounts/AssetSyncTerminal";
import { MobileDataMigrationPage, type MobileMigrationDestination } from "./MobileDataMigrationPage";
import { NetworkSettingsPage } from "../features/settings/NetworkSettingsPage";
import { runningInTauri } from "../platform/api";
import { MobileResourceOverview } from "./MobileResourceOverview";
import { MobilePanelMetrics } from "./MobilePanelMetrics";
import { MobileSshTerminal } from "./MobileSshTerminal";
import { IpLocation } from "../features/servers/IpLocation";
import { matchCloudServersByIps } from "../features/plugins/portSecurityLink";
import { MobileMorePage, type MobileFeatureDestination } from "./MobileMorePage";
import { MobileHomePage } from "./MobileHomePage";
import { MobileAboutHero } from "./MobileAboutHero";
import { MobileMonitorAlertsPage } from "./MobileMonitorAlertsPage";
import { OfficialPluginsPage } from "../features/plugins/OfficialPluginsPage";
import { applicationCatalog, type ApplicationSection } from "../features/plugins/applicationCatalog";
import { useApplicationPreferences } from "../features/plugins/useApplicationPreferences";
import { useMobileUpdates } from "./useMobileUpdates";
import { MobileUpdatePanel } from "./MobileUpdatePanel";
import { FlowPanel } from "../features/flow/FlowPanel";
import { MobileAccountSwipeCard } from "./MobileAccountSwipeCard";
import { MobilePullRefresh } from "./MobilePullRefresh";
import { MobileLoadingSkeleton } from "./MobileLoadingSkeleton";
import { MobileEsaProducts } from "./MobileEsaProducts";
import { MobileServerDetails, formatExpiryRemaining, serverQuickSummary } from "./MobileServerDetails";
import { MobileProviderMark } from "./MobileProviderMark";
import { PaginationBar } from "../shared/PaginationBar";
import { panelRefreshIntervals, useMobilePanelRefresh } from "./useMobilePanelRefresh";
import { MobileMemberPage } from "./MobileMemberPage";
import { MobilePersonalProfile } from "./MobilePersonalProfile";
import { MobileMemberIdentityDialog, type MemberIdentityKind } from "./MobileMemberIdentityDialog";
import { MobileSearchableMultiFilter } from "./MobileSearchableMultiFilter";
import { MoreMenu } from "../shared/MoreMenu";
import {
  AccountSecurityGroupsDialog,
  accountSecurityGroupDefaultRegions,
  buildLinkedHostsByGroup,
  buildLinkedInstancesByGroup,
  buildLinkedVpcsByGroup,
} from "../features/servers/AccountSecurityGroupsDialog";
import { LightFirewallDialog, OracleSecurityGroupDialog, SecurityGroupDialog, VultrFirewallDialog } from "../features/servers/SecurityDialogs";
import { buildTargetHostFromPayload } from "../features/servers/SecurityLocalTestDialog";
import { InstanceApiLogsDialog } from "../features/servers/InstanceApiLogsDialog";
import { MemberAvatar } from "../features/member/MemberDialog";
import { memberClient, memberHasExperienceOfficerIdentity, type Member } from "../platform/clients/member";
import { openUrl } from "@tauri-apps/plugin-opener";
import { CacheCleanupPage, formatCacheBytes, loadCombinedCacheSummary } from "../features/settings/CacheCleanupPage";

const MobilePetChat = lazy(() => import("./MobilePetChat"));

type MobileTab = MobileMigrationDestination | "accounts" | "servers" | "domains" | "assets" | "favorites" | "storage" | "databases" | "redis" | "certificates" | "ssh" | "panels" | "sync" | "cacheCleanup" | "settings" | "settingsMenu" | "networkSettings" | "appLock" | "appLockPin" | "appLockPattern" | "operationLogs" | "apiLogs" | "about" | "flow" | "authenticator" | "personalProfile" | "member" | "more" | "home" | "monitorAlerts" | "softwareStore" | "petChat";

const petToolDestinations = new Map<string, { label: string; tab: MobileTab | "notes" }>([
  ["assets", { label: "资产", tab: "assets" }],
  ["accounts", { label: "云账号", tab: "accounts" }],
  ["balance", { label: "云账号", tab: "accounts" }],
  ["ecs", { label: "服务器", tab: "servers" }],
  ["swas", { label: "轻量应用服务器", tab: "servers" }],
  ["domain", { label: "域名", tab: "domains" }],
  ["domain_assets", { label: "域名", tab: "domains" }],
  ["certificates", { label: "证书管理", tab: "certificates" }],
  ["expiry", { label: "证书管理", tab: "certificates" }],
  ["oss", { label: "对象存储", tab: "storage" }],
  ["rds", { label: "云数据库", tab: "databases" }],
  ["redis", { label: "Redis", tab: "redis" }],
  ["esa", { label: "资产", tab: "assets" }],
  ["hosts", { label: "SSH 终端", tab: "ssh" }],
  ["panels", { label: "运维面板", tab: "panels" }],
  ["notes", { label: "备忘录", tab: "notes" }],
]);

function mobilePanelIp(panelUrl: string): string {
  try {
    const hostname = new URL(panelUrl).hostname;
    if (hostname.startsWith("[") && hostname.endsWith("]")) return hostname.slice(1, -1);
    const parts = hostname.split(".");
    return parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255) ? hostname : "";
  } catch { return ""; }
}

function mobilePanelHost(panelUrl: string): string {
  try { return new URL(panelUrl).hostname; } catch { return ""; }
}

type MobileQrKind = "authenticator" | "transfer" | "link" | "text";
function mobileQrKind(content: string): MobileQrKind {
  const trimmed = content.trim();
  if (/^otpauth(-migration)?:\/\//i.test(trimmed)) return "authenticator";
  try {
    const url = new URL(trimmed);
    if (url.protocol === "http:" && /^\/v1\/transfer\/[^/]+$/.test(url.pathname) && url.hash.length > 1) return "transfer";
    if (url.protocol === "https:" || url.protocol === "http:") return "link";
  } catch { /* 普通文本二维码 */ }
  return "text";
}

function payloadText(payload: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = payload[key];
    if (typeof value === "string" || typeof value === "number") {
      const text = String(value).trim();
      if (text) return text;
    }
  }
  return "—";
}

function serverPowerState(payload: Record<string, unknown>): "running" | "stopped" | "pending" {
  const status = payloadText(payload, ["InstanceStatus", "instanceStatus", "status", "Status"]).toLowerCase();
  if (["running", "active", "运行中", "正常"].includes(status)) return "running";
  if (["stopped", "stop", "已停止", "停止"].includes(status)) return "stopped";
  return "pending";
}

function serverStatusInfo(payload: Record<string, unknown>): { tone: "running" | "stopped" | "pending"; label: string; isInactive: boolean } {
  const raw = payloadText(payload, ["InstanceStatus", "instanceStatus", "status", "Status"]);
  const status = raw.toLowerCase();
  if (["running", "active", "运行中", "正常"].includes(status)) return { tone: "running", label: "运行中", isInactive: false };
  if (["stopped", "stop", "已停止", "停止"].includes(status)) return { tone: "stopped", label: "已停止", isInactive: false };
  if (["disabled", "已停用", "停用"].includes(status)) return { tone: "stopped", label: "已停用", isInactive: true };
  if (["expired", "已到期", "已过期", "过期"].includes(status)) return { tone: "stopped", label: "已到期", isInactive: true };
  return { tone: "pending", label: raw, isInactive: false };
}

function domainRecordCountLabel(payload: Record<string, unknown>): string {
  const value = payload.RecordCount ?? payload.recordCount ?? payload.record_count;
  if ((typeof value !== "number" && typeof value !== "string") || String(value).trim() === "") return "解析记录：未获取";
  const count = Number(value);
  return Number.isSafeInteger(count) && count >= 0 ? `解析记录 ${count} 条` : "解析记录：未获取";
}

function serverStatusClass(payload: Record<string, unknown>): string {
  return `mobile-server-status is-${serverStatusInfo(payload).tone}`;
}

/** 资产总览的状态词映射为语义徽章，无法识别的状态沿用中性色。 */
function assetStatusTone(status: string): "running" | "stopped" | "pending" {
  const value = status.trim().toLowerCase();
  if (!value) return "pending";
  if (["running", "active", "运行中", "正常", "available", "enabled", "online", "ok", "salesok", "in_use"].includes(value)) return "running";
  if (["stopped", "已停止", "停止", "disabled", "offline", "inactive"].includes(value)) return "stopped";
  return "pending";
}

function MemberIdentityBadges({ member, className, onSelect }: { member: Member | null; className: string; onSelect?: (identity: MemberIdentityKind) => void }) {
  return <span className={className} role="group" aria-label="账户身份">
    {member && (onSelect ? <button type="button" className="mobile-member-status-button" aria-label="查看 VIP 身份卡" onClick={() => onSelect("vip")}><span className={`mobile-member-status-badge is-vip${member.is_vip ? " is-active" : ""}`}><Crown size={13} aria-hidden="true" /><span>VIP</span></span></button> : <span className={`mobile-member-status-badge is-vip${member.is_vip ? " is-active" : ""}`}><Crown size={13} aria-hidden="true" /><span>VIP</span></span>)}
    {memberHasExperienceOfficerIdentity(member) && (onSelect ? <button type="button" className="mobile-member-status-button" aria-label="查看产品体验官身份卡" onClick={() => onSelect("experience_officer")}><span className="mobile-member-status-badge is-experience-officer"><BadgeCheck size={13} aria-hidden="true" /><span>体验官</span></span></button> : <span className="mobile-member-status-badge is-experience-officer"><BadgeCheck size={13} aria-hidden="true" /><span>体验官</span></span>)}
    {member?.id === 1 && member.is_admin && (onSelect ? <button type="button" className="mobile-member-status-button" aria-label="查看超级管理员身份卡" onClick={() => onSelect("super_admin")}><span className="mobile-member-status-badge is-super-admin"><ShieldCheck size={13} aria-hidden="true" /><span>超级管理</span></span></button> : <span className="mobile-member-status-badge is-super-admin"><ShieldCheck size={13} aria-hidden="true" /><span>超级管理</span></span>)}
  </span>;
}

function fetchedAtLabel(timestamp: number): string {
  const date = new Date(timestamp < 10_000_000_000 ? timestamp * 1000 : timestamp);
  return Number.isNaN(date.getTime()) ? "时间未知" : date.toLocaleString();
}

const mobileDnsValueHints: Record<string, string> = {
  A: "填写服务器 IPv4 地址，例如 192.0.2.10。",
  AAAA: "填写服务器 IPv6 地址。",
  CNAME: "填写目标域名，不要添加 http:// 或路径。",
  MX: "填写邮件服务器域名；优先级在高级选项中设置。",
  TXT: "填写平台提供的完整文本，保留内容中的空格。",
  NS: "填写 DNS 服务器域名。",
  SRV: "填写优先级、权重、端口和目标，按服务商格式核对。",
  CAA: "填写标志、标签和证书颁发机构，例如 0 issue letsencrypt.org。",
};

function accountMetaValue(account: Account | null | undefined, key: string): string {
  if (!account?.credential_meta) return "";
  try {
    const meta = JSON.parse(account.credential_meta) as Record<string, unknown>;
    return typeof meta[key] === "string" ? meta[key] as string : "";
  } catch { return ""; }
}

function applyFormFields(form: HTMLFormElement | null, fields: AiFields, allowed: readonly string[]) {
  if (!form) throw new Error("表单已关闭，请重新打开后再应用");
  for (const key of allowed) {
    const value = fields[key];
    if (value === null || value === undefined || typeof value === "object") continue;
    const control = form.elements.namedItem(key);
    if (!(control instanceof HTMLInputElement || control instanceof HTMLSelectElement || control instanceof HTMLTextAreaElement)) continue;
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(control), "value")?.set;
    setter?.call(control, String(value));
    control.dispatchEvent(new Event("input", { bubbles: true }));
    control.dispatchEvent(new Event("change", { bubbles: true }));
  }
}

function panelCloudType(panel: PanelConnection, accounts: Account[]) {
  return accounts.find((account) => account.id === panel.source_account_id)?.cloud_type || matchCloudTypeFromText(`${panel.name} ${panel.remark || ""}`);
}

export function MobileApp() {
  const { confirm, confirmationDialog } = useConfirmDialog();
  const [cloudflareTarget, setCloudflareTarget] = useState<{ account: Account; kind?: string } | null>(null);
  const applicationSettings = useApplicationPreferences();
  const [storePluginId, setStorePluginId] = useState<string | null>(null);
  useDialogDragging();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [mobileAssetRows, setMobileAssetRows] = useState<LocalAsset[]>([]);
  const [mobileAssetSearch, setMobileAssetSearch] = useState("");
  const [mobileAssetTypeFilter, setMobileAssetTypeFilter] = useState("");
  const [mobileAssetExpiryDays, setMobileAssetExpiryDays] = useState<number | null>(null);
  const [mobileExpiryScope, setMobileExpiryScope] = useState<string[] | null>(null);
  const [mobileAssetAccountFilter, setMobileAssetAccountFilter] = useState<number[] | null>(null);
  const [mobileAssetPage, setMobileAssetPage] = useState(1);
  const [mobileAssetPageSize, setMobileAssetPageSize] = useState(10);
  const [panelListPage, setPanelListPage] = useState(1);
  const [panelListPageSize, setPanelListPageSize] = useState(10);
  const [panelGroupFilter, setPanelGroupFilter] = useState("");
  const [sshListPage, setSshListPage] = useState(1);
  const [sshListPageSize, setSshListPageSize] = useState(10);
  const [sshGroupFilter, setSshGroupFilter] = useState("");
  const [resourceListPage, setResourceListPage] = useState(1);
  const [resourceListPageSize, setResourceListPageSize] = useState(10);
  const [mobileAssetFiltersOpen, setMobileAssetFiltersOpen] = useState(false);
  const [mobileAssetsOverviewOpen, setMobileAssetsOverviewOpen] = useState(false);
  const [mobileAssetsLoading, setMobileAssetsLoading] = useState(true);
  const [mobileAssetsReady, setMobileAssetsReady] = useState(false);
  const [mobileAssetsError, setMobileAssetsError] = useState(false);
  const [mobileFavoriteKeys, setMobileFavoriteKeys] = useState<string[]>(savedFavoriteAssetKeys);
  const [mobileFavoritesReady, setMobileFavoritesReady] = useState(false);
  const [accountProductCounts, setAccountProductCounts] = useState<Record<number, Record<string, number>>>({});
  const [accountEcsAssets, setAccountEcsAssets] = useState<LocalAsset[]>([]);
  const [accountSecurityGroupAssets, setAccountSecurityGroupAssets] = useState<LocalAsset[]>([]);
  const [accountNetworkAssets, setAccountNetworkAssets] = useState<LocalAsset[]>([]);
  const [accountSecurityGroupsAccount, setAccountSecurityGroupsAccount] = useState<Account | null>(null);
  const [esaProductsAccount, setEsaProductsAccount] = useState<Account | null>(null);
  const [assetDetailTarget, setAssetDetailTarget] = useState<LocalAsset | null>(null);
  const [accountSecurityGroupCounts, setAccountSecurityGroupCounts] = useState<Record<number, number>>(() => {
    try {
      const raw = window.localStorage.getItem("cloudhub.account-security-group-counts");
      if (!raw) return {};
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === "object" ? (parsed as Record<number, number>) : {};
    } catch {
      return {};
    }
  });
  const [accountBalances, setAccountBalances] = useState<Record<number, AccountFinance>>({});
  const [accountAssetsRevision, setAccountAssetsRevision] = useState(0);
  const [uiTheme, setUiTheme] = useState<"light" | "dark">(readUiTheme);
  const [member, setMember] = useState<Member | null>(null);
  const [memberUnreadCount, setMemberUnreadCount] = useState(0);
  const [mobileActiveAlertCount, setMobileActiveAlertCount] = useState<number | null>(null);
  const [memberInboxRequested, setMemberInboxRequested] = useState(false);
  const [activeMemberIdentity, setActiveMemberIdentity] = useState<MemberIdentityKind | null>(null);
  useEffect(() => {
    setMemberUnreadCount(0);
  }, [member?.id]);
  const [settingsDrawerDirection, setSettingsDrawerDirection] = useState<"forward" | "back">("forward");
  const [settingsTransitionUnderlayVisible, setSettingsTransitionUnderlayVisible] = useState(false);
  const settingsReturnToMenuRef = useRef(false);
  const settingsButtonRef = useRef<HTMLButtonElement>(null);
  const settingsCloseButtonRef = useRef<HTMLButtonElement>(null);
  const closeSettingsDrawer = () => {
    settingsReturnToMenuRef.current = false;
    setTab("more");
    requestAnimationFrame(() => settingsButtonRef.current?.focus());
  };
  const openSettingsTab = (destination: MobileTab) => {
    settingsReturnToMenuRef.current = true;
    setSettingsTransitionUnderlayVisible(true);
    setSettingsDrawerDirection("forward");
    setTab(destination);
  };
  const returnToSettingsMenu = () => {
    settingsReturnToMenuRef.current = true;
    setSettingsTransitionUnderlayVisible(false);
    setSettingsDrawerDirection("back");
    setTab("settingsMenu");
  };
  useEffect(() => {
    document.body.classList.toggle("theme-light", uiTheme === "light");
    let themeColorMeta = document.head.querySelector('meta[name="theme-color"]');
    if (!themeColorMeta) { themeColorMeta = document.createElement("meta"); themeColorMeta.setAttribute("name", "theme-color"); document.head.appendChild(themeColorMeta); }
    themeColorMeta.setAttribute("content", uiTheme === "light" ? "#f7f7f8" : "#121212");
    try { localStorage.setItem(cloudHubUiThemeStorageKey, uiTheme); } catch { /* 存储不可用时仅本次会话生效 */ }
  }, [uiTheme]);
  const [selectedAccountId, setSelectedAccountId] = useState<number | null>(null);
  const [productDialog, setProductDialog] = useState<{ account: Account; type: string; previousAccountId: number | null; searches: { server: string; domain: string; resources: Partial<Record<MobileTab, string>> } } | null>(null);

  function openAccountProduct(account: Account, type: string) {
    if (account.cloud_type === "cloudflare") { setCloudflareTarget({ account, kind: type }); return; }
    const productTabs: Record<string, MobileTab> = { ecs: "servers", swas: "servers", domain: "domains", oss: "storage", rds: "databases", redis: "redis", esa: "accounts" };
    const target = productTabs[type];
    if (!target) return;
    if (target !== tab) preserveScrollOnTabChangeRef.current = true;
    setProductDialog({ account, type, previousAccountId: selectedAccountId, searches: { server: serverSearch, domain: domainSearch, resources: resourceSearch } });
    setSelectedAccountId(account.id);
    setSelectedDomain(null);
    setSelectedBucket(null);
    setSelectedDatabase(null);
    setSelectedRedis(null);
    setServerSearch("");
    setDomainSearch("");
    setResourceSearch({});
    setTab(target);
  }

  function closeAccountProduct() {
    if (productDialog) {
      setServerSearch(productDialog.searches.server);
      setDomainSearch(productDialog.searches.domain);
      setResourceSearch(productDialog.searches.resources);
    }
    setSelectedAccountId(productDialog?.previousAccountId ?? null);
    setProductDialog(null);
    setSelectedDomain(null);
    setDnsRecords([]);
    setSelectedBucket(null);
    setObjectListing(null);
    setSelectedDatabase(null);
    setSelectedRedis(null);
    setNotice("");
    if (tab !== "accounts") preserveScrollOnTabChangeRef.current = true;
    setTab("accounts");
  }
  const [accountSearch, setAccountSearch] = useState("");
  const [accountProviderFilter, setAccountProviderFilter] = useState<string[] | null>(null);
  const [accountToolsOpen, setAccountToolsOpen] = useState(false);
  const [accountSortAscending, setAccountSortAscending] = useState(true);
  const [accountListPage, setAccountListPage] = useState(1);
  const [accountPageSize, setAccountPageSize] = useState(10);
  const [assetAccountFilterIds, setAssetAccountFilterIds] = useState<number[] | null>(null);
  const [serverSearch, setServerSearch] = useState("");
  const [serverSortAscending, setServerSortAscending] = useState(true);
  const [servers, setServers] = useState<LocalAsset[]>([]);
  const [serverKind, setServerKind] = useState<"all" | "ecs" | "swas">("all");
  const [serverAccountFilterIds, setServerAccountFilterIds] = useState<number[] | null>(null);
  const [serverToolsOpen, setServerToolsOpen] = useState(false);
  const [serverActionConfirmation, setServerActionConfirmation] = useState<{ server: LocalAsset; action: InstanceAction; forceStop?: boolean } | null>(null);
  const [serverSecurityTarget, setServerSecurityTarget] = useState<LocalAsset | null>(null);
  const [serverLogsTarget, setServerLogsTarget] = useState<LocalAsset | null>(null);
  const [domains, setDomains] = useState<LocalAsset[]>([]);
  const [domainSearch, setDomainSearch] = useState("");
  const [domainToolsOpen, setDomainToolsOpen] = useState(false);
  const [domainSortAscending, setDomainSortAscending] = useState(true);
  const [resourceSearch, setResourceSearch] = useState<Partial<Record<MobileTab, string>>>({});
  const [resourceAscending, setResourceAscending] = useState<Partial<Record<MobileTab, boolean>>>({});
  const [resourceStatus, setResourceStatus] = useState<Partial<Record<MobileTab, string>>>({});
  const [selectedDomain, setSelectedDomain] = useState<LocalAsset | null>(null);
  const [dnsRecords, setDnsRecords] = useState<Record<string, unknown>[]>([]);
  const dnsFormRef = useRef<HTMLFormElement | null>(null);
  const [dnsRecordType, setDnsRecordType] = useState("A");
  const [dnsHostRecord, setDnsHostRecord] = useState("");
  const [dnsHostError, setDnsHostError] = useState("");
  const [dnsSaving, setDnsSaving] = useState(false);
  const sshHostFormRef = useRef<HTMLFormElement | null>(null);
  const [buckets, setBuckets] = useState<LocalAsset[]>([]);
  const [selectedBucket, setSelectedBucket] = useState<LocalAsset | null>(null);
  const [objectPrefix, setObjectPrefix] = useState("");
  const [objectListing, setObjectListing] = useState<OssObjectListing | null>(null);
  const [databaseAssets, setDatabaseAssets] = useState<LocalAsset[]>([]);
  const [selectedDatabase, setSelectedDatabase] = useState<LocalAsset | null>(null);
  const [databaseDetails, setDatabaseDetails] = useState<Record<string, unknown>[]>([]);
  const [redisAssets, setRedisAssets] = useState<LocalAsset[]>([]);
  const [selectedRedis, setSelectedRedis] = useState<LocalAsset | null>(null);
  const [redisAccounts, setRedisAccounts] = useState<Record<string, unknown>[]>([]);
  const [showCertificateRequest, setShowCertificateRequest] = useState(false);
  const [certificates, setCertificates] = useState<CertificateSummary[]>([]);
  const mobileUpdate = useMobileUpdates();
  const [operationLogAssets, setOperationLogAssets] = useState<LocalAsset[]>([]);
  const [apiLogs, setApiLogs] = useState<ApiLog[]>([]);
  const [operationLogsLoading, setOperationLogsLoading] = useState(false);
  const [apiLogsLoading, setApiLogsLoading] = useState(false);
  const [operationLogClearedAt, setOperationLogClearedAt] = useState(() => Number(localStorage.getItem("aliyun-operation-log-cleared-at") || "0"));
  const [managedHosts, setManagedHosts] = useState<ManagedHost[]>([]);
  const [panelConnections, setPanelConnections] = useState<PanelConnection[]>([]);
  const [panelLoading, setPanelLoading] = useState(false);
  const [panelActionIds, setPanelActionIds] = useState<Set<number>>(() => new Set());
  const [panelOpeningIds, setPanelOpeningIds] = useState<Set<number>>(() => new Set());
  const [panelDraft, setPanelDraft] = useState<PanelConnectionDraft | null>(null);
  const [panelSaving, setPanelSaving] = useState(false);
  const [sshSessionId, setSshSessionId] = useState<string | null>(null);
  const [sshHost, setSshHost] = useState<ManagedHost | null>(null);
  const [connectingHostIds, setConnectingHostIds] = useState<Set<number>>(() => new Set());
  const [probingHostIds, setProbingHostIds] = useState<Set<number>>(() => new Set());
  const [hostBulkProbing, setHostBulkProbing] = useState(false);
  const [hostBulkProbeProgress, setHostBulkProbeProgress] = useState<{ done: number; total: number; current: string; online: number; offline: number } | null>(null);
  const [showAddSshHost, setShowAddSshHost] = useState(false);
  const [editingSshHost, setEditingSshHost] = useState<ManagedHost | null>(null);
  const [sshPanelDraft, setSshPanelDraft] = useState<PanelConnection | null>(null);
  const [sshHostSaving, setSshHostSaving] = useState(false);
  const [newSshAuthMethod, setNewSshAuthMethod] = useState<"password" | "private_key">("password");
  const [dnsEditor, setDnsEditor] = useState<Record<string, unknown> | null | undefined>(undefined);
  const [tab, setTab] = useState<MobileTab>("home");
  // 云效流水线/HTTPS 证书/身份验证器从商店或首页进入时记录来源，供返回按钮回到来源页。
  const sectionOriginRef = useRef<"softwareStore" | "home" | null>(null);
  const [homeSearch, setHomeSearch] = useState("");
  const [mobileQrResult, setMobileQrResult] = useState<string | null>(null);
  const [mobileQrScannerOpen, setMobileQrScannerOpen] = useState(false);
  const [pendingOtpUri, setPendingOtpUri] = useState<string | null>(null);
  const [pendingTransferQr, setPendingTransferQr] = useState<string | null>(null);
  function scanMobileQr() {
    setMobileQrScannerOpen(true);
  }
  function closeMobileQrResult() { setMobileQrResult(null); }
  async function copyMobileQrResult() {
    if (!mobileQrResult) return;
    try { await navigator.clipboard.writeText(mobileQrResult); setMobileQrResult(null); setNotice("已复制二维码内容。"); }
    catch { setNotice("复制失败，请检查系统剪贴板权限。"); }
  }
  useEffect(() => {
    if (tab !== "settingsMenu") return;
    settingsCloseButtonRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); closeSettingsDrawer(); return; }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [tab]);
  const [startupAnimationEnabled, setStartupAnimationEnabled] = useState<boolean | null>(null);
  const [hapticsEnabled, setHapticsEnabled] = useState<boolean>(() => getMobileHapticsEnabled());
  const [hapticsLoaded, setHapticsLoaded] = useState(false);
  useEffect(() => {
    let active = true;
    void preferencesClient.list().then(preferences => {
      if (!active) return;
      setStartupAnimationEnabled(preferences["cloudhub-startup-animation"] !== "0");
      const enabled = preferences[MOBILE_HAPTICS_PREF_KEY] !== "0";
      setMobileHapticsEnabled(enabled);
      setHapticsEnabled(enabled);
      setHapticsLoaded(true);
    }).catch(() => {
      if (!active) return;
      setStartupAnimationEnabled(true);
      setHapticsLoaded(true);
    });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (startupAnimationEnabled === null) return;
    void preferencesClient.save("cloudhub-startup-animation", startupAnimationEnabled ? "1" : "0").catch(() => {});
  }, [startupAnimationEnabled]);
  useEffect(() => {
    setMobileHapticsEnabled(hapticsEnabled);
    if (!hapticsLoaded) return;
    void preferencesClient.save(MOBILE_HAPTICS_PREF_KEY, hapticsEnabled ? "1" : "0").catch(() => {});
  }, [hapticsEnabled, hapticsLoaded]);
  useEffect(() => { const open = () => { settingsReturnToMenuRef.current = false; setStorePluginId("cloudhub.model-suppliers"); setTab("softwareStore"); }; window.addEventListener("cloudhub-ai-settings", open); return () => window.removeEventListener("cloudhub-ai-settings", open); }, []);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [selectedSyncAccounts, setSelectedSyncAccounts] = useState<number[]>([]);
  const [accountSelectionMode, setAccountSelectionMode] = useState(false);
  const [syncingAccountIds, setSyncingAccountIds] = useState<Set<number>>(() => new Set());
  const [accountSyncTerminals, setAccountSyncTerminals] = useState<Record<number, {
    startedAt: number;
    finalElapsedMs: number | null;
    completed: number;
    total: number;
    saving: boolean;
    activeTypes: string[];
    entries: AssetSyncLogEntry[];
    phase: AssetSyncTerminalPhase;
    summaryLine?: string;
  }>>({});
  const mobileSyncLogSeqRef = useRef(0);
  const accountsRef = useRef(accounts);
  accountsRef.current = accounts;
  // 依次获取全部账号资产的进度；null 表示未在批量获取中，账号卡片沿用单账号的逐类型进度显示。
  const [bulkSyncing, setBulkSyncing] = useState(false);
  const [bulkSyncProgress, setBulkSyncProgress] = useState<{ done: number; total: number; current: string; fetched: number } | null>(null);
  const [bulkSyncTerminal, setBulkSyncTerminal] = useState<{
    startedAt: number;
    finalElapsedMs: number | null;
    completed: number;
    total: number;
    saving: boolean;
    activeLabels: string[];
    entries: AssetSyncLogEntry[];
    phase: AssetSyncTerminalPhase;
    summaryLine?: string;
  } | null>(null);
  const bulkSyncingRef = useRef(false);
  bulkSyncingRef.current = bulkSyncing;
  const [balanceRefreshingIds, setBalanceRefreshingIds] = useState<Set<number>>(new Set());
  const [balanceBulkRefreshing, setBalanceBulkRefreshing] = useState(false);
  const [balanceBulkProgress, setBalanceBulkProgress] = useState<{ done: number; total: number; current: string; ok: number } | null>(null);
  const [balanceBulkTerminal, setBalanceBulkTerminal] = useState<{
    startedAt: number;
    finalElapsedMs: number | null;
    completed: number;
    total: number;
    saving: boolean;
    activeLabels: string[];
    entries: AssetSyncLogEntry[];
    phase: AssetSyncTerminalPhase;
    summaryLine?: string;
  } | null>(null);
  const [resourceSyncTerminal, setResourceSyncTerminal] = useState<{
    tab: MobileTab;
    label: string;
    commandName: string;
    startedAt: number;
    finalElapsedMs: number | null;
    completed: number;
    total: number;
    saving: boolean;
    activeLabels: string[];
    entries: AssetSyncLogEntry[];
    phase: AssetSyncTerminalPhase;
    summaryLine?: string;
  } | null>(null);
  // 列表自定义排序：与桌面端共用同一批偏好键，手机拖拽后桌面可读到相同顺序。
  const [accountCardOrder, setAccountCardOrder] = useState<string[]>(() => readStoredOrder(cloudHubAccountOrderStorageKey));
  const [accountSortCustom, setAccountSortCustom] = useState(() => readStoredOrder(cloudHubAccountOrderStorageKey).length > 0);
  const [accountDragMode, setAccountDragMode] = useState(false);
  const [hostCardOrder, setHostCardOrder] = useState<string[]>(() => readStoredOrder(cloudHubManagedHostOrderStorageKey));
  const [hostSortCustom, setHostSortCustom] = useState(() => readStoredOrder(cloudHubManagedHostOrderStorageKey).length > 0);
  const [hostDragMode, setHostDragMode] = useState(false);
  const [panelSortCustom, setPanelSortCustom] = useState(true);
  const [panelDragMode, setPanelDragMode] = useState(false);
  const [assetCardOrder, setAssetCardOrder] = useState<string[]>(() => readStoredOrder(cloudHubAssetOrderStorageKey));
  const [assetSortCustom, setAssetSortCustom] = useState(() => readStoredOrder(cloudHubAssetOrderStorageKey).length > 0);
  const [assetDragMode, setAssetDragMode] = useState(false);
  const [favoriteCardOrder, setFavoriteCardOrder] = useState<string[]>(() => readStoredOrder(cloudHubFavoriteAssetOrderStorageKey));
  const [favoriteSortCustom, setFavoriteSortCustom] = useState(() => readStoredOrder(cloudHubFavoriteAssetOrderStorageKey).length > 0);
  const [favoriteDragMode, setFavoriteDragMode] = useState(false);
  // 资源子列表（服务器/域名/存储/数据库/Redis）的自定义排序开关：顺序与“我的资产”共用同一份资产顺序键。
  const [assetSubListCustom, setAssetSubListCustom] = useState<Record<string, boolean>>({});
  const [assetSubListDrag, setAssetSubListDrag] = useState<Record<string, boolean>>({});
  const assetSubListTabs: MobileTab[] = ["servers", "domains", "storage", "databases", "redis"];
  const subListDragMode = assetSubListDrag[tab] === true;
  const subListCustomMode = assetSubListCustom[tab] === true;
  useEffect(() => { persistStoredOrder(cloudHubAccountOrderStorageKey, accountCardOrder, runningInTauri); }, [accountCardOrder, runningInTauri]);
  useEffect(() => { persistStoredOrder(cloudHubManagedHostOrderStorageKey, hostCardOrder, runningInTauri); }, [hostCardOrder, runningInTauri]);
  useEffect(() => { persistStoredOrder(cloudHubAssetOrderStorageKey, assetCardOrder, runningInTauri); }, [assetCardOrder, runningInTauri]);
  useEffect(() => { persistStoredOrder(cloudHubFavoriteAssetOrderStorageKey, favoriteCardOrder, runningInTauri); }, [favoriteCardOrder, runningInTauri]);
  const [cleaningUnknownResource, setCleaningUnknownResource] = useState<string | null>(null);
  const [activeAction, setActiveAction] = useState<string | null>(null);
  const [removingAccountId, setRemovingAccountId] = useState<number | null>(null);
  const [importingAccounts, setImportingAccounts] = useState(false);
  const accountImportInput = useRef<HTMLInputElement>(null);
  const mobileContentRef = useRef<HTMLElement>(null);
  const preserveScrollOnTabChangeRef = useRef(false);
  useLayoutEffect(() => {
    if (preserveScrollOnTabChangeRef.current) {
      preserveScrollOnTabChangeRef.current = false;
      return;
    }
    if (mobileContentRef.current) mobileContentRef.current.scrollTop = 0;
  }, [tab]);
  const pullRefreshActionRef = useRef<(() => Promise<void>) | null>(null);
  const monitorRefreshRef = useRef<(() => Promise<void>) | null>(null);
  const storeRefreshRef = useRef<(() => Promise<void>) | null>(null);
  const [showAddAccount, setShowAddAccount] = useState(false);
  const [proxyPool, setProxyPool] = useState<PoolStatus | null>(null);
  useEffect(() => {
    if (!showAddAccount && tab !== "home" && tab !== "accounts") return;
    void networkClient.get().then(setProxyPool).catch(() => {});
  }, [showAddAccount, tab]);
  const [editingAccount, setEditingAccount] = useState<Account | null>(null);
  const [accountActionMenu, setAccountActionMenu] = useState<{ account: Account; x: number; y: number } | null>(null);
  const [newAccountCloud, setNewAccountCloud] = useState("aliyun");
  const [notice, setNotice] = useState("");
  const [mobileCacheBytes, setMobileCacheBytes] = useState<number | null>(null);
  useEffect(() => {
    if (tab !== "settingsMenu") return;
    let active = true;
    void loadCombinedCacheSummary().then(summary => {
      if (active) setMobileCacheBytes(summary.cleanableBytes);
    }).catch(() => {});
    return () => { active = false; };
  }, [tab]);
  const [appLockStatus, setAppLockStatus] = useState<AppLockStatus | null>(null);
  const [appLockLocked, setAppLockLocked] = useState(false);
  const appLockStatusRef = useRef<AppLockStatus | null>(null);
  const applyAppLockStatus = (status: AppLockStatus | null) => {
    appLockStatusRef.current = status;
    setAppLockStatus(status);
    setAppLockLocked(status !== null && status.enabled && status.locked);
  };
  // 应用启动即判定锁屏；状态读取失败时保持放行，避免预览或异常环境下误锁。
  // 生产网页预览（非 dev）不拉取；dev 预览读内存模拟状态（?applock-demo=1 初始锁定）；Tauri 读真实状态。
  useEffect(() => {
    if (!runningInTauri && !import.meta.env.DEV) return;
    let active = true;
    void appLockClient.status()
      .then((status) => { if (active) applyAppLockStatus(status); })
      .catch(() => { if (active) applyAppLockStatus(null); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!runningInTauri) return;
    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        void appLockClient.noteBackground().catch(() => {});
        const current = appLockStatusRef.current;
        if (current?.enabled && current.autoLockSeconds === 0) setAppLockLocked(true);
        return;
      }
      void appLockClient.status().then((status) => applyAppLockStatus(status)).catch(() => {});
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, []);
  const mobileSyncTypeLabel = useCallback((account: Account | undefined, resourceType: string) => (
    account?.cloud_type === "tencent" && resourceType === "ecs"
      ? "CVM服务器"
      : (resourceLabels[resourceType as keyof typeof resourceLabels] || resourceType)
  ), []);
  const startAccountSyncTerminal = useCallback((account: Account, resourceTypes: string[]) => {
    const startedAt = Date.now();
    const providerLabel = cloudProvider(account.cloud_type).label;
    const cmdEntry: AssetSyncLogEntry = {
      id: ++mobileSyncLogSeqRef.current,
      elapsedMs: 0,
      level: "cmd",
      tag: "",
      text: `$ cloudhub-sync --provider ${account.cloud_type} --account "${account.account_name}" --types ${resourceTypes.join(",")}`,
    };
    const initEntry: AssetSyncLogEntry = {
      id: ++mobileSyncLogSeqRef.current,
      elapsedMs: 0,
      level: "info",
      tag: "[*]",
      text: `准备拉取 ${providerLabel}（${resourceTypes.length} 类资产）...`,
    };
    setAccountSyncTerminals((current) => ({
      ...current,
      [account.id]: {
        startedAt,
        finalElapsedMs: null,
        completed: 0,
        total: resourceTypes.length,
        saving: false,
        activeTypes: [],
        entries: [cmdEntry, initEntry],
        phase: "running",
      },
    }));
  }, []);
  const finishAccountSyncTerminal = useCallback((
    accountId: number,
    phase: AssetSyncTerminalPhase,
    summaryLine: string,
    fallbackLog?: { level: AssetSyncLogLevel; tag: string; text: string; detail?: string },
  ) => {
    setAccountSyncTerminals((current) => {
      const existing = current[accountId];
      if (!existing) return current;
      const elapsedMs = Math.max(0, Date.now() - existing.startedAt);
      const alreadyEnded = existing.entries.some((entry) => entry.level === "done" || (phase === "error" && entry.level === "error"));
      const nextEntries = fallbackLog && !alreadyEnded
        ? [...existing.entries, { id: ++mobileSyncLogSeqRef.current, elapsedMs, ...fallbackLog }]
        : existing.entries;
      return {
        ...current,
        [accountId]: {
          ...existing,
          finalElapsedMs: elapsedMs,
          completed: phase === "success" ? existing.total : existing.completed,
          saving: false,
          activeTypes: [],
          entries: nextEntries,
          phase,
          summaryLine,
        },
      };
    });
  }, []);
  const dismissAccountSyncTerminal = useCallback((accountId: number) => {
    setAccountSyncTerminals((current) => {
      if (!(accountId in current)) return current;
      const next = { ...current };
      delete next[accountId];
      return next;
    });
  }, []);
  const hasSyncingAccounts = syncingAccountIds.size > 0;
  useEffect(() => {
    if (!runningInTauri || !hasSyncingAccounts) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<AssetSyncProgressPayload>("asset-sync-progress", (event) => {
      if (disposed) return;
      const payload = event.payload;
      setAccountSyncTerminals((current) => {
        const existing = current[payload.accountId];
        if (!existing) return current;
        const account = accountsRef.current.find((item) => item.id === payload.accountId);
        const providerLabel = account ? cloudProvider(account.cloud_type).label : "云端";
        const elapsedMs = typeof payload.elapsedMs === "number" ? payload.elapsedMs : Math.max(0, Date.now() - existing.startedAt);
        const typeLabel = payload.resourceType ? mobileSyncTypeLabel(account, payload.resourceType) : "";
        let activeTypes = existing.activeTypes;
        let saving = existing.saving;
        let phase = existing.phase;
        let logEntry: Omit<AssetSyncLogEntry, "id" | "elapsedMs"> | null = null;
        if (payload.status === "started") {
          logEntry = { level: "info", tag: "[*]", text: `已连接 ${providerLabel}，并发拉取 ${payload.total} 类资产...` };
        } else if (payload.status === "fetching" && payload.resourceType) {
          if (!activeTypes.includes(payload.resourceType)) activeTypes = [...activeTypes, payload.resourceType];
          logEntry = { level: "fetch", tag: "[GET]", text: `开始拉取 ${typeLabel} (${payload.resourceType})...` };
        } else if (payload.status === "api_ok") {
          const target = [payload.endpoint, payload.action].filter(Boolean).join(" · ") || "云端 API";
          const regionText = payload.region ? ` [${payload.region}]` : "";
          logEntry = { level: "api-ok", tag: "  ├─ OK", text: `${target}${regionText}` };
        } else if (payload.status === "api_err") {
          const target = [payload.endpoint, payload.action].filter(Boolean).join(" · ") || "云端 API";
          const regionText = payload.region ? ` [${payload.region}]` : "";
          logEntry = { level: "api-err", tag: "  ├─ ERR", text: `${target}${regionText}`, detail: payload.message };
        } else if (payload.status === "completed") {
          if (payload.resourceType) activeTypes = activeTypes.filter((item) => item !== payload.resourceType);
          const countText = typeof payload.itemCount === "number" ? ` · 获取 ${payload.itemCount} 项` : "";
          logEntry = { level: "ok", tag: "[OK]", text: `${typeLabel || payload.resourceType} (${payload.resourceType}) 完成${countText}` };
        } else if (payload.status === "failed") {
          if (payload.resourceType) activeTypes = activeTypes.filter((item) => item !== payload.resourceType);
          const countText = typeof payload.itemCount === "number" && payload.itemCount > 0 ? `（保留 ${payload.itemCount} 项）` : "";
          logEntry = { level: "error", tag: "[ERR]", text: `${typeLabel || payload.resourceType} (${payload.resourceType}) 获取失败${countText}`, detail: payload.message };
        } else if (payload.status === "saving") {
          activeTypes = [];
          saving = true;
          const countText = typeof payload.itemCount === "number" ? `（共 ${payload.itemCount} 项）` : "";
          logEntry = { level: "info", tag: "[*]", text: `正在写入本地 SQLite 数据库${countText}...` };
        } else if (payload.status === "finished") {
          activeTypes = [];
          saving = false;
          const countText = typeof payload.itemCount === "number" ? `，共保存 ${payload.itemCount} 项资产` : "";
          logEntry = { level: "done", tag: "[DONE]", text: `同步完成${countText}` };
        } else if (payload.status === "cancelled") {
          activeTypes = [];
          saving = false;
          phase = "cancelled";
          logEntry = { level: "warn", tag: "[WARN]", text: payload.message || "同步已取消" };
        }
        const nextEntries = logEntry
          ? [...existing.entries, { id: ++mobileSyncLogSeqRef.current, elapsedMs, ...logEntry }].slice(-180)
          : existing.entries;
        return {
          ...current,
          [payload.accountId]: {
            ...existing,
            completed: payload.completed,
            total: payload.total || existing.total,
            activeTypes,
            saving,
            phase,
            entries: nextEntries,
          },
        };
      });
      if (bulkSyncingRef.current) {
        setBulkSyncTerminal((current) => {
          if (!current) return current;
          const account = accountsRef.current.find((item) => item.id === payload.accountId);
          const elapsedMs = Math.max(0, Date.now() - current.startedAt);
          const typeLabel = payload.resourceType ? mobileSyncTypeLabel(account, payload.resourceType) : "";
          const prefix = account ? `${account.account_name} · ` : "";
          let logEntry: Omit<AssetSyncLogEntry, "id" | "elapsedMs"> | null = null;
          if (payload.status === "fetching" && payload.resourceType) {
            logEntry = { level: "fetch", tag: "[GET]", text: `${prefix}拉取 ${typeLabel} (${payload.resourceType})...` };
          } else if (payload.status === "api_ok") {
            const target = [payload.endpoint, payload.action].filter(Boolean).join(" · ") || "云端 API";
            const regionText = payload.region ? ` [${payload.region}]` : "";
            logEntry = { level: "api-ok", tag: "  ├─ OK", text: `${target}${regionText}` };
          } else if (payload.status === "api_err") {
            const target = [payload.endpoint, payload.action].filter(Boolean).join(" · ") || "云端 API";
            const regionText = payload.region ? ` [${payload.region}]` : "";
            logEntry = { level: "api-err", tag: "  ├─ ERR", text: `${target}${regionText}`, detail: payload.message };
          } else if (payload.status === "completed") {
            const countText = typeof payload.itemCount === "number" ? ` · 获取 ${payload.itemCount} 项` : "";
            logEntry = { level: "ok", tag: "[OK]", text: `${prefix}${typeLabel || payload.resourceType} 完成${countText}` };
          } else if (payload.status === "failed") {
            logEntry = { level: "error", tag: "[ERR]", text: `${prefix}${typeLabel || payload.resourceType} 失败`, detail: payload.message };
          } else if (payload.status === "saving") {
            return { ...current, saving: true };
          }
          if (!logEntry) return current;
          return {
            ...current,
            saving: false,
            entries: [...current.entries, { id: ++mobileSyncLogSeqRef.current, elapsedMs, ...logEntry }].slice(-240),
          };
        });
      }
    }).then((cleanup) => { if (disposed) cleanup(); else unlisten = cleanup; });
    return () => { disposed = true; unlisten?.(); };
  }, [hasSyncingAccounts, mobileSyncTypeLabel]);
  useEffect(() => {
    let active = true;
    const refreshMember = () => { void memberClient.me().then(value => { if (active) setMember(value); }).catch(reason => { if (active && String(reason).includes("登录已失效")) setMember(null); }); };
    refreshMember(); window.addEventListener("focus", refreshMember);
    return () => { active = false; window.removeEventListener("focus", refreshMember); };
  }, []);
  const accountForAsset = useCallback((asset: LocalAsset | null) => asset ? accounts.find((account) => account.id === asset.account_id) ?? null : null, [accounts]);
  const selectedDomainAccount = accountForAsset(selectedDomain);
  const selectedDomainName = selectedDomain ? payloadText(selectedDomain.payload, ["DomainName", "domain", "domainName", "name"]) : "";
  let dnsHostPreview = "";
  try {
    const normalizedHost = normalizeDnsHost(dnsHostRecord, selectedDomainName);
    if (normalizedHost && selectedDomainName) dnsHostPreview = normalizedHost === "@" ? selectedDomainName : `${normalizedHost}.${selectedDomainName}`;
  } catch { /* Keep invalid host text editable and show its inline error. */ }
  const selectedBucketAccount = accountForAsset(selectedBucket);
  const selectedDatabaseAccount = accountForAsset(selectedDatabase);
  const selectedRedisAccount = accountForAsset(selectedRedis);
  const currentResourceScope = useRef({ accountId: selectedAccountId, tab });
  currentResourceScope.current = { accountId: selectedAccountId, tab };
  const previousAccountId = useRef(selectedAccountId);
  const resourceReadSequence = useRef(0);
  const beginResourceRead = useCallback((resourceTab: MobileTab, accountId: number | null) => {
    const sequence = ++resourceReadSequence.current;
    return () => sequence === resourceReadSequence.current
      && currentResourceScope.current.tab === resourceTab
      && currentResourceScope.current.accountId === accountId;
  }, []);

  useEffect(() => {
    const accountChanged = previousAccountId.current !== selectedAccountId;
    previousAccountId.current = selectedAccountId;
    resourceReadSequence.current += 1;
    setLoading(false);
    setNotice("");
    if (accountChanged) {
      setServers([]);
      setDomains([]);
      setSelectedDomain(null);
      setDnsRecords([]);
      setBuckets([]);
      setSelectedBucket(null);
      setObjectListing(null);
      setDatabaseAssets([]);
      setSelectedDatabase(null);
      setDatabaseDetails([]);
      setRedisAssets([]);
      setSelectedRedis(null);
      setRedisAccounts([]);
      setCertificates([]);
    }
  }, [selectedAccountId, tab]);

  const refreshAccounts = useCallback(async () => {
    setLoading(true);
    try {
      const result = await accountsClient.list();
      setAccounts(result);
      setSelectedAccountId((current) => current !== null && result.some((account) => account.id === current) ? current : result[0]?.id ?? null);
      setNotice("");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "读取云账号失败");
    } finally {
      setLoading(false);
    }
  }, []);

  const refreshServers = useCallback(async (accountId: number | null = selectedAccountId, preserveNotice = false) => {
    const isCurrentRead = beginResourceRead("servers", accountId);
    setLoading(true);
    try {
      const results = await Promise.all(["ecs", "swas"].map((resourceType) => resourcesClient.listLocal({ resourceType })));
      const result = results.flat();
      if (!isCurrentRead()) return;
      setServers(result);
      if (!preserveNotice) setNotice("");
    } catch (error) {
      if (!isCurrentRead()) return;
      setNotice(error instanceof Error ? error.message : "读取本机缓存失败");
    } finally {
      if (isCurrentRead()) setLoading(false);
    }
  }, [beginResourceRead, selectedAccountId]);

  const refreshMobileAssets = useCallback(async () => {
    setMobileAssetsLoading(true);
    try {
      setMobileAssetRows(await resourcesClient.listLocal());
      setMobileAssetsError(false);
      setNotice("");
    } catch (error) {
      setMobileAssetsError(true);
      setNotice(error instanceof Error ? error.message : "读取本机资产失败");
    } finally {
      setMobileAssetsLoading(false);
      setMobileAssetsReady(true);
    }
  }, []);

  useEffect(() => { void refreshAccounts(); }, [refreshAccounts]);

  useEffect(() => {
    let active = true;
    void preferencesClient.list().then((preferences) => {
      if (active && preferences[cloudHubFavoriteAssetsStorageKey] !== undefined) {
        const keys = stringListFromValue(preferences[cloudHubFavoriteAssetsStorageKey]);
        setMobileFavoriteKeys(keys);
        try { localStorage.setItem(cloudHubFavoriteAssetsStorageKey, JSON.stringify(keys)); } catch { /* 客户端偏好仍可用 */ }
      }
    }).catch(() => undefined).finally(() => { if (active) setMobileFavoritesReady(true); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!mobileFavoritesReady) return;
    const value = JSON.stringify(mobileFavoriteKeys);
    try { localStorage.setItem(cloudHubFavoriteAssetsStorageKey, value); } catch { /* 客户端偏好仍可用 */ }
    void preferencesClient.save(cloudHubFavoriteAssetsStorageKey, value).catch(() => undefined);
  }, [mobileFavoriteKeys, mobileFavoritesReady]);

  useEffect(() => { if (tab === "home" || tab === "assets" || tab === "favorites" || tab === "more" || tab === "monitorAlerts") void refreshMobileAssets(); }, [tab, refreshMobileAssets]);

  useEffect(() => {
    if (tab !== "accounts" || accounts.length === 0) return;
    let cancelled = false;
    // One local cache read for all accounts; never query providers for badges.
    void resourcesClient.listLocal().then(assets => {
      const counts: Record<number, Record<string, number>> = {};
      const ecsRows: LocalAsset[] = [];
      const sgRows: LocalAsset[] = [];
      const networkRows: LocalAsset[] = [];
      for (const asset of assets) {
        if (asset.resource_type === "ecs") ecsRows.push(asset);
        if (asset.resource_type === "security_group") sgRows.push(asset);
        if (asset.resource_type === "network") networkRows.push(asset);
        if (!Object.prototype.hasOwnProperty.call(resourceLabels, asset.resource_type)) continue;
        const products = counts[asset.account_id] ??= {};
        products[asset.resource_type] = (products[asset.resource_type] ?? 0) + 1;
      }
      if (!cancelled) {
        setAccountProductCounts(counts);
        setAccountEcsAssets(ecsRows);
        setAccountSecurityGroupAssets(sgRows);
        setAccountNetworkAssets(networkRows);
      }
    }).catch(() => {
      if (!cancelled) {
        setAccountProductCounts({});
        setAccountEcsAssets([]);
        setAccountSecurityGroupAssets([]);
        setAccountNetworkAssets([]);
      }
    });
    return () => { cancelled = true; };
  }, [accounts, tab, accountAssetsRevision]);

  useEffect(() => {
    if (tab !== "accounts") return;
    let cancelled = false;
    // 手机端只展示桌面端写入的余额缓存，不在移动网络下自动调用厂商财务接口。
    void balancesClient.list().then(rows => {
      const next: Record<number, AccountFinance> = {};
      for (const row of rows) {
        const id = Number(row.local_account_id);
        if (Number.isInteger(id) && id > 0) next[id] = row;
      }
      if (!cancelled) setAccountBalances(next);
    }).catch(() => { if (!cancelled) setAccountBalances({}); });
    return () => { cancelled = true; };
  }, [accounts, tab]);

  const refreshDomains = useCallback(async (accountId: number | null = selectedAccountId) => {
    const isCurrentRead = beginResourceRead("domains", accountId);
    setLoading(true);
    try {
      const result = await resourcesClient.listLocal({ resourceType: "domain" });
      if (!isCurrentRead()) return;
      setDomains(result);
      setSelectedDomain(null);
      setDnsRecords([]);
      setNotice("");
    } catch (error) {
      if (!isCurrentRead()) return;
      setNotice(error instanceof Error ? error.message : "读取域名缓存失败");
    } finally { if (isCurrentRead()) setLoading(false); }
  }, [beginResourceRead, selectedAccountId]);

  const refreshBuckets = useCallback(async (accountId: number | null = selectedAccountId) => {
    const isCurrentRead = beginResourceRead("storage", accountId);
    setLoading(true);
    try {
      const result = await resourcesClient.listLocal({ resourceType: "oss" });
      if (!isCurrentRead()) return;
      setBuckets(result); setSelectedBucket(null); setObjectListing(null); setNotice("");
    }
    catch (error) { if (isCurrentRead()) setNotice(error instanceof Error ? error.message : "读取存储桶失败"); }
    finally { if (isCurrentRead()) setLoading(false); }
  }, [beginResourceRead, selectedAccountId]);

  const refreshDatabases = useCallback(async (accountId: number | null = selectedAccountId) => {
    const isCurrentRead = beginResourceRead("databases", accountId);
    setLoading(true);
    try {
      const result = await resourcesClient.listLocal({ resourceType: "rds" });
      if (!isCurrentRead()) return;
      setDatabaseAssets(result); setSelectedDatabase(null); setDatabaseDetails([]); setNotice("");
    }
    catch (error) { if (isCurrentRead()) setNotice(error instanceof Error ? error.message : "读取数据库实例失败"); }
    finally { if (isCurrentRead()) setLoading(false); }
  }, [beginResourceRead, selectedAccountId]);

  const refreshRedis = useCallback(async (accountId: number | null = selectedAccountId) => {
    const isCurrentRead = beginResourceRead("redis", accountId);
    setLoading(true);
    try {
      const result = await resourcesClient.listLocal({ resourceType: "redis" });
      if (!isCurrentRead()) return;
      setRedisAssets(result); setSelectedRedis(null); setRedisAccounts([]); setNotice("");
    }
    catch (error) { if (isCurrentRead()) setNotice(error instanceof Error ? error.message : "读取 Redis 实例失败"); }
    finally { if (isCurrentRead()) setLoading(false); }
  }, [beginResourceRead, selectedAccountId]);

  async function loadRedisAccounts(instance: LocalAsset) {
    const account = accountForAsset(instance);
    if (!account) { setNotice("找不到该 Redis 实例所属的云账号"); return; }
    if (!["aliyun", "tencent"].includes(account.cloud_type)) { setNotice(`${cloudProvider(account.cloud_type).label}暂未接入 Redis 账号查询`); return; }
    const instanceId = payloadText(instance.payload, ["InstanceId", "instanceId", "Id", "id"]);
    const regionId = instance.region_id || account.region_id || "";
    if (instanceId === "—") { setNotice("Redis 实例缓存缺少实例 ID"); return; }
    const isCurrentRead = beginResourceRead("redis", selectedAccountId);
    setSelectedRedis(instance); setLoading(true);
    try {
      const result = await resourcesClient.redisAccounts(account.id, regionId, instanceId);
      if (!isCurrentRead()) return;
      setRedisAccounts(result); setNotice("");
    }
    catch (error) { if (isCurrentRead()) setNotice(error instanceof Error ? error.message : "读取 Redis 账号失败"); }
    finally { if (isCurrentRead()) setLoading(false); }
  }

  async function refreshRedisFromCloud() {
    await syncAllAccounts("redis", "Redis 实例", () => refreshRedis());
  }

  const refreshCertificates = useCallback(async () => {
    const isCurrentRead = beginResourceRead("certificates", selectedAccountId);
    setLoading(true);
    try {
      const result = await certificatesClient.summaries();
      if (!isCurrentRead()) return;
      setCertificates(result); setNotice("");
    }
    catch (error) { if (isCurrentRead()) setNotice(error instanceof Error ? error.message : "读取证书失败"); }
    finally { if (isCurrentRead()) setLoading(false); }
  }, [beginResourceRead, selectedAccountId]);

  useEffect(() => {
    if (tab === "servers" || tab === "more" || tab === "panels") void refreshServers();
    else if (tab === "domains") void refreshDomains();
    else if (tab === "storage") void refreshBuckets();
    else if (tab === "databases") void refreshDatabases();
    else if (tab === "redis") void refreshRedis();
    else if (tab === "certificates") void refreshCertificates();
  }, [tab, selectedAccountId, refreshServers, refreshDomains, refreshBuckets, refreshDatabases, refreshRedis, refreshCertificates]);

  const refreshManagedHosts = useCallback(async () => {
    setLoading(true);
    try { setManagedHosts(await serversClient.listManaged()); setNotice(""); }
    catch (error) { setNotice(error instanceof Error ? error.message : "读取 SSH 主机失败"); }
    finally { setLoading(false); }
  }, []);

  const panelAutoRefresh = useMobilePanelRefresh(tab === "panels", panelLoading || panelActionIds.size > 0 || panelDraft !== null || panelSaving, panelConnections, setPanelConnections);

  const refreshPanelConnections = useCallback(async () => {
    if (panelAutoRefresh.inFlight.current) return;
    setPanelLoading(true);
    try { setPanelConnections(await remoteClient.listPanels()); }
    catch (error) { setNotice(error instanceof Error ? error.message : "读取面板配置失败"); }
    finally { setPanelLoading(false); }
  }, [panelAutoRefresh.inFlight]);

  const pullRefreshPanels = useCallback(async () => {
    if (panelAutoRefresh.inFlight.current) return;
    panelAutoRefresh.inFlight.current = true;
    setPanelLoading(true);
    setNotice("");
    try {
      const latestPanels = await remoteClient.listPanels();
      setPanelConnections(latestPanels);
      if (!runningInTauri) {
        setNotice("已刷新面板列表（实时监控状态检测仅在客户端可用）");
        return;
      }
      const queue = latestPanels.filter((panel) => panel.api_key_saved);
      if (queue.length === 0) {
        setNotice("已刷新面板列表");
        return;
      }
      let index = 0;
      let onlineCount = 0;
      let failedCount = 0;
      const worker = async () => {
        while (index < queue.length) {
          const panel = queue[index++];
          try {
            const updated = await remoteClient.refreshPanel(panel.id);
            setPanelConnections((current) => current.map((item) => item.id === updated.id ? updated : item));
            if (updated.status === "online") onlineCount += 1;
            else failedCount += 1;
          } catch {
            failedCount += 1;
          }
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      setNotice(failedCount > 0 ? `已刷新 ${queue.length} 个运维面板：${onlineCount} 在线，${failedCount} 离线或异常` : `已刷新全部 ${onlineCount} 个运维面板状态`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "刷新运维面板失败");
    } finally {
      panelAutoRefresh.inFlight.current = false;
      setPanelLoading(false);
    }
  }, [panelAutoRefresh.inFlight]);

  useEffect(() => {
    if (tab === "ssh" || tab === "more") void refreshManagedHosts();
    if (tab === "panels" || tab === "more") void refreshPanelConnections();
  }, [tab, refreshManagedHosts, refreshPanelConnections]);

  const refreshOperationLogs = useCallback(async () => {
    setOperationLogsLoading(true);
    try { setOperationLogAssets(await resourcesClient.listLocal()); setNotice(""); }
    catch { setNotice("读取操作日志失败"); }
    finally { setOperationLogsLoading(false); }
  }, []);

  const refreshApiLogs = useCallback(async () => {
    setApiLogsLoading(true);
    try { setApiLogs(await logsClient.listApi({ limit: 100 })); setNotice(""); }
    catch { setNotice("读取 API 日志失败"); }
    finally { setApiLogsLoading(false); }
  }, []);

  useEffect(() => {
    if (tab === "operationLogs") void refreshOperationLogs();
    else if (tab === "apiLogs") void refreshApiLogs();
  }, [tab, refreshOperationLogs, refreshApiLogs]);

  async function clearMobileLogs(kind: "operation" | "api") {
    const label = kind === "operation" ? "操作日志" : "API 日志";
    if (!await confirm({ message: `确定清空${label}吗？此操作不可恢复。` })) return;
    try {
      await logsClient.clear(kind);
      if (kind === "api") setApiLogs([]);
      else {
        const clearedAt = Date.now();
        setOperationLogClearedAt(clearedAt);
        localStorage.setItem("aliyun-operation-log-cleared-at", String(clearedAt));
      }
      setNotice(`${label}已清空`);
    } catch { setNotice(`清空${label}失败`); }
  }

  async function refreshPanelStatus(panel: PanelConnection) {
    if (panelActionIds.has(panel.id)) return;
    setPanelActionIds((current) => { const next = new Set(current); next.add(panel.id); return next; });
    setNotice("");
    try {
      const updated = await remoteClient.refreshPanel(panel.id);
      setPanelConnections((current) => current.map((item) => item.id === updated.id ? updated : item));
      setNotice(updated.status === "online" ? `已刷新面板“${updated.name}”状态` : `面板“${updated.name}”当前无法连接`);
    } catch (error) { setNotice(error instanceof Error ? error.message : "刷新面板状态失败"); }
    finally {
      setPanelActionIds((current) => {
        if (!current.has(panel.id)) return current;
        const next = new Set(current);
        next.delete(panel.id);
        return next;
      });
    }
  }

  async function openPanel(panel: PanelConnection) {
    if (panelOpeningIds.has(panel.id)) return;
    setPanelOpeningIds((current) => { const next = new Set(current); next.add(panel.id); return next; });
    setNotice("");
    try {
      await remoteClient.openPanelTemporaryLogin(panel.id);
      setNotice(`正在打开面板“${panel.name}”`);
    } catch (error) { setNotice(error instanceof Error ? error.message : "打开面板失败"); }
    finally {
      setPanelOpeningIds((current) => {
        if (!current.has(panel.id)) return current;
        const next = new Set(current);
        next.delete(panel.id);
        return next;
      });
    }
  }

  function addPanel() {
    setNotice("");
    setPanelDraft({ name: "", panel_url: "", sort_order: panelConnections.length, api_key: "", allow_insecure_tls: false, monitor_enabled: true, group_name: "", remark: "", proxy_id: "" });
  }

  function editPanel(panel: PanelConnection) {
    setNotice("");
    setPanelDraft({ id: panel.id, name: panel.name, panel_url: panel.panel_url, sort_order: panel.sort_order, api_key: "", allow_insecure_tls: panel.allow_insecure_tls, monitor_enabled: panel.monitor_enabled !== false, group_name: panel.group_name ?? "", source_account_id: panel.source_account_id, source_asset_key: panel.source_asset_key, remark: panel.remark ?? "", proxy_id: panel.proxy_id ?? "" });
  }

  async function savePanel(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!panelDraft || panelSaving) return;
    const name = panelDraft.name.trim();
    const panelUrl = panelDraft.panel_url.trim();
    let parsedUrl: URL;
    try { parsedUrl = new URL(panelUrl); }
    catch { setNotice("请输入有效的面板根地址"); return; }
    if (!name) { setNotice("请填写面板名称"); return; }
    if (!["http:", "https:"].includes(parsedUrl.protocol) || parsedUrl.username || parsedUrl.password || (parsedUrl.pathname !== "/" && parsedUrl.pathname !== "") || parsedUrl.search || parsedUrl.hash) {
      setNotice("面板地址仅支持 http(s) 根地址，不要包含路径、查询参数或登录信息"); return;
    }
    if (!panelDraft.id && !panelDraft.api_key.trim()) { setNotice("首次添加面板时必须填写 API 密钥"); return; }
    setPanelSaving(true); setNotice("");
    try {
      const saved = await remoteClient.savePanel({ ...panelDraft, name, panel_url: parsedUrl.origin, api_key: panelDraft.api_key.trim() });
      setPanelConnections((current) => current.some((panel) => panel.id === saved.id) ? current.map((panel) => panel.id === saved.id ? saved : panel) : [...current, saved]);
      setPanelDraft(null); setNotice(`已保存面板“${saved.name}”，配置和密钥保存在本机`);
    } catch (error) { setNotice(error instanceof Error ? error.message : "保存面板配置失败"); }
    finally { setPanelSaving(false); }
  }

  async function removePanel(panel: PanelConnection) {
    if (panelActionIds.has(panel.id)) return;
    if (!await confirm({ message: `删除本机保存的面板“${panel.name}”？不会删除云服务器或面板中的数据。` })) return;
    setPanelActionIds((current) => { const next = new Set(current); next.add(panel.id); return next; });
    setNotice("");
    try { await remoteClient.deletePanel(panel.id); setPanelConnections((current) => current.filter((item) => item.id !== panel.id)); setNotice(`已删除本机面板配置“${panel.name}”`); }
    catch (error) { setNotice(error instanceof Error ? error.message : "删除面板配置失败"); }
    finally {
      setPanelActionIds((current) => {
        if (!current.has(panel.id)) return current;
        const next = new Set(current);
        next.delete(panel.id);
        return next;
      });
    }
  }

  useEffect(() => {
    if (tab === "ssh" || !sshSessionId) return;
    const sessionId = sshSessionId;
    const cleanup = sessionId.startsWith("preview:")
      ? Promise.resolve()
      : remoteClient.disconnectSsh(sessionId).catch(() => undefined);
    void cleanup.finally(() => {
      setSshSessionId((current) => current === sessionId ? null : current);
      setSshHost((current) => current?.id === sshHost?.id ? null : current);
    });
  }, [tab, sshSessionId]);

  async function loadDatabaseDetails(instance: LocalAsset) {
    const account = accountForAsset(instance);
    if (!account) { setNotice("找不到该数据库实例所属的云账号"); return; }
    const payload = instance.payload;
    const instanceId = payloadText(payload, ["DBInstanceId", "InstanceId", "instanceId", "id"]);
    const regionId = instance.region_id || account.region_id || "";
    if (instanceId === "—") { setNotice("数据库实例缓存缺少实例 ID"); return; }
    const isCurrentRead = beginResourceRead("databases", selectedAccountId);
    setSelectedDatabase(instance); setLoading(true);
    try {
      const result = await resourcesClient.rdsDetails("databases", account.id, regionId, instanceId);
      if (!isCurrentRead()) return;
      setDatabaseDetails(result); setNotice("");
    }
    catch (error) { if (isCurrentRead()) setNotice(error instanceof Error ? error.message : "读取数据库清单失败"); }
    finally { if (isCurrentRead()) setLoading(false); }
  }

  async function refreshDatabasesFromCloud() {
    await syncAllAccounts("rds", "数据库实例", () => refreshDatabases());
  }

  async function browseBucket(bucket: LocalAsset, prefix = "", marker = "") {
    const account = accountForAsset(bucket);
    if (!account) { setNotice("找不到该存储桶所属的云账号"); return; }
    if (account.cloud_type === "cloudflare") { setCloudflareTarget({ account, kind: "oss" }); return; }
    const bucketName = payloadText(bucket.payload, ["Name", "Bucket", "name"]);
    const location = payloadText(bucket.payload, ["Location", "location", "Region"]);
    if (bucketName === "—" || location === "—") { setNotice("存储桶缓存缺少名称或地域"); return; }
    const isCurrentRead = beginResourceRead("storage", selectedAccountId);
    setSelectedBucket(bucket); setObjectPrefix(prefix); setLoading(true);
    try {
      const result = await storageClient.objects(account.id, bucketName, location, prefix, marker);
      if (!isCurrentRead()) return;
      setObjectListing(marker && objectListing ? { ...result, objects: [...objectListing.objects, ...result.objects], prefixes: [...objectListing.prefixes, ...result.prefixes] } : result);
      setNotice("");
    } catch (error) { if (isCurrentRead()) setNotice(error instanceof Error ? error.message : "读取对象列表失败"); }
    finally { if (isCurrentRead()) setLoading(false); }
  }

  async function refreshBucketsFromCloud() {
    await syncAllAccounts("oss", "存储桶", () => refreshBuckets());
  }

  async function loadDns(domainAsset: LocalAsset) {
    const account = accountForAsset(domainAsset);
    if (!account) { setNotice("找不到该域名所属的云账号"); return; }
    if (account.cloud_type === "cloudflare") { setCloudflareTarget({ account, kind: "domain" }); return; }
    const domain = payloadText(domainAsset.payload, ["DomainName", "domain", "domainName", "name"]);
    if (domain === "—") { setNotice("缓存中缺少域名名称，请先刷新云端数据"); return; }
    const isCurrentRead = beginResourceRead("domains", selectedAccountId);
    setSelectedDomain(domainAsset);
    setLoading(true);
    try {
      const response = await domainsClient.records(account.id, domain, { page: 1, pageSize: 100 });
      if (!isCurrentRead()) return;
      setDnsRecords(Array.isArray(response.items) ? response.items as Record<string, unknown>[] : []);
      setNotice("");
    } catch (error) { if (isCurrentRead()) setNotice(error instanceof Error ? error.message : "读取 DNS 记录失败"); }
    finally { if (isCurrentRead()) setLoading(false); }
  }

  async function refreshDomainsFromCloud() {
    await syncAllAccounts("domain", "域名", () => refreshDomains());
  }

  async function changeDnsRecord(row: Record<string, unknown>, action: "toggle" | "delete") {
    const account = accountForAsset(selectedDomain);
    if (!account || !selectedDomain || account.cloud_type !== "aliyun") return;
    const recordId = String(row.RecordId ?? "");
    if (!recordId) { setNotice("记录缺少云端 ID，无法操作"); return; }
    if (action === "delete" && !await confirm({ message: `确认删除 ${String(row.RR ?? "")} 记录吗？` })) return;
    try {
      if (action === "delete") await domainsClient.remove(account.id, recordId);
      else await domainsClient.toggle(account.id, recordId, String(row.Status).toUpperCase() === "ENABLE" ? "Disable" : "Enable");
      await loadDns(selectedDomain);
      setNotice(action === "delete" ? "DNS 记录已删除" : "DNS 记录状态已更新");
    } catch (error) { setNotice(error instanceof Error ? error.message : "DNS 操作失败"); }
  }

  function openDnsEditor(record: Record<string, unknown> | null) {
    setDnsRecordType(String(record?.Type ?? "A"));
    setDnsHostRecord(String(record?.RR ?? ""));
    setDnsHostError("");
    setDnsEditor(record);
  }

  async function saveDnsRecord(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (dnsSaving) return;
    const account = accountForAsset(selectedDomain);
    if (!account || !selectedDomain || account.cloud_type !== "aliyun") return;
    const form = new FormData(event.currentTarget);
    const type = String(form.get("recordType") || "A");
    const rr = String(form.get("rr") || "").trim();
    const value = String(form.get("value") || "").trim();
    const ttl = Number(form.get("ttl") || 600);
    const priority = Number(form.get("priority") || 10);
    const line = String(form.get("line") || "default");
    if (!rr || !value || !Number.isInteger(ttl) || ttl < 1) { setNotice("请填写主机记录、记录值和有效 TTL"); return; }
    let normalizedRr: string;
    try { normalizedRr = normalizeDnsHost(rr, selectedDomainName); setDnsHostError(""); }
    catch (error) { setDnsHostError(error instanceof Error ? error.message : "无法识别主机记录。"); return; }
    const octets = value.split(".");
    if (type === "A" && (octets.length !== 4 || octets.some((octet) => !/^\d{1,3}$/.test(octet) || Number(octet) > 255))) { setNotice("A 记录需要有效的 IPv4 地址"); return; }
    if (type === "AAAA" && !value.includes(":")) { setNotice("AAAA 记录需要 IPv6 地址"); return; }
    if (type === "MX" && (!Number.isInteger(priority) || priority < 1 || priority > 50)) { setNotice("MX 优先级需为 1 到 50 的整数"); return; }
    const input = { recordType: type, rr: normalizedRr, value, ttl, priority: type === "MX" ? priority : undefined, line };
    setDnsSaving(true);
    setNotice("");
    try {
      if (dnsEditor) await domainsClient.update(account.id, { recordId: String(dnsEditor.RecordId), ...input });
      else await domainsClient.add(account.id, selectedDomainName, input);
      setDnsEditor(undefined);
      await loadDns(selectedDomain);
      setNotice(dnsEditor ? "DNS 记录已更新" : "DNS 记录已添加");
    } catch (error) { setNotice(error instanceof Error ? error.message : "保存 DNS 记录失败"); }
    finally { setDnsSaving(false); }
  }

  async function syncAllAccounts(resourceType: string, label: string, refresh: () => Promise<void>) {
    if (syncing) return;
    const targets = accounts.filter((account) => syncAssetTypes(account).some(([type]) => type === resourceType));
    if (targets.length === 0) {
      setNotice(`当前没有已接入${label}同步的云账号`);
      return;
    }
    const activeTab = tab;
    const startedAt = Date.now();
    const commandName = `cloudhub-${resourceType}`;
    const pushLog = (level: AssetSyncLogLevel, tag: string, text: string, detail?: string, extra?: Partial<{ completed: number; activeLabels: string[]; saving: boolean }>) => {
      const elapsedMs = Math.max(0, Date.now() - startedAt);
      setResourceSyncTerminal((current) => current && current.tab === activeTab ? {
        ...current,
        ...(extra ?? {}),
        entries: [...current.entries, { id: ++mobileSyncLogSeqRef.current, elapsedMs, level, tag, text, detail }].slice(-240),
      } : current);
    };
    setResourceSyncTerminal({
      tab: activeTab,
      label: `拉取${label}`,
      commandName,
      startedAt,
      finalElapsedMs: null,
      completed: 0,
      total: targets.length,
      saving: false,
      activeLabels: [],
      entries: [
        { id: ++mobileSyncLogSeqRef.current, elapsedMs: 0, level: "cmd", tag: "", text: `$ ${commandName} --pull --accounts ${targets.length}` },
        { id: ++mobileSyncLogSeqRef.current, elapsedMs: 0, level: "info", tag: "[*]", text: `准备从 ${targets.length} 个云账号拉取${label}...` },
      ],
      phase: "running",
    });
    setSyncing(true);
    setNotice("");
    try {
      let fetched = 0;
      let failedAccounts = 0;
      const errors: string[] = [];
      for (let index = 0; index < targets.length; index++) {
        const account = targets[index];
        const providerLabel = cloudProvider(account.cloud_type).label;
        pushLog("fetch", `[${index + 1}/${targets.length}]`, `开始拉取 ${providerLabel} · ${account.account_name}`, undefined, { activeLabels: [`${account.account_name} (${index + 1}/${targets.length})`] });
        try {
          const result = await resourcesClient.sync(account.id, [resourceType]);
          fetched += result.fetched;
          if (result.errors.length) {
            const errText = [...new Set(result.errors)].join("；");
            pushLog("warn", "[WARN]", `${account.account_name} 获取 ${result.fetched} 项${label}，部分失败`, errText, { completed: index + 1 });
            errors.push(...result.errors.map((error) => `${account.account_name}：${error}`));
          } else {
            pushLog("ok", "[OK]", `${account.account_name} 完成 · 获取 ${result.fetched} 项${label}`, undefined, { completed: index + 1 });
          }
        } catch (error) {
          failedAccounts += 1;
          const message = error instanceof Error ? error.message : "同步失败";
          pushLog("error", "[ERR]", `${account.account_name} 拉取失败`, message, { completed: index + 1 });
          errors.push(`${account.account_name}：${message}`);
        }
      }
      const elapsedMs = Math.max(0, Date.now() - startedAt);
      const finalPhase: AssetSyncTerminalPhase = failedAccounts === targets.length ? "error" : errors.length ? "warning" : "success";
      const summaryLine = errors.length
        ? `拉取结束 · ${targets.length} 个账号共获取 ${fetched} 项${label}，部分失败`
        : `拉取完成 · ${targets.length} 个账号共获取 ${fetched} 项${label}`;
      const finalLogLevel: AssetSyncLogLevel = finalPhase === "error" ? "error" : finalPhase === "warning" ? "warn" : "done";
      setResourceSyncTerminal((current) => current && current.tab === activeTab ? {
        ...current,
        finalElapsedMs: elapsedMs,
        completed: targets.length,
        saving: false,
        activeLabels: [],
        phase: finalPhase,
        summaryLine,
        entries: [...current.entries, {
          id: ++mobileSyncLogSeqRef.current,
          elapsedMs,
          level: finalLogLevel,
          tag: finalPhase === "error" ? "[ERR]" : finalPhase === "warning" ? "[WARN]" : "[DONE]",
          text: summaryLine,
        }].slice(-240),
      } : current);
      if (currentResourceScope.current.tab !== activeTab || currentResourceScope.current.accountId !== selectedAccountId) return;
      await refresh();
      if (currentResourceScope.current.tab !== activeTab || currentResourceScope.current.accountId !== selectedAccountId) return;
      setNotice(errors.length
        ? `部分${label}刷新失败，共获取 ${fetched} 项。${[...new Set(errors)].join("；")}`
        : `已从 ${targets.length} 个云账号刷新 ${fetched} 项${label}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : `${label}同步失败`;
      const elapsedMs = Math.max(0, Date.now() - startedAt);
      setResourceSyncTerminal((current) => current && current.tab === activeTab ? {
        ...current,
        finalElapsedMs: elapsedMs,
        activeLabels: [],
        phase: "error",
        summaryLine: message,
        entries: [...current.entries, { id: ++mobileSyncLogSeqRef.current, elapsedMs, level: "error" as const, tag: "[ERR]", text: message }].slice(-240),
      } : current);
      if (currentResourceScope.current.tab === activeTab) setNotice(message);
    } finally {
      setSyncing(false);
    }
  }

  async function syncAccountAssets(account: Account) {
    if (bulkSyncing || syncingAccountIds.has(account.id)) return;
    const resourceTypes = syncAssetTypes(account).map(([type]) => type);
    if (!resourceTypes.length) {
      setNotice(`${cloudProvider(account.cloud_type).label}暂未接入资产同步`);
      return;
    }
    startAccountSyncTerminal(account, resourceTypes);
    setSyncingAccountIds((current) => new Set(current).add(account.id));
    try {
      const result = await resourcesClient.sync(account.id, resourceTypes);
      if (result.errors.length) {
        const errText = [...new Set(result.errors)].join("；");
        finishAccountSyncTerminal(account.id, "warning", `已获取 ${result.fetched} 项，部分类型失败`, { level: "warn", tag: "[WARN]", text: `获取 ${result.fetched} 项资产，部分类型失败`, detail: errText });
        setNotice(`已从 ${account.account_name} 获取 ${result.fetched} 项资产，部分类型失败：${errText}`);
      } else {
        finishAccountSyncTerminal(account.id, "success", `同步完成 · 共保存 ${result.fetched} 项资产`, { level: "done", tag: "[DONE]", text: `同步完成，共保存 ${result.fetched} 项资产` });
        setNotice(`已从 ${account.account_name} 获取并保存 ${result.fetched} 项资产`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : `获取 ${account.account_name} 资产失败`;
      finishAccountSyncTerminal(account.id, "error", message, { level: "error", tag: "[ERR]", text: "同步失败", detail: message });
      setNotice(message);
    } finally {
      setSyncingAccountIds((current) => {
        if (!current.has(account.id)) return current;
        const next = new Set(current);
        next.delete(account.id);
        return next;
      });
      setAccountAssetsRevision(revision => revision + 1);
    }
  }

  /** 依次获取每个账号的资产：逐账号复用单账号同步，卡片沿用现有逐类型进度，每完成一个即刷新缓存徽标，全部完成后汇总通知。 */
  async function syncAllAccountAssets(selectedOnly = false) {
    if (syncing || bulkSyncing || balanceBulkRefreshing || syncingAccountIds.size > 0) return;
    const targets = accounts.filter((account) => account.enabled && (!selectedOnly || selectedSyncAccounts.includes(account.id)) && syncAssetTypes(account).length > 0);
    if (!targets.length) { setNotice("当前没有已接入资产同步的云账号"); return; }
    const startedAt = Date.now();
    const pushBulkLog = (level: AssetSyncLogLevel, tag: string, text: string, detail?: string, extra?: Partial<{ completed: number; activeLabels: string[]; saving: boolean }>) => {
      const elapsedMs = Math.max(0, Date.now() - startedAt);
      setBulkSyncTerminal((current) => current ? {
        ...current,
        ...(extra ?? {}),
        entries: [...current.entries, { id: ++mobileSyncLogSeqRef.current, elapsedMs, level, tag, text, detail }].slice(-240),
      } : current);
    };
    setBulkSyncing(true);
    bulkSyncingRef.current = true;
    setBalanceBulkTerminal(null);
    setBulkSyncTerminal({
      startedAt,
      finalElapsedMs: null,
      completed: 0,
      total: targets.length,
      saving: false,
      activeLabels: [],
      entries: [
        { id: ++mobileSyncLogSeqRef.current, elapsedMs: 0, level: "cmd", tag: "", text: `$ cloudhub-sync --batch --accounts ${targets.length}${selectedOnly ? " --selected" : ""}` },
        { id: ++mobileSyncLogSeqRef.current, elapsedMs: 0, level: "info", tag: "[*]", text: `准备依次获取 ${targets.length} 个云账号资产...` },
      ],
      phase: "running",
    });
    setNotice("");
    const errors: string[] = [];
    let fetched = 0;
    let failedAccounts = 0;
    try {
      for (let index = 0; index < targets.length; index++) {
        const account = targets[index];
        const resourceTypes = syncAssetTypes(account).map(([type]) => type);
        const providerLabel = cloudProvider(account.cloud_type).label;
        setBulkSyncProgress({ done: index, total: targets.length, current: account.account_name, fetched });
        pushBulkLog("fetch", `[${index + 1}/${targets.length}]`, `开始获取 ${providerLabel} · ${account.account_name}`, `${resourceTypes.length} 类资产`, { activeLabels: [`${account.account_name} (${index + 1}/${targets.length})`] });
        setSyncing(true);
        setSyncingAccountIds((current) => new Set(current).add(account.id));
        try {
          const result = await resourcesClient.sync(account.id, resourceTypes);
          fetched += result.fetched;
          if (result.errors.length) {
            const errText = [...new Set(result.errors)].join("；");
            pushBulkLog("warn", "[WARN]", `${account.account_name} 获取 ${result.fetched} 项，部分类型失败`, errText, { completed: index + 1, saving: false });
            errors.push(...result.errors.map((error) => `${account.account_name}：${error}`));
          } else {
            pushBulkLog("ok", "[OK]", `${account.account_name} 完成 · 保存 ${result.fetched} 项资产`, undefined, { completed: index + 1, saving: false });
          }
        } catch (error) {
          failedAccounts += 1;
          const message = error instanceof Error ? error.message : "同步失败";
          pushBulkLog("error", "[ERR]", `${account.account_name} 同步失败`, message, { completed: index + 1, saving: false });
          errors.push(`${account.account_name}：${message}`);
        } finally {
          setSyncing(false);
          setSyncingAccountIds((current) => {
            if (!current.has(account.id)) return current;
            const next = new Set(current);
            next.delete(account.id);
            return next;
          });
          setAccountAssetsRevision(revision => revision + 1);
        }
      }
      const elapsedMs = Math.max(0, Date.now() - startedAt);
      const finalPhase: AssetSyncTerminalPhase = failedAccounts === targets.length ? "error" : errors.length ? "warning" : "success";
      const summaryLine = errors.length
        ? `全部结束 · ${targets.length} 个账号共保存 ${fetched} 项，部分失败`
        : `全部完成 · ${targets.length} 个账号共保存 ${fetched} 项资产`;
      const finalLogLevel: AssetSyncLogLevel = finalPhase === "error" ? "error" : finalPhase === "warning" ? "warn" : "done";
      setBulkSyncTerminal((current) => current ? {
        ...current,
        finalElapsedMs: elapsedMs,
        completed: targets.length,
        saving: false,
        activeLabels: [],
        phase: finalPhase,
        summaryLine,
        entries: [...current.entries, {
          id: ++mobileSyncLogSeqRef.current,
          elapsedMs,
          level: finalLogLevel,
          tag: finalPhase === "error" ? "[ERR]" : finalPhase === "warning" ? "[WARN]" : "[DONE]",
          text: summaryLine,
        }].slice(-240),
      } : current);
      setNotice(errors.length
        ? `已依次获取 ${targets.length} 个账号共 ${fetched} 项资产，部分失败：${[...new Set(errors)].join("；")}`
        : `已依次获取 ${targets.length} 个账号，共获取并保存 ${fetched} 项资产`);
    } finally {
      setBulkSyncing(false);
      bulkSyncingRef.current = false;
      setBulkSyncProgress(null);
    }
  }

  /** 刷新单个账号余额：调用厂商财务接口并更新本机余额缓存，卡片余额行即时反映最新状态。 */
  async function refreshAccountBalance(account: Account) {
    if (balanceBulkRefreshing || balanceRefreshingIds.has(account.id)) return;
    if (!account.enabled) { setNotice("账号已停用，启用后可刷新余额"); return; }
    if (financeCapability(account.cloud_type).balance === "unsupported") { setNotice(`${cloudProvider(account.cloud_type).label}暂未接入余额查询`); return; }
    setBalanceRefreshingIds(current => new Set(current).add(account.id));
    setNotice("");
    try {
      const result = await balancesClient.refresh(account.id);
      setAccountBalances(current => ({ ...current, [account.id]: result }));
      setNotice(result.balance_status === "ok"
        ? `已刷新 ${account.account_name} 的余额`
        : `${account.account_name} 余额未更新：${financeStatusLabel(result.balance_status) || "暂不支持"}`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : `刷新 ${account.account_name} 余额失败`);
    } finally {
      setBalanceRefreshingIds(current => {
        const next = new Set(current);
        next.delete(account.id);
        return next;
      });
    }
  }

  /** 依次刷新每个已接入余额查询的启用账号：逐账号复用单账号刷新，实时输出终端日志，全部完成后汇总通知。 */
  async function refreshAllAccountBalances() {
    if (balanceBulkRefreshing || syncing || bulkSyncing || balanceRefreshingIds.size > 0) return;
    const targets = accounts.filter((account) => account.enabled && financeCapability(account.cloud_type).balance === "supported");
    if (!targets.length) { setNotice("当前没有已接入余额查询的云账号"); return; }
    const startedAt = Date.now();
    const pushBalanceLog = (
      level: AssetSyncLogLevel,
      tag: string,
      text: string,
      detail?: string,
      extra?: Partial<{ completed: number; activeLabels: string[]; saving: boolean }>,
    ) => {
      const elapsedMs = Math.max(0, Date.now() - startedAt);
      setBalanceBulkTerminal((current) => current ? {
        ...current,
        ...(extra ?? {}),
        entries: [...current.entries, { id: ++mobileSyncLogSeqRef.current, elapsedMs, level, tag, text, detail }].slice(-240),
      } : current);
    };
    setBalanceBulkRefreshing(true);
    setBulkSyncTerminal(null);
    setBalanceBulkTerminal({
      startedAt,
      finalElapsedMs: null,
      completed: 0,
      total: targets.length,
      saving: false,
      activeLabels: [],
      entries: [
        { id: ++mobileSyncLogSeqRef.current, elapsedMs: 0, level: "cmd", tag: "", text: `$ cloudhub-balance --batch --accounts ${targets.length}` },
        { id: ++mobileSyncLogSeqRef.current, elapsedMs: 0, level: "info", tag: "[*]", text: `准备依次查询 ${targets.length} 个云账号余额与本月消费...` },
      ],
      phase: "running",
    });
    setNotice("");
    let ok = 0;
    const failed: string[] = [];
    try {
      for (let index = 0; index < targets.length; index++) {
        const account = targets[index];
        const providerLabel = cloudProvider(account.cloud_type).label;
        const capabilityInfo = financeCapability(account.cloud_type);
        setBalanceBulkProgress({ done: index, total: targets.length, current: account.account_name, ok });
        pushBalanceLog(
          "fetch",
          `[${index + 1}/${targets.length}]`,
          `开始查询 ${providerLabel} · ${account.account_name}`,
          "财务与账单接口",
          { activeLabels: [`${account.account_name} (${index + 1}/${targets.length})`] },
        );
        setBalanceRefreshingIds(current => new Set(current).add(account.id));
        try {
          const result = await balancesClient.refresh(account.id);
          setAccountBalances(current => ({ ...current, [account.id]: result }));
          const currency = result.currency || capabilityInfo.currency;
          if (result.balance_status === "ok") {
            ok += 1;
            const amountText = financeAmount(result.available_amount ?? result.available_cash_amount, currency);
            const consumeText = result.consume_status === "ok"
              ? `本月 ${financeAmount(result.month_consume ?? result.month_bill, currency)}`
              : undefined;
            pushBalanceLog(
              "ok",
              "[OK]",
              `${account.account_name} 余额 ${amountText}`,
              consumeText,
              { completed: index + 1, saving: false },
            );
          } else {
            const reason = financeStatusLabel(result.balance_status) || "未成功";
            failed.push(`${account.account_name}：${reason}`);
            pushBalanceLog(
              "warn",
              "[WARN]",
              `${account.account_name} 余额未更新`,
              reason,
              { completed: index + 1, saving: false },
            );
          }
        } catch (error) {
          const reason = error instanceof Error ? error.message : "刷新失败";
          failed.push(`${account.account_name}：${reason}`);
          pushBalanceLog(
            "error",
            "[ERR]",
            `${account.account_name} 查询失败`,
            reason,
            { completed: index + 1, saving: false },
          );
        } finally {
          setBalanceRefreshingIds(current => {
            const next = new Set(current);
            next.delete(account.id);
            return next;
          });
        }
      }
      const elapsedMs = Math.max(0, Date.now() - startedAt);
      const finalPhase: AssetSyncTerminalPhase = ok === 0 && failed.length > 0 ? "error" : failed.length > 0 ? "warning" : "success";
      const finalLogLevel: AssetSyncLogLevel = finalPhase === "error" ? "error" : finalPhase === "warning" ? "warn" : "done";
      const summaryLine = failed.length
        ? `全部结束 · 成功刷新 ${ok}/${targets.length} 个账号，${failed.length} 个未成功`
        : `全部完成 · 已刷新 ${targets.length} 个云账号最新余额`;
      setBalanceBulkTerminal((current) => current ? {
        ...current,
        finalElapsedMs: elapsedMs,
        completed: targets.length,
        saving: false,
        activeLabels: [],
        phase: finalPhase,
        summaryLine,
        entries: [...current.entries, {
          id: ++mobileSyncLogSeqRef.current,
          elapsedMs,
          level: finalLogLevel,
          tag: finalPhase === "error" ? "[ERR]" : finalPhase === "warning" ? "[WARN]" : "[DONE]",
          text: summaryLine,
        }].slice(-240),
      } : current);
      setNotice(failed.length
        ? `余额刷新完成：${ok} 个成功，${failed.length} 个未成功：${[...new Set(failed)].join("；")}`
        : `已依次刷新 ${targets.length} 个账号的余额`);
    } finally {
      setBalanceBulkRefreshing(false);
      setBalanceBulkProgress(null);
    }
  }

  async function syncServers() {
    const targets = accounts.filter((account) => syncAssetTypes(account).some(([type]) => type === "ecs" || type === "swas"));
    if (!targets.length) { setNotice("当前没有已接入服务器同步的云账号"); return; }
    if (syncing) return;
    const startedAt = Date.now();
    const pushLog = (level: AssetSyncLogLevel, tag: string, text: string, detail?: string, extra?: Partial<{ completed: number; activeLabels: string[]; saving: boolean }>) => {
      const elapsedMs = Math.max(0, Date.now() - startedAt);
      setResourceSyncTerminal((current) => current && current.tab === "servers" ? {
        ...current,
        ...(extra ?? {}),
        entries: [...current.entries, { id: ++mobileSyncLogSeqRef.current, elapsedMs, level, tag, text, detail }].slice(-240),
      } : current);
    };
    setResourceSyncTerminal({
      tab: "servers",
      label: "拉取云服务器",
      commandName: "cloudhub-servers",
      startedAt,
      finalElapsedMs: null,
      completed: 0,
      total: targets.length,
      saving: false,
      activeLabels: [],
      entries: [
        { id: ++mobileSyncLogSeqRef.current, elapsedMs: 0, level: "cmd", tag: "", text: `$ cloudhub-servers --pull --accounts ${targets.length}` },
        { id: ++mobileSyncLogSeqRef.current, elapsedMs: 0, level: "info", tag: "[*]", text: `准备从 ${targets.length} 个云账号拉取云服务器...` },
      ],
      phase: "running",
    });
    setSyncing(true);
    setNotice("");
    try {
      let fetched = 0;
      let failedAccounts = 0;
      const errors: string[] = [];
      for (let index = 0; index < targets.length; index++) {
        const account = targets[index];
        const providerLabel = cloudProvider(account.cloud_type).label;
        const resourceTypes = syncAssetTypes(account).map(([type]) => type).filter((type) => type === "ecs" || type === "swas");
        pushLog("fetch", `[${index + 1}/${targets.length}]`, `开始拉取 ${providerLabel} · ${account.account_name}`, resourceTypes.join(" / "), { activeLabels: [`${account.account_name} (${index + 1}/${targets.length})`] });
        try {
          const result = await resourcesClient.sync(account.id, resourceTypes);
          fetched += result.fetched;
          if (result.errors.length) {
            const errText = [...new Set(result.errors)].join("；");
            pushLog("warn", "[WARN]", `${account.account_name} 获取 ${result.fetched} 台服务器，部分失败`, errText, { completed: index + 1 });
            errors.push(...result.errors.map((error) => `${account.account_name}：${error}`));
          } else {
            pushLog("ok", "[OK]", `${account.account_name} 完成 · 获取 ${result.fetched} 台服务器`, undefined, { completed: index + 1 });
          }
        } catch (error) {
          failedAccounts += 1;
          const message = error instanceof Error ? error.message : "同步失败";
          pushLog("error", "[ERR]", `${account.account_name} 拉取失败`, message, { completed: index + 1 });
          errors.push(`${account.account_name}：${message}`);
        }
      }
      const elapsedMs = Math.max(0, Date.now() - startedAt);
      const finalPhase: AssetSyncTerminalPhase = failedAccounts === targets.length ? "error" : errors.length ? "warning" : "success";
      const summaryLine = errors.length
        ? `拉取结束 · ${targets.length} 个账号共获取 ${fetched} 台服务器，部分失败`
        : `拉取完成 · ${targets.length} 个账号共获取 ${fetched} 台服务器`;
      const finalLogLevel: AssetSyncLogLevel = finalPhase === "error" ? "error" : finalPhase === "warning" ? "warn" : "done";
      setResourceSyncTerminal((current) => current && current.tab === "servers" ? {
        ...current,
        finalElapsedMs: elapsedMs,
        completed: targets.length,
        saving: false,
        activeLabels: [],
        phase: finalPhase,
        summaryLine,
        entries: [...current.entries, {
          id: ++mobileSyncLogSeqRef.current,
          elapsedMs,
          level: finalLogLevel,
          tag: finalPhase === "error" ? "[ERR]" : finalPhase === "warning" ? "[WARN]" : "[DONE]",
          text: summaryLine,
        }].slice(-240),
      } : current);
      if (currentResourceScope.current.tab !== "servers" || currentResourceScope.current.accountId !== selectedAccountId) return;
      await refreshServers();
      if (currentResourceScope.current.tab !== "servers" || currentResourceScope.current.accountId !== selectedAccountId) return;
      setNotice(errors.length
        ? `部分服务器刷新失败，共获取 ${fetched} 项。${[...new Set(errors)].join("；")}`
        : `已从 ${targets.length} 个云账号刷新 ${fetched} 项服务器`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "服务器同步失败";
      const elapsedMs = Math.max(0, Date.now() - startedAt);
      setResourceSyncTerminal((current) => current && current.tab === "servers" ? {
        ...current,
        finalElapsedMs: elapsedMs,
        activeLabels: [],
        phase: "error",
        summaryLine: message,
        entries: [...current.entries, { id: ++mobileSyncLogSeqRef.current, elapsedMs, level: "error" as const, tag: "[ERR]", text: message }].slice(-240),
      } : current);
      if (currentResourceScope.current.tab === "servers") setNotice(message);
    } finally { setSyncing(false); }
  }

  async function runServerAction(server: LocalAsset, action: InstanceAction, forceStop = false) {
    const account = accountForAsset(server);
    const light = server.resource_type === "swas";
    const supportedProviders = light ? ["aliyun", "tencent", "jdcloud"] : ["aliyun", "tencent", "baidu", "oracle", "volcengine", "vultr", "ctyun"];
    if (!account || !supportedProviders.includes(account.cloud_type) || activeAction !== null) return;
    const power = serverPowerState(server.payload);
    if (power === "pending" || action === "start" && power !== "stopped" || action !== "start" && power !== "running") return;
    const instanceId = payloadText(server.payload, ["instanceId", "InstanceId", "id", "Id"]);
    const actionLabel = action === "reboot" ? (forceStop ? "强制重启" : "普通重启") : action === "start" ? "启动" : "停止";
    if (instanceId === "—") return;
    const key = `${server.account_id}:${server.asset_key}`;
    setActiveAction(key);
    setNotice("");
    try {
      const payload = { id: server.account_id, regionId: server.region_id || account.region_id || "", instanceId, action, forceStop: action === "reboot" && forceStop };
      if (light) await serversClient.swasAction(payload);
      else if (account.cloud_type === "aliyun") await serversClient.aliyunAction(payload);
      else await serversClient.providerAction(account.cloud_type as "baidu" | "oracle" | "tencent" | "volcengine" | "vultr" | "ctyun", payload);
      setNotice(`已提交${actionLabel}请求，云厂商状态可能需要片刻更新`);
      await refreshServers(undefined, true);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : `${actionLabel}请求失败`);
    } finally {
      setActiveAction(null);
    }
  }

  async function saveAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const accountName = String(form.get("accountName") || "").trim();
    const credentialMeta = newAccountCloud === "oracle"
      ? { tenancy_ocid: String(form.get("tenancyOcid") || "").trim(), key_fingerprint: String(form.get("keyFingerprint") || "").trim() }
      : newAccountCloud === "azure"
        ? { tenant_id: String(form.get("tenantId") || "").trim(), subscription_id: String(form.get("subscriptionId") || "").trim() }
        : newAccountCloud === "gcp" ? { project_id: String(form.get("projectId") || "").trim() } : editingAccount?.credential_meta ?? null;
    const input: AccountSaveInput = {
      ...(editingAccount ? { id: editingAccount.id } : {}),
      account_name: accountName,
      cloud_type: newAccountCloud,
      group_name: String(form.get("groupName") || "").trim(),
      access_key_id: String(form.get("accessKeyId") || "").trim() || (newAccountCloud === "vultr" ? accountName : ""),
      access_key_secret: String(form.get("accessKeySecret") || ""),
      credential_meta: credentialMeta ? JSON.stringify(credentialMeta) : null,
      region_id: String(form.get("regionId") || "").trim(),
      proxy_id: String(form.get("proxyId") || "").trim() || null,
      enabled: form.get("enabled") === "true",
      sort_order: editingAccount?.sort_order ?? 0,
      remark: String(form.get("remark") || "").trim(),
    };
    try {
      await accountsClient.save(input);
      formElement.reset();
      setShowAddAccount(false);
      setEditingAccount(null);
      setNewAccountCloud("aliyun");
      await refreshAccounts();
      setNotice(editingAccount ? "云账号配置已更新，本机凭据保持加密" : "云账号已加密保存在本机");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : editingAccount ? "更新云账号失败" : "添加云账号失败");
    }
  }

  function openAddAccount() { setEditingAccount(null); setNewAccountCloud("aliyun"); setShowAddAccount(true); }
  function openEditAccount(account: Account) {
    setEditingAccount(account);
    setNewAccountCloud(account.cloud_type);
    setShowAddAccount(true);
  }

  async function removeAccount(account: Account) {
    if (!await confirm({ message: `确认从这台设备删除“${account.account_name}”及其本地加密凭据和缓存吗？此操作不会注销云厂商账号。` })) return;
    setRemovingAccountId(account.id);
    try {
      await accountsClient.remove(account.id);
      await refreshAccounts();
      if (tab === "servers") await refreshServers();
      else if (tab === "domains") await refreshDomains();
      else if (tab === "storage") await refreshBuckets();
      else if (tab === "databases") await refreshDatabases();
      else if (tab === "redis") await refreshRedis();
      else if (tab === "certificates") await refreshCertificates();
      setNotice("账号及其本地数据已删除");
    } catch (error) { setNotice(error instanceof Error ? error.message : "删除云账号失败"); }
    finally { setRemovingAccountId(null); }
  }

  async function importAccountFile(file?: File) {
    if (!file) return;
    setImportingAccounts(true);
    setNotice("");
    try {
      if (file.size > 15 * 1024 * 1024) throw new Error("账号文件超过 15 MB，已拒绝读取。");
      const parsed: unknown = JSON.parse(await file.text());
      const rows = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object" && "format" in parsed && parsed.format === "cloudhub-tools-account-export" && "accounts" in parsed && Array.isArray(parsed.accounts)
          ? parsed.accounts
          : null;
      if (!rows?.length) throw new Error("文件格式不受支持，或文件中没有云账号。");
      const invalidIndex = rows.findIndex((item) => {
        if (!item || typeof item !== "object") return true;
        const account = item as Record<string, unknown>;
        return typeof account.account_name !== "string" || !account.account_name.trim()
          || typeof account.access_key_id !== "string" || !account.access_key_id.trim()
          || typeof account.access_key_secret !== "string" || !account.access_key_secret.trim();
      });
      if (invalidIndex >= 0) throw new Error(`第 ${invalidIndex + 1} 条账号缺少完整密钥信息。`);
      if (!await confirm({ message: `准备导入 ${rows.length} 个云账号。此 JSON 含明文凭据；确认后凭据会写入本机加密数据库。请确保你信任该文件来源。继续导入？` })) return;
      const count = await accountsClient.import(rows as TransferAccount[]);
      await refreshAccounts();
      setNotice(`已导入 ${count} 个云账号，凭据已加密保存在本机。`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "导入账号文件失败。");
    } finally {
      setImportingAccounts(false);
      if (accountImportInput.current) accountImportInput.current.value = "";
    }
  }

  async function connectManagedHost(host: ManagedHost) {
    if (connectingHostIds.has(host.id)) return;
    if (host.platform === "windows") { setNotice("手机端 SSH 暂不支持 Windows/RDP 主机"); return; }
    if (!host.password_saved && !host.private_key_saved) { setNotice("此主机没有已保存的 SSH 凭据；请先在桌面端配置，再同步到手机"); return; }
    if (!runningInTauri) {
      setSshHost(host);
      setSshSessionId(`preview:${host.id}`);
      setNotice(`已打开 ${host.name} 终端预览（App 端将走原生加密 SSH）`);
      return;
    }
    setConnectingHostIds((current) => { const next = new Set(current); next.add(host.id); return next; });
    setNotice(`正在校验并连接 ${host.name}…`);
    try {
      const result = await remoteClient.connectSsh({ managedHostId: host.id, host: host.host, port: host.port, username: host.username, authMethod: host.auth_method, password: null, privateKey: null, keyPassphrase: null, savePassword: false, cols: 80, rows: 24 });
      setSshHost(host); setSshSessionId(result.sessionId); setNotice(`已连接 ${host.name}，主机指纹已由原生层校验`);
    } catch (error) { setNotice(error instanceof Error ? error.message : "SSH 连接失败"); }
    finally {
      setConnectingHostIds((current) => {
        if (!current.has(host.id)) return current;
        const next = new Set(current);
        next.delete(host.id);
        return next;
      });
    }
  }

  function openSshHostForm(host: ManagedHost | null = null, panel: PanelConnection | null = null) {
    setEditingSshHost(host);
    setSshPanelDraft(panel);
    setNewSshAuthMethod(host?.auth_method === "private_key" ? "private_key" : "password");
    setShowAddSshHost(true);
  }

  function panelSshHost(panel: PanelConnection) {
    const address = mobilePanelHost(panel.panel_url);
    return managedHosts.find((host) => (panel.source_account_id && host.source_account_id === panel.source_account_id && panel.source_asset_key && host.source_asset_key === panel.source_asset_key) || host.host === address) ?? null;
  }

  function configurePanelTerminal(panel: PanelConnection) {
    openSshHostForm(panelSshHost(panel), panel);
  }

  function connectPanelTerminal(panel: PanelConnection) {
    const host = panelSshHost(panel);
    if (host?.password_saved || host?.private_key_saved) {
      setTab("ssh");
      void connectManagedHost(host);
      return;
    }
    configurePanelTerminal(panel);
  }

  async function addManagedHost(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sshHostSaving) return;
    const element = event.currentTarget;
    const form = new FormData(element);
    const hostAddress = String(form.get("host") || "").trim();
    const hostName = String(form.get("name") || "").trim() || hostAddress;
    const port = Number(form.get("port") || 22);
    if (!hostAddress || !Number.isInteger(port) || port < 1 || port > 65535) { setNotice("请填写有效主机地址和 1–65535 端口"); return; }
    const password = String(form.get("password") || "");
    const privateKey = String(form.get("privateKey") || "");
    setSshHostSaving(true);
    try {
      await serversClient.saveManaged({
        id: editingSshHost?.id,
        name: hostName, host: hostAddress, port, username: String(form.get("username") || "root").trim(),
        platform: editingSshHost?.platform === "windows" ? "windows" : "linux", auth_method: newSshAuthMethod, password, private_key: privateKey,
        key_passphrase: String(form.get("keyPassphrase") || "") || undefined,
        group_name: editingSshHost?.group_name ?? sshPanelDraft?.group_name ?? "mobile", tags: editingSshHost?.tags ?? "",
        source_account_id: editingSshHost?.source_account_id ?? sshPanelDraft?.source_account_id, source_asset_key: editingSshHost?.source_asset_key ?? sshPanelDraft?.source_asset_key,
        remark: editingSshHost?.remark ?? (sshPanelDraft ? `面板关联：${sshPanelDraft.name}` : "由手机端添加"),
        proxy_id: editingSshHost?.platform === "windows" ? null : (String(form.get("proxyId") || "").trim() || null),
      });
      element.reset(); setShowAddSshHost(false); setEditingSshHost(null); setSshPanelDraft(null); setNewSshAuthMethod("password");
      await refreshManagedHosts(); setNotice("托管主机已加密保存在本机");
    } catch (error) { setNotice(error instanceof Error ? error.message : "保存 SSH 主机失败"); }
    finally { setSshHostSaving(false); }
  }

  async function probeManagedHost(host: ManagedHost) {
    if (host.platform === "windows") {
      setNotice("Windows 主机通过 RDP 连接，暂不支持 SSH 状态检查。");
      return;
    }
    if (!host.password_saved && !host.private_key_saved) {
      setNotice("请先编辑该主机并保存 SSH 密码或私钥后再检查。");
      return;
    }
    if (probingHostIds.has(host.id) || hostBulkProbing) return;
    setProbingHostIds((current) => new Set(current).add(host.id));
    setNotice(`正在检查 ${host.name} 连通性…`);
    try {
      const updated = await serversClient.probeManaged(host.id);
      setManagedHosts((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      setNotice(
        updated.status === "online"
          ? `${updated.name} 在线${updated.last_latency_ms != null ? `（${updated.last_latency_ms} ms）` : ""}`
          : `${updated.name} 检查离线${updated.last_error ? `：${updated.last_error}` : ""}`,
      );
    } catch (error) {
      if (!runningInTauri) {
        setNotice(`${host.name} 已完成本地调试检查（缓存状态：${host.status === "online" ? "在线" : host.status === "offline" ? "离线" : "未检查"}，未发起真实 SSH 探测）`);
      } else {
        setNotice(error instanceof Error ? error.message : "检查主机状态失败");
      }
    } finally {
      setProbingHostIds((current) => {
        const next = new Set(current);
        next.delete(host.id);
        return next;
      });
    }
  }

  async function probeAllManagedHosts() {
    const targets = filteredHosts.filter((host) => host.platform !== "windows" && (host.password_saved || host.private_key_saved));
    if (targets.length === 0) {
      setNotice("当前列表中没有可检查的 Linux SSH 主机（Windows RDP 与未配置凭据的主机无法检查）。");
      return;
    }
    if (hostBulkProbing) return;
    setHostBulkProbing(true);
    setNotice("");
    let online = 0;
    let offline = 0;
    let previewFallbackCount = 0;
    try {
      for (let index = 0; index < targets.length; index += 1) {
        const host = targets[index];
        setHostBulkProbeProgress({ done: index, total: targets.length, current: host.name, online, offline });
        setProbingHostIds((current) => new Set(current).add(host.id));
        try {
          const updated = await serversClient.probeManaged(host.id);
          setManagedHosts((current) => current.map((item) => (item.id === updated.id ? updated : item)));
          if (updated.status === "online") online += 1;
          else offline += 1;
        } catch {
          if (!runningInTauri) {
            previewFallbackCount += 1;
            if (host.status === "online") online += 1;
            else offline += 1;
          } else {
            offline += 1;
          }
        } finally {
          setProbingHostIds((current) => {
            const next = new Set(current);
            next.delete(host.id);
            return next;
          });
        }
      }
      const skipped = filteredHosts.length - targets.length;
      setNotice(
        previewFallbackCount > 0
          ? `已完成 ${targets.length} 台主机本地调试检查（缓存状态：在线 ${online}，离线/未检查 ${offline}；未发起真实 SSH 探测）`
          : `批量检查完成：在线 ${online} 台，离线 ${offline} 台${skipped > 0 ? `（已跳过 ${skipped} 台不可检查主机）` : ""}。`,
      );
    } finally {
      setHostBulkProbing(false);
      setHostBulkProbeProgress(null);
    }
  }

  async function disconnectManagedHost() {
    if (sshSessionId && !sshSessionId.startsWith("preview:")) {
      try { await remoteClient.disconnectSsh(sshSessionId); } catch { /* session may already have closed */ }
    }
    setSshSessionId(null); setSshHost(null);
  }

  async function removeUnknownRecords<T>(
    resourceKey: string,
    resourceLabel: string,
    records: T[],
    isUnknown: (record: T) => boolean,
    getKey: (record: T) => string,
    remove: (record: T) => Promise<void>,
    setRecords: Dispatch<SetStateAction<T[]>>,
  ) {
    const unknownRecords = records.filter(isUnknown);
    if (cleaningUnknownResource || syncing || !unknownRecords.length) return;
    setCleaningUnknownResource(resourceKey);
    const results = await Promise.allSettled(unknownRecords.map(remove));
    const removedKeys = new Set(unknownRecords.filter((_, index) => results[index].status === "fulfilled").map(getKey));
    const removedCount = removedKeys.size;
    setRecords((current) => current.filter((record) => !removedKeys.has(getKey(record))));
    const failedCount = results.length - removedCount;
    setNotice(failedCount ? `已移除 ${removedCount} 项未知账号${resourceLabel}，${failedCount} 项移除失败。` : `已移除 ${removedCount} 项未知账号${resourceLabel}。`);
    setCleaningUnknownResource(null);
  }

  pullRefreshActionRef.current = loading || syncing || panelLoading || panelActionIds.size > 0 || operationLogsLoading || apiLogsLoading
    ? null
    : tab === "home" ? async () => { await Promise.all([refreshAccounts(), refreshMobileAssets(), monitorRefreshRef.current?.()]); }
      : tab === "monitorAlerts" ? monitorRefreshRef.current
      : tab === "softwareStore" ? async () => { await Promise.all([storeRefreshRef.current?.(), refreshAccounts(), refreshMobileAssets()]); }
      : tab === "more" ? async () => { await Promise.all([refreshMobileAssets(), refreshServers(), refreshManagedHosts(), refreshPanelConnections()]); }
      : tab === "accounts" ? refreshAccounts
      : tab === "assets" || tab === "favorites" ? refreshMobileAssets
      : tab === "servers" ? refreshServers
      : tab === "domains" ? selectedDomain ? () => loadDns(selectedDomain) : refreshDomains
          : tab === "storage" ? selectedBucket ? () => browseBucket(selectedBucket, objectPrefix) : refreshBuckets
            : tab === "databases" ? selectedDatabase ? () => loadDatabaseDetails(selectedDatabase) : refreshDatabases
              : tab === "redis" ? selectedRedis ? () => loadRedisAccounts(selectedRedis) : refreshRedis
                : tab === "certificates" ? refreshCertificates
                  : tab === "ssh" && !sshSessionId ? refreshManagedHosts
                    : tab === "panels" ? pullRefreshPanels
                      : tab === "operationLogs" ? refreshOperationLogs
                        : tab === "apiLogs" ? refreshApiLogs
                          : null;

  const accountFilteredServers = servers.filter((server) => productDialog ? server.account_id === productDialog.account.id && server.resource_type === productDialog.type : serverAccountFilterIds === null || serverAccountFilterIds.includes(server.account_id));
  const serverListCustom = assetSubListCustom.servers === true;
  const serverListDrag = assetSubListDrag.servers === true;
  const domainListCustom = assetSubListCustom.domains === true;
  const domainListDrag = assetSubListDrag.domains === true;
  const storageListCustom = assetSubListCustom.storage === true;
  const storageListDrag = assetSubListDrag.storage === true;
  const databaseListCustom = assetSubListCustom.databases === true;
  const databaseListDrag = assetSubListDrag.databases === true;
  const redisListCustom = assetSubListCustom.redis === true;
  const redisListDrag = assetSubListDrag.redis === true;
  const filteredServers = (serverListCustom && assetCardOrder.length ? applyStoredOrder(accountFilteredServers, assetCardOrder, assetFavoriteKey) : accountFilteredServers).filter((server) => {
    const owner = accountForAsset(server);
    const searchable = [
      payloadText(server.payload, ["instanceName", "InstanceName", "name", "Name", "serverName"]),
      payloadText(server.payload, ["instanceId", "InstanceId", "id", "Id"]),
      owner?.account_name ?? "",
      owner ? cloudProvider(owner.cloud_type).label : "",
      server.region_id,
      serverStatusClass(server.payload),
      payloadText(server.payload, ["InstanceStatus", "instanceStatus", "status", "Status"]),
    ].join(" ").toLocaleLowerCase();
    return searchable.includes(serverSearch.trim().toLocaleLowerCase());
  });
  const unknownServers = servers.filter((server) => accountForAsset(server) === null);
  const visibleServers = filteredServers.filter((server) => productDialog || serverKind === "all" || server.resource_type === serverKind).sort((left, right) => {
    if (serverListCustom) return 0;
    const leftName = payloadText(left.payload, ["instanceName", "InstanceName", "name", "Name", "serverName"]);
    const rightName = payloadText(right.payload, ["instanceName", "InstanceName", "name", "Name", "serverName"]);
    const order = leftName.localeCompare(rightName, "zh-CN", { numeric: true, sensitivity: "base" });
    return serverSortAscending ? order : -order;
  });
  const serverPageCount = Math.max(1, Math.ceil(visibleServers.length / resourceListPageSize));
  const safeServerPage = Math.min(resourceListPage, serverPageCount);
  const pagedVisibleServers = visibleServers.slice((safeServerPage - 1) * resourceListPageSize, safeServerPage * resourceListPageSize);
  const standardServerCount = filteredServers.filter((server) => server.resource_type === "ecs").length;
  const lightServerCount = filteredServers.filter((server) => server.resource_type === "swas").length;
  const runningServerCount = filteredServers.filter((server) => serverStatusClass(server.payload).includes("is-running")).length;
  const filteredDomains = (domainListCustom && assetCardOrder.length ? applyStoredOrder(domains, assetCardOrder, assetFavoriteKey) : domains).filter((domain) => {
    if (productDialog ? domain.account_id !== productDialog.account.id : assetAccountFilterIds !== null && !assetAccountFilterIds.includes(domain.account_id)) return false;
    const owner = accountForAsset(domain);
    const searchable = [
      payloadText(domain.payload, ["DomainName", "domain", "domainName", "name"]),
      owner?.account_name ?? "",
      owner ? cloudProvider(owner.cloud_type).label : "",
      payloadText(domain.payload, ["Remark", "remark", "Description", "description", "Note", "note"]),
    ].join(" ").toLocaleLowerCase();
    return searchable.includes(domainSearch.trim().toLocaleLowerCase());
  }).sort((left, right) => {
    if (domainListCustom) return 0;
    const leftName = payloadText(left.payload, ["DomainName", "domain", "domainName", "name"]);
    const rightName = payloadText(right.payload, ["DomainName", "domain", "domainName", "name"]);
    const order = leftName.localeCompare(rightName, "zh-CN", { numeric: true, sensitivity: "base" });
    return domainSortAscending ? order : -order;
  });
  const domainPageCount = Math.max(1, Math.ceil(filteredDomains.length / resourceListPageSize));
  const safeDomainPage = Math.min(resourceListPage, domainPageCount);
  const pagedDomains = filteredDomains.slice((safeDomainPage - 1) * resourceListPageSize, safeDomainPage * resourceListPageSize);
  function filterNamed<T>(page: MobileTab, rows: T[], name: (row: T) => string, text: (row: T) => string, keepOrder = false): T[] {
    const query = (resourceSearch[page] ?? "").trim().toLocaleLowerCase();
    const ascending = resourceAscending[page] !== false;
    const matched = rows.filter((row) => !query || text(row).toLocaleLowerCase().includes(query));
    return keepOrder ? matched : matched.sort((left, right) => name(left).localeCompare(name(right), "zh-CN", { numeric: true, sensitivity: "base" }) * (ascending ? 1 : -1));
  }
  const assetName = (asset: LocalAsset) => {
    const name = payloadText(asset.payload, ["Name", "Bucket", "DBInstanceDescription", "InstanceName", "name", "DBInstanceId", "InstanceId", "instanceId", "Id"]);
    return name === "—" ? asset.asset_key : name;
  };
  const assetSearchText = (asset: LocalAsset) => [assetName(asset), asset.asset_key, asset.region_id, accountForAsset(asset)?.account_name, accountForAsset(asset) ? cloudProvider(accountForAsset(asset)!.cloud_type).label : "", payloadText(asset.payload, ["Location", "location", "Region"]), payloadText(asset.payload, ["DBInstanceStatus", "InstanceStatus", "Status", "status"])].join(" ");
  const visibleMobileAssetRows = mobileAssetRows.filter((asset) =>
    (!mobileAssetTypeFilter || asset.resource_type === mobileAssetTypeFilter)
    && (!mobileExpiryScope || mobileExpiryScope.includes(asset.resource_type))
    && withinAssetExpiry(asset, mobileAssetExpiryDays, Date.now())
    && (mobileAssetAccountFilter === null || mobileAssetAccountFilter.includes(asset.account_id))
    && (!mobileAssetSearch.trim() || `${assetSearchText(asset)} ${resourceLabels[asset.resource_type as keyof typeof resourceLabels] ?? asset.resource_type}`.toLocaleLowerCase().includes(mobileAssetSearch.trim().toLocaleLowerCase()))
  );
  const assetRowsByRecency = [...visibleMobileAssetRows].sort((left, right) => right.fetched_at - left.fetched_at);
  const favoriteMobileAssetRows = assetRowsByRecency.filter((asset) => mobileFavoriteKeys.includes(assetFavoriteKey(asset)));
  const mobileAssetPageRows = tab === "favorites"
    ? (favoriteSortCustom && favoriteCardOrder.length ? applyStoredOrder(favoriteMobileAssetRows, favoriteCardOrder, assetFavoriteKey) : favoriteMobileAssetRows)
    : (assetSortCustom && assetCardOrder.length ? applyStoredOrder(assetRowsByRecency, assetCardOrder, assetFavoriteKey) : assetRowsByRecency);
  const mobileAssetPageCount = Math.max(1, Math.ceil(mobileAssetPageRows.length / mobileAssetPageSize));
  const safeMobileAssetPage = Math.min(mobileAssetPage, mobileAssetPageCount);
  const pagedMobileAssetRows = mobileAssetPageRows.slice((safeMobileAssetPage - 1) * mobileAssetPageSize, safeMobileAssetPage * mobileAssetPageSize);
  useEffect(() => { setMobileAssetPage(1); }, [tab, mobileAssetSearch, mobileAssetTypeFilter, mobileAssetExpiryDays, mobileAssetAccountFilter, mobileFavoriteKeys, mobileExpiryScope]);
  const mobileAccountAssetRows = mobileAssetRows.filter(asset => (tab !== "favorites" || mobileFavoriteKeys.includes(assetFavoriteKey(asset))) && (mobileAssetAccountFilter === null || mobileAssetAccountFilter.includes(asset.account_id)));
  const unknownMobileAssets = (tab === "favorites"
    ? mobileAssetRows.filter((asset) => mobileFavoriteKeys.includes(assetFavoriteKey(asset)))
    : mobileAssetRows
  ).filter((asset) => accountForAsset(asset) === null);
  async function removeUnknownMobileAssets() {
    if (cleaningUnknownResource || syncing || !unknownMobileAssets.length) return;
    setCleaningUnknownResource("assets");
    const getKey = (asset: LocalAsset) => `${asset.account_id}:${asset.resource_type}:${asset.asset_key}`;
    const results = await Promise.allSettled(unknownMobileAssets.map((asset) => resourcesClient.removeLocal(asset)));
    const removedKeys = new Set(unknownMobileAssets.filter((_, index) => results[index].status === "fulfilled").map(getKey));
    const removedFavKeys = new Set(unknownMobileAssets.filter((_, index) => results[index].status === "fulfilled").map(assetFavoriteKey));
    const removedCount = removedKeys.size;
    if (removedCount > 0) {
      const keep = (asset: LocalAsset) => !removedKeys.has(getKey(asset));
      setMobileAssetRows((current) => current.filter(keep));
      setServers((current) => current.filter(keep));
      setDomains((current) => current.filter(keep));
      setBuckets((current) => current.filter(keep));
      setDatabaseAssets((current) => current.filter(keep));
      setRedisAssets((current) => current.filter(keep));
      setMobileFavoriteKeys((current) => current.filter((key) => !removedFavKeys.has(key)));
    }
    const failedCount = results.length - removedCount;
    setNotice(failedCount ? `已移除 ${removedCount} 项未知账号资产，${failedCount} 项移除失败。` : `已移除 ${removedCount} 项未知账号资产。`);
    setCleaningUnknownResource(null);
  }
  const mobileAssetTypeCounts = assetTypes.map(([type, label]) => ({ type, label, count: mobileAccountAssetRows.filter((asset) => asset.resource_type === type).length }));
  const assetSortingLabel = tab === "favorites"
    ? (favoriteDragMode ? "拖拽排序中" : favoriteSortCustom ? "自定义排序" : "按获取时间")
    : (assetDragMode ? "拖拽排序中" : assetSortCustom ? "自定义排序" : "按获取时间");
  const mobileAssetFilterSummary = [
    mobileAssetSearch.trim() ? `搜索：${mobileAssetSearch.trim()}` : "全部名称",
    mobileAssetTypeFilter ? `类型：${assetTypes.find(([type]) => type === mobileAssetTypeFilter)?.[1] ?? mobileAssetTypeFilter}` : "全部类型",
    mobileAssetExpiryDays !== null ? `${mobileAssetExpiryDays} 天内到期` : mobileExpiryScope !== null ? "到期类型已选" : "不限到期",
    mobileAssetAccountFilter === null ? "全部账号" : `已选 ${mobileAssetAccountFilter.length} 个账号`,
    assetSortingLabel,
  ].join(" · ");
  const toggleMobileAssetFavorite = (asset: LocalAsset) => {
    const key = assetFavoriteKey(asset);
    setMobileFavoriteKeys((current) => current.includes(key) ? current.filter((item) => item !== key) : [...current, key]);
  };
  const openMobileAssetOperations = (asset: LocalAsset) => {
    const owner = accountForAsset(asset);
    if (owner?.cloud_type === "cloudflare") { setCloudflareTarget({ account: owner, kind: asset.resource_type }); return; }
    setSelectedAccountId(asset.account_id);
    setAssetAccountFilterIds([asset.account_id]);
    setMobileAssetSearch("");
    if (asset.resource_type === "ecs" || asset.resource_type === "swas") {
      setServerAccountFilterIds([asset.account_id]);
      setServerSearch(asset.asset_key);
      setTab("servers");
    } else if (asset.resource_type === "domain") {
      setDomainSearch(asset.asset_key);
      setTab("domains");
    } else if (asset.resource_type === "oss") {
      setResourceSearch((current) => ({ ...current, storage: asset.asset_key }));
      setTab("storage");
    } else if (asset.resource_type === "rds") {
      setResourceSearch((current) => ({ ...current, databases: asset.asset_key }));
      setTab("databases");
    } else if (asset.resource_type === "redis") {
      setResourceSearch((current) => ({ ...current, redis: asset.asset_key }));
      setTab("redis");
    } else if (asset.resource_type === "certificate") {
      sectionOriginRef.current = null;
      setTab("certificates");
    } else if (asset.resource_type === "security_group") {
      if (owner && ["aliyun", "ctyun", "volcengine"].includes(owner.cloud_type)) {
        setAccountSecurityGroupsAccount(owner);
      } else {
        setAssetDetailTarget(asset);
      }
    } else if (asset.resource_type.toLowerCase() === "esa") {
      if (owner) {
        setEsaProductsAccount(owner);
      } else {
        setAssetDetailTarget(asset);
      }
    } else {
      setAssetDetailTarget(asset);
    }
  };
  const accountAssets = (rows: LocalAsset[]) => rows.filter((asset) => productDialog ? asset.account_id === productDialog.account.id : assetAccountFilterIds === null || assetAccountFilterIds.includes(asset.account_id));
  const filteredBuckets = filterNamed("storage", storageListCustom && assetCardOrder.length ? applyStoredOrder(accountAssets(buckets), assetCardOrder, assetFavoriteKey) : accountAssets(buckets), assetName, assetSearchText, storageListCustom);
  const filteredDatabaseAssets = filterNamed("databases", databaseListCustom && assetCardOrder.length ? applyStoredOrder(accountAssets(databaseAssets), assetCardOrder, assetFavoriteKey) : accountAssets(databaseAssets), assetName, assetSearchText, databaseListCustom);
  const filteredRedisAssets = filterNamed("redis", redisListCustom && assetCardOrder.length ? applyStoredOrder(accountAssets(redisAssets), assetCardOrder, assetFavoriteKey) : accountAssets(redisAssets), assetName, assetSearchText, redisListCustom);
  const safeResourceListPage = (total: number) => Math.min(resourceListPage, Math.max(1, Math.ceil(total / resourceListPageSize)));
  const pagedBuckets = filteredBuckets.slice((safeResourceListPage(filteredBuckets.length) - 1) * resourceListPageSize, safeResourceListPage(filteredBuckets.length) * resourceListPageSize);
  const pagedDatabaseAssets = filteredDatabaseAssets.slice((safeResourceListPage(filteredDatabaseAssets.length) - 1) * resourceListPageSize, safeResourceListPage(filteredDatabaseAssets.length) * resourceListPageSize);
  const pagedRedisAssets = filteredRedisAssets.slice((safeResourceListPage(filteredRedisAssets.length) - 1) * resourceListPageSize, safeResourceListPage(filteredRedisAssets.length) * resourceListPageSize);
  // 依赖不能包含 assetName/assetSearchText：两者是每次渲染重建的内联函数，会让本 effect 在每次渲染后执行并把页码弹回第 1 页；改用 assetSearchText 依赖的 accountForAsset 覆盖账号列表变化。
  useEffect(() => { setResourceListPage(1); }, [tab, serverSearch, serverKind, serverSortAscending, domainSearch, assetAccountFilterIds, resourceSearch, resourceStatus, accountForAsset, servers, domains, buckets, databaseAssets, redisAssets]);
  const sshGroups = [...new Set(managedHosts.map((host) => host.group_name?.trim() || "未分组"))].sort((left, right) => left.localeCompare(right, "zh-CN"));
  const hostBaseRows = hostSortCustom && hostCardOrder.length ? applyStoredOrder(managedHosts, hostCardOrder, (host) => String(host.id)) : managedHosts;
  const filteredHosts = filterNamed("ssh", hostBaseRows.filter((host) => (!resourceStatus.ssh || host.status === resourceStatus.ssh) && (!sshGroupFilter || (host.group_name?.trim() || "未分组") === sshGroupFilter)), (host) => host.name, (host) => [host.name, host.host, host.username, host.platform, host.status, host.group_name].join(" "), hostSortCustom);
  const sshListPageCount = Math.max(1, Math.ceil(filteredHosts.length / sshListPageSize));
  const safeSshListPage = Math.min(sshListPage, sshListPageCount);
  const pagedHosts = filteredHosts.slice((safeSshListPage - 1) * sshListPageSize, safeSshListPage * sshListPageSize);
  useEffect(() => { setSshListPage(1); }, [resourceSearch.ssh, resourceStatus.ssh, sshGroupFilter, managedHosts]);
  const panelGroups = [...new Set(panelConnections.map((panel) => panel.group_name || "未分组"))].sort((left, right) => left.localeCompare(right));
  const filteredPanels = filterNamed("panels", panelConnections.filter((panel) => (!resourceStatus.panels || panel.status === resourceStatus.panels) && (!panelGroupFilter || (panel.group_name || "未分组") === panelGroupFilter)), (panel) => panel.name, (panel) => [panel.name, panel.panel_url, panel.group_name, panel.status].join(" "), panelSortCustom);
  const panelListPageCount = Math.max(1, Math.ceil(filteredPanels.length / panelListPageSize));
  const safePanelListPage = Math.min(panelListPage, panelListPageCount);
  const pagedPanels = filteredPanels.slice((safePanelListPage - 1) * panelListPageSize, safePanelListPage * panelListPageSize);
  useEffect(() => { setPanelListPage(1); }, [resourceSearch.panels, resourceStatus.panels, panelGroupFilter, panelConnections]);
  const operationLogRows = operationLogAssets.flatMap((asset) => {
    const account = accountForAsset(asset);
    return account && asset.fetched_at > operationLogClearedAt ? [{ asset, account }] : [];
  }).sort((left, right) => right.asset.fetched_at - left.asset.fetched_at);
  const filteredOperationLogs = filterNamed("operationLogs", operationLogRows.filter((row) => assetAccountFilterIds === null || assetAccountFilterIds.includes(row.account.id)), (row) => row.asset.asset_key, (row) => [row.asset.asset_key, row.account.account_name, resourceLabels[row.asset.resource_type as keyof typeof resourceLabels]].join(" "));
  const filteredApiLogs = filterNamed("apiLogs", apiLogs.filter((log) => !resourceStatus.apiLogs || log.status === resourceStatus.apiLogs), (log) => log.action, (log) => [log.action, log.endpoint, log.account_name, log.status].join(" "));
  const pagedOperationLogs = filteredOperationLogs.slice((safeResourceListPage(filteredOperationLogs.length) - 1) * resourceListPageSize, safeResourceListPage(filteredOperationLogs.length) * resourceListPageSize);
  const pagedApiLogs = filteredApiLogs.slice((safeResourceListPage(filteredApiLogs.length) - 1) * resourceListPageSize, safeResourceListPage(filteredApiLogs.length) * resourceListPageSize);
  const resourceConfigs = {
    storage: { title: "对象存储", description: "管理多云存储桶，浏览文件与目录", icon: Folder, count: filteredBuckets.length, unit: "存储桶", second: linkedResourceAccountCount(filteredBuckets), secondLabel: "关联账号", accounts: true },
    databases: { title: "云数据库", description: "查看数据库实例，管理多云数据资源", icon: Database, count: filteredDatabaseAssets.length, unit: "数据库实例", second: linkedResourceAccountCount(filteredDatabaseAssets), secondLabel: "关联账号", accounts: true },
    redis: { title: "Redis", description: "查看缓存实例与账号，掌握资源状态", icon: Database, count: filteredRedisAssets.length, unit: "Redis 实例", second: linkedResourceAccountCount(filteredRedisAssets), secondLabel: "关联账号", accounts: true },
    certificates: { title: "证书管理", description: "查看域名证书、签发状态与有效期", icon: Award, count: certificates.length, unit: "证书", second: certificates.filter((item) => item.notAfter && item.notAfter * 1000 > Date.now() && item.notAfter * 1000 <= Date.now() + 30 * 86400000).length, secondLabel: "即将到期", accounts: false },
    ssh: { title: "SSH 终端", description: "管理本机托管主机，安全连接远程终端", icon: Terminal, count: filteredHosts.length, unit: "托管主机", second: filteredHosts.filter((host) => host.password_saved || host.private_key_saved).length, secondLabel: "已存凭据", accounts: false },
    panels: { title: "运维面板", description: "统一管理已保存的面板与连接状态", icon: Monitor, count: filteredPanels.length, unit: "运维面板", second: filteredPanels.filter((panel) => panel.status === "online").length, secondLabel: "在线面板", accounts: false },
    operationLogs: { title: "操作日志", description: "查看本机资源管理记录，追踪操作历史", icon: FileText, count: filteredOperationLogs.length, unit: "操作记录", second: new Set(filteredOperationLogs.map((row) => row.account.id)).size, secondLabel: "关联账号", accounts: true },
    apiLogs: { title: "API 日志", description: "查看接口调用记录与执行状态", icon: Terminal, count: filteredApiLogs.length, unit: "调用记录", second: filteredApiLogs.filter((log) => log.status === "成功").length, secondLabel: "成功调用", accounts: false },
  };
  const resourceConfig = tab in resourceConfigs ? resourceConfigs[tab as keyof typeof resourceConfigs] : null;
  const statusOptions = [...new Set((tab === "ssh" ? managedHosts : tab === "panels" ? panelConnections : tab === "apiLogs" ? apiLogs : []).map((row) => row.status).filter(Boolean))];
  const statusFilter = statusOptions.length ? <select aria-label="按状态筛选" value={resourceStatus[tab] ?? ""} onChange={(event) => { const value = event.currentTarget.value; setResourceStatus((current) => ({ ...current, [tab]: value })); }}><option value="">全部状态</option>{statusOptions.map((status) => <option value={status} key={status}>{status === "online" ? "在线" : status === "offline" ? "离线" : status === "unknown" ? "未检查" : status}</option>)}</select> : undefined;
  const panelGroupCounts = new Map<string, number>();
  for (const panel of panelConnections) { const group = panel.group_name || "未分组"; panelGroupCounts.set(group, (panelGroupCounts.get(group) || 0) + 1); }
  const panelFilters = <span className="mobile-panel-filter-options">{statusFilter}<select aria-label="按分组筛选面板" value={panelGroupFilter} onChange={(event) => setPanelGroupFilter(event.currentTarget.value)}><option value="">全部分组（{panelConnections.length}）</option>{panelGroups.map((group) => <option key={group} value={group}>{group}（{panelGroupCounts.get(group) || 0}）</option>)}</select></span>;
  const sshFilters = <span className="mobile-panel-filter-options">{statusFilter}<select aria-label="按分组筛选 SSH 主机" value={sshGroupFilter} onChange={(event) => setSshGroupFilter(event.currentTarget.value)}><option value="">全部分组</option>{sshGroups.map((group) => <option key={group} value={group}>{group}</option>)}</select></span>;
  const cloudPullAction = tab === "servers" ? syncServers : tab === "domains" && !selectedDomain ? refreshDomainsFromCloud : tab === "storage" && !selectedBucket ? refreshBucketsFromCloud : tab === "databases" && !selectedDatabase ? refreshDatabasesFromCloud : tab === "redis" && !selectedRedis ? refreshRedisFromCloud : null;
  const cloudPullControl = cloudPullAction ? <button type="button" className="mobile-primary" disabled={!accounts.length || loading || syncing} onClick={() => void cloudPullAction()}><CloudDownload size={17} />{syncing ? "正在拉取云端" : "拉取云端"}</button> : undefined;
  const resourceSyncTerminalPanel = resourceSyncTerminal && resourceSyncTerminal.tab === tab ? (
    <div className="mobile-account-sync-terminal-wrap mobile-bulk-sync-terminal-wrap" data-no-pull-refresh="">
      <AssetSyncTerminal
        commandName={resourceSyncTerminal.commandName}
        providerLabel={resourceSyncTerminal.label}
        runningVerb="拉取中"
        activePrefix="正在拉取"
        accountName={`共 ${resourceSyncTerminal.total} 个云账号`}
        syncing={syncing && resourceSyncTerminal.phase === "running"}
        startedAt={resourceSyncTerminal.startedAt}
        finalElapsedMs={resourceSyncTerminal.finalElapsedMs}
        completed={resourceSyncTerminal.completed}
        total={resourceSyncTerminal.total}
        saving={resourceSyncTerminal.saving}
        activeLabels={resourceSyncTerminal.activeLabels}
        entries={resourceSyncTerminal.entries}
        phase={resourceSyncTerminal.phase}
        summaryLine={resourceSyncTerminal.summaryLine}
      />
      {resourceSyncTerminal.phase !== "running" && (
        <button
          type="button"
          className="mobile-account-sync-terminal-close"
          onClick={() => setResourceSyncTerminal(null)}
          aria-label="收起拉取终端"
        >
          <X size={12} aria-hidden="true" />
          <span>收起终端</span>
        </button>
      )}
    </div>
  ) : null;
  const selectedStatus = resourceStatus[tab];
  const selectedStatusLabel = selectedStatus === "online" ? "在线" : selectedStatus === "offline" ? "离线" : selectedStatus === "unknown" ? "未检查" : selectedStatus || "全部状态";
  const resourceFilterSummary = resourceConfig?.accounts
    ? assetAccountFilterIds === null ? "全部账号" : `已选 ${assetAccountFilterIds.length} 个账号`
    : tab === "panels" ? `${selectedStatusLabel} · ${panelGroupFilter || "全部分组"}`
      : tab === "ssh" ? `${selectedStatusLabel} · ${sshGroupFilter || "全部分组"}`
        : selectedStatusLabel;
  const resourceAccountRows = tab === "storage" ? buckets : tab === "databases" ? databaseAssets : tab === "redis" ? redisAssets : tab === "operationLogs" ? operationLogAssets : [];
  const accountFilterOptions = (rows: { account_id: number }[]) => accounts.map((account) => ({ id: String(account.id), label: account.account_name, detail: cloudProvider(account.cloud_type).label, count: rows.filter((row) => row.account_id === account.id).length, icon: <MobileProviderMark cloudType={account.cloud_type} /> }));
  const renderStructuredResourceCard = ({
    asset,
    ids,
    sorting,
    title,
    spec1Label,
    spec2Label,
    spec2Value,
    expiryLabel,
    expiryRemaining,
    ctaLabel,
    statusLabel,
    statusTone,
    onOpen,
  }: {
    asset: LocalAsset;
    ids: string[];
    sorting: boolean;
    title: string;
    spec1Label: string;
    spec2Label: string;
    spec2Value?: string | null;
    expiryLabel?: string | null;
    expiryRemaining?: string | null;
    ctaLabel: string;
    statusLabel?: string;
    statusTone?: "running" | "stopped" | "pending";
    onOpen: () => void;
  }) => {
    const owner = accountForAsset(asset);
    const sortId = assetFavoriteKey(asset);
    const ownerLabel = owner
      ? `${cloudProvider(owner.cloud_type).label} · ${owner.account_name}`
      : `未知账号 · ${asset.account_id}`;
    return (
      <button
        className={`mobile-account-card mobile-resource-list-card mobile-structured-resource-card${sorting ? " is-sorting" : ""}`}
        data-asset-card=""
        data-asset-sort-id={sortId}
        key={`${asset.account_id}:${asset.resource_type}:${asset.asset_key}`}
        type="button"
        onClick={onOpen}
      >
        <span className="mobile-resource-card-top">
          {sorting && <ListSortHandle as="span" id={sortId} name={title} ids={ids} disabled={false} onStart={assetSubRowDrag.startDrag} onMove={moveAssetSubRow} />}
          <span className="mobile-provider-avatar" data-provider={owner?.cloud_type ?? "other"} aria-hidden="true">
            {owner ? <MobileProviderMark cloudType={owner.cloud_type} /> : <Database size={18} />}
          </span>
          <span className="mobile-resource-card-heading">
            <strong title={title}>{title}</strong>
            <small className={`mobile-resource-card-subline${owner ? "" : " is-unknown"}`} title={`${spec1Label}：${ownerLabel}`}>
              {ownerLabel}
            </small>
          </span>
          {statusLabel && (
            <span className={`mobile-server-status-pill is-${statusTone ?? "pending"}`}><i aria-hidden="true" />{statusLabel}</span>
          )}
        </span>
        <span className="mobile-resource-card-specs">
          <span className="mobile-resource-card-metrics">
            <span className="mobile-resource-card-metric">
              <em>{spec2Label}</em>
              <strong title={spec2Value || "未知"}>{spec2Value || "未知"}</strong>
            </span>
            {expiryLabel ? (
              <span className="mobile-resource-card-expiry">
                <em>到期</em>
                <strong>{expiryLabel}</strong>
                {expiryRemaining && <span className="mobile-server-expiry-remaining">（{expiryRemaining}）</span>}
              </span>
            ) : (
              <time>{fetchedAtLabel(asset.fetched_at)}</time>
            )}
          </span>
          <span className="mobile-resource-card-foot-action">{ctaLabel}<ChevronRight size={13} aria-hidden="true" /></span>
        </span>
      </button>
    );
  };

  const resourcePageOverview = resourceConfig && <MobileResourceOverview inlineActions={tab === "ssh" || tab === "panels" || Boolean(cloudPullAction)} showListHeading={tab !== "panels"} listHeadingExtra={tab === "ssh" && filteredHosts.length > 0 ? <button type="button" className="mobile-ssh-bulk-probe-btn" disabled={hostBulkProbing} onClick={() => void probeAllManagedHosts()}><RefreshCw size={13} className={hostBulkProbing ? "mobile-spin" : ""} aria-hidden="true" /><span>{hostBulkProbing && hostBulkProbeProgress ? `检查中 ${hostBulkProbeProgress.done + 1}/${hostBulkProbeProgress.total}` : "批量检查"}</span></button> : undefined} filterLayout={tab === "ssh" || tab === "panels" ? "stacked" : undefined} filterFullWidth={Boolean(resourceConfig.accounts)} hasActiveFilter={Boolean(resourceConfig.accounts && assetAccountFilterIds !== null) || Boolean(resourceStatus[tab]) || (tab === "panels" && Boolean(panelGroupFilter)) || (tab === "ssh" && Boolean(sshGroupFilter))} onClearFilter={() => { if (resourceConfig.accounts) setAssetAccountFilterIds(null); if (resourceStatus[tab]) setResourceStatus((current) => ({ ...current, [tab]: "" })); if (tab === "panels") setPanelGroupFilter(""); if (tab === "ssh") setSshGroupFilter(""); }} title={resourceConfig.title} description={resourceConfig.description} icon={resourceConfig.icon} count={resourceConfig.count} countLabel={resourceConfig.unit} secondaryCount={resourceConfig.second} secondaryLabel={resourceConfig.secondLabel} search={resourceSearch[tab] ?? ""} onSearch={(value) => setResourceSearch((current) => ({ ...current, [tab]: value }))} ascending={resourceAscending[tab] !== false} onSort={() => { if (tab === "ssh") setHostSortCustom(false); if (tab === "panels") setPanelSortCustom(false); if (assetSubListTabs.includes(tab)) setAssetSubListCustom((current) => ({ ...current, [tab]: false })); setResourceAscending((current) => ({ ...current, [tab]: current[tab] === false })); }} sortSummary={tab === "ssh" ? (hostDragMode ? "拖拽排序中" : hostSortCustom ? "自定义排序" : undefined) : tab === "panels" ? (panelDragMode ? "拖拽排序中" : panelSortCustom ? "自定义排序" : undefined) : (subListDragMode ? "拖拽排序中" : subListCustomMode ? "自定义排序" : undefined)} sortDisabled={tab === "ssh" ? hostDragMode : tab === "panels" ? panelDragMode : subListDragMode} sortExtras={tab === "ssh" ? <>
            <button type="button" className="mobile-account-sort" aria-pressed={hostSortCustom} disabled={hostDragMode || !hostCardOrder.length} title={hostCardOrder.length ? "按拖拽排序显示" : "还没有自定义顺序，先使用拖拽排序"} onClick={() => setHostSortCustom(true)}><ArrowDownUp size={15} />自定义</button>
            <button type="button" className="mobile-account-sort" aria-pressed={hostDragMode} onClick={() => setHostDragMode((active) => !active)}><GripVertical size={15} />{hostDragMode ? "完成排序" : "拖拽排序"}</button>
          </> : tab === "panels" ? <>
            <button type="button" className="mobile-account-sort" aria-pressed={panelSortCustom} disabled={panelDragMode} onClick={() => setPanelSortCustom(true)}><ArrowDownUp size={15} />默认排序</button>
            <button type="button" className="mobile-account-sort" aria-pressed={panelDragMode} onClick={() => setPanelDragMode((active) => !active)}><GripVertical size={15} />{panelDragMode ? "完成排序" : "拖拽排序"}</button>
          </> : assetSubListTabs.includes(tab) ? <>
            <button type="button" className="mobile-account-sort" aria-pressed={subListCustomMode} disabled={subListDragMode || !assetCardOrder.length} title={assetCardOrder.length ? "按拖拽排序显示" : "还没有自定义顺序，先使用拖拽排序"} onClick={() => setAssetSubListCustom((current) => ({ ...current, [tab]: true }))}><ArrowDownUp size={15} />自定义</button>
            <button type="button" className="mobile-account-sort" aria-pressed={subListDragMode} onClick={() => setAssetSubListDrag((current) => ({ ...current, [tab]: !current[tab] }))}><GripVertical size={15} />{subListDragMode ? "完成排序" : "拖拽排序"}</button>
          </> : undefined} filterSummary={resourceFilterSummary} filter={resourceConfig.accounts ? <MobileSearchableMultiFilter id={`mobile-${tab}-account-filter`} label="账号" options={accountFilterOptions(resourceAccountRows)} selectedIds={assetAccountFilterIds?.map(String) ?? null} onChange={(ids) => setAssetAccountFilterIds(ids?.map(Number) ?? null)} searchPlaceholder="搜索服务商 / 账号名称" /> : tab === "panels" ? panelFilters : tab === "ssh" ? sshFilters : statusFilter} actions={tab === "ssh" ? <button type="button" className="mobile-primary" onClick={() => openSshHostForm()}><Plus size={17} />添加主机</button> : tab === "panels" ? <button type="button" className="mobile-primary" onClick={addPanel}><Plus size={17} />添加面板</button> : tab === "operationLogs" ? (operationLogRows.length > 0 ? <button type="button" className="mobile-icon-button" aria-label="清空日志" title="清空日志" disabled={operationLogsLoading} onClick={() => void clearMobileLogs("operation")}><Trash2 size={18} /></button> : undefined) : tab === "apiLogs" ? (apiLogs.length > 0 ? <button type="button" className="mobile-icon-button" aria-label="清空日志" title="清空日志" disabled={apiLogsLoading} onClick={() => void clearMobileLogs("api")}><Trash2 size={18} /></button> : undefined) : cloudPullControl} />;
  function linkedResourceAccountCount(assets: LocalAsset[]) { return new Set(assets.filter((asset) => accountForAsset(asset)).map((asset) => asset.account_id)).size; }
  const unknownDomains = domains.filter((domain) => accountForAsset(domain) === null);
  const unknownBuckets = buckets.filter((bucket) => accountForAsset(bucket) === null);
  const unknownDatabases = databaseAssets.filter((instance) => accountForAsset(instance) === null);
  const unknownRedisInstances = redisAssets.filter((instance) => accountForAsset(instance) === null);

  const accountProviderCount = new Set(accounts.map((account) => account.cloud_type)).size;
  const availableAccountProviders = [...new Set(accounts.map((account) => account.cloud_type))]
    .map((cloudType) => ({ value: cloudType, label: cloudProvider(cloudType).label }))
    .sort((left, right) => left.label.localeCompare(right.label, "zh-CN"));
  const providerFilterOptions = availableAccountProviders.map((provider) => ({ id: provider.value, label: provider.label, count: accounts.filter((account) => account.cloud_type === provider.value).length, icon: <MobileProviderMark cloudType={provider.value} /> }));
  const normalizedAccountSearch = accountSearch.trim().toLocaleLowerCase();
  const accountBaseRows = accountSortCustom && accountCardOrder.length ? applyStoredOrder(accounts, accountCardOrder, (account) => String(account.id)) : accounts;
  const filteredAccounts = accountBaseRows
    .filter((account) => accountProviderFilter === null || accountProviderFilter.includes(account.cloud_type))
    .filter((account) => {
      if (!normalizedAccountSearch) return true;
      const searchable = [account.account_name, account.group_name, account.region_id, account.remark, cloudProvider(account.cloud_type).label]
        .filter(Boolean).join(" ").toLocaleLowerCase();
      return searchable.includes(normalizedAccountSearch);
    })
    .sort((left, right) => accountSortCustom ? 0 : (left.account_name.localeCompare(right.account_name, "zh-CN", { numeric: true, sensitivity: "base" })) * (accountSortAscending ? 1 : -1));
  const accountPageCount = Math.max(1, Math.ceil(filteredAccounts.length / accountPageSize));
  const safeAccountPage = Math.min(accountListPage, accountPageCount);
  const pagedAccounts = filteredAccounts.slice((safeAccountPage - 1) * accountPageSize, safeAccountPage * accountPageSize);
  useEffect(() => { setAccountListPage(1); }, [accountSearch, accountProviderFilter, accountSortAscending, accountSortCustom]);

  function moveAccountCard(source: string, target: string) {
    const next = moveStoredKeys(pagedAccounts.map((account) => String(account.id)), source, target, filteredAccounts.map((account) => String(account.id)), accountCardOrder);
    if (next) { setAccountCardOrder(next); setAccountSortCustom(true); }
  }
  const accountCardDrag = useSortableDrag({ selector: "[data-account-card]", attribute: "data-account-sort-id", enabled: accountDragMode, scope: ".mobile-account-list", onMove: moveAccountCard });

  function moveHostCard(source: string, target: string) {
    const next = moveStoredKeys(pagedHosts.map((host) => String(host.id)), source, target, filteredHosts.map((host) => String(host.id)), hostCardOrder);
    if (next) { setHostCardOrder(next); setHostSortCustom(true); }
  }
  const hostCardDrag = useSortableDrag({ selector: "[data-host-card]", attribute: "data-host-sort-id", enabled: hostDragMode, scope: ".mobile-ssh-host-list", onMove: moveHostCard });

  function movePanelCard(source: string, target: string) {
    const visibleKeys = pagedPanels.map((panel) => String(panel.id));
    const sourceIndex = visibleKeys.indexOf(source);
    const targetIndex = visibleKeys.indexOf(target);
    if (sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex) return;
    const reorderedIds = [...visibleKeys];
    reorderedIds.splice(sourceIndex, 1);
    reorderedIds.splice(targetIndex, 0, source);
    const positions = new Map(reorderedIds.map((id, index) => [Number(id), index]));
    const ordered = [...panelConnections]
      .sort((left, right) => (positions.get(left.id) ?? Number.MAX_SAFE_INTEGER) - (positions.get(right.id) ?? Number.MAX_SAFE_INTEGER))
      .map((panel, index) => ({ ...panel, sort_order: index }));
    setPanelConnections(ordered);
    void remoteClient.updatePanelOrder(ordered.map((panel) => panel.id)).then(() => setNotice("面板排序已保存")).catch((error) => setNotice(error instanceof Error ? `面板排序保存失败：${error.message}` : "面板排序保存失败"));
  }
  const panelCardDrag = useSortableDrag({ selector: "[data-panel-card]", attribute: "data-panel-sort-id", enabled: panelDragMode, scope: ".mobile-panel-list", onMove: movePanelCard });

  function moveAssetCard(source: string, target: string) {
    if (tab === "favorites") {
      const next = moveStoredKeys(pagedMobileAssetRows.map(assetFavoriteKey), source, target, favoriteMobileAssetRows.map(assetFavoriteKey), favoriteCardOrder);
      if (next) { setFavoriteCardOrder(next); setFavoriteSortCustom(true); }
      return;
    }
    const next = moveStoredKeys(pagedMobileAssetRows.map(assetFavoriteKey), source, target, mobileAssetPageRows.map(assetFavoriteKey), assetCardOrder);
    if (next) { setAssetCardOrder(next); setAssetSortCustom(true); }
  }
  const assetRowDrag = useSortableDrag({ selector: "[data-asset-card]", attribute: "data-asset-sort-id", enabled: (tab === "assets" && assetDragMode) || (tab === "favorites" && favoriteDragMode), scope: ".mobile-asset-list", onMove: moveAssetCard });

  /** 资源子列表（服务器/域名/存储/数据库/Redis）共用同一份资产顺序，拖动后与桌面端资产管理保持一致。 */
  function moveAssetSubRow(source: string, target: string) {
    const rowsByTab: Partial<Record<MobileTab, LocalAsset[]>> = { servers: pagedVisibleServers, domains: pagedDomains, storage: pagedBuckets, databases: pagedDatabaseAssets, redis: pagedRedisAssets };
    const completeByTab: Partial<Record<MobileTab, LocalAsset[]>> = { servers: visibleServers, domains: filteredDomains, storage: filteredBuckets, databases: filteredDatabaseAssets, redis: filteredRedisAssets };
    const rows = rowsByTab[tab];
    const complete = completeByTab[tab];
    if (!rows || !complete) return;
    const next = moveStoredKeys(rows.map(assetFavoriteKey), source, target, complete.map(assetFavoriteKey), assetCardOrder);
    if (next) { setAssetCardOrder(next); setAssetSubListCustom((current) => ({ ...current, [tab]: true })); }
  }
  const assetSubRowDrag = useSortableDrag({ selector: "[data-asset-card]", attribute: "data-asset-sort-id", enabled: subListDragMode, scope: ".mobile-asset-sub-list", onMove: moveAssetSubRow });

  const isSubPageTab = tab !== "more" && tab !== "home";
  const settingsPageOpen = settingsReturnToMenuRef.current && tab !== "more" && tab !== "settingsMenu";
  const settingsPageTitle: Partial<Record<MobileTab, string>> = {
    settings: "通用",
    networkSettings: "网络与代理",
    appLock: "应用锁",
    appLockPin: "数字密码",
    appLockPattern: "滑动图案",
    sync: "数据导入与迁移",
    syncReceive: "扫码接收",
    syncBackup: "导入本地备份",
    syncCloud: "云同步",
    cacheCleanup: "清理缓存",
    authenticator: "身份验证器",
    operationLogs: "操作日志",
    apiLogs: "API 日志",
    about: "关于",
    personalProfile: "个人资料",
  };
  const subpageTitle: Partial<Record<MobileTab, string>> = {
    ...settingsPageTitle,
    accounts: "云账号",
    assets: "我的资产",
    favorites: "我的收藏",
    servers: "云服务器",
    domains: selectedDomain ? payloadText(selectedDomain.payload, ["DomainName", "domain", "domainName", "name"]) || "域名解析" : "域名与 DNS",
    storage: selectedBucket ? payloadText(selectedBucket.payload, ["Name", "name", "BucketName"]) || "存储桶" : "对象存储",
    databases: selectedDatabase ? payloadText(selectedDatabase.payload, ["DBInstanceDescription", "DBInstanceId", "InstanceName", "name"]) || "数据库详情" : "云数据库",
    redis: selectedRedis ? payloadText(selectedRedis.payload, ["InstanceName", "InstanceId", "instanceId", "Id"]) || "Redis 详情" : "Redis",
    certificates: "证书管理",
    ssh: "SSH 终端",
    panels: "运维面板",
    flow: "云效流水线",
  };
  const backAction = (() => {
    if (tab === "settingsMenu") return null;
    if (tab === "monitorAlerts" || tab === "softwareStore") return { label: "返回首页", onClick: () => setTab("home") };
    if (tab === "favorites") return { label: "返回我的资产", onClick: () => setTab("assets") };
    // 应用锁的两个密码子页逐级返回：数字密码/滑动图案 → 应用锁 → 设置菜单。
    if (tab === "appLockPin" || tab === "appLockPattern") return { label: "返回应用锁", onClick: () => setTab("appLock") };
    if (tab === "syncReceive" || tab === "syncBackup" || tab === "syncCloud") return { label: "返回数据导入与迁移", onClick: () => setTab("sync") };
    if (settingsPageOpen) return { label: "返回设置", onClick: returnToSettingsMenu };
    if (tab === "domains" && selectedDomain) return { label: "返回域名列表", onClick: () => { setSelectedDomain(null); setDnsRecords([]); } };
    if (tab === "storage" && selectedBucket) return {
      label: objectPrefix ? "返回上一级目录" : "返回存储桶列表",
      onClick: () => {
        if (objectPrefix) {
          const parts = objectPrefix.replace(/\/$/, "").split("/");
          parts.pop();
          void browseBucket(selectedBucket, parts.length ? `${parts.join("/")}/` : "");
        } else { setSelectedBucket(null); setObjectListing(null); }
      },
    };
    if (tab === "databases" && selectedDatabase) return { label: "返回实例列表", onClick: () => { setSelectedDatabase(null); setDatabaseDetails([]); } };
    if (tab === "redis" && selectedRedis) return { label: "返回实例列表", onClick: () => { setSelectedRedis(null); setRedisAccounts([]); } };
    if (tab === "networkSettings" || tab === "sync") return { label: "返回系统设置", onClick: () => setTab("settings") };
    // 云效流水线/HTTPS 证书/身份验证器从商店或首页进入时，返回来源页而不是固定回“我的”。
    if ((tab === "flow" || tab === "certificates" || tab === "authenticator") && sectionOriginRef.current) {
      const origin = sectionOriginRef.current;
      return { label: origin === "softwareStore" ? "返回软件商店" : "返回首页", onClick: () => setTab(origin) };
    }
    if (isSubPageTab) return { label: "返回我的", onClick: () => setTab("more") };
    return null;
  })();
  const isBottomNavigationTab = tab === "home" || tab === "monitorAlerts" || tab === "softwareStore" || tab === "more";
  const subpageHeaderOpen = tab !== "petChat" && Boolean(backAction) && !isBottomNavigationTab && !settingsPageOpen && tab !== "member" && tab !== "personalProfile" && !productDialog;

  const accountPage = <>
          <div className="mobile-page-title mobile-accounts-header">
            <div className="mobile-accounts-heading">
              <h1>云账号</h1>
              <span className="mobile-accounts-meta">{accounts.length} 账号 · {accountProviderCount} 厂商</span>
            </div>
            <button type="button" className="mobile-primary mobile-accounts-add-btn" onClick={openAddAccount}><Plus size={16} aria-hidden="true" />添加账号</button>
          </div>
          <div className="mobile-accounts-quickbar" role="group" aria-label="云账号快捷操作">
            <button type="button" className="mobile-accounts-quick-btn" aria-label="导入账号 JSON" title="导入账号 JSON" disabled={importingAccounts} onClick={() => accountImportInput.current?.click()}><Upload size={15} aria-hidden="true" /><span>导入</span></button>
            <input ref={accountImportInput} className="mobile-file-input" type="file" accept=".json,application/json" aria-label="选择 CloudHub 账号 JSON 文件" onChange={(event) => void importAccountFile(event.currentTarget.files?.[0])} />
            <button type="button" className="mobile-accounts-quick-btn" aria-label={bulkSyncing && bulkSyncProgress ? `正在依次获取账号资产 ${bulkSyncProgress.done + 1}/${bulkSyncProgress.total}` : "依次获取每个账号的资产"} title="依次获取每个账号的资产信息" disabled={bulkSyncing || syncing || balanceBulkRefreshing || importingAccounts || accounts.length === 0} onClick={() => void syncAllAccountAssets()}>{bulkSyncing ? <RefreshCw size={15} className="mobile-spin" aria-hidden="true" /> : <CloudDownload size={15} aria-hidden="true" />}<span>{bulkSyncing ? "同步中…" : "同步资产"}</span></button>
            <button type="button" className="mobile-accounts-quick-btn" aria-label={balanceBulkRefreshing && balanceBulkProgress ? `正在依次刷新账号余额 ${balanceBulkProgress.done + 1}/${balanceBulkProgress.total}` : "依次刷新每个账号的余额"} title="依次刷新每个账号的余额" disabled={balanceBulkRefreshing || bulkSyncing || syncing || importingAccounts || accounts.length === 0} onClick={() => void refreshAllAccountBalances()}>{balanceBulkRefreshing ? <RefreshCw size={15} className="mobile-spin" aria-hidden="true" /> : <Wallet size={15} aria-hidden="true" />}<span>{balanceBulkRefreshing ? "刷新中…" : "刷新余额"}</span></button>
          </div>
          {accounts.length > 0 && <button type="button" className={`mobile-list-filter-toggle${accountSearch.trim() || accountProviderFilter !== null || selectedSyncAccounts.length > 0 ? " has-active-filter" : ""}`} aria-expanded={accountToolsOpen} aria-controls="mobile-account-list-tools" onClick={() => setAccountToolsOpen(open => !open)}><Filter size={15} aria-hidden="true" /><span>筛选与排序 · {accountProviderFilter === null ? "全部厂商" : `已选 ${accountProviderFilter.length} 个厂商`}{accountSearch.trim() ? ` · ${accountSearch.trim()}` : ""}{selectedSyncAccounts.length > 0 ? ` · 已勾 ${selectedSyncAccounts.length}` : ""} · {accountDragMode ? "拖拽排序中" : accountSortCustom ? "自定义排序" : `名称${accountSortAscending ? "升序" : "倒序"}`}</span><ChevronDown size={15} aria-hidden="true" /></button>}
          {accounts.length > 0 && accountToolsOpen && <div id="mobile-account-list-tools" className="mobile-list-filter-panel">
            <div className="mobile-account-tools">
              <label className="mobile-account-search"><Search size={18} aria-hidden="true" /><input aria-label="搜索云账号" value={accountSearch} onChange={(event) => setAccountSearch(event.currentTarget.value)} placeholder="搜索云厂商 / 账号名称 / 地域…" /></label>
              <MobileSearchableMultiFilter id="mobile-account-provider-filter" label="服务商" options={providerFilterOptions} selectedIds={accountProviderFilter} onChange={setAccountProviderFilter} searchPlaceholder="搜索云服务商" />
            </div>
            <div className="mobile-sort-chip-row" role="group" aria-label="账号排序方式">
              <button type="button" className="mobile-account-sort" aria-pressed={!accountSortCustom} disabled={accountDragMode} onClick={() => { setAccountSortCustom(false); setAccountSortAscending((ascending) => !ascending); }}><ArrowUpDown size={16} />{accountSortAscending ? "按名称" : "名称倒序"}</button>
              <button type="button" className="mobile-account-sort" aria-pressed={accountSortCustom} disabled={accountDragMode || !accountCardOrder.length} title={accountCardOrder.length ? "按拖拽排序显示" : "还没有自定义顺序，先使用拖拽排序"} onClick={() => setAccountSortCustom(true)}><ArrowDownUp size={15} />自定义</button>
              <button type="button" className="mobile-account-sort" aria-pressed={accountDragMode} onClick={() => setAccountDragMode((active) => !active)}><GripVertical size={15} />{accountDragMode ? "完成排序" : "拖拽排序"}</button>
            </div>
            {(accountSearch.trim() || accountProviderFilter !== null) && <button type="button" className="mobile-resource-clear" onClick={() => { setAccountSearch(""); setAccountProviderFilter(null); }}>清除筛选</button>}
          </div>}
          {bulkSyncTerminal && (
            <div className="mobile-account-sync-terminal-wrap mobile-bulk-sync-terminal-wrap" data-no-pull-refresh="">
              <AssetSyncTerminal
                providerLabel="批量同步"
                accountName={bulkSyncProgress ? `${bulkSyncProgress.current} (${bulkSyncProgress.done + 1}/${bulkSyncProgress.total})` : `共 ${bulkSyncTerminal.total} 个云账号`}
                syncing={bulkSyncing}
                startedAt={bulkSyncTerminal.startedAt}
                finalElapsedMs={bulkSyncTerminal.finalElapsedMs}
                completed={bulkSyncTerminal.completed}
                total={bulkSyncTerminal.total}
                saving={bulkSyncTerminal.saving}
                activeLabels={bulkSyncTerminal.activeLabels}
                entries={bulkSyncTerminal.entries}
                phase={bulkSyncTerminal.phase}
                summaryLine={bulkSyncTerminal.summaryLine}
              />
              {!bulkSyncing && (
                <button
                  type="button"
                  className="mobile-account-sync-terminal-close"
                  onClick={() => setBulkSyncTerminal(null)}
                  aria-label="收起批量同步终端"
                >
                  <X size={12} aria-hidden="true" />
                  <span>收起终端</span>
                </button>
              )}
            </div>
          )}
          {balanceBulkTerminal && (
            <div className="mobile-account-sync-terminal-wrap mobile-bulk-sync-terminal-wrap" data-no-pull-refresh="">
              <AssetSyncTerminal
                commandName="cloudhub-balance"
                providerLabel="刷新余额"
                runningVerb="刷新中"
                activePrefix="正在查询"
                accountName={balanceBulkProgress ? `${balanceBulkProgress.current} (${balanceBulkProgress.done + 1}/${balanceBulkProgress.total})` : `共 ${balanceBulkTerminal.total} 个云账号`}
                syncing={balanceBulkRefreshing}
                startedAt={balanceBulkTerminal.startedAt}
                finalElapsedMs={balanceBulkTerminal.finalElapsedMs}
                completed={balanceBulkTerminal.completed}
                total={balanceBulkTerminal.total}
                saving={balanceBulkTerminal.saving}
                activeLabels={balanceBulkTerminal.activeLabels}
                entries={balanceBulkTerminal.entries}
                phase={balanceBulkTerminal.phase}
                summaryLine={balanceBulkTerminal.summaryLine}
              />
              {!balanceBulkRefreshing && (
                <button
                  type="button"
                  className="mobile-account-sync-terminal-close"
                  onClick={() => setBalanceBulkTerminal(null)}
                  aria-label="收起刷新余额终端"
                >
                  <X size={12} aria-hidden="true" />
                  <span>收起终端</span>
                </button>
              )}
            </div>
          )}
          {accounts.length > 0 && <div className="mobile-account-list-heading">
            <h2>云账号列表 <span>{filteredAccounts.length}</span></h2>
            <button type="button" className="mobile-accounts-select-toggle" aria-pressed={accountSelectionMode} onClick={() => { setAccountSelectionMode(active => { if (active) setSelectedSyncAccounts([]); return !active; }); }}>{accountSelectionMode ? "退出多选" : "批量选择"}</button>
          </div>}
          {accounts.length > 0 && accountSelectionMode && <div className="mobile-sync-selection mobile-accounts-selection-bar"><label><input type="checkbox" disabled={bulkSyncing || syncing} checked={filteredAccounts.length > 0 && filteredAccounts.every(account => selectedSyncAccounts.includes(account.id))} ref={input => { if (input) input.indeterminate = filteredAccounts.some(account => selectedSyncAccounts.includes(account.id)) && !filteredAccounts.every(account => selectedSyncAccounts.includes(account.id)); }} onChange={event => setSelectedSyncAccounts(current => event.target.checked ? [...new Set([...current, ...filteredAccounts.map(account => account.id)])] : current.filter(id => !filteredAccounts.some(account => account.id === id)))} />全选筛选结果</label><button type="button" className="mobile-primary" disabled={bulkSyncing || syncing || !accounts.some(account => selectedSyncAccounts.includes(account.id) && account.enabled && syncAssetTypes(account).length > 0)} onClick={() => void syncAllAccountAssets(true)}>同步所选（{accounts.filter(account => selectedSyncAccounts.includes(account.id) && account.enabled && syncAssetTypes(account).length > 0).length}）</button></div>}
          {loading && accounts.length === 0 ? <MobileLoadingSkeleton variant="list" label="正在读取云账号" /> : accounts.length === 0 ? <div className="mobile-empty"><Cloud size={30} /><strong>还没有云账号</strong><span>添加账号后，手机可以独立查询云资源。</span><button className="mobile-primary" type="button" onClick={openAddAccount}><Plus size={17} />添加云账号</button></div> : filteredAccounts.length === 0 ? <div className="mobile-empty"><Search size={30} /><strong>没有匹配的云账号</strong><span>试试其他关键词或选择全部云厂商。</span><button className="mobile-primary" type="button" onClick={() => { setAccountSearch(""); setAccountProviderFilter(null); }}>清除筛选</button></div> : <><div className={`mobile-account-list${accountDragMode ? " is-sorting" : ""}`}>{pagedAccounts.map((account) => {
            const canSync = syncAssetTypes(account).length > 0;
            const supportsAccountSecurityGroups = canSync && ["aliyun", "ctyun", "volcengine"].includes(account.cloud_type);
            const cachedSgCount = accountSecurityGroupAssets.filter((asset) => asset.account_id === account.id).length;
            const securityGroupCount = cachedSgCount > 0 ? cachedSgCount : accountSecurityGroupCounts[account.id];
            const productStats = Object.entries(accountProductCounts[account.id] ?? {}).filter(([, count]) => count > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
            const finance = accountBalances[account.id];
            const financeCapabilityInfo = financeCapability(account.cloud_type);
            const canRefreshBalance = account.enabled && financeCapabilityInfo.balance !== "unsupported";
            const balanceActionTitle = !account.enabled ? "账号已停用，启用后可刷新余额" : financeCapabilityInfo.balance === "unsupported" ? "此云厂商暂未接入余额查询" : "查询厂商最新余额与本月消费并保存到本机";
            const financeCurrency = finance?.currency || financeCapabilityInfo.currency;
            const balanceIsError = Boolean(account.enabled && finance?.balance_status && ["auth", "network", "error"].includes(finance.balance_status));
            const balanceValueText = !account.enabled
              ? "已停用"
              : finance?.balance_status === "ok"
                ? financeAmount(finance.available_amount ?? finance.available_cash_amount, financeCurrency)
                : (financeStatusLabel(finance?.balance_status) || supportLabel(financeCapabilityInfo.balance));
            const consumeValueText = finance?.consume_status === "ok"
              ? financeAmount(finance.month_consume ?? finance.month_bill, financeCurrency)
              : "";
            const detailsCount = productStats.length + (supportsAccountSecurityGroups ? 1 : 0);
            const topProduct = productStats[0];
            const topProductLabel = topProduct ? (resourceLabels[topProduct[0] as keyof typeof resourceLabels] || topProduct[0]) : "";
            const isBalanceRefreshing = balanceRefreshingIds.has(account.id);
            const isAccountSyncing = syncingAccountIds.has(account.id);
            const accountSyncTerminal = accountSyncTerminals[account.id] ?? null;
            return <MobileAccountSwipeCard
              key={account.id}
              label={account.account_name}
              sortId={String(account.id)}
              sorting={accountDragMode}
              detailsCount={detailsCount}
              header={
                <>
                  {accountDragMode && <ListSortHandle id={String(account.id)} name={account.account_name} ids={pagedAccounts.map((item) => String(item.id))} disabled={false} onStart={accountCardDrag.startDrag} onMove={moveAccountCard} />}
                  {accountSelectionMode && <input className="mobile-sync-checkbox" type="checkbox" aria-label={`选择同步 ${account.account_name}`} checked={selectedSyncAccounts.includes(account.id)} disabled={bulkSyncing || syncing} onChange={event => setSelectedSyncAccounts(current => event.target.checked ? [...current, account.id] : current.filter(id => id !== account.id))} />}
                  <span className="mobile-provider-avatar" data-provider={account.cloud_type}>{<MobileProviderMark cloudType={account.cloud_type} />}</span>
                  <span className="mobile-account-copy">
                    <span className="mobile-account-name-row">
                      <strong>{account.account_name}</strong>
                      {!account.enabled && <span className="mobile-account-status-badge is-disabled">已停用</span>}
                    </span>
                    <small className="mobile-account-subline">
                      <span>{cloudProvider(account.cloud_type).label} · {account.region_id || "默认地域"}{account.group_name ? ` · ${account.group_name}` : ""}</span>
                      {(() => {
                        const proxyBadge = resolveAccountProxyBadge(account, proxyPool);
                        return proxyBadge ? (
                          <span className={`mobile-account-proxy-inline is-proxy-${proxyBadge.tone}`} title={proxyBadge.title}>
                            <Globe2 size={10} aria-hidden="true" />
                            <span>{proxyBadge.label}</span>
                          </span>
                        ) : null;
                      })()}
                    </small>
                  </span>
                </>
              }
              actions={
                <div className="mobile-account-inline-actions" role="group" aria-label={`${account.account_name} 操作`}>
                  <button type="button" className="mobile-account-inline-btn mobile-account-icon-action" aria-label={isAccountSyncing ? `正在获取 ${account.account_name} 资产` : `获取 ${account.account_name} 资产`} title={canSync ? "同步此账号全部资产" : "此云厂商暂未接入资产同步"} disabled={!canSync || bulkSyncing || isAccountSyncing} onClick={() => void syncAccountAssets(account)}>{isAccountSyncing ? <RefreshCw size={15} className="mobile-spin" aria-hidden="true" /> : <ArrowDownToLine size={15} aria-hidden="true" />}</button>
                  <button type="button" className="mobile-account-inline-btn mobile-account-more-btn mobile-account-icon-action" aria-label={`${account.account_name} 更多操作`} title="更多操作" aria-haspopup="menu" aria-expanded={accountActionMenu?.account.id === account.id} onClick={(event) => {
                    const rect = event.currentTarget.getBoundingClientRect();
                    setAccountActionMenu({ account, x: rect.right, y: rect.bottom + 4 });
                  }}><MoreHorizontal size={16} aria-hidden="true" /></button>
                </div>
              }
              finance={
                <button
                  type="button"
                  className="mobile-account-finance-trigger"
                  aria-label={isBalanceRefreshing ? `正在刷新 ${account.account_name} 余额` : `刷新 ${account.account_name} 余额`}
                  title={balanceActionTitle}
                  disabled={balanceBulkRefreshing || !canRefreshBalance || isBalanceRefreshing}
                  onClick={() => void refreshAccountBalance(account)}
                >
                  <span className="mobile-account-finance-item">
                    <em>余额</em>
                    <strong className={balanceIsError ? "is-error" : !account.enabled ? "is-muted" : undefined}>
                      {balanceIsError && canRefreshBalance ? `${balanceValueText} · 重试` : balanceValueText}
                    </strong>
                  </span>
                  {consumeValueText && (
                    <span className="mobile-account-finance-item">
                      <em>本月</em>
                      <strong>{consumeValueText}</strong>
                    </span>
                  )}
                  {canRefreshBalance && <RefreshCw size={12} className={`mobile-account-finance-refresh-icon${isBalanceRefreshing ? " mobile-spin" : ""}`} aria-hidden="true" />}
                </button>
              }
              detailsSummary={
                topProduct ? (
                  <>
                    <span>{topProductLabel}</span>
                    <strong>{topProduct[1]}</strong>
                    {detailsCount > 1 && <em className="mobile-account-details-more">· {detailsCount}项</em>}
                  </>
                ) : supportsAccountSecurityGroups ? (
                  <span>安全组</span>
                ) : (
                  <span>产品详情</span>
                )
              }
              progress={
                (isBalanceRefreshing || accountSyncTerminal) ? (
                  <div className="mobile-account-progress-row">
                    {isBalanceRefreshing && <small className="mobile-account-sync-progress" role="status" aria-live="polite">正在刷新余额…</small>}
                    {accountSyncTerminal && (
                      <div className="mobile-account-sync-terminal-wrap" data-no-pull-refresh="">
                        <AssetSyncTerminal
                          providerLabel={cloudProvider(account.cloud_type).label}
                          accountName={account.account_name}
                          syncing={isAccountSyncing}
                          startedAt={accountSyncTerminal.startedAt}
                          finalElapsedMs={accountSyncTerminal.finalElapsedMs}
                          completed={accountSyncTerminal.completed}
                          total={accountSyncTerminal.total}
                          saving={accountSyncTerminal.saving}
                          activeLabels={accountSyncTerminal.activeTypes.map((type) => mobileSyncTypeLabel(account, type))}
                          entries={accountSyncTerminal.entries}
                          phase={accountSyncTerminal.phase}
                          summaryLine={accountSyncTerminal.summaryLine}
                        />
                        {!isAccountSyncing && (
                          <button
                            type="button"
                            className="mobile-account-sync-terminal-close"
                            onClick={() => dismissAccountSyncTerminal(account.id)}
                            aria-label={`收起 ${account.account_name} 同步终端`}
                          >
                            <X size={12} aria-hidden="true" />
                            <span>收起终端</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ) : null
              }
              details={
                <div className="mobile-account-product-details">
                  {productStats.length > 0 || supportsAccountSecurityGroups ? (
                    <dl aria-label={`${account.account_name} 全部产品统计`}>
                      {productStats.map(([type, count]) => (
                        <div key={type}>
                          <dt>
                            <button type="button" aria-haspopup="dialog" aria-label={`${(resourceLabels[type as keyof typeof resourceLabels] || type)}（${count}）`} onClick={() => openAccountProduct(account, type)}>
                              {(resourceLabels[type as keyof typeof resourceLabels] || type)}
                            </button>
                          </dt>
                          <dd>{count}</dd>
                        </div>
                      ))}
                      {supportsAccountSecurityGroups && (
                        <div className="is-security">
                          <dt>
                            <button
                              type="button"
                              aria-haspopup="dialog"
                              aria-label={`查看 ${account.account_name} 安全组`}
                              title={`打开${cloudProvider(account.cloud_type).label}安全组管理面板`}
                              onClick={() => setAccountSecurityGroupsAccount(account)}
                            >
                              <Shield size={14} aria-hidden="true" />
                              <span>安全组</span>
                            </button>
                          </dt>
                          <dd>{typeof securityGroupCount === "number" ? securityGroupCount : "管理"}</dd>
                        </div>
                      )}
                    </dl>
                  ) : (
                    <p>暂无缓存产品，请点击右上角同步图标获取资产。</p>
                  )}
                </div>
              }
            />;
          })}</div><PaginationBar className="store-pagination" page={safeAccountPage} pageSize={accountPageSize} total={filteredAccounts.length} onPageChange={setAccountListPage} onPageSizeChange={(size) => { setAccountPageSize(size); setAccountListPage(1); }} /></>}
        </>;

  const renderSettingsMenuContent = () => <div className="mobile-settings-menu-content">
    <div className="mobile-settings-profile">
      <span className={`mobile-settings-profile-avatar${member ? "" : " is-guest"}${member?.is_vip ? " is-vip" : ""}`}><MemberAvatar member={member} size={member ? 52 : 36} /></span>
      <span className="mobile-settings-profile-copy">
        <span className="mobile-settings-profile-identity">
          <span className="mobile-profile-account-line">
            <button type="button" className="mobile-settings-profile-name" onClick={() => {
              if (!member) { openSettingsTab("member"); return; }
              settingsReturnToMenuRef.current = true;
              setSettingsDrawerDirection("forward");
              setTab("personalProfile");
            }}>
              {member ? (member.nickname?.trim() && member.nickname.trim() !== "匿名用户" ? member.nickname.trim() : member.email) : "登录 / 注册"}
            </button>
            {member?.nickname?.trim() && member.nickname.trim() !== "匿名用户" && <small>{member.email}</small>}
          </span>
          <MemberIdentityBadges member={member} className="mobile-member-status-badges" onSelect={setActiveMemberIdentity} />
        </span>
        {member && <small className="mobile-settings-profile-joined">注册日期：{member.created_at.slice(0, 10)}</small>}
      </span>
    </div>
    <section className="mobile-settings-group" aria-label="通用设置">
      <button type="button" onClick={() => openSettingsTab("settings")}><span>通用设置</span><ChevronRight size={18} aria-hidden="true" /></button>
      <button type="button" onClick={() => openSettingsTab("networkSettings")}><span>网络与代理</span><ChevronRight size={18} aria-hidden="true" /></button>
    </section>
    <section className="mobile-settings-group" aria-label="安全">
      <button type="button" onClick={() => openSettingsTab("appLock")}><span>应用锁</span><ChevronRight size={18} aria-hidden="true" /></button>
    </section>
    <section className="mobile-settings-group" aria-label="数据与工具">
      <button type="button" onClick={() => openSettingsTab("sync")}><span>数据导入与迁移</span><ChevronRight size={18} aria-hidden="true" /></button>
      <button type="button" onClick={() => openSettingsTab("cacheCleanup")}><span>清理缓存</span>{mobileCacheBytes !== null && <span className="mobile-settings-cache-badge">{formatCacheBytes(mobileCacheBytes)}</span>}<ChevronRight size={18} aria-hidden="true" /></button>
    </section>
    <section className="mobile-settings-group" aria-label="关于与支持">
      <button type="button" onClick={() => openSettingsTab("about")}><span>更新与关于</span><ChevronRight size={18} aria-hidden="true" /></button>
    </section>
    <p className="mobile-settings-version">云枢工具箱 · v{packageJson.version}</p>
  </div>;

  function petToolLink(scope: string) {
    const destination = petToolDestinations.get(scope);
    if (!destination) return undefined;
    return { label: `打开${destination.label}`, open: () => {
      if (scope === "ecs" || scope === "swas") setServerKind(scope);
      if (scope === "esa") setMobileAssetTypeFilter("esa");
      if (destination.tab === "notes") openHomeApplication("cloudhub.notes");
      else setTab(destination.tab);
    } };
  }

  const resourcePage = tab === "settingsMenu" ? renderSettingsMenuContent() : tab === "assets" || tab === "favorites" ? <>
          <div className="mobile-page-title mobile-assets-header">
            <div className="mobile-accounts-heading">
              <h1>{tab === "favorites" ? "我的收藏" : "我的资产"}</h1>
              <span className="mobile-accounts-meta">{(tab === "favorites" ? mobileAssetRows.filter(asset => mobileFavoriteKeys.includes(assetFavoriteKey(asset))) : mobileAssetRows).length} 项</span>
            </div>
            <span className="mobile-accounts-security-hint">本机缓存 · 下拉刷新</span>
          </div>
          <div className="mobile-assets-page-switch" role="tablist" aria-label="资产视图"><button type="button" role="tab" aria-selected={tab === "assets"} className={tab === "assets" ? "is-active" : ""} onClick={() => setTab("assets")}>全部资产</button><button type="button" role="tab" aria-selected={tab === "favorites"} className={tab === "favorites" ? "is-active" : ""} onClick={() => setTab("favorites")}>我的收藏 <span>{mobileFavoriteKeys.length}</span></button></div>
          <button type="button" className="mobile-list-filter-toggle" aria-expanded={mobileAssetFiltersOpen} aria-controls="mobile-asset-list-filter-panel" aria-label={`${mobileAssetFiltersOpen ? "收起" : "展开"}筛选与排序，${mobileAssetFilterSummary}`} onClick={() => setMobileAssetFiltersOpen((open) => !open)}><Filter size={15} aria-hidden="true" /><span>筛选与排序 · {mobileAssetFilterSummary}</span><ChevronDown size={15} aria-hidden="true" /></button>
          {mobileAssetFiltersOpen && <div id="mobile-asset-list-filter-panel" className="mobile-asset-controls">
          {tab === "assets" && <>
          <button type="button" className="mobile-assets-overview-toggle" aria-expanded={mobileAssetsOverviewOpen} onClick={() => setMobileAssetsOverviewOpen(open => !open)}><span>资产概览</span><small>{mobileAssetRows.length} 项资产 · {new Set(mobileAssetRows.map((asset) => asset.account_id)).size} 个账号 · {mobileAssetRows.filter(asset => assetExpiryTimestamp(asset) !== null && assetExpiryTimestamp(asset)! >= Date.now() && assetExpiryTimestamp(asset)! <= Date.now() + 30 * 86400000).length} 项即将到期</small><ChevronDown size={16} aria-hidden="true" /></button>
          {mobileAssetsOverviewOpen && <div className="mobile-assets-overview-details"><div className="mobile-assets-summary"><div><HardDrive size={19} aria-hidden="true" /><strong>{mobileAssetRows.length}</strong><span>本机资产</span></div><div><Cloud size={19} aria-hidden="true" /><strong>{new Set(mobileAssetRows.map((asset) => asset.account_id)).size}</strong><span>关联账号</span></div></div>
          <MobileAssetExpirySummary assets={mobileAssetRows.filter(asset => mobileAssetAccountFilter === null || mobileAssetAccountFilter.includes(asset.account_id))} onApply={(days, types) => { setMobileAssetExpiryDays(days); setMobileExpiryScope(types); setMobileAssetTypeFilter(""); setMobileAssetSearch(""); }} /></div>}
          </>}
          <div className="mobile-asset-type-chips" role="group" aria-label="按资产类型筛选"><button type="button" className={!mobileAssetTypeFilter ? "active" : ""} aria-pressed={!mobileAssetTypeFilter} onClick={() => setMobileAssetTypeFilter("")}><span>全部</span><strong>{mobileAccountAssetRows.length}</strong></button>{mobileAssetTypeCounts.map(({ type, label, count }) => <button type="button" key={type} className={mobileAssetTypeFilter === type ? "active" : ""} aria-pressed={mobileAssetTypeFilter === type} onClick={() => setMobileAssetTypeFilter(mobileAssetTypeFilter === type ? "" : type)}><span>{label}</span><strong>{count}</strong></button>)}</div>
          <div className="mobile-assets-filters"><label className="mobile-account-search"><Search size={18} aria-hidden="true" /><input aria-label="搜索资产名称、ID 或账号" value={mobileAssetSearch} onChange={(event) => setMobileAssetSearch(event.currentTarget.value)} placeholder="搜索资产名称 / ID / 账号…" /></label><label className="mobile-account-provider-filter mobile-assets-filter-row"><Filter size={18} aria-hidden="true" /><select aria-label="剩余到期时间" value={mobileAssetExpiryDays ?? ""} onChange={(event) => { setMobileAssetExpiryDays(event.currentTarget.value === "" ? null : Number(event.currentTarget.value)); setMobileExpiryScope(null); }}><option value="">不限到期时间</option><option value="1">1天内</option><option value="7">7天内</option><option value="15">15天内</option><option value="30">1个月内</option><option value="90">3个月内</option>{mobileAssetExpiryDays !== null && ![1,7,15,30,90].includes(mobileAssetExpiryDays) && <option value={mobileAssetExpiryDays}>{mobileAssetExpiryDays}天内</option>}</select><ChevronRight size={18} aria-hidden="true" /></label><MobileSearchableMultiFilter id="mobile-assets-account-filter" label="账号" options={accountFilterOptions(mobileAssetRows)} selectedIds={mobileAssetAccountFilter?.map(String) ?? null} onChange={(ids) => setMobileAssetAccountFilter(ids?.map(Number) ?? null)} searchPlaceholder="搜索服务商 / 账号名称" /></div>
          <div className="mobile-sort-chip-row" role="group" aria-label="资产排序方式">
            {tab === "assets" ? <>
              <button type="button" className="mobile-account-sort" aria-pressed={!assetSortCustom} disabled={assetDragMode} onClick={() => setAssetSortCustom(false)}>按获取时间</button>
              <button type="button" className="mobile-account-sort" aria-pressed={assetSortCustom} disabled={assetDragMode || !assetCardOrder.length} title={assetCardOrder.length ? "按拖拽排序显示" : "还没有自定义顺序，先使用拖拽排序"} onClick={() => setAssetSortCustom(true)}><ArrowDownUp size={15} />自定义</button>
              <button type="button" className="mobile-account-sort" aria-pressed={assetDragMode} onClick={() => setAssetDragMode((active) => !active)}><GripVertical size={15} />{assetDragMode ? "完成排序" : "拖拽排序"}</button>
            </> : <>
              <button type="button" className="mobile-account-sort" aria-pressed={!favoriteSortCustom} disabled={favoriteDragMode} onClick={() => setFavoriteSortCustom(false)}>按获取时间</button>
              <button type="button" className="mobile-account-sort" aria-pressed={favoriteSortCustom} disabled={favoriteDragMode || !favoriteCardOrder.length} title={favoriteCardOrder.length ? "按拖拽排序显示" : "还没有自定义顺序，先使用拖拽排序"} onClick={() => setFavoriteSortCustom(true)}><ArrowDownUp size={15} />自定义</button>
              <button type="button" className="mobile-account-sort" aria-pressed={favoriteDragMode} onClick={() => setFavoriteDragMode((active) => !active)}><GripVertical size={15} />{favoriteDragMode ? "完成排序" : "拖拽排序"}</button>
            </>}
          </div>
          </div>}
          {accounts.length > 0 && unknownMobileAssets.length > 0 && <button type="button" className="mobile-clean-unknown" disabled={loading || syncing || cleaningUnknownResource !== null} onClick={() => void removeUnknownMobileAssets()}>{cleaningUnknownResource === "assets" ? "正在移除…" : `移除未知账号资产（${unknownMobileAssets.length}）`}</button>}
          <div className="mobile-asset-list-heading"><h2>{tab === "favorites" ? "收藏资产" : "资产列表"} <span>{mobileAssetPageRows.length}</span></h2>{(mobileAssetSearch || mobileAssetTypeFilter || mobileAssetExpiryDays !== null || mobileExpiryScope !== null || mobileAssetAccountFilter !== null) && <div className="mobile-resource-heading-actions"><button type="button" className="mobile-resource-clear" onClick={() => { setMobileAssetSearch(""); setMobileAssetTypeFilter(""); setMobileAssetExpiryDays(null); setMobileExpiryScope(null); setMobileAssetAccountFilter(null); }}><X size={13} aria-hidden="true" /><span>清除筛选</span></button></div>}</div>
          {mobileAssetsLoading && mobileAssetRows.length === 0 ? <MobileLoadingSkeleton variant="list" label="正在读取本机资产" /> : mobileAssetPageRows.length === 0 ? <div className="mobile-empty"><HardDrive size={28} /><strong>{tab === "favorites" ? "还没有收藏资产" : mobileAssetRows.length ? "没有匹配的资产" : "本机暂无已缓存资产"}</strong><span>{tab === "favorites" ? "在资产卡片上点亮星标后，会集中显示在这里。" : mobileAssetRows.length ? "试试其他关键词或筛选条件。" : "在账号页获取并保存云资源后，资产会汇总显示在这里。"}</span>{tab === "favorites" && <button type="button" className="mobile-primary" onClick={() => setTab("assets")}>去浏览资产</button>}{(mobileAssetSearch || mobileAssetTypeFilter || mobileAssetExpiryDays !== null || mobileExpiryScope !== null || mobileAssetAccountFilter !== null) && <button type="button" className="mobile-primary" onClick={() => { setMobileAssetSearch(""); setMobileAssetTypeFilter(""); setMobileAssetExpiryDays(null); setMobileExpiryScope(null); setMobileAssetAccountFilter(null); }}>清除筛选</button>}</div> : <><div className={`mobile-asset-list${(tab === "assets" ? assetDragMode : favoriteDragMode) ? " is-sorting" : ""}`}>{pagedMobileAssetRows.map((asset) => {
            const owner = accountForAsset(asset);
            const typeLabel = assetTypes.find(([type]) => type === asset.resource_type)?.[1] ?? resourceLabels[asset.resource_type as keyof typeof resourceLabels] ?? asset.resource_type;
            const region = asset.region_id || payloadText(asset.payload, ["RegionId", "Location", "Region", "region"]);
            const status = payloadText(asset.payload, ["Status", "InstanceStatus", "DBInstanceStatus", "DomainStatus", "status"]);
            const assetStatus = status === "—" ? "" : status.trim();
            const assetTone = assetStatusTone(assetStatus);
            const hasRealStatus = assetTone !== "pending" && Boolean(assetStatus);
            const assetStatusLabel = assetTone === "running" ? "运行中" : assetTone === "stopped" ? "已停止" : assetStatus;
            const displayAssetName = assetName(asset);
            const isFavorite = mobileFavoriteKeys.includes(assetFavoriteKey(asset));
            const expires = assetExpiryTimestamp(asset);
            const remainingDays = expires === null ? null : Math.ceil((expires - Date.now()) / 86400000);
            return <article className={`mobile-asset-card mobile-asset-card-compact${(tab === "assets" ? assetDragMode : favoriteDragMode) ? " is-sorting" : ""}`} data-asset-card="" data-asset-sort-id={assetFavoriteKey(asset)} data-expiry-tone={assetExpiryTone(asset) ?? undefined} key={`${asset.account_id}:${asset.resource_type}:${asset.asset_key}`}>
              <div className="mobile-asset-card-body">
                <header className="mobile-asset-card-heading">
                  {(tab === "assets" ? assetDragMode : favoriteDragMode) && <ListSortHandle id={assetFavoriteKey(asset)} name={displayAssetName} ids={pagedMobileAssetRows.map(assetFavoriteKey)} disabled={false} onStart={assetRowDrag.startDrag} onMove={moveAssetCard} />}
                  <span className="mobile-provider-avatar" data-provider={owner?.cloud_type ?? "other"} aria-hidden="true">{owner ? <MobileProviderMark cloudType={owner.cloud_type} /> : <HardDrive size={18} />}</span>
                  <div className="mobile-asset-card-copy">
                    <div className="mobile-asset-card-title-row">
                      <strong title={displayAssetName}>{displayAssetName}</strong>
                      {hasRealStatus && <span className={`mobile-server-status-pill is-${assetTone}`}><i aria-hidden="true" />{assetStatusLabel}</span>}
                    </div>
                    <small className="mobile-asset-card-sub">
                      <span className="mobile-asset-type-pill">{typeLabel}</span>
                      <span>{owner ? `${owner.account_name} · ${cloudProvider(owner.cloud_type).label}` : `未知账号 · ${asset.account_id}`}</span>
                    </small>
                  </div>
                </header>
                <dl className="mobile-asset-card-meta-grid">
                  <div><dt>地域</dt><dd>{region === "—" ? "未知" : region}</dd></div>
                  <div><dt>分组</dt><dd>{owner?.group_name || "未分组"}</dd></div>
                  {expires !== null && <div className="is-full"><dt>到期</dt><dd><time>{formatAssetDate(expires)}</time><strong className="mobile-asset-expiry-state">{expires < Date.now() ? `已过期 ${Math.max(1, Math.ceil((Date.now() - expires) / 86400000))} 天` : `剩余 ${remainingDays} 天`}</strong></dd></div>}
                  {asset.asset_key !== displayAssetName && <div className="is-full"><dt>ID</dt><dd className="mobile-asset-id" title={asset.asset_key}>{asset.asset_key}</dd></div>}
                </dl>
              </div>
              <div className="mobile-asset-card-bar">
                <span className="mobile-asset-bar-time">{fetchedAtLabel(asset.fetched_at)}</span>
                <button type="button" className={`mobile-asset-bar-btn mobile-asset-favorite${isFavorite ? " is-favorite" : ""}`} aria-label={isFavorite ? `取消收藏 ${displayAssetName}` : `收藏 ${displayAssetName}`} aria-pressed={isFavorite} onClick={() => toggleMobileAssetFavorite(asset)}><Star size={14} fill={isFavorite ? "currentColor" : "none"} aria-hidden="true" /><span>{isFavorite ? "已收藏" : "收藏"}</span></button>
                <button type="button" className="mobile-asset-bar-btn is-primary" onClick={() => openMobileAssetOperations(asset)}>操作</button>
              </div>
            </article>;
          })}</div><PaginationBar className="store-pagination" page={safeMobileAssetPage} pageSize={mobileAssetPageSize} total={mobileAssetPageRows.length} onPageChange={setMobileAssetPage} onPageSizeChange={(size) => { setMobileAssetPageSize(size); setMobileAssetPage(1); }} /></>}
        </> : tab === "servers" ? <>
          <div className="mobile-page-title mobile-servers-header">
            <div className="mobile-accounts-heading">
              <h1>云服务器</h1>
              <span className="mobile-accounts-meta">{filteredServers.length} 台 · {runningServerCount} 运行中</span>
            </div>
            {cloudPullControl}
          </div>
          {resourceSyncTerminalPanel}
          <div className="mobile-server-tabs" role="group" aria-label="筛选服务器类型">
            <button type="button" aria-pressed={serverKind === "all"} className={serverKind === "all" ? "active" : ""} onClick={() => setServerKind("all")}>全部 <span>{filteredServers.length}</span></button>
            <button type="button" aria-pressed={serverKind === "ecs"} className={serverKind === "ecs" ? "active" : ""} onClick={() => setServerKind("ecs")}>云服务器 <span>{standardServerCount}</span></button>
            <button type="button" aria-pressed={serverKind === "swas"} className={serverKind === "swas" ? "active" : ""} onClick={() => setServerKind("swas")}>轻量服务器 <span>{lightServerCount}</span></button>
          </div>
          {accounts.length > 0 && <button type="button" className="mobile-list-filter-toggle" aria-expanded={serverToolsOpen} aria-controls="mobile-server-list-tools" onClick={() => setServerToolsOpen(open => !open)}><Filter size={15} aria-hidden="true" /><span>筛选与排序 · {serverSearch.trim() || "全部服务器"} · {serverAccountFilterIds === null ? "全部账号" : `已选 ${serverAccountFilterIds.length} 个账号`} · {serverListDrag ? "拖拽排序中" : serverListCustom ? "自定义排序" : `名称${serverSortAscending ? "升序" : "倒序"}`}</span><ChevronDown size={15} aria-hidden="true" /></button>}
          {accounts.length > 0 && serverToolsOpen && <div id="mobile-server-list-tools" className="mobile-list-filter-panel"><div className="mobile-server-tools"><label className="mobile-account-search"><Search size={18} aria-hidden="true" /><input aria-label="搜索云服务器" value={serverSearch} onChange={(event) => setServerSearch(event.currentTarget.value)} placeholder="搜索云厂商 / 服务器名称 / 地域…" /></label><MobileSearchableMultiFilter id="mobile-servers-account-filter" label="账号" options={accountFilterOptions(servers.filter(server => serverKind === "all" || server.resource_type === serverKind))} selectedIds={serverAccountFilterIds?.map(String) ?? null} onChange={(ids) => setServerAccountFilterIds(ids?.map(Number) ?? null)} searchPlaceholder="搜索服务商 / 账号名称" /></div>
            <div className="mobile-sort-chip-row" role="group" aria-label="服务器排序方式">
              <button type="button" className="mobile-account-sort" aria-pressed={!serverListCustom} disabled={serverListDrag} onClick={() => { setAssetSubListCustom((current) => ({ ...current, servers: false })); setServerSortAscending((ascending) => !ascending); }}><ArrowUpDown size={16} />{serverSortAscending ? "按名称" : "名称倒序"}</button>
              <button type="button" className="mobile-account-sort" aria-pressed={serverListCustom} disabled={serverListDrag || !assetCardOrder.length} title={assetCardOrder.length ? "按拖拽排序显示" : "还没有自定义顺序，先使用拖拽排序"} onClick={() => setAssetSubListCustom((current) => ({ ...current, servers: true }))}><ArrowDownUp size={15} />自定义</button>
              <button type="button" className="mobile-account-sort" aria-pressed={serverListDrag} onClick={() => setAssetSubListDrag((current) => ({ ...current, servers: !current.servers }))}><GripVertical size={15} />{serverListDrag ? "完成排序" : "拖拽排序"}</button>
            </div>
            {(serverSearch.trim() || serverAccountFilterIds !== null) && <button type="button" className="mobile-resource-clear" onClick={() => { setServerSearch(""); setServerAccountFilterIds(null); }}>清除筛选</button>}
          </div>}
          {accounts.length > 0 && unknownServers.length > 0 && <button type="button" className="mobile-clean-unknown" disabled={loading || syncing || cleaningUnknownResource !== null} onClick={() => void removeUnknownRecords("servers", "服务器", servers, (server) => accountForAsset(server) === null, (server) => `${server.account_id}:${server.resource_type}:${server.asset_key}`, resourcesClient.removeLocal, setServers)}>{cleaningUnknownResource === "servers" ? "正在移除…" : `移除未知账号服务器（${unknownServers.length}）`}</button>}
          <div className="mobile-server-list-heading">
            <h2>云服务器列表 <span>{visibleServers.length}</span></h2>
            <span className="mobile-accounts-security-hint"><ShieldCheck size={13} aria-hidden="true" />仅本机加密存储</span>
          </div>
          {accounts.length === 0 ? <div className="mobile-empty"><Cloud size={30} /><strong>先添加云账号</strong><button type="button" className="mobile-primary" onClick={() => setTab("accounts")}>查看账号</button></div> : servers.length === 0 && (loading || syncing) ? <div className="mobile-empty" role="status"><RefreshCw size={30} className="mobile-spin" /><strong>{syncing ? "正在查询云端服务器" : "正在读取本机缓存"}</strong><span>正在查询云端资源，请稍候。</span></div> : visibleServers.length === 0 ? <div className="mobile-empty"><Server size={30} /><strong>{serverSearch ? "没有匹配的服务器" : `暂无${serverKind === "ecs" ? "普通" : serverKind === "swas" ? "轻量" : ""}服务器`}</strong><span>{serverSearch ? "试试其他关键词或清除搜索条件。" : filteredServers.length ? "切换上方标签查看另一类服务器。" : servers.length && serverAccountFilterIds !== null && serverAccountFilterIds.length > 0 ? "所选账号下暂无缓存服务器。" : "点击“拉取云端”同步已接入账号的服务器。"}</span>{(serverSearch || serverAccountFilterIds !== null) && <button className="mobile-primary" type="button" onClick={() => { setServerSearch(""); setServerAccountFilterIds(null); }}>清除筛选</button>}</div> : <div className={`mobile-server-list mobile-asset-sub-list${serverListDrag ? " is-sorting" : ""}`}>{pagedVisibleServers.map((server) => {
            const key = `${server.account_id}:${server.asset_key}`;
            const busy = activeAction === key;
            const owner = accountForAsset(server);
            const statusInfo = serverStatusInfo(server.payload);
            const power = serverPowerState(server.payload);
            const summary = serverQuickSummary(server, owner?.cloud_type);
            const powerUnavailable = busy || activeAction !== null;
            const lightServer = server.resource_type === "swas";
            const canPower = lightServer
              ? ["aliyun", "tencent", "jdcloud"].includes(owner?.cloud_type ?? "")
              : ["aliyun", "baidu", "oracle", "vultr", "volcengine", "ctyun"].includes(owner?.cloud_type ?? "");
            const canForceReboot = lightServer
              ? ["aliyun", "tencent"].includes(owner?.cloud_type ?? "")
              : ["aliyun", "baidu", "oracle", "volcengine", "ctyun"].includes(owner?.cloud_type ?? "");
            const canSecurity = lightServer
              ? ["aliyun", "tencent", "jdcloud"].includes(owner?.cloud_type ?? "")
              : ["aliyun", "tencent", "baidu", "volcengine", "oracle", "ctyun"].includes(owner?.cloud_type ?? "")
                || owner?.cloud_type === "vultr" && Boolean(server.payload.FirewallGroupId);
            const serverName = payloadText(server.payload, ["instanceName", "InstanceName", "name", "Name", "serverName"]);
            return <article className={`mobile-server-card mobile-server-card-featured mobile-server-compact-card${serverListDrag ? " is-sorting" : ""}`} data-asset-card="" data-asset-sort-id={assetFavoriteKey(server)} key={key}>
              <div className="mobile-server-featured-main">{serverListDrag && <ListSortHandle id={assetFavoriteKey(server)} name={serverName} ids={pagedVisibleServers.map(assetFavoriteKey)} disabled={false} onStart={assetSubRowDrag.startDrag} onMove={moveAssetSubRow} />}<span className="mobile-provider-avatar" data-provider={owner?.cloud_type ?? "other"}>{<MobileProviderMark cloudType={owner?.cloud_type ?? "other"} />}</span><div className="mobile-server-featured-copy"><div className="mobile-server-featured-title"><strong title={serverName}>{serverName}</strong></div><p className="mobile-server-featured-meta"><span>{owner ? `${cloudProvider(owner.cloud_type).label} · ${owner.account_name}` : "未知账号"} · {server.region_id || "地域未知"}</span></p></div><span className={`${serverStatusClass(server.payload)} mobile-server-status-pill`}><i aria-hidden="true" />{statusInfo.label}</span></div>
              <details className="mobile-server-options">
                <summary className="mobile-server-status-strip">
                  <span className="mobile-server-status-metrics">
                    {summary.ip && (
                      <span className="mobile-server-status-item mobile-server-status-item-ip">
                        <em>IP</em>
                        <span className="mobile-server-status-ip-group">
                          <strong>{summary.ip}</strong>
                          <span className="mobile-server-status-ip-location" onClick={(event) => { event.preventDefault(); event.stopPropagation(); }}>
                            <IpLocation ip={summary.ip} />
                          </span>
                        </span>
                      </span>
                    )}
                    <span className="mobile-server-status-spec-row">
                      {summary.spec ? (
                        <span className="mobile-server-status-item"><em>配置</em><strong>{summary.spec}</strong></span>
                      ) : !summary.ip && !summary.expiry ? (
                        <span className="mobile-server-status-item"><em>{lightServer ? "轻量服务器" : "云服务器"}</em></span>
                      ) : <span />}
                      <span className="mobile-server-toggle-pill"><span>详情与操作</span><ChevronDown size={13} className="mobile-server-toggle-chevron" aria-hidden="true" /></span>
                    </span>
                    {summary.expiry && <span className="mobile-server-status-item mobile-server-status-item-expiry"><em>到期</em><span className="mobile-server-expiry-value"><strong>{summary.expiry}</strong>{summary.expiryRemaining && <span className="mobile-server-expiry-remaining">（{summary.expiryRemaining}）</span>}</span></span>}
                  </span>
                </summary>
                <div className="mobile-server-options-body">
                  <div className="mobile-server-metadata"><span>{payloadText(server.payload, ["instanceId", "InstanceId", "id", "Id"])} · {lightServer ? "轻量服务器" : "云服务器"} · 缓存于 {fetchedAtLabel(server.fetched_at)}</span></div>
                  <MobileServerDetails server={server} cloudType={owner?.cloud_type} />
                  {owner && <div className="mobile-server-actions mobile-server-cloud-actions">
                    <button type="button" onClick={() => { const linkedHost = managedHosts.find(host => host.source_account_id === server.account_id && host.source_asset_key === server.asset_key); if (linkedHost) void connectManagedHost(linkedHost); else { setTab("ssh"); setNotice("没有找到已关联此服务器的 SSH 主机；可在 SSH 终端添加并保存连接信息后使用一键登录。"); } }}><Terminal size={14} />SSH 登录</button>
                    {canSecurity && <button type="button" onClick={() => setServerSecurityTarget(server)}><ShieldCheck size={14} />{lightServer ? "防火墙" : "安全组"}</button>}
                    {canPower && power === "stopped" && <button type="button" disabled={powerUnavailable} onClick={() => setServerActionConfirmation({ server, action: "start" })}><Power size={14} />启动</button>}
                    {canPower && power === "running" && <><button type="button" disabled={powerUnavailable} onClick={() => setServerActionConfirmation({ server, action: "reboot", forceStop: false })}><RotateCw size={14} />重启</button>{canForceReboot && <button type="button" disabled={powerUnavailable} onClick={() => setServerActionConfirmation({ server, action: "reboot", forceStop: true })}><RotateCw size={14} />强制重启</button>}<button type="button" disabled={powerUnavailable} onClick={() => setServerActionConfirmation({ server, action: "stop" })}><Power size={14} />关机</button></>}
                    <button type="button" disabled={loading} onClick={() => void refreshServers(undefined, true)}><RefreshCw size={14} />刷新状态</button>
                    <button type="button" title="API 操作记录" aria-label="查看 API 操作记录" onClick={() => setServerLogsTarget(server)}><FileText size={14} />API记录</button>
                    {canPower && power === "pending" && !statusInfo.isInactive && <span role="status">状态待确认，请刷新</span>}
                    {busy && <span role="status">提交中…</span>}
                  </div>}
                </div>
              </details>
            </article>;
          })}</div>}{visibleServers.length > 0 && <PaginationBar className="store-pagination" page={safeServerPage} pageSize={resourceListPageSize} total={visibleServers.length} onPageChange={setResourceListPage} onPageSizeChange={(size) => { setResourceListPageSize(size); setResourceListPage(1); }} />}
        </> : tab === "domains" ? <>
          {!selectedDomain && <>
            <div className="mobile-page-title mobile-servers-header">
              <div className="mobile-accounts-heading">
                <h1>域名与 DNS</h1>
                <span className="mobile-accounts-meta" aria-label="域名概览">{filteredDomains.length} 个 · {new Set(filteredDomains.map((domain) => domain.account_id)).size} 个账号</span>
              </div>
              {cloudPullControl}
            </div>
            {resourceSyncTerminalPanel}
            {accounts.length > 0 && <button type="button" className={`mobile-list-filter-toggle${domainSearch.trim() || assetAccountFilterIds !== null ? " has-active-filter" : ""}`} aria-expanded={domainToolsOpen} aria-controls="mobile-domain-list-tools" onClick={() => setDomainToolsOpen(open => !open)}><Filter size={15} aria-hidden="true" /><span>筛选与排序 · {domainSearch.trim() || "全部域名"}{assetAccountFilterIds !== null ? ` · 已选 ${assetAccountFilterIds.length} 个账号` : " · 全部账号"} · {domainListDrag ? "拖拽排序中" : domainListCustom ? "自定义排序" : `名称${domainSortAscending ? "升序" : "倒序"}`}</span><ChevronDown size={15} aria-hidden="true" /></button>}
            {accounts.length > 0 && domainToolsOpen && <div id="mobile-domain-list-tools" className="mobile-list-filter-panel"><div className="mobile-domain-tools"><label className="mobile-account-search"><Search size={18} aria-hidden="true" /><input aria-label="搜索域名、账号或备注" value={domainSearch} onChange={(event) => setDomainSearch(event.currentTarget.value)} placeholder="搜索域名 / 账号名 / 备注…" /></label><MobileSearchableMultiFilter id="mobile-domains-account-filter" label="账号" options={accountFilterOptions(domains)} selectedIds={assetAccountFilterIds?.map(String) ?? null} onChange={(ids) => setAssetAccountFilterIds(ids?.map(Number) ?? null)} searchPlaceholder="搜索服务商 / 账号名称" /></div><div className="mobile-sort-chip-row" role="group" aria-label="域名排序方式"><button type="button" className="mobile-account-sort" aria-pressed={!domainListCustom} disabled={domainListDrag} onClick={() => { setAssetSubListCustom((current) => ({ ...current, domains: false })); setDomainSortAscending((ascending) => !ascending); }}><ArrowUpDown size={16} />{domainSortAscending ? "按名称" : "名称倒序"}</button><button type="button" className="mobile-account-sort" aria-pressed={domainListCustom} disabled={domainListDrag || !assetCardOrder.length} title={assetCardOrder.length ? "按拖拽排序显示" : "还没有自定义顺序，先使用拖拽排序"} onClick={() => setAssetSubListCustom((current) => ({ ...current, domains: true }))}><ArrowDownUp size={15} />自定义</button><button type="button" className="mobile-account-sort" aria-pressed={domainListDrag} onClick={() => setAssetSubListDrag((current) => ({ ...current, domains: !current.domains }))}><GripVertical size={15} />{domainListDrag ? "完成排序" : "拖拽排序"}</button></div></div>}
            <div className="mobile-domain-list-heading"><h2>域名与 DNS 列表 <span>{filteredDomains.length}</span></h2>{(domainSearch.trim() || assetAccountFilterIds !== null) && <div className="mobile-resource-heading-actions"><button type="button" className="mobile-resource-clear" onClick={() => { setDomainSearch(""); setAssetAccountFilterIds(null); }}><X size={13} aria-hidden="true" /><span>清除筛选</span></button></div>}</div>
            {accounts.length > 0 && unknownDomains.length > 0 && <button type="button" className="mobile-clean-unknown" disabled={loading || syncing || cleaningUnknownResource !== null} onClick={() => void removeUnknownRecords("domains", "域名", domains, (domain) => accountForAsset(domain) === null, (domain) => `${domain.account_id}:${domain.resource_type}:${domain.asset_key}`, resourcesClient.removeLocal, setDomains)}>{cleaningUnknownResource === "domains" ? "正在移除…" : `移除未知账号域名（${unknownDomains.length}）`}</button>}
          </>}
          {accounts.length === 0 ? <div className="mobile-empty"><Globe2 size={30} /><strong>先添加云账号</strong><button type="button" className="mobile-primary" onClick={() => setTab("accounts")}>查看账号</button></div> : selectedDomain ? <>
            <div className="mobile-domain-heading"><div><h2 className="mobile-domain-name">{payloadText(selectedDomain.payload, ["DomainName", "domain", "domainName", "name"])}</h2><small>{selectedDomainAccount?.account_name ?? "未知账号"}</small></div>{selectedDomainAccount?.cloud_type === "aliyun" && <button className="mobile-primary" type="button" onClick={() => openDnsEditor(null)}><Plus size={16} />新增记录</button>}</div>
            {loading && dnsRecords.length === 0 ? <div className="mobile-empty">正在读取 DNS 记录…</div> : dnsRecords.length === 0 ? <div className="mobile-empty"><strong>暂无 DNS 记录</strong></div> : <div className="mobile-domain-list mobile-dns-record-list">{dnsRecords.map((row, index) => { const enabled = String(row.Status ?? "").toUpperCase() === "ENABLE"; const statusText = String(row.Status ?? "未知"); return <article className="mobile-domain-card mobile-dns-record-card" key={String(row.RecordId ?? index)}><div className="mobile-dns-record-top"><div className="mobile-server-heading"><span className="mobile-domain-type">{String(row.Type ?? "DNS")}</span><strong>{String(row.RR ?? "@")}</strong></div><div className="mobile-dns-record-badges"><span>TTL {String(row.TTL ?? "—")}</span><span className={`mobile-dns-record-status${enabled ? " is-enabled" : ""}`}>{statusText}</span></div></div><p className="mobile-dns-record-value">{String(row.Value ?? "—")}</p>{selectedDomainAccount?.cloud_type === "aliyun" && <div className="mobile-server-actions"><button type="button" onClick={() => openDnsEditor(row)}>编辑</button><button type="button" onClick={() => void changeDnsRecord(row, "toggle")}>{enabled ? "暂停" : "启用"}</button><button type="button" className="is-danger" aria-label={`删除 ${String(row.RR ?? "")} 记录`} onClick={() => void changeDnsRecord(row, "delete")}><Trash2 size={13} />删除</button></div>}</article>; })}</div>}
          </> : loading && domains.length === 0 ? <div className="mobile-empty" role="status"><Activity className="mobile-spin" /><strong>正在读取本机域名缓存</strong></div> : filteredDomains.length === 0 ? <div className="mobile-empty"><Globe2 size={30} /><strong>{domainSearch || assetAccountFilterIds !== null ? "没有匹配的域名" : domains.length ? "该账号下暂无缓存的域名" : "暂无缓存的域名"}</strong><span>{domainSearch || assetAccountFilterIds !== null ? "试试其他关键词或清除筛选条件。" : "点击“拉取云端”汇总已接入账号的域名。"}</span>{(domainSearch || assetAccountFilterIds !== null) && <button className="mobile-primary" type="button" onClick={() => { setDomainSearch(""); setAssetAccountFilterIds(null); }}>清除筛选</button>}</div> : <div className={`mobile-domain-list mobile-domain-resource-list mobile-asset-sub-list${domainListDrag ? " is-sorting" : ""}`}>{pagedDomains.map((domain) => {
            const expiryRaw = domain.payload.ExpirationDate ?? domain.payload.ExpirationDateLong ?? domain.payload.ExpireDate ?? domain.payload.ExpiredTime ?? domain.payload.ExpirationTime ?? domain.payload.EndTime ?? domain.payload.expirationDate ?? domain.payload.expireDate;
            const expiryFull = expiryRaw !== undefined && expiryRaw !== null && String(expiryRaw).trim() !== "" ? formatAssetDate(expiryRaw) : "";
            const expiryLabel = expiryFull ? expiryFull.replace(/\s+00:00(?::00)?$/, "") : null;
            const expiryRemaining = expiryLabel ? formatExpiryRemaining(expiryRaw) : null;
            return renderStructuredResourceCard({ asset: domain, ids: pagedDomains.map(assetFavoriteKey), sorting: domainListDrag, title: payloadText(domain.payload, ["DomainName", "domain", "domainName", "name"]), spec1Label: "所属账号", spec2Label: "解析记录", spec2Value: domainRecordCountLabel(domain.payload).replace(/^解析记录[：\s]*/, ""), expiryLabel, expiryRemaining, ctaLabel: "管理解析", onOpen: () => void loadDns(domain) });
          })}</div>}{!selectedDomain && filteredDomains.length > 0 && <PaginationBar className="store-pagination" page={safeDomainPage} pageSize={resourceListPageSize} total={filteredDomains.length} onPageChange={setResourceListPage} onPageSizeChange={(size) => { setResourceListPageSize(size); setResourceListPage(1); }} />}
        </> : tab === "storage" ? <>
          {!selectedBucket && resourcePageOverview}
          {!selectedBucket && resourceSyncTerminalPanel}
          {accounts.length > 0 && unknownBuckets.length > 0 && <button type="button" className="mobile-clean-unknown" disabled={loading || syncing || cleaningUnknownResource !== null} onClick={() => void removeUnknownRecords("storage", "存储桶", buckets, (bucket) => accountForAsset(bucket) === null, (bucket) => `${bucket.account_id}:${bucket.resource_type}:${bucket.asset_key}`, resourcesClient.removeLocal, setBuckets)}>{cleaningUnknownResource === "storage" ? "正在移除…" : `移除未知账号存储桶（${unknownBuckets.length}）`}</button>}
          {accounts.length === 0 ? <div className="mobile-empty"><Folder size={30} /><strong>先添加云账号</strong></div> : selectedBucket ? <>
            <h2 className="mobile-domain-name">{payloadText(selectedBucket.payload, ["Name", "Bucket", "name"])}</h2><small className="mobile-object-account">{selectedBucketAccount?.account_name ?? "未知账号"}</small>
            {objectPrefix && <p className="mobile-object-prefix">/{objectPrefix}</p>}
            {objectListing && <div className="mobile-domain-list">{objectListing.prefixes.map((prefix) => <button type="button" className="mobile-object-row" key={prefix} onClick={() => void browseBucket(selectedBucket, prefix)}><Folder size={19} /><span>{prefix.slice(objectPrefix.length)}</span><b>›</b></button>)}{objectListing.objects.map((object) => <article className="mobile-object-row" key={object.Key}><File size={18} /><span><strong>{object.Key.slice(objectPrefix.length)}</strong><small>{Number(object.Size).toLocaleString()} bytes · {object.LastModified ? new Date(object.LastModified).toLocaleDateString() : ""}</small></span></article>)}</div>}
            {objectListing?.isTruncated && <button className="mobile-primary mobile-load-more" type="button" disabled={loading} onClick={() => void browseBucket(selectedBucket, objectPrefix, objectListing.nextMarker)}>{loading ? "加载中…" : "加载更多"}</button>}
          </> : filteredBuckets.length === 0 && !loading ? <div className="mobile-empty"><Folder size={30} /><strong>{buckets.length ? "该账号下暂无缓存的存储桶" : "暂无缓存的存储桶"}</strong><span>点击“拉取云端”汇总已接入账号的存储桶。</span></div> : <div className={`mobile-domain-list mobile-asset-sub-list${storageListDrag ? " is-sorting" : ""}`}>{pagedBuckets.map((bucket) => renderStructuredResourceCard({ asset: bucket, ids: pagedBuckets.map(assetFavoriteKey), sorting: storageListDrag, title: payloadText(bucket.payload, ["Name", "Bucket", "name"]), spec1Label: "所属账号", spec2Label: "存储地域", spec2Value: payloadText(bucket.payload, ["Location", "location", "Region"]), ctaLabel: "浏览文件", onOpen: () => void browseBucket(bucket) }))}</div>}{!selectedBucket && filteredBuckets.length > 0 && <PaginationBar className="store-pagination" page={safeResourceListPage(filteredBuckets.length)} pageSize={resourceListPageSize} total={filteredBuckets.length} onPageChange={setResourceListPage} onPageSizeChange={(size) => { setResourceListPageSize(size); setResourceListPage(1); }} />}

        </> : tab === "databases" ? <>
          {!selectedDatabase && resourcePageOverview}
          {!selectedDatabase && resourceSyncTerminalPanel}
          {accounts.length > 0 && unknownDatabases.length > 0 && <button type="button" className="mobile-clean-unknown" disabled={loading || syncing || cleaningUnknownResource !== null} onClick={() => void removeUnknownRecords("databases", "数据库实例", databaseAssets, (instance) => accountForAsset(instance) === null, (instance) => `${instance.account_id}:${instance.resource_type}:${instance.asset_key}`, resourcesClient.removeLocal, setDatabaseAssets)}>{cleaningUnknownResource === "databases" ? "正在移除…" : `移除未知账号数据库实例（${unknownDatabases.length}）`}</button>}
          {accounts.length === 0 ? <div className="mobile-empty"><Database size={30} /><strong>先添加云账号</strong></div> : selectedDatabase ? <>
            <h2 className="mobile-domain-name">{payloadText(selectedDatabase.payload, ["DBInstanceDescription", "DBInstanceId", "InstanceName", "name"])}</h2><small>{selectedDatabaseAccount?.account_name ?? "未知账号"}</small>
            {loading && databaseDetails.length === 0 ? <div className="mobile-empty">正在读取数据库…</div> : databaseDetails.length === 0 ? <div className="mobile-empty"><strong>没有返回数据库清单</strong><span>当前云账号或实例可能不支持此查询。</span></div> : <div className="mobile-domain-list">{databaseDetails.map((item, index) => <article className="mobile-domain-card" key={String(item.DBName ?? item.AccountName ?? index)}><div className="mobile-server-heading"><Database size={17} /><strong>{String(item.DBName ?? item.AccountName ?? item.Name ?? "数据库")}</strong></div><p>{String(item.CharacterSetName ?? item.AccountDescription ?? item.Description ?? "")}</p><div className="mobile-server-meta"><span>{String(item.DBStatus ?? item.AccountStatus ?? "")}</span><span>{String(item.DBInstanceId ?? "")}</span></div></article>)}</div>}
          </> : filteredDatabaseAssets.length === 0 && !loading ? <div className="mobile-empty"><Database size={30} /><strong>{databaseAssets.length ? "该账号下暂无缓存的数据库实例" : "暂无缓存的数据库实例"}</strong><span>点击“拉取云端”汇总已接入账号的实例。</span></div> : <div className={`mobile-domain-list mobile-asset-sub-list${databaseListDrag ? " is-sorting" : ""}`}>{pagedDatabaseAssets.map((instance) => { const rawStatus = payloadText(instance.payload, ["DBInstanceStatus", "InstanceStatus", "status"]); const tone = assetStatusTone(rawStatus); const label = tone === "running" ? "运行中" : tone === "stopped" ? "已停止" : rawStatus; return renderStructuredResourceCard({ asset: instance, ids: pagedDatabaseAssets.map(assetFavoriteKey), sorting: databaseListDrag, title: payloadText(instance.payload, ["DBInstanceDescription", "DBInstanceId", "InstanceName", "name"]), spec1Label: "所属账号", spec2Label: "所在地域", spec2Value: instance.region_id, ctaLabel: "查看库与账号", statusLabel: label === "—" ? undefined : label, statusTone: tone, onOpen: () => void loadDatabaseDetails(instance) }); })}</div>}{!selectedDatabase && filteredDatabaseAssets.length > 0 && <PaginationBar className="store-pagination" page={safeResourceListPage(filteredDatabaseAssets.length)} pageSize={resourceListPageSize} total={filteredDatabaseAssets.length} onPageChange={setResourceListPage} onPageSizeChange={(size) => { setResourceListPageSize(size); setResourceListPage(1); }} />}

        </> : tab === "redis" ? <>
          {!selectedRedis && resourcePageOverview}
          {!selectedRedis && resourceSyncTerminalPanel}
          {accounts.length > 0 && unknownRedisInstances.length > 0 && <button type="button" className="mobile-clean-unknown" disabled={loading || syncing || cleaningUnknownResource !== null} onClick={() => void removeUnknownRecords("redis", "Redis 实例", redisAssets, (instance) => accountForAsset(instance) === null, (instance) => `${instance.account_id}:${instance.resource_type}:${instance.asset_key}`, resourcesClient.removeLocal, setRedisAssets)}>{cleaningUnknownResource === "redis" ? "正在移除…" : `移除未知账号 Redis 实例（${unknownRedisInstances.length}）`}</button>}
          {accounts.length === 0 ? <div className="mobile-empty"><Database size={30} /><strong>先添加云账号</strong></div> : selectedRedis ? <>
            <h2 className="mobile-domain-name">{payloadText(selectedRedis.payload, ["InstanceName", "InstanceId", "instanceId", "Id"])}</h2><small>{selectedRedisAccount?.account_name ?? "未知账号"}</small>
            {loading && redisAccounts.length === 0 ? <div className="mobile-empty">正在读取 Redis 账号…</div> : redisAccounts.length === 0 ? <div className="mobile-empty"><strong>没有返回账号信息</strong><span>实例可能没有自定义账号，或当前凭据缺少读取权限。</span></div> : <div className="mobile-domain-list">{redisAccounts.map((item, index) => <article className="mobile-domain-card" key={String(item.AccountName ?? index)}><div className="mobile-server-heading"><Database size={17} /><strong>{String(item.AccountName ?? "默认账号")}</strong></div><div className="mobile-server-meta"><span>{String(item.AccountType ?? "")}</span><span>{String(item.AccountStatus ?? "")}</span></div>{typeof item.AccountDescription === "string" && item.AccountDescription && <p>{item.AccountDescription}</p>}</article>)}</div>}
          </> : filteredRedisAssets.length === 0 && !loading ? <div className="mobile-empty"><Database size={30} /><strong>{redisAssets.length ? "该账号下暂无缓存的 Redis 实例" : "暂无缓存的 Redis 实例"}</strong><span>点击“拉取云端”汇总已接入账号的实例。</span></div> : <div className={`mobile-domain-list mobile-asset-sub-list${redisListDrag ? " is-sorting" : ""}`}>{pagedRedisAssets.map((instance) => { const rawStatus = payloadText(instance.payload, ["InstanceStatus", "Status", "status"]); const tone = assetStatusTone(rawStatus); const label = rawStatus.toLowerCase() === "normal" || tone === "running" ? "运行中" : tone === "stopped" ? "已停止" : rawStatus; return renderStructuredResourceCard({ asset: instance, ids: pagedRedisAssets.map(assetFavoriteKey), sorting: redisListDrag, title: payloadText(instance.payload, ["InstanceName", "InstanceId", "instanceId", "Id"]), spec1Label: "所属账号", spec2Label: "所在地域", spec2Value: instance.region_id, ctaLabel: "查看实例账号", statusLabel: label === "—" ? undefined : label, statusTone: rawStatus.toLowerCase() === "normal" ? "running" : tone, onOpen: () => void loadRedisAccounts(instance) }); })}</div>}{!selectedRedis && filteredRedisAssets.length > 0 && <PaginationBar className="store-pagination" page={safeResourceListPage(filteredRedisAssets.length)} pageSize={resourceListPageSize} total={filteredRedisAssets.length} onPageChange={setResourceListPage} onPageSizeChange={(size) => { setResourceListPageSize(size); setResourceListPage(1); }} />}

        </> : tab === "certificates" ? <>
          <MobileCertificates items={certificates} loading={loading} onSync={() => setTab("sync")} onRequest={() => setShowCertificateRequest(true)} />

        </> : tab === "ssh" ? <>
          {!sshSessionId && resourcePageOverview}
          {!sshSessionId && hostBulkProbeProgress && <p className="mobile-bulk-sync-status" role="status" aria-live="polite"><RefreshCw size={14} className="mobile-spin" aria-hidden="true" />正在批量检查主机 {hostBulkProbeProgress.done + 1}/{hostBulkProbeProgress.total} · {hostBulkProbeProgress.current}（在线 {hostBulkProbeProgress.online} / 离线 {hostBulkProbeProgress.offline}）</p>}
          {sshSessionId ? <MobileSshTerminal sessionId={sshSessionId} host={sshHost} previewMode={sshSessionId.startsWith("preview:")} onDisconnect={disconnectManagedHost} onError={(message) => setNotice(message)} /> : loading && filteredHosts.length === 0 ? <div className="mobile-empty">正在读取托管主机…</div> : filteredHosts.length === 0 ? <div className="mobile-empty"><Terminal size={30} /><strong>{resourceSearch.ssh ? "没有匹配的主机" : "暂无托管主机"}</strong><span>可以直接在手机上添加 SSH 主机并将凭据加密保存在本机。</span><button type="button" className="mobile-primary" onClick={() => openSshHostForm()}><Plus size={17} />添加 SSH 主机</button></div> : <><div className={`mobile-ssh-host-list${hostDragMode ? " is-sorting" : ""}`}>{pagedHosts.map((host) => {
            const source = accounts.find((account) => account.id === host.source_account_id);
            const provider = source?.cloud_type || matchCloudTypeFromText(`${host.name} ${host.remark ?? ""}`);
            const statusClass = host.status === "online" ? "online" : host.status === "offline" ? "offline" : "unknown";
            const statusLabel = host.status === "online" ? "在线" : host.status === "offline" ? "离线" : "未检查";
            const hostProbing = probingHostIds.has(host.id);
            const hasCreds = Boolean(host.password_saved || host.private_key_saved);
            const canProbe = host.platform !== "windows" && hasCreds;
            const hostProxyBadge = host.platform !== "windows" ? resolveAccountProxyBadge({ proxy_id: host.proxy_id }, proxyPool) : null;
            const hostIpParts = host.host.trim().split(".");
            const hostIp = hostIpParts.length === 4 && hostIpParts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255) ? host.host.trim() : "";
            return <article className={`mobile-domain-card mobile-panel-card mobile-panel-compact-card mobile-ssh-host-row mobile-ssh-host-card mobile-ssh-compact-card${hostDragMode ? " is-sorting" : ""}`} data-host-card="" data-host-sort-id={String(host.id)} key={host.id}>
              <div className="mobile-panel-card-heading">
                <div className="mobile-panel-title-row">
                  {hostDragMode && <ListSortHandle id={String(host.id)} name={host.name} ids={pagedHosts.map((item) => String(item.id))} disabled={false} onStart={hostCardDrag.startDrag} onMove={moveHostCard} />}
                  <div className="mobile-server-heading">
                    {provider ? <span className="mobile-provider-avatar mobile-panel-cloud" data-provider={provider} title={`云厂商：${cloudProvider(provider).label}`}><MobileProviderMark cloudType={provider} /></span> : <span className={`mobile-ssh-host-icon is-${host.platform === "windows" ? "windows" : "linux"}`} title={host.platform === "windows" ? "Windows" : "Linux"} aria-label={host.platform === "windows" ? "Windows 主机" : "Linux 主机"}>{host.platform === "windows" ? <Monitor size={15} aria-hidden="true" /> : <Terminal size={15} aria-hidden="true" />}</span>}
                    <strong title={host.name}>{host.name}</strong>
                  </div>
                </div>
                <div className="mobile-panel-sub-row">
                  <div className="mobile-panel-badges">
                    <span className={`mobile-panel-status ${statusClass}`} title={host.status === "online" && host.last_latency_ms != null ? `最近检测延迟 ${host.last_latency_ms} ms` : host.last_error || undefined}>{statusLabel}</span>
                    <span className="mobile-panel-edition is-free">{host.platform === "windows" ? "Windows · RDP" : "Linux · SSH"}</span>
                    {host.group_name && <span className="mobile-panel-group-text">{host.group_name}</span>}
                    <small className="mobile-panel-key-text"><ShieldCheck size={12} aria-hidden="true" />{hasCreds ? "凭据已加密" : "未配置凭据"}</small>
                    {hostProxyBadge && <span className={`mobile-account-proxy-inline is-proxy-${hostProxyBadge.tone}`} title={hostProxyBadge.title}><Globe2 size={11} aria-hidden="true" /><span>{hostProxyBadge.label}</span></span>}
                  </div>
                </div>
              </div>
              <div className="mobile-panel-identity">
                <p className="mobile-panel-url" title={`${host.username}@${host.host}:${host.port}`}>{host.username}@{host.host}:{host.port}</p>
                {hostIp && <IpLocation ip={hostIp} />}
              </div>
              <div className={`mobile-panel-actions mobile-ssh-compact-actions${host.platform === "windows" ? " is-windows" : ""}`}>
                <button type="button" className="primary" aria-label={`连接终端 ${host.name}`} title={host.platform === "windows" ? "Windows RDP 手机端暂不支持" : undefined} disabled={connectingHostIds.has(host.id) || host.platform === "windows" || !hasCreds} onClick={() => void connectManagedHost(host)}><Terminal size={15} aria-hidden="true" /><span>{connectingHostIds.has(host.id) ? "校验中…" : host.platform === "windows" ? "暂不支持" : "连接"}</span></button>
                {host.platform !== "windows" && <button type="button" aria-label={`检查主机 ${host.name} 连通性`} title={canProbe ? "检查 SSH 连通性与状态" : "请先保存 SSH 凭据"} disabled={hostProbing || hostBulkProbing || connectingHostIds.has(host.id) || !canProbe} onClick={() => void probeManagedHost(host)}><RefreshCw size={14} className={hostProbing ? "mobile-spin" : ""} aria-hidden="true" /><span>{hostProbing ? "检查中" : "检查"}</span></button>}
                <button type="button" aria-label={`编辑主机 ${host.name}`} title="编辑主机" onClick={() => openSshHostForm(host)}><Pencil size={14} aria-hidden="true" /><span>编辑</span></button>
              </div>
            </article>;
          })}</div><PaginationBar className="store-pagination" page={safeSshListPage} pageSize={sshListPageSize} total={filteredHosts.length} onPageChange={setSshListPage} onPageSizeChange={(size) => { setSshListPageSize(size); setSshListPage(1); }} /></>}

        </> : tab === "panels" ? <>
          {resourcePageOverview}
          <div className="mobile-panel-refresh-control">
            <div><strong>自动刷新监控</strong><small>{panelAutoRefresh.seconds === 0 ? "已关闭 · 打开页面先读缓存" : panelAutoRefresh.busy ? "正在更新…" : panelAutoRefresh.failed ? "部分更新失败，将自动重试" : runningInTauri ? "前台定时更新，后台暂停" : "网页预览仅定时读取本机缓存"}</small></div>
            <select aria-label="自动刷新监控间隔" value={panelAutoRefresh.seconds} onChange={(event) => panelAutoRefresh.setSeconds(Number(event.target.value))}>{panelRefreshIntervals.map((seconds) => <option key={seconds} value={seconds}>{seconds === 0 ? "关闭" : `${seconds} 秒`}</option>)}</select>
          </div>
          {panelLoading && filteredPanels.length === 0 ? <div className="mobile-empty">正在读取面板配置…</div> : filteredPanels.length === 0 ? <div className="mobile-empty"><Monitor size={28} /><strong>{resourceSearch.panels ? "没有匹配的面板" : "暂无已配置的面板"}</strong><span>可直接在手机添加面板，也可以导入电脑中的加密配置。</span><button type="button" className="mobile-primary" onClick={addPanel}>添加运维面板</button><button type="button" className="mobile-domain-back" onClick={() => setTab("sync")}>导入电脑配置</button></div> : <><div className={`mobile-domain-list mobile-panel-list${panelDragMode ? " is-sorting" : ""}`}>{pagedPanels.map((panel) => { const cloudType = panelCloudType(panel, accounts); const panelIp = mobilePanelIp(panel.panel_url); const panelEdition = panelEditionInfo(panel.summary); const panelProxyBadge = resolveAccountProxyBadge({ proxy_id: panel.proxy_id }, proxyPool); const serverPool = servers.length ? servers : mobileAssetRows; const linkedServer = (panel.source_account_id && panel.source_asset_key ? serverPool.find((asset) => asset.account_id === panel.source_account_id && asset.asset_key === panel.source_asset_key && (asset.resource_type === "ecs" || asset.resource_type === "swas")) : undefined) ?? (panelIp ? matchCloudServersByIps([panelIp], accounts, serverPool)[0]?.asset : undefined) ?? null; return <article className="mobile-domain-card mobile-panel-card mobile-panel-compact-card" data-panel-card="" data-panel-sort-id={String(panel.id)} key={panel.id}>
  <div className="mobile-panel-card-heading">
    <div className="mobile-panel-title-row">
      {panelDragMode && <ListSortHandle id={String(panel.id)} name={panel.name} ids={pagedPanels.map((item) => String(item.id))} disabled={false} onStart={panelCardDrag.startDrag} onMove={movePanelCard} />}
      <div className="mobile-server-heading">{cloudType && <span className="mobile-provider-avatar mobile-panel-cloud" data-provider={cloudType} title={`云厂商：${cloudProvider(cloudType).label}`}>{<MobileProviderMark cloudType={cloudType} />}</span>}<Monitor size={17} /><strong title={panel.name}>{panel.name}</strong></div>
    </div>
    <div className="mobile-panel-sub-row">
      <div className="mobile-panel-badges">
        <span className={`mobile-panel-status ${panel.status === "online" ? "online" : panel.status === "offline" ? "offline" : "unknown"}`}>{panel.status === "online" ? "在线" : panel.status === "offline" ? "离线" : "未检查"}</span>
        {panelEdition && <span className={`mobile-panel-edition is-${panelEdition.tone}`}>{panelEdition.label}</span>}
        <span className="mobile-panel-group-text">{panel.group_name || "未分组"}</span>
        <small className="mobile-panel-key-text"><ShieldCheck size={12} aria-hidden="true" />{panel.api_key_saved ? "密钥已加密" : "缺少 API 密钥"}</small>
        {panelProxyBadge && <span className={`mobile-account-proxy-inline is-proxy-${panelProxyBadge.tone}`} title={panelProxyBadge.title}><Globe2 size={11} aria-hidden="true" /><span>{panelProxyBadge.label}</span></span>}
      </div>
      <div className="mobile-panel-card-controls">
        <button type="button" className="mobile-panel-status-refresh" aria-label={`刷新面板 ${panel.name} 状态`} title="刷新状态" disabled={panelActionIds.has(panel.id)} onClick={() => void refreshPanelStatus(panel)}><RefreshCw size={15} className={panelActionIds.has(panel.id) ? "mobile-spin" : ""} /></button>
        <MoreMenu triggerClassName="mobile-panel-settings" triggerIcon={<Settings size={15} />} triggerTitle="配置选项" triggerAriaLabel={`配置 ${panel.name}`} items={[
          { id: "panel", label: "面板配置", icon: <Monitor size={15} />, onSelect: () => editPanel(panel) },
          { id: "terminal", label: "终端配置", icon: <Terminal size={15} />, onSelect: () => configurePanelTerminal(panel) },
          { id: "detached", label: "独立窗口", icon: <ExternalLink size={15} />, onSelect: () => setNotice("独立窗口仅适用于桌面端；手机可使用 SSH 连接。") },
        ]} />
      </div>
    </div>
  </div>
  <div className="mobile-panel-identity">
    <p className="mobile-panel-url" title={panel.panel_url}>{panel.panel_url}</p>
    {panelIp && <IpLocation ip={panelIp} />}
  </div>
  <details className="mobile-server-options mobile-panel-metrics-disclosure">
    <summary><span>监控详情</span><ChevronDown size={13} className="mobile-panel-metrics-chevron" aria-hidden="true" /></summary>
    <div className="mobile-panel-metrics-body"><MobilePanelMetrics panel={panel} /></div>
  </details>
  <div className="mobile-panel-actions">
    <button type="button" className="primary" aria-label={`打开面板 ${panel.name}`} title="在浏览器中打开面板" disabled={panelOpeningIds.has(panel.id) || !panel.api_key_saved || panel.status === "offline"} onClick={() => void openPanel(panel)}><Globe2 size={15} /><span>{panelOpeningIds.has(panel.id) ? "打开中" : "面板"}</span></button>
    <button type="button" aria-label={`通过 SSH 连接 ${panel.name}`} title="SSH 终端" onClick={() => connectPanelTerminal(panel)}><Terminal size={15} /><span>SSH</span></button>
    <button type="button" className={`panel-reboot-button${linkedServer ? "" : " is-unlinked"}`} aria-label={`重启关联服务器 ${panel.name}`} title={linkedServer ? "重启关联服务器" : "未关联云服务器，无法重启"} disabled={activeAction !== null} onClick={() => { if (linkedServer) setServerActionConfirmation({ server: linkedServer, action: "reboot", forceStop: false }); else setNotice("该面板未匹配到已接入的云服务器（请先添加对应云账号并同步服务器资产），无法远程重启。"); }}><RefreshCw size={15} /><span>重启</span></button>
    <button type="button" className="danger" aria-label={`删除面板 ${panel.name}`} title="删除面板" disabled={panelActionIds.has(panel.id)} onClick={() => void removePanel(panel)}><Trash2 size={15} aria-hidden="true" /><span>删除</span></button>
  </div>
</article>; })}</div><PaginationBar className="store-pagination" page={safePanelListPage} pageSize={panelListPageSize} total={filteredPanels.length} onPageChange={setPanelListPage} onPageSizeChange={(size) => { setPanelListPageSize(size); setPanelListPage(1); }} /></>}

        </> : tab === "sync" ? <>
          <div className="mobile-page-title"><div><p>系统设置</p><h1 id="sync-transfer-title">数据导入与迁移</h1></div></div>
          <MobileDataMigrationPage onNavigate={setTab} />
        </> : tab === "syncReceive" || tab === "syncBackup" || tab === "syncCloud" ? <>
          <div className="mobile-page-title"><div><p>数据导入与迁移</p><h1>{settingsPageTitle[tab]}</h1></div></div>
          <SyncTransferPanel key={tab} mode="mobile" mobilePage mobileSection={tab === "syncReceive" ? "receive" : tab === "syncBackup" ? "backup" : "cloud"} accounts={accounts} managedHosts={managedHosts} panels={panelConnections} initialPairingUrl={tab === "syncReceive" ? pendingTransferQr ?? undefined : undefined} onInitialPairingHandled={() => setPendingTransferQr(null)} onImported={() => { void refreshAccounts(); void refreshManagedHosts(); void refreshPanelConnections(); }} />
        </> : tab === "cacheCleanup" ? <>
          <div className="mobile-page-title"><div><p>系统设置</p><h1>清理缓存</h1></div></div>
          <CacheCleanupPage mobile onSummaryChange={(summary) => setMobileCacheBytes(summary.cleanableBytes)} onStatus={setNotice} />
        </> : tab === "networkSettings" ? <>
          <div className="mobile-page-title mobile-network-page-title"><div><p>系统设置</p><h1>网络设置</h1></div></div>
          <NetworkSettingsPage mobile />
        </> : tab === "appLock" ? <>
          <div className="mobile-page-title"><div><p>系统设置</p><h1>应用锁</h1></div></div>
          <MobileAppLockSettings
            onNotice={setNotice}
            onNavigate={(destination) => setTab(destination)}
            onLocked={() => {
              setAppLockLocked(true);
              void appLockClient.status().then((status) => applyAppLockStatus(status)).catch(() => {});
            }}
          />
        </> : tab === "appLockPin" ? <>
          <div className="mobile-page-title"><div><p>应用锁</p><h1>数字密码</h1></div></div>
          <MobileAppLockPinSettings onNotice={setNotice} onDone={() => setTab("appLock")} />
        </> : tab === "appLockPattern" ? <>
          <div className="mobile-page-title"><div><p>应用锁</p><h1>滑动图案</h1></div></div>
          <MobileAppLockPatternSettings onNotice={setNotice} onDone={() => setTab("appLock")} />
        </> : tab === "settings" ? <>
          <div className="mobile-page-title"><div><p>通用</p><h1>通用设置</h1></div></div>
          <div className="mobile-domain-list mobile-more-list mobile-general-settings">
            <div className="mobile-account-card mobile-startup-switch"><span className="mobile-provider-avatar"><Sparkles size={20} aria-hidden="true" /></span><span className="mobile-account-copy"><strong>启用开机动画</strong><small>下次启动时先播放动画，再进入主界面</small></span><input type="checkbox" aria-label="启用开机动画" checked={startupAnimationEnabled ?? true} disabled={startupAnimationEnabled === null} onChange={event => setStartupAnimationEnabled(event.target.checked)} /></div>
            <div className="mobile-account-card mobile-startup-switch"><span className="mobile-provider-avatar"><Vibrate size={20} aria-hidden="true" /></span><span className="mobile-account-copy"><strong>点击触感</strong><small>{isMobileHapticsSupported() ? "点击按钮与菜单时提供轻震动反馈" : "点击按钮与菜单时提供轻震动反馈（仅手机端生效）"}</small></span><input type="checkbox" aria-label="点击触感" checked={hapticsEnabled} onChange={event => { const next = event.target.checked; setHapticsEnabled(next); setMobileHapticsEnabled(next); if (next) triggerMobileHaptic("medium", true); }} /></div>
            <div className="mobile-account-card mobile-theme-card"><span className="mobile-provider-avatar"><SunMoon size={20} /></span><span className="mobile-account-copy"><strong>外观主题</strong><small>切换深色或浅色界面</small></span><div className="mobile-theme-toggle" role="radiogroup" aria-label="外观主题"><button type="button" role="radio" aria-checked={uiTheme === "dark"} className={uiTheme === "dark" ? "active" : ""} onClick={() => setUiTheme("dark")}>深色</button><button type="button" role="radio" aria-checked={uiTheme === "light"} className={uiTheme === "light" ? "active" : ""} onClick={() => setUiTheme("light")}>浅色</button></div></div>
          </div>
        </> : tab === "operationLogs" ? <>
          {resourcePageOverview}
          {operationLogsLoading && filteredOperationLogs.length === 0 ? <div className="mobile-empty">正在读取操作日志…</div> : filteredOperationLogs.length === 0 ? <div className="mobile-empty"><FileText size={30} /><strong>暂无操作日志</strong><span>获取并保存云资源后会在这里显示记录。</span></div> : <div className="mobile-domain-list">{pagedOperationLogs.map(({ asset, account }) => <article className="mobile-domain-card mobile-log-card" key={`${asset.account_id}:${asset.resource_type}:${asset.asset_key}`}><div className="mobile-server-heading"><i className="mobile-log-indicator" aria-hidden="true" /><strong>获取并保存资产</strong></div><p>{asset.asset_key}</p><div className="mobile-server-meta"><span className="mobile-log-owner"><span className="mobile-log-provider" data-provider={account.cloud_type} title={`云厂商：${cloudProvider(account.cloud_type).label}`} aria-hidden="true"><MobileProviderMark cloudType={account.cloud_type} /></span>{account.account_name} · {resourceLabels[asset.resource_type as keyof typeof resourceLabels] ?? asset.resource_type}</span><time>{new Date(asset.fetched_at).toLocaleString()}</time></div></article>)}</div>}{filteredOperationLogs.length > 0 && <PaginationBar className="store-pagination" page={safeResourceListPage(filteredOperationLogs.length)} pageSize={resourceListPageSize} total={filteredOperationLogs.length} onPageChange={setResourceListPage} onPageSizeChange={(size) => { setResourceListPageSize(size); setResourceListPage(1); }} />}

        </> : tab === "apiLogs" ? <>
          {resourcePageOverview}
          {apiLogsLoading && filteredApiLogs.length === 0 ? <div className="mobile-empty">正在读取 API 日志…</div> : filteredApiLogs.length === 0 ? <div className="mobile-empty"><Terminal size={30} /><strong>暂无 API 日志</strong><span>调用云资源接口后会在这里显示记录。</span></div> : <div className="mobile-domain-list">{pagedApiLogs.map((log) => { const cloudType = accounts.find((account) => account.id === log.account_id)?.cloud_type ?? matchCloudTypeFromText(log.account_name || "") ?? "other"; return <article className="mobile-domain-card mobile-log-card" key={log.id}><div className="mobile-server-heading"><i className={`mobile-log-indicator${log.status === "成功" ? "" : " is-error"}`} aria-hidden="true" /><strong>{log.action}</strong></div><p>{log.endpoint}</p><div className="mobile-server-meta"><span className="mobile-log-owner"><span className="mobile-log-provider" data-provider={cloudType} title={`云厂商：${cloudProvider(cloudType).label}`} aria-hidden="true"><MobileProviderMark cloudType={cloudType} /></span>{log.account_name || "未知账号"}</span><span className={log.status === "成功" ? "mobile-log-success" : "mobile-log-failure"}>{log.status}</span><time>{new Date(log.created_at).toLocaleString()}</time></div></article>; })}</div>}{filteredApiLogs.length > 0 && <PaginationBar className="store-pagination" page={safeResourceListPage(filteredApiLogs.length)} pageSize={resourceListPageSize} total={filteredApiLogs.length} onPageChange={setResourceListPage} onPageSizeChange={(size) => { setResourceListPageSize(size); setResourceListPage(1); }} />}

        </> : tab === "authenticator" ? <AuthenticatorPanel mobile initialOtpUri={pendingOtpUri ?? undefined} onInitialOtpUriHandled={() => setPendingOtpUri(null)} /> : tab === "flow" ? <FlowPanel mobile /> : tab === "about" ? <>
          <div className="mobile-about-layout">
            <MobileAboutHero version={packageJson.version} />
            <MobileUpdatePanel update={mobileUpdate} />
            <section className="mobile-about-links" aria-label="CloudHub 服务与下载">
              <a href="https://github.com/wlphp/cloudhub-tools/releases" target="_blank" rel="noreferrer">
                <span className="mobile-about-link-icon"><Monitor size={16} aria-hidden="true" /></span>
                <span className="mobile-about-link-label">PC 桌面版</span>
                <small className="mobile-about-link-hint">Windows · macOS</small>
                <ExternalLink size={14} className="mobile-about-link-ext" aria-hidden="true" />
              </a>
              <a href="https://yun.wlphp.com/member.html" target="_blank" rel="noreferrer">
                <span className="mobile-about-link-icon"><UserRound size={16} aria-hidden="true" /></span>
                <span className="mobile-about-link-label">会员中心</span>
                <ExternalLink size={14} className="mobile-about-link-ext" aria-hidden="true" />
              </a>
              <a href="https://yun.wlphp.com/" target="_blank" rel="noreferrer">
                <span className="mobile-about-link-icon"><Globe2 size={16} aria-hidden="true" /></span>
                <span className="mobile-about-link-label">访问官网</span>
                <ExternalLink size={14} className="mobile-about-link-ext" aria-hidden="true" />
              </a>
              <a href="https://github.com/wlphp/cloudhub-tools" target="_blank" rel="noreferrer">
                <span className="mobile-about-link-icon"><Star size={16} aria-hidden="true" /></span>
                <span className="mobile-about-link-label">给个好评 · GitHub</span>
                <ExternalLink size={14} className="mobile-about-link-ext" aria-hidden="true" />
              </a>
            </section>
          </div>
        </> : tab === "personalProfile" && member ? <MobilePersonalProfile member={member} onMember={setMember} onBack={settingsPageOpen ? returnToSettingsMenu : () => setTab("more")} onNotice={setNotice} showHeader={!settingsPageOpen} /> : tab === "member" ? <MobileMemberPage member={member} onMember={setMember} onBack={settingsPageOpen ? returnToSettingsMenu : () => setTab("more")} onNotice={setNotice} openInbox={memberInboxRequested} onInboxOpened={() => setMemberInboxRequested(false)} onUnreadCount={setMemberUnreadCount} /> : <MobileMorePage onNavigate={(destination, resourceType) => {
    if (resourceType === "ecs" || resourceType === "swas") {
      setServerKind(resourceType);
      setServerSearch("");
      setServerAccountFilterIds(null);
    } else if (resourceType === "esa") {
      setMobileAssetTypeFilter("esa");
      setMobileAssetSearch("");
      setMobileAssetAccountFilter(null);
    }
    setTab(destination);
  }} accounts={accounts} assets={mobileAssetRows} favoriteCount={mobileFavoriteKeys.length} sshCount={managedHosts.length} panelCount={panelConnections.length} />;

  const initialPageLoading =
    (tab === "home" && (loading && accounts.length === 0 || mobileAssetsLoading && !mobileAssetsReady)) ||
    ((tab === "accounts") && loading && accounts.length === 0) ||
    ((tab === "assets" || tab === "favorites") && mobileAssetsLoading && mobileAssetRows.length === 0) ||
    (tab === "servers" && loading && servers.length === 0) ||
    (tab === "domains" && loading && (selectedDomain ? dnsRecords.length === 0 : domains.length === 0)) ||
    (tab === "storage" && loading && (selectedBucket ? !objectListing : buckets.length === 0)) ||
    (tab === "databases" && loading && (selectedDatabase ? databaseDetails.length === 0 : databaseAssets.length === 0)) ||
    (tab === "redis" && loading && (selectedRedis ? redisAccounts.length === 0 : redisAssets.length === 0)) ||
    (tab === "certificates" && loading && certificates.length === 0) ||
    (tab === "ssh" && loading && !sshSessionId && managedHosts.length === 0) ||
    (tab === "panels" && panelLoading && panelConnections.length === 0) ||
    (tab === "operationLogs" && operationLogsLoading && operationLogAssets.length === 0) ||
    (tab === "apiLogs" && apiLogsLoading && apiLogs.length === 0);
  const initialSkeletonVariant = tab === "home" ? "dashboard" as const : selectedDomain || selectedBucket || selectedDatabase || selectedRedis ? "detail" as const : "list" as const;

  // 归属功能分区的应用（云效流水线/HTTPS 证书/身份验证器）跳转独立页面，未适配移动端的（Claude/Codex/内网穿透）提示去 PC 端；
  // 商店列表与首页常用软件共用该路由，避免首页捷径打开一个空白插件页。
  const openApplicationSection = (section: ApplicationSection): boolean => {
    const destination: Partial<Record<ApplicationSection, MobileFeatureDestination>> = { flow: "flow", certificates: "certificates", authenticator: "authenticator" };
    if (destination[section]) {
      // 记录进入来源（商店/首页），返回按钮优先回到来源页；其他入口（资产、扫码）不记录，沿用“返回我的”。
      sectionOriginRef.current = tab === "softwareStore" ? "softwareStore" : tab === "home" ? "home" : null;
      // 跳转即离开当前页，遗留的提示条（如 Claude/Codex/内网穿透的“去 PC 端”）不能跟着带进新页面。
      setNotice("");
      setTab(destination[section]!);
      return true;
    }
    if (section === "codex" || section === "claude" || section === "frp") {
      // 提示条固定在内容区顶部；列表滚动在下方时必须滚回顶部，否则看起来像点了没反应。
      setNotice("该应用目前尚未提供移动端界面，请在 PC 端使用。");
      mobileContentRef.current?.scrollTo({ top: 0 });
      return true;
    }
    return true;
  };
  // 备忘录虽归属分区，但界面就是插件页，与其余插件一样整页打开；Claude 管理未适配移动端，与其他未适配分区一样提示去 PC 端。
  const openHomeApplication = (pluginId: string) => {
    const section = applicationCatalog.find(app => app.id === pluginId)?.section;
    if (section && section !== "notes") { openApplicationSection(section); return; }
    // 打开插件页前清掉首页遗留提示，避免“请在 PC 端使用”等旧提示挂在备忘录等本就可用的页面顶部。
    setNotice("");
    setStorePluginId(pluginId);
    setTab("softwareStore");
  };

  const handleAppLockUnlocked = () => {
    setAppLockLocked(false);
    void appLockClient.status().then((status) => applyAppLockStatus(status)).catch(() => {});
  };

  // 锁定期间不渲染应用内容：覆盖层之外没有任何敏感界面可被截屏。
  if (appLockLocked && appLockStatus) {
    return <AppLockScreen status={appLockStatus} onUnlocked={handleAppLockUnlocked} />;
  }

  return (
    <main className={"mobile-shell" + (backAction && !isBottomNavigationTab && !productDialog ? " mobile-subpage" : "") + (subpageHeaderOpen ? " mobile-subpage-header-open" : "") + (tab === "personalProfile" ? " mobile-personal-profile-open" : "") + (settingsPageOpen ? " mobile-settings-page-active" : "") + (tab === "settingsMenu" ? ` mobile-settings-menu-open${settingsDrawerDirection === "back" ? " is-returning" : ""}` : "")}>
      <ToastNotice message={notice} onDismiss={() => setNotice("")} />
      {tab === "home" && <header className="mobile-home-topbar" aria-label="首页快捷栏">
        <label className="mobile-home-top-search"><Search size={18} aria-hidden="true" /><input aria-label="搜索应用" value={homeSearch} onChange={event => setHomeSearch(event.currentTarget.value)} placeholder="搜索" /></label>
        <button type="button" className="mobile-home-top-action" aria-label={`监控预警，${mobileActiveAlertCount ?? "未知"} 条未解除`} title="监控预警" onClick={() => setTab("monitorAlerts")}><BellRing size={20} aria-hidden="true" />{mobileActiveAlertCount !== null && mobileActiveAlertCount > 0 && <span className="mobile-home-alert-count">{mobileActiveAlertCount > 99 ? "99+" : mobileActiveAlertCount}</span>}</button>
        <button type="button" className="mobile-home-top-action" aria-label="扫一扫" title="扫一扫" onClick={() => void scanMobileQr()}><ScanLine size={21} aria-hidden="true" /></button>
      </header>}
      {tab === "settingsMenu" ? <header className={`mobile-settings-drawer-header${settingsDrawerDirection === "back" ? " is-returning" : ""}`}><button ref={settingsCloseButtonRef} type="button" aria-label="返回我的页面" onClick={closeSettingsDrawer}><ArrowLeft size={20} aria-hidden="true" /></button><h1>设置</h1><span aria-hidden="true" /></header> : tab === "more" && !productDialog && <header className="mobile-header">
        <div className="mobile-profile-header">
        <button type="button" className="mobile-profile-header-main" aria-label={member ? `个人资料：${member.nickname?.trim() && member.nickname.trim() !== "匿名用户" ? member.nickname.trim() : member.email}` : "登录或注册会员"} onClick={() => setTab(member ? "personalProfile" : "member")}>
          <span className={`mobile-profile-header-avatar${member ? "" : " is-guest"}${member?.is_vip ? " is-vip" : ""}`}><MemberAvatar member={member} size={member ? 42 : 36} /></span>
          <span className="mobile-profile-header-copy">
              <span className="mobile-profile-header-identity">
              <span className="mobile-profile-account-line">
                <strong>{member ? (member.nickname?.trim() && member.nickname.trim() !== "匿名用户" ? member.nickname.trim() : member.email) : "登录 / 注册"}</strong>
                {member?.nickname?.trim() && member.nickname.trim() !== "匿名用户" && <small>{member.email}</small>}
              </span>
            </span>
            {member && <small className="mobile-profile-header-joined">注册日期：{member.created_at.slice(0, 10)}</small>}
          </span>
        </button>
        <button type="button" className="mobile-profile-pet-chat" aria-label="打开 AI 助手聊天" title="AI 助手" onClick={() => { settingsReturnToMenuRef.current = false; setNotice(""); setTab("petChat"); }}>
          <Sparkles size={14} aria-hidden="true" />
          <span>AI 助手</span>
          <ChevronRight size={13} className="mobile-profile-pet-chat-arrow" aria-hidden="true" />
        </button>
        <MemberIdentityBadges member={member} className="mobile-member-status-badges" onSelect={setActiveMemberIdentity} />
        </div>
        <div className="mobile-header-actions">
          {member ? <button className="mobile-icon-button mobile-notifications-button mobile-member-inbox-header-button" type="button" aria-label="最近登录记录" title="最近登录记录" onClick={() => { setMemberInboxRequested(true); setTab("member"); }}><Mail size={19} aria-hidden="true" />{memberUnreadCount > 0 && <span className="mobile-member-unread-badge">{memberUnreadCount > 99 ? "99+" : memberUnreadCount}</span>}</button> : <button className="mobile-icon-button mobile-notifications-button" type="button" aria-label="通知与监控预警" title="通知与监控预警" onClick={() => setTab("monitorAlerts")}><BellRing size={19} aria-hidden="true" /></button>}
          {cloudPullAction && <button className="mobile-primary mobile-header-fetch" type="button" aria-label={syncing ? "正在拉取云端" : "拉取云端"} title="从云端拉取资源并更新本机缓存" disabled={accounts.length === 0 || loading || syncing} onClick={() => void cloudPullAction()}><CloudDownload size={20} /><span>{syncing ? "拉取中" : "拉取云端"}</span></button>}
          <button ref={settingsButtonRef} className="mobile-icon-button mobile-settings-button" type="button" aria-label="系统设置" title="系统设置" onClick={() => { settingsReturnToMenuRef.current = false; setSettingsDrawerDirection("forward"); setTab("settingsMenu"); }}><Settings size={19} aria-hidden="true" /></button>
        </div>
      </header>}

      {settingsPageOpen && tab !== "member" && <header className="mobile-settings-page-header">
        <button type="button" aria-label={backAction?.label ?? "返回设置"} onClick={backAction?.onClick ?? returnToSettingsMenu}><ArrowLeft size={20} aria-hidden="true" /></button>
        <h1>{settingsPageTitle[tab] ?? "设置"}</h1>
        <span aria-hidden="true" />
      </header>}
      {subpageHeaderOpen && backAction && <header className="mobile-subpage-header">
        <button type="button" aria-label={backAction.label} title={backAction.label} onClick={backAction.onClick}><ArrowLeft size={20} aria-hidden="true" /></button>
        <h1>{subpageTitle[tab] ?? ""}</h1>
        <span aria-hidden="true" />
      </header>}

      {settingsPageOpen && settingsTransitionUnderlayVisible && <div className="mobile-settings-menu-underlay" aria-hidden="true" inert onAnimationEnd={(event) => { if (event.target === event.currentTarget) setSettingsTransitionUnderlayVisible(false); }}>
        <header className="mobile-settings-drawer-header"><span aria-hidden="true" /><h1>设置</h1><span aria-hidden="true" /></header>
        <section className="mobile-content mobile-settings-menu-page-content">{renderSettingsMenuContent()}</section>
      </div>}

      {tab === "petChat" ? <Suspense fallback={<MobileLoadingSkeleton label="正在打开小小驼" />}><MobilePetChat onBack={() => setTab("more")} onOpenAbout={() => setTab("about")} toolLink={petToolLink} alerts={{ count: mobileActiveAlertCount ?? 0, page: <MobileMonitorAlertsPage compact accounts={accounts} cachedAssets={mobileAssetRows} onActiveCount={setMobileActiveAlertCount} onNavigate={section => { if (section === "resources") setTab("assets"); else if (section === "notes") openHomeApplication("cloudhub.notes"); else setTab(section); }} /> }} /></Suspense> : <section ref={mobileContentRef} className={(resourceConfig && !productDialog ? "mobile-content mobile-resource-page" : "mobile-content") + (settingsPageOpen ? " mobile-settings-page-content" : "") + (tab === "settingsMenu" ? ` mobile-settings-menu-page-content${settingsDrawerDirection === "back" ? " is-returning" : ""}` : "") + (tab === "ssh" && sshSessionId ? " mobile-ssh-session-content" : "")}>
        <MobilePullRefresh containerRef={mobileContentRef} actionRef={pullRefreshActionRef} scopeKey={`${tab}:${selectedAccountId}:${selectedDomain?.asset_key ?? ""}:${selectedBucket?.asset_key ?? ""}:${objectPrefix}:${selectedDatabase?.asset_key ?? ""}:${selectedRedis?.asset_key ?? ""}`} disabled={!!productDialog || tab === "settingsMenu" || (tab === "ssh" && !!sshSessionId) || (tab === "panels" && panelDragMode)} onError={setNotice}>

        {mobileUpdate.info?.available && tab !== "about" && tab !== "settingsMenu" && <button type="button" className="mobile-update-banner" onClick={() => setTab("about")}><ArrowDownToLine size={15} aria-hidden="true" />发现新版 v{mobileUpdate.info.version} · 查看更新</button>}
        {initialPageLoading && !productDialog ? <MobileLoadingSkeleton variant={initialSkeletonVariant} label={tab === "home" ? "正在准备首页数据" : "正在加载页面内容"} /> : tab === "home" ? <MobileHomePage assetError={mobileAssetsError} accounts={accounts} assets={mobileAssetRows} search={homeSearch} favoriteCount={mobileAssetRows.filter(asset => mobileFavoriteKeys.includes(assetFavoriteKey(asset))).length} panelCount={panelConnections.length} sshCount={managedHosts.length} applicationSettings={applicationSettings} onActiveAlertCount={setMobileActiveAlertCount} onNavigate={setTab} onOpenSoftware={openHomeApplication} refreshRef={monitorRefreshRef} /> : tab === "monitorAlerts" ? <MobileMonitorAlertsPage onNavigate={section => { if (section === "resources") setTab("assets"); else if (section === "notes") openHomeApplication("cloudhub.notes"); else setTab(section); }} accounts={accounts} onActiveCount={setMobileActiveAlertCount} refreshRef={monitorRefreshRef} cachedAssets={mobileAssetRows} /> : tab === "softwareStore" ? <OfficialPluginsPage mobile key={storePluginId ?? "catalog"} initialPluginId={storePluginId ?? undefined} forceInitialPageMode={!!storePluginId} applicationSettings={applicationSettings} accounts={accounts} localAssets={mobileAssetRows} onStatus={setNotice} onConfirm={message => confirm({ message })} refreshActionRef={storeRefreshRef} onOpenSection={openApplicationSection} onOpenPlugin={() => setNotice("")} onReturnCatalog={() => { setStorePluginId(null); setTab("softwareStore"); }} /> : productDialog || tab === "accounts" ? accountPage : resourcePage}
        </MobilePullRefresh>
      </section>}

      {tab !== "petChat" && <nav className="mobile-tab-bar" aria-label="主导航">
        <button type="button" aria-current={tab === "home" ? "page" : undefined} className={tab === "home" ? "active" : ""} onClick={() => { setNotice(""); setTab("home"); }}><House size={20} aria-hidden="true" /><span>首页</span></button>
        <button type="button" aria-current={tab === "monitorAlerts" ? "page" : undefined} className={tab === "monitorAlerts" ? "active" : ""} onClick={() => { setNotice(""); setTab("monitorAlerts"); }}><BellRing size={20} aria-hidden="true" /><span>监控预警</span></button>
        <button type="button" aria-current={tab === "softwareStore" ? "page" : undefined} className={tab === "softwareStore" ? "active" : ""} onClick={() => { setNotice(""); setStorePluginId(null); setTab("softwareStore"); }}><Store size={20} aria-hidden="true" /><span>软件商店</span></button>
        <button type="button" aria-current={tab === "more" || tab === "member" || tab === "assets" || tab === "favorites" || tab === "authenticator" || tab === "flow" || tab === "storage" || tab === "databases" || tab === "redis" || tab === "certificates" || tab === "ssh" || tab === "panels" || tab === "sync" || tab === "settings" || tab === "networkSettings" || tab === "operationLogs" || tab === "apiLogs" || tab === "about" || tab === "accounts" || tab === "servers" || tab === "domains" ? "page" : undefined} className={tab === "more" || tab === "member" || tab === "assets" || tab === "favorites" || tab === "authenticator" || tab === "flow" || tab === "storage" || tab === "databases" || tab === "redis" || tab === "certificates" || tab === "ssh" || tab === "panels" || tab === "sync" || tab === "settings" || tab === "networkSettings" || tab === "operationLogs" || tab === "apiLogs" || tab === "about" || tab === "accounts" || tab === "servers" || tab === "domains" ? "active" : ""} onClick={() => { setNotice(""); setTab("more"); }}><UserRound size={20} aria-hidden="true" /><span>我的</span></button>
      </nav>}

      {accountActionMenu && <ContextMenu className="mobile-pet-context-menu" x={accountActionMenu.x} y={accountActionMenu.y} label={`${accountActionMenu.account.account_name} 操作`} onClose={() => setAccountActionMenu(null)} items={[
        { id: "edit", label: "编辑账号", icon: <Pencil size={16} aria-hidden="true" />, onSelect: () => { const target = accountActionMenu.account; setAccountActionMenu(null); openEditAccount(target); } },
        { id: "delete", label: "删除账号", icon: <Trash2 size={16} aria-hidden="true" />, danger: true, disabled: removingAccountId !== null, onSelect: () => { const target = accountActionMenu.account; setAccountActionMenu(null); void removeAccount(target); } },
      ]} />}
      {productDialog && <SharedDialog title={resourceLabels[productDialog.type as keyof typeof resourceLabels]} subtitle={productDialog.account.account_name} className="mobile-account-product-dialog" onClose={closeAccountProduct} footer={<>
        {(selectedDomain || selectedBucket || selectedDatabase || selectedRedis) && backAction && <button type="button" className="secondary" onClick={backAction.onClick}><ArrowLeft size={16} />{backAction.label}</button>}
        <button type="button" className="secondary" onClick={closeAccountProduct}>关闭</button>
        {productDialog.type !== "esa" && <button type="button" className="primary" disabled={loading || syncing} onClick={() => void pullRefreshActionRef.current?.()}><RefreshCw size={16} />刷新</button>}
      </>}>

        {productDialog.type === "esa" ? <MobileEsaProducts account={productDialog.account} accounts={accounts} onConfirm={message => confirm({ message })} /> : resourcePage}
      </SharedDialog>}
      {showCertificateRequest && <MobileCertificateRequest accounts={accounts} onClose={() => setShowCertificateRequest(false)} onIssued={() => void refreshCertificates()} />}
      {showAddAccount && <SharedDialog title={editingAccount ? "编辑云账号" : "添加云账号"} subtitle="填写云厂商账号信息，统一管理云资源" icon={<Cloud size={22} />} size="small" className="mobile-cloud-account-dialog" onSubmit={(event) => void saveAccount(event)} onClose={() => { setShowAddAccount(false); setEditingAccount(null); }} footer={<><button className="secondary" type="button" onClick={() => { setShowAddAccount(false); setEditingAccount(null); }}>取消</button><button className="primary" type="submit"><ShieldCheck size={16} aria-hidden="true" />{editingAccount ? "保存配置" : "保存到本机"}</button></>}>
        <DialogField label="云厂商" required icon={<MobileProviderMark cloudType={newAccountCloud} />}><select aria-label="云厂商" value={newAccountCloud} disabled={!!editingAccount} onChange={(event) => setNewAccountCloud(event.target.value)}>{cloudProviders.map((provider) => <option key={provider.value} value={provider.value}>{provider.label}</option>)}</select></DialogField>
        <DialogField label="账号名称" required icon={<FileText size={18} />} hint="自定义名称，便于区分生产、测试等不同账号"><input name="accountName" required maxLength={80} autoComplete="organization" defaultValue={editingAccount?.account_name} placeholder="生产环境" /></DialogField>
        {newAccountCloud === "oracle" && <><DialogField label="Tenancy OCID" required><input name="tenancyOcid" required maxLength={256} autoComplete="off" defaultValue={accountMetaValue(editingAccount, "tenancy_ocid")} placeholder="ocid1.tenancy..." /></DialogField><DialogField label="Key Fingerprint" required><input name="keyFingerprint" required maxLength={100} autoComplete="off" defaultValue={accountMetaValue(editingAccount, "key_fingerprint")} placeholder="aa:bb:cc:..." /></DialogField></>}
        {newAccountCloud === "azure" && <><DialogField label="Tenant ID" required><input name="tenantId" required maxLength={100} autoComplete="off" defaultValue={accountMetaValue(editingAccount, "tenant_id")} /></DialogField><DialogField label="Subscription ID" required><input name="subscriptionId" required maxLength={100} autoComplete="off" defaultValue={accountMetaValue(editingAccount, "subscription_id")} /></DialogField></>}
        {newAccountCloud === "gcp" && <DialogField label="Project ID" required><input name="projectId" required maxLength={100} autoComplete="off" defaultValue={accountMetaValue(editingAccount, "project_id")} /></DialogField>}
        <DialogField label={cloudProvider(newAccountCloud).idLabel} required={newAccountCloud !== "vultr"} icon={<KeyRound size={18} />}><input name="accessKeyId" required={newAccountCloud !== "vultr"} maxLength={2048} autoComplete="off" defaultValue={editingAccount?.access_key_id} placeholder={newAccountCloud === "vultr" ? "可留空，账号名称用于本地识别" : `请输入 ${cloudProvider(newAccountCloud).idLabel}`} /></DialogField>
        <DialogField label={cloudProvider(newAccountCloud).secretLabel} required={!editingAccount} icon={<LockKeyhole size={18} />}>{newAccountCloud === "oracle" || newAccountCloud === "gcp" ? <SecretField key={`${editingAccount?.id ?? "new"}:${newAccountCloud}`} multiline secretLabel={cloudProvider(newAccountCloud).secretLabel} reveal={editingAccount ? () => accountsClient.revealSecret(editingAccount.id) : undefined} name="accessKeySecret" required={!editingAccount} maxLength={32768} rows={6} autoComplete="off" spellCheck={false} /> : <SecretField key={`${editingAccount?.id ?? "new"}:${newAccountCloud}`} secretLabel={cloudProvider(newAccountCloud).secretLabel} reveal={editingAccount ? () => accountsClient.revealSecret(editingAccount.id) : undefined} name="accessKeySecret" required={!editingAccount} maxLength={8192} autoComplete="new-password" placeholder={`请输入 ${cloudProvider(newAccountCloud).secretLabel}`} />}</DialogField>
        {editingAccount && <p className="mobile-form-hint">留空会保留本机加密凭据。更改密钥 ID 时必须同时输入新 Secret。</p>}
        <DialogField label="默认地域" icon={<Globe2 size={18} />}><input name="regionId" maxLength={100} defaultValue={editingAccount?.region_id} placeholder={cloudProvider(newAccountCloud).regionPlaceholder} autoComplete="off" /></DialogField>
        <DialogField label="分组" icon={<Folder size={18} />}><GroupNameInput groups={accounts.map(account => account.group_name || "")} name="groupName" placeholder="选择或新建分组" maxLength={80} defaultValue={editingAccount?.group_name} /></DialogField>
        <DialogField label="出站代理" icon={<Globe2 size={18} />}>
          <select name="proxyId" defaultValue={editingAccount?.proxy_id ?? ""}>
            <option value="">
              {proxyPool?.enabled && proxyPool.selectedId
                ? `跟随全局代理（${proxyPool.proxies.find((p) => p.id === proxyPool.selectedId)?.name || "已启用"}）`
                : "跟随全局设置（当前直连）"}
            </option>
            <option value="direct">强制直连（不使用代理）</option>
            {(proxyPool?.proxies ?? []).map((proxy) => (
              <option key={proxy.id} value={proxy.id}>
                {proxy.name ? `${proxy.name} (${proxy.url})` : proxy.url}
              </option>
            ))}
            {editingAccount?.proxy_id && editingAccount.proxy_id !== "direct" && !(proxyPool?.proxies ?? []).some((p) => p.id === editingAccount.proxy_id) && (
              <option value={editingAccount.proxy_id}>已失效代理（{editingAccount.proxy_id}）</option>
            )}
          </select>
        </DialogField>
        <DialogField label="账号状态" icon={<Power size={18} />}><select name="enabled" defaultValue={editingAccount?.enabled === false ? "false" : "true"}><option value="true">启用</option><option value="false">停用</option></select></DialogField>
        <DialogField label="备注" showCount><textarea name="remark" maxLength={500} rows={2} defaultValue={editingAccount?.remark} placeholder="选填，添加备注便于后续管理" /></DialogField>
        <DialogNotice>密钥仅加密保存在本机，建议授予只读权限。</DialogNotice>
      </SharedDialog>}

      {showAddSshHost && <SharedDialog title={editingSshHost ? "编辑 SSH 主机" : "添加 SSH 主机"} subtitle={sshPanelDraft ? `为面板“${sshPanelDraft.name}”配置终端连接` : "保存连接信息，随时安全连接主机"} icon={<Server size={22} />} size="small" className="mobile-ssh-dialog" formRef={sshHostFormRef} busy={sshHostSaving} closeDisabled={sshHostSaving} onSubmit={(event) => void addManagedHost(event)} onClose={() => { setShowAddSshHost(false); setSshPanelDraft(null); }} footer={<><button className="secondary" type="button" disabled={sshHostSaving} onClick={() => { setShowAddSshHost(false); setSshPanelDraft(null); }}>取消</button><button className="primary" type="submit" disabled={sshHostSaving}><ShieldCheck size={17} aria-hidden="true" />{sshHostSaving ? "正在保存…" : editingSshHost ? "保存修改" : "加密保存主机"}</button></>}>
        <AiAssistButton task="server" title="AI 识别主机信息" current={{name:editingSshHost?.name ?? sshPanelDraft?.name ?? "",host:editingSshHost?.host ?? (sshPanelDraft ? mobilePanelHost(sshPanelDraft.panel_url) : ""),port:editingSshHost?.port ?? 22,username:editingSshHost?.username ?? "root"}} onApply={({fields})=>applyFormFields(sshHostFormRef.current,fields,["name","host","port","username"])} /><DialogField label="显示名称"><input defaultValue={editingSshHost?.name ?? sshPanelDraft?.name ?? ""} name="name" maxLength={100} autoComplete="off" placeholder="例如：生产 Web 服务器" /></DialogField><DialogField label="主机地址"><input defaultValue={editingSshHost?.host ?? (sshPanelDraft ? mobilePanelHost(sshPanelDraft.panel_url) : "")} name="host" required maxLength={253} autoCapitalize="off" autoComplete="url" placeholder="主机名或 IP 地址" /></DialogField><div className="mobile-form-grid"><DialogField label="SSH 端口"><input name="port" type="number" min="1" max="65535" defaultValue={editingSshHost?.port ?? 22} inputMode="numeric" /></DialogField><DialogField label="用户名"><input name="username" required maxLength={128} defaultValue={editingSshHost?.username ?? "root"} autoComplete="username" /></DialogField></div><DialogField label="认证方式"><select disabled={editingSshHost?.platform === "windows"} value={newSshAuthMethod} onChange={(event) => setNewSshAuthMethod(event.target.value as "password" | "private_key")}><option value="password">密码</option><option value="private_key">SSH 私钥</option></select></DialogField>{editingSshHost?.platform !== "windows" && <DialogField label="出站代理"><select key={`ssh-proxy-${editingSshHost?.id ?? "new"}`} name="proxyId" defaultValue={editingSshHost?.proxy_id || ""}><option value="">跟随全局代理</option><option value="direct">强制直连（不使用代理）</option>{(proxyPool?.proxies ?? []).map((proxy) => <option key={proxy.id} value={proxy.id}>{proxy.name?.trim() || proxy.url}（{proxy.url}）</option>)}{editingSshHost?.proxy_id && editingSshHost.proxy_id !== "direct" && !(proxyPool?.proxies ?? []).some((item) => item.id === editingSshHost.proxy_id) && <option value={editingSshHost.proxy_id}>已失效代理（{editingSshHost.proxy_id}）</option>}</select></DialogField>}{newSshAuthMethod === "password" ? <DialogField label="SSH 密码（可选）"><SecretField key={editingSshHost?.id ?? "new"} name="password" placeholder={editingSshHost?.password_saved ? "留空保留已保存密码" : "留空可先加入管理，连接时再补充"} secretLabel="SSH 密码" reveal={editingSshHost?.password_saved ? () => remoteClient.revealSshPassword({ managedHostId: editingSshHost.id }) : undefined} maxLength={8192} autoComplete="new-password" /></DialogField> : <><DialogField label="SSH 私钥（可选）"><SecretField key={editingSshHost?.id ?? "new"} multiline secretLabel="SSH 私钥" reveal={editingSshHost?.private_key_saved ? () => remoteClient.revealManagedHostCredential(editingSshHost.id, "private_key") : undefined} name="privateKey" maxLength={32768} rows={7} autoComplete="off" spellCheck={false} placeholder={editingSshHost?.private_key_saved ? "留空保留已保存私钥" : "粘贴 OpenSSH 或 PEM 私钥（可先保存后补充）"} /></DialogField><DialogField label="私钥口令（可选）"><SecretField key={editingSshHost?.id ?? "new"} name="keyPassphrase" secretLabel="私钥口令" reveal={editingSshHost?.private_key_saved ? () => remoteClient.revealManagedHostCredential(editingSshHost.id, "key_passphrase") : undefined} maxLength={8192} autoComplete="new-password" /></DialogField></>}{editingSshHost && <p className="mobile-form-hint">密码、私钥及口令留空保留原凭据；更换私钥时请同时填写新私钥的口令（如有）。</p>}<p className="mobile-form-hint">AI 只识别名称、地址、端口和用户名；密码与私钥须手动填写。保存时凭据会在 Rust 原生层加密；连接时会校验并记住主机指纹。</p>
      </SharedDialog>}

      {panelDraft && <SharedDialog title={panelDraft.id ? "编辑运维面板" : "添加运维面板"} subtitle="连接面板，统一管理服务器与站点" size="small" className="mobile-panel-dialog" closeLabel="关闭面板表单" closeDisabled={panelSaving} busy={panelSaving} onSubmit={(event) => void savePanel(event)} onClose={() => setPanelDraft(null)} footer={<><button className="secondary" type="button" disabled={panelSaving} onClick={() => setPanelDraft(null)}>取消</button><button className="primary" type="submit" disabled={panelSaving}><ShieldCheck size={17} aria-hidden="true" />{panelSaving ? "正在验证并保存…" : "验证并加密保存"}</button></>}>
        <AiAssistButton task="panel" title="AI 识别面板信息" current={{name:panelDraft.name,panel_url:panelDraft.panel_url,group_name:panelDraft.group_name,remark:panelDraft.remark}} disabled={panelSaving} onApply={({fields})=>{const candidate=panelAiFields(fields);setPanelDraft(current=>current?({...current,...candidate}):current);}} /><DialogField label="面板名称"><input placeholder="例如：生产环境" required maxLength={100} autoComplete="off" value={panelDraft.name} onChange={(event) => setPanelDraft({ ...panelDraft, name: event.target.value })} /></DialogField><DialogField label="面板根地址"><input required type="url" inputMode="url" autoCapitalize="none" autoCorrect="off" maxLength={2048} autoComplete="url" value={panelDraft.panel_url} onChange={(event) => setPanelDraft({ ...panelDraft, panel_url: event.target.value })} placeholder="https://panel.example.com" /></DialogField><DialogField label="API 密钥"><SecretField key={panelDraft.id ?? "new"} secretLabel="API 密钥" reveal={panelDraft.id ? () => remoteClient.revealPanelApiKey(panelDraft.id!) : undefined} maxLength={8192} autoComplete="new-password" value={panelDraft.api_key} onChange={(event) => setPanelDraft({ ...panelDraft, api_key: event.target.value })} placeholder={panelDraft.id ? "留空以保留已保存的密钥" : "首次添加必须填写"} required={!panelDraft.id} /></DialogField><div className="mobile-form-grid"><DialogField label="分组"><GroupNameInput groups={panelConnections.map(panel => panel.group_name || "")} maxLength={80} value={panelDraft.group_name} onChange={(event) => setPanelDraft({ ...panelDraft, group_name: event.target.value })} /></DialogField><DialogField label="排序"><input type="number" min="0" max="100000" inputMode="numeric" value={panelDraft.sort_order} onChange={(event) => setPanelDraft({ ...panelDraft, sort_order: Number(event.target.value) })} /></DialogField></div><DialogField label="出站代理"><select value={panelDraft.proxy_id ?? ""} onChange={(event) => setPanelDraft({ ...panelDraft, proxy_id: event.target.value || null })}><option value="">{proxyPool?.enabled && proxyPool.selectedId ? `跟随全局代理（${proxyPool.proxies.find((p) => p.id === proxyPool.selectedId)?.name || "已启用"}）` : "跟随全局设置（当前直连）"}</option><option value="direct">强制直连（不使用代理）</option>{(proxyPool?.proxies ?? []).map((proxy) => <option key={proxy.id} value={proxy.id}>{proxy.name ? `${proxy.name} (${proxy.url})` : proxy.url}</option>)}{panelDraft.proxy_id && panelDraft.proxy_id !== "direct" && !(proxyPool?.proxies ?? []).some((p) => p.id === panelDraft.proxy_id) && <option value={panelDraft.proxy_id}>已失效代理（{panelDraft.proxy_id}）</option>}</select></DialogField><DialogField label="备注"><input maxLength={500} autoComplete="off" value={panelDraft.remark} onChange={(event) => setPanelDraft({ ...panelDraft, remark: event.target.value })} /></DialogField><label className="mobile-panel-check"><input type="checkbox" checked={panelDraft.allow_insecure_tls} onChange={(event) => setPanelDraft({ ...panelDraft, allow_insecure_tls: event.target.checked })} />允许不安全 TLS 证书（仅在面板使用自签名证书时开启）</label><label className="mobile-panel-check"><input type="checkbox" checked={panelDraft.monitor_enabled} onChange={(event) => setPanelDraft({ ...panelDraft, monitor_enabled: event.target.checked })} />参与监控预警（关闭后不再产生本面板的巡检预警）</label><p className="mobile-form-hint">手机会直接连接面板验证配置。点击小眼睛可查看密钥，留空会保留本机已加密密钥。</p>
      </SharedDialog>}

      {dnsEditor !== undefined && <SharedDialog title={dnsEditor ? "编辑 DNS 记录" : "新增 DNS 记录"} subtitle={selectedDomainName} size="small" className="mobile-dns-dialog" closeLabel="关闭 DNS 表单" formRef={dnsFormRef} closeDisabled={dnsSaving} busy={dnsSaving} onSubmit={(event) => void saveDnsRecord(event)} onClose={() => setDnsEditor(undefined)} footer={<><button className="secondary" type="button" disabled={dnsSaving} onClick={() => setDnsEditor(undefined)}>取消</button><button className="primary" type="submit" disabled={dnsSaving}><ShieldCheck size={17} aria-hidden="true" />{dnsSaving ? "正在保存…" : "保存记录"}</button></>}>

        <div className="mobile-dns-body">
          <div className="mobile-dns-ai"><AiAssistButton task="dns" title="AI 识别 DNS 草稿" current={{type:dnsRecordType,rr:dnsHostRecord,value:String(dnsEditor?.Value??""),ttl:Number(dnsEditor?.TTL??600),priority:Number(dnsEditor?.Priority??10),line:String(dnsEditor?.Line??"default")}} text={`当前域名：${selectedDomainName}`} disabled={dnsSaving} onApply={({fields})=>{const form=dnsFormRef.current;if(!form)throw new Error("表单已关闭，请重新打开后再应用");const data=new FormData(form);const candidate=parseDnsPaste(JSON.stringify({type:data.get("recordType"),...Object.fromEntries(data.entries()),...fields}),selectedDomainName)[0];if(!candidate)throw new Error("未得到有效 DNS 记录，请核对字段");if(!["A","AAAA","CNAME","MX","TXT","NS","SRV","CAA"].includes(candidate.type))throw new Error("手机端暂不支持此 DNS 记录类型，请在桌面端核对后手动填写");setDnsRecordType(candidate.type);setDnsHostRecord(candidate.rr??"@");setDnsHostError("");applyFormFields(form,{value:candidate.value,ttl:candidate.ttl??600,priority:candidate.priority??10,line:candidate.line??"default"},["value","ttl","priority","line"]);}} /></div>
          <DialogField label="记录类型"><select name="recordType" value={dnsRecordType} disabled={dnsSaving} onChange={(event) => setDnsRecordType(event.currentTarget.value)}><option>A</option><option>AAAA</option><option>CNAME</option><option>MX</option><option>TXT</option><option>NS</option><option>SRV</option><option>CAA</option></select></DialogField>
          <DialogField label="主机记录"><input name="rr" required maxLength={253} value={dnsHostRecord} disabled={dnsSaving} onChange={(event) => {setDnsHostRecord(event.currentTarget.value);setDnsHostError("");}} onBlur={() => {try {setDnsHostRecord(normalizeDnsHost(dnsHostRecord, selectedDomainName));setDnsHostError("");} catch (error) {setDnsHostError(error instanceof Error ? error.message : "无法识别主机记录。");}}} autoFocus placeholder="@ 或 www" aria-invalid={!!dnsHostError} aria-describedby="mobile-dns-host-help mobile-dns-host-feedback" /></DialogField>
          <div className="mobile-dns-host-shortcuts" role="group" aria-label="主机记录快捷录入">{["@","www","*","api","mail",...(dnsRecordType==="TXT"?["_acme-challenge","_dmarc","default._domainkey"]:[]),...(dnsRecordType==="SRV"?["_sip._tcp"]:[])].map((host)=><button key={host} type="button" disabled={dnsSaving} aria-pressed={dnsHostRecord===host} onClick={()=>{setDnsHostRecord(host);setDnsHostError("");}}>{host==="@"?"根域名 @":host==="*"?"泛域名 *":host==="www"?"网站 www":host==="_acme-challenge"?"证书验证":host==="_dmarc"?"DMARC":host==="default._domainkey"?"DKIM 示例":host==="_sip._tcp"?"SIP 示例":host}</button>)}</div>
          {dnsHostError ? <small id="mobile-dns-host-feedback" className="mobile-dns-error" role="alert">{dnsHostError}</small> : dnsHostPreview ? <small id="mobile-dns-host-feedback" className="mobile-dns-preview" aria-live="polite">完整域名：<strong>{dnsHostPreview}</strong></small> : null}
          <small id="mobile-dns-host-help" className="mobile-dns-help">只填写域名前缀；@ 表示根域名，* 表示泛域名。也可粘贴当前域名或网址。</small>
          <DialogField label="记录值"><input name="value" required maxLength={2048} defaultValue={String(dnsEditor?.Value ?? "")} disabled={dnsSaving} placeholder="请输入记录值" aria-describedby="mobile-dns-value-help" /></DialogField>
          <small id="mobile-dns-value-help" className="mobile-dns-help">{mobileDnsValueHints[dnsRecordType] ?? "按 DNS 服务商要求填写记录值。"}</small>
          <details className="mobile-dns-advanced"><summary>高级选项</summary>
            <DialogField label="TTL"><select name="ttl" defaultValue={String(dnsEditor?.TTL ?? 600)} disabled={dnsSaving}>{![60,120,300,600,1800,3600,43200,86400].includes(Number(dnsEditor?.TTL ?? 600))&&<option value={String(dnsEditor?.TTL)}>{String(dnsEditor?.TTL)} 秒（当前）</option>}<option value="60">1 分钟</option><option value="120">2 分钟</option><option value="300">5 分钟</option><option value="600">10 分钟</option><option value="1800">30 分钟</option><option value="3600">1 小时</option><option value="43200">12 小时</option><option value="86400">1 天</option></select></DialogField>
            <DialogField label="解析线路"><select name="line" defaultValue={String(dnsEditor?.Line ?? "default")} disabled={dnsSaving}>{!["default","telecom","unicom","mobile","oversea","edu","search"].includes(String(dnsEditor?.Line ?? "default"))&&<option value={String(dnsEditor?.Line)}>{String(dnsEditor?.Line)}（当前线路）</option>}<option value="default">默认</option><option value="telecom">电信</option><option value="unicom">联通</option><option value="mobile">移动</option><option value="oversea">境外</option><option value="edu">教育网</option><option value="search">搜索引擎</option></select></DialogField>
            {dnsRecordType === "MX" && <DialogField label="MX 优先级"><input name="priority" type="number" min="1" max="50" inputMode="numeric" defaultValue={Number(dnsEditor?.Priority ?? 10)} disabled={dnsSaving} /></DialogField>}
          </details>
          <p className="mobile-dns-warning">AI 生成的 DNS 记录仍需核对；保存后会直接修改云厂商配置。</p>
        </div>

      </SharedDialog>}
      {serverActionConfirmation && <ConfirmDialog title="确认服务器操作" message={`确认${serverActionConfirmation.action === "reboot" ? "重启" : serverActionConfirmation.action === "start" ? "启动" : "停止"}服务器“${payloadText(serverActionConfirmation.server.payload, ["instanceName", "InstanceName", "name", "Name", "serverName"])}”吗？`} confirmLabel="确认操作" onResolve={confirmed => {
        const target = serverActionConfirmation;
        setServerActionConfirmation(null);
        if (confirmed) void runServerAction(target.server, target.action, target.forceStop);
      }}>
        {serverActionConfirmation.action === "reboot" && <>
          <DialogField label="重启方式">
            <div className="mobile-reboot-mode-switch" role="group" aria-label="重启方式">
              <button type="button" aria-pressed={!serverActionConfirmation.forceStop} className={!serverActionConfirmation.forceStop ? "is-active" : undefined} onClick={() => setServerActionConfirmation(current => current ? { ...current, forceStop: false } : current)}>普通重启</button>
              <button type="button" aria-pressed={serverActionConfirmation.forceStop} className={serverActionConfirmation.forceStop ? "is-active is-danger" : undefined} onClick={() => setServerActionConfirmation(current => current ? { ...current, forceStop: true } : current)}>强制重启</button>
            </div>
          </DialogField>
          <DialogNotice>{serverActionConfirmation.forceStop ? "强制重启会立即中断服务，可能导致未保存的数据丢失。仅在服务器无响应时使用。" : "普通重启会尝试正常关闭系统后重新启动，服务将暂时中断。"}</DialogNotice>
        </>}
      </ConfirmDialog>}
      {accountSecurityGroupsAccount && (() => {
        const sgSource = accountSecurityGroupAssets.length > 0
          ? accountSecurityGroupAssets
          : mobileAssetRows.filter((asset) => asset.resource_type === "security_group");
        const ecsSource = accountEcsAssets.length > 0
          ? accountEcsAssets
          : mobileAssetRows.filter((asset) => asset.resource_type === "ecs");
        const networkSource = accountNetworkAssets.length > 0
          ? accountNetworkAssets
          : mobileAssetRows.filter((asset) => asset.resource_type === "network");
        return (
        <AccountSecurityGroupsDialog
          account={accountSecurityGroupsAccount}
          defaultRegions={accountSecurityGroupDefaultRegions(ecsSource, accountSecurityGroupsAccount)}
          cachedAssets={sgSource.filter((asset) => asset.account_id === accountSecurityGroupsAccount.id)}
          cachedNetworkAssets={networkSource.filter((asset) => asset.account_id === accountSecurityGroupsAccount.id)}
          linkedInstancesByGroup={buildLinkedInstancesByGroup(ecsSource, accountSecurityGroupsAccount.id)}
          linkedHostsByGroup={buildLinkedHostsByGroup(ecsSource, accountSecurityGroupsAccount.id)}
          linkedVpcsByGroup={buildLinkedVpcsByGroup(ecsSource, accountSecurityGroupsAccount.id)}
          onCountChange={(count) => {
            const accountId = accountSecurityGroupsAccount.id;
            setAccountSecurityGroupCounts((current) => {
              if (current[accountId] === count) return current;
              const next = { ...current, [accountId]: count };
              try {
                window.localStorage.setItem("cloudhub.account-security-group-counts", JSON.stringify(next));
              } catch {
                // 忽略本地存储写入失败
              }
              return next;
            });
          }}
          onSynced={() => setAccountAssetsRevision((value) => value + 1)}
          onClose={() => setAccountSecurityGroupsAccount(null)}
          onConfirm={(message) => confirm({ message })}
          onNotice={(message) => setNotice(message)}
        />
        );
      })()}
      {serverSecurityTarget && (() => {
        const target = serverSecurityTarget;
        const owner = accountForAsset(target);
        const regionId = target.region_id || owner?.region_id || payloadText(target.payload, ["RegionId", "regionId", "_region_id"]);
        const instanceId = payloadText(target.payload, ["instanceId", "InstanceId", "id", "Id"]);
        if (!owner || !instanceId || instanceId === "—") return null;
        const host = buildTargetHostFromPayload(target.payload, payloadText(target.payload, ["instanceName", "InstanceName", "name", "Name", "serverName"]));
        const targetHosts = host ? [host] : [];
        const props = { account: owner, regionId, instanceId, targetHosts, onClose: () => setServerSecurityTarget(null), onConfirm: (message: string) => confirm({ message }), onNotice: (message: string) => setNotice(message) };
        if (target.resource_type === "swas") return <LightFirewallDialog {...props} />;
        if (owner.cloud_type === "vultr") return <VultrFirewallDialog account={owner} firewallGroupId={String(target.payload.FirewallGroupId)} targetHosts={targetHosts} onClose={props.onClose} onConfirm={props.onConfirm} onNotice={props.onNotice} />;
        if (owner.cloud_type === "oracle") return <OracleSecurityGroupDialog {...props} compartmentId={String(target.payload._compartment_ocid || "")} />;
        return <SecurityGroupDialog {...props} />;
      })()}
      {serverLogsTarget && (() => {
        const target = serverLogsTarget;
        return <InstanceApiLogsDialog accountId={target.account_id} instanceId={payloadText(target.payload, ["instanceId", "InstanceId", "id", "Id"])} name={payloadText(target.payload, ["instanceName", "InstanceName", "name", "Name", "serverName"])} onClose={() => setServerLogsTarget(null)} />;
      })()}
      {cloudflareTarget && <CloudflareManager key={cloudflareTarget.account.id} account={cloudflareTarget.account} initialKind={cloudflareTarget.kind} onClose={() => setCloudflareTarget(null)} onChanged={refreshMobileAssets} onConfirm={message => confirm({ message })} />}
      {confirmationDialog}
      {member && activeMemberIdentity && <MobileMemberIdentityDialog member={member} identity={activeMemberIdentity} onClose={() => setActiveMemberIdentity(null)} />}
      {esaProductsAccount && (
        <SharedDialog
          title="边缘安全加速"
          subtitle={esaProductsAccount.account_name}
          className="mobile-account-product-dialog"
          onClose={() => setEsaProductsAccount(null)}
          footer={<button type="button" className="secondary" onClick={() => setEsaProductsAccount(null)}>关闭</button>}
        >
          <MobileEsaProducts account={esaProductsAccount} accounts={accounts} onConfirm={message => confirm({ message })} />
        </SharedDialog>
      )}
      {assetDetailTarget && (() => {
        const detail = assetDetailTarget;
        const owner = accountForAsset(detail);
        const typeLabel = assetTypes.find(([type]) => type === detail.resource_type)?.[1]
          ?? resourceLabels[detail.resource_type as keyof typeof resourceLabels]
          ?? detail.resource_type;
        const detailName = assetName(detail);
        const providerInfo = owner ? cloudProvider(owner.cloud_type) : null;
        const consoleUrl = owner?.cloud_type === "aliyun"
          ? "https://home.console.aliyun.com/"
          : owner?.cloud_type === "tencent"
            ? "https://console.cloud.tencent.com/"
            : owner?.cloud_type === "volcengine"
              ? "https://console.volcengine.com/"
              : owner?.cloud_type === "baidu"
                ? "https://console.bce.baidu.com/"
                : owner?.cloud_type === "ctyun"
                  ? "https://console.ctyun.cn/"
                  : owner?.cloud_type === "oracle"
                    ? "https://cloud.oracle.com/"
                    : owner?.cloud_type === "vultr"
                      ? "https://my.vultr.com/"
                      : owner?.cloud_type === "cloudflare"
                        ? "https://dash.cloudflare.com/"
                        : "";
        const sensitiveKeyPattern = /secret|password|passwd|token|private|credential|accesskey|apikey|cookie/i;
        const payloadEntries = Object.entries(detail.payload || {})
          .filter(([key, val]) => !sensitiveKeyPattern.test(key) && val !== null && val !== undefined && val !== "")
          .slice(0, 24);
        const openConsole = () => {
          if (!consoleUrl) return;
          if (runningInTauri) void openUrl(consoleUrl).catch(() => setNotice("打开云厂商控制台失败"));
          else window.open(consoleUrl, "_blank", "noopener,noreferrer");
        };
        return (
          <SharedDialog
            title={detailName}
            subtitle={`${typeLabel}${owner ? ` · ${owner.account_name}` : ""}`}
            size="small"
            className="mobile-asset-detail-dialog"
            onClose={() => setAssetDetailTarget(null)}
            footer={<>
              <button
                type="button"
                className="secondary"
                onClick={() => void navigator.clipboard?.writeText(detail.asset_key).then(() => setNotice("已复制资源标识")).catch(() => setNotice("复制失败"))}
              >
                <Copy size={15} aria-hidden="true" />复制标识
              </button>
              {consoleUrl && (
                <button type="button" className="primary" onClick={openConsole}>
                  <ExternalLink size={15} aria-hidden="true" />云厂商控制台
                </button>
              )}
              <button type="button" className="secondary" onClick={() => setAssetDetailTarget(null)}>关闭</button>
            </>}
          >
            <dl className="mobile-asset-detail-list">
              <div><dt>资源类型</dt><dd>{typeLabel}</dd></div>
              <div><dt>资源标识</dt><dd className="mobile-asset-detail-mono">{detail.asset_key}</dd></div>
              {owner && <div><dt>所属账号</dt><dd>{owner.account_name}{providerInfo ? `（${providerInfo.label}）` : ""}</dd></div>}
              {detail.region_id && <div><dt>地域</dt><dd>{detail.region_id}</dd></div>}
              <div><dt>缓存时间</dt><dd>{new Date(detail.fetched_at).toLocaleString()}</dd></div>
              {payloadEntries.map(([key, value]) => (
                <div key={key}>
                  <dt>{key}</dt>
                  <dd className="mobile-asset-detail-mono">{typeof value === "object" ? JSON.stringify(value) : String(value)}</dd>
                </div>
              ))}
            </dl>
          </SharedDialog>
        );
      })()}
      {mobileQrScannerOpen && (
        <MobileQrScannerOverlay
          onDecoded={(content) => {
            setMobileQrScannerOpen(false);
            setMobileQrResult(content);
          }}
          onClose={() => setMobileQrScannerOpen(false)}
          onNotice={setNotice}
        />
      )}
      {mobileQrResult && <SharedDialog title="识别到二维码" subtitle="请选择接下来要执行的操作" size="small" showResize={false} className="mobile-qr-result-dialog" onClose={closeMobileQrResult} footer={<button type="button" className="secondary" onClick={closeMobileQrResult}>取消</button>}>
        {mobileQrKind(mobileQrResult) === "authenticator" ? <>
          <p>识别到身份验证器二维码。添加前会进入现有验证器流程进行解析和确认。</p>
          <button type="button" className="primary mobile-qr-result-action" onClick={() => { setPendingOtpUri(mobileQrResult); closeMobileQrResult(); sectionOriginRef.current = null; setTab("authenticator"); }}><ShieldCheck size={17} aria-hidden="true" />添加到身份验证器</button>
        </> : mobileQrKind(mobileQrResult) === "transfer" ? <>
          <p>识别到 CloudHub 配置迁移二维码。继续后将请求电脑端确认，并由你选择导入范围。</p>
          <button type="button" className="primary mobile-qr-result-action" onClick={() => { setPendingTransferQr(mobileQrResult); closeMobileQrResult(); setTab("syncReceive"); }}><CloudDownload size={17} aria-hidden="true" />接收电脑配置</button>
        </> : mobileQrKind(mobileQrResult) === "link" ? <>
          <p>识别到网页链接：<strong>{new URL(mobileQrResult).host}</strong></p>
          <button type="button" className="primary mobile-qr-result-action" onClick={() => { const url = new URL(mobileQrResult); if (url.protocol !== "https:" && url.protocol !== "http:") return; if (runningInTauri) { void openUrl(url.toString()).then(closeMobileQrResult).catch(() => setNotice("无法打开此链接，请重试。")); } else { window.open(url.toString(), "_blank", "noopener,noreferrer"); closeMobileQrResult(); } }}><ExternalLink size={17} aria-hidden="true" />打开链接</button>
        </> : <>
          <p>识别到文本二维码（{mobileQrResult.length} 个字符）。为避免直接展示敏感内容，你可以选择复制到剪贴板。</p>
          <button type="button" className="primary mobile-qr-result-action" onClick={() => void copyMobileQrResult()}><FileText size={17} aria-hidden="true" />复制识别内容</button>
        </>}
      </SharedDialog>}
    </main>
  );
}
