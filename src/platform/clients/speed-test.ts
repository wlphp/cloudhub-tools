import { runningInTauri } from "../api";
import { nativeOnly } from "./base";

export type SpeedTestConfig = { node: "cn-qiniu" | "cn-alipay" | "cloudflare" | "custom"; baseUrl: string; durationSecs: number; limitMib: number };
export type SpeedNetworkInfo = { publicIp: string | null; localIp: string | null; location: string | null; source: string; checkedAt: number; warning: string | null };
type SpeedPoint = { seconds: number; mbps: number; direction: "download" | "upload" };
export type SpeedRun = {
  id: string; node: string; endpoint: string; colo: string;
  status: "running" | "completed" | "cancelled" | "failed";
  phase: "connecting" | "latency" | "download" | "upload";
  startedAt: number; finishedAt: number | null; elapsedSecs: number;
  durationSecs: number; limitMib: number;
  downloadMbps: number | null; uploadMbps: number | null; latencyMs: number | null; jitterMs: number | null;
  trafficBytes: number; points: SpeedPoint[]; warnings: string[]; error: string | null;
};

// 浏览器预览专用隔离调试模拟（与原生测速完全隔离，明确标注为模拟结果）
let previewRun: SpeedRun | null = null;
const previewHistory: SpeedRun[] = [];
let previewStartMs = 0;

function advancePreviewRun(): SpeedRun | null {
  if (!previewRun || previewRun.status !== "running") return previewRun;
  const elapsed = Math.max(0, (Date.now() - previewStartMs) / 1000);
  const downloadOnly = previewRun.node.startsWith("cn-");
  const dlEnd = Math.max(2, previewRun.durationSecs);
  const totalEnd = downloadOnly ? dlEnd : dlEnd * 2;
  const points: SpeedPoint[] = [];
  const step = 0.5;
  const maxSample = Math.min(elapsed, totalEnd);
  for (let t = step; t <= maxSample; t += step) {
    if (t <= dlEnd) {
      const wave = 85 + Math.sin(t * 1.4) * 18 + Math.cos(t * 0.7) * 9;
      points.push({ seconds: Number(t.toFixed(1)), mbps: Number(Math.max(12, wave).toFixed(1)), direction: "download" });
    } else {
      const wave = 34 + Math.sin(t * 1.1) * 8 + Math.cos(t * 0.6) * 4;
      points.push({ seconds: Number(t.toFixed(1)), mbps: Number(Math.max(6, wave).toFixed(1)), direction: "upload" });
    }
  }
  const dlPoints = points.filter(p => p.direction === "download");
  const ulPoints = points.filter(p => p.direction === "upload");
  const avg = (list: SpeedPoint[]) => list.length ? Number((list.reduce((sum, item) => sum + item.mbps, 0) / list.length).toFixed(1)) : null;
  const phase: SpeedRun["phase"] = elapsed < 0.6 ? "connecting" : elapsed < 1.2 ? "latency" : elapsed <= dlEnd ? "download" : "upload";
  const dlMbps = avg(dlPoints);
  const ulMbps = downloadOnly ? null : avg(ulPoints);
  const bytes = Math.round(((dlMbps ?? 0) * Math.min(elapsed, dlEnd) + (ulMbps ?? 0) * Math.max(0, Math.min(elapsed, totalEnd) - dlEnd)) * 125_000);
  const done = elapsed >= totalEnd;
  previewRun = {
    ...previewRun,
    status: done ? "completed" : "running",
    phase,
    finishedAt: done ? Math.floor(Date.now() / 1000) : null,
    elapsedSecs: Number(Math.min(elapsed, totalEnd).toFixed(1)),
    downloadMbps: dlMbps,
    uploadMbps: ulMbps,
    latencyMs: elapsed >= 0.6 ? 24.6 : null,
    jitterMs: elapsed >= 0.6 ? 3.2 : null,
    trafficBytes: Math.min(bytes, previewRun.limitMib * 1024 * 1024),
    points,
  };
  if (done && !previewHistory.some(item => item.id === previewRun!.id)) {
    previewHistory.unshift(previewRun);
    if (previewHistory.length > 30) previewHistory.pop();
  }
  return previewRun;
}

export const speedTestClient = {
  networkInfo: async (): Promise<SpeedNetworkInfo> => {
    if (runningInTauri) return nativeOnly<SpeedNetworkInfo>("speed_test_network_info");
    return {
      publicIp: null,
      localIp: null,
      location: "本地调试模式（未探测真实网卡）",
      source: "preview-mock",
      checkedAt: Math.floor(Date.now() / 1000),
      warning: "当前为浏览器预览模拟模式，测速曲线与数值仅用于调试 UI。",
    };
  },
  status: async (): Promise<SpeedRun | null> => {
    if (runningInTauri) return nativeOnly<SpeedRun | null>("speed_test_status");
    return advancePreviewRun();
  },
  start: async (config: SpeedTestConfig): Promise<SpeedRun> => {
    if (runningInTauri) return nativeOnly<SpeedRun>("speed_test_start", { config });
    previewStartMs = Date.now();
    const id = `preview-${previewStartMs}`;
    previewRun = {
      id,
      node: config.node,
      endpoint: config.node === "custom" ? config.baseUrl : `preview://${config.node}`,
      colo: "本地调试模拟",
      status: "running",
      phase: "connecting",
      startedAt: Math.floor(previewStartMs / 1000),
      finishedAt: null,
      elapsedSecs: 0,
      durationSecs: config.durationSecs,
      limitMib: config.limitMib,
      downloadMbps: null,
      uploadMbps: null,
      latencyMs: null,
      jitterMs: null,
      trafficBytes: 0,
      points: [],
      warnings: ["本地调试模拟测速，非真实网络带宽结果"],
      error: null,
    };
    return previewRun;
  },
  cancel: async (id: string): Promise<void> => {
    if (runningInTauri) return nativeOnly<void>("speed_test_cancel", { id });
    if (previewRun && previewRun.id === id && previewRun.status === "running") {
      previewRun = { ...advancePreviewRun()!, status: "cancelled", finishedAt: Math.floor(Date.now() / 1000) };
      if (!previewHistory.some(item => item.id === previewRun!.id)) {
        previewHistory.unshift(previewRun);
      }
    }
  },
  history: async (): Promise<SpeedRun[]> => {
    if (runningInTauri) return nativeOnly<SpeedRun[]>("speed_test_history");
    return [...previewHistory];
  },
};
