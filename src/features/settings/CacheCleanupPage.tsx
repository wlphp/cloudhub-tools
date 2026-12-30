import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, RefreshCw, Trash2 } from "lucide-react";
import { platformErrorMessage, runningInTauri } from "../../platform/api";
import { appClient, type AppCacheItem, type AppCacheSummary } from "../../platform/clients/app";
import "./cache-cleanup.css";

const CLEANABLE_STORAGE_KEY_PATTERN = /(history|cache|recent|filter|search|dismissed|notice|probe|preview|draft|temp|tmp)/i;

export function formatCacheBytes(bytes: number): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (safe < 1024) return `${Math.round(safe)} B`;
  const kb = safe / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 1 : 2)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb >= 100 ? 1 : 2)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

function utf8ByteLength(value: string): number {
  try {
    return new TextEncoder().encode(value).length;
  } catch {
    return value.length * 2;
  }
}

interface BrowserStorageScan {
  cleanableKeys: string[];
  cleanableBytes: number;
  sessionBytes: number;
  sessionCount: number;
  protectedBytes: number;
  protectedCount: number;
}

function scanBrowserStorage(): BrowserStorageScan {
  const cleanableKeys: string[] = [];
  let cleanableBytes = 0;
  let protectedBytes = 0;
  let protectedCount = 0;
  try {
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (!key) continue;
      const val = window.localStorage.getItem(key) ?? "";
      const size = utf8ByteLength(key) + utf8ByteLength(val);
      if (CLEANABLE_STORAGE_KEY_PATTERN.test(key)) {
        cleanableKeys.push(key);
        cleanableBytes += size;
      } else {
        protectedBytes += size;
        protectedCount += 1;
      }
    }
  } catch {
    // ignore storage access errors
  }
  let sessionBytes = 0;
  let sessionCount = 0;
  try {
    for (let i = 0; i < window.sessionStorage.length; i++) {
      const key = window.sessionStorage.key(i);
      if (!key) continue;
      const val = window.sessionStorage.getItem(key) ?? "";
      sessionBytes += utf8ByteLength(key) + utf8ByteLength(val);
      sessionCount += 1;
    }
  } catch {
    // ignore storage access errors
  }
  return {
    cleanableKeys,
    cleanableBytes,
    sessionBytes,
    sessionCount,
    protectedBytes,
    protectedCount,
  };
}

export async function loadCombinedCacheSummary(): Promise<AppCacheSummary> {
  const browser = scanBrowserStorage();
  let backend: AppCacheSummary = {
    cleanableBytes: 0,
    protectedBytes: 0,
    cleanableItems: [],
    protectedItems: [],
  };
  if (runningInTauri) {
    try {
      backend = await appClient.cacheSummary();
    } catch {
      // fallback to browser-only stats if native command unavailable
    }
  }

  const cleanableItems: AppCacheItem[] = [...backend.cleanableItems];
  if (browser.cleanableBytes > 0 || browser.cleanableKeys.length > 0) {
    cleanableItems.push({
      id: "browser_temp_cache",
      title: `界面临时缓存（${browser.cleanableKeys.length} 项）`,
      description: "筛选记录、历史输入与临时提示状态缓存",
      sizeBytes: browser.cleanableBytes,
      count: browser.cleanableKeys.length,
      cleanable: true,
    });
  }
  if (browser.sessionBytes > 0 || browser.sessionCount > 0) {
    cleanableItems.push({
      id: "browser_session_cache",
      title: `会话临时缓存（${browser.sessionCount} 项）`,
      description: "当前会话期间生成的页面临时数据",
      sizeBytes: browser.sessionBytes,
      count: browser.sessionCount,
      cleanable: true,
    });
  }

  const protectedItems: AppCacheItem[] = [...backend.protectedItems];
  if (browser.protectedBytes > 0 || browser.protectedCount > 0) {
    protectedItems.push({
      id: "browser_preferences",
      title: `登录与界面偏好（${browser.protectedCount} 项）`,
      description: "主题外观、触感反馈、布局与登录状态（清理缓存时保留）",
      sizeBytes: browser.protectedBytes,
      count: browser.protectedCount,
      cleanable: false,
    });
  }

  const cleanableBytes = cleanableItems.reduce((sum, item) => sum + item.sizeBytes, 0);
  const protectedBytes = protectedItems.reduce((sum, item) => sum + item.sizeBytes, 0);

  return {
    cleanableBytes,
    protectedBytes,
    cleanableItems,
    protectedItems,
  };
}

