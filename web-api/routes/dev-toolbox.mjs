import crypto from "node:crypto";
import { lookup } from "node:dns/promises";
import { Socket, isIP } from "node:net";
import { readBody, send, sendError } from "../core/http.mjs";
import { database } from "../core/database.mjs";

const PORT_SCAN_TIMEOUT_MS = 3000;
const PORT_SCAN_MAX_PORTS = 256;
const PORT_SCAN_CONCURRENCY = 32;

function normalizeScanHost(raw) {
  const host = String(raw || "").trim();
  if (!host) throw new Error("请输入目标主机（IP 或域名）");
  if (host.length > 253 || !/^[A-Za-z0-9._:\-\[\]]+$/.test(host)) {
    throw new Error("目标主机只能是 IP 或域名");
  }
  return host;
}

function normalizeScanPorts(rawPorts) {
  if (!Array.isArray(rawPorts)) throw new Error("端口列表格式无效");
  const ports = [...new Set(
    rawPorts
      .map(port => Number(port))
      .filter(port => Number.isInteger(port) && port >= 1 && port <= 65535),
  )].sort((a, b) => a - b);
  if (ports.length === 0) throw new Error("请输入至少一个有效端口（1-65535）");
  if (ports.length > PORT_SCAN_MAX_PORTS) throw new Error(`单次最多扫描 ${PORT_SCAN_MAX_PORTS} 个端口`);
  return ports;
}

async function resolveScanAddresses(host) {
  const family = isIP(host);
  if (family) return [{ address: host, family }];
  let rows;
  try {
    rows = await lookup(host, { all: true });
  } catch {
    throw new Error("无法解析目标主机，请检查 IP 或域名");
  }
  if (!rows.length) throw new Error("无法解析目标主机，请检查 IP 或域名");
  return rows.map(row => ({ address: row.address, family: row.family }));
}

function probeTcpPort(address, family, port) {
  return new Promise(resolve => {
    const started = Date.now();
    const socket = new Socket();
    let settled = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(PORT_SCAN_TIMEOUT_MS);
    socket.once("connect", () => finish({ status: "open", responseTimeMs: Date.now() - started }));
    socket.once("timeout", () => finish({ status: "timeout", responseTimeMs: null }));
    socket.once("error", error => {
      const code = error && error.code;
      finish({
        status: code === "ETIMEDOUT" || code === "ESOCKETTIMEDOUT" ? "timeout" : "closed",
        responseTimeMs: null,
      });
    });
    socket.connect({ host: address, port, family });
  });
}

async function probeSinglePort(addresses, port) {
  let sawClosed = false;
  for (const { address, family } of addresses) {
    const result = await probeTcpPort(address, family, port);
    if (result.status === "open") return { port, ...result };
    if (result.status === "closed") sawClosed = true;
  }
  return { port, status: sawClosed ? "closed" : "timeout", responseTimeMs: null };
}

async function scanHostPorts(host, rawPorts) {
  const normalizedHost = normalizeScanHost(host);
  const ports = normalizeScanPorts(rawPorts);
  const addresses = await resolveScanAddresses(normalizedHost);
  const results = new Array(ports.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < ports.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await probeSinglePort(addresses, ports[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PORT_SCAN_CONCURRENCY, ports.length) }, worker));
  return results;
}

// 浏览器预览专用隔离存储（不触碰原生加密数据库）
const previewKeys = [];
let nextId = 1;
const previewRsaKeys = [];
let nextRsaId = 1;

const VALID_RSA_BITS = new Set([1024, 2048, 3072, 4096]);
const VALID_RSA_PADDINGS = new Set(["pkcs1v15", "oaep-sha1", "oaep-sha256"]);
const VALID_RSA_SIG_SCHEMES = new Set(["pkcs1v15-sha256", "pkcs1v15-sha1", "pkcs1v15-sha512", "pss-sha256"]);
const VALID_RSA_FORMATS = new Set(["base64", "hex_upper", "hex_lower"]);

function maskRsaPrivatePreview(pem) {
  const trimmed = String(pem || "").trim();
  if (!trimmed) return "";
  const compact = trimmed.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  if (!compact) return "";
  if (compact.length <= 12) return "••••••••";
  return `${compact.slice(0, 6)}••••${compact.slice(-6)}`;
}

