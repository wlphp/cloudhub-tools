import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import { ArrowLeft, Image as ImageIcon, Keyboard, ScanLine, X } from "lucide-react";
import { cancel, Format, requestPermissions, scan } from "@tauri-apps/plugin-barcode-scanner";
import jsQR from "jsqr";
import { runningInTauri } from "../platform/api";

interface MobileQrScannerOverlayProps {
  onDecoded: (content: string) => void;
  onClose: () => void;
  onNotice: (message: string) => void;
}

type NativeBarcodeDetector = {
  detect: (source: ImageBitmapSource) => Promise<Array<{ rawValue?: string }>>;
};

function createQrBarcodeDetector(): NativeBarcodeDetector | null {
  try {
    const Ctor = (window as unknown as { BarcodeDetector?: new (opts?: { formats?: string[] }) => NativeBarcodeDetector }).BarcodeDetector;
    return Ctor ? new Ctor({ formats: ["qr_code"] }) : null;
  } catch {
    return null;
  }
}

function decodeCanvasWithJsQr(ctx: CanvasRenderingContext2D, width: number, height: number): string | null {
  const imageData = ctx.getImageData(0, 0, width, height);
  const full = jsQR(imageData.data, width, height, { inversionAttempts: "attemptBoth" });
  if (full?.data?.trim()) return full.data.trim();
  // 高密度二维码（如含中文的 otpauth://）居中裁切放大二次识别
  const cropSide = Math.round(Math.min(width, height) * 0.72);
  if (cropSide >= 160 && cropSide < Math.max(width, height)) {
    const sx = Math.round((width - cropSide) / 2);
    const sy = Math.round((height - cropSide) / 2);
    const cropData = ctx.getImageData(sx, sy, cropSide, cropSide);
    const cropped = jsQR(cropData.data, cropSide, cropSide, { inversionAttempts: "attemptBoth" });
    if (cropped?.data?.trim()) return cropped.data.trim();
  }
  return null;
}

function decodeImageFileWithJsQr(file: File): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onerror = () => resolve(null);
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => resolve(null);
      img.onload = () => {
        void (async () => {
          const detector = createQrBarcodeDetector();
          if (detector) {
            try {
              const hits = await detector.detect(img);
              const val = hits.find((item) => item.rawValue?.trim())?.rawValue?.trim();
              if (val) { resolve(val); return; }
            } catch { /* fallback to jsQR */ }
          }
          const maxSide = 1600;
          const scale = Math.min(1, maxSide / Math.max(img.width || 1, img.height || 1));
          const width = Math.max(1, Math.round(img.width * scale));
          const height = Math.max(1, Math.round(img.height * scale));
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext("2d", { willReadFrequently: true });
          if (!ctx) { resolve(null); return; }
          ctx.drawImage(img, 0, 0, width, height);
          resolve(decodeCanvasWithJsQr(ctx, width, height));
        })();
      };
      img.src = String(reader.result || "");
    };
    reader.readAsDataURL(file);
  });
}