export function CacheCleanupPage({
  mobile = false,
  onSummaryChange,
  onStatus,
}: {
  mobile?: boolean;
  onSummaryChange?: (summary: AppCacheSummary) => void;
  onStatus?: (message: string) => void;
}) {
  const [summary, setSummary] = useState<AppCacheSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [clearing, setClearing] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const next = await loadCombinedCacheSummary();
      setSummary(next);
      onSummaryChange?.(next);
    } catch (reason) {
      setError(platformErrorMessage(reason, "读取本地缓存占用失败"));
    } finally {
      setLoading(false);
    }
  }, [onSummaryChange]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function clearAll(targetIds?: string[]) {
    if (!summary || clearing) return;
    setClearing(true);
    setError("");
    setNotice("");
    try {
      const selectedSet = targetIds?.length
        ? new Set(targetIds)
        : new Set(summary.cleanableItems.map(item => item.id));
      let browserClearedBytes = 0;

      if (selectedSet.has("browser_temp_cache")) {
        const scan = scanBrowserStorage();
        for (const key of scan.cleanableKeys) {
          try { window.localStorage.removeItem(key); } catch { /* ignore */ }
        }
        browserClearedBytes += scan.cleanableBytes;
      }
      if (selectedSet.has("browser_session_cache")) {
        const scan = scanBrowserStorage();
        try { window.sessionStorage.clear(); } catch { /* ignore */ }
        browserClearedBytes += scan.sessionBytes;
      }

      const backendIds = summary.cleanableItems
        .filter(item => selectedSet.has(item.id) && !item.id.startsWith("browser_"))
        .map(item => item.id);

      let backendClearedBytes = 0;
      if (runningInTauri && backendIds.length > 0) {
        const result = await appClient.clearCache(backendIds);
        backendClearedBytes = result.clearedBytes;
      }

      const totalCleared = browserClearedBytes + backendClearedBytes;
      const next = await loadCombinedCacheSummary();
      setSummary(next);
      onSummaryChange?.(next);
      const msg = totalCleared > 0
        ? `已释放 ${formatCacheBytes(totalCleared)} 缓存空间`
        : "缓存已清理完成";
      setNotice(msg);
      onStatus?.(msg);
    } catch (reason) {
      setError(platformErrorMessage(reason, "清理缓存失败，请重试"));
    } finally {
      setClearing(false);
    }
  }

  const cleanableBytes = summary?.cleanableBytes ?? 0;
  const protectedBytes = summary?.protectedBytes ?? 0;
  const totalBytes = cleanableBytes + protectedBytes;
  const cleanableRatio = totalBytes > 0 ? Math.min(1, Math.max(0, cleanableBytes / totalBytes)) : 0;
  const protectedRatio = totalBytes > 0 ? Math.max(0, 1 - cleanableRatio) : 0;

  // SVG donut geometry
  const radius = 58;
  const circumference = 2 * Math.PI * radius;
  const cleanableDash = cleanableRatio * circumference;
  const protectedDash = protectedRatio * circumference;

  const renderDonut = (sizeClass?: string) => (
    <div className={`cache-donut-wrap${sizeClass ? ` ${sizeClass}` : ""}`}>
      <svg className="cache-donut-svg" viewBox="0 0 144 144" aria-hidden="true">
        <circle
          className="cache-donut-track"
          cx="72"
          cy="72"
          r={radius}
          fill="none"
          strokeWidth="12"
        />
        {totalBytes > 0 && protectedDash > 0 && (
          <circle
            className="cache-donut-protected"
            cx="72"
            cy="72"
            r={radius}
            fill="none"
            strokeWidth="12"
            strokeDasharray={`${protectedDash} ${circumference}`}
            strokeDashoffset={-cleanableDash}
            transform="rotate(-90 72 72)"
          />
        )}
        {totalBytes > 0 && cleanableDash > 0 && (
          <circle
            className="cache-donut-cleanable"
            cx="72"
            cy="72"
            r={radius}
            fill="none"
            strokeWidth="12"
            strokeLinecap={cleanableRatio < 0.99 ? "butt" : "round"}
            strokeDasharray={`${cleanableDash} ${circumference}`}
            transform="rotate(-90 72 72)"
          />
        )}
      </svg>
      <div className="cache-donut-center">
        <span className="cache-donut-badge">可清理</span>
        <strong className="cache-donut-value">
          {loading && !summary ? "统计中…" : formatCacheBytes(cleanableBytes)}
        </strong>
        <span className="cache-donut-total">
          共占用 {formatCacheBytes(totalBytes)}
        </span>
      </div>
    </div>
  );

  const renderDistribution = () => (
    <div className="cache-distribution-box">
      <div className="cache-distribution-head">
        <span>本地存储分布</span>
        <span className="cache-distribution-total">{formatCacheBytes(totalBytes)}</span>
      </div>
      <div className="cache-distribution-bar" role="presentation">
        <span
          className="cache-bar-cleanable"
          style={{ width: `${(cleanableRatio * 100).toFixed(2)}%` }}
        />
        <span
          className="cache-bar-protected"
          style={{ width: `${(protectedRatio * 100).toFixed(2)}%` }}
        />
      </div>
      <div className="cache-distribution-legend">
        <span className="cache-legend-item">
          <i className="cache-dot is-cleanable" aria-hidden="true" />
          <span>可清理缓存</span>
          <strong>{formatCacheBytes(cleanableBytes)}</strong>
        </span>
        <span className="cache-legend-item">
          <i className="cache-dot is-protected" aria-hidden="true" />
          <span>受保护数据</span>
          <strong>{formatCacheBytes(protectedBytes)}</strong>
        </span>
      </div>
    </div>
  );

  const renderCleanableGroup = () => (
    <section className="cache-group-section" aria-label="可清理缓存项">
      <div className="cache-group-head">
        <h3>可清理缓存项 ({summary?.cleanableItems.length ?? 0})</h3>
        <span>{formatCacheBytes(cleanableBytes)}</span>
      </div>
      <div className="cache-group-card">
        {!summary || summary.cleanableItems.length === 0 ? (
          <div className="cache-empty-row">当前很干净，没有可清理的临时缓存</div>
        ) : (
          summary.cleanableItems.map(item => (
            <div key={item.id} className="cache-item-row">
              <i className="cache-dot is-cleanable" aria-hidden="true" />
              <div className="cache-item-copy">
                <strong>{item.title}</strong>
                <small>{item.description}</small>
              </div>
              <button
                type="button"
                className="cache-size-pill is-cleanable"
                disabled={clearing}
                onClick={() => void clearAll([item.id])}
                title={`点击单独清理「${item.title}」`}
              >
                {formatCacheBytes(item.sizeBytes)}
              </button>
            </div>
          ))
        )}
      </div>
    </section>
  );

  const renderProtectedGroup = () => (
    <section className="cache-group-section" aria-label="受保护数据">
      <div className="cache-group-head">
        <h3>受保护数据 ({summary?.protectedItems.length ?? 0})</h3>
        <span>{formatCacheBytes(protectedBytes)}</span>
      </div>
      <div className="cache-group-card">
        {!summary || summary.protectedItems.length === 0 ? (
          <div className="cache-empty-row">暂无受保护数据记录</div>
        ) : (
          summary.protectedItems.map(item => (
            <div key={item.id} className="cache-item-row">
              <i className="cache-dot is-protected" aria-hidden="true" />
              <div className="cache-item-copy">
                <strong>{item.title}</strong>
                <small>{item.description}</small>
              </div>
              <span className="cache-size-pill is-protected">
                {formatCacheBytes(item.sizeBytes)}
              </span>
            </div>
          ))
        )}
      </div>
    </section>
  );

  if (!mobile) {
    return (
      <div className="cache-cleanup-page is-desktop">
        <section className="data-settings-section" aria-label="本地存储与缓存概览">
          <div className="data-settings-panel cache-desktop-overview">
            <div className="cache-desktop-banner-head">
              <div>
                <h3>本地存储与缓存管理</h3>
                <p>清理临时文件、运行日志与界面临时缓存，不会退出登录或删除云账号、验证器与核心数据库。</p>
              </div>
              <div className="cache-desktop-actions">
                <button
                  type="button"
                  className="secondary cache-desktop-btn"
                  disabled={loading || clearing}
                  onClick={() => void refresh()}
                  title="重新统计缓存占用"
                >
                  <RefreshCw size={14} className={loading ? "is-spinning" : undefined} aria-hidden="true" />
                  <span>重新统计</span>
                </button>
                <button
                  type="button"
                  className="primary cache-desktop-btn"
                  disabled={loading || clearing || !summary || summary.cleanableItems.length === 0}
                  onClick={() => void clearAll()}
                >
                  <Trash2 size={14} aria-hidden="true" />
                  <span>
                    {clearing
                      ? "正在清理…"
                      : summary && summary.cleanableItems.length > 0
                        ? `一键清理 (${formatCacheBytes(cleanableBytes)})`
                        : "暂无可清理缓存"}
                  </span>
                </button>
              </div>
            </div>

            <div className="cache-desktop-metrics">
              <div className="cache-metric-card is-accent">
                <span className="cache-metric-label">
                  <i className="cache-dot is-cleanable" aria-hidden="true" />
                  可清理缓存
                </span>
                <strong>{loading && !summary ? "统计中…" : formatCacheBytes(cleanableBytes)}</strong>
              </div>
              <div className="cache-metric-card">
                <span className="cache-metric-label">
                  <i className="cache-dot is-protected" aria-hidden="true" />
                  受保护数据
                </span>
                <strong>{loading && !summary ? "统计中…" : formatCacheBytes(protectedBytes)}</strong>
              </div>
              <div className="cache-metric-card">
                <span className="cache-metric-label">本地总占用</span>
                <strong>{loading && !summary ? "统计中…" : formatCacheBytes(totalBytes)}</strong>
              </div>
            </div>

            <div className="cache-desktop-bar-wrap">
              <div className="cache-distribution-bar" role="presentation">
                <span
                  className="cache-bar-cleanable"
                  style={{ width: `${(cleanableRatio * 100).toFixed(2)}%` }}
                />
                <span
                  className="cache-bar-protected"
                  style={{ width: `${(protectedRatio * 100).toFixed(2)}%` }}
                />
              </div>
            </div>

            {notice && (
              <div className="cache-feedback is-success is-left" role="status">
                <CheckCircle2 size={14} aria-hidden="true" />
                <span>{notice}</span>
              </div>
            )}
            {error && (
              <div className="cache-feedback is-error is-left" role="alert">
                <span>{error}</span>
              </div>
            )}
          </div>
        </section>

        <section className="data-settings-section" aria-label="可清理缓存项">
          <div className="cache-desktop-section-head">
            <h2>可清理缓存项 ({summary?.cleanableItems.length ?? 0})</h2>
            <span>{formatCacheBytes(cleanableBytes)}</span>
          </div>
          <div className="data-settings-panel cache-desktop-list-panel">
            {!summary || summary.cleanableItems.length === 0 ? (
              <div className="cache-empty-row">当前很干净，没有可清理的临时缓存</div>
            ) : (
              summary.cleanableItems.map(item => (
                <div key={item.id} className="cache-item-row">
                  <i className="cache-dot is-cleanable" aria-hidden="true" />
                  <div className="cache-item-copy">
                    <strong>{item.title}</strong>
                    <small>{item.description}</small>
                  </div>
                  <span className="cache-desktop-size">{formatCacheBytes(item.sizeBytes)}</span>
                  <button
                    type="button"
                    className="secondary cache-desktop-item-btn"
                    disabled={clearing}
                    onClick={() => void clearAll([item.id])}
                    title={`点击单独清理「${item.title}」`}
                  >
                    清理
                  </button>
                </div>
              ))
            )}
          </div>
        </section>

        <section className="data-settings-section" aria-label="受保护数据">
          <div className="cache-desktop-section-head">
            <h2>受保护数据 ({summary?.protectedItems.length ?? 0})</h2>
            <span>{formatCacheBytes(protectedBytes)}</span>
          </div>
          <div className="data-settings-panel cache-desktop-list-panel">
            {!summary || summary.protectedItems.length === 0 ? (
              <div className="cache-empty-row">暂无受保护数据记录</div>
            ) : (
              summary.protectedItems.map(item => (
                <div key={item.id} className="cache-item-row">
                  <i className="cache-dot is-protected" aria-hidden="true" />
                  <div className="cache-item-copy">
                    <strong>{item.title}</strong>
                    <small>{item.description}</small>
                  </div>
                  <span className="cache-desktop-size is-muted">{formatCacheBytes(item.sizeBytes)}</span>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="cache-cleanup-page is-mobile">
      <section className="cache-hero-card" aria-label="本地缓存概览">
        <div className="cache-hero-top">
          {renderDonut()}
        </div>

        {renderDistribution()}

        <button
          type="button"
          className="cache-clear-primary-btn"
          disabled={loading || clearing || !summary || summary.cleanableItems.length === 0}
          onClick={() => void clearAll()}
        >
          <Trash2 size={16} aria-hidden="true" />
          <span>
            {clearing
              ? "正在清理…"
              : summary && summary.cleanableItems.length > 0
                ? `一键清理 (${formatCacheBytes(cleanableBytes)})`
                : "暂无可清理缓存"}
          </span>
        </button>

        <p className="cache-safe-hint">
          清理后不会退出当前登录状态，也不会清除云账号、验证器与主题偏好
        </p>

        {notice && (
          <div className="cache-feedback is-success" role="status">
            <CheckCircle2 size={14} aria-hidden="true" />
            <span>{notice}</span>
          </div>
        )}
        {error && (
          <div className="cache-feedback is-error" role="alert">
            <span>{error}</span>
          </div>
        )}
      </section>

      {renderCleanableGroup()}
      {renderProtectedGroup()}
    </div>
  );
}
