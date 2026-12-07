import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { send, sendError, readBody } from "../core/http.mjs";
import { database } from "../core/database.mjs";

const pending = new Map();
const canonical = value => isIP(value) === 6 ? new URL(`http://[${value}]/`).hostname.slice(1, -1) : value;

export async function cachedIpLocation(ip, db = database()) {
  if (typeof ip !== "string" || !isIP(ip.trim())) throw new Error("请输入有效的 IP 地址");
  const target = canonical(ip.trim());
  const cached = db.prepare("SELECT result_json FROM ip_location_cache WHERE ip=?").get(target);
  if (cached) return JSON.parse(cached.result_json);
  if (pending.has(target)) return pending.get(target);
  const task = queryIpLocation(target).then(data => {
    data.target = target;
    db.prepare("INSERT INTO ip_location_cache(ip,result_json) VALUES(?,?)").run(target, JSON.stringify(data));
    return data;
  });
  pending.set(target, task);
  try { return await task; } finally { pending.delete(target); }
}

export async function deleteCachedIpLocation(ip, db = database()) {
  if (typeof ip !== "string" || !isIP(ip.trim())) throw new Error("请输入有效的 IP 地址");
  const target = canonical(ip.trim());
  try { await pending.get(target); } catch { /* Failed queries have no cached record. */ }
  db.prepare("DELETE FROM ip_location_cache WHERE ip=?").run(target);
}

export async function queryIpLocation(ip) {
  if (typeof ip !== "string" || !isIP(ip.trim())) throw new Error("请输入有效的 IP 地址");
  const target = ip.trim();
  let response;
  try {
    response = await fetch("https://t.bt.cn/api/v3/ip-lookup", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000),
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ target }),
    });
  } catch { throw new Error("归属地查询连接失败或超时，请重试"); }
  if (!response.ok) throw new Error("宝塔查询服务暂不可用，请稍后重试");
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 65_536) throw new Error("归属地响应过大");
    chunks.push(chunk);
  }
  let data;
  try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new Error("宝塔返回的数据格式无效"); }
  // IPv6 may be normalized by the provider; compare parsed URL host forms.
  if (!data || data.feature !== "ip" || typeof data.found !== "boolean" || typeof data.target !== "string"
    || !isIP(data.target) || canonical(data.target) !== canonical(target)
    || (data.found && (!data.location || typeof data.location !== "object" || Array.isArray(data.location)))) {
    throw new Error("宝塔返回的归属地数据无效");
  }
  return data;
}

function cleanText(raw, maxLen = 160) {
  if (typeof raw !== "string") return undefined;
  const normalized = raw.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim();
  if (!normalized || normalized.length > maxLen) return undefined;
  return normalized;
}

function localInterfaceIp() {
  try {
    const nets = networkInterfaces();
    for (const items of Object.values(nets)) {
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        if (item.family === "IPv4" && !item.internal && item.address) return item.address;
      }
    }
  } catch { /* ignore */ }
  return undefined;
}

async function runNodeProbe(nodeId, name, region, url, userAgent, parser, fetchInit) {
  const start = Date.now();
  try {
    const headers = {
      ...(userAgent ? { "User-Agent": userAgent } : {}),
      ...(fetchInit?.headers ?? {}),
    };
    const res = await fetch(url, {
      ...fetchInit,
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(6000),
    });
    const latencyMs = Date.now() - start;
    if (!res.ok) return { nodeId, name, region, ok: false, latencyMs, error: `HTTP ${res.status}` };
    const text = (await res.text()).slice(0, 16_384);
    const parsed = parser(text);
    if (!parsed?.ip || !isIP(parsed.ip)) {
      return { nodeId, name, region, ok: false, latencyMs, error: "未解析到有效 IP" };
    }
    return { nodeId, name, region, ok: true, latencyMs, ...parsed, ip: canonical(parsed.ip) };
  } catch {
    return { nodeId, name, region, ok: false, latencyMs: Date.now() - start, error: "连接失败或超时" };
  }
}

