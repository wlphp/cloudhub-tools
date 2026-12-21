import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import jsQR from "jsqr";
import {
  Check,
  ClipboardPaste,
  Copy,
  History,
  ImageUp,
  Loader2,
  Trash2,
  Upload,
} from "lucide-react";
import { platformErrorMessage, runningInTauri, runningOnPhone } from "../../platform/api";
import { readDevToolboxClipboardImage } from "../../platform/clients/devToolbox";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_IMAGE_DIMENSION = 4096;
const FAST_DECODE_DIMENSION = 1600;
const QR_HISTORY_STORAGE_KEY = "cloudhub.dev-toolbox.qr-history";
const MAX_QR_HISTORY = 50;

interface QrHistoryEntry {
  id: string;
  content: string;
  fileName: string;
  createdAt: number;
}

function loadQrHistory(): QrHistoryEntry[] {
  try {
    const raw = window.localStorage.getItem(QR_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is QrHistoryEntry =>
        Boolean(item && typeof item.content === "string" && typeof item.createdAt === "number"),
      )
      .map((item) => ({
        id: String(item.id ?? `${item.createdAt}`),
        content: item.content,
        fileName: typeof item.fileName === "string" ? item.fileName : "未知来源",
        createdAt: item.createdAt,
      }))
      .slice(0, MAX_QR_HISTORY);
  } catch {
    return [];
  }
}

function saveQrHistory(entries: QrHistoryEntry[]) {
  try {
    window.localStorage.setItem(QR_HISTORY_STORAGE_KEY, JSON.stringify(entries.slice(0, MAX_QR_HISTORY)));
  } catch {
    // 忽略本地存储写入失败
  }
}

function formatHistoryTime(ts: number): string {
  return new Date(ts).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("无法解析图片，请选择 PNG / JPEG / WebP / GIF 图片"));
    img.src = url;
  });
}

