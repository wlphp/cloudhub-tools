import { useEffect, useState } from "react";
import { Building2, Check, ChevronRight, Clock3, Compass, Copy, Globe2, MapPin, RefreshCw, Trash2 } from "lucide-react";
import { locationAddress, useIpLocations, queryLocation as query, removeLocation } from "./ip-location-store";
import { SharedDialog } from "../../shared/SharedDialog";
import { ConfirmDialog } from "../../shared/ConfirmDialog";
import "./ip-location.css";

function textValue(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function formatCheckedAt(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "暂无";
  const date = new Date(value * 1000);
  if (Number.isNaN(date.getTime())) return "暂无";
  return date.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function formatCoordinate(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string" && value.trim()) return value.trim();
  return "";
}

export function IpLocation({ ip }: { ip: string }) {
  const address = locationAddress(ip);
  const store = useIpLocations();
  const state = store.entries.get(address);
  const [open, setOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [copiedField, setCopiedField] = useState<"ip" | "coords" | "request" | null>(null);

  useEffect(() => {
    if (!copiedField) return;
    const timer = window.setTimeout(() => setCopiedField(null), 1600);
    return () => window.clearTimeout(timer);
  }, [copiedField]);

  if (!address || address === "-") return null;
  const data = state?.data;
  const loading = state?.loading || (!store.ready && !store.error);
  const error = state?.error || store.error;
  const location = data?.location;
  const country = textValue(location?.country);
  const province = textValue(location?.province);
  const city = textValue(location?.city);
  const isp = textValue(location?.isp);
  const latitude = formatCoordinate(location?.latitude);
  const longitude = formatCoordinate(location?.longitude);
  const coordsText = latitude && longitude ? `${latitude}, ${longitude}` : "";
  const requestId = textValue(data?.request_id);
  const checkedAtText = formatCheckedAt(data?.checked_at);

  const summary = data ? data.found
    ? textValue(location?.display) || [province, city, isp].filter(Boolean).join("/") || country || "暂无归属地信息"
    : "未收录或为内网 / 保留地址" : "";

  const copyText = async (field: "ip" | "coords" | "request", content: string) => {
    if (!content) return;
    try {
      await navigator.clipboard.writeText(content);
      setCopiedField(field);
    } catch {
      /* 忽略剪贴板不可用异常 */
    }
  };

  return <div className="ip-location-row">
    <div className="ip-location-summary" aria-live="polite" aria-busy={loading}>
      {data ? <><span className="ip-location-result" title={summary}><MapPin size={12} aria-hidden="true" /><span>{summary}</span></span><button type="button" className="ip-location-action" onClick={() => setOpen(true)} aria-label={`查看 ${address} 的归属地详情`}>查看</button></>
        : <button type="button" className="ip-location-action" disabled={loading || store.batch.phase === "running"} title={store.batch.phase === "running" ? "正在按列表顺序获取，请等待批量任务结束" : "使用宝塔查询此 IP 的归属地"} onClick={() => void query(address)}>{loading ? <RefreshCw size={12} className="spin" aria-hidden="true" /> : <MapPin size={12} aria-hidden="true" />}{loading ? "获取中…" : error ? "重新获取归属地" : "一键获取归属地"}</button>}
    </div>
    {error && <small role="alert" className="ip-location-error">{error}</small>}
    {open && <SharedDialog
      size="small"
      sizeStorageKey="features/servers/ip-location/ip-location-v2"
      title="IP 归属地详情"
      subtitle="已保存到本地 SQLite，删除缓存前不会重复查询"
      icon={<MapPin size={18} aria-hidden="true" />}
      className="ip-location-dialog"
      footerClassName="ip-location-dialog-footer"
      onClose={() => setOpen(false)}
      busy={loading}
      footer={
        <>
          <button
            type="button"
            className="secondary ip-location-delete-btn"
            disabled={loading || store.batch.phase === "running"}
            onClick={() => setConfirmDelete(true)}
          >
            <Trash2 size={14} aria-hidden="true" />
            删除归属地缓存
          </button>
          <button type="button" className="secondary" onClick={() => setOpen(false)}>关闭</button>
        </>
      }
    >
      {error && <p className="ip-location-alert" role="alert">{error}，当前保留上次查询结果。</p>}
      <div className="ip-location-hero" aria-live="polite">
        <div className="ip-location-hero-main">
          <span className="ip-location-hero-icon" aria-hidden="true"><MapPin size={18} /></span>
          <div className="ip-location-hero-copy">
            <h3 className="ip-location-hero-title">{summary}</h3>
            <div className="ip-location-hero-ip">
              <code>{address}</code>
              <button
                type="button"
                className={`ip-location-copy-btn${copiedField === "ip" ? " is-copied" : ""}`}
                title="复制 IP 地址"
                aria-label="复制 IP 地址"
                onClick={() => void copyText("ip", address)}
              >
                {copiedField === "ip" ? <><Check size={11} aria-hidden="true" />已复制</> : <><Copy size={11} aria-hidden="true" />复制</>}
              </button>
            </div>
          </div>
        </div>
        {data && (
          <span className={`ip-location-status-pill${data.found ? " is-found" : ""}`}>
            <i aria-hidden="true" />
            {data.found ? "已收录" : "未收录"}
          </span>
        )}
      </div>

      {data && (
        <>
          <div className="ip-location-grid">
            <div className="ip-location-metric">
              <span className="ip-location-metric-label"><Globe2 size={12} aria-hidden="true" />国家 / 地区</span>
              <span className={`ip-location-metric-value${country ? "" : " is-muted"}`}>{country || "暂无"}</span>
            </div>
            <div className="ip-location-metric">
              <span className="ip-location-metric-label"><Building2 size={12} aria-hidden="true" />运营商</span>
              <span className={`ip-location-metric-value${isp ? "" : " is-muted"}`}>{isp || "暂无"}</span>
            </div>
            <div className="ip-location-metric">
              <span className="ip-location-metric-label"><MapPin size={12} aria-hidden="true" />省份</span>
              <span className={`ip-location-metric-value${province ? "" : " is-muted"}`}>{province || "暂无"}</span>
            </div>
            <div className="ip-location-metric">
              <span className="ip-location-metric-label"><MapPin size={12} aria-hidden="true" />城市</span>
              <span className={`ip-location-metric-value${city ? "" : " is-muted"}`}>{city || "暂无"}</span>
            </div>
            <div className="ip-location-metric is-wide">
              <span className="ip-location-metric-label"><Compass size={12} aria-hidden="true" />经纬度坐标（纬度, 经度）</span>
              <div className="ip-location-metric-value-row">
                <span className={`ip-location-metric-value is-mono${coordsText ? "" : " is-muted"}`}>{coordsText || "暂无坐标信息"}</span>
                {coordsText && (
                  <button
                    type="button"
                    className={`ip-location-copy-btn${copiedField === "coords" ? " is-copied" : ""}`}
                    title="复制经纬度坐标"
                    aria-label="复制经纬度坐标"
                    onClick={() => void copyText("coords", coordsText)}
                  >
                    {copiedField === "coords" ? <><Check size={11} aria-hidden="true" />已复制</> : <><Copy size={11} aria-hidden="true" />复制</>}
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="ip-location-meta-bar">
            <div className="ip-location-meta-item">
              <span><Clock3 size={11} aria-hidden="true" style={{ verticalAlign: "-1px", marginRight: 4 }} />查询时间</span>
              <div className="ip-location-meta-value">
                <strong title={checkedAtText}>{checkedAtText}</strong>
              </div>
            </div>
            <div className="ip-location-meta-item">
              <span>请求编号</span>
              <div className="ip-location-meta-value">
                <strong className="is-mono" title={requestId || "暂无"}>{requestId || "暂无"}</strong>
                {requestId && (
                  <button
                    type="button"
                    className={`ip-location-copy-btn${copiedField === "request" ? " is-copied" : ""}`}
                    title="复制请求编号"
                    aria-label="复制请求编号"
                    onClick={() => void copyText("request", requestId)}
                  >
                    {copiedField === "request" ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
                  </button>
                )}
              </div>
            </div>
          </div>

          <details className="ip-location-raw">
            <summary><ChevronRight size={13} aria-hidden="true" />接口原始返回</summary>
            <pre>{JSON.stringify(data, null, 2)}</pre>
          </details>
        </>
      )}
    </SharedDialog>}
    {confirmDelete && <ConfirmDialog title="删除归属地缓存" message="确认删除此 IP 的本地归属地记录吗？所有使用此 IP 的卡片都会清除归属地，之后可手动重新获取。" confirmLabel="删除缓存" busy={loading} error={state?.error} onResolve={confirmed => {
      if (!confirmed) { setConfirmDelete(false); return; }
      void removeLocation(address).then(removed => { if (removed) { setConfirmDelete(false); setOpen(false); } });
    }} />}
  </div>;
}