export function MobileQrScannerOverlay({ onDecoded, onClose, onNotice }: MobileQrScannerOverlayProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const albumInputRef = useRef<HTMLInputElement | null>(null);
  const closedRef = useRef(false);
  const [statusText, setStatusText] = useState("将二维码放入框内，即可自动扫描");
  const [manualOpen, setManualOpen] = useState(false);
  const [manualValue, setManualValue] = useState("");
  const [cameraReady, setCameraReady] = useState(false);

  const stopAndClose = useCallback(() => {
    if (closedRef.current) return;
    closedRef.current = true;
    document.documentElement.classList.remove("mobile-qr-scanning");
    if (runningInTauri) {
      void cancel().catch(() => {});
    }
    onClose();
  }, [onClose]);

  const finishWithContent = useCallback((content: string) => {
    if (closedRef.current) return;
    closedRef.current = true;
    document.documentElement.classList.remove("mobile-qr-scanning");
    if (runningInTauri) {
      void cancel().catch(() => {});
    }
    onDecoded(content);
  }, [onDecoded]);

  useEffect(() => {
    closedRef.current = false;
    if (runningInTauri) {
      let active = true;
      void (async () => {
        try {
          const perm = await requestPermissions();
          if (!active || closedRef.current) return;
          if (perm !== "granted") {
            onNotice("请在系统设置中允许相机权限后重试。");
            stopAndClose();
            return;
          }
          document.documentElement.classList.add("mobile-qr-scanning");
          setCameraReady(true);
          const result = await scan({ windowed: true, formats: [Format.QRCode] });
          if (!active || closedRef.current) return;
          const content = result.content?.trim();
          if (content) {
            finishWithContent(content);
          } else {
            onNotice("没有读取到有效二维码。");
            stopAndClose();
          }
        } catch {
          if (!active || closedRef.current) return;
          stopAndClose();
        }
      })();
      return () => {
        active = false;
        document.documentElement.classList.remove("mobile-qr-scanning");
        void cancel().catch(() => {});
      };
    }

    // Browser H5 in-app camera scanner: native BarcodeDetector + high-res jsQR fallback
    let active = true;
    let stream: MediaStream | null = null;
    let rafId = 0;
    let frameCount = 0;
    let detecting = false;
    const detector = createQrBarcodeDetector();

    const scanFrame = () => {
      if (!active || closedRef.current) return;
      const video = videoRef.current;
      const canvas = canvasRef.current;
      frameCount += 1;
      if (video && canvas && video.readyState >= video.HAVE_ENOUGH_DATA && video.videoWidth > 0 && !detecting) {
        if (detector && frameCount % 3 === 1) {
          detecting = true;
          void detector.detect(video).then((hits) => {
            if (!active || closedRef.current) return;
            const val = hits.find((item) => item.rawValue?.trim())?.rawValue?.trim();
            if (val) { finishWithContent(val); return; }
          }).catch(() => {}).finally(() => {
            detecting = false;
          });
        } else if (frameCount % 2 === 0) {
          const targetW = Math.min(1080, video.videoWidth);
          const targetH = Math.round((video.videoHeight / video.videoWidth) * targetW);
          if (canvas.width !== targetW || canvas.height !== targetH) {
            canvas.width = targetW;
            canvas.height = targetH;
          }
          const ctx = canvas.getContext("2d", { willReadFrequently: true });
          if (ctx) {
            ctx.drawImage(video, 0, 0, targetW, targetH);
            const hit = decodeCanvasWithJsQr(ctx, targetW, targetH);
            if (hit) {
              finishWithContent(hit);
              return;
            }
          }
        }
      }
      rafId = window.requestAnimationFrame(scanFrame);
    };

    if (navigator.mediaDevices?.getUserMedia) {
      void navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false })
        .then((mediaStream) => {
          if (!active || closedRef.current) {
            mediaStream.getTracks().forEach((track) => track.stop());
            return;
          }
          stream = mediaStream;
          const video = videoRef.current;
          if (video) {
            video.srcObject = mediaStream;
            void video.play().then(() => {
              if (!active || closedRef.current) return;
              setCameraReady(true);
              rafId = window.requestAnimationFrame(scanFrame);
            }).catch(() => {
              setStatusText("摄像头预览未能启动，可使用下方「相册」或「手动输入」");
            });
          }
        })
        .catch(() => {
          if (!active || closedRef.current) return;
          setStatusText("当前环境未接入摄像头，可使用下方「相册」识码或「手动输入」");
        });
    } else {
      setStatusText("当前浏览器不支持调用摄像头，可使用下方「相册」或「手动输入」");
    }

    return () => {
      active = false;
      window.cancelAnimationFrame(rafId);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [finishWithContent, onNotice, stopAndClose]);

  async function handleAlbumChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setStatusText("正在识别相册图片中的二维码…");
    const decoded = await decodeImageFileWithJsQr(file);
    if (decoded) {
      finishWithContent(decoded);
    } else {
      setStatusText("未在图片中识别到有效二维码，请换一张更清晰的图片");
    }
  }

  function submitManual() {
    const trimmed = manualValue.trim();
    if (!trimmed) return;
    finishWithContent(trimmed);
  }

  return (
    <div className={`mobile-qr-overlay${runningInTauri && cameraReady ? " is-native-windowed" : ""}`} role="dialog" aria-modal="true" aria-label="扫一扫">
      {!runningInTauri && (
        <>
          <video ref={videoRef} className={`mobile-qr-video${cameraReady ? " is-ready" : ""}`} playsInline muted autoPlay />
          <canvas ref={canvasRef} hidden />
        </>
      )}
      <div className="mobile-qr-backdrop">
        <div className="mobile-qr-topbar">
          <button type="button" className="mobile-qr-back-btn" onClick={stopAndClose} aria-label="返回">
            <ArrowLeft size={20} aria-hidden="true" />
          </button>
          <strong>扫一扫</strong>
          <span aria-hidden="true" />
        </div>

        <div className="mobile-qr-stage">
          <div className="mobile-qr-frame" aria-hidden="true">
            <span className="mobile-qr-corner is-tl" />
            <span className="mobile-qr-corner is-tr" />
            <span className="mobile-qr-corner is-bl" />
            <span className="mobile-qr-corner is-br" />
            <span className="mobile-qr-laser" />
          </div>
          <p className="mobile-qr-hint">{statusText}</p>
        </div>

        <div className="mobile-qr-dock" role="toolbar" aria-label="其他识码方式">
          <input ref={albumInputRef} type="file" accept="image/*" hidden onChange={(event) => void handleAlbumChange(event)} />
          <button type="button" className="mobile-qr-dock-btn" onClick={() => albumInputRef.current?.click()}>
            <span className="mobile-qr-dock-circle"><ImageIcon size={21} aria-hidden="true" /></span>
            <span className="mobile-qr-dock-label">相册</span>
          </button>
          <button type="button" className="mobile-qr-dock-btn" onClick={() => setManualOpen(true)}>
            <span className="mobile-qr-dock-circle"><Keyboard size={21} aria-hidden="true" /></span>
            <span className="mobile-qr-dock-label">手动输入</span>
          </button>
        </div>
      </div>

      {manualOpen && (
        <div className="mobile-qr-manual-sheet" role="dialog" aria-label="手动输入二维码内容">
          <div className="mobile-qr-manual-head">
            <span><ScanLine size={15} aria-hidden="true" />粘贴或输入二维码内容</span>
            <button type="button" onClick={() => setManualOpen(false)} aria-label="关闭输入框"><X size={16} aria-hidden="true" /></button>
          </div>
          <textarea
            rows={3}
            value={manualValue}
            onChange={(event) => setManualValue(event.currentTarget.value)}
            placeholder="粘贴 otpauth://、数据迁移二维码或网址链接"
            autoFocus
          />
          <div className="mobile-qr-manual-actions">
            <button type="button" className="secondary" onClick={() => setManualOpen(false)}>取消</button>
            <button type="button" className="primary" disabled={!manualValue.trim()} onClick={submitManual}>识别内容</button>
          </div>
        </div>
      )}
    </div>
  );
}
