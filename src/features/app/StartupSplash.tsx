import { useEffect, useState } from "react";
import { emit } from "@tauri-apps/api/event";

export function StartupSplash({ onComplete }: { onComplete?: () => void }) {
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const totalDuration = reduced ? 250 : 1850;
    const exitLead = reduced ? 0 : 260;

    let leaveTimer: number | undefined;
    if (exitLead > 0) {
      leaveTimer = window.setTimeout(() => {
        setLeaving(true);
      }, totalDuration - exitLead);
    }

    const doneTimer = window.setTimeout(() => {
      if (onComplete) onComplete();
      else void emit("startup-animation-finished");
    }, totalDuration);

    return () => {
      if (leaveTimer !== undefined) window.clearTimeout(leaveTimer);
      window.clearTimeout(doneTimer);
    };
  }, [onComplete]);

  return (
    <main
      className={`startup-splash${leaving ? " is-leaving" : ""}`}
      aria-label="云枢工具箱正在启动"
    >
      <div className="startup-splash-backdrop" aria-hidden="true">
        <span className="startup-splash-grid" />
        <span className="startup-splash-aura startup-splash-aura-primary" />
        <span className="startup-splash-aura startup-splash-aura-secondary" />
      </div>

      <section className="startup-splash-content">
        <div className="startup-splash-emblem-wrap" aria-hidden="true">
          <span className="startup-splash-ripple" />
          <span className="startup-splash-ring" />
          <div className="startup-splash-emblem">
            <img className="startup-splash-logo" src="/cloudhub-logo.png" alt="" />
            <span className="startup-splash-sheen" />
          </div>
        </div>

        <div className="startup-splash-brand">
          <strong className="startup-splash-title">云枢工具箱</strong>
          <span className="startup-splash-caption">本地多云资源管理</span>
        </div>
      </section>

      <div className="startup-splash-footer">
        <div className="startup-splash-progress" role="status" aria-label="正在启动">
          <span className="startup-splash-progress-fill" />
        </div>
      </div>
    </main>
  );
}
