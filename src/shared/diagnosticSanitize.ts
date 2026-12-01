/**
 * 兜底界面与诊断信息共享的脱敏处理：崩溃文本可能夹带账号邮箱、OAuth 令牌或 API 密钥，
 * 展示、复制与日志都必须先经过这里。
 */
export function sanitizeDiagnosticText(raw: string): string {
  return raw
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "<邮箱已隐藏>")
    .replace(/\b1\/\/[A-Za-z0-9\-_./~+]{10,}/g, "<令牌已隐藏>")
    .replace(/\bAIza[0-9A-Za-z\-_]{20,}/g, "<密钥已隐藏>")
    .replace(/\b(sk|ak|pk)-[A-Za-z0-9\-_]{12,}/g, "<密钥已隐藏>")
    .replace(/\b(ghp|gho|ghs)_[A-Za-z0-9]{20,}/g, "<令牌已隐藏>")
    .replace(/(Bearer\s+)[A-Za-z0-9\-_.=]+/gi, "$1<令牌已隐藏>");
}
