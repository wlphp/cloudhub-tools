import crypto from "node:crypto";
import { writeApiLog } from "../core/database.mjs";
import { decryptSecret } from "../core/crypto.mjs";
import { getAccountSecretRecord } from "../repositories/accounts.mjs";
import * as financeCore from "./finance-core.mjs";

function encode(value) {
  return encodeURIComponent(String(value)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function queryText(params) {
  return Object.entries(params)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => [encode(key), encode(value)])
    .sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]))
    .map(([key, value]) => `${key}=${value}`)
    .join("&");
}

function account(accountId) {
  const row = getAccountSecretRecord(accountId);
  if (!row) throw new Error("云账号不存在");
  if (!row.enabled) throw new Error("云账号已停用");
  if (row.cloud_type !== "volcengine") throw new Error("当前账号不是火山引擎账号");
  return row;
}

function signingKey(row, service, region, date) {
  const secret = decryptSecret(row.secret_ciphertext);
  const dateKey = crypto.createHmac("sha256", secret).update(date).digest();
  const regionKey = crypto.createHmac("sha256", dateKey).update(region).digest();
  const serviceKey = crypto.createHmac("sha256", regionKey).update(service).digest();
  return crypto.createHmac("sha256", serviceKey).update("request").digest();
}

export async function request(accountId, service, version, action, params = {}, region = "cn-beijing") {
  const row = account(accountId);
  const selectedRegion = String(region || row.region_id || "cn-beijing");
  const host = "open.volcengineapi.com";
  const requestParams = { ...params, Action: action, Version: version };
  const query = queryText(requestParams);
  const dateTime = new Date().toISOString().replace(/[-:]|\.\d{3}/g, "");
  const date = dateTime.slice(0, 8);
  const canonicalHeaders = `x-date:${dateTime}\n`;
  const signedHeaders = "x-date";
  const canonicalRequest = `GET\n/\n${query}\n${canonicalHeaders}\n${signedHeaders}\n${crypto.createHash("sha256").update("").digest("hex")}`;
  const credentialScope = `${date}/${selectedRegion}/${service}/request`;
  const stringToSign = `HMAC-SHA256\n${dateTime}\n${credentialScope}\n${crypto.createHash("sha256").update(canonicalRequest).digest("hex")}`;
  const signature = crypto.createHmac("sha256", signingKey(row, service, selectedRegion, date)).update(stringToSign).digest("hex");
  const authorization = `HMAC-SHA256 Credential=${row.access_key_id}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const response = await fetch(`https://${host}/?${query}`, { headers: { "X-Date": dateTime, Authorization: authorization } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data?.ResponseMetadata?.Error || data?.Error) {
    const apiError = data?.ResponseMetadata?.Error || data?.Error || {};
    const message = apiError.Message || apiError.Code || data?.Message || `火山引擎 ${response.status}`;
    writeApiLog(accountId, host, action, requestParams, data, "失败", message);
    throw new Error(message);
  }
  writeApiLog(accountId, host, action, requestParams, data, "成功");
  return data?.Result ?? data;
}

export async function jsonRequest(accountId, service, version, action, payload = {}, region = "cn-beijing") {
  const row = account(accountId);
  const selectedRegion = String(region || row.region_id || "cn-beijing");
  const host = `${service}.volcengineapi.com`;
  const requestParams = { Action: action, Version: version };
  const query = queryText(requestParams);
  const body = JSON.stringify(payload);
  const dateTime = new Date().toISOString().replace(/[-:]|\.\d{3}/g, "");
  const date = dateTime.slice(0, 8);
  const payloadHash = crypto.createHash("sha256").update(body).digest("hex");
  const canonicalHeaders = `x-date:${dateTime}\n`;
  const signedHeaders = "x-date";
  const canonicalRequest = `POST\n/\n${query}\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
  const credentialScope = `${date}/${selectedRegion}/${service}/request`;
  const stringToSign = `HMAC-SHA256\n${dateTime}\n${credentialScope}\n${crypto.createHash("sha256").update(canonicalRequest).digest("hex")}`;
  const signature = crypto.createHmac("sha256", signingKey(row, service, selectedRegion, date)).update(stringToSign).digest("hex");
  const authorization = `HMAC-SHA256 Credential=${row.access_key_id}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const response = await fetch(`https://${host}/?${query}`, { method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json", "X-Date": dateTime, Authorization: authorization }, body });
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { Message: text || `火山引擎 ${response.status}` }; }
  if (!response.ok || data?.ResponseMetadata?.Error || data?.Error) {
    const apiError = data?.ResponseMetadata?.Error || data?.Error || {};
    const message = apiError.Message || apiError.Code || data?.Message || `火山引擎 ${response.status}`;
    writeApiLog(accountId, host, action, requestParams, data, "失败", message);
    throw new Error(message);
  }
  writeApiLog(accountId, host, action, requestParams, data, "成功");
  return data?.Result ?? data;
}

function xmlText(xml, tag) { const match = String(xml).match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "i")); return match ? match[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").trim() : ""; }
function xmlBlocks(xml, tag) { return [...String(xml).matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "gi"))].map((match) => match[1]); }

