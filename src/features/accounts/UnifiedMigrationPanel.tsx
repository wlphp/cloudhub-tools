import { ToastNotice } from "../../shared/ToastNotice";
import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Format, openAppSettings, requestPermissions, scan } from "@tauri-apps/plugin-barcode-scanner";
import { QRCodeSVG } from "qrcode.react";
import { FileArchive, ScanLine, ShieldCheck } from "lucide-react";
import { accountsClient, type SyncImportPreview } from "../../platform/clients/accounts";
import { databaseClient, type DatabaseImportPreview } from "../../platform/clients/database";
import { platformErrorMessage, runningInTauri } from "../../platform/api";
import { SharedDialog } from "../../shared/SharedDialog";
import { DataTransferScope, useTransferCatalog } from "./DataTransferScope";
import { CloudSyncSection } from "./CloudSyncSection";
import { DataImportReview } from "./DataImportReview";
import { restoreResultPresentation } from "./restore-presentation";
import "./sync-transfer.css";

type Props = { mode: "desktop" | "mobile"; mobilePage?: boolean; mobileSection?: "receive" | "backup" | "cloud"; onClose?: () => void; onImported?: () => void; initialPairingUrl?: string; onInitialPairingHandled?: () => void };
const message = (error: unknown) => error && typeof error === "object" && "message" in error
  ? platformErrorMessage(new Error(String(error.message))) : platformErrorMessage(error);

