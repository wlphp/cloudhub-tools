import { Children, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";

export function MobileAccountSwipeCard({
  label,
  children,
  details,
  detailsCount = 0,
  sortId,
  sorting = false,
}: {
  label: string;
  children: ReactNode;
  details?: ReactNode;
  detailsCount?: number;
  sortId?: string;
  sorting?: boolean;
}) {
  const [content, ...actions] = Children.toArray(children);
  const [detailsOpen, setDetailsOpen] = useState(false);

  return (
    <article
      data-account-card={sortId === undefined ? undefined : ""}
      data-account-sort-id={sortId}
      className={`mobile-account-card mobile-account-swipe-card${sorting ? " is-sorting" : ""}`}
    >
      <div className="mobile-account-swipe-main">{content}</div>
      {(!sorting || details) && (
        <div className="mobile-account-card-bar">
          {details ? (
            <button
              type="button"
              className="mobile-account-details-toggle"
              aria-expanded={detailsOpen}
              aria-label={`${detailsOpen ? "收起" : "展开"} ${label} 产品详情`}
              onClick={() => setDetailsOpen((open) => !open)}
            >
              <span>产品详情</span>
              {detailsCount > 0 && <em className="mobile-account-details-count">{detailsCount}</em>}
              <ChevronDown size={14} className="mobile-account-details-chevron" aria-hidden="true" />
            </button>
          ) : (
            <span />
          )}
          {!sorting && actions}
        </div>
      )}
      {details && detailsOpen && <div className="mobile-account-details-panel">{details}</div>}
    </article>
  );
}
