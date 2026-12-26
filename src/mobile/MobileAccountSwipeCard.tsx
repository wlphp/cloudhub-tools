import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";

export function MobileAccountSwipeCard({
  label,
  header,
  actions,
  finance,
  detailsSummary,
  details,
  detailsCount = 0,
  progress,
  sortId,
  sorting = false,
}: {
  label: string;
  header: ReactNode;
  actions?: ReactNode;
  finance?: ReactNode;
  detailsSummary?: ReactNode;
  details?: ReactNode;
  detailsCount?: number;
  progress?: ReactNode;
  sortId?: string;
  sorting?: boolean;
}) {
  const [detailsOpen, setDetailsOpen] = useState(false);

  return (
    <article
      data-account-card={sortId === undefined ? undefined : ""}
      data-account-sort-id={sortId}
      className={`mobile-account-card mobile-account-swipe-card mobile-account-compact-card${sorting ? " is-sorting" : ""}`}
    >
      <div className="mobile-account-compact-head">
        <div className="mobile-account-compact-identity">{header}</div>
        {!sorting && actions}
      </div>
      {(finance || details) && (
        <div className="mobile-account-status-strip">
          <div className="mobile-account-status-finance">{finance}</div>
          {details && (
            <button
              type="button"
              className="mobile-account-details-toggle"
              aria-expanded={detailsOpen}
              aria-label={`${detailsOpen ? "收起" : "展开"} ${label} 产品详情`}
              onClick={() => setDetailsOpen((open) => !open)}
            >
              {detailsSummary ?? (
                <>
                  <span>产品详情</span>
                  {detailsCount > 0 && <em className="mobile-account-details-count">{detailsCount}</em>}
                </>
              )}
              <ChevronDown size={13} className="mobile-account-details-chevron" aria-hidden="true" />
            </button>
          )}
        </div>
      )}
      {progress}
      {details && detailsOpen && <div className="mobile-account-details-panel">{details}</div>}
    </article>
  );
}
