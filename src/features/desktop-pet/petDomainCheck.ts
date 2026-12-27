const ALIYUN_DETECT_WS_URL = "wss://boce.aliyun.com/detect";
const DOMAIN_DETECT_TIMEOUT_MS = 16_000;

const IGNORED_FILE_EXTS = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "bmp",
  "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "csv",
  "txt", "md", "json", "yaml", "yml", "xml", "toml", "ini", "env", "log",
  "zip", "rar", "7z", "tar", "gz", "exe", "msi", "apk", "dmg", "deb",
  "ts", "tsx", "js", "jsx", "mjs", "cjs", "css", "scss", "less", "html", "htm",
  "rs", "go", "py", "java", "php", "rb", "c", "cpp", "h", "sh", "bat", "ps1", "sql",
  "mp3", "mp4", "wav", "mov", "avi", "mkv", "pem", "key", "crt", "cer", "p12", "pfx",
]);

interface DnsRecordItem {
  type: string;
  values: string[];
}

interface DomainDetectAcc {
  valid: boolean | null;
  registrar: string | null;
  aliyunDomain: boolean | null;
  expired: boolean | null;
  statusList: string[];
  dnsServers: string[];
  includeAliDns: boolean | null;
  authRecords: DnsRecordItem[];
  recursiveRecords: DnsRecordItem[];
  recursiveOk: boolean | null;
  ttl: number | null;
  beian: boolean | null;
  icpNumber: string | null;
  icpBlack: boolean | null;
  miitBlack: boolean | null;
  pingOk: boolean | null;
  httpCode: number | null;
  httpTimeout: boolean | null;
}

function emptyAcc(): DomainDetectAcc {
  return {
    valid: null,
    registrar: null,
    aliyunDomain: null,
    expired: null,
    statusList: [],
    dnsServers: [],
    includeAliDns: null,
    authRecords: [],
    recursiveRecords: [],
    recursiveOk: null,
    ttl: null,
    beian: null,
    icpNumber: null,
    icpBlack: null,
    miitBlack: null,
    pingOk: null,
    httpCode: null,
    httpTimeout: null,
  };
}

function isIpLiteral(host: string): boolean {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true;
  if (host.includes(":")) return true;
  return false;
}

function isPlausibleDomain(host: string): boolean {
  const clean = host.trim().toLowerCase().replace(/\.$/, "");
  if (!clean || clean.length > 253 || !clean.includes(".") || isIpLiteral(clean)) return false;
  if (clean.includes("..")) return false;
  const labels = clean.split(".");
  if (labels.length < 2) return false;
  const tld = labels[labels.length - 1];
  if (!/^[a-z]{2,24}$/.test(tld) && !/^xn--[a-z0-9-]{2,24}$/.test(tld)) return false;
  if (IGNORED_FILE_EXTS.has(tld)) return false;
  return labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
}

export function extractPetDomainTarget(rawText: string): { domain: string; displayTarget: string } | null {
  const trimmed = rawText.trim();
  if (!trimmed || trimmed.length > 260 || trimmed.includes("\n")) return null;
  // 排除邮箱账号（走身份验证器速查）
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) return null;

  // 允许常见前缀，如“查域名 xxx”、“域名检测 xxx”、“阿里云域名检测 xxx”
  const stripped = trimmed
    .replace(/^(?:请帮我|帮我|请)?(?:用阿里云)?(?:查一下|查询|检测一下|检测|查域名|域名检测|网站检测|阿里云域名检测)\s*[:：]?\s*/i, "")
    .replace(/[。？?！!]+$/g, "")
    .trim();

  if (!stripped || /\s/.test(stripped)) return null;

  const candidateUrl = /^https?:\/\//i.test(stripped) ? stripped : `https://${stripped}`;
  let parsed: URL;
  try {
    parsed = new URL(candidateUrl);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (!isPlausibleDomain(host)) return null;
  return { domain: host, displayTarget: stripped };
}

