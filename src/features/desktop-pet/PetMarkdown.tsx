import { useEffect, useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";

type Block =
  | { kind: "code"; lang: string; code: string }
  | { kind: "text"; content: string };

async function copyTextReliable(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    try {
      const textarea = document.createElement("textarea");
      textarea.value = value;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      textarea.style.pointerEvents = "none";
      document.body.appendChild(textarea);
      textarea.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(textarea);
      return ok;
    } catch {
      return false;
    }
  }
}

function splitBlocks(source: string): Block[] {
  const blocks: Block[] = [];
  const fence = /```([a-zA-Z0-9_+-]*)[ \t]*\r?\n([\s\S]*?)```/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = fence.exec(source)) !== null) {
    if (match.index > last) {
      blocks.push({ kind: "text", content: source.slice(last, match.index) });
    }
    blocks.push({ kind: "code", lang: match[1] || "", code: match[2].replace(/\r?\n$/, "") });
    last = fence.lastIndex;
  }
  if (last < source.length) {
    blocks.push({ kind: "text", content: source.slice(last) });
  }
  return blocks;
}

function renderInline(line: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(\*\*[^*\n]+\*\*|`[^`\n]+`)/g;
  let last = 0;
  let idx = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(line)) !== null) {
    if (match.index > last) {
      nodes.push(line.slice(last, match.index));
    }
    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**")) {
      nodes.push(<strong key={`${keyPrefix}-b-${idx++}`}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(<code key={`${keyPrefix}-c-${idx++}`} className="pet-md-inline-code">{token.slice(1, -1)}</code>);
    }
    last = pattern.lastIndex;
  }
  if (last < line.length) {
    nodes.push(line.slice(last));
  }
  return nodes;
}

function formatOtpDisplay(code: string): string {
  const clean = code.replace(/\s+/g, "");
  if (clean.length === 6) return `${clean.slice(0, 3)} ${clean.slice(3)}`;
  if (clean.length === 8) return `${clean.slice(0, 4)} ${clean.slice(4)}`;
  return clean;
}

interface ParsedOtpRow {
  issuer: string;
  account: string;
  code: string;
  ttlSeconds: number | null;
  ttlLabel: string;
}

function parseOtpRows(raw: string): ParsedOtpRow[] {
  return raw
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => {
      const parts = line.split("|").map(part => part.trim());
      if (parts.length < 3) return null;
      const [issuer, account, code, ttlRaw = ""] = parts;
      if (!code) return null;
      const secMatch = /^(\d+)s$/i.exec(ttlRaw);
      return {
        issuer: issuer || "身份验证器",
        account,
        code: code.replace(/\s+/g, ""),
        ttlSeconds: secMatch ? Number(secMatch[1]) : null,
        ttlLabel: ttlRaw,
      };
    })
    .filter((item): item is ParsedOtpRow => item !== null);
}

function OtpCodeList({ raw }: { raw: string }) {
  const rows = parseOtpRows(raw);
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    setElapsed(0);
    if (!rows.some(r => r.ttlSeconds !== null)) return;
    const timer = window.setInterval(() => {
      setElapsed(prev => prev + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [raw]);

  if (!rows.length) {
    return <CodeBlock lang="otp" code={raw} />;
  }

  async function handleCopy(code: string, index: number) {
    if (await copyTextReliable(code)) {
      setCopiedIdx(index);
      window.setTimeout(() => {
        setCopiedIdx(current => (current === index ? null : current));
      }, 1600);
    }
  }

  return (
    <div className="pet-otp-list" role="list" aria-label="身份验证器验证码列表">
      {rows.map((row, idx) => {
        const remaining = row.ttlSeconds === null ? null : Math.max(0, row.ttlSeconds - elapsed);
        const expired = remaining === 0;
        const copied = copiedIdx === idx;
        return (
          <div key={`${row.issuer}-${row.account}-${idx}`} className={`pet-otp-card${expired ? " is-expired" : ""}`} role="listitem">
            <div className="pet-otp-meta">
              <div className="pet-otp-head">
                <span className="pet-otp-issuer">{row.issuer}</span>
                {remaining !== null ? (
                  <span className={`pet-otp-ttl${remaining <= 5 ? " is-low" : ""}`}>
                    {expired ? "已过期，请重发刷新" : `剩余 ${remaining}s`}
                  </span>
                ) : row.ttlLabel ? (
                  <span className="pet-otp-ttl">{row.ttlLabel}</span>
                ) : null}
              </div>
              {row.account && <div className="pet-otp-account">{row.account}</div>}
            </div>
            <div className="pet-otp-actions">
              <button
                type="button"
                className={`pet-otp-code-btn${copied ? " is-copied" : ""}`}
                onClick={() => void handleCopy(row.code, idx)}
                title="点击一键复制验证码"
                aria-label={`复制 ${row.issuer} 验证码 ${row.code}`}
              >
                <span className="pet-otp-code">{formatOtpDisplay(row.code)}</span>
                <span className="pet-otp-copy-chip">
                  {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                  <span>{copied ? "已复制" : "复制"}</span>
                </span>
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    if (await copyTextReliable(code)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    }
  }
  return (
    <div className="pet-md-code-block">
      <div className="pet-md-code-head">
        <span>{lang || "text"}</span>
        <button type="button" onClick={() => void copy()} aria-label="复制代码">
          {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
          <span>{copied ? "已复制" : "复制"}</span>
        </button>
      </div>
      <pre><code>{code}</code></pre>
    </div>
  );
}

function isTableRow(line: string): boolean {
  const t = line.trim();
  return t.startsWith("|") && t.endsWith("|") && t.length > 2;
}

function isTableSeparator(line: string): boolean {
  const t = line.trim();
  if (!isTableRow(t)) return false;
  const cells = t.slice(1, -1).split("|").map(c => c.trim());
  return cells.length > 0 && cells.every(c => /^:?-{2,}:?$/.test(c));
}

function parseTableCells(line: string): string[] {
  return line.trim().slice(1, -1).split("|").map(c => c.trim());
}

function renderTextBlock(content: string, blockIndex: number): ReactNode {
  const lines = content.split(/\r?\n/);
  const elements: ReactNode[] = [];
  let listItems: { ordered: boolean; items: ReactNode[] } | null = null;
  let paragraph: string[] = [];

  const flushParagraph = () => {
    if (!paragraph.length) return;
    const text = paragraph.join("\n");
    if (text.trim()) {
      elements.push(
        <p key={`p-${blockIndex}-${elements.length}`}>
          {paragraph.map((line, i) => (
            <span key={i}>
              {i > 0 && <br />}
              {renderInline(line, `p-${blockIndex}-${elements.length}-${i}`)}
            </span>
          ))}
        </p>
      );
    }
    paragraph = [];
  };

  const flushList = () => {
    if (!listItems) return;
    const Tag = listItems.ordered ? "ol" : "ul";
    elements.push(
      <Tag key={`l-${blockIndex}-${elements.length}`} className="pet-md-list">
        {listItems.items.map((item, i) => <li key={i}>{item}</li>)}
      </Tag>
    );
    listItems = null;
  };

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const rawLine = lines[lineIdx];
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushParagraph();
      flushList();
      continue;
    }
    if (isTableRow(trimmed) && lineIdx + 1 < lines.length && isTableSeparator(lines[lineIdx + 1])) {
      flushParagraph();
      flushList();
      const headers = parseTableCells(trimmed);
      lineIdx += 2;
      const rows: string[][] = [];
      while (lineIdx < lines.length && isTableRow(lines[lineIdx])) {
        rows.push(parseTableCells(lines[lineIdx]));
        lineIdx++;
      }
      lineIdx--;
      elements.push(
        <div key={`tbl-${blockIndex}-${elements.length}`} className="pet-md-table-wrap">
          <table className="pet-md-table">
            <thead>
              <tr>{headers.map((h, ci) => <th key={ci}>{renderInline(h, `th-${blockIndex}-${lineIdx}-${ci}`)}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((row, ri) => (
                <tr key={ri}>
                  {headers.map((_, ci) => <td key={ci}>{renderInline(row[ci] ?? "", `td-${blockIndex}-${ri}-${ci}`)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }
    const heading = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (heading) {
      flushParagraph();
      flushList();
      const level = heading[1].length;
      const contentNodes = renderInline(heading[2], `h-${blockIndex}-${lineIdx}`);
      if (level === 1) elements.push(<h3 key={`h-${blockIndex}-${lineIdx}`} className="pet-md-heading">{contentNodes}</h3>);
      else elements.push(<h4 key={`h-${blockIndex}-${lineIdx}`} className="pet-md-heading">{contentNodes}</h4>);
      continue;
    }
    const ulMatch = /^[-*]\s+(.+)$/.exec(trimmed);
    if (ulMatch) {
      flushParagraph();
      if (!listItems || listItems.ordered) {
        flushList();
        listItems = { ordered: false, items: [] };
      }
      listItems.items.push(renderInline(ulMatch[1], `ul-${blockIndex}-${lineIdx}`));
      continue;
    }
    const olMatch = /^\d+\.\s+(.+)$/.exec(trimmed);
    if (olMatch) {
      flushParagraph();
      if (!listItems || !listItems.ordered) {
        flushList();
        listItems = { ordered: true, items: [] };
      }
      listItems.items.push(renderInline(olMatch[1], `ol-${blockIndex}-${lineIdx}`));
      continue;
    }
    flushList();
    paragraph.push(rawLine);
  }

  flushParagraph();
  flushList();
  return <>{elements}</>;
}

export function PetMarkdown({ text }: { text: string }) {
  const blocks = splitBlocks(text);
  return (
    <div className="pet-md" data-pet-message-text>
      {blocks.map((block, index) =>
        block.kind === "code" ? (
          block.lang.toLowerCase() === "otp" ? (
            <OtpCodeList key={`otp-${index}`} raw={block.code} />
          ) : (
            <CodeBlock key={`cb-${index}`} lang={block.lang} code={block.code} />
          )
        ) : (
          <div key={`tb-${index}`}>{renderTextBlock(block.content, index)}</div>
        )
      )}
    </div>
  );
}
