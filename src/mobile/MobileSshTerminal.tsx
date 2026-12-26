import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  CornerDownLeft,
  Eraser,
  Minus,
  Plus,
  Power,
  Terminal,
  Zap,
} from "lucide-react";
import type { Terminal as XtermTerminal } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";
import type { ManagedHost } from "../shared/types";
import { remoteClient } from "../platform/clients";
import { triggerMobileHaptic } from "./mobileButtonFeedback";

interface MobileSshTerminalProps {
  sessionId: string;
  host: ManagedHost | null;
  previewMode?: boolean;
  onDisconnect: () => Promise<void> | void;
  onError: (message: string) => void;
}

interface QuickKey {
  label: string;
  seq: string;
  tone?: "danger" | "accent";
  ariaLabel?: string;
}

const QUICK_KEYS: QuickKey[] = [
  { label: "ESC", seq: "\x1b", ariaLabel: "Escape" },
  { label: "TAB", seq: "\t", ariaLabel: "Tab 补全" },
  { label: "Ctrl+C", seq: "\x03", tone: "danger", ariaLabel: "中断当前命令 Ctrl+C" },
  { label: "Ctrl+D", seq: "\x04", ariaLabel: "退出当前会话 Ctrl+D" },
  { label: "Ctrl+L", seq: "\x0c", ariaLabel: "清屏 Ctrl+L" },
  { label: "Ctrl+Z", seq: "\x1a", ariaLabel: "挂起进程 Ctrl+Z" },
  { label: "|", seq: "|", ariaLabel: "管道符" },
  { label: "/", seq: "/", ariaLabel: "斜杠" },
  { label: "-", seq: "-", ariaLabel: "短横线" },
  { label: "~", seq: "~", ariaLabel: "主目录符号" },
];

const QUICK_SNIPPETS: Array<{ label: string; cmd: string }> = [
  { label: "系统概览", cmd: "uname -a && uptime" },
  { label: "磁盘空间", cmd: "df -h" },
  { label: "内存占用", cmd: "free -h" },
  { label: "容器列表", cmd: "docker ps --format 'table {{.Names}}\\t{{.Status}}\\t{{.Ports}}'" },
  { label: "端口监听", cmd: "ss -tulpn" },
  { label: "当前目录", cmd: "ls -la" },
  { label: "实时监控", cmd: "top" },
];

const TERMINAL_THEME = {
  background: "#0b0f17",
  foreground: "#e6edf3",
  cursor: "#ff7b29",
  cursorAccent: "#0b0f17",
  selectionBackground: "rgba(255, 123, 41, 0.28)",
  black: "#151b26",
  red: "#ff6b6b",
  green: "#3dd68c",
  yellow: "#f6c177",
  blue: "#58a6ff",
  magenta: "#c084fc",
  cyan: "#38bdf8",
  white: "#e6edf3",
  brightBlack: "#64748b",
  brightRed: "#ff8787",
  brightGreen: "#5eead4",
  brightYellow: "#fde047",
  brightBlue: "#79c0ff",
  brightMagenta: "#d8b4fe",
  brightCyan: "#67e8f9",
  brightWhite: "#ffffff",
};

function previewBanner(host: ManagedHost | null): string {
  const user = host?.username || "root";
  const addr = host?.host || "127.0.0.1";
  const name = host?.name || addr;
  return [
    `\x1b[38;5;208m╭──────────────────────────────────────────────╮\x1b[0m`,
    `\x1b[38;5;208m│\x1b[0m  \x1b[1;37mCloudHub Mobile Terminal\x1b[0m  \x1b[38;5;43m● 预览模式\x1b[0m        \x1b[38;5;208m│\x1b[0m`,
    `\x1b[38;5;208m╰──────────────────────────────────────────────╯\x1b[0m`,
    `\x1b[90mHost:\x1b[0m \x1b[36m${name}\x1b[0m (${user}@${addr}:${host?.port ?? 22})`,
    `\x1b[90mNote:\x1b[0m 浏览器预览模拟输出；打包至手机 App 后自动走原生加密 SSH 通道。`,
    `\x1b[90mTip:\x1b[0m 点击上方 ⚡ 快捷命令，或输入 \x1b[33mhelp\x1b[0m / \x1b[33mdf -h\x1b[0m / \x1b[33mfree -h\x1b[0m / \x1b[33muptime\x1b[0m 体验。`,
    "",
    `\x1b[1;32m${user}@${addr}\x1b[0m:\x1b[1;34m~\x1b[0m# `,
  ].join("\r\n");
}

