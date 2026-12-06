import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ChevronDown, Grid3x3, KeyRound, LockKeyhole, ShieldCheck } from "lucide-react";
import { AppLockPatternGrid } from "../../mobile/AppLockPatternGrid";
import { PlatformError } from "../../platform/api";
import { appLockClient, type AppLockStatus } from "../../platform/clients/app_lock";
import { SharedDialog } from "../../shared/SharedDialog";

interface DesktopAppLockSettingsProps {
  onStatus: (message: string) => void;
  onLocked: () => void;
}

type PatternStep = "current" | "new" | "confirm";

const PIN_PATTERN = /^\d{4,8}$/;

/** 桌面端“应用锁”设置页：开关控制、数字密码与滑动图案配置。 */
export function DesktopAppLockSettings({ onStatus, onLocked }: DesktopAppLockSettingsProps) {
  const [status, setStatus] = useState<AppLockStatus | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const [busy, setBusy] = useState(false);

  const [pinModalOpen, setPinModalOpen] = useState(false);
  const [pinCurrent, setPinCurrent] = useState("");
  const [pinNext, setPinNext] = useState("");
  const [pinConfirm, setPinConfirm] = useState("");
  const [pinError, setPinError] = useState("");

  const [patternModalOpen, setPatternModalOpen] = useState(false);
  const [patternStep, setPatternStep] = useState<PatternStep>("new");
  const [patternCurrent, setPatternCurrent] = useState("");
  const [patternNext, setPatternNext] = useState("");
  const [patternError, setPatternError] = useState("");
  const [patternFailures, setPatternFailures] = useState(0);

  const refreshStatus = useCallback(async () => {
    try {
      setStatus(await appLockClient.status());
    } catch (reason) {
      if (reason instanceof PlatformError && reason.code === "unsupported-in-preview") {
        setUnsupported(true);
        return;
      }
      onStatus(reason instanceof Error ? reason.message : "读取应用锁状态失败");
    }
  }, [onStatus]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const apply = async (action: () => Promise<unknown>, successMessage: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await action();
      onStatus(successMessage);
      await refreshStatus();
    } catch (reason) {
      onStatus(reason instanceof Error ? reason.message : "操作失败");
    } finally {
      setBusy(false);
    }
  };

  const openPinModal = () => {
    setPinCurrent("");
    setPinNext("");
    setPinConfirm("");
    setPinError("");
    setPinModalOpen(true);
  };

  const submitPin = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !status) return;
    if (!PIN_PATTERN.test(pinNext)) {
      setPinError("新的数字密码需为 4-8 位数字");
      return;
    }
    if (pinNext !== pinConfirm) {
      setPinError("两次输入的数字密码不一致");
      return;
    }
    if (status.hasPin && !PIN_PATTERN.test(pinCurrent)) {
      setPinError("请输入当前数字密码");
      return;
    }
    setBusy(true);
    setPinError("");
    try {
      await appLockClient.setSecret("pin", status.hasPin ? pinCurrent : null, pinNext);
      setPinModalOpen(false);
      onStatus("数字密码已更新");
      await refreshStatus();
    } catch (reason) {
      setPinError(reason instanceof Error ? reason.message : "保存失败");
    } finally {
      setBusy(false);
    }
  };

  const openPatternModal = () => {
    setPatternCurrent("");
    setPatternNext("");
    setPatternError("");
    setPatternStep(status?.hasPattern ? "current" : "new");
    setPatternModalOpen(true);
  };

  const firstPatternStep: PatternStep = status?.hasPattern ? "current" : "new";
  const patternStepHint: Record<PatternStep, string> = {
    current: "第 1 步 · 绘制当前图案验证身份",
    new: status?.hasPattern ? "第 2 步 · 绘制新的滑动图案" : "绘制新的滑动图案（至少连接 4 个点）",
    confirm: "第 3 步 · 再次绘制确认",
  };

  const resetPattern = () => {
    setPatternCurrent("");
    setPatternNext("");
    setPatternError("");
    setPatternStep(firstPatternStep);
  };

  const completePattern = async (pattern: string) => {
    if (busy || !status) return;
    if (patternStep === "current") {
      setPatternCurrent(pattern);
      setPatternStep("new");
      setPatternError("");
      return;
    }
    if (patternStep === "new") {
      setPatternNext(pattern);
      setPatternStep("confirm");
      setPatternError("");
      return;
    }
    if (pattern !== patternNext) {
      setPatternError("两次绘制的图案不一致，请重新绘制");
      setPatternFailures((value) => value + 1);
      setPatternStep(firstPatternStep);
      setPatternNext("");
      return;
    }
    setBusy(true);
    setPatternError("");
    try {
      await appLockClient.setSecret("pattern", status.hasPattern ? patternCurrent : null, patternNext);
      setPatternModalOpen(false);
      onStatus("滑动图案已更新");
      await refreshStatus();
    } catch (reason) {
      setPatternError(reason instanceof Error ? reason.message : "保存失败");
      setPatternFailures((value) => value + 1);
      setPatternStep(firstPatternStep);
      setPatternNext("");
    } finally {
      setBusy(false);
    }
  };

  if (!status) {
    return unsupported ? (
      <div className="detail-empty">
        <LockKeyhole size={28} aria-hidden="true" />
        <strong>应用锁仅桌面客户端可用</strong>
        <p>浏览器预览无法访问本机安全存储。</p>
      </div>
    ) : (
      <div className="detail-empty">正在读取应用锁状态…</div>
    );
  }

  const hasLocalSecret = status.hasPin || status.hasPattern;
  const canRemovePin = status.hasPin && (!status.enabled || status.hasPattern);
  const canRemovePattern = status.hasPattern && (!status.enabled || status.hasPin);

  return (
    <section className="settings-grid settings-list">
      <div className="settings-card">
        <div className="settings-icon blue">
          <LockKeyhole size={22} aria-hidden="true" />
        </div>
        <div className="settings-copy">
          <strong>启用应用锁</strong>
          <small>
            {hasLocalSecret
              ? "仅在桌面客户端刚打开时验证，应用未关闭前不再重复验证"
              : "请先设置数字密码或滑动图案后再开启"}
          </small>
        </div>
        <label className="setting-switch">
          <input
            type="checkbox"
            aria-label="启用应用锁"
            checked={status.enabled}
            disabled={busy || !hasLocalSecret}
            onChange={(event) =>
              void apply(
                () => appLockClient.setConfig({ enabled: event.target.checked }),
                event.target.checked ? "应用锁已开启（下次启动生效）" : "应用锁已关闭",
              )
            }
          />
          <span />
        </label>
      </div>

      <div className="settings-card">
        <div className="settings-icon cyan">
          <KeyRound size={22} aria-hidden="true" />
        </div>
        <div className="settings-copy">
          <strong>数字密码</strong>
          <small>{status.hasPin ? "已设置 · 4-8 位数字（支持键盘输入）" : "未设置 · 4-8 位数字"}</small>
        </div>
        <div className="desktop-app-lock-actions">
          <button type="button" className="secondary settings-link" disabled={busy} onClick={openPinModal}>
            {status.hasPin ? "修改" : "设置"}
          </button>
          {canRemovePin && (
            <button
              type="button"
              className="secondary settings-link is-danger"
              disabled={busy}
              onClick={() => void apply(() => appLockClient.removeSecret("pin"), "数字密码已移除")}
            >
              移除
            </button>
          )}
        </div>
      </div>

      <div className="settings-card">
        <div className="settings-icon purple">
          <Grid3x3 size={22} aria-hidden="true" />
        </div>
        <div className="settings-copy">
          <strong>滑动图案</strong>
          <small>{status.hasPattern ? "已设置 · 3×3 九宫格图案" : "未设置 · 至少连接 4 个点"}</small>
        </div>
        <div className="desktop-app-lock-actions">
          <button type="button" className="secondary settings-link" disabled={busy} onClick={openPatternModal}>
            {status.hasPattern ? "修改" : "设置"}
          </button>
          {canRemovePattern && (
            <button
              type="button"
              className="secondary settings-link is-danger"
              disabled={busy}
              onClick={() => void apply(() => appLockClient.removeSecret("pattern"), "滑动图案已移除")}
            >
              移除
            </button>
          )}
        </div>
      </div>

      {status.enabled && (
        <div className="settings-card">
          <div className="settings-icon blue">
            <LockKeyhole size={22} aria-hidden="true" />
          </div>
          <div className="settings-copy">
            <strong>立即锁定</strong>
            <small>立即显示解锁界面，验证后才可继续使用</small>
          </div>
          <button
            type="button"
            className="secondary settings-link"
            disabled={busy}
            onClick={() => {
              if (busy) return;
              setBusy(true);
              void appLockClient
                .lockNow()
                .then(() => onLocked())
                .catch((reason) => onStatus(reason instanceof Error ? reason.message : "锁定失败"))
                .finally(() => setBusy(false));
            }}
          >
            <LockKeyhole size={13} aria-hidden="true" />
            <span>立即锁定</span>
          </button>
        </div>
      )}

      <div className="desktop-app-lock-help">
        <div className="desktop-app-lock-help-head">
          <ShieldCheck size={15} aria-hidden="true" />
          <strong>安全说明</strong>
          <span>仅在应用启动时验证一次，本次打开期间不重复弹窗；本地凭据经 Argon2id 哈希与本机密钥加密存储。</span>
        </div>
        <details className="desktop-app-lock-help-more">
          <summary>
            <span>查看锁定规则与加密细节</span>
            <ChevronDown size={14} aria-hidden="true" />
          </summary>
          <ul>
            <li>桌面端仅在冷启动后首次进入主界面前验证；解锁后在应用关闭前，切换窗口、最小化或锁屏均不会再次拦截。</li>
            <li>数字密码（4-8 位）与滑动图案（至少 4 个点）均以 Argon2id 验证值形式加密保存于本地，绝不明文落库或上传。</li>
            <li>连续验证失败 5 次后将触发渐进式冷却锁定，防止暴力尝试。</li>
          </ul>
        </details>
      </div>

      {pinModalOpen && (
        <SharedDialog
          sizeStorageKey="app:app-lock-pin"
          title={status.hasPin ? "修改数字密码" : "设置数字密码"}
          eyebrow="APP LOCK PIN"
          icon={<KeyRound size={18} aria-hidden="true" />}
          size="small"
          className="desktop-app-lock-modal"
          closeDisabled={busy}
          busy={busy}
          onSubmit={submitPin}
          onClose={() => setPinModalOpen(false)}
          closeLabel="关闭数字密码设置"
          footer={
            <>
              <button type="button" className="secondary" disabled={busy} onClick={() => setPinModalOpen(false)}>
                取消
              </button>
              <button
                type="submit"
                className="primary"
                disabled={busy || !pinNext || !pinConfirm || (status.hasPin && !pinCurrent)}
              >
                {busy ? "正在保存…" : "保存"}
              </button>
            </>
          }
        >
          <p className="security-tip">
            {status.hasPin ? "修改数字密码需先验证当前密码。" : "设置 4-8 位数字密码，用于启动时解锁桌面客户端。"}
          </p>
          {status.hasPin && (
            <label>
              当前数字密码
              <input
                type="password"
                inputMode="numeric"
                autoComplete="off"
                maxLength={8}
                autoFocus
                placeholder="输入当前 4-8 位数字"
                value={pinCurrent}
                onChange={(event) => {
                  setPinCurrent(event.target.value.replace(/\D/g, ""));
                  setPinError("");
                }}
              />
            </label>
          )}
          <label>
            {status.hasPin ? "新的数字密码" : "数字密码"}
            <input
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              maxLength={8}
              autoFocus={!status.hasPin}
              placeholder="4-8 位数字"
              value={pinNext}
              onChange={(event) => {
                setPinNext(event.target.value.replace(/\D/g, ""));
                setPinError("");
              }}
            />
          </label>
          <label>
            再次输入新密码
            <input
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={8}
              placeholder="与上面输入一致"
              value={pinConfirm}
              onChange={(event) => {
                setPinConfirm(event.target.value.replace(/\D/g, ""));
                setPinError("");
              }}
            />
          </label>
          {pinError && (
            <p className="desktop-app-lock-error" role="alert">
              {pinError}
            </p>
          )}
        </SharedDialog>
      )}

      {patternModalOpen && (
        <SharedDialog
          sizeStorageKey="app:app-lock-pattern"
          title={status.hasPattern ? "修改滑动图案" : "设置滑动图案"}
          eyebrow="APP LOCK PATTERN"
          icon={<Grid3x3 size={18} aria-hidden="true" />}
          size="small"
          className="desktop-app-lock-modal"
          closeDisabled={busy}
          busy={busy}
          onClose={() => setPatternModalOpen(false)}
          closeLabel="关闭滑动图案设置"
          footer={
            <>
              <button type="button" className="secondary" disabled={busy} onClick={resetPattern}>
                重新绘制
              </button>
              <button type="button" className="secondary" disabled={busy} onClick={() => setPatternModalOpen(false)}>
                关闭
              </button>
            </>
          }
        >
          <div className="desktop-app-lock-modal-pattern">
            <p className="desktop-app-lock-step" aria-live="polite">
              {patternStepHint[patternStep]}
            </p>
            <AppLockPatternGrid
              disabled={busy}
              onComplete={(pattern) => void completePattern(pattern)}
              failureSignal={patternFailures}
            />
            {patternError && (
              <p className="desktop-app-lock-error" role="alert">
                {patternError}
              </p>
            )}
          </div>
        </SharedDialog>
      )}
    </section>
  );
}
