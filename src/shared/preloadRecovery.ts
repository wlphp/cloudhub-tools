/**
 * Vite 懒加载分片失败时会派发 `vite:preloadError`：多见于窗口停留期间前端资源被重新构建或替换，
 * 旧页面请求的分片文件名已不存在。此时整页重载一次就能拿到新分片，比让 React 卸载整棵组件树更合理。
 * 同一会话只自动重试一次，避免资源真的缺失时陷入无限刷新；重试后仍失败则由 AppErrorBoundary 显示可读错误。
 */
const RETRY_KEY = "cloudhub.preload-retry";

export function installPreloadRecovery() {
  window.addEventListener("vite:preloadError", event => {
    try {
      if (sessionStorage.getItem(RETRY_KEY)) return;
      sessionStorage.setItem(RETRY_KEY, "1");
    } catch {
      // 存储不可用（隐私模式等）时不自动刷新，交由错误边界展示可读错误。
      return;
    }
    event.preventDefault();
    window.location.reload();
  });
}
