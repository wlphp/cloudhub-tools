import { invokeOrWeb, jsonRequest, nativeOnly } from "./base";

export type IpLocationResult = {
  feature: "ip";
  target: string;
  found: boolean;
  location?: { country?: string; province?: string; city?: string; isp?: string; display?: string; longitude?: number; latitude?: number; has_coordinates?: boolean } | null;
  checked_at?: number;
  request_id?: string;
  [key: string]: unknown;
};

export type EgressProbeItem = {
  nodeId: string;
  name: string;
  region: "domestic" | "overseas";
  ok: boolean;
  ip?: string;
  location?: string;
  isp?: string;
  extra?: string;
  latencyMs: number;
  error?: string;
};

export type EgressProbeReport = {
  checkedAt: number;
  localIp?: string;
  results: EgressProbeItem[];
};

export type IpChannelItem = {
  channelId: string;
  name: string;
  region: "domestic" | "overseas";
  ok: boolean;
  location?: string;
  isp?: string;
  asn?: string;
  extra?: string;
  latencyMs: number;
  error?: string;
};

export type IpChannelReport = {
  ip: string;
  checkedAt: number;
  results: IpChannelItem[];
};

export type EgressMonitorScope = "both" | "domestic" | "overseas";
export type EgressMonitorRecordMode = "all" | "changes";

export type EgressMonitorConfig = {
  enabled: boolean;
  intervalSecs: number;
  scope: EgressMonitorScope;
  recordMode: EgressMonitorRecordMode;
};

export type EgressMonitorLog = {
  id: number;
  checkedAt: number;
  domesticIp?: string | null;
  domesticLocation?: string | null;
  domesticIsp?: string | null;
  overseasIp?: string | null;
  overseasLocation?: string | null;
  overseasIsp?: string | null;
  localIp?: string | null;
  okCount: number;
  totalCount: number;
  avgLatencyMs?: number | null;
  changed: boolean;
  status: "ok" | "partial" | "error";
  error?: string | null;
};

export type EgressMonitorSnapshot = {
  config: EgressMonitorConfig;
  running: boolean;
  probing: boolean;
  lastCheckedAt?: number | null;
  nextCheckAt?: number | null;
  lastError?: string | null;
  logs: EgressMonitorLog[];
  totalLogs: number;
};

export const ipLocationClient = {
  list: () => invokeOrWeb<IpLocationResult[]>("list_ip_locations", undefined, { path: "/api/ip-location" }),
  remove: (ip: string) => invokeOrWeb<void>("delete_ip_location", { ip }, { path: "/api/ip-location", init: jsonRequest("DELETE", { ip }) }),
  query: (ip: string) => invokeOrWeb<IpLocationResult>("query_ip_location", { ip }, { path: "/api/ip-location", init: jsonRequest("POST", { ip }) }),
  probeEgress: () => invokeOrWeb<EgressProbeReport>("probe_egress_ips", undefined, { path: "/api/ip-location/egress", init: jsonRequest("POST", {}) }),
  queryChannels: (ip: string) => invokeOrWeb<IpChannelReport>("probe_ip_channels", { ip }, { path: "/api/ip-location/channels", init: jsonRequest("POST", { ip }) }),
  monitorSnapshot: (limit = 300) =>
    invokeOrWeb<EgressMonitorSnapshot>("egress_monitor_snapshot", { limit }, { path: "/api/ip-location-monitor" }),
  monitorUpdate: (config: EgressMonitorConfig) =>
    invokeOrWeb<EgressMonitorSnapshot>(
      "egress_monitor_update",
      config,
      { path: "/api/ip-location-monitor", init: jsonRequest("POST", config) },
    ),
  monitorProbeNow: (scope?: EgressMonitorScope) =>
    invokeOrWeb<EgressMonitorSnapshot>(
      "egress_monitor_probe_now",
      scope ? { scope } : {},
      { path: "/api/ip-location-monitor-probe", init: jsonRequest("POST", scope ? { scope } : {}) },
    ),
  monitorClear: () =>
    invokeOrWeb<EgressMonitorSnapshot>(
      "egress_monitor_clear",
      undefined,
      { path: "/api/ip-location-monitor", init: { method: "DELETE" } },
    ),
  openExternal: (url: string) => nativeOnly<void>("open_external_url", { url }),
};
