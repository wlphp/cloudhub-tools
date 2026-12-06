import { useEffect, useRef, useState, type FormEvent } from "react";
import { Grid3x3, KeyRound, LockKeyhole } from "lucide-react";
import { AppLockPatternGrid } from "../../mobile/AppLockPatternGrid";
import { appLockClient, type AppLockStatus } from "../../platform/clients/app_lock";

interface DesktopAppLockScreenProps {
  status: AppLockStatus;
  onUnlocked: () => void;
}

type DesktopLockMode = "pin" | "pattern";

const COOLDOWN_POLL_MS = 500;

/** 桌面端启动应用锁遮罩：仅在启动后首次进入前验证，解锁后在应用关闭前不再重复验证。 */
export function DesktopAppLockScreen({ status, onUnlocked }: DesktopAppLockScreenProps) {
  const [mode, setMode] = useState<DesktopLockMode>(() => (status.hasPin ? "pin" : "pattern"));
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [patternFailures, setPatternFailures] = useState(0);
  const [cooldownRemainingMs, setCooldownRemainingMs] = useState(status.cooldownMs);
  const cooldownDeadlineRef = useRef(Date.now() + status.cooldownMs);
  const pinInputRef = useRef<HTMLInputElement | null>(null);

  const cooling = cooldownRemainingMs > 0;

  useEffect(() => {
    if (!cooling) return;
    const timer = window.setInterval(() => {
      setCooldownRemainingMs(Math.max(0, cooldownDeadlineRef.current - Date.now()));
    }, COOLDOWN_POLL_MS);
    return () => window.clearInterval(timer);
  }, [cooling]);

  useEffect(() => {
    cooldownDeadlineRef.current = Math.max(cooldownDeadlineRef.current, Date.now() + status.cooldownMs);
    setCooldownRemainingMs((current) => Math.max(current, status.cooldownMs));
  }, [status.cooldownMs]);

  useEffect(() => {
    if (mode === "pin") {
      pinInputRef.current?.focus();
    }
  }, [mode]);

  const syncCooldownFromServer = async () => {
    try {
      const latest = await appLockClient.status();
      cooldownDeadlineRef.current = Date.now() + latest.cooldownMs;
      setCooldownRemainingMs(latest.cooldownMs);
    } catch {
      cooldownDeadlineRef.current = Date.now() + 30_000;
      setCooldownRemainingMs(30_000);
    }
  };

  const submitPin = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || cooling || pin.length < 4) return;
    setBusy(true);
    setError("");
    try {
      const unlocked = await appLockClient.verify("pin", pin);
      if (unlocked) onUnlocked();
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "数字密码不正确";
      setError(message);
      setPin("");
      if (message.includes("尝试次数过多")) await syncCooldownFromServer();
      window.setTimeout(() => pinInputRef.current?.focus(), 0);
    } finally {
      setBusy(false);
    }
  };

  const submitPattern = async (pattern: string) => {
    if (busy || cooling) return;
    setBusy(true);
    setError("");
    try {
      const unlocked = await appLockClient.verify("pattern", pattern);
      if (unlocked) onUnlocked();
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "滑动图案不正确";
      setError(message);
      setPatternFailures((current) => current + 1);
      if (message.includes("尝试次数过多")) await syncCooldownFromServer();
    } finally {
      setBusy(false);
    }
  };

  const modeOptions: Array<{ id: DesktopLockMode; label: string; icon: typeof KeyRound }> = [];
  if (status.hasPin) modeOptions.push({ id: "pin", label: "数字密码", icon: KeyRound });
  if (status.hasPattern) modeOptions.push({ id: "pattern", label: "滑动图案", icon: Grid3x3 });

  const cooldownSeconds = Math.ceil(cooldownRemainingMs / 1000);

  return (
    <main className="desktop-app-lock-screen" aria-label="应用已锁定">
      <div className="desktop-app-lock-card">
        <div className="desktop-app-lock-brand">
          <img className="desktop-app-lock-logo" src="/cloudhub-logo.png" alt="" aria-hidden="true" />
          <span className="desktop-app-lock-badge">
            <LockKeyhole size={14} aria-hidden="true" />
          </span>
        </div>
        <h1>云枢工具箱已锁定</h1>
        <p className="desktop-app-lock-subtitle">验证后解锁当前会话，关闭应用前无需重复验证</p>

        {cooling && (
          <p className="desktop-app-lock-error" role="alert">
            尝试次数过多，请在 {cooldownSeconds} 秒后重试
          </p>
        )}
        {!cooling && error && (
          <p className="desktop-app-lock-error" role="alert">
            {error}
          </p>
        )}

        <div className="desktop-app-lock-slot">
          {mode === "pin" && status.hasPin && (
            <form className="desktop-app-lock-pin-form" onSubmit={(event) => void submitPin(event)}>
              <input
                ref={pinInputRef}
                type="password"
                inputMode="numeric"
                autoComplete="off"
                maxLength={8}
                className="desktop-app-lock-pin-input"
                aria-label="数字密码"
                placeholder="输入 4-8 位数字密码"
                value={pin}
                disabled={busy || cooling}
                onChange={(event) => {
                  setPin(event.target.value.replace(/\D/g, ""));
                  setError("");
                }}
              />
              <button
                type="submit"
                className="primary desktop-app-lock-submit"
                disabled={busy || cooling || pin.length < 4}
              >
                {busy ? "正在验证…" : "解锁"}
              </button>
            </form>
          )}

          {mode === "pattern" && status.hasPattern && (
            <div className="desktop-app-lock-pattern-wrap">
              <AppLockPatternGrid
                disabled={busy || cooling}
                onComplete={(pattern) => void submitPattern(pattern)}
                failureSignal={patternFailures}
              />
              <p className="desktop-app-lock-pattern-hint">按住鼠标拖动连接至少 4 个点完成解锁</p>
            </div>
          )}
        </div>

        {modeOptions.length > 1 && (
          <div className="desktop-app-lock-modes" role="tablist" aria-label="切换解锁方式">
            {modeOptions.map((option) => {
              const Icon = option.icon;
              return (
                <button
                  key={option.id}
                  type="button"
                  role="tab"
                  aria-selected={mode === option.id}
                  className={mode === option.id ? "is-active" : ""}
                  onClick={() => {
                    setMode(option.id);
                    setError("");
                  }}
                >
                  <Icon size={14} aria-hidden="true" />
                  <span>{option.label}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </main>
  );
}