function rsaSummary(item) {
  return {
    id: item.id,
    remark: item.remark,
    keyBits: item.keyBits,
    encryptionPadding: item.encryptionPadding,
    signatureScheme: item.signatureScheme,
    outputFormat: item.outputFormat,
    publicKeyPem: item.publicKeyPem,
    hasPublicKey: Boolean(item.publicKeyPem.trim()),
    hasPrivateKey: Boolean(item.privateKeyPem.trim()),
    privateKeyPreview: maskRsaPrivatePreview(item.privateKeyPem),
    isDefault: item.isDefault,
    updatedAt: item.updatedAt,
  };
}

function listRsaSummaries() {
  return [...previewRsaKeys]
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || b.updatedAt - a.updatedAt || b.id - a.id)
    .map(rsaSummary);
}

function formatRsaBytes(buf, format) {
  if (format === "hex_upper") return buf.toString("hex").toUpperCase();
  if (format === "hex_lower") return buf.toString("hex");
  return buf.toString("base64");
}

function parseRsaEncodedBytes(raw, format, label) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) throw new Error(`${label}不能为空`);
  if (format === "base64") {
    return Buffer.from(trimmed.replace(/\s+/g, ""), "base64");
  }
  const compact = trimmed.replace(/\s+/g, "");
  const buf = Buffer.from(compact, "hex");
  if (compact.length !== buf.length * 2 || buf.length === 0) {
    throw new Error(`${label}不是有效的十六进制字符串`);
  }
  return buf;
}

function rsaPaddingOptions(paddingScheme) {
  if (paddingScheme === "oaep-sha1") {
    return { padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha1" };
  }
  if (paddingScheme === "oaep-sha256") {
    return { padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" };
  }
  return { padding: crypto.constants.RSA_PKCS1_PADDING };
}

function rsaSignParams(scheme) {
  if (scheme === "pkcs1v15-sha1") return { algorithm: "sha1", extra: {} };
  if (scheme === "pkcs1v15-sha512") return { algorithm: "sha512", extra: {} };
  if (scheme === "pss-sha256") {
    return {
      algorithm: "sha256",
      extra: {
        padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
        saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST,
      },
    };
  }
  return { algorithm: "sha256", extra: {} };
}

function transformRsaSingle(item, mode, text) {
  if (mode === "encrypt") {
    if (!item.publicKeyPem.trim()) throw new Error("当前规则未配置公钥");
    const out = crypto.publicEncrypt(
      { key: item.publicKeyPem, ...rsaPaddingOptions(item.encryptionPadding) },
      Buffer.from(text, "utf8"),
    );
    return formatRsaBytes(out, item.outputFormat);
  }
  if (mode === "decrypt") {
    if (!item.privateKeyPem.trim()) throw new Error("当前规则未配置私钥");
    const cipherBuf = parseRsaEncodedBytes(text, item.outputFormat, "密文");
    const plain = crypto.privateDecrypt(
      { key: item.privateKeyPem, ...rsaPaddingOptions(item.encryptionPadding) },
      cipherBuf,
    );
    return plain.toString("utf8");
  }
  if (mode === "sign") {
    if (!item.privateKeyPem.trim()) throw new Error("当前规则未配置私钥");
    const { algorithm, extra } = rsaSignParams(item.signatureScheme);
    const sig = crypto.sign(algorithm, Buffer.from(text, "utf8"), { key: item.privateKeyPem, ...extra });
    return formatRsaBytes(sig, item.outputFormat);
  }
  throw new Error("不支持的 RSA 操作模式");
}

function maskPreview(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "全零 IV（16 字节 0x00）";
  if (trimmed.length <= 8) return "*".repeat(trimmed.length);
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

function expectedLen(algorithm) {
  if (algorithm === "aes-192-cbc") return 24;
  if (algorithm === "aes-256-cbc") return 32;
  return 16;
}

function decodeMaterial(raw, encoding, len, label) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) throw new Error(`${label} 不能为空`);
  const buf = encoding === "hex"
    ? Buffer.from(trimmed.replace(/\s+/g, ""), "hex")
    : Buffer.from(trimmed, "utf8");
  if (encoding === "hex" && trimmed.replace(/\s+/g, "").length !== buf.length * 2) {
    throw new Error(`${label} 不是有效的十六进制字符串`);
  }
  if (buf.length !== len) {
    throw new Error(`${label} 长度不匹配：当前 ${buf.length} 字节，需要 ${len} 字节`);
  }
  return buf;
}

function decodeIv(raw, encoding) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return Buffer.alloc(16, 0);
  return decodeMaterial(trimmed, encoding, 16, "IV 偏移量");
}

