import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";

type Phase = "idle" | "pulling" | "ready" | "refreshing" | "settling";
const triggerDistance = 64;
const restingDistance = 52;
const maxDistance = 104;

/** Keep high-frequency gesture updates out of the resource page's render cycle. */
export function MobilePullRefresh({ containerRef, actionRef, scopeKey, disabled, onError, children }: {
  containerRef: RefObject<HTMLElement | null>;
  actionRef: RefObject<(() => Promise<void>) | null>;
  scopeKey: string;
  disabled: boolean;
  onError: (message: string) => void;
  children: ReactNode;
}) {
  const gradientId = useId();
  const surfaceRef = useRef<HTMLDivElement>(null);
  const indicatorRef = useRef<HTMLDivElement>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const errorRef = useRef(onError);
  const disabledRef = useRef(disabled);
  const interactionVersionRef = useRef(0);
  const resetInteractionRef = useRef<() => void>(() => {});
  errorRef.current = onError;
  disabledRef.current = disabled;

  // Bind synchronously after a page/scope change so a fast first swipe cannot
  // land in the passive-effect gap with no touch listeners attached.
  useEffect(() => {
    const container = containerRef.current;
    const surface = surfaceRef.current;
    const indicator = indicatorRef.current;
    if (!container || !surface || !indicator) return;
    let alive = true;
    let currentPhase: Phase = "idle";
    let frame = 0;
    let settleTimer = 0;
    let finishTimer = 0;
    let distance = 0;
    let tracking: { id: number; x: number; y: number; locked: boolean } | null = null;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const updatePhase = (next: Phase) => {
      if (currentPhase === next) return;
      currentPhase = next;
      surface.dataset.pullPhase = next;
      indicator.dataset.pullPhase = next;
      setPhase(next);
    };
    const paint = () => {
      frame = 0;
      surface.style.setProperty("--pull-distance", `${distance}px`);
      indicator.style.setProperty("--pull-distance", `${distance}px`);
      indicator.style.setProperty("--pull-progress", String(Math.min(distance / triggerDistance, 1)));
    };
    const move = (next: number) => {
      distance = next;
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const settle = () => {
      tracking = null;
      updatePhase("settling");
      move(0);
      window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(() => {
        if (alive) updatePhase("idle");
      }, reducedMotion ? 0 : 280);
    };
    const resetInteraction = () => {
      tracking = null;
      clearTimeout(settleTimer);
      clearTimeout(finishTimer);
      distance = 0;
      updatePhase("idle");
      move(0);
    };
    resetInteractionRef.current = resetInteraction;
    // A nested scroller, editor or horizontal gesture must retain its own gestures.
    const nestedScrollTarget = (target: EventTarget | null) => {
      let element = target instanceof Element ? target : null;
      if (element?.closest("input, textarea, select, [contenteditable='true'], .mobile-terminal-output, [data-no-pull-refresh]")) return true;
      while (element && element !== container) {
        const style = getComputedStyle(element);
        if (/(auto|scroll)/.test(style.overflowY) && element.scrollHeight > element.clientHeight + 1) return true;
        element = element.parentElement;
      }
      return false;
    };
    const start = (event: TouchEvent) => {
      if (tracking || event.touches.length !== 1) { if (tracking) settle(); return; }
      if (disabledRef.current || container.closest("[inert]") || currentPhase !== "idle" || container.scrollTop > 1 || !actionRef.current || nestedScrollTarget(event.target)) return;
      const touch = event.touches[0];
      tracking = { id: touch.identifier, x: touch.clientX, y: touch.clientY, locked: false };
    };
    const drag = (event: TouchEvent) => {
      if (!tracking) return;
      if (event.touches.length !== 1 || container.scrollTop > 1 || container.closest("[inert]")) { settle(); return; }
      const touch = event.touches[0];
      if (touch.identifier !== tracking.id) { settle(); return; }
      const x = touch.clientX - tracking.x;
      const y = touch.clientY - tracking.y;
      if (!tracking.locked) {
        if (Math.max(Math.abs(x), Math.abs(y)) < 8) return;
        if (y <= 0 || Math.abs(x) > y) { tracking = null; return; }
        if (!event.cancelable) { tracking = null; return; }
        tracking.locked = true;
      }
      if (event.cancelable) event.preventDefault();
      // Continuous resistance: responsive initially, progressively harder to pull.
      move(maxDistance * (1 - Math.exp(-Math.max(0, y - 8) / 150)));
      updatePhase(distance >= triggerDistance ? "ready" : "pulling");
    };
    let mouseTracking: { x: number; y: number; locked: boolean } | null = null;
    const triggerRefresh = () => {
      const action = actionRef.current;
      const refresh = distance >= triggerDistance && action;
      if (!refresh) { if (distance > 0) settle(); return; }
      updatePhase("refreshing");
      move(restingDistance);
      const started = performance.now();
      const interactionVersion = interactionVersionRef.current;
      // Catch synchronous and asynchronous failures without a stuck indicator.
      void Promise.resolve().then(() => refresh()).catch(error => {
        if (alive && interactionVersion === interactionVersionRef.current) errorRef.current(error instanceof Error ? error.message : "刷新失败，请重试");
      }).finally(() => {
        if (!alive || interactionVersion !== interactionVersionRef.current) return;
        // Fast local reads should not flash and disappear before users see feedback.
        finishTimer = window.setTimeout(settle, Math.max(0, 420 - (performance.now() - started)));
      });
    };
    const end = () => {
      if (!tracking) return;
      const wasLocked = tracking.locked;
      tracking = null;
      if (!wasLocked) { if (distance > 0) settle(); return; }
      triggerRefresh();
    };
    const cancel = () => {
      if (tracking || mouseTracking) {
        mouseTracking = null;
        settle();
      }
    };
    const mouseInteractiveTarget = (target: EventTarget | null) => {
      const element = target instanceof Element ? target : null;
      return Boolean(element?.closest("button, a, input, textarea, select, summary, label, [role='button'], .list-sort-handle, [data-no-pull-refresh]"));
    };
    const mouseStart = (event: MouseEvent) => {
      if (event.button !== 0 || tracking || mouseTracking) return;
      if (disabledRef.current || container.closest("[inert]") || currentPhase !== "idle" || container.scrollTop > 1 || !actionRef.current || mouseInteractiveTarget(event.target) || nestedScrollTarget(event.target)) return;
      mouseTracking = { x: event.clientX, y: event.clientY, locked: false };
    };
    const mouseDrag = (event: MouseEvent) => {
      if (!mouseTracking) return;
      if ((event.buttons & 1) === 0 || container.scrollTop > 1 || container.closest("[inert]")) {
        mouseTracking = null;
        if (distance > 0) settle();
        return;
      }
      const x = event.clientX - mouseTracking.x;
      const y = event.clientY - mouseTracking.y;
      if (!mouseTracking.locked) {
        if (Math.max(Math.abs(x), Math.abs(y)) < 10) return;
        if (y <= 0 || Math.abs(x) * 1.3 > y) { mouseTracking = null; return; }
        mouseTracking.locked = true;
      }
      event.preventDefault();
      move(maxDistance * (1 - Math.exp(-Math.max(0, y - 10) / 150)));
      updatePhase(distance >= triggerDistance ? "ready" : "pulling");
    };
    const mouseEnd = () => {
      if (!mouseTracking) return;
      const wasLocked = mouseTracking.locked;
      mouseTracking = null;
      if (!wasLocked) { if (distance > 0) settle(); return; }
      triggerRefresh();
    };
    setPhase("idle");
    surface.dataset.pullPhase = indicator.dataset.pullPhase = "idle";
    move(0);
    container.addEventListener("touchstart", start, { passive: true });
    container.addEventListener("touchmove", drag, { passive: false });
    container.addEventListener("touchend", end, { passive: true });
    container.addEventListener("touchcancel", cancel, { passive: true });
    container.addEventListener("mousedown", mouseStart);
    window.addEventListener("mousemove", mouseDrag, { passive: false });
    window.addEventListener("mouseup", mouseEnd);
    return () => {
      alive = false;
      cancelAnimationFrame(frame);
      clearTimeout(settleTimer);
      clearTimeout(finishTimer);
      container.removeEventListener("touchstart", start);
      container.removeEventListener("touchmove", drag);
      container.removeEventListener("touchend", end);
      container.removeEventListener("touchcancel", cancel);
      container.removeEventListener("mousedown", mouseStart);
      window.removeEventListener("mousemove", mouseDrag);
      window.removeEventListener("mouseup", mouseEnd);
      resetInteractionRef.current = () => {};
      surface.dataset.pullPhase = indicator.dataset.pullPhase = "idle";
      surface.style.removeProperty("--pull-distance");
      indicator.style.removeProperty("--pull-distance");
    };
  }, [containerRef, actionRef]);

  useLayoutEffect(() => {
    interactionVersionRef.current += 1;
    resetInteractionRef.current();
  }, [scopeKey, disabled]);

  const visible = phase !== "idle" && phase !== "settling";
  const label = phase === "refreshing" ? "正在更新…" : phase === "ready" ? "松开更新" : "下拉刷新";
  return <>
    <div ref={indicatorRef} className="mobile-pull-refresh" data-pull-phase="idle" aria-hidden={!visible}>
      <span className="mobile-pull-refresh-orbit" aria-hidden="true">
        <svg className="mobile-pull-refresh-ring" viewBox="0 0 24 24" width="22" height="22" fill="none">
          <defs>
            <linearGradient id={gradientId} x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="var(--mobile-accent)" />
              <stop offset="100%" stopColor="var(--mobile-accent-strong)" />
            </linearGradient>
          </defs>
          <circle className="mobile-pull-refresh-track" cx="12" cy="12" r="9.2" />
          <circle className="mobile-pull-refresh-arc" cx="12" cy="12" r="9.2" stroke={`url(#${gradientId})`} />
        </svg>
        <i className="mobile-pull-refresh-dot" />
      </span>
      <span className="mobile-pull-refresh-label" role="status" aria-live="polite">{label}</span>
    </div>
    <div ref={surfaceRef} className="mobile-refresh-content">{children}</div>
  </>;
}
