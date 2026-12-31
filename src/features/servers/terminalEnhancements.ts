import type { ILink, Terminal } from "@xterm/xterm";

const TERMINAL_FONT_SIZE_KEY = "cloudhub.terminal.fontSize";
const TERMINAL_COMMAND_BAR_KEY = "cloudhub.terminal.commandBarOpen";

export const TERMINAL_MIN_FONT_SIZE = 8;
export const TERMINAL_MAX_FONT_SIZE = 24;
export const TERMINAL_DEFAULT_FONT_SIZE = 10;
export const TERMINAL_FONT_SIZE_PRESETS = [8, 9, 10, 11, 12, 13, 14, 15, 16, 18, 20, 22, 24] as const;

export function clampTerminalFontSize(size: number): number {
  if (!Number.isFinite(size)) return TERMINAL_DEFAULT_FONT_SIZE;
  return Math.max(TERMINAL_MIN_FONT_SIZE, Math.min(TERMINAL_MAX_FONT_SIZE, Math.round(size)));
}

export function readTerminalFontSize(): number {
  try {
    const raw = localStorage.getItem(TERMINAL_FONT_SIZE_KEY);
    if (!raw) return TERMINAL_DEFAULT_FONT_SIZE;
    return clampTerminalFontSize(Number(raw));
  } catch {
    return TERMINAL_DEFAULT_FONT_SIZE;
  }
}

export function saveTerminalFontSize(size: number) {
  try {
    localStorage.setItem(TERMINAL_FONT_SIZE_KEY, String(clampTerminalFontSize(size)));
  } catch {
    /* ignore storage error */
  }
}

export function readTerminalCommandBarOpen(): boolean {
  try {
    return localStorage.getItem(TERMINAL_COMMAND_BAR_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveTerminalCommandBarOpen(open: boolean) {
  try {
    if (open) localStorage.setItem(TERMINAL_COMMAND_BAR_KEY, "1");
    else localStorage.removeItem(TERMINAL_COMMAND_BAR_KEY);
  } catch {
    /* ignore storage error */
  }
}

export type TerminalSearchMatch = {
  row: number;
  col: number;
  length: number;
};

export function searchTerminalBuffer(
  terminal: Terminal,
  query: string,
  options: { caseSensitive?: boolean; regex?: boolean } = {},
): { matches: TerminalSearchMatch[]; error?: string } {
  const trimmed = query;
  if (!trimmed) return { matches: [] };

  let matcher: RegExp;
  try {
    const pattern = options.regex ? trimmed : trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    matcher = new RegExp(pattern, options.caseSensitive ? "g" : "gi");
  } catch (reason) {
    return { matches: [], error: reason instanceof Error ? reason.message : "正则表达式无效" };
  }

  const buffer = terminal.buffer.active;
  const matches: TerminalSearchMatch[] = [];
  for (let row = 0; row < buffer.length; row += 1) {
    const line = buffer.getLine(row);
    if (!line) continue;
    const text = line.translateToString(true);
    if (!text) continue;
    matcher.lastIndex = 0;
    let hit: RegExpExecArray | null;
    while ((hit = matcher.exec(text)) !== null) {
      if (hit[0].length === 0) {
        matcher.lastIndex += 1;
        continue;
      }
      matches.push({ row, col: hit.index, length: hit[0].length });
      if (matches.length >= 5000) return { matches };
    }
  }
  return { matches };
}

export function highlightTerminalMatch(terminal: Terminal, match: TerminalSearchMatch | undefined) {
  if (!match) {
    terminal.clearSelection();
    return;
  }
  const targetTop = Math.max(0, match.row - Math.floor(terminal.rows / 3));
  terminal.scrollToLine(targetTop);
  terminal.select(match.col, match.row, match.length);
}

const URL_REGEX = /https?:\/\/[^\s"'<>`)\]]+/gi;

function trimUrlTrailingPunctuation(url: string): string {
  return url.replace(/[.,;:!?]+$/, "");
}

/**
 * Registers a native xterm LinkProvider for http/https URLs.
 * Requires Ctrl+Click (or Cmd+Click on macOS) to open externally so normal text selection is never disrupted.
 */
export function registerTerminalWebLinks(
  terminal: Terminal,
  onOpenUrl: (url: string) => void,
) {
  return terminal.registerLinkProvider({
    provideLinks(bufferLineNumber, callback) {
      const line = terminal.buffer.active.getLine(bufferLineNumber - 1);
      if (!line) {
        callback(undefined);
        return;
      }
      const text = line.translateToString(true);
      if (!text.includes("http://") && !text.includes("https://")) {
        callback(undefined);
        return;
      }
      const links: ILink[] = [];
      URL_REGEX.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = URL_REGEX.exec(text)) !== null) {
        const cleaned = trimUrlTrailingPunctuation(match[0]);
        if (!cleaned) continue;
        const startX = match.index + 1;
        const endX = match.index + cleaned.length;
        links.push({
          text: cleaned,
          range: {
            start: { x: startX, y: bufferLineNumber },
            end: { x: endX, y: bufferLineNumber },
          },
          decorations: {
            pointerCursor: true,
            underline: true,
          },
          activate(event, uri) {
            if (event.ctrlKey || event.metaKey) {
              onOpenUrl(uri);
            }
          },
        });
      }
      callback(links.length > 0 ? links : undefined);
    },
  });
}