function listSummaries() {
  return [...previewKeys]
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || b.updatedAt - a.updatedAt || b.id - a.id)
    .map(item => ({
      id: item.id,
      remark: item.remark,
      algorithm: item.algorithm,
      keyEncoding: item.keyEncoding,
      keyPreview: maskPreview(item.key),
      ivEncoding: item.ivEncoding,
      ivPreview: maskPreview(item.iv),
      hasIv: Boolean(item.iv.trim()),
      outputFormat: item.outputFormat,
      isDefault: item.isDefault,
      updatedAt: item.updatedAt,
    }));
}

function transformSingle(item, mode, text, format) {
  const key = decodeMaterial(item.key, item.keyEncoding, expectedLen(item.algorithm), "秘钥 Key");
  const iv = decodeIv(item.iv, item.ivEncoding);
  if (mode === "encrypt") {
    const cipher = crypto.createCipheriv(item.algorithm, key, iv);
    const out = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
    if (format === "hex_lower") return out.toString("hex");
    if (format === "base64") return out.toString("base64");
    return out.toString("hex").toUpperCase();
  }
  const trimmed = String(text || "").trim();
  if (!trimmed) throw new Error("密文不能为空");
  const buf = format === "base64"
    ? Buffer.from(trimmed, "base64")
    : Buffer.from(trimmed.replace(/\s+/g, ""), "hex");
  const decipher = crypto.createDecipheriv(item.algorithm, key, iv);
  const plain = Buffer.concat([decipher.update(buf), decipher.final()]);
  return plain.toString("utf8");
}

function computeDigest(algorithm, input, salt, saltMode) {
  if (algorithm === "hmac-sha256") {
    return crypto.createHmac("sha256", salt || "").update(input, "utf8").digest("hex");
  }
  const algo = algorithm === "md5" || algorithm === "sha1" || algorithm === "sha256" || algorithm === "sha512"
    ? algorithm
    : "md5";
  let payload = input;
  if (saltMode === "suffix") payload = `${input}${salt}`;
  else if (saltMode === "prefix") payload = `${salt}${input}`;
  else if (saltMode === "double_suffix") {
    const first = crypto.createHash(algo).update(input, "utf8").digest("hex");
    payload = `${first}${salt}`;
  }
  return crypto.createHash(algo).update(payload, "utf8").digest("hex");
}

function slice16(hex) {
  return hex.length >= 24 ? hex.slice(8, 24) : hex;
}

function normalizeSiteDomain(value) {
  return String(value || "").trim().replace(/^\*\./, "").replace(/\.+$/, "").toLowerCase();
}

function siteDomainMatches(query, candidate) {
  if (!query || !candidate) return false;
  return query === candidate || query.endsWith(`.${candidate}`) || candidate.endsWith(`.${query}`);
}