export async function tosBuckets(accountId) {
  const row = account(accountId);
  const region = String(row.region_id || "cn-beijing");
  const host = `tos-${region}.volces.com`;
  const dateTime = new Date().toISOString().replace(/[-:]|\.\d{3}/g, "");
  const date = dateTime.slice(0, 8);
  const payloadHash = crypto.createHash("sha256").update("").digest("hex");
  const canonicalHeaders = `host:${host}\nx-tos-content-sha256:${payloadHash}\nx-tos-date:${dateTime}\n`;
  const signedHeaders = "host;x-tos-content-sha256;x-tos-date";
  const canonicalRequest = `GET\n/\n\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
  const credentialScope = `${date}/${region}/tos/request`;
  const stringToSign = `TOS4-HMAC-SHA256\n${dateTime}\n${credentialScope}\n${crypto.createHash("sha256").update(canonicalRequest).digest("hex")}`;
  const signature = crypto.createHmac("sha256", signingKey(row, "tos", region, date)).update(stringToSign).digest("hex");
  const authorization = `TOS4-HMAC-SHA256 Credential=${row.access_key_id}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const response = await fetch(`https://${host}/`, { headers: { Host: host, "X-Tos-Date": dateTime, "X-Tos-Content-Sha256": payloadHash, Authorization: authorization } });
  const xml = await response.text();
  if (!response.ok) {
    const message = xmlText(xml, "Message") || xmlText(xml, "Code") || `TOS ${response.status}`;
    writeApiLog(accountId, host, "ListBuckets", {}, { body: xml }, "失败", message);
    throw new Error(message);
  }
  let buckets = [];
  try { const data = JSON.parse(xml); buckets = Array.isArray(data?.Buckets) ? data.Buckets : (data?.Buckets?.Bucket || data?.Bucket || []); }
  catch { buckets = xmlBlocks(xml, "Bucket").map((block) => ({ Name: xmlText(block, "Name"), Location: xmlText(block, "Location"), CreationDate: xmlText(block, "CreationDate") })); }
  const items = buckets.map((bucket) => { const name = bucket.Name || bucket.BucketName || ""; const location = bucket.Location || bucket.Region || region; return { Name: name, Location: location, CreationDate: bucket.CreationDate || "", StorageClass: "Standard", ExtranetEndpoint: `${name}.tos-${location}.volces.com`, Acl: "private" }; }).filter((item) => item.Name);
  writeApiLog(accountId, host, "ListBuckets", {}, { count: items.length }, "成功");
  return items;
}