export function UnifiedMigrationPanel({ mode, mobilePage = false, mobileSection, onClose, onImported, initialPairingUrl, onInitialPairingHandled }: Props) {
  const mobile = mode === "mobile";
  const scope = useTransferCatalog(!mobile && runningInTauri);
  const [includeTrash, setIncludeTrash] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [restoreResult, setRestoreResult] = useState<ReturnType<typeof restoreResultPresentation> | null>(null);
  const [ready, setReady] = useState(false);
  const [pairingUrl, setPairingUrl] = useState("");
  const [qrOpen, setQrOpen] = useState(false);
  const [request, setRequest] = useState<{ clientAddress: string; verificationCode: string; deviceId: string; publicKeyFingerprint: string } | null>(null);
  const [preview, setPreview] = useState<SyncImportPreview | null>(null);
  const [sessionId, setSessionId] = useState("");
  const [importTables, setImportTables] = useState<string[]>([]);
  const [backup, setBackup] = useState<DatabaseImportPreview | null>(null);
  const [manualPairingUrl, setManualPairingUrl] = useState("");
  const [password, setPassword] = useState("");
  const [cameraDenied, setCameraDenied] = useState(false);
  const backupInput = useRef<HTMLInputElement>(null);
  const [receiving, setReceiving] = useState(false);
  const initialPairingHandled = useRef(false);

  useEffect(() => {
    if (mobile || !runningInTauri) return;
    let active = true;
    let stop: (() => void) | undefined;
    void listen<NonNullable<typeof request>>("sync-transfer-requested", event => setRequest(event.payload)).then(unlisten => {
      if (active) { stop = unlisten; setReady(true); } else unlisten();
    }).catch(() => setError("无法监听手机授权请求，请重新打开窗口。"));
    return () => { active = false; stop?.(); void accountsClient.cancelSyncTransfer().catch(() => undefined); };
  }, [mobile]);
  useEffect(() => () => { if (sessionId) void accountsClient.cancelQrSyncImport(sessionId).catch(() => undefined); }, [sessionId]);
  useEffect(() => () => { if (backup) void databaseClient.cancelImport(backup.token).catch(() => undefined); }, [backup]);

  async function start() {
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await accountsClient.startSyncTransfer([], [], [], false, [], [], [], [], scope.tables, includeTrash);
      setPairingUrl(result.pairingUrl); setQrOpen(true); setRequest(null);
      setNotice("等待手机扫码；核对请求校验码并批准后发送。二维码 5 分钟后失效。");
    } catch (cause) { setError(message(cause)); } finally { setBusy(false); }
  }
  async function approve(approved: boolean) {
    setBusy(true); setError("");
    try {
      await accountsClient.approveSyncTransfer(approved); setRequest(null); setQrOpen(false); setPairingUrl("");
      setNotice(approved ? "配置已发送，请在手机预览并确认导入。" : "已拒绝请求。");
    } catch (cause) { setError(message(cause)); } finally { setBusy(false); }
  }
  async function cancelTransfer() {
    try { await accountsClient.cancelSyncTransfer(); setPairingUrl(""); setQrOpen(false); setRequest(null); }
    catch (cause) { setError(message(cause)); }
  }
  async function receive(scannedPairingUrl?: string) {
    if (sessionId) {
      setError("请先确认或取消已接收的迁移，再重新扫码。");
      return;
    }
    setReceiving(true);
    setBusy(true); setError(""); setNotice(""); setCameraDenied(false);
    try {
      let pairingUrl = scannedPairingUrl;
      if (!pairingUrl) {
        if (await requestPermissions() !== "granted") { setCameraDenied(true); throw new Error("请在系统设置中允许相机权限。"); }
        const result = await scan({ windowed: false, formats: [Format.QRCode] });
        pairingUrl = result.content?.trim();
      }
      if (!pairingUrl) throw new Error("没有读取到有效二维码。");
      const random = crypto.getRandomValues(new Uint32Array(1));
      const code = String(random[0] % 1_000_000).padStart(6, "0");
      setNotice("请求校验码：" + code + "。请在电脑核对并批准。");
      const received = await accountsClient.fetchSyncTransfer(pairingUrl, code);
      if (received.preview.protocolVersion !== 5) { await accountsClient.cancelQrSyncImport(received.sessionId); throw new Error("请将电脑端升级到支持统一数据迁移的版本后重新扫码。"); }
      setPreview(received.preview); setSessionId(received.sessionId);
      setImportTables((received.preview.categories ?? []).map(item => item.table));
      setNotice("已接收配置，请选择导入范围。已有记录默认保留，缺少的关联配置会一并导入。");
    } catch (cause) { setNotice(""); setError(message(cause)); } finally { setBusy(false); setReceiving(false); }
  }
  useEffect(() => {
    if (!initialPairingUrl || initialPairingHandled.current) return;
    initialPairingHandled.current = true;
    void receive(initialPairingUrl).finally(() => onInitialPairingHandled?.());
  }, [initialPairingUrl]);
  async function importQr() {
    setBusy(true); setError("");
    try {
      const result = await accountsClient.confirmQrSyncImport(sessionId, { transferTables: importTables, accountSyncIds: [], managedHostSyncIds: [], panelSyncIds: [], flowConnectionSyncIds: [], includeDeletions: false });
      setPreview(null); setSessionId(""); setNotice("迁移完成：新增 " + result.added + " 条，更新 " + result.updated + " 条；已有记录已保留。"); onImported?.();
    } catch (cause) { setPreview(null); setSessionId(""); setError(message(cause) + "，请重新扫码重试。"); } finally { setBusy(false); }
  }
  function reviewBackup(value: DatabaseImportPreview) { setError(""); setNotice(""); setRestoreResult(null); setBackup(value); }
  async function selectBackup() {
    setBusy(true); setError("");
    try { const result = await databaseClient.prepareBackupImport(password || undefined); setPassword(""); if (result) reviewBackup(result); }
    catch (cause) { setError(message(cause)); } finally { setBusy(false); }
  }
  async function selectBrowserBackup(file: File) {
    setBusy(true); setError(""); setNotice("");
    try {
      reviewBackup(await databaseClient.prepareBrowserImport(file, password));
      setPassword("");
    } catch (cause) { setError(message(cause)); } finally { setBusy(false); }
  }
  async function restoreBackup(tables?: string[], mode?: "merge" | "overwrite" | "replace", forceRestore = false, includeTrash = false) {
    if (!backup) return;
    setBusy(true); setError("");
    try { setRestoreResult(restoreResultPresentation(await databaseClient.confirmImport(backup.token, tables, mode, forceRestore, includeTrash))); setBackup(null); onImported?.(); }
    catch (cause) { setBackup(null); setError(message(cause) + "，请重新选择备份重试。"); } finally { setBusy(false); }
  }
  const content = <>
    <p className="sync-transfer-intro">{mobile ? mobileSection === "receive" ? "请确保手机与电脑连接在同一个局域网（同一 Wi-Fi / LAN）。扫描电脑端迁移二维码，预览并确认后导入，已有记录默认保留。" : mobileSection === "backup" ? "选择 .chdb 备份文件，预览数据范围后确认恢复。" : mobileSection === "cloud" ? "安全提示：请务必确保所用云端存储（WebDAV / S3 / OSS）自身安全，若无法保证云端安全请勿使用云同步；重要数据请务必设置「云备份密码」加密保护。" : "请确保手机与电脑在同一个局域网扫码接收配置，或导入 .chdb 备份；预览并确认后恢复。" : "请确保手机与电脑连接在同一个局域网（同一 Wi-Fi / LAN）。统一迁移云账号、主机、面板、证书及私钥、流水线、FRP、供应商、AI 配置、备忘录、指纹浏览器配置、验证码种子、云同步渠道、云盘连接、资产自定义信息及外观偏好。排除日志、缓存、设备身份、Codex 登录账号及下载包。扫码仅追加，不删除本地记录。"}</p>
    {mobile ? <>
      <details className="mobile-sync-scope">
        <summary>同步数据范围与恢复规则</summary>
        <p>支持云账号、主机连接、面板与证书、流水线、FRP、AI 与供应商、备忘录、指纹浏览器配置、验证器、云同步渠道、云盘连接、资产收藏与备注、外观偏好。每个云渠道可单独选择范围。</p>
        <p>不包含日志、缓存、设备身份、Codex 登录账号及下载文件。云同步渠道凭据随配置迁移，自动上传保持关闭，可在手机手动上传或下载。恢复不自动挂载云盘或启动桌面进程。</p>
        <p>下载时先选择机器和时间对应的版本，再选择模块。默认追加并保留已有记录；替换仅作用于所选模块，会删除其中备份未包含的本地记录，必须确认后执行。恢复前自动保存本机备份。</p>
      </details>
      {(!mobileSection || mobileSection === "receive") && <section className="mobile-import-card" aria-labelledby="mobile-import-scan-title">
      <div className="mobile-import-heading"><span className="mobile-provider-avatar"><ScanLine size={20} aria-hidden="true" /></span><div><h2 id="mobile-import-scan-title">扫码接收</h2><p>需与电脑处于同一局域网（同一 Wi-Fi），已有记录保留</p></div></div>
      {runningInTauri ? (
        <button type="button" className="primary" disabled={busy} onClick={() => void receive()}><ScanLine size={18} aria-hidden="true" />{busy ? "正在处理…" : "扫码接收电脑配置"}</button>
      ) : (
        <>
          <label className="sync-transfer-backup-password">迁移二维码链接（浏览器调试输入）<input type="text" autoComplete="off" placeholder="粘贴电脑端生成的迁移二维码内容" value={manualPairingUrl} onChange={event => setManualPairingUrl(event.target.value)} disabled={busy} /></label>
          <button type="button" className="primary" disabled={busy || !manualPairingUrl.trim()} onClick={() => void receive(manualPairingUrl.trim())}><ScanLine size={18} aria-hidden="true" />{busy ? "正在处理…" : "解析迁移链接"}</button>
        </>
      )}
      {cameraDenied && <button type="button" className="secondary" onClick={() => void openAppSettings().catch(cause => setError(message(cause)))}>打开相机权限设置</button>}
      {receiving && notice && <ToastNotice message={notice} />}
      {preview && <section className="sync-transfer-preview"><h3>确认导入配置</h3><DataTransferScope categories={preview.categories ?? []} tables={importTables} onChange={setImportTables} disabled={busy} /><p>默认合并并保留已有记录。桌面专属配置保存至手机，手机不执行桌面功能。</p><button className="primary" type="button" disabled={busy || !importTables.length} onClick={() => void importQr()}>确认导入所选配置</button><button type="button" className="secondary" disabled={busy} onClick={() => { void accountsClient.cancelQrSyncImport(sessionId); setPreview(null); setSessionId(""); }}>取消迁移</button></section>}
      </section>}
      {(!mobileSection || mobileSection === "backup") && <section className="mobile-import-card" aria-labelledby="mobile-import-backup-title">
      <div className="mobile-import-heading"><span className="mobile-provider-avatar"><FileArchive size={20} aria-hidden="true" /></span><div><h2 id="mobile-import-backup-title">导入本地备份</h2><p>选择 .chdb 文件，先预览再恢复</p></div></div>
      <label className="sync-transfer-backup-password">备份密码（可选）<input type="password" autoComplete="off" placeholder="仅加密备份需要填写" value={password} onChange={event => setPassword(event.target.value)} disabled={busy} /></label>
      <input ref={backupInput} type="file" accept=".chdb" aria-label="选择电脑备份文件" hidden onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void selectBrowserBackup(file); }} />
      <button type="button" className="secondary" disabled={busy} onClick={() => runningInTauri ? void selectBackup() : backupInput.current?.click()}><FileArchive size={16} aria-hidden="true" />{busy ? "正在处理…" : "选择 .chdb 备份"}</button>
      </section>}
      {(!mobileSection || mobileSection === "cloud") && <CloudSyncSection mobile onRestore={reviewBackup} />}
      {backup && <DataImportReview key={backup.token} preview={backup} busy={busy} onClose={() => setBackup(null)} onConfirm={(tables, mode, force, includeTrash) => void restoreBackup(tables, mode, force, includeTrash)} />}
    </> : <>
      <details className="sync-transfer-scope-details">
        <summary>数据范围<span>已选 {scope.tables.length} 类</span></summary>
        <DataTransferScope categories={scope.categories} tables={scope.tables} onChange={scope.setTables} disabled={busy || !!pairingUrl} />
      </details>
      <label className="data-transfer-check"><input type="checkbox" checked={includeTrash} disabled={busy || !!pairingUrl} onChange={event => setIncludeTrash(event.target.checked)} />包含回收站（默认关闭）</label>
      <p>电脑和手机需要使用相同数据库版本。每次最多 64 MB，较大内容可分模块迁移。</p>
      {scope.error && <p role="alert">{scope.error}</p>}
    </>}
    {error && <ToastNotice message={error} tone="error" />}
    {restoreResult && <section className="mobile-restore-result" role="status"><strong>{restoreResult.summary}</strong>{restoreResult.details.length > 0 && <details><summary>查看模块明细</summary><p>以下为恢复前预览的模块影响，实际执行结果以上方汇总为准。</p>{restoreResult.details.map((detail, index) => <p key={index}>{detail}</p>)}</details>}</section>}
    {!receiving && notice && <ToastNotice message={notice} />}
    {pairingUrl && qrOpen && <SharedDialog sizeStorageKey="features/accounts/unified-migration-panel/unified-migration-panel" title="手机迁移二维码" size="small" className="sync-transfer-qr-dialog" bodyClassName="sync-transfer-qr-body" closeDisabled={busy} onClose={() => setQrOpen(false)} footer={<><button type="button" className="secondary" disabled={busy} onClick={() => setQrOpen(false)}>暂时关闭</button><button type="button" className="danger" disabled={busy} onClick={() => void cancelTransfer()}>取消本次迁移</button></>}><QRCodeSVG value={pairingUrl} size={220} level="M" title="手机迁移二维码" />{!request && <p role="status" aria-live="polite">请用 CloudHub 手机 App 顶部“扫一扫”扫描，并选择“接收电脑配置”；系统相机或微信扫码不会发起授权。手机请求到达后，电脑会弹出确认。若手机提示连接失败，请确认两台设备在同一 Wi-Fi/LAN。</p>}</SharedDialog>}
    {pairingUrl && request && <SharedDialog sizeStorageKey="features/accounts/unified-migration-panel/unified-migration-panel/2" title="手机迁移授权请求" subtitle="请核对请求校验码与设备信息，再决定是否发送数据。" size="small" role="alertdialog" className="sync-transfer-approval-dialog" closeDisabled={busy} onClose={() => {}} footer={<><button type="button" className="secondary" disabled={busy} onClick={() => void approve(false)}>拒绝</button><button type="button" className="primary" disabled={busy} onClick={() => void approve(true)}>批准并发送</button></>}><div className="sync-transfer-approval"><strong>手机请求接收配置</strong><p>请求校验码：{request.verificationCode}</p><p>设备：{request.deviceId}<br />指纹：{request.publicKeyFingerprint}<br />地址：{request.clientAddress}</p></div></SharedDialog>}
  </>;
  return mobile ? <section className={`sync-transfer-panel sync-transfer-mobile${mobilePage ? " sync-transfer-mobile-page" : ""}`} aria-label="数据迁移">{content}</section> : <SharedDialog sizeStorageKey="features/accounts/unified-migration-panel/unified-migration-panel/3" title="迁移到手机" icon={<ShieldCheck size={18} />} className="sync-transfer-panel sync-transfer-desktop ide-theme" bodyClassName="sync-transfer-dialog-body" defaultExpanded busy={busy} closeDisabled={busy} onClose={() => onClose?.()} footer={<><small>已选 {scope.tables.length} 类数据</small><button type="button" className="secondary" disabled={busy} onClick={onClose}>关闭</button><button type="button" className="primary" disabled={busy || !ready || !scope.tables.length} onClick={() => pairingUrl ? setQrOpen(true) : void start()}>{busy ? "正在准备…" : pairingUrl ? "显示迁移二维码" : "生成迁移二维码"}</button></>}><div className="sync-transfer-dialog-content">{content}</div></SharedDialog>;
}
