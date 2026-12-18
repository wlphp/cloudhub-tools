import crypto from "node:crypto";
import { writeApiLog } from "../core/database.mjs";
import { decryptSecret } from "../core/crypto.mjs";
import { getAccountSecretRecord } from "../repositories/accounts.mjs";

function arrayAt(value, path) {
  let current = value;
  for (const key of path) current = current?.[key];
  return Array.isArray(current) ? current : [];
}

function hmac(key, value) { return crypto.createHmac("sha256", key).update(value).digest(); }

export function total(data) {
  const value = data?.totalCount ?? data?.total ?? data?.totalNum ?? data?.totalSize ?? data?.pageInfo?.total ?? data?.page?.total;
  const result = Number(value);
  return Number.isFinite(result) && result >= 0 ? result : null;
}

export async function pages(fetchPage, path, pageSize) {
  const items = [];
  for (let page = 1; page <= 100; page += 1) {
    const data = await fetchPage(page);
    const pageItems = arrayAt(data, path);
    items.push(...pageItems);
    const count = pageItems.length;
    const pageTotal = total(data);
    if (!count || count < pageSize || (pageTotal !== null && items.length >= pageTotal)) return items;
  }
  throw new Error("分页超过 100 页，已停止读取");
}

export async function request(accountId, endpoint, method, requestPath, payload = null, query = {}, extraHeaders = {}) {
  const row = getAccountSecretRecord(accountId);
  if (!row) throw new Error("云账号不存在");
  if (!row.enabled) throw new Error("云账号已停用");
  if (row.cloud_type !== "ctyun") throw new Error("当前账号不是天翼云账号");
  const params = new URLSearchParams(Object.entries(query).filter(([, value]) => value !== undefined && value !== null).sort(([left], [right]) => left.localeCompare(right)));
  const queryText = params.toString();
  const body = payload == null ? "" : JSON.stringify(payload);
  const eopDate = new Date().toISOString().replace(/[-:]|\.\d{3}/g, "");
  const requestId = crypto.randomUUID();
  const payloadHash = crypto.createHash("sha256").update(body).digest("hex");
  const stringToSign = `ctyun-eop-request-id:${requestId}\neop-date:${eopDate}\n\n${queryText}\n${payloadHash}`;
  const secret = decryptSecret(row.secret_ciphertext);
  const dateKey = hmac(secret, eopDate);
  const akKey = hmac(dateKey, row.access_key_id);
  const signingKey = hmac(akKey, eopDate.slice(0, 8));
  const signature = hmac(signingKey, stringToSign).toString("base64");
  const authorization = `${row.access_key_id} Headers=ctyun-eop-request-id;eop-date Signature=${signature}`;
  const url = `https://${endpoint}${requestPath}${queryText ? `?${queryText}` : ""}`;
  const response = await fetch(url, { method, headers: { "ctyun-eop-request-id": requestId, "Eop-date": eopDate, "Eop-Authorization": authorization, ...extraHeaders, ...(payload == null ? {} : { "Content-Type": "application/json" }) }, ...(payload == null ? {} : { body }) });
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { message: text || `天翼云 ${response.status}` }; }
  const code = String(data?.code ?? data?.statusCode ?? "");
  const codeOk = !code || ["0", "200", "800", "success", "core.ok"].includes(code.toLowerCase());
  if (!response.ok || !codeOk) {
    const message = data?.message || data?.msg || data?.error?.message || code || `天翼云 ${response.status}`;
    writeApiLog(accountId, endpoint, requestPath, payload ?? query, data, "失败", message);
    throw new Error(message);
  }
  writeApiLog(accountId, endpoint, requestPath, payload ?? query, data, "成功");
  return data?.returnObj || data?.result || data;
}