function panelUrlHost(panelUrl) {
  const rest = String(panelUrl || "").split("://").slice(-1)[0];
  const authority = rest.split(/[/?#]/)[0] || "";
  const host = authority.startsWith("[") ? authority.slice(1).split("]")[0] : authority.split(":")[0];
  return host.trim().replace(/\.+$/, "").toLowerCase();
}

function tableExists(db, name) {
  try {
    return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
  } catch {
    return false;
  }
}

function linkedAccountFromRow(row, source) {
  return {
    id: Number(row.id),
    accountName: String(row.account_name || ""),
    cloudType: String(row.cloud_type || ""),
    groupName: row.group_name ? String(row.group_name) : null,
    source,
  };
}

function lookupSiteOwnership(rawDomain, rawIps) {
  const domain = normalizeSiteDomain(rawDomain);
  if (!domain || domain.length > 253 || !/^[a-z0-9._-]+$/.test(domain)) {
    throw new Error("域名格式无效");
  }
  const ips = [...new Set(
    (Array.isArray(rawIps) ? rawIps : [])
      .map(value => String(value || "").trim().toLowerCase())
      .filter(value => value && value.length <= 64),
  )].slice(0, 32);
  const db = database();
  const hasAccounts = tableExists(db, "cloud_accounts");
  const hasHosts = tableExists(db, "managed_hosts");
  const accountById = id => {
    if (!hasAccounts) return null;
    try {
      const row = db.prepare("SELECT id,account_name,cloud_type,group_name FROM cloud_accounts WHERE id=? AND deleted_at IS NULL").get(Number(id));
      return row ? linkedAccountFromRow(row, "panel") : null;
    } catch {
      return null;
    }
  };
  const managedHostAccounts = (host, assetKey) => {
    if (!hasHosts || !hasAccounts) return [];
    const accounts = [];
    if (assetKey && String(assetKey).trim()) {
      try {
        accounts.push(...db.prepare("SELECT DISTINCT a.id,a.account_name,a.cloud_type,a.group_name FROM managed_hosts h JOIN cloud_accounts a ON a.id=h.source_account_id WHERE h.deleted_at IS NULL AND a.deleted_at IS NULL AND h.source_asset_key=? ORDER BY a.id LIMIT 3").all(String(assetKey).trim()).map(row => linkedAccountFromRow(row, "managedHost")));
      } catch { /* 旧库可能缺少关联列 */ }
    }
    if (accounts.length === 0 && host) {
      try {
        accounts.push(...db.prepare("SELECT DISTINCT a.id,a.account_name,a.cloud_type,a.group_name FROM managed_hosts h JOIN cloud_accounts a ON a.id=h.source_account_id WHERE h.deleted_at IS NULL AND a.deleted_at IS NULL AND lower(h.host)=? ORDER BY a.id LIMIT 3").all(host).map(row => linkedAccountFromRow(row, "managedHost")));
      } catch { /* 旧库可能缺少关联列 */ }
    }
    return accounts;
  };

  const panels = [];
  if (tableExists(db, "panel_connections")) {
    const hasLinks = tableExists(db, "certificate_source_links");
    let rows = [];
    try {
      rows = hasLinks
        ? db.prepare(`SELECT p.id,p.name,p.panel_url,p.group_name,p.status,p.source_account_id,p.source_asset_key,
            l.site_name,l.site_domains_json
          FROM panel_connections p
          LEFT JOIN certificate_source_links l ON l.panel_id=p.id
          WHERE p.deleted_at IS NULL
          ORDER BY p.sort_order ASC,p.name COLLATE NOCASE,l.id`).all()
        : db.prepare(`SELECT p.id,p.name,p.panel_url,p.group_name,p.status,p.source_account_id,p.source_asset_key,
            NULL AS site_name,NULL AS site_domains_json
          FROM panel_connections p
          WHERE p.deleted_at IS NULL
          ORDER BY p.sort_order ASC,p.name COLLATE NOCASE`).all();
    } catch { /* 旧库结构不完整时返回空结果 */ }
    const map = new Map();
    for (const row of rows) {
      const id = Number(row.id);
      let entry = map.get(id);
      if (!entry) {
        entry = {
          panelId: id,
          panelName: String(row.name || ""),
          panelUrl: String(row.panel_url || ""),
          groupName: row.group_name ? String(row.group_name) : null,
          panelStatus: String(row.status || "unknown"),
          sourceAccountId: row.source_account_id == null ? null : Number(row.source_account_id),
          sourceAssetKey: row.source_asset_key == null ? null : String(row.source_asset_key),
          matchedSiteName: null,
          matchedDomains: [],
          matchedBySite: false,
        };
        map.set(id, entry);
      }
      const siteName = row.site_name == null ? "" : String(row.site_name);
      if (siteName && siteDomainMatches(domain, normalizeSiteDomain(siteName)) && !entry.matchedBySite) {
        entry.matchedSiteName = siteName;
        entry.matchedBySite = true;
      }
      if (row.site_domains_json) {
        let candidates = [];
        try {
          const parsed = JSON.parse(String(row.site_domains_json));
          if (Array.isArray(parsed)) candidates = parsed.map(value => String(value));
        } catch { /* 忽略损坏的站点域名缓存 */ }
        for (const candidate of candidates) {
          if (!siteDomainMatches(domain, normalizeSiteDomain(candidate))) continue;
          const normalized = normalizeSiteDomain(candidate);
          if (normalized && !entry.matchedDomains.includes(normalized)) entry.matchedDomains.push(normalized);
          entry.matchedBySite = true;
          if (!entry.matchedSiteName) entry.matchedSiteName = siteName || null;
        }
      }
    }
    for (const entry of map.values()) {
      const host = panelUrlHost(entry.panelUrl);
      const hostMatch = Boolean(host) && (host === domain || host.endsWith(`.${domain}`) || ips.includes(host));
      if (!entry.matchedBySite && !hostMatch) continue;
      let linkedAccounts = [];
      if (entry.sourceAccountId != null) {
        const account = accountById(entry.sourceAccountId);
        if (account) linkedAccounts = [account];
      }
      if (linkedAccounts.length === 0) {
        linkedAccounts = managedHostAccounts(host, entry.sourceAssetKey);
      }
      panels.push({
        panelId: entry.panelId,
        panelName: entry.panelName,
        panelUrl: entry.panelUrl,
        groupName: entry.groupName,
        panelStatus: entry.panelStatus,
        matchedSiteName: entry.matchedSiteName,
        matchedDomains: entry.matchedDomains,
        matchSource: entry.matchedBySite ? "siteDomain" : "panelHost",
        linkedAccounts,
      });
      if (panels.length >= 20) break;
    }
  }

  let accountRows = [];
  if (tableExists(db, "cloud_assets") && hasAccounts) {
    try {
      accountRows = db.prepare(`WITH assets AS (
          SELECT c.asset_key, a.id AS account_id, a.account_name, a.cloud_type, a.group_name,
                 CASE WHEN json_valid(c.payload_json) THEN c.payload_json ELSE '{}' END AS data
          FROM cloud_assets c JOIN cloud_accounts a ON a.id=c.account_id
          WHERE a.deleted_at IS NULL
        ), names AS (
          SELECT account_id, account_name, cloud_type, group_name, asset_key,
                 coalesce(nullif(json_extract(data,'$.DomainName'),''), nullif(json_extract(data,'$.SiteName'),''),
                          nullif(json_extract(data,'$.ZoneName'),''), nullif(json_extract(data,'$.domain'),''),
                          nullif(json_extract(data,'$.name'),''), nullif(json_extract(data,'$.Name'),''), asset_key) AS label
          FROM assets
        ), domains AS (
          SELECT *, rtrim(lower(label), '.') AS host FROM names
        )
        SELECT DISTINCT account_id AS id, account_name, cloud_type, group_name FROM domains
        WHERE length(host)>0 AND (host=?
          OR substr(host, -length(?)-1)='.' || ?
          OR substr(?, -length(host)-1)='.' || host)
        ORDER BY account_name LIMIT 10`).all(domain, domain, domain, domain);
    } catch { /* 资产缓存不可用时忽略 */ }
  }

  const accounts = [];
  const seen = new Set();
  for (const panel of panels) {
    for (const account of panel.linkedAccounts) {
      if (seen.has(account.id)) continue;
      seen.add(account.id);
      accounts.push(account);
    }
  }
  for (const row of accountRows) {
    const account = linkedAccountFromRow(row, "domainAsset");
    if (seen.has(account.id)) continue;
    seen.add(account.id);
    accounts.push(account);
  }
  return { domain, panels, accounts: accounts.slice(0, 20) };
}

async function readJsonBody(req) {
  const raw = await readBody(req);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    throw Object.assign(new Error("请求数据格式无效"), { statusCode: 400 });
  }
}

export async function handleDevToolboxRoutes(req, res, url) {
  if (url.pathname === "/api/dev-toolbox-aes-keys" && req.method === "GET") {
    send(res, 200, listSummaries());
    return true;
  }
  if (url.pathname === "/api/dev-toolbox-aes-keys-reveal" && req.method === "POST") {
    const body = await readJsonBody(req);
    const hit = previewKeys.find(item => item.id === Number(body?.id));
    if (!hit) { sendError(res, 404, "dev-toolbox", "未找到对应的秘钥配置"); return true; }
    send(res, 200, { key: hit.key, iv: hit.iv });
    return true;
  }
  if (url.pathname === "/api/dev-toolbox-aes-keys" && req.method === "POST") {
    const body = await readJsonBody(req);
    const remark = String(body?.remark || "").trim();
    if (!remark) { sendError(res, 400, "dev-toolbox", "请填写秘钥备注名称"); return true; }
    const algorithm = String(body?.algorithm || "aes-128-cbc");
    const keyEncoding = String(body?.keyEncoding || "hex");
    const ivEncoding = String(body?.ivEncoding || "hex");
    const outputFormat = String(body?.outputFormat || "hex_upper");
    const existing = body?.id ? previewKeys.find(item => item.id === Number(body.id)) : null;
    const rawKey = String(body?.key || "").trim() || existing?.key || "";
    const rawIv = body?.clearIv ? "" : (body?.iv !== undefined ? String(body.iv).trim() : (existing?.iv || ""));
    try {
      decodeMaterial(rawKey, keyEncoding, expectedLen(algorithm), "秘钥 Key");
      decodeIv(rawIv, ivEncoding);
    } catch (error) {
      sendError(res, 400, "dev-toolbox", error.message);
      return true;
    }
    const makeDefault = Boolean(body?.isDefault) || (!existing && previewKeys.length === 0);
    if (makeDefault) previewKeys.forEach(item => { item.isDefault = false; });
    const now = Math.floor(Date.now() / 1000);
    if (existing) {
      Object.assign(existing, {
        remark, algorithm, keyEncoding, key: rawKey, ivEncoding, iv: rawIv, outputFormat,
        isDefault: makeDefault ? true : existing.isDefault, updatedAt: now,
      });
    } else {
      previewKeys.push({
        id: nextId++, remark, algorithm, keyEncoding, key: rawKey, ivEncoding, iv: rawIv, outputFormat,
        isDefault: makeDefault, updatedAt: now,
      });
    }
    send(res, 200, listSummaries());
    return true;
  }
  if (url.pathname === "/api/dev-toolbox-aes-keys-delete" && req.method === "POST") {
    const body = await readJsonBody(req);
    const index = previewKeys.findIndex(item => item.id === Number(body?.id));
    if (index < 0) { sendError(res, 404, "dev-toolbox", "未找到要删除的秘钥配置"); return true; }
    const [removed] = previewKeys.splice(index, 1);
    if (removed.isDefault && previewKeys.length > 0) previewKeys[0].isDefault = true;
    send(res, 200, listSummaries());
    return true;
  }
  if (url.pathname === "/api/dev-toolbox-aes-keys-default" && req.method === "POST") {
    const body = await readJsonBody(req);
    const hit = previewKeys.find(item => item.id === Number(body?.id));
    if (!hit) { sendError(res, 404, "dev-toolbox", "未找到对应的秘钥配置"); return true; }
    previewKeys.forEach(item => { item.isDefault = item.id === hit.id; });
    send(res, 200, listSummaries());
    return true;
  }
  if (url.pathname === "/api/dev-toolbox-aes-transform" && req.method === "POST") {
    const body = await readJsonBody(req);
    const hit = previewKeys.find(item => item.id === Number(body?.keyId));
    if (!hit) { sendError(res, 404, "dev-toolbox", "所选秘钥不存在"); return true; }
    const format = String(body?.formatOverride || hit.outputFormat || "hex_upper");
    const mode = String(body?.mode || "encrypt");
    const input = String(body?.input || "");
    if (body?.batch) {
      const lines = [];
      const out = [];
      input.split(/\r?\n/).forEach((line, idx) => {
        if (!line) {
          lines.push({ line: idx + 1, input: "", output: "", error: null });
          out.push("");
          return;
        }
        try {
          const val = transformSingle(hit, mode, line, format);
          lines.push({ line: idx + 1, input: line, output: val, error: null });
          out.push(val);
        } catch (error) {
          lines.push({ line: idx + 1, input: line, output: "", error: error.message });
          out.push(`[错误] ${error.message}`);
        }
      });
      send(res, 200, { output: out.join("\n"), format, lines });
      return true;
    }
    try {
      send(res, 200, { output: transformSingle(hit, mode, input, format), format, lines: [] });
    } catch (error) {
      sendError(res, 400, "dev-toolbox", error.message);
    }
    return true;
  }
  if (url.pathname === "/api/dev-toolbox-hash-digest" && req.method === "POST") {
    const body = await readJsonBody(req);
    const algorithm = String(body?.algorithm || "md5");
    const input = String(body?.input || "");
    const salt = String(body?.salt || "");
    const saltMode = String(body?.saltMode || "none");
    if (body?.batch) {
      const lines = [];
      input.split(/\r?\n/).forEach((line, idx) => {
        if (!line) return;
        const lower = computeDigest(algorithm, line, salt, saltMode);
        const lower16 = slice16(lower);
        lines.push({
          line: idx + 1, input: line,
          lower32: lower, upper32: lower.toUpperCase(),
          lower16, upper16: lower16.toUpperCase(),
        });
      });
      send(res, 200, {
        lower: lines.map(l => l.lower32).join("\n"),
        upper: lines.map(l => l.upper32).join("\n"),
        lower16: lines[0]?.lower16 || "",
        upper16: lines[0]?.upper16 || "",
        lines,
      });
      return true;
    }
    const lower = computeDigest(algorithm, input, salt, saltMode);
    const lower16 = slice16(lower);
    send(res, 200, {
      lower, upper: lower.toUpperCase(), lower16, upper16: lower16.toUpperCase(), lines: [],
    });
    return true;
  }
  if (url.pathname === "/api/dev-toolbox-rsa-keys" && req.method === "GET") {
    send(res, 200, listRsaSummaries());
    return true;
  }
  if (url.pathname === "/api/dev-toolbox-rsa-keys/generate" && req.method === "POST") {
    const body = await readJsonBody(req);
    const keyBits = Number(body?.keyBits || 2048);
    if (!VALID_RSA_BITS.has(keyBits)) {
      sendError(res, 400, "dev-toolbox", "RSA 密钥位数仅支持 1024 / 2048 / 3072 / 4096");
      return true;
    }
    try {
      const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
        modulusLength: keyBits,
        publicKeyEncoding: { type: "spki", format: "pem" },
        privateKeyEncoding: { type: "pkcs8", format: "pem" },
      });
      send(res, 200, { publicKeyPem: publicKey, privateKeyPem: privateKey });
    } catch (error) {
      sendError(res, 500, "dev-toolbox", error?.message || "生成 RSA 密钥对失败");
    }
    return true;
  }
  if (url.pathname === "/api/dev-toolbox-rsa-keys" && req.method === "POST") {
    const body = await readJsonBody(req);
    const remark = String(body?.remark || "").trim();
    if (!remark) { sendError(res, 400, "dev-toolbox", "请填写 RSA 规则备注名称"); return true; }
    const keyBits = Number(body?.keyBits || 2048);
    const encryptionPadding = String(body?.encryptionPadding || "oaep-sha256");
    const signatureScheme = String(body?.signatureScheme || "pkcs1v15-sha256");
    const outputFormat = String(body?.outputFormat || "base64");
    if (!VALID_RSA_BITS.has(keyBits)) { sendError(res, 400, "dev-toolbox", "不支持的 RSA 密钥位数"); return true; }
    if (!VALID_RSA_PADDINGS.has(encryptionPadding)) { sendError(res, 400, "dev-toolbox", "不支持的 RSA 加密填充"); return true; }
    if (!VALID_RSA_SIG_SCHEMES.has(signatureScheme)) { sendError(res, 400, "dev-toolbox", "不支持的 RSA 签名方案"); return true; }
    if (!VALID_RSA_FORMATS.has(outputFormat)) { sendError(res, 400, "dev-toolbox", "不支持的输出格式"); return true; }
    const existing = body?.id ? previewRsaKeys.find(item => item.id === Number(body.id)) : null;
    const publicKeyPem = body?.publicKeyPem !== undefined ? String(body.publicKeyPem).trim() : (existing?.publicKeyPem || "");
    const privateKeyPem = body?.clearPrivateKey
      ? ""
      : (body?.privateKeyPem !== undefined && String(body.privateKeyPem).trim()
        ? String(body.privateKeyPem).trim()
        : (existing?.privateKeyPem || ""));
    if (!publicKeyPem && !privateKeyPem) {
      sendError(res, 400, "dev-toolbox", "请至少填写公钥或私钥之一");
      return true;
    }
    const makeDefault = Boolean(body?.isDefault) || (!existing && previewRsaKeys.length === 0);
    if (makeDefault) previewRsaKeys.forEach(item => { item.isDefault = false; });
    const now = Math.floor(Date.now() / 1000);
    let saved;
    if (existing) {
      Object.assign(existing, {
        remark, keyBits, encryptionPadding, signatureScheme, outputFormat,
        publicKeyPem, privateKeyPem,
        isDefault: makeDefault ? true : existing.isDefault,
        updatedAt: now,
      });
      saved = existing;
    } else {
      saved = {
        id: nextRsaId++, remark, keyBits, encryptionPadding, signatureScheme, outputFormat,
        publicKeyPem, privateKeyPem, isDefault: makeDefault, updatedAt: now,
      };
      previewRsaKeys.push(saved);
    }
    send(res, 200, rsaSummary(saved));
    return true;
  }
  const rsaRevealMatch = url.pathname.match(/^\/api\/dev-toolbox-rsa-keys\/(\d+)\/reveal$/);
  if (rsaRevealMatch && req.method === "POST") {
    const hit = previewRsaKeys.find(item => item.id === Number(rsaRevealMatch[1]));
    if (!hit) { sendError(res, 404, "dev-toolbox", "未找到对应的 RSA 规则"); return true; }
    send(res, 200, { publicKeyPem: hit.publicKeyPem, privateKeyPem: hit.privateKeyPem });
    return true;
  }
  const rsaDefaultMatch = url.pathname.match(/^\/api\/dev-toolbox-rsa-keys\/(\d+)\/default$/);
  if (rsaDefaultMatch && req.method === "POST") {
    const hit = previewRsaKeys.find(item => item.id === Number(rsaDefaultMatch[1]));
    if (!hit) { sendError(res, 404, "dev-toolbox", "未找到对应的 RSA 规则"); return true; }
    previewRsaKeys.forEach(item => { item.isDefault = item.id === hit.id; });
    send(res, 200, null);
    return true;
  }
  const rsaDeleteMatch = url.pathname.match(/^\/api\/dev-toolbox-rsa-keys\/(\d+)$/);
  if (rsaDeleteMatch && req.method === "DELETE") {
    const index = previewRsaKeys.findIndex(item => item.id === Number(rsaDeleteMatch[1]));
    if (index < 0) { sendError(res, 404, "dev-toolbox", "未找到要删除的 RSA 规则"); return true; }
    const [removed] = previewRsaKeys.splice(index, 1);
    if (removed.isDefault && previewRsaKeys.length > 0) previewRsaKeys[0].isDefault = true;
    send(res, 200, null);
    return true;
  }
  if (url.pathname === "/api/dev-toolbox-rsa-transform" && req.method === "POST") {
    const body = await readJsonBody(req);
    const hit = previewRsaKeys.find(item => item.id === Number(body?.keyId));
    if (!hit) { sendError(res, 404, "dev-toolbox", "所选 RSA 规则不存在"); return true; }
    const mode = String(body?.mode || "encrypt");
    const input = String(body?.input || "");
    if (body?.batchLines) {
      const lines = [];
      const out = [];
      input.split(/\r?\n/).forEach((line, idx) => {
        if (!line) {
          lines.push({ line: idx + 1, input: "", output: "", error: null });
          out.push("");
          return;
        }
        try {
          const val = transformRsaSingle(hit, mode, line);
          lines.push({ line: idx + 1, input: line, output: val, error: null });
          out.push(val);
        } catch (error) {
          lines.push({ line: idx + 1, input: line, output: "", error: error?.message || "处理失败" });
          out.push(`[错误] ${error?.message || "处理失败"}`);
        }
      });
      send(res, 200, { output: out.join("\n"), format: hit.outputFormat, lines });
      return true;
    }
    try {
      send(res, 200, { output: transformRsaSingle(hit, mode, input), format: hit.outputFormat, lines: [] });
    } catch (error) {
      sendError(res, 400, "dev-toolbox", error?.message || "RSA 处理失败");
    }
    return true;
  }
  if (url.pathname === "/api/dev-toolbox-rsa-verify" && req.method === "POST") {
    const body = await readJsonBody(req);
    const hit = previewRsaKeys.find(item => item.id === Number(body?.keyId));
    if (!hit) { sendError(res, 404, "dev-toolbox", "所选 RSA 规则不存在"); return true; }
    if (!hit.publicKeyPem.trim()) { sendError(res, 400, "dev-toolbox", "当前规则未配置公钥"); return true; }
    try {
      const sigBuf = parseRsaEncodedBytes(body?.signature, hit.outputFormat, "签名");
      const { algorithm, extra } = rsaSignParams(hit.signatureScheme);
      const valid = crypto.verify(algorithm, Buffer.from(String(body?.input || ""), "utf8"), { key: hit.publicKeyPem, ...extra }, sigBuf);
      send(res, 200, { valid, message: valid ? "验签通过" : "验签未通过，内容或签名不匹配" });
    } catch (error) {
      sendError(res, 400, "dev-toolbox", error?.message || "RSA 验签失败");
    }
    return true;
  }
  if (url.pathname === "/api/dev-toolbox-port-scan" && req.method === "POST") {
    const body = await readJsonBody(req);
    try {
      const results = await scanHostPorts(body?.host, body?.ports);
      send(res, 200, results);
    } catch (error) {
      sendError(res, 400, "dev-toolbox", error?.message || "端口扫描失败");
    }
    return true;
  }
  if (url.pathname === "/api/dev-toolbox-site-ownership" && req.method === "POST") {
    const body = await readJsonBody(req);
    try {
      send(res, 200, lookupSiteOwnership(body?.domain, body?.resolvedIps));
    } catch (error) {
      sendError(res, 400, "dev-toolbox", error?.message || "查询宝塔面板归属失败");
    }
    return true;
  }
  return false;
}