function decodeWithMaxDimension(img: HTMLImageElement, maxDimension: number): string | null {
  const naturalMax = Math.max(img.naturalWidth, img.naturalHeight);
  const scale = naturalMax > maxDimension ? maxDimension / naturalMax : 1;
  const width = Math.max(1, Math.round(img.naturalWidth * scale));
  const height = Math.max(1, Math.round(img.naturalHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("当前环境不支持图片识别");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);
  const imageData = ctx.getImageData(0, 0, width, height);
  const decoded = jsQR(imageData.data, imageData.width, imageData.height, {
    inversionAttempts: "attemptBoth",
  });
  return decoded?.data ? decoded.data : null;
}

export function DevToolboxQrSection({
  onToast,
}: {
  onToast?: (notice: { message: string; tone?: "success" | "error" | "info" }) => void;
}) {
  const [previewUrl, setPreviewUrl] = useState("");
  const [fileName, setFileName] = useState("");
  const [imageSize, setImageSize] = useState("");
  const [result, setResult] = useState("");
  const [errorText, setErrorText] = useState("");
  const [busy, setBusy] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [pasteBusy, setPasteBusy] = useState(false);
  const [copiedId, setCopiedId] = useState("");
  const [history, setHistory] = useState<QrHistoryEntry[]>(() => loadQrHistory());

  const inputRef = useRef<HTMLInputElement | null>(null);
  const previewRef = useRef<string | null>(null);
  const busyRef = useRef(false);
  const copiedTimerRef = useRef<number | null>(null);

  const revokePreview = useCallback(() => {
    if (previewRef.current) {
      URL.revokeObjectURL(previewRef.current);
      previewRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      revokePreview();
      if (copiedTimerRef.current) window.clearTimeout(copiedTimerRef.current);
    };
  }, [revokePreview]);

  const pushHistory = useCallback((content: string, source: string) => {
    const entry: QrHistoryEntry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      content,
      fileName: source,
      createdAt: Date.now(),
    };
    setHistory((prev) => {
      const next = [entry, ...prev].slice(0, MAX_QR_HISTORY);
      saveQrHistory(next);
      return next;
    });
  }, []);

  const processFile = useCallback(
    async (file: File) => {
      if (busyRef.current) return;
      if (!file.type.startsWith("image/")) {
        setErrorText("请粘贴或选择图片文件");
        return;
      }
      if (file.size > MAX_IMAGE_BYTES) {
        setErrorText("图片不能超过 10 MB");
        return;
      }
      const url = URL.createObjectURL(file);
      revokePreview();
      previewRef.current = url;
      setPreviewUrl(url);
      const displayName = file.name && file.name !== "image.png" ? file.name : "剪贴板图片";
      setFileName(displayName);
      setImageSize("");
      setResult("");
      setErrorText("");
      setCopiedId("");
      setBusy(true);
      busyRef.current = true;
      try {
        const img = await loadImage(url);
        if (img.naturalWidth > MAX_IMAGE_DIMENSION || img.naturalHeight > MAX_IMAGE_DIMENSION) {
          throw new Error(`图片尺寸不能超过 ${MAX_IMAGE_DIMENSION}×${MAX_IMAGE_DIMENSION}`);
        }
        setImageSize(`${img.naturalWidth}×${img.naturalHeight}`);
        const naturalMax = Math.max(img.naturalWidth, img.naturalHeight);
        let text = decodeWithMaxDimension(img, FAST_DECODE_DIMENSION);
        if (!text && naturalMax > FAST_DECODE_DIMENSION) {
          text = decodeWithMaxDimension(img, MAX_IMAGE_DIMENSION);
        }
        if (!text) {
          throw new Error("未在图片中识别到二维码，请确认图片清晰且包含完整二维码");
        }
        setResult(text);
        pushHistory(text, displayName);
        onToast?.({ message: "已识别二维码内容", tone: "success" });
      } catch (error) {
        setErrorText(error instanceof Error ? error.message : String(error));
      } finally {
        setBusy(false);
        busyRef.current = false;
      }
    },
    [onToast, pushHistory, revokePreview],
  );

  const processDataUrl = useCallback(
    async (dataUrl: string, displayName = "剪贴板图片.png") => {
      if (busyRef.current) return;
      revokePreview();
      setPreviewUrl(dataUrl);
      setFileName(displayName);
      setImageSize("");
      setResult("");
      setErrorText("");
      setCopiedId("");
      setBusy(true);
      busyRef.current = true;
      try {
        const img = await loadImage(dataUrl);
        if (img.naturalWidth > MAX_IMAGE_DIMENSION || img.naturalHeight > MAX_IMAGE_DIMENSION) {
          throw new Error(`图片尺寸不能超过 ${MAX_IMAGE_DIMENSION}×${MAX_IMAGE_DIMENSION}`);
        }
        setImageSize(`${img.naturalWidth}×${img.naturalHeight}`);
        const naturalMax = Math.max(img.naturalWidth, img.naturalHeight);
        let text = decodeWithMaxDimension(img, FAST_DECODE_DIMENSION);
        if (!text && naturalMax > FAST_DECODE_DIMENSION) {
          text = decodeWithMaxDimension(img, MAX_IMAGE_DIMENSION);
        }
        if (!text) {
          throw new Error("未在图片中识别到二维码，请确认图片清晰且包含完整二维码");
        }
        setResult(text);
        pushHistory(text, displayName);
        onToast?.({ message: "已识别二维码内容", tone: "success" });
      } catch (error) {
        setErrorText(error instanceof Error ? error.message : String(error));
      } finally {
        setBusy(false);
        busyRef.current = false;
      }
    },
    [onToast, pushHistory, revokePreview],
  );

  useEffect(() => {
    function handlePaste(event: ClipboardEvent) {
      const items = event.clipboardData?.items;
      if (items) {
        const imageItem = Array.from(items).find(
          (item) => item.kind === "file" && item.type.startsWith("image/"),
        );
        const file = imageItem?.getAsFile() ?? null;
        if (file && file.size > 0) {
          event.preventDefault();
          void processFile(file);
          return;
        }
      }
      if (runningInTauri && !runningOnPhone) {
        const target = event.target as HTMLElement | null;
        const isEditable = Boolean(
          target &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.isContentEditable),
        );
        if (isEditable) return;
        event.preventDefault();
        void (async () => {
          try {
            const nativeDataUrl = await readDevToolboxClipboardImage();
            if (nativeDataUrl) {
              await processDataUrl(nativeDataUrl, "剪贴板图片.png");
            }
          } catch (error) {
            setErrorText(platformErrorMessage(error));
          }
        })();
      }
    }
    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [processDataUrl, processFile]);

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragActive(true);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragActive(false);
    const file = Array.from(event.dataTransfer.files).find((item) => item.type.startsWith("image/"));
    if (!file) {
      setErrorText("请拖入图片文件");
      return;
    }
    void processFile(file);
  }

  async function pasteFromClipboard() {
    if (pasteBusy || busyRef.current) return;
    setPasteBusy(true);
    try {
      if (runningInTauri && !runningOnPhone) {
        const nativeDataUrl = await readDevToolboxClipboardImage();
        if (nativeDataUrl) {
          await processDataUrl(nativeDataUrl, "剪贴板图片.png");
          return;
        }
      }
      if (!navigator.clipboard?.read) {
        if (runningInTauri && !runningOnPhone) {
          setErrorText("剪贴板中没有图片，请先截图或复制图片后再粘贴");
          return;
        }
        throw new Error("当前环境不支持直接读取剪贴板");
      }
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const imageType = item.types.find((type) => type.startsWith("image/"));
        if (!imageType) continue;
        const blob = await item.getType(imageType);
        if (blob.size === 0) continue;
        const extension = imageType.split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "png";
        const file = new File([blob], `剪贴板图片.${extension}`, { type: imageType });
        await processFile(file);
        return;
      }
      setErrorText("剪贴板中没有图片，请先复制图片或按 Ctrl+V 粘贴");
    } catch (error) {
      const message = platformErrorMessage(error);
      setErrorText(`无法直接读取剪贴板（${message}），请按 Ctrl+V 粘贴图片`);
    } finally {
      setPasteBusy(false);
    }
  }

  function clearImage() {
    revokePreview();
    setPreviewUrl("");
    setFileName("");
    setImageSize("");
    setResult("");
    setErrorText("");
    setCopiedId("");
    if (inputRef.current) inputRef.current.value = "";
  }

  async function copyText(text: string, id: string) {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      if (copiedTimerRef.current) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => setCopiedId(""), 1500);
      onToast?.({ message: "已复制到剪贴板", tone: "success" });
    } catch {
      onToast?.({ message: "复制失败，请手动复制", tone: "error" });
    }
  }

  function removeHistoryEntry(id: string) {
    setHistory((prev) => {
      const next = prev.filter((item) => item.id !== id);
      saveQrHistory(next);
      return next;
    });
  }

  function clearHistory() {
    setHistory([]);
    saveQrHistory([]);
  }

  const resultStatus = useMemo(() => {
    if (result) return `识别完成，共 ${result.length} 个字符`;
    if (busy) return "正在解析图片中的二维码...";
    return "粘贴图片或选择本地图片后自动识别二维码内容";
  }, [busy, result]);

  return (
    <div className="dev-toolbox-panel dev-toolbox-qr-panel">
      <div className="dev-toolbox-qr-grid">
        <section className="dev-toolbox-qr-column">
          <div className="dev-toolbox-io-head">
            <span className="dev-toolbox-qr-heading">二维码图片</span>
            {previewUrl ? (
              <button type="button" className="dev-toolbox-link-btn" onClick={clearImage}>
                清空
              </button>
            ) : null}
          </div>

          <div
            className={`dev-toolbox-qr-drop${dragActive ? " is-drag" : ""}${previewUrl ? " has-image" : ""}`}
            role="button"
            tabIndex={0}
            aria-label="粘贴、拖拽或点击选择二维码图片"
            onClick={() => inputRef.current?.click()}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                inputRef.current?.click();
              }
            }}
            onDragOver={handleDragOver}
            onDragLeave={() => setDragActive(false)}
            onDrop={handleDrop}
          >
            {previewUrl ? (
              <img src={previewUrl} alt="待识别二维码图片" />
            ) : (
              <div className="dev-toolbox-qr-empty">
                <span className="dev-toolbox-qr-empty-icon">
                  <ImageUp size={22} aria-hidden="true" />
                </span>
                <strong>粘贴、拖拽或选择二维码图片</strong>
                <span>点击「粘贴图片」或直接按 Ctrl+V 粘贴截图</span>
                <small>PNG / JPEG / WebP / GIF，最大 10 MB</small>
              </div>
            )}
            {busy ? (
              <div className="dev-toolbox-qr-busy" role="status">
                <Loader2 size={18} className="dev-toolbox-qr-spin" aria-hidden="true" />
                <span>识别中...</span>
              </div>
            ) : null}
          </div>

          <div className="dev-toolbox-qr-toolbar">
            <div className="dev-toolbox-qr-toolbar-actions">
              <button
                type="button"
                className="dev-toolbox-btn is-primary"
                disabled={busy || pasteBusy}
                onClick={() => void pasteFromClipboard()}
              >
                {pasteBusy ? (
                  <Loader2 size={14} className="dev-toolbox-qr-spin" aria-hidden="true" />
                ) : (
                  <ClipboardPaste size={14} aria-hidden="true" />
                )}
                <span>{pasteBusy ? "读取剪贴板..." : "粘贴图片"}</span>
              </button>
              <button
                type="button"
                className="dev-toolbox-btn"
                disabled={busy}
                onClick={() => inputRef.current?.click()}
              >
                <Upload size={14} aria-hidden="true" />
                <span>选择图片</span>
              </button>
            </div>
            {fileName ? (
              <span className="dev-toolbox-qr-filename" title={fileName}>
                {fileName}
                {imageSize ? ` · ${imageSize}` : ""}
              </span>
            ) : null}
            <input
              ref={inputRef}
              type="file"
              accept="image/*"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void processFile(file);
              }}
            />
          </div>
        </section>

        <section className="dev-toolbox-qr-column">
          <div className="dev-toolbox-io-head">
            <span className="dev-toolbox-qr-heading">识别结果</span>
            <button
              type="button"
              className="dev-toolbox-link-btn"
              disabled={!result}
              onClick={() => void copyText(result, "qr-result")}
            >
              {copiedId === "qr-result" ? <Check size={13} /> : <Copy size={13} />}
              <span>{copiedId === "qr-result" ? "已复制" : "复制内容"}</span>
            </button>
          </div>

          {errorText ? (
            <div className="dev-toolbox-qr-alert" role="alert">
              <span>{errorText}</span>
            </div>
          ) : null}

          <textarea
            className="dev-toolbox-qr-result"
            readOnly
            placeholder="识别成功后在此显示二维码内容..."
            value={result}
          />

          <div className={`dev-toolbox-qr-status${result ? " is-success" : ""}`}>
            <span>{resultStatus}</span>
          </div>
        </section>
      </div>

      <section className="dev-toolbox-qr-history">
        <div className="dev-toolbox-io-head">
          <span className="dev-toolbox-qr-heading">
            <History size={14} aria-hidden="true" />
            <span>识别历史（{history.length}）</span>
          </span>
          {history.length > 0 ? (
            <button type="button" className="dev-toolbox-link-btn" onClick={clearHistory}>
              <Trash2 size={13} aria-hidden="true" />
              <span>清空历史</span>
            </button>
          ) : null}
        </div>

        {history.length === 0 ? (
          <div className="dev-toolbox-qr-history-empty">
            暂无识别历史，识别成功后会自动记录最近 {MAX_QR_HISTORY} 条二维码内容
          </div>
        ) : (
          <div className="dev-toolbox-table-wrap dev-toolbox-qr-history-list">
            <table className="dev-toolbox-table">
              <thead>
                <tr>
                  <th className="is-time">时间</th>
                  <th>识别内容</th>
                  <th className="is-source">来源</th>
                  <th className="is-ops">操作</th>
                </tr>
              </thead>
              <tbody>
                {history.map((item) => (
                  <tr key={item.id}>
                    <td className="dev-toolbox-qr-history-time">{formatHistoryTime(item.createdAt)}</td>
                    <td className="is-mono dev-toolbox-qr-history-content" title={item.content}>
                      <button
                        type="button"
                        className="dev-toolbox-qr-history-content-btn"
                        title="点击填入识别结果"
                        onClick={() => {
                          setResult(item.content);
                          setErrorText("");
                        }}
                      >
                        {item.content}
                      </button>
                    </td>
                    <td className="dev-toolbox-qr-history-source" title={item.fileName}>
                      {item.fileName}
                    </td>
                    <td className="is-ops">
                      <div className="dev-toolbox-row-actions">
                        <button
                          type="button"
                          className="dev-toolbox-icon-btn"
                          title="复制内容"
                          aria-label="复制内容"
                          onClick={() => void copyText(item.content, item.id)}
                        >
                          {copiedId === item.id ? <Check size={14} /> : <Copy size={14} />}
                        </button>
                        <button
                          type="button"
                          className="dev-toolbox-icon-btn is-danger"
                          title="删除记录"
                          aria-label="删除记录"
                          onClick={() => removeHistoryEntry(item.id)}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
