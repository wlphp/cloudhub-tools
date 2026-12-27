import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { platformErrorMessage } from "../../platform/api";
import { desktopPetClient as client, type PetActivityEntry, type PetActivityKind } from "../../platform/clients/desktopPet";

export function PetActivityHistory({ kind, mobile = false, preview = false }: { kind: PetActivityKind; mobile?: boolean; preview?: boolean }) {
  const [entries, setEntries] = useState<PetActivityEntry[] | null>(null);
  const [error, setError] = useState("");
  const label = kind === "voice" ? "语音识别" : kind === "tts" ? "语音合成" : "本地操作";
  const rows: PetActivityEntry[] | null = preview ? [{
    id: "preview", time: Date.UTC(2026, 0, 1, 8), durationMs: 250,
    title: `示例${label}`, status: "模拟完成", detail: "此记录用于预览详情布局。",
  }] : entries;

  useEffect(() => {
    if (preview) return;
    let active = true;
    let revision = 0;
    async function refresh() {
      const current = ++revision;
      try {
        const rows = await client.activityHistory(kind);
        if (active && current === revision) {
          setEntries(rows);
          setError("");
        }
      } catch (error) {
        if (active && current === revision) {
          setEntries(null);
          setError(platformErrorMessage(error));
        }
      }
    }
    const subscription = listen<PetActivityKind>("pet-activity-changed", event => {
      if (event.payload === kind) void refresh();
    });
    void subscription.then(() => { if (active) void refresh(); }, () => { if (active) void refresh(); });
    return () => {
      active = false;
      void subscription.then(stop => stop(), () => {});
    };
  }, [kind, preview]);

  let description = `本机加密保留最近 100 条${label}记录。`;
  if (preview) description = "H5 调试使用示例记录。";
  else if (kind === "voice") description = mobile
    ? "本机加密保留最近 100 条识别调用的时间、耗时和状态。"
    : "本机加密保留最近 100 条识别记录，含未触发唤醒的语音文字，不保存录音。";
  return <section className="pet-chat-calls" aria-label={`${label}记录`}>
    <p className="pet-calls-banner">{description}</p>
    {error ? <p className="pet-calls-state is-error" role="alert">{error}</p> : !rows ? <p className="pet-calls-state" role="status">正在加载…</p> : rows.length === 0 && <p className="pet-calls-state">暂无记录。</p>}
    {rows?.map(entry => {
      const tone = /成功|完成/.test(entry.status) ? "is-ok" : /失败|错误|取消/.test(entry.status) ? "is-err" : "is-warn";
      return <details key={entry.id} className="pet-call-card">
        <summary>
          <div className="pet-call-head">
            <strong className="pet-call-title">{entry.title}</strong>
            <span className={`pet-call-status ${tone}`}>{entry.status}</span>
            <span className="pet-call-chevron" aria-hidden="true">›</span>
          </div>
          <div className="pet-call-meta">
            <span className="pet-call-duration">{entry.durationMs.toLocaleString()} ms</span>
            <time dateTime={new Date(entry.time).toISOString()}>{new Date(entry.time).toLocaleString()}</time>
          </div>
        </summary>
        <div className="pet-chat-call-parameters">
          {entry.detail && <><strong>{kind === "voice" ? "识别文字" : kind === "tts" ? "播报文字" : "执行结果"}</strong><pre>{entry.detail}</pre></>}
          {(kind !== "operation" || entry.endpoint) && <>
            <strong>接口地址</strong>
            <pre>{entry.endpoint || "该条为旧记录或本地处理，未采集接口地址。"}</pre>
            <strong>上送参数</strong>
            <pre>{entry.requestBody == null ? "未记录上送参数；音频和鉴权信息不保存。" : JSON.stringify(entry.requestBody, null, 2)}</pre>
            <strong>返回参数</strong>
            <pre>{entry.responseBody == null ? "未记录返回参数。" : JSON.stringify(entry.responseBody, null, 2)}</pre>
          </>}
        </div>
      </details>;
    })}
  </section>;
}
