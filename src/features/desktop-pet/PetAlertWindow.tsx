import { DialogHeaderActions } from "../../shared/DialogHeaderActions";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { PetPortrait } from "./PetPortrait";
import { useEffect, useState } from "react";
import { ArrowUpRight, BellOff, ChevronRight, Clock3, History, X } from "lucide-react";
import { listen } from "@tauri-apps/api/event";
import { defaultPetSettings, type PetSettings, petSeverityLabel, desktopPetClient as client, type PetAlert, type PetSnapshot } from "../../platform/clients/desktopPet";
import { notesClient } from "../../platform/clients/notes";
import { platformErrorMessage } from "../../platform/api";
import { usePetWindowTheme } from "./usePetWindowTheme";
import "./desktop-pet.css";

export function PetAlertWindow() {
  usePetWindowTheme();
  const [alert, setAlert] = useState<PetAlert | null>(null);
  const [appearance, setAppearance] = useState<PetSettings["appearance"]>(defaultPetSettings.appearance);
  const [error, setError] = useState("");
  const work = async (action: () => Promise<void>) => { try { await action(); } catch (e) { setError(platformErrorMessage(e)); } };
  useEffect(() => {
    let active = true;
    void client.settings().then(settings => { if (active) setAppearance(settings.appearance); }).catch(e => { if (active) setError(platformErrorMessage(e)); });
    const appearanceChanged = listen<PetSettings>("pet-settings-changed", e => setAppearance(e.payload.appearance));
    void client.notice().then(setAlert).catch(e => setError(platformErrorMessage(e)));
    const event = listen<PetAlert>("pet-notification", e => setAlert(e.payload));
    const changed = listen<PetSnapshot>("pet-alerts-changed", e => setAlert(current => current && e.payload.alerts.some(a => a.key === current.key && a.ignored) ? { ...current, ignored: true } : current));
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") void work(client.dismiss); };
    window.addEventListener("keydown", key);
    return () => { active = false; void appearanceChanged.then(fn => fn()); void event.then(fn => fn()); void changed.then(fn => fn()); window.removeEventListener("keydown",key); };
  }, []);
  useEffect(() => { if (alert?.ignored) void work(client.dismiss); }, [alert?.ignored]);
  // Memo reminders reuse this window; their key is `notes:<noteId>:<fireAt>`.
  const noteId = alert?.section === "notes" ? Number(alert.key.split(":")[1]) : null;
  const dismissNote = async () => { if (noteId) await notesClient.dismissReminder(noteId); };
  const handleNote = (snoozeMinutes?: number) => void work(async () => { if (noteId && snoozeMinutes) await notesClient.snoozeReminder(noteId, snoozeMinutes); else await dismissNote(); await client.dismiss(); });
  const level = alert?.active ? alert.severity : "recovered";
  const detailParts = alert?.detail ? (() => {
    const idx = alert.detail.indexOf("；");
    return idx > 0 ? [alert.detail.slice(0, idx), alert.detail.slice(idx + 1)] : [null, alert.detail];
  })() : [null, ""];
  return <main className="modal-form-layout dialog-common-theme pet-desktop-notice" data-level={alert ? level : "idle"} role="dialog" aria-label="CloudHub 运维提醒">
    <header className="modal-head" onPointerDown={e => { if (e.button === 0 && !(e.target as HTMLElement).closest("button")) { e.preventDefault(); void work(() => getCurrentWindow().startDragging()); } }}>
      <span className="pet-notice-avatar" aria-hidden="true"><PetPortrait appearance={appearance} pose={alert?.active ? "alert" : "happy"} /></span>
      <strong>CloudHub<span>运维提醒</span></strong>
      <DialogHeaderActions showResize={false}><button className="close" onClick={() => void work(client.dismiss)} aria-label="关闭提醒" title="关闭提醒（Esc）"><X size={15} aria-hidden="true" /></button></DialogHeaderActions>
    </header>
    <div className="modal-body">
      {error && <p role="alert" className="pet-error">{error}</p>}
      {alert ? <>
        <div className="pet-notice-meta">
          <span className={`pet-notice-level ${level}`}><span className="pet-notice-dot" aria-hidden="true" />{noteId ? "备忘录提醒" : alert.active ? petSeverityLabel(alert.severity) : "已解除"}</span>
          {!noteId && <button className="pet-notice-history" onClick={() => void work(() => client.open("settings"))}><History size={12} aria-hidden="true" />提醒记录<ChevronRight size={12} aria-hidden="true" /></button>}
        </div>
        <h1>{alert.title}</h1>
        {detailParts[0] && <p className="pet-notice-lead">{detailParts[0]}</p>}
        <p className="pet-notice-detail">{detailParts[1]}</p>
      </> : <p className="pet-notice-detail">暂无提醒</p>}
    </div>
    {alert && <footer className="modal-actions">
      {noteId ? <>
        <button className="primary" onClick={() => void work(notesClient.open)}>打开备忘录<ArrowUpRight size={13} aria-hidden="true" /></button>
        <button onClick={() => handleNote(10)}>10 分钟后</button>
        <button onClick={() => handleNote(60)}>1 小时后</button>
        <button className="pet-notice-ignore" onClick={() => handleNote()}>完成</button>
      </> : <>
        <button className="primary" onClick={() => void work(() => client.open(alert.section, alert.key))}>查看详情<ArrowUpRight size={13} aria-hidden="true" /></button>
        {alert.active && <>
          <button onClick={() => void work(async () => { await client.snooze(alert.key); await client.dismiss(); })}><Clock3 size={13} aria-hidden="true" />一小时后提醒</button>
          <button className="pet-notice-ignore" onClick={() => void work(async () => { await client.ignore([alert.key]); await client.dismiss(); })}><BellOff size={12} aria-hidden="true" />静音此预警</button>
        </>}
      </>}
    </footer>}
  </main>;
}