export async function probeEgressIps() {
  const results = await Promise.all([
    runNodeProbe(
      "baota",
      "宝塔 IP 库",
      "domestic",
      "https://t.bt.cn/api/v3/ip-lookup",
      null,
      (text) => {
        const d = JSON.parse(text);
        const loc = d?.location ?? {};
        const location = [loc.country, loc.province, loc.city].map((x) => cleanText(x, 60)).filter(Boolean).join(" · ") || undefined;
        return {
          ip: d?.target?.trim(),
          location,
          isp: cleanText(loc.isp, 80),
          extra: cleanText(d?.supplement_detail?.asn, 32),
        };
      },
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ target: "1" }) },
    ),
    runNodeProbe("ipip-net", "IPIP.NET", "domestic", "https://myip.ipip.net/", "curl/8.5.0", (text) => {
      const [prefix, loc] = text.trim().split("来自于：");
      const ip = prefix?.replace(/^当前 IP：/, "").trim();
      return { ip, location: cleanText(loc) };
    }),
    runNodeProbe("cip-cc", "CIP.cc", "domestic", "https://cip.cc/", "curl/8.5.0", (text) => {
      let ip, location, isp;
      for (const line of text.split(/\r?\n/)) {
        const idx = line.indexOf(":");
        if (idx === -1) continue;
        const k = line.slice(0, idx).trim();
        const v = line.slice(idx + 1).trim();
        if (k === "IP" && !ip) ip = v;
        else if (k === "地址" && !location) location = cleanText(v);
        else if (k === "运营商" && !isp) isp = cleanText(v, 100);
      }
      return { ip, location, isp };
    }),
    runNodeProbe("bilibili", "B站 IP 接口", "domestic", "https://api.live.bilibili.com/xlive/web-room/v1/index/getIpInfo", null, (text) => {
      const json = JSON.parse(text);
      const d = json?.data ?? {};
      const location = [d.country, d.province, d.city].map((x) => cleanText(x, 60)).filter(Boolean).join(" · ") || undefined;
      return { ip: d.addr?.trim(), location, isp: cleanText(d.isp, 80) };
    }),
    runNodeProbe("tencent", "腾讯 IP 接口", "domestic", "https://r.inews.qq.com/api/ip2city", null, (text) => {
      const d = JSON.parse(text);
      const location = [d.country, d.province, d.city].map((x) => cleanText(x, 60)).filter(Boolean).join(" · ") || undefined;
      return { ip: d.ip?.trim(), location, isp: cleanText(d.isp, 80) };
    }),
    runNodeProbe("netease", "网易 IP 接口", "domestic", "https://ipservice.ws.126.net/locate/api/getLocByIp", null, (text) => {
      const json = JSON.parse(text);
      const d = json?.result ?? {};
      const location = [d.country, d.province, d.city].map((x) => cleanText(x, 60)).filter(Boolean).join(" · ") || undefined;
      return { ip: d.ip?.trim(), location, isp: cleanText(d.company, 80) };
    }),
    runNodeProbe("ip-me", "IP.me", "overseas", "https://ip.me/", "curl/8.5.0", (text) => ({ ip: text.trim() })),
    runNodeProbe("ippure", "IPPure", "overseas", "https://my.ippure.com/v1/info", null, (text) => {
      const d = JSON.parse(text);
      const location = [d.country, d.region, d.city].map((x) => cleanText(x, 60)).filter(Boolean).join(" · ") || undefined;
      const asn = typeof d.asn === "number" ? `AS${d.asn}` : "";
      const org = cleanText(d.asOrganization, 100) ?? "";
      const isp = [asn, org].filter(Boolean).join(" ") || undefined;
      const tags = [];
      if (typeof d.fraudScore === "number") tags.push(`风控分 ${d.fraudScore}`);
      if (typeof d.isResidential === "boolean") tags.push(d.isResidential ? "家宽/住宅" : "机房/数据中心");
      if (d.isBroadcast === true) tags.push("广播 IP");
      return { ip: d.ip?.trim(), location, isp, extra: tags.join(" · ") || undefined };
    }),
    runNodeProbe("ping0", "Ping0.cc", "overseas", "https://ping0.cc/geo", "curl/8.5.0", (text) => {
      const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const isp = [cleanText(lines[2], 40), cleanText(lines[3], 100)].filter(Boolean).join(" ") || undefined;
      return { ip: lines[0], location: cleanText(lines[1]), isp };
    }),
    runNodeProbe("ipinfo", "IPinfo.io", "overseas", "https://ipinfo.io/json", null, (text) => {
      const d = JSON.parse(text);
      const location = [d.country, d.region, d.city].map((x) => cleanText(x, 60)).filter(Boolean).join(" · ") || undefined;
      return { ip: d.ip?.trim(), location, isp: cleanText(d.org, 120) };
    }),
    runNodeProbe("cloudflare", "Cloudflare", "overseas", "https://cloudflare.com/cdn-cgi/trace", null, (text) => {
      const map = Object.fromEntries(text.split(/\r?\n/).map((l) => l.split("=")).filter((p) => p.length === 2));
      return {
        ip: map.ip?.trim(),
        location: cleanText(map.loc, 32),
        isp: "Cloudflare Edge",
        extra: map.colo ? `接入节点 ${cleanText(map.colo, 32)}` : undefined,
      };
    }),
    runNodeProbe("ipify", "ipify", "overseas", "https://api.ipify.org?format=json", null, (text) => ({
      ip: JSON.parse(text)?.ip?.trim(),
    })),
    runNodeProbe("icanhazip", "icanhazip", "overseas", "https://icanhazip.com/", "curl/8.5.0", (text) => ({
      ip: text.trim(),
    })),
  ]);
  return { checkedAt: Date.now(), localIp: localInterfaceIp(), results };
}

