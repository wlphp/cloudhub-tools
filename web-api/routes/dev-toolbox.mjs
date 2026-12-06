import crypto from "node:crypto";
import { readBody, send, sendError } from "../core/http.mjs";

// 浏览器预览专用隔离存储（不触碰原生加密数据库）
const previewKeys = [];
let nextId = 1;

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

export async function handleDevToolboxRoutes(req, res, url) {
  if (url.pathname === "/api/dev-toolbox-aes-keys" && req.method === "GET") {
    send(res, 200, listSummaries());
    return true;
  }
  if (url.pathname === "/api/dev-toolbox-aes-keys-reveal" && req.method === "POST") {
    const body = await readBody(req);
    const hit = previewKeys.find(item => item.id === Number(body?.id));
    if (!hit) { sendError(res, 404, "未找到对应的秘钥配置"); return true; }
    send(res, 200, { key: hit.key, iv: hit.iv });
    return true;
  }
  if (url.pathname === "/api/dev-toolbox-aes-keys" && req.method === "POST") {
    const body = await readBody(req);
    const remark = String(body?.remark || "").trim();
    if (!remark) { sendError(res, 400, "请填写秘钥备注名称"); return true; }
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
      sendError(res, 400, error.message);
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
    const body = await readBody(req);
    const index = previewKeys.findIndex(item => item.id === Number(body?.id));
    if (index < 0) { sendError(res, 404, "未找到要删除的秘钥配置"); return true; }
    const [removed] = previewKeys.splice(index, 1);
    if (removed.isDefault && previewKeys.length > 0) previewKeys[0].isDefault = true;
    send(res, 200, listSummaries());
    return true;
  }
  if (url.pathname === "/api/dev-toolbox-aes-keys-default" && req.method === "POST") {
    const body = await readBody(req);
    const hit = previewKeys.find(item => item.id === Number(body?.id));
    if (!hit) { sendError(res, 404, "未找到对应的秘钥配置"); return true; }
    previewKeys.forEach(item => { item.isDefault = item.id === hit.id; });
    send(res, 200, listSummaries());
    return true;
  }
  if (url.pathname === "/api/dev-toolbox-aes-transform" && req.method === "POST") {
    const body = await readBody(req);
    const hit = previewKeys.find(item => item.id === Number(body?.keyId));
    if (!hit) { sendError(res, 404, "所选秘钥不存在"); return true; }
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
      sendError(res, 400, error.message);
    }
    return true;
  }
  if (url.pathname === "/api/dev-toolbox-hash-digest" && req.method === "POST") {
    const body = await readBody(req);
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
  return false;
}
