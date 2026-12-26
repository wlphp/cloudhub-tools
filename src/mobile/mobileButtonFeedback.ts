import { runningOnPhone } from "../platform/api";
import { appLockClient } from "../platform/clients/app_lock";

const INTERACTIVE_SELECTOR = 'button, [role="button"], summary';
const EXCLUDED_SELECTOR = '[data-sort-handle], .list-sort-handle, [data-no-tap-feedback]';
const SOLID_PRIMARY_SELECTOR =
  "button.primary, button.mobile-primary, button.mobile-member-submit, button.mobile-identity-save, button.codex-api-start";
const BUSY_TEXT_RE =
  /(?:保存中|提交中|删除中|创建中|更新中|测试中|连接中|刷新中|检查中|校验中|打开中|获取中|探测中|查询中|解析中|扫描中|测速中|启动中|停止中|重启中|下载中|安装中|执行中|处理中|发送中|上传中|导入中|导出中|同步中|加载中|读取中|恢复中|切换中|应用中|saving|loading|submitting|deleting|testing)/i;

export const MOBILE_HAPTICS_PREF_KEY = "cloudhub-mobile-haptics";
const MOBILE_HAPTICS_STORAGE_KEY = "cloudhub.mobile.haptics";

const tapTimers = new WeakMap<HTMLElement, number>();
const doneTimers = new WeakMap<HTMLElement, number>();
const savingWatchers = new WeakSet<HTMLElement>();

let installed = false;
let activePressEl: HTMLElement | null = null;
let pressStartX = 0;
let pressStartY = 0;
let lastHapticAt = 0;
let hapticsEnabledCache: boolean | null = null;

export function getMobileHapticsEnabled(): boolean {
  if (hapticsEnabledCache !== null) return hapticsEnabledCache;
  try {
    const stored = window.localStorage.getItem(MOBILE_HAPTICS_STORAGE_KEY);
    hapticsEnabledCache = stored !== "0";
  } catch {
    hapticsEnabledCache = true;
  }
  return hapticsEnabledCache;
}

export function setMobileHapticsEnabled(enabled: boolean): void {
  hapticsEnabledCache = enabled;
  try {
    window.localStorage.setItem(MOBILE_HAPTICS_STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // 忽略本地存储不可用
  }
}

export function isMobileHapticsSupported(): boolean {
  if (runningOnPhone) return true;
  if (typeof navigator === "undefined") return false;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) && typeof navigator.vibrate === "function";
}

function triggerWebVibrate(kind: "light" | "medium" | "success"): void {
  if (typeof navigator === "undefined" || typeof navigator.vibrate !== "function") return;
  try {
    navigator.vibrate(kind === "success" ? [16, 28, 22] : kind === "medium" ? 22 : 14);
  } catch {
    // 部分环境禁用震动 API 时静默忽略
  }
}

export function triggerMobileHaptic(kind: "light" | "medium" | "success" = "light", force = false): void {
  if (!force && !getMobileHapticsEnabled()) return;
  const now = Date.now();
  if (!force && now - lastHapticAt < 35) return;
  lastHapticAt = now;
  if (runningOnPhone) {
    void appLockClient.triggerHaptic(kind).catch(() => {
      triggerWebVibrate(kind);
    });
    return;
  }
  triggerWebVibrate(kind);
}

function isMobileContext(): boolean {
  return document.querySelector(".mobile-shell") !== null;
}

function isDisabledControl(el: HTMLElement): boolean {
  if (el instanceof HTMLButtonElement && el.disabled) return true;
  if (el.getAttribute("aria-disabled") === "true") return true;
  if (el.classList.contains("is-disabled")) return true;
  return false;
}

function resolveInteractiveTarget(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const control = target.closest(INTERACTIVE_SELECTOR);
  if (!(control instanceof HTMLElement)) return null;
  if (control.closest(EXCLUDED_SELECTOR)) return null;
  if (isDisabledControl(control)) return null;
  return control;
}

function clearActivePress(): void {
  if (!activePressEl) return;
  activePressEl.removeAttribute("data-mobile-pressing");
  activePressEl = null;
}

function isSurfaceControl(el: HTMLElement): boolean {
  if (el.tagName === "SUMMARY") return true;
  if (el.closest(".mobile-tab-bar")) return true;
  if (el.matches(".mobile-more-feature, .mobile-settings-group > button, .mobile-profile-header-main, .mobile-account-product, .mobile-domain-resource-card, .home-stat-grid > button, .home-bars button")) {
    return true;
  }
  const rect = el.getBoundingClientRect();
  return rect.width >= 260 && rect.height >= 48 && !el.matches(SOLID_PRIMARY_SELECTOR);
}