function joinCleanParts(parts) {
  const out = [];
  for (const part of parts) {
    const cleaned = cleanText(part, 60);
    if (cleaned && cleaned !== "未知" && !out.includes(cleaned)) out.push(cleaned);
  }
  return out.length ? out.join(" · ") : undefined;
}

async function runChannelProbe(channelId, name, region, url, options, parse) {
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method: options?.method ?? "GET",
      redirect: "follow",
      signal: AbortSignal.timeout(6_000),
      headers: {
        "User-Agent": options?.ua ?? "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        ...(options?.headers ?? {}),
      },
      body: options?.body,
    });
    if (!res.ok) {
      return { channelId, name, region, ok: false, latencyMs: Date.now() - started, error: `HTTP ${res.status}` };
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 65_536) {
      return { channelId, name, region, ok: false, latencyMs: Date.now() - started, error: "响应过大" };
    }
    const parsed = parse(buf.toString("utf8"));
    return {
      channelId,
      name,
      region,
      ok: true,
      location: cleanText(parsed.location, 140),
      isp: cleanText(parsed.isp, 80),
      asn: cleanText(parsed.asn, 80),
      extra: cleanText(parsed.extra, 80),
      latencyMs: Date.now() - started,
    };
  } catch (err) {
    return {
      channelId,
      name,
      region,
      ok: false,
      latencyMs: Date.now() - started,
      error: err?.name === "TimeoutError" ? "请求超时" : (cleanText(err?.message, 60) ?? "连接失败"),
    };
  }
}

