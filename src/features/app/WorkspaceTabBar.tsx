import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronsLeft, ChevronsRight, House, X } from "lucide-react";
import "./workspace-tabs.css";

export interface WorkspaceTabItem {
  key: string;
  title: string;
  isHome?: boolean;
}

interface WorkspaceTabBarProps {
  tabs: WorkspaceTabItem[];
  activeKey: string | null;
  onSelect: (key: string) => void;
  onClose: (key: string) => void;
  onCloseOthers: (key: string) => void;
  onCloseLeft: (key: string) => void;
  onCloseRight: (key: string) => void;
  onCloseAll: () => void;
}

export function WorkspaceTabBar({
  tabs,
  activeKey,
  onSelect,
  onClose,
  onCloseOthers,
  onCloseLeft,
  onCloseRight,
  onCloseAll,
}: WorkspaceTabBarProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuState, setMenuState] = useState<{
    targetKey: string;
    x?: number;
    y?: number;
    anchorRight?: boolean;
  } | null>(null);

  useEffect(() => {
    if (!activeKey || !scrollerRef.current) return;
    const activeEl = scrollerRef.current.querySelector<HTMLElement>(
      `[data-workspace-tab="${CSS.escape(activeKey)}"]`,
    );
    activeEl?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
  }, [activeKey, tabs.length]);

  useEffect(() => {
    if (!menuState) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuState(null);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuState(null);
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [menuState]);

  const scrollTabs = (delta: number) => {
    scrollerRef.current?.scrollBy({ left: delta, behavior: "smooth" });
  };

  const menuTargetKey = menuState?.targetKey ?? activeKey ?? tabs[0]?.key ?? "";
  const menuTargetIndex = tabs.findIndex((item) => item.key === menuTargetKey);
  const hasTarget = menuTargetIndex >= 0;
  const hasLeft = menuTargetIndex > 0;
  const hasRight = hasTarget && menuTargetIndex < tabs.length - 1;
  const hasOthers = tabs.length > 1 && hasTarget;

  return (
    <div className="workspace-tabs-bar" role="region" aria-label="已打开页面选项卡">
      <button
        type="button"
        className="workspace-tabs-nav-btn"
        title="向左滚动页签"
        aria-label="向左滚动页签"
        onClick={() => scrollTabs(-220)}
      >
        <ChevronsLeft size={14} aria-hidden="true" />
      </button>

      <div className="workspace-tabs-scroller" ref={scrollerRef} role="tablist" aria-label="工作区页签">
        {tabs.map((tab) => {
          const isActive = tab.key === activeKey;
          return (
            <div
              key={tab.key}
              data-workspace-tab={tab.key}
              className={`workspace-tab${isActive ? " is-active" : ""}`}
              onMouseDown={(event) => {
                if (event.button === 1) {
                  event.preventDefault();
                  onClose(tab.key);
                }
              }}
              onContextMenu={(event) => {
                event.preventDefault();
                setMenuState({
                  targetKey: tab.key,
                  x: Math.max(8, Math.min(event.clientX, window.innerWidth - 176)),
                  y: Math.max(8, Math.min(event.clientY, window.innerHeight - 190)),
                });
              }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={isActive}
                className="workspace-tab-trigger"
                title={tab.title}
                onClick={() => onSelect(tab.key)}
              >
                {tab.isHome && <House size={13} className="workspace-tab-home-icon" aria-hidden="true" />}
                <span className="workspace-tab-title">{tab.title}</span>
              </button>
              <button
                type="button"
                className="workspace-tab-close"
                title={`关闭 ${tab.title}`}
                aria-label={`关闭 ${tab.title}`}
                onClick={(event) => {
                  event.stopPropagation();
                  onClose(tab.key);
                }}
              >
                <X size={12} aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>

      <button
        type="button"
        className="workspace-tabs-nav-btn"
        title="向右滚动页签"
        aria-label="向右滚动页签"
        onClick={() => scrollTabs(220)}
      >
        <ChevronsRight size={14} aria-hidden="true" />
      </button>

      <div className="workspace-tabs-actions" ref={menuRef}>
        <button
          type="button"
          className="workspace-tabs-nav-btn workspace-tabs-more-btn"
          title="页签操作菜单"
          aria-label="页签操作菜单"
          aria-haspopup="menu"
          aria-expanded={Boolean(menuState)}
          disabled={tabs.length === 0}
          onClick={() => {
            if (menuState) {
              setMenuState(null);
              return;
            }
            const fallback = activeKey ?? tabs[0]?.key ?? "";
            if (fallback) {
              setMenuState({ targetKey: fallback, anchorRight: true });
            }
          }}
        >
          <ChevronDown size={14} aria-hidden="true" />
        </button>

        {menuState && (
          <div
            className="workspace-tabs-menu"
            role="menu"
            style={
              menuState.anchorRight
                ? { right: 0, top: "calc(100% + 2px)" }
                : { position: "fixed", left: menuState.x, top: menuState.y }
            }
          >
            <button
              type="button"
              role="menuitem"
              disabled={!hasTarget}
              onClick={() => {
                setMenuState(null);
                if (hasTarget) onClose(menuTargetKey);
              }}
            >
              关闭当前页签
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={!hasOthers}
              onClick={() => {
                setMenuState(null);
                if (hasTarget) onCloseOthers(menuTargetKey);
              }}
            >
              关闭其他页签
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={!hasLeft}
              onClick={() => {
                setMenuState(null);
                if (hasTarget) onCloseLeft(menuTargetKey);
              }}
            >
              关闭左侧页签
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={!hasRight}
              onClick={() => {
                setMenuState(null);
                if (hasTarget) onCloseRight(menuTargetKey);
              }}
            >
              关闭右侧页签
            </button>
            <div className="workspace-tabs-menu-sep" role="separator" />
            <button
              type="button"
              role="menuitem"
              disabled={tabs.length === 0}
              onClick={() => {
                setMenuState(null);
                onCloseAll();
              }}
            >
              关闭全部页签
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
