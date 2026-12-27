import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { desktopPetClient as client, type PetChatCall } from "../../platform/clients/desktopPet";

const outcomes = { success: "成功", failed: "失败", cancelled: "已取消" };

const previewCall: PetChatCall = {
  id: "preview", startedAt: Date.UTC(2026, 0, 1, 8), durationMs: 300, outcome: "success",
  trace: { request: { model: "示例模型" }, responseBody: "此记录用于预览详情布局。", httpStatus: null, eventStream: null, receivedBytes: 0, inputTokens: null, outputTokens: null },
};

export function PetChatCalls({ preview = false }: { preview?: boolean }) {
  const [calls, setCalls] = useState<PetChatCall[] | null>(null);
  const [error, setError] = useState(false);
  const rows = preview ? [previewCall] : calls;

  useEffect(() => {
    if (preview) return;
    let active = true;
    let revision = 0;
    async function refresh() {
      const current = ++revision;
      try {
        const rows = await client.chatCalls();
        if (active && current === revision) {
          setCalls(rows);
          setError(false);
        }
      } catch {
        if (active && current === revision) setError(true);
      }
    }
    const subscription = listen("pet-chat-calls-changed", refresh);
    void subscription.then(() => { if (active) void refresh(); }, () => { if (active) void refresh(); });
    return () => {
      active = false;
      void subscription.then(stop => stop(), () => {});
    };
  }, [preview]);

  return <section className="pet-chat-calls" aria-label="对话请求">
    <p className="pet-calls-banner">{preview ? "H5 调试使用示例记录。" : "本机保留最近 100 次对话调用，正文经脱敏后加密保存。"}</p>
    {error && <p className="pet-calls-state is-error" role="alert">无法读取模型调用记录，请返回设置后重试。</p>}
    {!error && rows === null && <p className="pet-calls-state" role="status">正在加载…</p>}
    {!error && rows?.length === 0 && <p className="pet-calls-state">暂无记录，发起一次对话后即可查看。</p>}
    {rows?.map(call => {
      const { request, endpoint, requestBody, responseBody, ...response } = call.trace;
      const tone = call.outcome === "success" ? "is-ok" : call.outcome === "failed" ? "is-err" : "is-warn";
      return <details key={call.id} className="pet-call-card">
        <summary>
          <div className="pet-call-head">
            <strong className="pet-call-title">{request?.model || "模型调用"}</strong>
            <span className={`pet-call-status ${tone}`}>{preview ? "模拟完成" : outcomes[call.outcome]}</span>
            <span className="pet-call-chevron" aria-hidden="true">›</span>
          </div>
          <div className="pet-call-meta">
            <span className="pet-call-duration">{call.durationMs.toLocaleString()} ms</span>
            <time dateTime={new Date(call.startedAt).toISOString()}>{new Date(call.startedAt).toLocaleString()}</time>
          </div>
        </summary>
        <div className="pet-chat-call-parameters">
          <strong>接口地址</strong>
          <pre>{endpoint ? `POST ${endpoint}` : "无已记录的地址"}</pre>
          <strong>{requestBody == null ? "上送参数摘要" : "上送参数"}</strong>
          <pre>{JSON.stringify(requestBody ?? request, null, 2)}</pre>
          <strong>返回参数</strong>
          <pre>{responseBody == null ? "无已记录的正文" : typeof responseBody === "string" ? responseBody : JSON.stringify(responseBody, null, 2)}</pre>
          <strong>响应信息</strong>
          <pre>{JSON.stringify(response, null, 2)}</pre>
        </div>
      </details>;
    })}
  </section>;
}
