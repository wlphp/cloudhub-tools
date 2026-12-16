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

export async function probeEgressIps(scope = "both") {
  const normalizedScope = scope === "domestic" || scope === "overseas" ? scope : "both";
  const domesticProbes = () => [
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
  ];
  const overseasProbes = () => [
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
  ];

  const tasks = [
    ...(normalizedScope === "overseas" ? [] : domesticProbes()),
    ...(normalizedScope === "domestic" ? [] : overseasProbes()),
  ];
  const results = await Promise.all(tasks);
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

const MONITOR_CONFIG_KEY = "ip.egress_monitor.config";
const MAX_MONITOR_LOGS = 2000;
const monitorRuntime = {
  config: null,
  timer: null,
  generation: 0,
  running: false,
  probing: false,
  lastCheckedAt: null,
  nextCheckAt: null,
  lastError: null,
  probeInFlight: null,
};

function normalizeMonitorConfig(input = {}) {
  const rawSecs = Number(input.intervalSecs ?? 60);
  const intervalSecs = Number.isFinite(rawSecs) ? Math.min(86_400, Math.max(10, Math.round(rawSecs))) : 60;
  const scope = input.scope === "domestic" || input.scope === "overseas" ? input.scope : "both";
  const recordMode = input.recordMode === "changes" ? "changes" : "all";
  return {
    enabled: Boolean(input.enabled),
    intervalSecs,
    scope,
    recordMode,
  };
}

function loadMonitorConfig(db = database()) {
  if (monitorRuntime.config) return monitorRuntime.config;
  const row = db.prepare("SELECT value FROM client_preferences WHERE key=?").get(MONITOR_CONFIG_KEY);
  let parsed = {};
  if (row?.value) {
    try { parsed = JSON.parse(row.value); } catch { parsed = {}; }
  }
  monitorRuntime.config = normalizeMonitorConfig(parsed);
  return monitorRuntime.config;
}

function saveMonitorConfig(config, db = database()) {
  const normalized = normalizeMonitorConfig(config);
  monitorRuntime.config = normalized;
  db.prepare(
    "INSERT INTO client_preferences(key, value, updated_at) VALUES(?, ?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
  ).run(MONITOR_CONFIG_KEY, JSON.stringify(normalized), Date.now());
  return normalized;
}

function summarizeRegion(items) {
  const counts = new Map();
  const firstOrder = [];
  for (const item of items) {
    if (!item.ok || !item.ip) continue;
    const ip = item.ip.trim();
    if (!ip) continue;
    if (!counts.has(ip)) firstOrder.push(ip);
    counts.set(ip, (counts.get(ip) ?? 0) + 1);
  }
  let dominantIp = null;
  let bestCount = -1;
  for (const ip of firstOrder) {
    const count = counts.get(ip) ?? 0;
    if (count > bestCount) {
      bestCount = count;
      dominantIp = ip;
    }
  }
  if (!dominantIp) return { ip: null, location: null, isp: null };
  const matching = items.filter((item) => item.ok && item.ip?.trim() === dominantIp);
  return {
    ip: dominantIp,
    location: matching.find((item) => item.location)?.location ?? null,
    isp: matching.find((item) => item.isp)?.isp ?? null,
  };
}

function summarizeMonitorReport(report) {
  const results = report.results ?? [];
  const domestic = summarizeRegion(results.filter((item) => item.region === "domestic"));
  const overseas = summarizeRegion(results.filter((item) => item.region === "overseas"));
  const okItems = results.filter((item) => item.ok);
  const okCount = okItems.length;
  const totalCount = results.length;
  const latencyPool = okItems.length ? okItems : results;
  const avgLatencyMs = latencyPool.length
    ? Math.round(latencyPool.reduce((sum, item) => sum + (Number(item.latencyMs) || 0), 0) / latencyPool.length)
    : null;
  const status = okCount === 0 ? "error" : okCount === totalCount ? "ok" : "partial";
  const error = status === "error"
    ? (results.filter((item) => item.error).slice(0, 2).map((item) => `${item.name}: ${item.error}`).join("；") || "全部出口节点探测失败")
    : null;
  return {
    checkedAt: report.checkedAt,
    domestic,
    overseas,
    localIp: report.localIp ?? null,
    okCount,
    totalCount,
    avgLatencyMs,
    status,
    error,
  };
}

function mapMonitorRow(row) {
  return {
    id: row.id,
    checkedAt: row.checked_at,
    domesticIp: row.domestic_ip ?? null,
    domesticLocation: row.domestic_location ?? null,
    domesticIsp: row.domestic_isp ?? null,
    overseasIp: row.overseas_ip ?? null,
    overseasLocation: row.overseas_location ?? null,
    overseasIsp: row.overseas_isp ?? null,
    localIp: row.local_ip ?? null,
    okCount: row.ok_count,
    totalCount: row.total_count,
    avgLatencyMs: row.avg_latency_ms ?? null,
    changed: Boolean(row.changed),
    status: row.status,
    error: row.error ?? null,
  };
}

function buildMonitorSnapshot(limit = 300, db = database()) {
  const config = loadMonitorConfig(db);
  const clamped = Math.min(1000, Math.max(10, Number(limit) || 300));
  const totalLogs = db.prepare("SELECT COUNT(*) AS count FROM egress_monitor_logs").get()?.count ?? 0;
  const rows = db.prepare(
    `SELECT id, checked_at, domestic_ip, domestic_location, domestic_isp,
            overseas_ip, overseas_location, overseas_isp, local_ip,
            ok_count, total_count, avg_latency_ms, changed, status, error
     FROM egress_monitor_logs ORDER BY checked_at DESC, id DESC LIMIT ?`,
  ).all(clamped);
  const logs = rows.map(mapMonitorRow);
  return {
    config,
    running: monitorRuntime.running,
    probing: monitorRuntime.probing,
    lastCheckedAt: monitorRuntime.lastCheckedAt ?? logs[0]?.checkedAt ?? null,
    nextCheckAt: monitorRuntime.nextCheckAt,
    lastError: monitorRuntime.lastError,
    logs,
    totalLogs,
  };
}

async function runMonitorProbeOnce(scope, recordMode, forceInsert = false) {
  if (monitorRuntime.probeInFlight) return monitorRuntime.probeInFlight;
  monitorRuntime.probing = true;
  monitorRuntime.probeInFlight = (async () => {
    try {
      const report = await probeEgressIps(scope);
      const summary = summarizeMonitorReport(report);
      const db = database();
      const prev = db.prepare(
        "SELECT domestic_ip, overseas_ip FROM egress_monitor_logs ORDER BY checked_at DESC, id DESC LIMIT 1",
      ).get();
      const domesticChanged = Boolean(prev && scope !== "overseas" && summary.domestic.ip && prev.domestic_ip !== summary.domestic.ip);
      const overseasChanged = Boolean(prev && scope !== "domestic" && summary.overseas.ip && prev.overseas_ip !== summary.overseas.ip);
      const changed = domesticChanged || overseasChanged;
      const hasAnyIp = Boolean(summary.domestic.ip || summary.overseas.ip);
      const shouldInsert = forceInsert || recordMode !== "changes" || (!prev && hasAnyIp) || changed;
      if (shouldInsert) {
        db.prepare(
          `INSERT INTO egress_monitor_logs(
             checked_at, domestic_ip, domestic_location, domestic_isp,
             overseas_ip, overseas_location, overseas_isp, local_ip,
             ok_count, total_count, avg_latency_ms, changed, status, error
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          summary.checkedAt,
          summary.domestic.ip,
          summary.domestic.location,
          summary.domestic.isp,
          summary.overseas.ip,
          summary.overseas.location,
          summary.overseas.isp,
          summary.localIp,
          summary.okCount,
          summary.totalCount,
          summary.avgLatencyMs,
          changed ? 1 : 0,
          summary.status,
          summary.error,
        );
        db.prepare(
          "DELETE FROM egress_monitor_logs WHERE id NOT IN (SELECT id FROM egress_monitor_logs ORDER BY checked_at DESC, id DESC LIMIT ?)",
        ).run(MAX_MONITOR_LOGS);
      }
      monitorRuntime.lastCheckedAt = summary.checkedAt;
      monitorRuntime.lastError = summary.error;
    } catch (error) {
      monitorRuntime.lastError = error?.message ?? "出口探测失败";
    } finally {
      monitorRuntime.probing = false;
      monitorRuntime.probeInFlight = null;
    }
  })();
  return monitorRuntime.probeInFlight;
}

function restartMonitorTimer(config, runImmediately = false) {
  if (monitorRuntime.timer) {
    clearTimeout(monitorRuntime.timer);
    monitorRuntime.timer = null;
  }
  monitorRuntime.generation += 1;
  const generation = monitorRuntime.generation;
  monitorRuntime.running = config.enabled;
  if (!config.enabled) {
    monitorRuntime.nextCheckAt = null;
    return;
  }
  const scheduleNext = (delayMs) => {
    monitorRuntime.nextCheckAt = Date.now() + delayMs;
    monitorRuntime.timer = setTimeout(async () => {
      if (monitorRuntime.generation !== generation || !monitorRuntime.running) return;
      const cfg = loadMonitorConfig();
      await runMonitorProbeOnce(cfg.scope, cfg.recordMode, false);
      if (monitorRuntime.generation !== generation || !monitorRuntime.running) return;
      scheduleNext(cfg.intervalSecs * 1000);
    }, delayMs);
    monitorRuntime.timer.unref?.();
  };
  if (runImmediately) {
    monitorRuntime.nextCheckAt = Date.now();
    void runMonitorProbeOnce(config.scope, config.recordMode, false).then(() => {
      if (monitorRuntime.generation === generation && monitorRuntime.running) {
        scheduleNext(config.intervalSecs * 1000);
      }
    });
  } else {
    scheduleNext(config.intervalSecs * 1000);
  }
}

export async function handleIpLocationRoute(req, res, url) {
  if (url.pathname === "/api/ip-location-monitor" && ["GET", "POST", "DELETE"].includes(req.method)) {
    if (req.method === "GET") {
      try {
        const cfg = loadMonitorConfig();
        if (cfg.enabled && !monitorRuntime.running) restartMonitorTimer(cfg, false);
        const limit = Number(url.searchParams.get("limit") ?? 300);
        send(res, 200, buildMonitorSnapshot(limit));
      } catch {
        sendError(res, 500, "storage", "读取出口监测状态失败");
      }
      return true;
    }
    if (req.method === "POST") {
      let input;
      try { input = JSON.parse(await readBody(req, 4096)); }
      catch { sendError(res, 400, "validation", "监测策略格式无效"); return true; }
      try {
        const prev = loadMonitorConfig();
        const next = saveMonitorConfig(input);
        const immediate = next.enabled && (!prev.enabled || prev.scope !== next.scope);
        restartMonitorTimer(next, immediate);
        send(res, 200, buildMonitorSnapshot());
      } catch {
        sendError(res, 500, "storage", "保存出口监测策略失败");
      }
      return true;
    }
    if (req.method === "DELETE") {
      try {
        database().prepare("DELETE FROM egress_monitor_logs").run();
        monitorRuntime.lastError = null;
        send(res, 200, buildMonitorSnapshot());
      } catch {
        sendError(res, 500, "storage", "清空出口监测日志失败");
      }
      return true;
    }
    return false;
  }
  if (url.pathname === "/api/ip-location-monitor-probe" && req.method === "POST") {
    let input = {};
    try {
      const raw = await readBody(req, 1024);
      if (raw.trim()) input = JSON.parse(raw);
    } catch {
      sendError(res, 400, "validation", "请求参数格式无效");
      return true;
    }
    const cfg = loadMonitorConfig();
    const targetScope = input?.scope === "domestic" || input?.scope === "overseas" || input?.scope === "both"
      ? input.scope
      : cfg.scope;
    await runMonitorProbeOnce(targetScope, cfg.recordMode, true);
    send(res, 200, buildMonitorSnapshot());
    return true;
  }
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
