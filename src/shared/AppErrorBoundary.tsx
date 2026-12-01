import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, Copy, RotateCw } from "lucide-react";
import { sanitizeDiagnosticText } from "./diagnosticSanitize";
import "./app-error-boundary.css";

type Props = { children: ReactNode };
type State = { error: Error | null; info: string; copied: string };

/**
 * 应用级渲染兜底：缺少边界时任何渲染异常都会让 React 卸载整棵树，
 * 用户只看到空白窗口且无法自救。这里保留可读错误、可重载入口和脱敏诊断信息。
 */
export class AppErrorBoundary extends Component<Props, State> {
  state: State = { error: null, info: "", copied: "" };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // 只记录脱敏后的摘要，避免把邮箱或令牌写入控制台日志。
    console.error("[CloudHub] 界面渲染失败", sanitizeDiagnosticText(`${error.name}: ${error.message}`), sanitizeDiagnosticText(info.componentStack ?? ""));
  }

  private reload = () => {
    window.location.reload();
  };

  private copy = async () => {
    const { error, info } = this.state;
    const text = sanitizeDiagnosticText([
      `时间：${new Date().toISOString()}`,
      `页面：${window.location.pathname}${window.location.search}`,
      `错误：${error?.name ?? "Error"}: ${error?.message ?? "未知错误"}`,
      info ? `组件栈：${info}` : "",
    ].filter(Boolean).join("\n"));
    try {
      await navigator.clipboard.writeText(text);
      this.setState({ copied: "诊断信息已复制（已脱敏）" });
    } catch {
      this.setState({ copied: "复制失败，请手动截图错误信息" });
    }
  };

  render() {
    const { error, copied } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="app-error-boundary" role="alert">
        <section className="app-error-card">
          <header>
            <AlertTriangle size={18} aria-hidden="true" />
            <h1>界面渲染出错</h1>
          </header>
          <p className="app-error-summary">当前页面无法继续渲染，已停止运行以免界面处于不一致状态。重新加载后一般可以恢复，已保存的本地数据不受影响。</p>
          <pre className="app-error-detail">{sanitizeDiagnosticText(`${error.name || "Error"}: ${error.message || "未知错误"}`)}</pre>
          <div className="app-error-actions">
            <button type="button" className="primary" onClick={this.reload}><RotateCw size={14} aria-hidden="true" />重新加载界面</button>
            <button type="button" className="secondary" onClick={() => void this.copy()}><Copy size={14} aria-hidden="true" />复制诊断信息</button>
          </div>
          {copied && <p className="app-error-copied">{copied}</p>}
        </section>
      </div>
    );
  }
}
