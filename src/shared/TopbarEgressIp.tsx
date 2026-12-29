import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Globe, RefreshCw } from "lucide-react";
import { ipLocationClient, type EgressProbeItem } from "../platform/clients/ip-location";

const TOPBAR_EGRESS_STORAGE_KEY = "cloudhub.topbar.egressIpEnabled";

type PrimaryEgress = {
  ip: string;
  location: string;
  isp: string;
};

function readInitialEnabled(): boolean {
  try {
    return localStorage.getItem(TOPBAR_EGRESS_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function saveEnabled(enabled: boolean) {
  try {
    if (enabled) localStorage.setItem(TOPBAR_EGRESS_STORAGE_KEY, "1");
    else localStorage.removeItem(TOPBAR_EGRESS_STORAGE_KEY);
  } catch {
    /* ignore storage failures */
  }
}

function pickPrimary(items: EgressProbeItem[]): PrimaryEgress | null {
  const counts = new Map<string, { count: number; location: string; isp: string }>();
  for (const item of items) {
    const ip = item.ok ? item.ip?.trim() : "";
    if (!ip) continue;
    const loc = item.location?.trim() || "";
    const isp = item.isp?.trim() || "";
    const existing = counts.get(ip);
    if (existing) {
      existing.count += 1;
      if (!existing.location && loc) existing.location = loc;
      if (!existing.isp && isp) existing.isp = isp;
    } else {
      counts.set(ip, { count: 1, location: loc, isp });
    }
  }
  let bestIp = "";
  let best: { count: number; location: string; isp: string } | null = null;
  for (const [ip, entry] of counts.entries()) {
    if (!best || entry.count > best.count) {
      bestIp = ip;
      best = entry;
    }
  }
  return best ? { ip: bestIp, location: best.location, isp: best.isp } : null;
}

async function enrichLocation(entry: PrimaryEgress | null): Promise<PrimaryEgress | null> {
  if (!entry || entry.location) return entry;
  try {
    const res = await ipLocationClient.query(entry.ip);
    const loc = res.location;
    const display =
      loc?.display?.trim() ||
      [loc?.country, loc?.province, loc?.city].filter((part): part is string => Boolean(part?.trim())).join(" ");
    const isp = entry.isp || loc?.isp?.trim() || "";
    return { ...entry, location: display || "", isp };
  } catch {
    return entry;
  }
}

function formatTooltip(label: string | null, entry: PrimaryEgress): string {
  const parts = [label ? `${label}出口` : "当前出口", entry.ip];
  if (entry.location) parts.push(entry.location);
  if (entry.isp) parts.push(entry.isp);
  parts.push("点击复制 IP");
  return parts.join(" · ");
}

export function TopbarEgressIp() {
  const [enabled, setEnabled] = useState<boolean>(readInitialEnabled);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [domestic, setDomestic] = useState<PrimaryEgress | null>(null);
  const [overseas, setOverseas] = useState<PrimaryEgress | null>(null);
  const [copiedIp, setCopiedIp] = useState<string | null>(null);
  const seqRef = useRef(0);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    seqRef.current += 1;
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
  }, []);

  const probe = useCallback(async () => {
    const seq = ++seqRef.current;
    setLoading(true);
    setError(null);
    try {
      const report = await ipLocationClient.probeEgress();
      if (seqRef.current !== seq) return;
      const domRaw = pickPrimary(report.results.filter(item => item.region === "domestic"));
      const ovsRaw = pickPrimary(report.results.filter(item => item.region === "overseas"));
      if (!domRaw && !ovsRaw) {
        setDomestic(null);
        setOverseas(null);
        setError("未获取到出口 IP");
        return;
      }
      const [dom, ovs] = await Promise.all([
        enrichLocation(domRaw),
        ovsRaw && domRaw && ovsRaw.ip === domRaw.ip ? Promise.resolve(null) : enrichLocation(ovsRaw),
      ]);
      if (seqRef.current !== seq) return;
      if (ovsRaw && domRaw && ovsRaw.ip === domRaw.ip) {
        setDomestic(dom);
        setOverseas(dom);
      } else {
        setDomestic(dom);
        setOverseas(ovs);
      }
    } catch (reason) {
      if (seqRef.current !== seq) return;
      setError(reason instanceof Error ? reason.message : "查询出口 IP 失败");
    } finally {
      if (seqRef.current === seq) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (enabled) {
      void probe();
    } else {
      seqRef.current += 1;
      setLoading(false);
      setError(null);
    }
  }, [enabled, probe]);

  function toggleEnabled() {
    setEnabled(prev => {
      const next = !prev;
      saveEnabled(next);
      return next;
    });
  }

  async function copyIp(ip: string) {
    try {
      await navigator.clipboard.writeText(ip);
      setCopiedIp(ip);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedIp(null);
      }, 1600);
    } catch {
      /* ignore clipboard error */
    }
  }

  const isSplit = Boolean(domestic && overseas && domestic.ip !== overseas.ip);
  const singleEntry = domestic ?? overseas;

  return (
    <div
      className={`topbar-egress-ip${enabled ? " is-enabled" : ""}`}
      onMouseDown={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()}
    >
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        aria-label="顶部出口 IP 与归属地查询开关"
        className={`topbar-egress-toggle${enabled ? " is-on" : ""}`}
        title={enabled ? "关闭出口 IP 显示" : "开启当前流量出口 IP 与归属地查询"}
        onClick={toggleEnabled}
      >
        <Globe size={11} aria-hidden="true" />
        <span className="topbar-egress-label">出口 IP</span>
        <span className="topbar-egress-switch" aria-hidden="true">
          <span className="topbar-egress-thumb" />
        </span>
      </button>

      {enabled && (
        <div className="topbar-egress-info">
          {loading ? (
            <span className="topbar-egress-status is-loading">{singleEntry ? "更新中…" : "查询中…"}</span>
          ) : error && !singleEntry ? (
            <span className="topbar-egress-error" title={error}>查询失败</span>
          ) : isSplit && domestic && overseas ? (
            <>
              <button
                type="button"
                className="topbar-egress-chip"
                title={formatTooltip("国内", domestic)}
                onClick={() => void copyIp(domestic.ip)}
              >
                <span className="topbar-egress-tag">国内</span>
                <code>{domestic.ip}</code>
                {domestic.location && <span className="topbar-egress-loc">{domestic.location}</span>}
                {copiedIp === domestic.ip && <Check size={10} className="topbar-egress-copied" aria-hidden="true" />}
              </button>
              <button
                type="button"
                className="topbar-egress-chip"
                title={formatTooltip("海外", overseas)}
                onClick={() => void copyIp(overseas.ip)}
              >
                <span className="topbar-egress-tag is-overseas">海外</span>
                <code>{overseas.ip}</code>
                {overseas.location && <span className="topbar-egress-loc">{overseas.location}</span>}
                {copiedIp === overseas.ip && <Check size={10} className="topbar-egress-copied" aria-hidden="true" />}
              </button>
            </>
          ) : singleEntry ? (
            <button
              type="button"
              className="topbar-egress-chip"
              title={formatTooltip(null, singleEntry)}
              onClick={() => void copyIp(singleEntry.ip)}
            >
              <code>{singleEntry.ip}</code>
              {singleEntry.location && <span className="topbar-egress-loc">{singleEntry.location}</span>}
              {copiedIp === singleEntry.ip && <Check size={10} className="topbar-egress-copied" aria-hidden="true" />}
            </button>
          ) : null}
          <button
            type="button"
            className="topbar-egress-refresh"
            aria-label="刷新出口 IP"
            title="刷新当前流量出口 IP 与归属地"
            disabled={loading}
            onClick={() => void probe()}
          >
            <RefreshCw size={11} className={loading ? "is-spinning" : undefined} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