function normalizeDnsRecords(data: Record<string, unknown>): DnsRecordItem[] {
  const rawList = Array.isArray(data.records)
    ? data.records
    : Array.isArray(data.recordList)
      ? data.recordList
      : Array.isArray(data.list)
        ? data.list
        : [];
  const out: DnsRecordItem[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const type = String(rec.type ?? rec.recordType ?? "").trim().toUpperCase();
    const valuesRaw = Array.isArray(rec.values)
      ? rec.values
      : Array.isArray(rec.value)
        ? rec.value
        : rec.value != null
          ? [rec.value]
          : [];
    const values = valuesRaw.map(v => String(v).trim()).filter(Boolean);
    if (type && values.length > 0) out.push({ type, values });
  }
  return out;
}

function toNumberOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const num = Number(value);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

function formatReport(domain: string, displayTarget: string, acc: DomainDetectAcc): string {
  const titleSuffix = displayTarget !== domain ? `（输入：\`${displayTarget}\`）` : "";
  const lines: string[] = [
    `### 阿里云域名检测 · \`${domain}\`${titleSuffix}`,
    "",
    "| 检测项 | 结果 |",
    "| :--- | :--- |",
  ];

  const validText = acc.valid === false ? "❌ 域名无效或未注册" : "✅ 有效域名";
  lines.push(`| 域名有效性 | ${validText} |`);

  if (acc.registrar) {
    const aliTag = acc.aliyunDomain ? "（阿里云托管）" : "";
    lines.push(`| 注册商 | ${acc.registrar}${aliTag} |`);
  }
  if (acc.expired !== null) {
    lines.push(`| 到期状态 | ${acc.expired ? "⚠️ 已过期" : "✅ 正常未过期"} |`);
  }
  if (acc.statusList.length > 0) {
    lines.push(`| 域名状态 | ${acc.statusList.map(s => `\`${s}\``).join("、")} |`);
  }
  if (acc.beian !== null) {
    const icpDetail = acc.beian
      ? `✅ 已备案${acc.icpNumber ? `（\`${acc.icpNumber}\`）` : ""}${acc.icpBlack ? " · ⚠️ 备案异常" : ""}`
      : "未备案";
    lines.push(`| ICP 备案 | ${icpDetail} |`);
  }
  if (acc.miitBlack !== null) {
    lines.push(`| 工信部黑名单 | ${acc.miitBlack ? "⚠️ 命中黑名单" : "✅ 正常"} |`);
  }
  if (acc.pingOk !== null) {
    lines.push(`| Ping 连通性 | ${acc.pingOk ? "✅ 正常" : "⚠️ 不通或禁 Ping"} |`);
  }
  if (acc.httpCode !== null || acc.httpTimeout !== null) {
    const httpText = acc.httpTimeout
      ? "⚠️ 访问超时"
      : acc.httpCode !== null
        ? `${acc.httpCode >= 200 && acc.httpCode < 400 ? "✅" : "⚠️"} HTTP ${acc.httpCode}`
        : "-";
    lines.push(`| 网站状态 | ${httpText} |`);
  }
  if (acc.recursiveOk !== null || acc.ttl !== null) {
    const parts: string[] = [];
    if (acc.recursiveOk !== null) parts.push(acc.recursiveOk ? "✅ 递归解析正常" : "⚠️ 递归解析异常");
    if (acc.ttl !== null && acc.ttl > 0) parts.push(`TTL ${acc.ttl}s`);
    lines.push(`| 解析与 TTL | ${parts.join(" · ")} |`);
  }

  const allRecords: { type: string; value: string; source: string }[] = [];
  const seen = new Set<string>();
  const pushRecords = (items: DnsRecordItem[], source: string) => {
    for (const rec of items) {
      for (const val of rec.values) {
        const key = `${rec.type}|${val}`;
        if (seen.has(key)) continue;
        seen.add(key);
        allRecords.push({ type: rec.type, value: val, source });
      }
    }
  };
  pushRecords(acc.authRecords, "权威 DNS");
  pushRecords(acc.recursiveRecords, "递归 DNS");

  if (allRecords.length > 0) {
    lines.push("", "#### DNS 解析记录", "", "| 类型 | 记录值 | 来源 |", "| :--- | :--- | :--- |");
    for (const row of allRecords.slice(0, 16)) {
      lines.push(`| \`${row.type}\` | \`${row.value}\` | ${row.source} |`);
    }
  }

  if (acc.dnsServers.length > 0) {
    lines.push(
      "",
      `**权威 DNS 服务器**${acc.includeAliDns ? "（含阿里云 DNS）" : ""}：${acc.dnsServers.map(ns => `\`${ns}\``).join("、")}`,
    );
  }

  return lines.join("\n");
}

export function runPetAliyunDomainCheck(domain: string, displayTarget: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let socket: WebSocket;
    try {
      socket = new WebSocket(ALIYUN_DETECT_WS_URL);
    } catch {
      reject(new Error("无法初始化阿里云域名检测连接，请稍后重试"));
      return;
    }

    const acc = emptyAcc();
    let settled = false;
    let receivedAny = false;

    const finish = (err?: string) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      try { socket.close(); } catch { /* ignore */ }
      if (err) reject(new Error(err));
      else resolve(formatReport(domain, displayTarget, acc));
    };

    const timer = window.setTimeout(() => {
      if (receivedAny) finish();
      else finish("阿里云域名检测超时，请检查网络后重试");
    }, DOMAIN_DETECT_TIMEOUT_MS);

    socket.onopen = () => {
      try {
        socket.send(JSON.stringify({ type: "search", data: domain }));
      } catch {
        finish("发送阿里云域名检测请求失败");
      }
    };

    socket.onmessage = event => {
      let parsed: Record<string, unknown>;
      try {
        const raw = JSON.parse(String(event.data));
        if (!raw || typeof raw !== "object") return;
        parsed = raw as Record<string, unknown>;
      } catch {
        return;
      }

      receivedAny = true;
      const action = typeof parsed.action === "string" ? parsed.action : "";
      const ok = Number(parsed.code) === 200;
      const data = parsed.data && typeof parsed.data === "object"
        ? (parsed.data as Record<string, unknown>)
        : {};

      switch (action) {
        case "DOMAIN_VALID":
          acc.valid = ok;
          break;
        case "DOMAIN_REGISTRAR":
          if (ok) {
            if (typeof data.registrar === "string" && data.registrar.trim()) acc.registrar = data.registrar.trim();
            if (typeof data.aliyunDomain === "boolean") acc.aliyunDomain = data.aliyunDomain;
          }
          break;
        case "DOMAIN_EXPIRED_STATUS":
          if (ok && typeof data.expired === "boolean") acc.expired = data.expired;
          break;
        case "DOMAIN_STATUS":
          if (ok && Array.isArray(data.status)) {
            acc.statusList = data.status.map(v => String(v).trim()).filter(Boolean);
          }
          break;
        case "AUTHORITATIVE_DNS":
          if (ok) {
            if (Array.isArray(data.dnsServer)) {
              acc.dnsServers = data.dnsServer.map(v => String(v).trim()).filter(Boolean);
            }
            if (typeof data.includeAliDns === "boolean") acc.includeAliDns = data.includeAliDns;
          }
          break;
        case "AUTHORITATIVE_DNS_RESOLVE_RESULT":
          if (ok) acc.authRecords = normalizeDnsRecords(data);
          break;
        case "RECURSIVE_DNS_RESOLVE_RESULT":
          if (ok) acc.recursiveRecords = normalizeDnsRecords(data);
          break;
        case "RECURSIVE_STATUS":
          if (ok) acc.recursiveOk = data.status === "OK";
          break;
        case "TTL":
          if (ok) acc.ttl = toNumberOrNull(data.ttl);
          break;
        case "BEIAN_STATUS":
          if (ok) {
            acc.beian = data.beian === true;
            acc.icpNumber = typeof data.icpNumber === "string" ? data.icpNumber.trim() : null;
            acc.icpBlack = data.icpBlack === true;
          }
          break;
        case "MIIT_BLACK_LIST":
          if (ok) acc.miitBlack = data.inMiitBlackList === true;
          break;
        case "PING_STATUS":
          if (ok) acc.pingOk = data.status === "OK";
          break;
        case "WEBSITE_STATUS":
          if (ok) {
            acc.httpCode = toNumberOrNull(data.httpCode);
            acc.httpTimeout = data.timeout === true;
          }
          break;
        case "CLOSE":
          finish();
          break;
      }
    };

    socket.onerror = () => {
      if (receivedAny) finish();
      else finish("连接阿里云域名检测服务失败，请检查网络后重试");
    };

    socket.onclose = () => {
      if (settled) return;
      if (receivedAny) finish();
      else finish("阿里云域名检测连接已断开，请重试");
    };
  });
}
