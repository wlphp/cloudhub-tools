import { nativeOnly } from "./base";

export type LanInterface = { id: string; name: string; ip: string; prefix: number; gateway: string; network: string; networkKey: string; suggestedRange: string };
export type LanDevice = { ip: string; mac: string; hostname: string; vendor: string; kind: string; evidence: string[]; ports: number[]; latencyMs: number | null; lastSeen: number; alias: string; note: string; tags: string; favorite: boolean; manualKind: string; os?: string; osStatus?: string; model?: string; macKind?: string; manualOs?: string };
export type LanScan = { id: string; networkKey: string; interfaceId: string; range: string; status: "running" | "completed" | "cancelled" | "failed"; completed: number; total: number; startedAt: number; finishedAt: number | null; devices: LanDevice[]; warnings: string[] };
export type LanLedger = { devices: LanDevice[]; history: LanScan[] };
export type LanAnnotation = Pick<LanDevice, "alias" | "note" | "tags" | "favorite" | "manualKind" | "manualOs"> & { networkKey: string; deviceKey: string };
export const DEFAULT_LAN_PORTS = "22,80,443,445,3389,631,9100,554";
export const LAN_PORT_PRESETS: ReadonlyArray<{ id: string; label: string; ports: string }> = [
  { id: "ops", label: "常规运维", ports: "22,80,443,445,3389,631,9100,554" },
  { id: "web", label: "Web 管理", ports: "80,443,8000,8080,8081,8443,8888,9000" },
  { id: "files", label: "文件共享", ports: "21,22,139,445,2049,5000,5001,9000" },
  { id: "db", label: "数据库/中间件", ports: "3306,5432,6379,9200,11211,27017" },
];
export const lanDeviceKey = (d: LanDevice) => d.mac ? `mac:${d.mac}` : `ip:${d.ip}`;
export const lanService = (port: number) => ({
  21: "FTP",
  22: "SSH",
  80: "HTTP",
  139: "NetBIOS",
  443: "HTTPS",
  445: "SMB",
  554: "RTSP",
  631: "IPP",
  2049: "NFS",
  3306: "MySQL",
  3389: "RDP",
  5000: "管理端",
  5001: "管理端(S)",
  5432: "PostgreSQL",
  6379: "Redis",
  8000: "HTTP",
  8080: "HTTP",
  8081: "HTTP",
  8443: "HTTPS",
  8888: "HTTP",
  9000: "HTTP",
  9100: "打印",
  9200: "ES",
  11211: "Memcached",
  27017: "MongoDB",
}[port] ?? "TCP");
export const lanClient = {
  interfaces: () => nativeOnly<LanInterface[]>("lan_interfaces"),
  status: () => nativeOnly<LanScan | null>("lan_status"),
  start: (i: LanInterface, range: string, ports: number[]) => nativeOnly<LanScan>("lan_start", { interfaceId: i.id, sourceIp: i.ip, networkKey: i.networkKey, range, ports }),
  cancel: (id: string) => nativeOnly<void>("lan_cancel", { id }),
  ledger: (networkKey: string) => nativeOnly<LanLedger>("lan_ledger", { networkKey }),
  annotate: (input: LanAnnotation) => nativeOnly<void>("lan_annotate", { input }),
  export: (networkKey: string, format: "csv" | "json") => nativeOnly<string | null>("lan_export", { networkKey, format }),
  deleteDevice: (networkKey: string, deviceKey: string) => nativeOnly<void>("lan_delete_device", { networkKey, deviceKey }),
  clearLedger: (networkKey: string) => nativeOnly<void>("lan_clear_ledger", { networkKey }),
  probeDevice: (i: LanInterface, ip: string, ports: number[]) => nativeOnly<LanDevice | null>("lan_probe_device", { interfaceId: i.id, sourceIp: i.ip, networkKey: i.networkKey, ip, ports }),
};