function restartAttr(el: HTMLElement, attr: string, durationMs: number, timers: WeakMap<HTMLElement, number>): void {
  const previous = timers.get(el);
  if (previous !== undefined) window.clearTimeout(previous);
  if (el.hasAttribute(attr)) {
    el.removeAttribute(attr);
    // Force reflow so rapid consecutive clicks replay the CSS animation cleanly.
    void el.offsetWidth;
  }
  el.setAttribute(attr, "true");
  const next = window.setTimeout(() => {
    el.removeAttribute(attr);
    timers.delete(el);
  }, durationMs);
  timers.set(el, next);
}

function isButtonBusy(el: HTMLElement): boolean {
  if (el.getAttribute("aria-busy") === "true") return true;
  if (el instanceof HTMLButtonElement && el.disabled && BUSY_TEXT_RE.test(el.textContent ?? "")) return true;
  if (BUSY_TEXT_RE.test(el.textContent ?? "")) return true;
  return false;
}

function watchSavingButton(button: HTMLButtonElement): void {
  if (savingWatchers.has(button)) return;
  savingWatchers.add(button);
  button.setAttribute("data-mobile-saving", "true");

  const startedAt = Date.now();
  const maxDurationMs = 20000;

  const check = () => {
    if (!button.isConnected) {
      button.removeAttribute("data-mobile-saving");
      savingWatchers.delete(button);
      return;
    }
    const elapsed = Date.now() - startedAt;
    if ((button.disabled || isButtonBusy(button)) && elapsed < maxDurationMs) {
      window.setTimeout(check, 90);
      return;
    }
    button.removeAttribute("data-mobile-saving");
    savingWatchers.delete(button);
    if (elapsed >= 90 && !button.disabled) {
      restartAttr(button, "data-mobile-saved", 340, doneTimers);
      triggerMobileHaptic("success");
    }
  };

  window.setTimeout(check, 90);
}

/**
 * Installs lightweight global press/tap/saving feedback across all mobile buttons
 * and interactive rows without altering gesture/viewport behavior.
 */
export function installMobileButtonFeedback(): void {
  if (installed || typeof document === "undefined") return;
  installed = true;

  document.addEventListener(
    "pointerdown",
    (event) => {
      if (!isMobileContext()) return;
      if (event.button > 0) return;
      const control = resolveInteractiveTarget(event.target);
      if (!control) return;
      clearActivePress();
      activePressEl = control;
      pressStartX = event.clientX;
      pressStartY = event.clientY;
      control.setAttribute("data-mobile-pressing", "true");
    },
    { capture: true, passive: true },
  );

  document.addEventListener(
    "pointermove",
    (event) => {
      if (!activePressEl) return;
      if (Math.hypot(event.clientX - pressStartX, event.clientY - pressStartY) > 10) {
        clearActivePress();
      }
    },
    { capture: true, passive: true },
  );

  document.addEventListener("pointerup", clearActivePress, { capture: true, passive: true });
  document.addEventListener("pointercancel", clearActivePress, { capture: true, passive: true });
  window.addEventListener("scroll", clearActivePress, { capture: true, passive: true });
  window.addEventListener("blur", clearActivePress);

  document.addEventListener(
    "click",
    (event) => {
      clearActivePress();
      if (!isMobileContext()) return;
      const control = resolveInteractiveTarget(event.target);
      if (!control) return;

      const isSolidPrimary = control.matches(SOLID_PRIMARY_SELECTOR);
      triggerMobileHaptic(isSolidPrimary ? "medium" : "light");

      if (isSurfaceControl(control)) {
        restartAttr(control, "data-mobile-surface-tap", 240, tapTimers);
      } else {
        if (isSolidPrimary) {
          control.setAttribute("data-mobile-tap-solid", "true");
        } else {
          control.removeAttribute("data-mobile-tap-solid");
        }
        restartAttr(control, "data-mobile-tap", 340, tapTimers);
      }

      if (!(control instanceof HTMLButtonElement)) return;

      // Detect async actions that disable the button or flip its label to "*中…" right after click.
      window.setTimeout(() => {
        if (!control.isConnected) return;
        const isActionBusy =
          isButtonBusy(control) ||
          (control.disabled &&
            (control.matches(SOLID_PRIMARY_SELECTOR) ||
              Boolean(control.closest(".modal-actions, .app-confirm-actions, .mobile-ssh-host-actions, .mobile-panel-actions"))));
        if (isActionBusy) watchSavingButton(control);
      }, 36);
    },
    true,
  );
}