export async function probeIpChannels(ip) {
  if (typeof ip !== "string" || !isIP(ip.trim())) throw new Error("请输入有效的 IP 地址");
  const target = canonical(ip.trim());
  const isV6 = isIP(target) === 6;
  const encoded = encodeURIComponent(target);

  const results = await Promise.all([
    runChannelProbe(
      "baota",
      "宝塔 IP 库",
      "domestic",
      "https://t.bt.cn/api/v3/ip-lookup",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ target }) },
      (text) => {
        const d = JSON.parse(text);
        if (!d?.found || !d?.location) throw new Error("未收录");
        const loc = d.location;
        return {
          location: loc.display || joinCleanParts([loc.country, loc.province, loc.city]),
          isp: loc.isp,
        };
      },
    ),
    runChannelProbe("cz88", "纯真 IP 库", "domestic", `https://www.cz88.net/api/cz88/ip/base?ip=${encoded}`, null, (text) => {
      const d = JSON.parse(text);
      if (!d?.success || !d?.data) throw new Error("查询失败");
      return {
        location: joinCleanParts([d.data.country, d.data.province, d.data.city, d.data.districts]),
        isp: d.data.isp,
        extra: d.data.netWorkType,
      };
    }),
    isV6
      ? Promise.resolve({ channelId: "baidu", name: "百度开放数据", region: "domestic", ok: false, latencyMs: 0, error: "暂不支持 IPv6" })
      : runChannelProbe("baidu", "百度开放数据", "domestic", `https://opendata.baidu.com/api.php?query=${encoded}&co=&resource_id=6006&oe=utf8`, null, (text) => {
          const d = JSON.parse(text);
          const loc = d?.data?.[0]?.location;
          if (!loc) throw new Error("未返回归属信息");
          return { location: loc };
        }),
    isV6
      ? Promise.resolve({ channelId: "cip-cc", name: "CIP.cc", region: "domestic", ok: false, latencyMs: 0, error: "暂不支持 IPv6" })
      : runChannelProbe("cip-cc", "CIP.cc", "domestic", `https://cip.cc/${encoded}`, { ua: "curl/8.5.0" }, (text) => {
          const map = {};
          for (const line of text.split(/\r?\n/)) {
            const idx = line.indexOf(":");
            if (idx > 0) map[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
          }
          if (!map["地址"] && !map["运营商"]) throw new Error("未解析到归属");
          return { location: map["地址"], isp: map["运营商"] };
        }),
    runChannelProbe("mir6", "Mir6 IP 库", "domestic", `https://api.mir6.com/api/ip?ip=${encoded}&type=json`, null, (text) => {
      const d = JSON.parse(text);
      if (d?.code !== 200 || !d?.data) throw new Error("查询失败");
      return {
        location: joinCleanParts([d.data.country, d.data.province, d.data.city, d.data.districts]),
        isp: d.data.isp,
        extra: d.data.idc,
      };
    }),
    runChannelProbe("vore", "Vore IP 库", "domestic", `https://api.vore.top/api/IPdata?ip=${encoded}`, null, (text) => {
      const d = JSON.parse(text);
      if (d?.code !== 200 || !d?.ipdata) throw new Error("查询失败");
      return {
        location: joinCleanParts([d.ipdata.info1, d.ipdata.info2, d.ipdata.info3]),
        isp: d.ipdata.isp,
      };
    }),
    runChannelProbe("ipinfo", "IPinfo.io", "overseas", `https://ipinfo.io/${encoded}/json`, null, (text) => {
      const d = JSON.parse(text);
      return {
        location: joinCleanParts([d?.country, d?.region, d?.city]),
        isp: d?.org,
      };
    }),
    runChannelProbe("ip-api", "ip-api.com", "overseas", `http://ip-api.com/json/${encoded}?lang=zh-CN`, null, (text) => {
      const d = JSON.parse(text);
      if (d?.status !== "success") throw new Error("查询失败");
      return {
        location: joinCleanParts([d.country, d.regionName, d.city]),
        isp: d.isp,
        asn: d.as,
      };
    }),
    runChannelProbe("ipwho", "ipwho.is", "overseas", `https://ipwho.is/${encoded}`, null, (text) => {
      const d = JSON.parse(text);
      if (!d?.success) throw new Error("查询失败");
      return {
        location: joinCleanParts([d.country, d.region, d.city]),
        isp: d.connection?.isp || d.connection?.org,
        asn: d.connection?.asn ? `AS${d.connection.asn}` : undefined,
      };
    }),
    runChannelProbe("ip-sb", "IP.SB", "overseas", `https://api.ip.sb/geoip/${encoded}`, null, (text) => {
      const d = JSON.parse(text);
      return {
        location: joinCleanParts([d?.country, d?.region, d?.city]),
        isp: d?.isp || d?.organization,
        asn: d?.asn ? `AS${d.asn}` : undefined,
      };
    }),
  ]);

  return { ip: target, checkedAt: Date.now(), results };
}

export async function handleIpLocationRoute(req, res, url) {
  if (url.pathname === "/api/ip-location/egress" && req.method === "POST") {
    try { send(res, 200, await probeEgressIps()); }
    catch { sendError(res, 500, "network", "出口 IP 探测失败"); }
    return true;
  }
  if (url.pathname === "/api/ip-location/channels" && req.method === "POST") {
    let input;
    try { input = JSON.parse(await readBody(req, 1024)); }
    catch { sendError(res, 400, "validation", "查询参数格式无效"); return true; }
    if (typeof input?.ip !== "string" || !isIP(input.ip.trim())) {
      sendError(res, 400, "validation", "请输入有效的 IP 地址"); return true;
    }
    try { send(res, 200, await probeIpChannels(input.ip)); }
    catch (error) { sendError(res, 502, "network", error.message); }
    return true;
  }
  if (url.pathname !== "/api/ip-location" || !["GET", "POST", "DELETE"].includes(req.method)) return false;
  if (req.method === "GET") {
    try { send(res, 200, database().prepare("SELECT result_json FROM ip_location_cache").all().map(row => JSON.parse(row.result_json))); }
    catch { sendError(res, 500, "storage", "读取归属地缓存失败"); }
    return true;
  }
  let input;
  try { input = JSON.parse(await readBody(req, 1024)); }
  catch { sendError(res, 400, "validation", "查询参数格式无效"); return true; }
  if (typeof input?.ip !== "string" || !isIP(input.ip.trim())) {
    sendError(res, 400, "validation", "请输入有效的 IP 地址"); return true;
  }
  if (req.method === "DELETE") {
    try {
      await deleteCachedIpLocation(input.ip);
      send(res, 200, null);
    } catch { sendError(res, 500, "storage", "删除归属地缓存失败"); }
    return true;
  }
  try { send(res, 200, await cachedIpLocation(input.ip)); }
  catch (error) { sendError(res, 502, "network", error.message); }
  return true;
}