function instance(item, region) {
  const publicIp = item.FloatingIP || item.floatingIP || item.PublicIP || item.publicIP || "";
  const privateIp = item.PrivateIP || item.privateIP || item.FixedIP || item.fixedIP || "";
  const cpu = item.flavor?.flavorCPU ?? item.cpu ?? item.Cpu;
  const memory = item.flavor?.flavorRAM ?? item.memory ?? item.Memory;
  const osName = item.image?.imageName || item.osName || item.OSName || item.osType || "";
  const flavorName = item.InstanceType || item.instanceType || item.FlavorName || item.flavorName || item.flavor?.flavorName || "";
  const vpcName = Array.isArray(item.addresses)
    ? item.addresses.map((addr) => String(addr?.vpcName || "").trim()).find(Boolean) || ""
    : "";
  const subnetId = (Array.isArray(item.subnetIDList) && String(item.subnetIDList[0] || "").trim())
    || (Array.isArray(item.networkCardList) && String(item.networkCardList[0]?.subnetID || "").trim())
    || "";
  return {
    ...item,
    InstanceId: item.InstanceID || item.instanceID || item.ResourceID || item.resourceID || "",
    InstanceName: item.DisplayName || item.displayName || item.InstanceName || item.instanceName || item.InstanceID || item.instanceID || "",
    InstanceStatus: item.InstanceStatus || item.instanceStatus || item.State || item.state || "",
    Status: item.InstanceStatus || item.instanceStatus || item.State || item.state || "",
    PublicIpAddress: publicIp,
    PrivateIpAddress: privateIp,
    VpcId: item.VpcID || item.vpcID || item.VpcId || "",
    ...(vpcName ? { VpcName: vpcName } : {}),
    ...(subnetId ? { SubnetId: subnetId } : {}),
    InstanceType: flavorName,
    ...(cpu !== undefined ? { Cpu: cpu } : {}),
    ...(memory !== undefined ? { Memory: memory } : {}),
    OSName: osName,
    CreationTime: item.CreationTime || item.createdTime || "",
    ExpiredTime: item.ExpiredTime ?? item.expiredTime ?? null,
    ...(item.onDemand ? { PaymentTiming: "Postpaid" } : {}),
    _region_id: region,
  };
}
function domain(item, region) { return { ...item, DomainName: item.name || item.ZoneName || item.zoneName || item.zoneID || "", DomainStatus: "私有 DNS", ZoneId: item.zoneID || item.ZoneID || "", RecordCount: Number(item.recordCount || 0), RegistrationDate: item.createdAt || item.CreatedAt || "", ExpirationDate: "", _region_id: region, _ctyun_private_zone: true }; }
function rds(item, region) { const running = Number(item.prodRunningStatus) === 0 || String(item.prodRunningStatus || "").toLowerCase() === "running"; return { ...item, DBInstanceId: item.outerProdInstId || item.prodInstId || "", DBInstanceDescription: item.prodInstName || item.outerProdInstId || "", DBInstanceStatus: running ? "Running" : String(item.prodRunningStatus ?? item.alive ?? "Unknown"), DBInstanceType: item.prodType || "", DBInstanceClass: item.machineSpec || item.resources || "", DBInstanceStorage: Number(item.diskSize || 0), ConnectionString: item.vip || "", Port: item.writePort || "", Engine: item.prodDbEngine || "MySQL", EngineVersion: item.newMysqlVersion || item.dbMysqlVersion || "", CreateTime: item.createTime || "", ExpireTime: item.expireTime || "", _region_id: region }; }
function redis(item, region) { const status = Number(item.status) === 0 || String(item.statusName || "").toLowerCase() === "normal" ? "Normal" : String(item.statusName || item.status || "Unknown"); return { ...item, InstanceId: item.prodInstId || item.user || "", InstanceName: item.instanceName || item.prodInstId || "", InstanceStatus: status, InstanceType: item.archTypeName || item.archType || "", InstanceClass: item.capacityInfo || item.capacity || "", Capacity: Number(item.capacity || 0) * 1024, ConnectionDomain: item.connectionAddress || item.vip || "", Port: item.vipPort || "", EngineVersion: item.engineVersionName || item.engineVersion || "", NetworkType: item.netName || "", EndTime: item.expTime || item.expiration || "", ArchitectureType: item.archTypeName || item.archType || "", _region_id: region }; }
function bucket(item, fallbackRegion) { const region = item.regionID || item.RegionID || fallbackRegion; return { ...item, Name: item.bucket || item.Bucket || "", Location: region, CreationDate: item.creationDate || item.CreationDate || "", StorageClass: item.storageType || item.StorageType || "STANDARD", Acl: "private", ExtranetEndpoint: "-", IntranetEndpoint: "-", _region_id: region }; }

function vpcSubnet(item) {
  const subnetId = String(item?.subnetID || item?.subnetId || item?.id || "").trim();
  const name = String(item?.name || item?.subnetName || "").trim() || subnetId;
  const cidr = String(item?.CIDR || item?.cidr || item?.cidrBlock || "").trim();
  const gateway = String(item?.gatewayIP || item?.gatewayIp || item?.gateway || "").trim();
  return {
    SubnetId: subnetId,
    Name: name,
    VpcId: String(item?.vpcID || item?.vpcId || ""),
    CidrBlock: cidr,
    GatewayIp: gateway,
    AvailableIpCount: Number.isFinite(Number(item?.availableIPCount ?? item?.availableIpCount))
      ? Number(item?.availableIPCount ?? item?.availableIpCount)
      : null,
    AvailabilityZones: Array.isArray(item?.availabilityZones) ? item.availabilityZones : [],
    RouteTableId: String(item?.routeTableID || item?.routeTableId || ""),
    NetworkAclId: String(item?.networkAclID || item?.networkAclId || ""),
    Ipv6Cidr: String(item?.ipv6CIDR || item?.ipv6Cidr || ""),
    Description: String(item?.description || ""),
    CreateAt: String(item?.createAt || item?.createdAt || ""),
  };
}

