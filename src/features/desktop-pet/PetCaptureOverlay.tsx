import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Check, Copy, Maximize, Square, Video, X } from "lucide-react";
import { desktopPetClient as client, type PetCaptureRegion } from "../../platform/clients/desktopPet";
import { platformErrorMessage } from "../../platform/api";
import { usePetWindowTheme } from "./usePetWindowTheme";
import "./desktop-pet.css";

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

type DragKind =
  | { type: "create"; startX: number; startY: number }
  | { type: "move"; startX: number; startY: number; origin: Rect }
  | { type: "resize"; handle: string; startX: number; startY: number; origin: Rect };

const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function formatDuration(ms: number) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const min = String(Math.floor(totalSec / 60)).padStart(2, "0");
  const sec = String(totalSec % 60).padStart(2, "0");
  return `${min}:${sec}`;
}

export function PetCaptureOverlay() {
  usePetWindowTheme();
  useLayoutEffect(() => {
    document.documentElement.classList.add("pet-window-page");
    return () => document.documentElement.classList.remove("pet-window-page");
  }, []);

  const mode = new URLSearchParams(window.location.search).get("mode") === "record" ? "record" : "screenshot";
  const [phase, setPhase] = useState<"selecting" | "recording">("selecting");
  const [rect, setRect] = useState<Rect | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [elapsedMs, setElapsedMs] = useState(0);
  const dragRef = useRef<DragKind | null>(null);
  const winMetaRef = useRef({ originX: 0, originY: 0, scale: window.devicePixelRatio || 1 });

  useEffect(() => {
    const win = getCurrentWindow();
    void Promise.all([win.outerPosition(), win.scaleFactor()])
      .then(([pos, scale]) => {
        winMetaRef.current = { originX: pos.x, originY: pos.y, scale };
      })
      .catch(() => {});

    if (mode === "record") {
      void client.screenRecordStatus().then(status => {
        if (status.recording) {
          setElapsedMs(status.elapsedMs ?? 0);
          setPhase("recording");
          const { originX, scale } = winMetaRef.current;
          const barX = Math.round(originX + Math.max(16, (window.innerWidth - 300) / 2) * scale);
          const barY = Math.round(winMetaRef.current.originY + 18 * scale);
          void client.resizeCaptureBar(barX, barY, 300, 44);
        }
      }).catch(() => {});
    }
  }, [mode]);

  useEffect(() => {
    if (phase !== "recording") return;
    const timer = window.setInterval(() => {
      setElapsedMs(prev => prev + 1000);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [phase]);

  const toPhysicalRegion = useCallback((r: Rect): PetCaptureRegion => {
    const { originX, originY, scale } = winMetaRef.current;
    return {
      x: Math.round(originX + r.left * scale),
      y: Math.round(originY + r.top * scale),
      width: Math.max(2, Math.round(r.width * scale)),
      height: Math.max(2, Math.round(r.height * scale)),
    };
  }, []);

  const hasValidRect = rect !== null && rect.width >= 6 && rect.height >= 6;

  const cancelOverlay = useCallback(() => {
    if (busy) return;
    void client.closeCaptureOverlay().catch(() => {
      void getCurrentWindow().close();
    });
  }, [busy]);

  const selectFullScreen = useCallback(() => {
    setError("");
    setRect({ left: 0, top: 0, width: window.innerWidth, height: window.innerHeight });
  }, []);

  const confirmScreenshot = useCallback(async (copyOnly: boolean) => {
    if (busy || !rect || rect.width < 6 || rect.height < 6) return;
    setBusy(true);
    setError("");
    try {
      await client.takeScreenshot(toPhysicalRegion(rect), copyOnly);
    } catch (reason) {
      setError(platformErrorMessage(reason, "截图失败"));
      setBusy(false);
    }
  }, [busy, rect, toPhysicalRegion]);

  const startRecording = useCallback(async () => {
    if (busy || !rect || rect.width < 6 || rect.height < 6) return;
    setBusy(true);
    setError("");
    try {
      const region = toPhysicalRegion(rect);
      await client.startScreenRecording(region);
      setElapsedMs(0);
      setPhase("recording");
      const { originX, originY, scale } = winMetaRef.current;
      const barWidth = 300;
      const barHeight = 44;
      const desiredLeft = clamp(rect.left + (rect.width - barWidth) / 2, 12, Math.max(12, window.innerWidth - barWidth - 12));
      const desiredTop = rect.top >= barHeight + 20 ? rect.top - barHeight - 10 : clamp(rect.top + rect.height + 10, 12, Math.max(12, window.innerHeight - barHeight - 12));
      await client.resizeCaptureBar(
        Math.round(originX + desiredLeft * scale),
        Math.round(originY + desiredTop * scale),
        barWidth,
        barHeight,
      );
    } catch (reason) {
      setError(platformErrorMessage(reason, "启动录屏失败"));
    } finally {
      setBusy(false);
    }
  }, [busy, rect, toPhysicalRegion]);

  const stopRecording = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await client.stopScreenRecording();
    } catch (reason) {
      setError(platformErrorMessage(reason, "停止录屏失败"));
      setBusy(false);
    }
  }, [busy]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && phase === "selecting") {
        event.preventDefault();
        cancelOverlay();
      } else if (event.key === "Enter" && phase === "selecting" && hasValidRect) {
        event.preventDefault();
        if (mode === "screenshot") void confirmScreenshot(false);
        else void startRecording();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [phase, hasValidRect, mode, cancelOverlay, confirmScreenshot, startRecording]);

  function startDrag(event: ReactPointerEvent<HTMLElement>, kind: DragKind) {
    if (event.button !== 0 || phase !== "selecting") return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = kind;
    setError("");
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    const maxW = window.innerWidth;
    const maxH = window.innerHeight;
    const curX = clamp(event.clientX, 0, maxW);
    const curY = clamp(event.clientY, 0, maxH);

    if (drag.type === "create") {
      const left = Math.min(drag.startX, curX);
      const top = Math.min(drag.startY, curY);
      const width = Math.abs(curX - drag.startX);
      const height = Math.abs(curY - drag.startY);
      setRect({ left, top, width, height });
      return;
    }

    const dx = curX - drag.startX;
    const dy = curY - drag.startY;
    const o = drag.origin;
    if (drag.type === "move") {
      setRect({
        left: clamp(o.left + dx, 0, Math.max(0, maxW - o.width)),
        top: clamp(o.top + dy, 0, Math.max(0, maxH - o.height)),
        width: o.width,
        height: o.height,
      });
      return;
    }

    let left = o.left;
    let top = o.top;
    let right = o.left + o.width;
    let bottom = o.top + o.height;
    if (drag.handle.includes("w")) left = clamp(o.left + dx, 0, right - 12);
    if (drag.handle.includes("e")) right = clamp(o.left + o.width + dx, left + 12, maxW);
    if (drag.handle.includes("n")) top = clamp(o.top + dy, 0, bottom - 12);
    if (drag.handle.includes("s")) bottom = clamp(o.top + o.height + dy, top + 12, maxH);
    setRect({ left, top, width: right - left, height: bottom - top });
  }

  function endDrag() {
    dragRef.current = null;
  }

  if (phase === "recording") {
    return (
      <div className="pet-record-bar" role="toolbar" aria-label="录屏控制条">
        <div
          className="pet-record-bar-drag"
          title="拖动工具条"
          onPointerDown={e => {
            if (e.button === 0) void getCurrentWindow().startDragging();
          }}
        >
          <span className="pet-record-dot" aria-hidden="true" />
          <span className="pet-record-time">录屏中 {formatDuration(elapsedMs)}</span>
          {rect && <span className="pet-record-dim">{Math.round(rect.width)}×{Math.round(rect.height)}</span>}
        </div>
        <button
          type="button"
          className="pet-record-stop-btn"
          disabled={busy}
          onClick={() => void stopRecording()}
          title="停止录屏并保存到桌面"
        >
          <Square size={12} aria-hidden="true" />
          <span>停止录屏</span>
        </button>
      </div>
    );
  }

  const toolbarTop = rect
    ? rect.top + rect.height + 52 <= window.innerHeight
      ? rect.top + rect.height + 10
      : Math.max(12, rect.top - 48)
    : window.innerHeight - 68;
  const toolbarLeft = rect
    ? clamp(rect.left + rect.width - 280, 12, Math.max(12, window.innerWidth - 320))
    : Math.max(12, (window.innerWidth - 280) / 2);

  return (
    <div
      className="pet-capture-backdrop"
      data-has-selection={hasValidRect || undefined}
      onPointerDown={e => startDrag(e, { type: "create", startX: e.clientX, startY: e.clientY })}
      onPointerMove={handlePointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    >
      {!hasValidRect && (
        <div className="pet-capture-guide">
          {mode === "screenshot" ? "拖拽框选截图区域，或点击下方「全屏」" : "拖拽框选录屏区域，或点击下方「全屏」"}
        </div>
      )}

      {rect && (
        <div
          className="pet-capture-selection"
          style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
          onPointerDown={e => startDrag(e, { type: "move", startX: e.clientX, startY: e.clientY, origin: rect })}
        >
          <div className="pet-capture-size">
            {Math.round(rect.width * winMetaRef.current.scale)} × {Math.round(rect.height * winMetaRef.current.scale)}
          </div>
          {HANDLES.map(handle => (
            <span
              key={handle}
              className={`pet-capture-handle pet-capture-handle-${handle}`}
              onPointerDown={e => startDrag(e, { type: "resize", handle, startX: e.clientX, startY: e.clientY, origin: rect })}
            />
          ))}
        </div>
      )}

      <div
        className="pet-capture-toolbar"
        style={{ left: toolbarLeft, top: toolbarTop }}
        role="toolbar"
        aria-label={mode === "screenshot" ? "截图工具条" : "录屏工具条"}
        onPointerDown={e => e.stopPropagation()}
      >
        {error && <span className="pet-capture-error" role="alert">{error}</span>}
        <button type="button" className="pet-capture-btn" onClick={selectFullScreen} disabled={busy} title="选择全屏区域">
          <Maximize size={14} aria-hidden="true" />
          <span>全屏</span>
        </button>
        {mode === "screenshot" ? (
          <>
            <button type="button" className="pet-capture-btn" onClick={() => void confirmScreenshot(true)} disabled={!hasValidRect || busy} title="仅复制到剪贴板">
              <Copy size={14} aria-hidden="true" />
              <span>复制</span>
            </button>
            <button type="button" className="pet-capture-btn pet-capture-btn-primary" onClick={() => void confirmScreenshot(false)} disabled={!hasValidRect || busy} title="保存截图到桌面并复制">
              <Check size={14} aria-hidden="true" />
              <span>保存桌面</span>
            </button>
          </>
        ) : (
          <button type="button" className="pet-capture-btn pet-capture-btn-primary" onClick={() => void startRecording()} disabled={!hasValidRect || busy} title="开始录制选定区域并保存到桌面">
            <Video size={14} aria-hidden="true" />
            <span>开始录屏</span>
          </button>
        )}
        <button type="button" className="pet-capture-btn" onClick={cancelOverlay} disabled={busy} title="取消（Esc）">
          <X size={14} aria-hidden="true" />
          <span>取消</span>
        </button>
      </div>
    </div>
  );
}
