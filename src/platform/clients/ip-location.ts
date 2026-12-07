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

export const ipLocationClient = {
  list: () => invokeOrWeb<IpLocationResult[]>("list_ip_locations", undefined, { path: "/api/ip-location" }),
  remove: (ip: string) => invokeOrWeb<void>("delete_ip_location", { ip }, { path: "/api/ip-location", init: jsonRequest("DELETE", { ip }) }),
  query: (ip: string) => invokeOrWeb<IpLocationResult>("query_ip_location", { ip }, { path: "/api/ip-location", init: jsonRequest("POST", { ip }) }),
  probeEgress: () => invokeOrWeb<EgressProbeReport>("probe_egress_ips", undefined, { path: "/api/ip-location/egress", init: jsonRequest("POST", {}) }),
  queryChannels: (ip: string) => invokeOrWeb<IpChannelReport>("probe_ip_channels", { ip }, { path: "/api/ip-location/channels", init: jsonRequest("POST", { ip }) }),
  openExternal: (url: string) => nativeOnly<void>("open_external_url", { url }),
};