function arr(data, path) {
  let value = data;
  for (const key of path) value = value?.[key];
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

const VOLC_REGION_NAMES = {
  "cn-beijing": "华北2 (北京)",
  "cn-shanghai": "华东2 (上海)",
  "cn-guangzhou": "华南1 (广州)",
  "cn-hongkong": "中国香港",
  "ap-southeast-1": "亚太东南 (柔佛)",
  "ap-southeast-3": "亚太东南 (雅加达)",
  "cn-beijing2": "华北3 (张家口)",
  "cn-shijiazhuang": "华北 (石家庄)",
};

function volcRegionName(region, localName = "") {
  const trimmed = String(localName || "").trim();
  return trimmed || VOLC_REGION_NAMES[region] || region;
}

async function discoverVolcRegions(accountId, preferredRegion) {
  const anchor = String(preferredRegion || "cn-beijing").trim() || "cn-beijing";
  const regionMap = new Map([[anchor, volcRegionName(anchor)]]);
  const errors = [];
  let nextToken = "";
  const seen = new Set();
  try {
    for (let page = 0; page < 100; page += 1) {
      const params = { MaxResults: 20 };
      if (nextToken) params.NextToken = nextToken;
      const data = await request(accountId, "ecs", "2020-04-01", "DescribeRegions", params, anchor);
      for (const item of arr(data, ["Regions"])) {
        const rid = String(item?.RegionId || "").trim();
        if (!rid) continue;
        if (rid !== anchor && (rid.endsWith("-selfdrive") || rid.endsWith("-autodriving"))) continue;
        regionMap.set(rid, volcRegionName(rid, item?.LocalName));
      }
      nextToken = String(data?.NextToken || "").trim();
      if (!nextToken || seen.has(nextToken)) break;
      seen.add(nextToken);
    }
  } catch (error) {
    errors.push(error?.message || String(error));
  }
  return { regions: [...regionMap.entries()], errors };
}

async function volcVpcPagesToken(accountId, action, field, region) {
  const items = [];
  let nextToken = "";
  const seen = new Set();
  for (let page = 0; page < 200; page += 1) {
    const params = { MaxResults: 100 };
    if (nextToken) params.NextToken = nextToken;
    const data = await request(accountId, "vpc", "2020-04-01", action, params, region);
    const list = arr(data, [field]);
    items.push(...list);
    nextToken = String(data?.NextToken || "").trim();
    if (!nextToken || seen.has(nextToken)) break;
    seen.add(nextToken);
  }
  return items;
}

async function volcVpcPages(accountId, action, field, region) {
  const items = [];
  for (let pageNumber = 1; pageNumber <= 200; pageNumber += 1) {
    let data;
    try {
      data = await request(accountId, "vpc", "2020-04-01", action, { PageNumber: pageNumber, PageSize: 100 }, region);
    } catch (error) {
      if (pageNumber === 1 && /InvalidParameter/i.test(String(error?.message || error))) {
        return volcVpcPagesToken(accountId, action, field, region);
      }
      throw error;
    }
    const list = arr(data, [field]);
    items.push(...list);
    const total = Number(data?.TotalCount);
    if (!list.length || (Number.isFinite(total) && items.length >= total) || (!Number.isFinite(total) && list.length < 100)) {
      break;
    }
  }
  return items;
}

function normalizeVolcSubnet(item) {
  const subnetId = String(item?.SubnetId || "").trim();
  const name = String(item?.SubnetName || "").trim() || subnetId;
  const cidr = String(item?.CidrBlock || "").trim();
  const zone = String(item?.ZoneId || "").trim();
  return {
    SubnetId: subnetId,
    Name: name,
    VpcId: String(item?.VpcId || "").trim(),
    CidrBlock: cidr,
    ZoneId: zone,
    AvailableIpCount: item?.AvailableIpAddressCount ?? null,
    TotalIpCount: item?.TotalIpv4Count ?? null,
    AvailabilityZones: zone ? [zone] : [],
    RouteTableId: String(item?.RouteTableId || ""),
    NetworkAclId: String(item?.NetworkAclId || ""),
    Ipv6Cidr: String(item?.Ipv6CidrBlock || ""),
    Status: String(item?.Status || ""),
    Description: String(item?.Description || ""),
    CreateAt: String(item?.CreationTime || ""),
  };
}

function normalizeVolcVpc(item, regionId, regionName, subnetsByVpc) {
  const vpcId = String(item?.VpcId || "").trim();
  const name = String(item?.VpcName || "").trim() || vpcId;
  const cidr = String(item?.CidrBlock || "").trim();
  const subnets = subnetsByVpc.get(vpcId) || [];
  let subnetIds = arr(item, ["SubnetIds"]).map((v) => String(v || "").trim()).filter(Boolean);
  if (!subnetIds.length && subnets.length) subnetIds = subnets.map((s) => s.SubnetId).filter(Boolean);
  const ipv6Cidr = String(item?.Ipv6CidrBlock || "").trim();
  return {
    AssetId: vpcId,
    VpcId: vpcId,
    Name: name,
    Description: String(item?.Description || ""),
    CidrBlock: cidr,
    CIDR: cidr,
    SecondaryCidrs: Array.isArray(item?.SecondaryCidrBlocks) ? item.SecondaryCidrBlocks : [],
    Ipv6Enabled: Boolean(ipv6Cidr),
    Ipv6Cidrs: ipv6Cidr ? [ipv6Cidr] : [],
    SubnetIds: subnetIds,
    Subnets: subnets,
    SubnetCount: subnets.length || subnetIds.length,
    NatGatewayIds: Array.isArray(item?.NatGatewayIds) ? item.NatGatewayIds : [],
    IsDefault: Boolean(item?.IsDefault),
    ProjectName: String(item?.ProjectName || "default"),
    Status: String(item?.Status || "Available"),
    RegionId: regionId,
    RegionName: regionName,
    _region_id: regionId,
    _region_name: regionName,
    CreateAt: String(item?.CreationTime || ""),
  };
}

function instance(item, region) {
  const nics = Array.isArray(item?.NetworkInterfaces) ? item.NetworkInterfaces : [];
  const primary = nics.find((nic) => nic?.Type === "primary") || nics[0] || null;
  return {
    ...item,
    InstanceId: item.InstanceId || item.InstanceID,
    InstanceName: item.InstanceName || item.InstanceId || item.InstanceID,
    InstanceStatus: item.Status || item.InstanceStatus,
    Status: item.Status || item.InstanceStatus,
    PublicIpAddress: item.EipAddress?.IpAddress || item.PublicIpAddress || item.PublicIpAddresses?.[0] || "",
    PrivateIpAddress: item.PrivateIpAddress || primary?.PrimaryIpAddress || "",
    SecurityGroupIds: item.SecurityGroupIds || primary?.SecurityGroupIds || [],
    VpcId: item.VpcId || primary?.VpcId || "",
    SubnetId: item.SubnetId || primary?.SubnetId || "",
    _region_id: region,
  };
}
function rds(item, region) { return { ...item, DBInstanceId: item.DBInstanceId || item.InstanceId || item.InstanceID, DBInstanceDescription: item.DBInstanceName || item.InstanceName || item.DBInstanceId || item.InstanceId, DBInstanceStatus: item.Status || item.DBInstanceStatus, Engine: item.Engine || "MySQL", _region_id: region }; }
function swas(item, region) { return { ...item, InstanceId: item.InstanceId || item.InstanceID, InstanceName: item.InstanceName || item.Name || item.InstanceId || item.InstanceID, InstanceStatus: item.Status || item.InstanceStatus, Status: item.Status || item.InstanceStatus, PublicIpAddress: item.PublicIpAddress || item.PublicIp || item.PublicIpAddresses?.[0] || item.EipAddress || "", _region_id: region }; }
function redis(item, region) { const instanceId = item.InstanceId || item.InstanceID || item.DBInstanceId || item.RedisInstanceId; return { ...item, KVStoreInstanceId: instanceId, InstanceId: instanceId, InstanceName: item.InstanceName || item.DBInstanceName || item.Name || instanceId, InstanceStatus: item.Status || item.InstanceStatus, DBInstanceStatus: item.Status || item.InstanceStatus, EngineVersion: item.EngineVersion || item.RedisVersion || "Redis", _region_id: region }; }
function edgeDomain(item) { const domain = item.DomainName || item.Domain || item.Name || ""; return { ...item, SiteId: item.DomainId || item.DomainID || domain, SiteName: domain, DomainName: domain, Status: item.Status || item.DomainStatus || "", AccessType: item.ServiceType || item.BusinessType || "CDN", Coverage: item.Area || item.Scope || "", PlanName: item.Plan || item.ProductType || "" }; }
function dnsZone(item) { const expiresAt = Number(item.ExpiredTime || 0); return { ...item, DomainName: item.ZoneName || "", DomainStatus: "正常", RegistrationDate: item.CreatedAt || "", ExpirationDate: expiresAt ? new Date(expiresAt < 1e12 ? expiresAt * 1000 : expiresAt).toISOString() : "", RecordCount: item.RecordCount || 0 }; }

export async function resources(accountId, type) {
  const row = account(accountId);
  const region = String(row.region_id || "cn-beijing");
  const errors = [];
  try {
    if (type === "ecs") { const data = await request(accountId, "ecs", "2020-04-01", "DescribeInstances", { PageSize: 100, PageNumber: 1 }, region); const items = arr(data, ["Instances"]).length ? arr(data, ["Instances"]) : arr(data, ["Instances", "Instance"]); return { resource_type: type, items: items.map((item) => instance(item, region)), errors, fetched_at: Date.now() }; }
    if (type === "network") {
      const { regions, errors: regErrors } = await discoverVolcRegions(accountId, region);
      errors.push(...regErrors);
      const items = [];
      const results = await Promise.allSettled(regions.map(async ([rid, rname]) => {
        const [vpcs, subnets] = await Promise.all([
          volcVpcPages(accountId, "DescribeVpcs", "Vpcs", rid),
          volcVpcPages(accountId, "DescribeSubnets", "Subnets", rid).catch(() => []),
        ]);
        const byVpc = new Map();
        for (const sub of subnets) {
          const norm = normalizeVolcSubnet(sub);
          if (!norm.VpcId) continue;
          if (!byVpc.has(norm.VpcId)) byVpc.set(norm.VpcId, []);
          byVpc.get(norm.VpcId).push(norm);
        }
        return vpcs.map((vpc) => normalizeVolcVpc(vpc, rid, rname, byVpc));
      }));
      results.forEach((res, idx) => {
        if (res.status === "fulfilled") items.push(...res.value);
        else errors.push(`${regions[idx][0]}: ${res.reason?.message || res.reason}`);
      });
      return { resource_type: type, items, errors, fetched_at: Date.now() };
    }
    if (type === "security_group") {
      const { regions, errors: regErrors } = await discoverVolcRegions(accountId, region);
      errors.push(...regErrors);
      const items = [];
      const results = await Promise.allSettled(regions.map(async ([rid, rname]) => {
        const groups = await volcVpcPages(accountId, "DescribeSecurityGroups", "SecurityGroups", rid);
        return groups.map((g) => ({
          SecurityGroupId: g.SecurityGroupId,
          SecurityGroupName: g.SecurityGroupName || g.SecurityGroupId,
          Description: g.Description || "",
          VpcId: g.VpcId || "",
          RegionId: rid,
          RegionName: rname,
          _region_id: rid,
          _region_name: rname,
          ProjectName: g.ProjectName || "default",
          CreateTime: g.CreationTime || "",
          Status: g.Status || "",
          Type: g.Type || "",
          NicType: "intranet",
        })).filter((g) => g.SecurityGroupId);
      }));
      results.forEach((res, idx) => {
        if (res.status === "fulfilled") items.push(...res.value);
        else errors.push(`${regions[idx][0]}: ${res.reason?.message || res.reason}`);
      });
      return { resource_type: type, items, errors, fetched_at: Date.now() };
    }
    if (type === "oss") return { resource_type: type, items: await tosBuckets(accountId), errors, fetched_at: Date.now() };
    if (type === "domain") { const data = await jsonRequest(accountId, "dns", "2018-08-01", "ListZones", { PageSize: 100, PageNumber: 1 }, region); return { resource_type: type, items: arr(data, ["Zones"]).map(dnsZone), errors, fetched_at: Date.now() }; }
    const definitions = { rds: ["rds_mysql", "2018-01-01", "DescribeDBInstances", rds, "DBInstances", "Items"], swas: ["lighthouse", "2020-04-01", "DescribeInstances", swas, "Instances", "InstanceSet"], redis: ["Redis", "2020-12-07", "DescribeDBInstances", redis, "DBInstances", "Items"], esa: ["cdn", "2021-03-01", "ListCdnDomains", edgeDomain, "Domains", "DomainList"] };
    const definition = definitions[type];
    if (!definition) return { resource_type: type, items: [], errors: [`火山引擎暂未接入 ${type} 资源`], fetched_at: Date.now() };
    const [service, version, action, normalize, firstKey, fallbackKey] = definition;
    const data = await request(accountId, service, version, action, { PageSize: 100, PageNumber: 1 }, region);
    const items = arr(data, [firstKey]).length ? arr(data, [firstKey]) : arr(data, [fallbackKey]);
    return { resource_type: type, items: items.map((item) => normalize(item, region)), errors, fetched_at: Date.now() };
  } catch (error) { errors.push(error.message); return { resource_type: type, items: [], errors, fetched_at: Date.now() }; }
}

export async function finance(accountId) {
  const row = getAccountSecretRecord(accountId);
  if (!row) throw new Error("云账号不存在");
  const cycle = new Date().toISOString().slice(0, 7);
  const balanceResult = await Promise.allSettled([request(accountId, "billing", "2022-01-01", "QueryBalanceAcct")]);
  const billResult = await Promise.allSettled([request(accountId, "billing", "2022-01-01", "ListBillOverviewByProd", { BillPeriod: cycle, Limit: 300, Offset: 0 })]);
  const payload = financeCore.base("volcengine");
  const balance = balanceResult[0];
  let accountIdText = row.access_key_id;
  if (balance.status === "fulfilled") {
    const data = balance.value || {};
    if (data.AccountID) accountIdText = String(data.AccountID);
    const available = financeCore.numberField(data, ["AvailableBalance", "Balance", "AvailableAmount"]);
    const cash = financeCore.numberField(data, ["CashBalance", "CashAmount"]);
    const credit = financeCore.numberField(data, ["CreditLimit", "CreditAmount"]);
    if (available === null && cash === null && credit === null) financeCore.setBalanceError(payload, "余额接口未返回可用金额字段");
    else financeCore.setBalanceOk(payload, available, cash, credit);
    if (data.Currency) payload.currency = String(data.Currency);
  } else {
    financeCore.setBalanceError(payload, balance.reason?.message || balance.reason);
  }
  financeCore.setCloudIdentity(payload, accountIdText, "火山引擎账号");
  const bill = billResult[0];
  if (bill.status === "fulfilled") {
    const data = bill.value || {};
    if (Array.isArray(data.List)) {
      const consume = data.List.reduce((sum, item) => sum + (financeCore.numberField(item, ["PayableAmount", "PaidAmount", "BillAmount"]) ?? 0), 0);
      const total = data.List.reduce((sum, item) => sum + (financeCore.numberField(item, ["PaidAmount", "PayableAmount", "BillAmount"]) ?? 0), 0);
      financeCore.setConsumeOk(payload, consume, total);
    } else {
      financeCore.setConsumeError(payload, "账单接口返回格式不兼容");
    }
  } else {
    financeCore.setConsumeError(payload, bill.reason?.message || bill.reason);
  }
  return payload;
}

function validateVolcId(value, prefix, label) {
  const text = String(value || "").trim();
  if (!text || !text.startsWith(prefix) || text.length > 128 || !/^[A-Za-z0-9._-]+$/.test(text)) {
    throw new Error(`${label}无效`);
  }
  return text;
}

function normalizeVolcRegion(region) {
  const text = String(region || "").trim();
  if (!text || text.length > 64 || !/^[a-z0-9-]+$/.test(text)) {
    throw new Error("地域参数无效");
  }
  return text;
}

function isTraditionalVolcRule(rule) {
  const localCidr = String(rule?.LocalCidrIp || "");
  const srcStart = Number(rule?.SourcePortStart ?? -1);
  const srcEnd = Number(rule?.SourcePortEnd ?? -1);
  return !localCidr && srcStart <= 0 && srcEnd <= 0;
}

function normalizeVolcSecurityRule(rule) {
  const protocol = String(rule?.Protocol || "").toLowerCase();
  const portStart = Number.isFinite(Number(rule?.PortStart)) ? Number(rule.PortStart) : -1;
  const portEnd = Number.isFinite(Number(rule?.PortEnd)) ? Number(rule.PortEnd) : -1;
  const sourceGroupId = String(rule?.SourceGroupId || "").trim() || String(rule?.PrefixListId || "").trim();
  return {
    SecurityGroupRuleId: rule?.SecurityGroupRuleId ?? null,
    Direction: rule?.Direction ?? null,
    IpProtocol: protocol,
    PortRange: `${portStart}/${portEnd}`,
    SourceCidrIp: rule?.CidrIp ?? null,
    SourceGroupId: sourceGroupId || null,
    Policy: rule?.Policy ?? null,
    Priority: rule?.Priority ?? null,
    Description: rule?.Description ?? null,
    ReadOnly: !isTraditionalVolcRule(rule),
  };
}

export async function listSecurityGroups(accountId, region, instanceId = "", securityGroupId = "") {
  const trimmedRegion = String(region || "").trim();
  const trimmedInstance = String(instanceId || "").trim();
  const trimmedGroup = String(securityGroupId || "").trim();

  if (!trimmedInstance && trimmedGroup) {
    const selectedRegion = normalizeVolcRegion(trimmedRegion || account(accountId).region_id || "cn-beijing");
    const groupId = validateVolcId(trimmedGroup, "sg-", "安全组 ID");
    const data = await request(accountId, "vpc", "2020-04-01", "DescribeSecurityGroupAttributes", { SecurityGroupId: groupId }, selectedRegion);
    const permissions = Array.isArray(data?.Permissions) ? data.Permissions : null;
    if (!permissions) throw new Error("火山引擎安全组响应格式不兼容");
    return {
      groups: [{
        SecurityGroupId: groupId,
        SecurityGroupName: data.SecurityGroupName ?? null,
        Description: data.Description ?? null,
        VpcId: data.VpcId ?? null,
        RegionId: selectedRegion,
        NicType: "intranet",
      }],
      selectedSecurityGroupId: groupId,
      rules: permissions.map(normalizeVolcSecurityRule),
    };
  }

  if (!trimmedInstance) {
    const row = account(accountId);
    const regions = trimmedRegion
      ? [normalizeVolcRegion(trimmedRegion)]
      : await discoverVolcRegions(accountId, row.region_id || "cn-beijing");
    const allGroups = [];
    const errors = [];
    for (const reg of regions) {
      try {
        let nextToken = "";
        for (let page = 0; page < 50; page += 1) {
          const params = { MaxResults: 100 };
          if (nextToken) params.NextToken = nextToken;
          const data = await request(accountId, "vpc", "2020-04-01", "DescribeSecurityGroups", params, reg);
          for (const item of arr(data, ["SecurityGroups"])) {
            allGroups.push({ ...item, RegionId: reg });
          }
          nextToken = String(data?.NextToken || "").trim();
          if (!nextToken) break;
        }
      } catch (error) {
        errors.push(`${reg}: ${error?.message || error}`);
      }
    }
    if (!allGroups.length && errors.length) throw new Error(errors.join("；"));
    allGroups.sort((a, b) =>
      String(a.RegionId || "").localeCompare(String(b.RegionId || ""))
      || String(a.SecurityGroupName || "").localeCompare(String(b.SecurityGroupName || "")),
    );
    return { groups: allGroups, selectedSecurityGroupId: "", rules: [], errors };
  }

  const selectedRegion = normalizeVolcRegion(trimmedRegion);
  const validInstance = validateVolcId(trimmedInstance, "i-", "实例 ID");
  const instanceData = await request(accountId, "ecs", "2020-04-01", "DescribeInstances", { "InstanceIds.1": validInstance }, selectedRegion);
  const instanceItem = arr(instanceData, ["Instances"]).find((item) => item?.InstanceId === validInstance);
  if (!instanceItem) throw new Error("服务器不存在，请刷新后重试");

  const groupIdSet = new Set();
  for (const nic of arr(instanceItem, ["NetworkInterfaces"])) {
    for (const gid of arr(nic, ["SecurityGroupIds"])) {
      if (typeof gid === "string" && gid.trim()) {
        groupIdSet.add(validateVolcId(gid, "sg-", "安全组 ID"));
      }
    }
  }
  const ids = [...groupIdSet].sort();
  if (!ids.length) return { groups: [], selectedSecurityGroupId: "", rules: [] };
  if (trimmedGroup && !ids.includes(trimmedGroup)) {
    throw new Error("安全组未绑定当前服务器，请刷新后重试");
  }
  const selected = trimmedGroup || ids[0];
  const groups = [];
  let selectedPermissions = null;
  for (const gid of ids) {
    const data = await request(accountId, "vpc", "2020-04-01", "DescribeSecurityGroupAttributes", { SecurityGroupId: gid }, selectedRegion);
    groups.push({
      SecurityGroupId: gid,
      SecurityGroupName: data?.SecurityGroupName ?? null,
      Description: data?.Description ?? null,
      VpcId: data?.VpcId ?? null,
      RegionId: selectedRegion,
      NicType: "intranet",
    });
    if (gid === selected) selectedPermissions = Array.isArray(data?.Permissions) ? data.Permissions : null;
  }
  if (!selectedPermissions) throw new Error("火山引擎安全组响应格式不兼容");
  return {
    groups,
    selectedSecurityGroupId: selected,
    rules: selectedPermissions.map(normalizeVolcSecurityRule),
  };
}
