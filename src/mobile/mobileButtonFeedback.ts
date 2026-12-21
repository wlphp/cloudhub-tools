const ACTION_BUTTON_SELECTOR =
  "button.primary, button.secondary, button.danger, .modal-actions > button, .app-confirm-actions > button, .mobile-member-submit, .notes-card-actions > button, .mobile-server-actions > button";
const BUSY_TEXT_RE = /(?:保存中|提交中|删除中|创建中|更新中|测试中|连接中|刷新中|检查中|执行中|处理中|发送中|上传中|导入中|导出中|同步中|加载中|读取中|恢复中|切换中|应用中|saving|loading|submitting|deleting|testing)/i;

const tapTimers = new WeakMap<HTMLButtonElement, number>();
const doneTimers = new WeakMap<HTMLButtonElement, number>();
const savingWatchers = new WeakSet<HTMLButtonElement>();

let installed = false;

function isMobileContext(): boolean {
  return document.querySelector(".mobile-shell") !== null;
}

function restartAttr(button: HTMLButtonElement, attr: string, durationMs: number, timers: WeakMap<HTMLButtonElement, number>): void {
  const previous = timers.get(button);
  if (previous !== undefined) window.clearTimeout(previous);
  if (button.hasAttribute(attr)) {
    button.removeAttribute(attr);
    // Force reflow so rapid consecutive clicks replay the CSS animation cleanly.
    void button.offsetWidth;
  }
  button.setAttribute(attr, "true");
  const next = window.setTimeout(() => {
    button.removeAttribute(attr);
    timers.delete(button);
  }, durationMs);
  timers.set(button, next);
}

function isButtonBusy(button: HTMLButtonElement): boolean {
  if (button.getAttribute("aria-busy") === "true") return true;
  if (button.disabled && BUSY_TEXT_RE.test(button.textContent ?? "")) return true;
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
      restartAttr(button, "data-mobile-saved", 360, doneTimers);
    }
  };

  window.setTimeout(check, 90);
}

/**
 * Installs lightweight global press/tap/saving animations for mobile action buttons
 * without altering gesture/viewport behavior or requiring per-component boilerplate.
 */
export function installMobileButtonFeedback(): void {
  if (installed || typeof document === "undefined") return;
  installed = true;

  document.addEventListener(
    "click",
    (event) => {
      if (!isMobileContext()) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const button = target.closest(ACTION_BUTTON_SELECTOR);
      if (!(button instanceof HTMLButtonElement) || button.disabled) return;

      restartAttr(button, "data-mobile-tap", 380, tapTimers);

      // Detect async saves that disable the button or flip its label to "*中…" right after click.
      window.setTimeout(() => {
        if (!button.isConnected) return;
        const isActionBusy =
          isButtonBusy(button) ||
          (button.disabled && (button.classList.contains("primary") || Boolean(button.closest(".modal-actions, .app-confirm-actions"))));
        if (isActionBusy) watchSavingButton(button);
      }, 36);
    },
    true,
  );
}