function vpcNetwork(item, region, subnetsByVpc) {
  const vpcId = String(item?.vpcID || item?.vpcId || item?.id || "").trim();
  const name = String(item?.name || item?.vpcName || "").trim() || vpcId;
  const cidr = String(item?.CIDR || item?.cidr || item?.cidrBlock || "").trim();
  const subnets = subnetsByVpc.get(vpcId) || [];
  let subnetIds = Array.isArray(item?.subnetIDs)
    ? item.subnetIDs.map((id) => String(id || "").trim()).filter(Boolean)
    : [];
  if (!subnetIds.length && subnets.length) {
    subnetIds = subnets.map((s) => s.SubnetId).filter(Boolean);
  }
  return {
    AssetId: vpcId,
    VpcId: vpcId,
    Name: name,
    Description: String(item?.description || ""),
    CidrBlock: cidr,
    CIDR: cidr,
    SecondaryCidrs: Array.isArray(item?.secondaryCIDRs) ? item.secondaryCIDRs : [],
    Ipv6Enabled: Boolean(item?.ipv6Enabled ?? item?.enableIpv6),
    Ipv6Cidrs: Array.isArray(item?.ipv6CIDRS) ? item.ipv6CIDRS : [],
    SubnetIds: subnetIds,
    Subnets: subnets,
    SubnetCount: subnets.length || subnetIds.length,
    NatGatewayIds: Array.isArray(item?.natGatewayIDs) ? item.natGatewayIDs : [],
    Status: "active",
    RegionId: region,
    _region_id: region,
  };
}

function isRegionUnavailableError(error) {
  const text = String(error?.message || error || "");
  const lower = text.toLowerCase();
  return lower.includes("clouddesktop region is not supported")
    || lower.includes("region info empty")
    || lower.includes("region not ordered")
    || text.includes("未在此资源池开通")
    || (text.includes("资源池[") && text.includes("不存在"))
    || (lower.includes("<!doctype html") && (text.includes("404") || text.includes("页面未找到")));
}

async function regions(accountId, fallback) {
  const regionNames = new Map();
  try {
    const data = await request(accountId, "ctecs-global.ctapi.ctyun.cn", "GET", "/v4/region/list-regions", null, { regionName: "" });
    const list = arrayAt(data, ["regionList"]);
    for (const item of list) {
      const id = String(item?.regionID || item?.RegionID || "").trim();
      const name = String(item?.regionName || item?.RegionName || "").trim();
      if (id && name && !regionNames.has(id)) regionNames.set(id, name);
    }
    const values = list
      .filter((item) => item?.openapiAvailable !== false)
      .map((item) => item.regionID || item.RegionID)
      .filter(Boolean);
    if (values.length) return { regionIds: [...new Set(values)], regionNames };
    return { regionIds: fallback ? [fallback] : [], regionNames };
  }
  catch { return { regionIds: fallback ? [fallback] : [], regionNames }; }
}

function withRegionName(item, region, regionNames) {
  const name = regionNames.get(region);
  return name ? { ...item, _region_name: name } : item;
}

async function enrichEcsBandwidth(accountId, items) {
  const regionsWithInstances = [...new Set(items.map((item) => item._region_id).filter(Boolean))];
  for (const region of regionsWithInstances) {
    try {
      const eips = await pages((pageNo) => request(accountId, "ctvpc-global.ctapi.ctyun.cn", "POST", "/v4/eip/new-list", { clientToken: crypto.randomUUID(), regionID: region, pageNo, pageSize: 50 }), ["eips"], 50);
      const byInstance = new Map();
      const byIp = new Map();
      for (const eip of eips) {
        const bw = Number(eip?.bandwidth);
        if (!Number.isFinite(bw)) continue;
        const assocType = String(eip?.associationType || "");
        if (eip?.associationID && (!assocType || assocType.toUpperCase() === "INSTANCE")) {
          byInstance.set(eip.associationID, Math.max(byInstance.get(eip.associationID) ?? 0, bw));
        }
        if (eip?.eipAddress) {
          byIp.set(eip.eipAddress, Math.max(byIp.get(eip.eipAddress) ?? 0, bw));
        }
      }
      for (const item of items) {
        if (item._region_id !== region) continue;
        const bw = byInstance.get(item.InstanceId) ?? byIp.get(item.PublicIpAddress);
        if (bw !== undefined) item.InternetMaxBandwidthOut = bw;
      }
    } catch {
      for (const item of items) {
        if (item._region_id === region && item.PublicIpAddress) {
          item._bandwidth_error = "公网带宽未获取，请检查 EIP 读取权限或稍后重试";
        }
      }
    }
  }
}

