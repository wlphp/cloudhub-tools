import { useCallback, useEffect, useState } from "react";
import { ExternalLink, RefreshCw, ShieldCheck } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { runningInTauri } from "../platform/api";
import { resourcesClient } from "../platform/clients";
import type { Account, LocalAsset } from "../shared/types";
import { EsaCertificateDialog } from "../features/certificates/EsaCertificateDialog";

export function MobileEsaProducts({ account, accounts, onConfirm }: { account: Account; accounts: Account[]; onConfirm: (message: string) => Promise<boolean> }) {
  const [assets, setAssets] = useState<LocalAsset[]>([]);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState("");
  const [siteId, setSiteId] = useState<number | null>(null);
  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const result = await resourcesClient.listLocal({ accountId: account.id });
      setAssets(result.filter(asset => asset.account_id === account.id));
      setNotice("");
    } catch (error) { setNotice(error instanceof Error ? error.message : "读取边缘安全加速缓存失败"); }
    finally { setLoading(false); }
  }, [account.id]);
  useEffect(() => { void refresh(); }, [refresh]);
  const sites = assets.filter(asset => asset.resource_type === "esa");
  const consoleUrl = account.cloud_type === "tencent"
    ? "https://console.cloud.tencent.com/edgeone"
    : account.cloud_type === "volcengine"
      ? "https://console.volcengine.com/cdn/"
      : "https://esa.console.aliyun.com/";
  const openConsole = () => {
    if (runningInTauri) void openUrl(consoleUrl).catch(() => setNotice("打开云厂商控制台失败"));
    else window.open(consoleUrl, "_blank", "noopener,noreferrer");
  };
  const formatStatus = (raw: unknown) => {
    const value = String(raw ?? "").trim();
    const key = value.toLowerCase();
    if (key === "active" || key === "online" || key === "normal" || key === "running") {
      return { label: "正常运行", tone: "is-active" };
    }
    if (key === "pending" || key === "verifying" || key === "configuring") {
      return { label: "配置中", tone: "is-pending" };
    }
    if (!value) return { label: "状态未知", tone: "is-muted" };
    return { label: value, tone: "is-muted" };
  };
  return <div className="mobile-esa-panel">
    <div className="mobile-esa-toolbar">
      <span className="mobile-esa-count">{loading ? "正在读取…" : `共 ${sites.length} 个站点`}</span>
      <button type="button" className="mobile-esa-refresh" disabled={loading} onClick={() => void refresh()}>
        <RefreshCw size={14} className={loading ? "mobile-spin" : undefined} aria-hidden="true" />
        <span>{loading ? "刷新中…" : "刷新"}</span>
      </button>
    </div>
    {notice && <p className="mobile-notice" role="status">{notice}</p>}
    {loading ? <p className="mobile-esa-empty" role="status">正在读取站点缓存…</p> : !sites.length ? <p className="mobile-esa-empty">暂无缓存站点，请通过账号的“获取资产”同步。</p> : <div className="mobile-esa-list">{sites.map(site => {
      const id = Number(site.payload.SiteId ?? site.payload.siteId ?? site.asset_key);
      const name = String(site.payload.SiteName ?? site.payload.siteName ?? site.payload.Domain ?? site.payload.DomainName ?? site.payload.name ?? site.asset_key);
      const canManageCert = account.cloud_type === "aliyun" && Number.isSafeInteger(id) && id > 0;
      const status = formatStatus(site.payload.Status ?? site.payload.status);
      return <article className="mobile-esa-item" key={site.asset_key}>
        <div className="mobile-esa-item-head">
          <span className="mobile-esa-item-icon" aria-hidden="true"><ShieldCheck size={16} /></span>
          <div className="mobile-esa-item-copy">
            <strong>{name}</strong>
            <span className={`mobile-esa-status ${status.tone}`}><i aria-hidden="true" />{status.label}</span>
          </div>
        </div>
        <div className="mobile-esa-item-actions">
          {canManageCert && <button type="button" className="mobile-esa-btn is-primary" onClick={() => setSiteId(id)}>证书管理</button>}
          <button type="button" className="mobile-esa-btn" onClick={openConsole}><ExternalLink size={13} aria-hidden="true" />控制台</button>
        </div>
      </article>;
    })}</div>}
    {siteId !== null && <EsaCertificateDialog account={account} siteId={siteId} accounts={accounts} localAssets={assets} onClose={() => setSiteId(null)} onStatus={setNotice} onConfirm={onConfirm} />}
  </div>;
}
