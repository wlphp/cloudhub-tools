import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Eye,
  Globe,
  Layers,
  Maximize2,
  Network,
  Pause,
  Play,
  RefreshCw,
  Server,
  Shield,
  ShieldAlert,
  ShieldCheck,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { platformErrorMessage } from "../../platform/api";
import { resourcesClient, serversClient } from "../../platform/clients";
import { SharedDialog } from "../../shared/SharedDialog";
import type { Account, LocalAsset } from "../../shared/types";
import { cloudProvider } from "../cloud/catalog";
import { formatRegionName } from "../../shared/utils/regions";
import type { SecurityTestTargetHost } from "./SecurityLocalTestDialog";
import {
  buildSecurityTopologyGraph,
  extractTopologySeeds,
  UNASSIGNED_VPC_ID,
  type TopologyRawRule,
  type TopologySourceNode,
  type TopologySubnetInfo,
} from "./securityTopology";

const SESSION_RULE_CACHE = new Map<string, TopologyRawRule[]>();
const RULE_STORAGE_KEY = "cloudhub.security-topology-rules-v1";
const MIN_ZOOM = 0.45;
const MAX_ZOOM = 2.0;
const DEFAULT_ZOOM = 0.92;

function readPersistedRuleCache(): Record<string, TopologyRawRule[]> {
  try {
    const raw = window.localStorage.getItem(RULE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, TopologyRawRule[]> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (Array.isArray(v)) out[k] = v as TopologyRawRule[];
    }
    return out;
  } catch {
    return {};
  }
}

function writePersistedRuleCache(cacheKey: string, rules: TopologyRawRule[]) {
  try {
    const current = readPersistedRuleCache();
    current[cacheKey] = rules.map((r) => ({
      Direction: r.Direction,
      Policy: r.Policy,
      IpProtocol: r.IpProtocol,
      PortRange: r.PortRange,
      SourceCidrIp: r.SourceCidrIp,
      SourceGroupId: r.SourceGroupId,
      SourcePrefixListId: r.SourcePrefixListId,
      PrefixListId: r.PrefixListId,
      Priority: r.Priority,
      Description: r.Description,
    }));
    const keys = Object.keys(current);
    if (keys.length > 120) {
      for (const oldKey of keys.slice(0, keys.length - 120)) {
        delete current[oldKey];
      }
    }
    window.localStorage.setItem(RULE_STORAGE_KEY, JSON.stringify(current));
  } catch {
    // 忽略本地存储空间不足或写入失败
  }
}

type PolicyFilter = "all" | "public" | "accept" | "drop";
type SelectedNode =
  | { kind: "vpc"; id: string }
  | { kind: "server"; id: string }
  | { kind: "group"; id: string }
  | { kind: "source"; id: string }
  | null;

interface SecurityTopologyDialogProps {
  account: Account;
  ecsAssets?: LocalAsset[];
  securityGroupAssets?: LocalAsset[];
  networkAssets?: LocalAsset[];
  assetDisplayNames?: Record<string, string>;
  initialRegionId?: string;
  initialVpcId?: string;
  /** 仅聚焦展示单个安全组及其关联主机与流量入口 */
  focusGroupId?: string;
  fallbackGroup?: { id: string; name: string; regionId: string; description?: string; vpcId?: string };
  fallbackHosts?: SecurityTestTargetHost[];
  initialRulesByGroup?: Record<string, TopologyRawRule[]>;
  onClose: () => void;
}