export async function resources(accountId, type) {
  const row = getAccountSecretRecord(accountId);
  const fallbackRegion = String(row?.region_id || "cn-huabei-9");
  const errors = [];
  const { regionIds, regionNames } = await regions(accountId, fallbackRegion);
  const items = [];
  if (type === "ecs") {
    for (const region of regionIds) { try { items.push(...(await pages((pageNo) => request(accountId, "ctecs-global.ctapi.ctyun.cn", "POST", "/v4/ecs/list-instances", { regionID: region, pageNo, pageSize: 50 }), ["results"], 50)).map((item) => withRegionName(instance(item, region), region, regionNames))); } catch (error) { if (!isRegionUnavailableError(error)) errors.push(`${region}: ${error.message}`); } }
    await enrichEcsBandwidth(accountId, items);
  }
  else if (type === "domain") for (const region of regionIds) { try { items.push(...(await pages((pageNo) => request(accountId, "ctvpc-global.ctapi.ctyun.cn", "GET", "/v4/private-zone/list", null, { regionID: region, pageNo, pageSize: 50 }), ["zones"], 50)).map((item) => withRegionName(domain(item, region), region, regionNames))); } catch (error) { if (!isRegionUnavailableError(error)) errors.push(`${region}: ${error.message}`); } }
  else if (type === "rds") for (const region of regionIds) { try { items.push(...(await pages((pageNow) => request(accountId, "rds2-global.ctapi.ctyun.cn", "POST", "/RDS2/v1/open-api/instance/instance-list", { pageNow, pageSize: 100 }, {}, { regionId: region }), ["list"], 100)).map((item) => withRegionName(rds(item, region), region, regionNames))); } catch (error) { if (!isRegionUnavailableError(error)) errors.push(`${region}: ${error.message}`); } }
  else if (type === "redis") for (const region of regionIds) { try { items.push(...(await pages((pageIndex) => request(accountId, "dcs2-global.ctapi.ctyun.cn", "GET", "/v2/instanceManageMgrServant/describeInstances", null, { pageIndex, pageSize: 100 }, { regionId: region }), ["rows"], 100)).map((item) => withRegionName(redis(item, region), region, regionNames))); } catch (error) { if (!isRegionUnavailableError(error)) errors.push(`${region}: ${error.message}`); } }
  else if (type === "oss") { try { const data = await request(accountId, "zos-global.ctapi.ctyun.cn", "GET", "/v4/oss/list-regions"); const ossList = arrayAt(data, []); const ossRegionNames = new Map(); for (const item of ossList) { const id = String(item?.regionID || item?.RegionID || "").trim(); const name = String(item?.regionName || item?.RegionName || "").trim(); if (id && name && !ossRegionNames.has(id)) ossRegionNames.set(id, name); } const ossRegions = ossList.map((item) => item.regionID || item.RegionID).filter(Boolean); for (const region of [...new Set([...ossRegions, "public"])]) { try { items.push(...(await pages((pageNo) => request(accountId, "zos-global.ctapi.ctyun.cn", "GET", "/v4/oss/list-buckets", null, { regionID: region, pageNo, pageSize: 50 }), ["bucketList"], 50)).map((item) => { const b = bucket(item, region); return withRegionName(b, b._region_id || region, ossRegionNames); })); } catch (error) { if (!isRegionUnavailableError(error)) errors.push(`${region}: ${error.message}`); } } } catch (error) { errors.push(error.message); } }
  else if (type === "network") {
    for (const region of regionIds) {
      try {
        const vpcs = await pages(
          (pageNumber) => request(accountId, "ctvpc-global.ctapi.ctyun.cn", "GET", "/v4/vpc/new-list", null, { regionID: region, pageNumber, pageSize: 50 }),
          ["vpcs"],
          50,
        );
        const subnetsByVpc = new Map();
        if (vpcs.length) {
          try {
            const subnets = await pages(
              (pageNumber) => request(accountId, "ctvpc-global.ctapi.ctyun.cn", "GET", "/v4/vpc/new-list-subnet", null, { regionID: region, pageNumber, pageSize: 50 }),
              ["subnets"],
              50,
            );
            for (const rawSubnet of subnets) {
              const normalized = vpcSubnet(rawSubnet);
              if (!normalized.VpcId) continue;
              const list = subnetsByVpc.get(normalized.VpcId) || [];
              list.push(normalized);
              subnetsByVpc.set(normalized.VpcId, list);
            }
          } catch { /* 子网读取失败时保留 VPC 主信息 */ }
        }
        for (const vpc of vpcs) {
          const normalized = vpcNetwork(vpc, region, subnetsByVpc);
          if (normalized.VpcId) items.push(withRegionName(normalized, region, regionNames));
        }
      } catch (error) {
        if (!isRegionUnavailableError(error)) errors.push(`${region}: ${error.message}`);
      }
    }
  }
  else if (type === "security_group") {
    const res = await listSecurityGroups(accountId, "", "", "");
    for (const g of res.groups || []) items.push({ ...g, _region_id: g.RegionId || "" });
  }
  else errors.push(`天翼云暂未提供 ${type} 对应的统一只读清单 API`);
  const unique = type === "oss" ? Array.from(new Map(items.map((item) => [item.Name, item])).values()) : items;
  return { resource_type: type, items: unique, errors, fetched_at: Date.now() };
}

export async function verify(accountId) {
  const row = getAccountSecretRecord(accountId);
  if (!row) throw new Error("云账号不存在");
  const { regionIds } = await regions(accountId, String(row.region_id || "cn-huabei-9"));
  if (!regionIds.length) throw new Error("未读取到可用地域，请检查 AccessKey、SecretKey 与 EOP 权限");
  return { provider: "ctyun", verified: true, region_count: regionIds.length, regions: regionIds, default_region: row.region_id || regionIds[0] };
}