function previewCommandReply(raw: string, host: ManagedHost | null): string {
  const cmd = raw.trim();
  const user = host?.username || "root";
  const addr = host?.host || "127.0.0.1";
  const prompt = `\r\n\x1b[1;32m${user}@${addr}\x1b[0m:\x1b[1;34m~\x1b[0m# `;
  if (!cmd) return prompt;
  if (cmd === "clear") return `\x1b[2J\x1b[H\x1b[1;32m${user}@${addr}\x1b[0m:\x1b[1;34m~\x1b[0m# `;
  if (cmd === "help") {
    return `\r\n\x1b[36m可用预览命令:\x1b[0m uname -a, uptime, df -h, free -h, ls -la, docker ps, ss -tulpn, clear${prompt}`;
  }
  if (cmd.startsWith("df")) {
    return [
      "",
      "\x1b[1mFilesystem      Size  Used Avail Use% Mounted on\x1b[0m",
      "/dev/vda1        60G   18G   40G  \x1b[32m31%\x1b[0m /",
      "tmpfs           2.0G     0  2.0G   0% /dev/shm",
      "/dev/vdb1       100G   42G   54G  \x1b[33m44%\x1b[0m /www",
    ].join("\r\n") + prompt;
  }
  if (cmd.startsWith("free")) {
    return [
      "",
      "\x1b[1m              total        used        free      shared  buff/cache   available\x1b[0m",
      "Mem:          3.8Gi       1.4Gi       1.1Gi        42Mi       1.3Gi       \x1b[32m2.2Gi\x1b[0m",
      "Swap:         2.0Gi          0B       2.0Gi",
    ].join("\r\n") + prompt;
  }
  if (cmd.includes("uptime") || cmd.includes("uname")) {
    return [
      "",
      `Linux ${host?.name?.replace(/\s+/g, "-") || "cloud-node"} 6.1.0-21-amd64 #1 SMP x86_64 GNU/Linux`,
      " 15:04:12 up 48 days,  6:21,  1 user,  load average: \x1b[32m0.14, 0.18, 0.12\x1b[0m",
    ].join("\r\n") + prompt;
  }
  if (cmd.startsWith("ls")) {
    return [
      "",
      "total 36",
      "drwx------  6 root root 4096 Dec 26 14:10 \x1b[1;34m.\x1b[0m",
      "drwxr-xr-x 20 root root 4096 Nov 12 09:02 \x1b[1;34m..\x1b[0m",
      "-rw-r--r--  1 root root  571 Apr 10  2025 .bashrc",
      "drwxr-xr-x  3 root root 4096 Dec 20 18:45 \x1b[1;34m.ssh\x1b[0m",
      "-rwxr-xr-x  1 root root 2140 Dec 25 22:00 \x1b[1;32mdeploy.sh\x1b[0m",
    ].join("\r\n") + prompt;
  }
  if (cmd.startsWith("docker")) {
    return [
      "",
      "\x1b[1mNAMES           STATUS          PORTS\x1b[0m",
      "nginx-proxy     \x1b[32mUp 19 days\x1b[0m      0.0.0.0:80->80/tcp, 0.0.0.0:443->443/tcp",
      "redis-cache     \x1b[32mUp 19 days\x1b[0m      127.0.0.1:6379->6379/tcp",
      "api-gateway     \x1b[32mUp 5 days\x1b[0m       127.0.0.1:8080->8080/tcp",
    ].join("\r\n") + prompt;
  }
  if (cmd.startsWith("ss")) {
    return [
      "",
      "\x1b[1mNetid  State   Local Address:Port   Process\x1b[0m",
      "tcp    LISTEN  0.0.0.0:22           sshd",
      "tcp    LISTEN  0.0.0.0:80           nginx",
      "tcp    LISTEN  0.0.0.0:443          nginx",
    ].join("\r\n") + prompt;
  }
  return `\r\n\x1b[90m[preview] executed:\x1b[0m ${cmd}${prompt}`;
}