function shortText(value: string, max = 22): string {
  const text = value.trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function cubicPath(x1: number, y1: number, x2: number, y2: number): string {
  const dx = Math.max(48, (x2 - x1) * 0.48);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

function sourceKindLabel(kind: TopologySourceNode["kind"]): string {
  switch (kind) {
    case "internet":
      return "公网任意";
    case "group":
      return "安全组互通";
    case "private":
      return "VPC 内网";
    case "prefix":
      return "前缀列表";
    default:
      return "公网白名单";
  }
}

export function SecurityTopologyDialog({
  account,
  ecsAssets: propEcsAssets,
  securityGroupAssets: propSgAssets,
  networkAssets: propNetworkAssets,
  assetDisplayNames = {},
  initialRegionId,
  initialVpcId,
  focusGroupId,
  fallbackGroup,
  fallbackHosts = [],
  initialRulesByGroup,
  onClose,
}: SecurityTopologyDialogProps) {
  const isSingleGroupMode = Boolean(focusGroupId);
  const [localAssets, setLocalAssets] = useState<LocalAsset[]>([]);
  const [assetsLoaded, setAssetsLoaded] = useState(
    () =>
      propEcsAssets !== undefined &&
      propSgAssets !== undefined &&
      propNetworkAssets !== undefined,
  );
  const [rulesByGroup, setRulesByGroup] = useState<Record<string, TopologyRawRule[]>>(
    () => initialRulesByGroup || {},
  );
  const [ruleErrors, setRuleErrors] = useState<Record<string, string>>({});
  const [loadingProgress, setLoadingProgress] = useState<{ done: number; total: number } | null>(null);
  const [policyFilter, setPolicyFilter] = useState<PolicyFilter>("all");
  const [onlyLinkedGroups, setOnlyLinkedGroups] = useState(!isSingleGroupMode);
  const [paused, setPaused] = useState(false);
  const [rulesExpanded, setRulesExpanded] = useState(false);
  const [zoom, setZoom] = useState(DEFAULT_ZOOM);
  const [canvasHeight, setCanvasHeight] = useState<number | null>(null);
  const [resizingCanvas, setResizingCanvas] = useState(false);
  const [selected, setSelected] = useState<SelectedNode>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    node: NonNullable<SelectedNode>;
  } | null>(null);
  const [detailNode, setDetailNode] = useState<NonNullable<SelectedNode> | null>(null);
  const [selectedRegion, setSelectedRegion] = useState<string>(initialRegionId || "");
  const [selectedVpc, setSelectedVpc] = useState<string>(initialVpcId || "all");
  const [refreshNonce, setRefreshNonce] = useState(0);
  const fetchRunRef = useRef(0);
  const canvasBoxRef = useRef<HTMLDivElement>(null);
  const canvasWrapRef = useRef<HTMLDivElement>(null);
  const canvasResizeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(
    () => () => {
      canvasResizeCleanupRef.current?.();
    },
    [],
  );

  useEffect(() => {
    if (!contextMenu) return;
    const doc = canvasBoxRef.current?.ownerDocument ?? document;
    const dismiss = () => setContextMenu(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setContextMenu(null);
      }
    };
    doc.addEventListener("pointerdown", dismiss);
    doc.addEventListener("keydown", onKeyDown, true);
    return () => {
      doc.removeEventListener("pointerdown", dismiss);
      doc.removeEventListener("keydown", onKeyDown, true);
    };
  }, [contextMenu]);

  const supportsLiveRules = account.cloud_type === "ctyun" || account.cloud_type === "aliyun" || account.cloud_type === "volcengine";
  const provider = account.cloud_type === "aliyun" ? "aliyun" : account.cloud_type === "volcengine" ? "volcengine" : "ctyun";

  useEffect(() => {
    if (
      propEcsAssets !== undefined &&
      propSgAssets !== undefined &&
      propNetworkAssets !== undefined
    ) {
      setAssetsLoaded(true);
      return;
    }
    let cancelled = false;
    void resourcesClient
      .listLocal({ accountId: account.id })
      .then((rows) => {
        if (!cancelled) {
          setLocalAssets(rows);
          setAssetsLoaded(true);
        }
      })
      .catch(() => {
        if (!cancelled) setAssetsLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [account.id, propEcsAssets, propNetworkAssets, propSgAssets]);

  const ecsAssets = useMemo(
    () =>
      propEcsAssets ??
      localAssets.filter((item) => item.account_id === account.id && item.resource_type === "ecs"),
    [account.id, localAssets, propEcsAssets],
  );
  const sgAssets = useMemo(
    () =>
      propSgAssets ??
      localAssets.filter(
        (item) => item.account_id === account.id && item.resource_type === "security_group",
      ),
    [account.id, localAssets, propSgAssets],
  );
  const networkAssets = useMemo(
    () =>
      propNetworkAssets ??
      localAssets.filter(
        (item) => item.account_id === account.id && item.resource_type === "network",
      ),
    [account.id, localAssets, propNetworkAssets],
  );

  const seeds = useMemo(
    () =>
      extractTopologySeeds({
        accountId: account.id,
        cloudType: account.cloud_type,
        ecsAssets,
        securityGroupAssets: sgAssets,
        networkAssets,
        assetDisplayNames,
      }),
    [account.cloud_type, account.id, assetDisplayNames, ecsAssets, networkAssets, sgAssets],
  );

  useEffect(() => {
    if (seeds.regions.length === 0) return;
    if (selectedRegion && selectedRegion !== "all" && seeds.regions.some((r) => r.id === selectedRegion)) {
      return;
    }
    if (initialRegionId && initialRegionId !== "all" && seeds.regions.some((r) => r.id === initialRegionId)) {
      setSelectedRegion(initialRegionId);
      return;
    }
    setSelectedRegion(seeds.regions[0].id);
  }, [initialRegionId, seeds.regions, selectedRegion]);

  const regionVpcs = useMemo(() => {
    const base =
      !selectedRegion || selectedRegion === "all"
        ? seeds.vpcs
        : seeds.vpcs.filter((v) => v.regionId === selectedRegion);
    return base.filter((v) => v.id !== UNASSIGNED_VPC_ID);
  }, [seeds.vpcs, selectedRegion]);

  useEffect(() => {
    if (selectedVpc === "all") return;
    if (regionVpcs.some((v) => v.id === selectedVpc)) return;
    setSelectedVpc("all");
  }, [regionVpcs, selectedVpc]);

  const regionServers = useMemo(() => {
    const base =
      !selectedRegion || selectedRegion === "all"
        ? seeds.servers
        : seeds.servers.filter((s) => s.regionId === selectedRegion);
    if (!focusGroupId) {
      return !selectedVpc || selectedVpc === "all"
        ? base
        : base.filter((s) => s.vpcId === selectedVpc);
    }
    const matched = base.filter((s) => s.groupIds.includes(focusGroupId));
    if (matched.length > 0) return matched;
    const regId = fallbackGroup?.regionId || initialRegionId || "";
    const regName = formatRegionName(regId, account.cloud_type) || regId;
    const fbVpcId = fallbackGroup?.vpcId || "";
    const fbVpcName = (fbVpcId && seeds.vpcs.find((v) => v.id === fbVpcId)?.name) || fbVpcId;
    return fallbackHosts.map((host, idx) => ({
      id: `fallback-host:${idx}:${host.publicIp || host.privateIp || host.name}`,
      name: host.name,
      regionId: regId,
      regionName: regName,
      status: "Running",
      publicIp: host.publicIp || "",
      privateIp: host.privateIp || "",
      vpcId: fbVpcId,
      vpcName: fbVpcName,
      subnetId: "",
      subnetName: "",
      subnetCidr: "",
      groupIds: [focusGroupId],
    }));
  }, [
    account.cloud_type,
    fallbackGroup?.regionId,
    fallbackGroup?.vpcId,
    fallbackHosts,
    focusGroupId,
    initialRegionId,
    seeds.servers,
    seeds.vpcs,
    selectedRegion,
    selectedVpc,
  ]);

  const regionGroups = useMemo(() => {
    const base =
      !selectedRegion || selectedRegion === "all"
        ? seeds.groups
        : seeds.groups.filter((g) => g.regionId === selectedRegion);
    if (!focusGroupId) {
      return !selectedVpc || selectedVpc === "all"
        ? base
        : base.filter((g) => g.vpcId === selectedVpc);
    }
    const matched =
      base.find((g) => g.id === focusGroupId) ||
      seeds.groups.find((g) => g.id === focusGroupId);
    if (matched) return [matched];
    const regId = fallbackGroup?.regionId || initialRegionId || "";
    const fbVpcId = fallbackGroup?.vpcId || "";
    const fbVpcName = (fbVpcId && seeds.vpcs.find((v) => v.id === fbVpcId)?.name) || fbVpcId;
    return [
      {
        id: focusGroupId,
        name: fallbackGroup?.name || focusGroupId,
        regionId: regId,
        regionName: formatRegionName(regId, account.cloud_type) || regId,
        description: fallbackGroup?.description || "",
        vpcId: fbVpcId,
        vpcName: fbVpcName,
      },
    ];
  }, [
    account.cloud_type,
    fallbackGroup,
    focusGroupId,
    initialRegionId,
    seeds.groups,
    seeds.vpcs,
    selectedRegion,
    selectedVpc,
  ]);

  const filteredVpcs = useMemo(() => {
    if (isSingleGroupMode) {
      const relevantIds = new Set([
        ...regionGroups.map((g) => g.vpcId).filter(Boolean),
        ...regionServers.map((s) => s.vpcId).filter(Boolean),
      ]);
      return regionVpcs.filter((v) => relevantIds.has(v.id));
    }
    if (selectedVpc && selectedVpc !== "all") {
      return regionVpcs.filter((v) => v.id === selectedVpc);
    }
    return regionVpcs;
  }, [isSingleGroupMode, regionGroups, regionServers, regionVpcs, selectedVpc]);

  const activeGroupsToFetch = useMemo(() => {
    const linkedIds = new Set(regionServers.flatMap((s) => s.groupIds));
    const list =
      !isSingleGroupMode && onlyLinkedGroups
        ? regionGroups.filter((g) => linkedIds.has(g.id))
        : regionGroups;
    return list.slice(0, 20);
  }, [isSingleGroupMode, onlyLinkedGroups, regionGroups, regionServers]);

  const activeGroupsRef = useRef(activeGroupsToFetch);
  activeGroupsRef.current = activeGroupsToFetch;
  const fetchSignature = useMemo(
    () => activeGroupsToFetch.map((g) => `${g.regionId}:${g.id}`).join("|"),
    [activeGroupsToFetch],
  );

  const loadRules = useCallback(
    async (forceRefresh: boolean) => {
      const targetGroups = activeGroupsRef.current;
      if (!supportsLiveRules || targetGroups.length === 0) {
        setLoadingProgress(null);
        return;
      }
      const runId = ++fetchRunRef.current;
      const persisted = forceRefresh ? {} : readPersistedRuleCache();
      const cachedRules: Record<string, TopologyRawRule[]> = {};
      const pending: typeof targetGroups = [];

      for (const group of targetGroups) {
        const cacheKey = `${account.id}:${group.regionId}:${group.id}`;
        if (!forceRefresh && initialRulesByGroup && Object.prototype.hasOwnProperty.call(initialRulesByGroup, group.id)) {
          const initialList = initialRulesByGroup[group.id] || [];
          SESSION_RULE_CACHE.set(cacheKey, initialList);
          cachedRules[group.id] = initialList;
        } else if (!forceRefresh && SESSION_RULE_CACHE.has(cacheKey)) {
          cachedRules[group.id] = SESSION_RULE_CACHE.get(cacheKey) || [];
        } else if (!forceRefresh && persisted[cacheKey]) {
          SESSION_RULE_CACHE.set(cacheKey, persisted[cacheKey]);
          cachedRules[group.id] = persisted[cacheKey];
        } else {
          pending.push(group);
        }
      }

      if (Object.keys(cachedRules).length > 0) {
        setRulesByGroup((current) => ({ ...current, ...cachedRules }));
      }
      if (pending.length === 0) {
        setLoadingProgress(null);
        return;
      }

      setLoadingProgress({ done: 0, total: pending.length });
      let completed = 0;
      const queue = [...pending];
      const concurrency = Math.min(4, queue.length);

      const worker = async () => {
        while (queue.length > 0) {
          if (fetchRunRef.current !== runId) return;
          const group = queue.shift();
          if (!group) return;
          const cacheKey = `${account.id}:${group.regionId}:${group.id}`;
          try {
            const res = await serversClient.listSecurityGroups<{ rules?: TopologyRawRule[] }>(
              provider,
              {
                id: account.id,
                regionId: group.regionId,
                instanceId: "",
                securityGroupId: group.id,
              },
            );
            if (fetchRunRef.current !== runId) return;
            const rules = Array.isArray(res?.rules) ? res.rules : [];
            SESSION_RULE_CACHE.set(cacheKey, rules);
            writePersistedRuleCache(cacheKey, rules);
            setRulesByGroup((current) => ({ ...current, [group.id]: rules }));
            setRuleErrors((current) => {
              if (!current[group.id]) return current;
              const next = { ...current };
              delete next[group.id];
              return next;
            });
          } catch (reason) {
            if (fetchRunRef.current !== runId) return;
            setRuleErrors((current) => ({
              ...current,
              [group.id]: platformErrorMessage(reason, "规则读取失败"),
            }));
          } finally {
            if (fetchRunRef.current === runId) {
              completed += 1;
              setLoadingProgress({ done: completed, total: pending.length });
            }
          }
        }
      };

      await Promise.all(Array.from({ length: concurrency }, () => worker()));
      if (fetchRunRef.current === runId) {
        setLoadingProgress(null);
      }
    },
    [account.id, provider, supportsLiveRules],
  );

  useEffect(() => {
    if (!assetsLoaded) return;
    void loadRules(refreshNonce > 0);
  }, [assetsLoaded, fetchSignature, loadRules, refreshNonce]);

  const graph = useMemo(
    () =>
      buildSecurityTopologyGraph({
        vpcs: filteredVpcs,
        servers: regionServers,
        groups: regionGroups,
        rulesByGroup,
        ruleErrorsByGroup: ruleErrors,
        direction: "ingress",
        policyFilter,
        onlyLinkedGroups: isSingleGroupMode ? false : onlyLinkedGroups,
      }),
    [filteredVpcs, isSingleGroupMode, onlyLinkedGroups, policyFilter, regionGroups, regionServers, ruleErrors, rulesByGroup],
  );

  // 点击节点时计算关联高亮集合
  const highlight = useMemo(() => {
    if (!selected) return null;
    const vpcs = new Set<string>();
    const sources = new Set<string>();
    const groups = new Set<string>();
    const servers = new Set<string>();
    const edges = new Set<string>();

    if (selected.kind === "vpc") {
      vpcs.add(selected.id);
      const vpc = graph.vpcs.find((v) => v.id === selected.id);
      for (const gid of vpc?.groupIds || []) groups.add(gid);
      for (const sid of vpc?.serverIds || []) servers.add(sid);
      for (const edge of graph.serverToVpcEdges) {
        if (edge.to === selected.id) {
          servers.add(edge.from);
          edges.add(edge.id);
        }
      }
      for (const edge of graph.groupToServerEdges) {
        if (groups.has(edge.from) || servers.has(edge.to)) {
          groups.add(edge.from);
          servers.add(edge.to);
          edges.add(edge.id);
        }
      }
      for (const edge of graph.sourceToGroupEdges) {
        if (groups.has(edge.to)) {
          sources.add(edge.from);
          edges.add(edge.id);
        }
      }
    } else if (selected.kind === "server") {
      servers.add(selected.id);
      for (const edge of graph.serverToVpcEdges) {
        if (edge.from === selected.id) {
          vpcs.add(edge.to);
          edges.add(edge.id);
        }
      }
      for (const edge of graph.groupToServerEdges) {
        if (edge.to === selected.id) {
          groups.add(edge.from);
          edges.add(edge.id);
        }
      }
      for (const edge of graph.sourceToGroupEdges) {
        if (groups.has(edge.to)) {
          sources.add(edge.from);
          edges.add(edge.id);
        }
      }
    } else if (selected.kind === "group") {
      groups.add(selected.id);
      for (const edge of graph.groupToServerEdges) {
        if (edge.from === selected.id) {
          servers.add(edge.to);
          edges.add(edge.id);
        }
      }
      for (const edge of graph.serverToVpcEdges) {
        if (servers.has(edge.from)) {
          vpcs.add(edge.to);
          edges.add(edge.id);
        }
      }
      for (const edge of graph.sourceToGroupEdges) {
        if (edge.to === selected.id) {
          sources.add(edge.from);
          edges.add(edge.id);
        }
      }
    } else if (selected.kind === "source") {
      sources.add(selected.id);
      for (const edge of graph.sourceToGroupEdges) {
        if (edge.from === selected.id) {
          groups.add(edge.to);
          edges.add(edge.id);
        }
      }
      for (const edge of graph.groupToServerEdges) {
        if (groups.has(edge.from)) {
          servers.add(edge.to);
          edges.add(edge.id);
        }
      }
      for (const edge of graph.serverToVpcEdges) {
        if (servers.has(edge.from)) {
          vpcs.add(edge.to);
          edges.add(edge.id);
        }
      }
    }
    return { vpcs, sources, groups, servers, edges };
  }, [graph.groupToServerEdges, graph.serverToVpcEdges, graph.sourceToGroupEdges, graph.vpcs, selected]);

  const resolveNodeDetail = useCallback(
    (node: NonNullable<SelectedNode>) => {
      if (node.kind === "vpc") {
        const vpc = graph.vpcs.find((v) => v.id === node.id);
        const sgSet = new Set(vpc?.groupIds || []);
        const rules = graph.unionRules.filter((rule) => rule.groupIds.some((gid) => sgSet.has(gid)));
        const groupNames = graph.groups.filter((g) => sgSet.has(g.id)).map((g) => g.name);
        const serverNames = graph.servers.filter((s) => (vpc?.serverIds || []).includes(s.id)).map((s) => s.name);
        const subnets: TopologySubnetInfo[] = vpc?.subnets || [];
        return {
          kindLabel: "虚拟私有云 (VPC)",
          title: vpc?.name || node.id,
          subtitle: [
            vpc?.id && vpc.id !== UNASSIGNED_VPC_ID ? vpc.id : "",
            vpc?.cidr ? `网段 ${vpc.cidr}` : "",
            vpc?.regionName || "",
          ]
            .filter(Boolean)
            .join(" · "),
          badges: [
            vpc?.cidr || "未同步网段",
            `${vpc?.subnetCount ?? subnets.length} 个子网`,
            `${groupNames.length} 个安全组 · ${serverNames.length} 台主机`,
          ].filter(Boolean),
          relatedLabel: "包含安全组与主机",
          relatedItems: [...groupNames.map((n) => `安全组: ${n}`), ...serverNames.map((n) => `主机: ${n}`)],
          subnets,
          rules,
          allowCount: rules.filter((r) => r.policy === "accept").length,
          denyCount: rules.filter((r) => r.policy === "drop").length,
        };
      }
      if (node.kind === "server") {
        const server = graph.servers.find((s) => s.id === node.id);
        const sgSet = new Set(server?.groupIds || []);
        const rules = graph.unionRules.filter((rule) => rule.groupIds.some((gid) => sgSet.has(gid)));
        const boundGroups = graph.groups.filter((g) => sgSet.has(g.id)).map((g) => g.name);
        return {
          kindLabel: "云服务器",
          title: server?.name || node.id,
          subtitle: [
            server?.publicIp ? `公网 ${server.publicIp}` : "无公网 IP",
            server?.privateIp ? `私网 ${server.privateIp}` : "",
            server?.vpcName ? `VPC ${server.vpcName}` : "",
            server?.subnetCidr ? `子网 ${server.subnetCidr}` : "",
            server?.regionName || "",
          ]
            .filter(Boolean)
            .join(" · "),
          badges: [
            server?.status === "Running" ? "运行中" : server?.status || "未知状态",
            `${server?.groupIds.length ?? 0} 个安全组并集`,
          ],
          relatedLabel: "绑定安全组",
          relatedItems: boundGroups,
          subnets: [] as TopologySubnetInfo[],
          rules,
          allowCount: rules.filter((r) => r.policy === "accept").length,
          denyCount: rules.filter((r) => r.policy === "drop").length,
        };
      }
      if (node.kind === "group") {
        const group = graph.groups.find((g) => g.id === node.id);
        const rules = graph.unionRules.filter((rule) => rule.groupIds.includes(node.id));
        const hostNames = graph.servers
          .filter((s) => group?.serverIds.includes(s.id))
          .map((s) => s.name);
        return {
          kindLabel: "安全组",
          title: group?.name || node.id,
          subtitle: [
            group?.id || node.id,
            group?.vpcName ? `所属 VPC ${group.vpcName}` : "",
            group?.description || "",
          ]
            .filter(Boolean)
            .join(" · "),
          badges: [
            group?.regionName || "",
            `绑定 ${group?.serverIds.length ?? 0} 台主机`,
          ].filter(Boolean),
          relatedLabel: "关联云服务器",
          relatedItems: hostNames,
          subnets: [] as TopologySubnetInfo[],
          rules,
          allowCount: rules.filter((r) => r.policy === "accept").length,
          denyCount: rules.filter((r) => r.policy === "drop").length,
        };
      }
      const source = graph.sources.find((s) => s.id === node.id);
      const rules = source
        ? graph.unionRules.filter((rule) =>
            source.kind === "internet"
              ? rule.sourceKind === "internet"
              : node.id.endsWith(`:${rule.source}`),
          )
        : [];
      const groupSet = new Set<string>();
      for (const rule of rules) {
        for (const name of rule.groupNames) groupSet.add(name);
      }
      return {
        kindLabel: source ? sourceKindLabel(source.kind) : "流量入口",
        title: source?.label || node.id,
        subtitle: source?.subtitle || "",
        badges: [
          source ? sourceKindLabel(source.kind) : "流量入口",
          `命中 ${rules.length} 条规则`,
        ],
        relatedLabel: "涉及安全组",
        relatedItems: Array.from(groupSet),
        subnets: [] as TopologySubnetInfo[],
        rules,
        allowCount: rules.filter((r) => r.policy === "accept").length,
        denyCount: rules.filter((r) => r.policy === "drop").length,
      };
    },
    [graph.groups, graph.servers, graph.sources, graph.unionRules, graph.vpcs],
  );

  const selectedDetail = useMemo(
    () => (selected ? resolveNodeDetail(selected) : null),
    [resolveNodeDetail, selected],
  );
  const modalDetail = useMemo(
    () => (detailNode ? resolveNodeDetail(detailNode) : null),
    [detailNode, resolveNodeDetail],
  );

  // 底部明细表根据选中焦点过滤并集规则
  const focusedRules = useMemo(() => {
    if (!selected) return graph.unionRules;
    return resolveNodeDetail(selected).rules;
  }, [graph.unionRules, resolveNodeDetail, selected]);

  const focusTitle = useMemo(() => {
    if (!selected) return "全部并集规则明细";
    if (selected.kind === "vpc") {
      const vpc = graph.vpcs.find((v) => v.id === selected.id);
      return vpc ? `VPC「${vpc.name}」内安全组并集流量` : "VPC 内部安全组流量";
    }
    if (selected.kind === "server") {
      const server = graph.servers.find((s) => s.id === selected.id);
      return server
        ? `主机「${server.name}」安全组并集流量（已合并 ${server.groupIds.length} 个安全组）`
        : "主机并集流量";
    }
    if (selected.kind === "group") {
      const group = graph.groups.find((g) => g.id === selected.id);
      return group ? `安全组「${group.name}」规则流量` : "安全组规则流量";
    }
    const source = graph.sources.find((s) => s.id === selected.id);
    return source ? `流量入口「${source.label}」命中规则` : "流量入口明细";
  }, [graph.groups, graph.servers, graph.sources, graph.vpcs, selected]);

  // 计算三列紧凑 SVG 节点坐标，并用 VPC 大框包裹所属「安全组并集层」与「云服务器节点」
  const layout = useMemo(() => {
    const colWidth = 188;
    const srcX = 16;
    const grpX = 296;
    const srvX = 568;
    const lanePadX = 16;
    const svgWidth = srvX + colWidth + lanePadX + 14;
    const topPad = 34;
    const rowGap = 10;

    const srcHeight = 56;
    const grpHeight = 54;
    const srvHeight = 58;

    const srcPos = new Map<string, { y: number; cy: number; h: number }>();
    const grpPos = new Map<string, { y: number; cy: number; h: number }>();
    const srvPos = new Map<string, { y: number; cy: number; h: number }>();

    const srcTotalH = graph.sources.length
      ? graph.sources.length * srcHeight + (graph.sources.length - 1) * rowGap
      : 0;
    graph.sources.forEach((item, index) => {
      const y = topPad + index * (srcHeight + rowGap);
      srcPos.set(item.id, { y, cy: y + srcHeight / 2, h: srcHeight });
    });

    const hasVpcLanes = graph.vpcs.some((vpc) => vpc.id !== UNASSIGNED_VPC_ID);
    const vpcLanes: Array<{
      vpc: (typeof graph.vpcs)[number];
      x: number;
      y: number;
      w: number;
      h: number;
      headerH: number;
    }> = [];

    let rightContentHeight = 0;
    if (hasVpcLanes && graph.vpcs.length > 0) {
      const laneX = grpX - lanePadX;
      const laneW = srvX + colWidth + lanePadX - laneX;
      const laneHeaderH = 32;
      const laneBodyPadTop = 12;
      const laneBodyPadBottom = 14;
      const laneGap = 14;
      const groupById = new Map(graph.groups.map((g) => [g.id, g]));
      const serverById = new Map(graph.servers.map((s) => [s.id, s]));

      let cursorY = topPad;
      for (const vpc of graph.vpcs) {
        const laneGroups = vpc.groupIds
          .map((id) => groupById.get(id))
          .filter((item): item is (typeof graph.groups)[number] => Boolean(item));
        const laneServers = vpc.serverIds
          .map((id) => serverById.get(id))
          .filter((item): item is (typeof graph.servers)[number] => Boolean(item));

        const grpColH = laneGroups.length
          ? laneGroups.length * grpHeight + (laneGroups.length - 1) * rowGap
          : 0;
        const srvColH = laneServers.length
          ? laneServers.length * srvHeight + (laneServers.length - 1) * rowGap
          : 0;
        const innerH = Math.max(grpColH, srvColH, 32);
        const laneH = laneHeaderH + laneBodyPadTop + innerH + laneBodyPadBottom;
        const bodyTop = cursorY + laneHeaderH + laneBodyPadTop;
        const grpOffset = Math.max(0, Math.floor((innerH - grpColH) / 2));
        const srvOffset = Math.max(0, Math.floor((innerH - srvColH) / 2));

        laneGroups.forEach((item, idx) => {
          const y = bodyTop + grpOffset + idx * (grpHeight + rowGap);
          grpPos.set(item.id, { y, cy: y + grpHeight / 2, h: grpHeight });
        });
        laneServers.forEach((item, idx) => {
          const y = bodyTop + srvOffset + idx * (srvHeight + rowGap);
          srvPos.set(item.id, { y, cy: y + srvHeight / 2, h: srvHeight });
        });

        vpcLanes.push({
          vpc,
          x: laneX,
          y: cursorY,
          w: laneW,
          h: laneH,
          headerH: laneHeaderH,
        });
        cursorY += laneH + laneGap;
      }
      rightContentHeight = Math.max(0, cursorY - topPad - laneGap);
    } else {
      const grpTotalH = graph.groups.length
        ? graph.groups.length * grpHeight + (graph.groups.length - 1) * rowGap
        : 0;
      const srvTotalH = graph.servers.length
        ? graph.servers.length * srvHeight + (graph.servers.length - 1) * rowGap
        : 0;
      rightContentHeight = Math.max(grpTotalH, srvTotalH);
      const grpOffset = Math.max(0, Math.floor((Math.max(srcTotalH, rightContentHeight, 130) - grpTotalH) / 2));
      const srvOffset = Math.max(0, Math.floor((Math.max(srcTotalH, rightContentHeight, 130) - srvTotalH) / 2));
      graph.groups.forEach((item, index) => {
        const y = topPad + grpOffset + index * (grpHeight + rowGap);
        grpPos.set(item.id, { y, cy: y + grpHeight / 2, h: grpHeight });
      });
      graph.servers.forEach((item, index) => {
        const y = topPad + srvOffset + index * (srvHeight + rowGap);
        srvPos.set(item.id, { y, cy: y + srvHeight / 2, h: srvHeight });
      });
    }

    const contentHeight = Math.max(srcTotalH, rightContentHeight, 130);
    const svgHeight = topPad + contentHeight + 18;

    const srcOffset = Math.max(0, Math.floor((contentHeight - srcTotalH) / 2));
    if (srcOffset > 0) {
      for (const pos of srcPos.values()) {
        pos.y += srcOffset;
        pos.cy += srcOffset;
      }
    }
    if (hasVpcLanes && rightContentHeight < contentHeight) {
      const rightShift = Math.floor((contentHeight - rightContentHeight) / 2);
      for (const lane of vpcLanes) lane.y += rightShift;
      for (const pos of grpPos.values()) {
        pos.y += rightShift;
        pos.cy += rightShift;
      }
      for (const pos of srvPos.values()) {
        pos.y += rightShift;
        pos.cy += rightShift;
      }
    }

    return {
      svgWidth,
      svgHeight,
      colWidth,
      srcX,
      grpX,
      srvX,
      srcPos,
      grpPos,
      srvPos,
      vpcLanes,
    };
  }, [graph.groups, graph.servers, graph.sources, graph.vpcs]);

  const clampZoom = (next: number) =>
    Math.round(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next)) * 100) / 100;

  const fitToContainer = () => {
    const wrap = canvasWrapRef.current;
    if (!wrap) {
      setZoom(DEFAULT_ZOOM);
      return;
    }
    const availableW = Math.max(320, wrap.clientWidth - 20);
    const ratio = availableW / layout.svgWidth;
    setZoom(clampZoom(Math.min(1.0, ratio)));
  };

  const startCanvasResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const wrap = canvasWrapRef.current;
    if (!wrap) return;
    event.preventDefault();
    canvasResizeCleanupRef.current?.();
    const doc = event.currentTarget.ownerDocument;
    const win = doc.defaultView;
    if (!win) return;
    const startY = event.clientY;
    const startHeight = wrap.getBoundingClientRect().height;
    const prevCursor = doc.body.style.cursor;
    const prevUserSelect = doc.body.style.userSelect;
    doc.body.style.cursor = "ns-resize";
    doc.body.style.userSelect = "none";
    setResizingCanvas(true);

    const onMove = (moveEvent: PointerEvent) => {
      const next = Math.max(
        160,
        Math.min(2000, Math.round(startHeight + (moveEvent.clientY - startY))),
      );
      setCanvasHeight(next);
    };
    const cleanup = () => {
      win.removeEventListener("pointermove", onMove);
      win.removeEventListener("pointerup", cleanup);
      win.removeEventListener("pointercancel", cleanup);
      doc.body.style.cursor = prevCursor;
      doc.body.style.userSelect = prevUserSelect;
      setResizingCanvas(false);
      if (canvasResizeCleanupRef.current === cleanup) {
        canvasResizeCleanupRef.current = null;
      }
    };
    canvasResizeCleanupRef.current = cleanup;
    win.addEventListener("pointermove", onMove);
    win.addEventListener("pointerup", cleanup);
    win.addEventListener("pointercancel", cleanup);
  };

  const toggleSelect = (next: NonNullable<SelectedNode>) => {
    setContextMenu(null);
    setSelected((current) =>
      current && current.kind === next.kind && current.id === next.id ? null : next,
    );
  };

  const openNodeMenu = (
    event: ReactMouseEvent<SVGGElement>,
    node: NonNullable<SelectedNode>,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    const box = canvasBoxRef.current;
    if (!box) return;
    const rect = box.getBoundingClientRect();
    const menuWidth = 156;
    const menuHeight = 76;
    const rawX = event.clientX - rect.left;
    const rawY = event.clientY - rect.top;
    const x = Math.max(8, Math.min(rawX, Math.max(8, rect.width - menuWidth - 8)));
    const y = Math.max(8, Math.min(rawY, Math.max(8, rect.height - menuHeight - 16)));
    setContextMenu({ x, y, node });
  };

  const focusedGroupName = isSingleGroupMode
    ? regionGroups[0]?.name || fallbackGroup?.name || focusGroupId || ""
    : "";

  return (
    <SharedDialog
      sizeStorageKey="security-topology-dialog"
      title={focusedGroupName ? `网络拓扑图 · ${focusedGroupName}` : "网络拓扑图"}
      eyebrow={`${cloudProvider(account.cloud_type).label} · ${account.account_name}`}
      className="security-topology-dialog"
      onClose={onClose}
      headerActions={
        <>
          <button
            type="button"
            className="secondary"
            onClick={() => setPaused((value) => !value)}
            aria-label={paused ? "播放流量粒子动画" : "暂停流量粒子动画"}
            title={paused ? "恢复流量粒子动画" : "暂停流量粒子动画"}
          >
            {paused ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}
            <span className="security-topology-header-action-label">{paused ? "播放" : "暂停"}</span>
          </button>
          {supportsLiveRules && (
            <button
              type="button"
              className="secondary"
              disabled={loadingProgress !== null}
              onClick={() => setRefreshNonce((value) => value + 1)}
              aria-label={loadingProgress ? `正在拉取规则 ${loadingProgress.done}/${loadingProgress.total}` : "刷新规则"}
              title="从云端重新拉取当前地域安全组规则并刷新并集拓扑"
            >
              <RefreshCw
                size={14}
                className={loadingProgress ? "spin" : ""}
                aria-hidden="true"
              />
              <span className="security-topology-header-action-label">
                {loadingProgress
                  ? `拉取规则 (${loadingProgress.done}/${loadingProgress.total})`
                  : "刷新规则"}
              </span>
            </button>
          )}
        </>
      }
      footer={
        <>
          <span className="security-manager-total">
            左键点击节点可在右侧查看悬浮说明；右键节点可点击「查看详情」弹出完整明细
          </span>
          <button type="button" className="secondary" onClick={onClose}>
            关闭
          </button>
        </>
      }
    >
      <div className="security-topo-shell">
        <div className="security-topo-toolbar">
          <div className="security-topo-controls">
            {!isSingleGroupMode && seeds.regions.length > 0 && (
              <select
                aria-label="选择拓扑地域"
                value={selectedRegion || "all"}
                onChange={(event) => {
                  setSelectedRegion(event.target.value);
                  setSelected(null);
                }}
              >
                <option value="all">全部地域 ({seeds.regions.length})</option>
                {seeds.regions.map((region) => (
                  <option key={region.id} value={region.id}>
                    {region.label}（{region.serverCount}台 / {region.groupCount}组）
                  </option>
                ))}
              </select>
            )}
            {!isSingleGroupMode && regionVpcs.length > 1 && (
              <select
                aria-label="按 VPC 筛选拓扑"
                value={selectedVpc}
                onChange={(event) => {
                  setSelectedVpc(event.target.value);
                  setSelected(null);
                }}
              >
                <option value="all">全部 VPC ({regionVpcs.length})</option>
                {regionVpcs.map((vpc) => (
                  <option key={vpc.id} value={vpc.id}>
                    {vpc.name}
                    {vpc.cidr ? ` (${vpc.cidr})` : ""}
                  </option>
                ))}
              </select>
            )}
            <div className="security-topo-filters" role="group" aria-label="流量过滤">
              {(
                [
                  ["all", "全部流向"],
                  ["public", "公网暴露"],
                  ["accept", "仅放行"],
                  ["drop", "仅拦截"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={policyFilter === value ? "active" : ""}
                  aria-pressed={policyFilter === value}
                  onClick={() => setPolicyFilter(value)}
                >
                  {label}
                </button>
              ))}
            </div>
            {!isSingleGroupMode && (
              <label className="security-topo-checkbox">
                <input
                  type="checkbox"
                  checked={onlyLinkedGroups}
                  onChange={(event) => {
                    setOnlyLinkedGroups(event.target.checked);
                    setSelected(null);
                  }}
                />
                仅显示已绑定主机的安全组
              </label>
            )}
          </div>

          <div className="security-topo-zoom" role="group" aria-label="拓扑图缩放控制">
            <button
              type="button"
              aria-label="缩小拓扑图"
              title="缩小（Ctrl + 滚轮）"
              disabled={zoom <= MIN_ZOOM}
              onClick={() => setZoom((z) => clampZoom(z - 0.1))}
            >
              <ZoomOut size={13} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="security-topo-zoom-value"
              title="点击恢复 100%"
              onClick={() => setZoom(1)}
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              aria-label="放大拓扑图"
              title="放大（Ctrl + 滚轮）"
              disabled={zoom >= MAX_ZOOM}
              onClick={() => setZoom((z) => clampZoom(z + 0.1))}
            >
              <ZoomIn size={13} aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="适应窗口宽度"
              title="按当前窗口宽度自适应缩放"
              onClick={fitToContainer}
            >
              <Maximize2 size={12} aria-hidden="true" />
            </button>
          </div>
          <div className="security-topo-metrics">
            {graph.stats.vpcCount > 0 && (
              <span>
                VPC <strong>{graph.stats.vpcCount}</strong>
              </span>
            )}
            <span>
              服务器 <strong>{graph.stats.serverCount}</strong>
            </span>
            <span>
              安全组 <strong>{graph.stats.groupCount}</strong>
            </span>
            <span>
              并集规则 <strong>{graph.stats.unionRuleCount}</strong>
            </span>
            <span className={graph.publicOpenPorts.length > 0 ? "is-warn" : ""}>
              公网开放：
              <strong>
                {graph.publicOpenPorts.length > 0
                  ? graph.publicOpenPorts.slice(0, 4).join("、") +
                    (graph.publicOpenPorts.length > 4
                      ? ` 等 ${graph.publicOpenPorts.length} 项`
                      : "")
                  : "无"}
              </strong>
            </span>
          </div>
        </div>

        {!supportsLiveRules && !isSingleGroupMode && (
          <div className="security-topo-note">
            当前展示「安全组 ↔ 服务器」绑定拓扑；规则实时并集拉取目前已接入天翼云与阿里云账号。
          </div>
        )}

        <div
          ref={canvasBoxRef}
          className={`security-topo-canvas-box${resizingCanvas ? " is-resizing" : ""}`}
        >
          <div
            ref={canvasWrapRef}
            className="security-topo-canvas-wrap"
            style={canvasHeight !== null ? { height: `${canvasHeight}px` } : undefined}
            onScroll={() => {
              if (contextMenu) setContextMenu(null);
            }}
            onWheel={(event) => {
              if (!event.ctrlKey && !event.metaKey) return;
              event.preventDefault();
              setZoom((z) => clampZoom(z + (event.deltaY < 0 ? 0.1 : -0.1)));
            }}
          >
          {graph.servers.length === 0 && graph.groups.length === 0 ? (
            <div className="security-topo-empty">
              <Network size={30} aria-hidden="true" />
              <p>当前地域暂无服务器或安全组数据，请先同步服务器和安全组资产。</p>
            </div>
          ) : (
            <svg
              className="security-topo-svg"
              viewBox={`0 0 ${layout.svgWidth} ${layout.svgHeight}`}
              style={{
                width: `${Math.round(layout.svgWidth * zoom)}px`,
                height: `${Math.round(layout.svgHeight * zoom)}px`,
              }}
              role="img"
              aria-label={`安全组网络拓扑图，共 ${graph.servers.length} 台服务器、${graph.groups.length} 个安全组、${graph.unionRules.length} 条并集规则`}
            >
              <defs>
                <marker id="st-arw-allow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto">
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#10b981" />
                </marker>
                <marker id="st-arw-deny" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto">
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#ef4444" />
                </marker>
                <marker id="st-arw-link" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto">
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#3b82f6" />
                </marker>
                <marker id="st-arw-vpc" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto">
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#0ea5e9" />
                </marker>
              </defs>

              {/* 列标题 */}
              <g className="st-col-headers">
                <text x={layout.srcX + 4} y={20}>
                  入方向流量入口（{graph.sources.length}）
                </text>
                <text x={layout.grpX + 4} y={20}>
                  安全组并集层（{graph.groups.length}）
                </text>
                <text x={layout.srvX + 4} y={20}>
                  云服务器节点（{graph.servers.length}）
                </text>
              </g>

              {/* VPC 虚拟私有云大框（包裹所属安全组与云服务器） */}
              {layout.vpcLanes.map(({ vpc, x, y, w, h, headerH }) => {
                const isUnassigned = vpc.id === UNASSIGNED_VPC_ID;
                const dim = Boolean(highlight && !highlight.vpcs.has(vpc.id));
                const isSelected = selected?.kind === "vpc" && selected.id === vpc.id;
                const headerSummary = isUnassigned
                  ? `${vpc.groupIds.length} 个安全组 · ${vpc.serverIds.length} 台主机`
                  : [
                      vpc.cidr || shortText(vpc.id, 18),
                      vpc.subnetCount > 0 ? `${vpc.subnetCount} 个子网` : "",
                      `${vpc.groupIds.length} 安全组 · ${vpc.serverIds.length} 台主机`,
                    ]
                      .filter(Boolean)
                      .join(" · ");
                return (
                  <g
                    key={`vpc-lane:${vpc.id}`}
                    className={`st-vpc-lane${isUnassigned ? " is-unassigned" : ""}${dim ? " is-dim" : ""}${isSelected ? " is-selected" : ""}`}
                  >
                    <rect x={x} y={y} width={w} height={h} rx={10} className="st-vpc-box" />
                    <g
                      className="st-vpc-header"
                      role="button"
                      tabIndex={0}
                      aria-label={`虚拟私有云 ${vpc.name}`}
                      onClick={() => toggleSelect({ kind: "vpc", id: vpc.id })}
                      onContextMenu={(e) => openNodeMenu(e, { kind: "vpc", id: vpc.id })}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          toggleSelect({ kind: "vpc", id: vpc.id });
                        }
                      }}
                    >
                      <path
                        d={`M ${x + 10} ${y} H ${x + w - 10} A 10 10 0 0 1 ${x + w} ${y + 10} V ${y + headerH} H ${x} V ${y + 10} A 10 10 0 0 1 ${x + 10} ${y} Z`}
                        className="st-vpc-header-bg"
                      />
                      <line x1={x} y1={y + headerH} x2={x + w} y2={y + headerH} className="st-vpc-header-sep" />
                      {!isUnassigned && (
                        <>
                          <rect x={x + 12} y={y + 7} width={34} height={18} rx={4} className="st-vpc-pill" />
                          <text x={x + 29} y={y + 19.5} textAnchor="middle" className="st-vpc-pill-text">
                            VPC
                          </text>
                        </>
                      )}
                      <text x={isUnassigned ? x + 14 : x + 54} y={y + 20} className="st-vpc-title">
                        {shortText(vpc.name, 22)}
                      </text>
                      <text x={x + w - 14} y={y + 20} textAnchor="end" className="st-vpc-meta">
                        {headerSummary}
                      </text>
                    </g>
                    {vpc.groupIds.length === 0 && vpc.serverIds.length === 0 && (
                      <text
                        x={x + w / 2}
                        y={y + headerH + 28}
                        textAnchor="middle"
                        className="st-node-sub"
                      >
                        当前筛选下该 VPC 暂无关联安全组或云主机
                      </text>
                    )}
                  </g>
                );
              })}

              {/* 左列暂无来源节点时的占位说明，避免视觉上看似缺列 */}
              {graph.sources.length === 0 && (
                <g transform={`translate(${layout.srcX}, ${Math.max(40, Math.floor((layout.svgHeight - 76) / 2))})`}>
                  <rect width={layout.colWidth} height={72} rx={7} className="st-placeholder-card" />
                  <text x={layout.colWidth / 2} y={28} textAnchor="middle" className="st-node-title">
                    {loadingProgress
                      ? `拉取规则中 (${loadingProgress.done}/${loadingProgress.total})`
                      : supportsLiveRules
                        ? "暂无匹配的入方向规则"
                        : "暂未拉取云端规则"}
                  </text>
                  <text x={layout.colWidth / 2} y={48} textAnchor="middle" className="st-node-sub">
                    {loadingProgress
                      ? "完成后自动汇总公网/白名单入口"
                      : "可切换上方过滤或点击刷新规则"}
                  </text>
                </g>
              )}

              {/* 来源 -> 安全组 连线 */}
              {graph.sourceToGroupEdges.map((edge, idx) => {
                const fromPos = layout.srcPos.get(edge.from);
                const toPos = layout.grpPos.get(edge.to);
                if (!fromPos || !toPos) return null;
                const x1 = layout.srcX + layout.colWidth;
                const y1 = fromPos.cy;
                const x2 = layout.grpX;
                const y2 = toPos.cy;
                const d = cubicPath(x1, y1, x2, y2);
                const pathId = `st-edge-s2g-${idx}`;
                const dim = Boolean(highlight && !highlight.edges.has(edge.id));
                const isAllow = edge.policy === "accept";
                return (
                  <g
                    key={edge.id}
                    className={`st-edge ${isAllow ? "is-allow" : "is-deny"}${dim ? " is-dim" : ""}`}
                  >
                    <path
                      id={pathId}
                      d={d}
                      className="st-edge-path"
                      markerEnd={isAllow ? "url(#st-arw-allow)" : "url(#st-arw-deny)"}
                    />
                    {!paused && !dim && isAllow && (
                      <circle r={3.8} className="st-pkt is-allow">
                        <animateMotion dur="3.2s" repeatCount="indefinite" begin={`${(idx % 5) * -0.6}s`}>
                          <mpath href={`#${pathId}`} />
                        </animateMotion>
                      </circle>
                    )}
                  </g>
                );
              })}

              {/* 安全组 -> 云主机 连线 */}
              {graph.groupToServerEdges.map((edge, idx) => {
                const fromPos = layout.grpPos.get(edge.from);
                const toPos = layout.srvPos.get(edge.to);
                if (!fromPos || !toPos) return null;
                const x1 = layout.grpX + layout.colWidth;
                const y1 = fromPos.cy;
                const x2 = layout.srvX;
                const y2 = toPos.cy;
                const d = cubicPath(x1, y1, x2, y2);
                const pathId = `st-edge-g2s-${idx}`;
                const dim = Boolean(highlight && !highlight.edges.has(edge.id));
                return (
                  <g key={edge.id} className={`st-edge is-link${dim ? " is-dim" : ""}`}>
                    <path id={pathId} d={d} className="st-edge-path" markerEnd="url(#st-arw-link)" />
                    {!paused && !dim && (
                      <circle r={3.5} className="st-pkt is-link">
                        <animateMotion dur="2.8s" repeatCount="indefinite" begin={`${(idx % 4) * -0.7}s`}>
                          <mpath href={`#${pathId}`} />
                        </animateMotion>
                      </circle>
                    )}
                  </g>
                );
              })}

              {/* 左列：流量来源节点 */}
              {graph.sources.map((src) => {
                const pos = layout.srcPos.get(src.id);
                if (!pos) return null;
                const dim = Boolean(highlight && !highlight.sources.has(src.id));
                const isSelected = selected?.kind === "source" && selected.id === src.id;
                const allowSummary = src.allowPorts.length
                  ? `放行: ${shortText(src.allowPorts.join(", "), 24)}`
                  : "";
                const denySummary = src.denyPorts.length
                  ? `拒绝: ${shortText(src.denyPorts.join(", "), 24)}`
                  : "";
                return (
                  <g
                    key={src.id}
                    className={`st-node st-node-source is-${src.kind}${dim ? " is-dim" : ""}${isSelected ? " is-selected" : ""}`}
                    transform={`translate(${layout.srcX}, ${pos.y})`}
                    role="button"
                    tabIndex={0}
                    aria-label={`流量入口 ${src.label}`}
                    onClick={() => toggleSelect({ kind: "source", id: src.id })}
                    onContextMenu={(e) => openNodeMenu(e, { kind: "source", id: src.id })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        toggleSelect({ kind: "source", id: src.id });
                      }
                    }}
                  >
                    <rect width={layout.colWidth} height={pos.h} rx={6} className="st-card" />
                    <text x={10} y={17} className="st-node-title">
                      {shortText(src.label, 14)}
                    </text>
                    <text x={layout.colWidth - 8} y={16} textAnchor="end" className="st-node-badge">
                      {sourceKindLabel(src.kind)}
                    </text>
                    <text x={10} y={32} className="st-node-sub">
                      {shortText(src.subtitle, 22)}
                    </text>
                    <text x={10} y={46} className={allowSummary ? "st-node-allow" : "st-node-deny"}>
                      {shortText(allowSummary || denySummary || `命中 ${src.ruleCount} 条规则`, 22)}
                    </text>
                  </g>
                );
              })}

              {/* 中列：安全组节点 */}
              {graph.groups.map((grp) => {
                const pos = layout.grpPos.get(grp.id);
                if (!pos) return null;
                const dim = Boolean(highlight && !highlight.groups.has(grp.id));
                const isSelected = selected?.kind === "group" && selected.id === grp.id;
                const statusText = grp.ruleError
                  ? `读取失败`
                  : !grp.rulesLoaded && supportsLiveRules
                    ? "正在拉取规则…"
                    : `允许 ${grp.allowCount} · 拒绝 ${grp.denyCount} · ${grp.serverIds.length} 台主机`;
                return (
                  <g
                    key={grp.id}
                    className={`st-node st-node-group${dim ? " is-dim" : ""}${isSelected ? " is-selected" : ""}`}
                    transform={`translate(${layout.grpX}, ${pos.y})`}
                    role="button"
                    tabIndex={0}
                    aria-label={`安全组 ${grp.name}`}
                    onClick={() => toggleSelect({ kind: "group", id: grp.id })}
                    onContextMenu={(e) => openNodeMenu(e, { kind: "group", id: grp.id })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        toggleSelect({ kind: "group", id: grp.id });
                      }
                    }}
                  >
                    <rect width={layout.colWidth} height={pos.h} rx={6} className="st-card" />
                    <text x={10} y={17} className="st-node-title">
                      {shortText(grp.name, 19)}
                    </text>
                    <text x={10} y={31} className="st-node-sub">
                      {shortText(grp.description || grp.id, 22)}
                    </text>
                    <text x={10} y={45} className={grp.ruleError ? "st-node-deny" : "st-node-meta"}>
                      {statusText}
                    </text>
                  </g>
                );
              })}

              {/* 右列：云服务器节点 */}
              {graph.servers.map((srv) => {
                const pos = layout.srvPos.get(srv.id);
                if (!pos) return null;
                const dim = Boolean(highlight && !highlight.servers.has(srv.id));
                const isSelected = selected?.kind === "server" && selected.id === srv.id;
                const isRunning = srv.status === "Running";
                return (
                  <g
                    key={srv.id}
                    className={`st-node st-node-server${dim ? " is-dim" : ""}${isSelected ? " is-selected" : ""}`}
                    transform={`translate(${layout.srvX}, ${pos.y})`}
                    role="button"
                    tabIndex={0}
                    aria-label={`云服务器 ${srv.name}`}
                    onClick={() => toggleSelect({ kind: "server", id: srv.id })}
                    onContextMenu={(e) => openNodeMenu(e, { kind: "server", id: srv.id })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        toggleSelect({ kind: "server", id: srv.id });
                      }
                    }}
                  >
                    <rect width={layout.colWidth} height={pos.h} rx={6} className="st-card" />
                    <circle cx={13} cy={14} r={3.5} fill={isRunning ? "#10b981" : "#94a3b8"} />
                    <text x={22} y={17} className="st-node-title">
                      {shortText(srv.name, 14)}
                    </text>
                    {srv.groupIds.length > 1 && (
                      <text x={layout.colWidth - 8} y={16} textAnchor="end" className="st-node-union-badge">
                        {srv.groupIds.length}组并集
                      </text>
                    )}
                    <text x={10} y={32} className="st-node-sub">
                      {srv.publicIp ? `公网 ${srv.publicIp}` : "无公网 IP"}
                    </text>
                    <text x={10} y={45} className="st-node-meta">
                      {srv.privateIp
                        ? `私网 ${srv.privateIp}${srv.subnetCidr ? ` · ${srv.subnetCidr}` : ""}`
                        : srv.subnetCidr || srv.regionName}
                    </text>
                  </g>
                );
              })}
            </svg>
          )}
          </div>
          {selected && selectedDetail && (
            <aside
              className="security-topo-popover"
              aria-label={`${selectedDetail.title} 详细说明`}
            >
              <div className="security-topo-popover-head">
                <div className="security-topo-popover-title-wrap">
                  <span className="security-topo-popover-kind">{selectedDetail.kindLabel}</span>
                  <strong title={selectedDetail.title}>{selectedDetail.title}</strong>
                  {selectedDetail.subtitle && (
                    <span className="security-topo-popover-sub" title={selectedDetail.subtitle}>
                      {selectedDetail.subtitle}
                    </span>
                  )}
                </div>
                <div className="security-topo-popover-actions">
                  <button
                    type="button"
                    className="security-topo-popover-btn"
                    title="在独立弹层中查看完整详情"
                    onClick={() => setDetailNode(selected)}
                  >
                    <ExternalLink size={12} aria-hidden="true" />
                    详情
                  </button>
                  <button
                    type="button"
                    className="security-topo-popover-close"
                    aria-label="关闭右侧详细说明"
                    title="关闭悬浮说明"
                    onClick={() => setSelected(null)}
                  >
                    <X size={13} aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="security-topo-popover-stats">
                <span className="is-allow">允许 {selectedDetail.allowCount}</span>
                <span className="is-deny">拒绝 {selectedDetail.denyCount}</span>
                {selectedDetail.relatedItems.length > 0 && (
                  <span>
                    {selectedDetail.relatedLabel} {selectedDetail.relatedItems.length}
                  </span>
                )}
              </div>

              <div className="security-topo-popover-list">
                {selectedDetail.subnets.length > 0 && (
                  <div className="security-topo-popover-subnets">
                    <span className="security-topo-popover-section-label">
                      下属子网（{selectedDetail.subnets.length}）
                    </span>
                    {selectedDetail.subnets.map((sub) => (
                      <div key={sub.id} className="security-topo-popover-subnet">
                        <strong>{sub.name}</strong>
                        <code>{sub.cidr || sub.id}</code>
                        {(sub.gatewayIp || sub.availableIpCount !== null) && (
                          <small>
                            {[
                              sub.gatewayIp ? `网关 ${sub.gatewayIp}` : "",
                              sub.availableIpCount !== null ? `可用 IP ${sub.availableIpCount}` : "",
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </small>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                {selectedDetail.rules.length === 0 ? (
                  <div className="security-topo-popover-empty">
                    当前筛选条件下暂无命中规则
                  </div>
                ) : (
                  selectedDetail.rules.map((rule) => (
                    <div key={rule.key} className="security-topo-popover-rule">
                      <div className="security-topo-popover-rule-top">
                        <span className={`security-policy ${rule.policy === "accept" ? "allow" : "deny"}`}>
                          {rule.policy === "accept" ? (
                            <><ShieldCheck size={11} aria-hidden="true" /> 允许</>
                          ) : (
                            <><ShieldAlert size={11} aria-hidden="true" /> 拒绝</>
                          )}
                        </span>
                        <code>
                          {rule.protocol} {rule.ports}
                        </code>
                        <span className="security-topo-popover-prio">优先级 {rule.priority}</span>
                      </div>
                      <div className="security-topo-popover-rule-meta">
                        <span className="security-topo-popover-source">{rule.source}</span>
                        {rule.description && (
                          <span className="security-topo-popover-desc" title={rule.description}>
                            {rule.description}
                          </span>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>

              <div className="security-topo-popover-foot">
                右键节点可打开菜单 · 查看完整详情弹层
              </div>
            </aside>
          )}
          {contextMenu && (
            <div
              className="security-topo-context-menu"
              role="menu"
              style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
              onPointerDown={(event) => event.stopPropagation()}
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setDetailNode(contextMenu.node);
                  setContextMenu(null);
                }}
              >
                <Eye size={13} aria-hidden="true" />
                查看详情
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  toggleSelect(contextMenu.node);
                }}
              >
                <Layers size={13} aria-hidden="true" />
                {selected?.kind === contextMenu.node.kind && selected.id === contextMenu.node.id
                  ? "取消高亮选中"
                  : "高亮并右侧预览"}
              </button>
            </div>
          )}
          <div
            className="security-topo-canvas-resizer"
            role="separator"
            aria-orientation="horizontal"
            aria-label="上下拖动调整拓扑图画布高度，双击恢复自适应"
            title="上下拖动调整画布高度（双击恢复自适应）"
            onPointerDown={startCanvasResize}
            onDoubleClick={() => setCanvasHeight(null)}
          >
            <span className="security-topo-canvas-resizer-grip" aria-hidden="true" />
          </div>
        </div>

        <section className={`security-topo-rules${rulesExpanded ? " is-expanded" : ""}`}>
          <div className="security-topo-rules-head">
            <button
              type="button"
              className="security-topo-rules-toggle"
              aria-expanded={rulesExpanded}
              aria-controls="security-topo-rules-panel"
              onClick={() => setRulesExpanded((value) => !value)}
            >
              {rulesExpanded ? (
                <ChevronDown size={14} aria-hidden="true" />
              ) : (
                <ChevronRight size={14} aria-hidden="true" />
              )}
              <Layers size={14} aria-hidden="true" />
              <strong>{focusTitle}</strong>
              <span>（共 {focusedRules.length} 条去重后规则）</span>
              <em>{rulesExpanded ? "收起" : "展开查看"}</em>
            </button>
            {selected && (
              <button
                type="button"
                className="security-text-button"
                onClick={() => setSelected(null)}
              >
                <X size={12} aria-hidden="true" />
                清除节点筛选
              </button>
            )}
          </div>
          {rulesExpanded && (
            <div id="security-topo-rules-panel" className="security-topo-rules-body">
              {focusedRules.length === 0 ? (
                <div className="security-topo-rules-empty">
                  {loadingProgress
                    ? "正在从云端拉取安全组规则，稍后自动聚合显示并集结果…"
                    : "当前筛选条件下暂无匹配的入方向规则（出方向默认放行）。"}
                </div>
              ) : (
                <div className="security-topo-rules-table-wrap">
                  <table className="security-topo-rules-table">
                    <thead>
                      <tr>
                        <th>策略</th>
                        <th>协议 / 端口</th>
                        <th>流量入口（源地址）</th>
                        <th>优先级</th>
                        <th>来源安全组（并集）</th>
                        <th>备注</th>
                      </tr>
                    </thead>
                    <tbody>
                      {focusedRules.map((rule) => (
                        <tr key={rule.key}>
                          <td>
                            <span className={`security-policy ${rule.policy === "accept" ? "allow" : "deny"}`}>
                              {rule.policy === "accept" ? (
                                <><ShieldCheck size={12} aria-hidden="true" /> 允许</>
                              ) : (
                                <><ShieldAlert size={12} aria-hidden="true" /> 拒绝</>
                              )}
                            </span>
                          </td>
                          <td>
                            <code>
                              {rule.protocol} {rule.ports}
                            </code>
                          </td>
                          <td>
                            <span className={`st-src-pill is-${rule.sourceKind}`}>
                              {rule.sourceKind === "internet" ? (
                                <Globe size={11} aria-hidden="true" />
                              ) : rule.sourceKind === "group" ? (
                                <Shield size={11} aria-hidden="true" />
                              ) : (
                                <Server size={11} aria-hidden="true" />
                              )}
                              {rule.source}
                            </span>
                          </td>
                          <td>{rule.priority}</td>
                          <td>
                            <div className="st-group-tags">
                              {rule.groupNames.map((name, index) => (
                                <span key={`${rule.key}-${index}`} className="st-group-tag">
                                  {name}
                                </span>
                              ))}
                            </div>
                          </td>
                          <td className="st-rule-desc" title={rule.description}>
                            {rule.description || "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </section>
      </div>
      {detailNode && modalDetail && (
        <SharedDialog
          size="large"
          sizeStorageKey="security-topology-node-detail"
          title={`节点详情 · ${modalDetail.title}`}
          eyebrow={`${modalDetail.kindLabel} · ${account.account_name}`}
          className="security-topology-detail-dialog"
          onClose={() => setDetailNode(null)}
          footer={
            <>
              <span className="security-manager-total">
                共 {modalDetail.rules.length} 条命中规则（允许 {modalDetail.allowCount} · 拒绝{" "}
                {modalDetail.denyCount}）
              </span>
              <button type="button" className="secondary" onClick={() => setDetailNode(null)}>
                关闭
              </button>
            </>
          }
        >
          <div className="security-topo-detail-body">
            <div className="security-topo-detail-summary">
              <div>
                <span className="security-topo-detail-label">节点类型</span>
                <strong>{modalDetail.kindLabel}</strong>
              </div>
              <div>
                <span className="security-topo-detail-label">节点标识 / 地址</span>
                <strong>{modalDetail.subtitle || modalDetail.title}</strong>
              </div>
              <div>
                <span className="security-topo-detail-label">策略汇总</span>
                <strong>
                  允许 {modalDetail.allowCount} 条 · 拒绝 {modalDetail.denyCount} 条
                </strong>
              </div>
              {modalDetail.relatedItems.length > 0 && (
                <div>
                  <span className="security-topo-detail-label">{modalDetail.relatedLabel}</span>
                  <div className="st-group-tags">
                    {modalDetail.relatedItems.map((item) => (
                      <span key={item} className="st-group-tag">
                        {item}
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {modalDetail.subnets.length > 0 && (
                <div style={{ gridColumn: "1 / -1" }}>
                  <span className="security-topo-detail-label">
                    VPC 子网清单（{modalDetail.subnets.length}）
                  </span>
                  <div className="st-group-tags">
                    {modalDetail.subnets.map((sub) => (
                      <span key={sub.id} className="st-group-tag">
                        {sub.name} ({sub.cidr || sub.id})
                        {sub.availableIpCount !== null ? ` · 可用 ${sub.availableIpCount}` : ""}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {modalDetail.rules.length === 0 ? (
              <div className="security-topo-rules-empty">
                当前筛选条件下暂无匹配的入方向规则（出方向默认放行）。
              </div>
            ) : (
              <div className="security-topo-rules-table-wrap">
                <table className="security-topo-rules-table">
                  <thead>
                    <tr>
                      <th>策略</th>
                      <th>协议 / 端口</th>
                      <th>流量入口（源地址）</th>
                      <th>优先级</th>
                      <th>来源安全组（并集）</th>
                      <th>备注</th>
                    </tr>
                  </thead>
                  <tbody>
                    {modalDetail.rules.map((rule) => (
                      <tr key={rule.key}>
                        <td>
                          <span className={`security-policy ${rule.policy === "accept" ? "allow" : "deny"}`}>
                            {rule.policy === "accept" ? (
                              <><ShieldCheck size={12} aria-hidden="true" /> 允许</>
                            ) : (
                              <><ShieldAlert size={12} aria-hidden="true" /> 拒绝</>
                            )}
                          </span>
                        </td>
                        <td>
                          <code>
                            {rule.protocol} {rule.ports}
                          </code>
                        </td>
                        <td>
                          <span className={`st-src-pill is-${rule.sourceKind}`}>
                            {rule.sourceKind === "internet" ? (
                              <Globe size={11} aria-hidden="true" />
                            ) : rule.sourceKind === "group" ? (
                              <Shield size={11} aria-hidden="true" />
                            ) : (
                              <Server size={11} aria-hidden="true" />
                            )}
                            {rule.source}
                          </span>
                        </td>
                        <td>{rule.priority}</td>
                        <td>
                          <div className="st-group-tags">
                            {rule.groupNames.map((name, index) => (
                              <span key={`${rule.key}-${index}`} className="st-group-tag">
                                {name}
                              </span>
                            ))}
                          </div>
                        </td>
                        <td>{rule.description || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </SharedDialog>
      )}
    </SharedDialog>
  );
}