function validateCtyunTarget(regionId, resourceId) {
  if (!String(regionId || "").trim() || !String(resourceId || "").trim()) throw new Error("缺少服务器地域或实例 ID");
  if (/[\0-\x1f/\\?#]/.test(String(regionId)) || /[\0-\x1f/\\?#]/.test(String(resourceId))) throw new Error("天翼云地域或实例 ID 参数无效");
}

export async function instanceAction(accountId, regionId, instanceId, action, forceStop = false) {
  validateCtyunTarget(regionId, instanceId);
  if (action === "status") {
    const data = await request(accountId, "ctecs-global.ctapi.ctyun.cn", "POST", "/v4/ecs/instance-status-list", { regionID: regionId, instanceIDList: instanceId, pageNo: 1, pageSize: 10 });
    const matched = arrayAt(data, ["statusList"]).find((item) => item.instanceID === instanceId);
    return { status: matched?.instanceStatus || "Unknown" };
  }
  const map = {
    start: ["/v4/ecs/start-instance", { regionID: regionId, instanceID: instanceId }],
    stop: ["/v4/ecs/stop-instance", { regionID: regionId, instanceID: instanceId, force: Boolean(forceStop) }],
    reboot: ["/v4/ecs/reboot-instance", { regionID: regionId, instanceID: instanceId, force: Boolean(forceStop) }],
  };
  const entry = map[action];
  if (!entry) throw new Error("不支持的天翼云主机操作");
  return request(accountId, "ctecs-global.ctapi.ctyun.cn", "POST", entry[0], entry[1]);
}

export async function renameInstance(accountId, regionId, instanceId, instanceName) {
  validateCtyunTarget(regionId, instanceId);
  const name = String(instanceName || "").trim();
  if (name.length < 2 || name.length > 63 || /[\0-\x1f]/.test(name)) throw new Error("天翼云主机显示名称长度需为 2 到 63 个字符");
  const data = await request(accountId, "ctecs-global.ctapi.ctyun.cn", "POST", "/v4/ecs/update-instance", { regionID: regionId, instanceID: instanceId, displayName: name });
  return String(data?.instanceID || instanceId);
}

export async function instanceDisks(accountId, regionId, instanceId) {
  validateCtyunTarget(regionId, instanceId);
  const volumes = await pages((pageNo) => request(accountId, "ctecs-global.ctapi.ctyun.cn", "POST", "/v4/ecs/volume/list", { regionID: regionId, instanceID: instanceId, pageNo, pageSize: 50 }), ["results"], 50);
  return volumes.map((disk) => ({
    DiskId: disk.diskID || "",
    DiskName: disk.diskName || (disk.isSystemVolume ? "系统盘" : disk.diskID || ""),
    Category: disk.diskDataType || disk.diskType || "",
    Size: disk.diskSize ?? 0,
    Status: disk.diskType || (disk.isSystemVolume ? "系统盘" : "数据盘"),
  }));
}

function ctyunProtocol(protocol) {
  const value = String(protocol || "").trim().toLowerCase();
  if (value === "tcp") return "TCP";
  if (value === "udp") return "UDP";
  if (value === "icmp") return "ICMP";
  if (value === "all" || value === "any") return "ANY";
  throw new Error("天翼云安全组仅支持 TCP、UDP、ICMP 或 ALL(ANY) 协议");
}

function ctyunRange(protocol, ports) {
  const raw = String(ports || "").trim().toLowerCase();
  if (protocol === "ICMP" || protocol === "ANY") {
    if (!raw || ["-1/-1", "all", "any", "1/65535", "1-65535"].includes(raw)) return undefined;
    throw new Error("ICMP 与 ALL 协议不按端口控制，请使用 -1/-1");
  }
  const normalized = raw.replace("-", "/");
  if (!normalized || ["-1/-1", "all", "any"].includes(normalized)) return "1-65535";
  const parts = normalized.split("/");
  if (parts.length !== 2) throw new Error("端口范围格式无效，请使用 80/80 或 8000/9000");
  const start = Number(parts[0]);
  const end = Number(parts[1]);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end > 65535) throw new Error("端口范围必须在 1 到 65535 之间");
  return `${start}-${end}`;
}

function ctyunSource(source) {
  const value = String(source || "").trim();
  if (value.startsWith("sg-")) return { remoteType: 1, key: "remoteSecurityGroupID", value, ethertype: "IPv4" };
  if (value.startsWith("pl-")) return { remoteType: 2, key: "prefixListID", value, ethertype: "IPv4" };
  if (!value.includes("/")) throw new Error("来源地址必须是有效 CIDR（如 0.0.0.0/0）");
  return { remoteType: 0, key: "destCidrIp", value, ethertype: value.includes(":") ? "IPv6" : "IPv4" };
}

function ctyunDescription(description) {
  const desc = String(description || "").trim();
  if (desc.length > 128 || /[\0-\x1f]/.test(desc)) throw new Error("安全组规则描述长度不能超过 128 个字符");
  if (/^https?:/i.test(desc)) throw new Error("天翼云安全组规则描述不能以 http: 或 https: 开头");
  return desc;
}

function normalizeCtyunRule(rule) {
  const protoRaw = String(rule.protocol || "ANY");
  const ipProtocol = protoRaw.toUpperCase() === "ANY" ? "all" : protoRaw.toLowerCase();
  const rangeRaw = String(rule.range || "").trim();
  const portRange = ipProtocol === "icmp" || ipProtocol === "all" || !rangeRaw || rangeRaw.toLowerCase() === "any"
    ? "-1/-1"
    : rangeRaw.includes("-") ? rangeRaw.replace("-", "/") : `${rangeRaw}/${rangeRaw}`;
  const remoteSg = String(rule.remoteSecurityGroupID || "").trim();
  const prefixList = String(rule.prefixListID || "").trim();
  const cidr = remoteSg || prefixList ? "" : String(rule.destCidrIp || "").trim();
  return {
    SecurityGroupRuleId: rule.id || "",
    Direction: rule.direction || "ingress",
    IpProtocol: ipProtocol,
    PortRange: portRange,
    SourceCidrIp: cidr,
    SourceGroupId: remoteSg,
    SourcePrefixListId: prefixList,
    Policy: String(rule.action || "accept").toLowerCase(),
    Priority: Number(rule.priority ?? 1),
    Description: rule.description || "",
    Ethertype: rule.ethertype || "IPv4",
    UpdateTime: rule.createTime || "",
  };
}

function buildCtyunIngressSpec(ipProtocol, portRange, sourceCidrIp, description, policy, priority) {
  const protocol = ctyunProtocol(ipProtocol);
  const range = ctyunRange(protocol, portRange);
  const src = ctyunSource(sourceCidrIp);
  const desc = ctyunDescription(description);
  const action = String(policy || "accept").trim().toLowerCase() === "drop" ? "drop" : "accept";
  const clampedPriority = Math.max(1, Math.min(100, Number(priority || 100)));
  return {
    action,
    priority: clampedPriority,
    protocol,
    range: range || null,
    remoteType: src.remoteType,
    key: src.key,
    value: src.value,
    ethertype: src.ethertype,
    description: desc,
  };
}

function ctyunSpecFromRawRule(rule) {
  const protocol = ctyunProtocol(rule.protocol || "ANY");
  const rangeRaw = String(rule.range || "").trim();
  const portRange = protocol === "ICMP" || protocol === "ANY" || !rangeRaw || rangeRaw.toLowerCase() === "any"
    ? "-1/-1"
    : rangeRaw.includes("-") ? rangeRaw.replace("-", "/") : `${rangeRaw}/${rangeRaw}`;
  const range = ctyunRange(protocol, portRange);
  const remoteSg = String(rule.remoteSecurityGroupID || "").trim();
  const prefixList = String(rule.prefixListID || "").trim();
  const cidr = String(rule.destCidrIp || "").trim();
  let remoteType = 0;
  let key = "destCidrIp";
  let value = cidr;
  let ethertype = cidr.includes(":") ? "IPv6" : "IPv4";
  if (remoteSg) {
    remoteType = 1; key = "remoteSecurityGroupID"; value = remoteSg; ethertype = "IPv4";
  } else if (prefixList) {
    remoteType = 2; key = "prefixListID"; value = prefixList; ethertype = "IPv4";
  }
  if (String(rule.ethertype || "").toLowerCase() === "ipv6") ethertype = "IPv6";
  return {
    action: String(rule.action || "accept").trim().toLowerCase() === "drop" ? "drop" : "accept",
    priority: Math.max(1, Math.min(100, Number(rule.priority ?? 1))),
    protocol,
    range: range || null,
    remoteType,
    key,
    value,
    ethertype,
    description: String(rule.description || ""),
  };
}

function sameCtyunTrafficFields(a, b) {
  return a.action === b.action
    && a.priority === b.priority
    && a.protocol === b.protocol
    && (a.range || null) === (b.range || null)
    && a.remoteType === b.remoteType
    && a.value === b.value;
}

function isCtyunDuplicateError(err) {
  const msg = String(err?.message || err || "");
  return /已存在|重复|相同|exist|duplicate|conflict/i.test(msg);
}

async function createCtyunIngressRule(accountId, regionId, securityGroupId, spec) {
  const rule = {
    direction: "ingress",
    remoteType: spec.remoteType,
    action: spec.action,
    priority: spec.priority,
    protocol: spec.protocol,
    ethertype: spec.ethertype,
    description: spec.description,
    [spec.key]: spec.value,
    ...(spec.range ? { range: spec.range } : {}),
  };
  const res = await request(accountId, "ctvpc-global.ctapi.ctyun.cn", "POST", "/v4/vpc/create-security-group-ingress", {
    regionID: regionId,
    securityGroupID: securityGroupId,
    securityGroupRules: [rule],
    clientToken: crypto.randomUUID(),
  });
  return res?.sgRuleIds?.[0] || "";
}

async function queryRegionSecurityGroups(accountId, regionId, instanceId = "") {
  try {
    return await pages(
      (pageNumber) => request(accountId, "ctvpc-global.ctapi.ctyun.cn", "GET", "/v4/vpc/new-query-security-groups", null, {
        regionID: regionId,
        ...(instanceId ? { instanceID: instanceId } : {}),
        pageNumber,
        pageSize: 50,
      }),
      ["securityGroups"],
      50,
    );
  } catch {
    const res = await request(accountId, "ctvpc-global.ctapi.ctyun.cn", "GET", "/v4/vpc/query-security-groups", null, {
      regionID: regionId,
      ...(instanceId ? { instanceID: instanceId } : {}),
      pageNo: 1,
      pageSize: 50,
    });
    return Array.isArray(res) ? res : arrayAt(res, ["results"]).length ? arrayAt(res, ["results"]) : arrayAt(res, ["securityGroups"]);
  }
}

export async function listSecurityGroups(accountId, regionId, instanceId, securityGroupId) {
  const trimmedRegion = String(regionId || "").trim();
  const trimmedInstance = String(instanceId || "").trim();
  const requestedSg = String(securityGroupId || "").trim();
  if (!trimmedInstance) {
    if (requestedSg) {
      validateCtyunTarget(trimmedRegion, requestedSg);
      const attr = await request(accountId, "ctvpc-global.ctapi.ctyun.cn", "GET", "/v4/vpc/describe-security-group-attribute", null, { regionID: trimmedRegion, securityGroupID: requestedSg, direction: "ingress" });
      const rules = arrayAt(attr, ["securityGroupRuleList"])
        .filter((r) => !r.direction || String(r.direction).toLowerCase() === "ingress")
        .map(normalizeCtyunRule);
      return {
        groups: [{
          SecurityGroupId: requestedSg,
          SecurityGroupName: attr?.securityGroupName || requestedSg,
          Description: attr?.description || "",
          VpcId: attr?.vpcID || attr?.vpcId || "",
          VpcName: attr?.vpcName || "",
          RegionId: trimmedRegion,
          NicType: "intranet",
        }],
        selectedSecurityGroupId: requestedSg,
        rules,
      };
    }
    const row = getAccountSecretRecord(accountId);
    const { regionIds, regionNames } = trimmedRegion
      ? { regionIds: [trimmedRegion], regionNames: new Map() }
      : await regions(accountId, String(row?.region_id || "cn-huabei-9"));
    const allGroups = [];
    for (const reg of regionIds) {
      try {
        const list = await queryRegionSecurityGroups(accountId, reg);
        const regName = regionNames.get(reg) || "";
        for (const g of list) {
          const gid = g?.id || g?.securityGroupID || "";
          if (!gid) continue;
          allGroups.push({
            SecurityGroupId: gid,
            SecurityGroupName: g.securityGroupName || gid,
            Description: g.description || "",
            VpcId: g.vpcID || g.vpcId || "",
            VpcName: g.vpcName || "",
            RegionId: reg,
            CreateTime: g.creationTime || g.createTime || g.createdTime || "",
            ProjectId: g.projectID || "default",
            InstanceCount: Number.isFinite(Number(g.vmNum ?? g.instanceNum ?? g.instanceCount)) ? Number(g.vmNum ?? g.instanceNum ?? g.instanceCount) : null,
            NicType: "intranet",
            ...(regName ? { RegionName: regName, _region_name: regName } : {}),
          });
        }
      } catch { /* ignore unavailable region */ }
    }
    return { groups: allGroups, selectedSecurityGroupId: "", rules: [], regions: regionIds };
  }
  validateCtyunTarget(regionId, instanceId);
  const detail = await request(accountId, "ctecs-global.ctapi.ctyun.cn", "GET", "/v4/ecs/instance-details", null, { regionID: regionId, instanceID: instanceId });
  const groupIds = [...new Set([
    ...arrayAt(detail, ["secGroupList"]).map((g) => g.securityGroupID).filter(Boolean),
    ...arrayAt(detail, ["networkCardList"]).flatMap((n) => Array.isArray(n.securityGroup) ? n.securityGroup : []).filter(Boolean),
  ])];
  if (!groupIds.length) return { groups: [], selectedSecurityGroupId: "", rules: [] };
  let queried = [];
  try {
    queried = await queryRegionSecurityGroups(accountId, regionId, instanceId);
  } catch { queried = []; }
  const groups = groupIds.map((gid) => {
    const matched = queried.find((g) => (g.id || g.securityGroupID) === gid);
    const fallback = arrayAt(detail, ["secGroupList"]).find((g) => g.securityGroupID === gid);
    return {
      SecurityGroupId: gid,
      SecurityGroupName: matched?.securityGroupName || fallback?.securityGroupName || gid,
      Description: matched?.description || "",
      VpcId: matched?.vpcID || matched?.vpcId || "",
      VpcName: matched?.vpcName || "",
      NicType: "intranet",
    };
  });
  const selected = securityGroupId && groupIds.includes(securityGroupId) ? securityGroupId : groupIds[0];
  const attr = await request(accountId, "ctvpc-global.ctapi.ctyun.cn", "GET", "/v4/vpc/describe-security-group-attribute", null, { regionID: regionId, securityGroupID: selected, direction: "ingress" });
  const rules = arrayAt(attr, ["securityGroupRuleList"])
    .filter((r) => !r.direction || String(r.direction).toLowerCase() === "ingress")
    .map(normalizeCtyunRule);
  return { groups, selectedSecurityGroupId: selected, rules };
}

export async function authorizeSecurityGroupRule(accountId, regionId, securityGroupId, ipProtocol, portRange, sourceCidrIp, description, policy, priority) {
  validateCtyunTarget(regionId, securityGroupId);
  const spec = buildCtyunIngressSpec(ipProtocol, portRange, sourceCidrIp, description, policy, priority);
  return createCtyunIngressRule(accountId, regionId, securityGroupId, spec);
}

export async function modifySecurityGroupRule(accountId, regionId, securityGroupId, ruleId, ipProtocol, portRange, sourceCidrIp, description, policy, priority) {
  validateCtyunTarget(regionId, securityGroupId);
  const trimmedRuleId = String(ruleId || "").trim();
  if (!trimmedRuleId) throw new Error("缺少天翼云安全组规则 ID");
  const updated = buildCtyunIngressSpec(ipProtocol, portRange, sourceCidrIp, description, policy, priority);

  const attr = await request(accountId, "ctvpc-global.ctapi.ctyun.cn", "GET", "/v4/vpc/describe-security-group-attribute", null, { regionID: regionId, securityGroupID: securityGroupId, direction: "ingress" });
  const currentRaw = arrayAt(attr, ["securityGroupRuleList"]).find((r) => r.id === trimmedRuleId);
  if (!currentRaw) throw new Error("安全组规则不存在或已删除，请刷新后重试");
  const original = ctyunSpecFromRawRule(currentRaw);

  if (sameCtyunTrafficFields(original, updated) && original.description === updated.description) {
    return trimmedRuleId;
  }

  // 天翼云 /v4/vpc/modify-security-group-ingress 仅更新描述字段，会静默忽略 action/priority/protocol/range/source。
  if (sameCtyunTrafficFields(original, updated)) {
    await request(accountId, "ctvpc-global.ctapi.ctyun.cn", "POST", "/v4/vpc/modify-security-group-ingress", {
      regionID: regionId,
      securityGroupID: securityGroupId,
      securityGroupRuleID: trimmedRuleId,
      description: updated.description,
      clientToken: crypto.randomUUID(),
    });
    return trimmedRuleId;
  }

  try {
    const createdId = await createCtyunIngressRule(accountId, regionId, securityGroupId, updated);
    try {
      await revokeSecurityGroupRule(accountId, regionId, securityGroupId, trimmedRuleId);
    } catch (revokeErr) {
      let rollbackId = createdId;
      if (!rollbackId) {
        try {
          const latest = await request(accountId, "ctvpc-global.ctapi.ctyun.cn", "GET", "/v4/vpc/describe-security-group-attribute", null, { regionID: regionId, securityGroupID: securityGroupId, direction: "ingress" });
          const matched = arrayAt(latest, ["securityGroupRuleList"]).find((r) => {
            if (!r.id || r.id === trimmedRuleId) return false;
            const s = ctyunSpecFromRawRule(r);
            return sameCtyunTrafficFields(s, updated) && s.description === updated.description;
          });
          rollbackId = matched?.id || "";
        } catch { /* ignore */ }
      }
      if (rollbackId) {
        try { await revokeSecurityGroupRule(accountId, regionId, securityGroupId, rollbackId); } catch { /* ignore */ }
      }
      throw new Error(`删除原规则失败，请刷新列表核实规则状态（${revokeErr?.message || revokeErr}）`);
    }
    return createdId || trimmedRuleId;
  } catch (createErr) {
    if (!isCtyunDuplicateError(createErr)) throw createErr;
    await revokeSecurityGroupRule(accountId, regionId, securityGroupId, trimmedRuleId);
    try {
      const createdId = await createCtyunIngressRule(accountId, regionId, securityGroupId, updated);
      return createdId || trimmedRuleId;
    } catch (replaceErr) {
      try {
        await createCtyunIngressRule(accountId, regionId, securityGroupId, original);
      } catch {
        throw new Error(`修改未完成且原规则恢复失败，请立即在天翼云控制台核实并恢复规则（${replaceErr?.message || replaceErr}）`);
      }
      throw new Error(`修改未完成，已恢复原规则（${replaceErr?.message || replaceErr}）`);
    }
  }
}

export async function revokeSecurityGroupRule(accountId, regionId, securityGroupId, ruleId) {
  validateCtyunTarget(regionId, securityGroupId);
  if (!String(ruleId || "").trim()) throw new Error("缺少天翼云安全组规则 ID");
  await request(accountId, "ctvpc-global.ctapi.ctyun.cn", "POST", "/v4/vpc/revoke-security-group-ingress", {
    regionID: regionId,
    securityGroupID: securityGroupId,
    securityGroupRuleID: String(ruleId).trim(),
    clientToken: crypto.randomUUID(),
  });
  return String(ruleId).trim();
}