export function MobileSshTerminal({
  sessionId,
  host,
  previewMode = false,
  onDisconnect,
  onError,
}: MobileSshTerminalProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<XtermTerminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const [fontSize, setFontSize] = useState(13);
  const [command, setCommand] = useState("");
  const [showSnippets, setShowSnippets] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [historyCursor, setHistoryCursor] = useState(-1);
  const [disconnecting, setDisconnecting] = useState(false);

  const syncTerminalSize = () => {
    const fit = fitRef.current;
    const term = termRef.current;
    if (!fit || !term) return;
    try {
      fit.fit();
      if (!previewMode && term.cols > 0 && term.rows > 0) {
        void remoteClient.resizeSsh(sessionId, term.cols, term.rows).catch(() => undefined);
      }
    } catch {
      // Container may not be visible yet during layout transition.
    }
  };

  useEffect(() => {
    let disposed = false;
    let resizeObserver: ResizeObserver | null = null;
    let termInstance: XtermTerminal | null = null;

    const mount = async () => {
      const [xtermMod, fitMod] = await Promise.all([
        import("@xterm/xterm"),
        import("@xterm/addon-fit"),
        import("@xterm/xterm/css/xterm.css"),
      ]);
      if (disposed || !viewportRef.current) return;

      const term = new xtermMod.Terminal({
        cursorBlink: true,
        cursorStyle: "bar",
        fontSize,
        lineHeight: 1.32,
        letterSpacing: 0,
        scrollback: 3000,
        convertEol: true,
        allowProposedApi: false,
        fontFamily: 'ui-monospace, "JetBrains Mono", "SFMono-Regular", Menlo, Consolas, monospace',
        theme: TERMINAL_THEME,
      });
      const fitAddon = new fitMod.FitAddon();
      term.loadAddon(fitAddon);
      term.open(viewportRef.current);

      termInstance = term;
      termRef.current = term;
      fitRef.current = fitAddon;

      requestAnimationFrame(() => {
        if (!disposed) syncTerminalSize();
      });

      if (previewMode) {
        term.write(previewBanner(host));
      }

      term.onData((data) => {
        if (previewMode) {
          if (data === "\r") {
            term.write(previewCommandReply("", host));
          } else if (data === "\x0c") {
            term.write(previewCommandReply("clear", host));
          } else if (data === "\x03") {
            term.write("^C" + previewCommandReply("", host));
          } else {
            term.write(data);
          }
          return;
        }
        void remoteClient.writeSsh(sessionId, data).catch((error) => {
          onError(error instanceof Error ? error.message : "发送输入失败");
        });
      });

      if (typeof ResizeObserver !== "undefined" && viewportRef.current) {
        resizeObserver = new ResizeObserver(() => syncTerminalSize());
        resizeObserver.observe(viewportRef.current);
      }
    };

    void mount();
    const handleViewportResize = () => syncTerminalSize();
    window.addEventListener("resize", handleViewportResize);
    window.visualViewport?.addEventListener("resize", handleViewportResize);

    return () => {
      disposed = true;
      window.removeEventListener("resize", handleViewportResize);
      window.visualViewport?.removeEventListener("resize", handleViewportResize);
      resizeObserver?.disconnect();
      termInstance?.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [sessionId, previewMode]);

  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.fontSize = fontSize;
    syncTerminalSize();
  }, [fontSize]);

  useEffect(() => {
    if (previewMode) return;
    let disposed = false;
    let reading = false;
    const poll = async () => {
      if (reading || disposed) return;
      reading = true;
      try {
        const output = await remoteClient.readSsh(sessionId);
        if (!disposed && output) {
          termRef.current?.write(output);
        }
      } catch (error) {
        if (!disposed) {
          onError(error instanceof Error ? `SSH 会话已断开：${error.message}` : "SSH 会话已断开");
          void onDisconnect();
        }
      } finally {
        reading = false;
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 120);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [sessionId, previewMode]);

  const sendRawSequence = async (seq: string) => {
    triggerMobileHaptic("light");
    if (previewMode) {
      if (seq === "\x0c") termRef.current?.write(previewCommandReply("clear", host));
      else if (seq === "\x03") termRef.current?.write("^C" + previewCommandReply("", host));
      else termRef.current?.write(seq);
      return;
    }
    try {
      await remoteClient.writeSsh(sessionId, seq);
    } catch (error) {
      onError(error instanceof Error ? error.message : "发送按键失败");
    }
  };

  const sendCommandText = async (rawCommand: string) => {
    const trimmed = rawCommand.trim();
    if (!trimmed) return;
    triggerMobileHaptic("light");
    setHistory((prev) => [trimmed, ...prev.filter((item) => item !== trimmed)].slice(0, 30));
    setHistoryCursor(-1);
    if (previewMode) {
      termRef.current?.write(`${trimmed}${previewCommandReply(trimmed, host)}`);
      return;
    }
    try {
      await remoteClient.writeSsh(sessionId, `${trimmed}\r`);
    } catch (error) {
      onError(error instanceof Error ? error.message : "发送命令失败");
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const next = command;
    setCommand("");
    void sendCommandText(next);
  };

  const handleClear = () => {
    triggerMobileHaptic("light");
    termRef.current?.clear();
    void sendRawSequence("\x0c");
  };

  const handleDisconnectClick = async () => {
    if (disconnecting) return;
    setDisconnecting(true);
    triggerMobileHaptic("medium");
    try {
      await onDisconnect();
    } finally {
      setDisconnecting(false);
    }
  };

  const addressLabel = host ? `${host.username}@${host.host}:${host.port}` : "SSH Session";

  return (
    <section className="mobile-terminal-pro" aria-label="SSH 终端会话">
      <header className="mobile-terminal-pro-header">
        <div className="mobile-terminal-pro-identity">
          <span className="mobile-terminal-pro-icon" aria-hidden="true">
            <Terminal size={15} />
          </span>
          <div className="mobile-terminal-pro-meta">
            <div className="mobile-terminal-pro-title-line">
              <i className={`mobile-terminal-pro-pulse${previewMode ? " is-preview" : ""}`} aria-hidden="true" />
              <strong title={host?.name ?? addressLabel}>{host?.name ?? host?.host ?? "SSH 终端"}</strong>
              {previewMode ? (
                <span className="mobile-terminal-pro-chip is-preview">预览</span>
              ) : host?.last_latency_ms != null ? (
                <span className="mobile-terminal-pro-chip">{host.last_latency_ms}ms</span>
              ) : null}
            </div>
            <small title={addressLabel}>{addressLabel}</small>
          </div>
        </div>
        <div className="mobile-terminal-pro-tools">
          <button
            type="button"
            className={`mobile-terminal-tool-btn${showSnippets ? " is-active" : ""}`}
            aria-label="快捷命令"
            title="快捷命令"
            onClick={() => {
              triggerMobileHaptic("light");
              setShowSnippets((value) => !value);
            }}
          >
            <Zap size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="mobile-terminal-tool-btn"
            aria-label="缩小字号"
            title="缩小字号"
            disabled={fontSize <= 10}
            onClick={() => setFontSize((size) => Math.max(10, size - 1))}
          >
            <Minus size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="mobile-terminal-tool-btn"
            aria-label="放大字号"
            title="放大字号"
            disabled={fontSize >= 18}
            onClick={() => setFontSize((size) => Math.min(18, size + 1))}
          >
            <Plus size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="mobile-terminal-tool-btn"
            aria-label="清屏"
            title="清屏"
            onClick={handleClear}
          >
            <Eraser size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="mobile-terminal-disconnect-btn"
            disabled={disconnecting}
            onClick={() => void handleDisconnectClick()}
          >
            <Power size={13} aria-hidden="true" />
            <span>断开</span>
          </button>
        </div>
      </header>

      {showSnippets && (
        <div className="mobile-terminal-snippets" role="region" aria-label="快捷运维命令">
          {QUICK_SNIPPETS.map((item) => (
            <button
              key={item.cmd}
              type="button"
              className="mobile-terminal-snippet-chip"
              onClick={() => {
                setShowSnippets(false);
                void sendCommandText(item.cmd);
              }}
            >
              <span>{item.label}</span>
              <code>{item.cmd.split(" ")[0]}</code>
            </button>
          ))}
        </div>
      )}

      <div
        className="mobile-terminal-pro-stage"
        onClick={() => termRef.current?.focus()}
      >
        <div ref={viewportRef} className="mobile-terminal-xterm-host" />
      </div>

      <div className="mobile-terminal-keybar" role="toolbar" aria-label="终端快捷按键">
        <div className="mobile-terminal-keybar-scroll">
          {QUICK_KEYS.map((item) => (
            <button
              key={item.label}
              type="button"
              className={`mobile-terminal-key${item.tone ? ` is-${item.tone}` : ""}`}
              aria-label={item.ariaLabel ?? item.label}
              onClick={() => void sendRawSequence(item.seq)}
            >
              {item.label}
            </button>
          ))}
          <button
            type="button"
            className="mobile-terminal-key is-arrow"
            aria-label="方向键上"
            onClick={() => void sendRawSequence("\x1b[A")}
          >
            <ArrowUp size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="mobile-terminal-key is-arrow"
            aria-label="方向键下"
            onClick={() => void sendRawSequence("\x1b[B")}
          >
            <ArrowDown size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="mobile-terminal-key is-arrow"
            aria-label="方向键左"
            onClick={() => void sendRawSequence("\x1b[D")}
          >
            <ArrowLeft size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="mobile-terminal-key is-arrow"
            aria-label="方向键右"
            onClick={() => void sendRawSequence("\x1b[C")}
          >
            <ArrowRight size={13} aria-hidden="true" />
          </button>
        </div>
      </div>

      <form className="mobile-terminal-pro-input" onSubmit={handleSubmit}>
        <label className="mobile-sr-only" htmlFor="mobile-ssh-command">输入 SSH 命令</label>
        <span className="mobile-terminal-prompt-mark" aria-hidden="true">❯</span>
        <input
          ref={inputRef}
          id="mobile-ssh-command"
          value={command}
          onChange={(event) => setCommand(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "ArrowUp" && history.length > 0) {
              event.preventDefault();
              const nextCursor = Math.min(history.length - 1, historyCursor + 1);
              setHistoryCursor(nextCursor);
              setCommand(history[nextCursor]);
            } else if (event.key === "ArrowDown" && historyCursor >= 0) {
              event.preventDefault();
              const nextCursor = historyCursor - 1;
              setHistoryCursor(nextCursor);
              setCommand(nextCursor >= 0 ? history[nextCursor] : "");
            }
          }}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder="输入命令并发送…"
        />
        <button
          type="submit"
          className="mobile-terminal-send-btn"
          disabled={!command.trim()}
          aria-label="发送命令"
        >
          <CornerDownLeft size={14} aria-hidden="true" />
          <span>发送</span>
        </button>
      </form>
    </section>
  );
}
