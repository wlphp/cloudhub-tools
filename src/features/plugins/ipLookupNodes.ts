export type IpNodeRegion = "domestic" | "overseas";
export type IpNodeSource = "builtin" | "user" | "recommended";

export interface IpLookupNode {
  id: string;
  name: string;
  region: IpNodeRegion;
  source: IpNodeSource;
  officialUrl: string;
  buildTargetUrl?: (ip: string) => string;
  supportsInlineQuery?: boolean;
  supportsEgressProbe?: boolean;
  tags: string[];
  description: string;
}

const IPV4_SEGMENT = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const IPV4_REGEX = new RegExp(`^${IPV4_SEGMENT}(?:\\.${IPV4_SEGMENT}){3}$`);

/**
 * 规范化用户输入的 IP（支持去除首尾空格、IPv6 方括号及 IPv4:port / [IPv6]:port 端口后缀），
 * 仅当结果为合法 IPv4 或 IPv6 时返回规范化字符串，否则返回 null。
 */
export function normalizeIpInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let candidate = trimmed;
  // [2001:db8::1]:443 or [2001:db8::1]
  if (candidate.startsWith("[")) {
    const closeIdx = candidate.indexOf("]");
    if (closeIdx > 1) {
      candidate = candidate.slice(1, closeIdx);
    }
  } else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d{1,5}$/.test(candidate)) {
    // 144.202.49.117:8080
    candidate = candidate.slice(0, candidate.lastIndexOf(":"));
  }

  if (IPV4_REGEX.test(candidate)) {
    return candidate;
  }

  // 利用浏览器 URL 解析器校验 IPv6 地址格式
  if (candidate.includes(":")) {
    try {
      const parsed = new URL(`http://[${candidate}]/`);
      const host = parsed.hostname;
      if (host.startsWith("[") && host.endsWith("]")) {
        return host.slice(1, -1);
      }
    } catch {
      return null;
    }
  }

  return null;
}

export const SAMPLE_IPS = ["144.202.49.117", "8.8.8.8", "223.5.5.5"] as const;

export const IP_LOOKUP_NODES: IpLookupNode[] = [
  // ================= 国内检测节点 =================
  {
    id: "baota",
    name: "宝塔 IP 归属地",
    region: "domestic",
    source: "builtin",
    officialUrl: "https://www.bt.cn/",
    supportsInlineQuery: true,
    tags: ["应用内直查", "本地缓存", "中文归属地"],
    description: "本项目内置查询接口，直接在本页返回国家、省市、运营商与经纬度并缓存至本地 SQLite。",
  },
  {
    id: "ipip-la",
    name: "IPIP.la",
    region: "domestic",
    source: "user",
    officialUrl: "https://ipip.la/",
    buildTargetUrl: (ip) => `https://ipip.la/?ip=${encodeURIComponent(ip)}`,
    tags: ["纯净度", "风控值", "原生/家宽"],
    description: "中文 IP 纯净度检测站，提供高精度归属地、风控评分、原生 IP 与家庭宽带识别。",
  },
  {
    id: "ip-net-coffee",
    name: "Net.Coffee",
    region: "domestic",
    source: "user",
    officialUrl: "https://ip.net.coffee/",
    buildTargetUrl: (ip) => `https://ip.net.coffee/?ip=${encodeURIComponent(ip)}`,
    tags: ["分流测试", "中文界面", "多路对照"],
    description: "中文 IP 查询与分流测试站，适合排查代理分流策略与国内/跨境出口归属。",
  },
  {
    id: "ip138",
    name: "IP138",
    region: "domestic",
    source: "recommended",
    officialUrl: "https://www.ip138.com/",
    buildTargetUrl: (ip) => `https://www.ip138.com/iplookup.php?ip=${encodeURIComponent(ip)}&action=2`,
    tags: ["国内线路", "运营商", "老牌查询"],
    description: "国内常用老牌 IP 归属地与运营商查询网站，适合核对国内访问视角下的归属地。",
  },
  {
    id: "cip-cc",
    name: "CIP.cc",
    region: "domestic",
    source: "recommended",
    officialUrl: "https://www.cip.cc/",
    buildTargetUrl: (ip) => `https://www.cip.cc/${encodeURIComponent(ip)}`,
    supportsEgressProbe: true,
    tags: ["极简", "数据中心", "命令行友好"],
    description: "轻量级中文 IP 查询站，直接展示运营商、数据中心和路由归属信息。",
  },
  {
    id: "ipip-net",
    name: "IPIP.NET",
    region: "domestic",
    source: "recommended",
    officialUrl: "https://www.ipip.net/",
    buildTargetUrl: (ip) => `https://www.ipip.net/ip/${encodeURIComponent(ip)}.html`,
    supportsEgressProbe: true,
    tags: ["BGP/ASN", "高精度库", "专业运维"],
    description: "基于国内高精度 BGP/ASN 路由库的专业 IP 归属地与自治域信息查询。",
  },
  {
    id: "baidu-ip",
    name: "百度企服 IP 查询",
    region: "domestic",
    source: "recommended",
    officialUrl: "https://qifu.baidu.com/",
    buildTargetUrl: (ip) =>
      `https://qifu.baidu.com/?activeId=SEARCH_IP_ADDRESS&ip=${encodeURIComponent(ip)}&_frm=aladdin`,
    tags: ["百度大厂", "企服 IP 库", "省市运营商"],
    description: "百度企服官方 IP 地址查询平台，支持携带 IP 直达并展示国内省市、区县与运营商归属。",
  },

  // ================= 国外检测节点 =================
  {
    id: "ip-me",
    name: "IP.me",
    region: "overseas",
    source: "user",
    officialUrl: "https://ip.me/",
    buildTargetUrl: (ip) => `https://ip.me/ip/${encodeURIComponent(ip)}`,
    supportsEgressProbe: true,
    tags: ["Proton", "ASN", "简洁无广告"],
    description: "Proton 旗下简洁 IP 查询站，查看海外视角下的地理位置、ASN 与网络归属。",
  },
  {
    id: "ipaddress-my",
    name: "IPAddress.my",
    region: "overseas",
    source: "user",
    officialUrl: "https://www.ipaddress.my/zh_cn",
    buildTargetUrl: (ip) => `https://www.ipaddress.my/${encodeURIComponent(ip)}?lang=zh_cn`,
    tags: ["中文界面", "IP2Location", "代理识别"],
    description: "提供简体中文界面的海外查询站，展示国家、城市、ISP、时区与代理类型。",
  },
  {
    id: "ipdata-co",
    name: "IPdata",
    region: "overseas",
    source: "user",
    officialUrl: "https://ipdata.co/",
    buildTargetUrl: (ip) => `https://ipdata.co/${encodeURIComponent(ip)}`,
    tags: ["威胁情报", "ASN", "运营商"],
    description: "海外商业级 IP 地理位置、ASN、运营商与代理/威胁情报查询页面。",
  },
  {
    id: "checkip-live",
    name: "CheckIP.Live",
    region: "overseas",
    source: "user",
    officialUrl: "https://checkip.live/",
    buildTargetUrl: (ip) => `https://checkip.live/?ip=${encodeURIComponent(ip)}`,
    tags: ["IPv4/IPv6", "定位展示", "轻量"],
    description: "支持 IPv4 与 IPv6 查询及地理位置展示的海外轻量 IP 检测网站。",
  },
  {
    id: "ippure",
    name: "IPPure",
    region: "overseas",
    source: "user",
    officialUrl: "https://ippure.com/",
    buildTargetUrl: (ip) => `https://ippure.com/?ip=${encodeURIComponent(ip)}`,
    supportsEgressProbe: true,
    tags: ["纯净度", "风控评分", "原生/广播"],
    description: "专注 IP 纯净度、风控评分、原生/广播属性及网络类型检测。",
  },
  {
    id: "ping0",
    name: "Ping0.cc",
    region: "overseas",
    source: "recommended",
    officialUrl: "https://ping0.cc/",
    buildTargetUrl: (ip) => `https://ping0.cc/ip/${encodeURIComponent(ip)}`,
    supportsEgressProbe: true,
    tags: ["风控值", "家宽/机房", "共享人数"],
    description: "跨境与服务器运维常用的 IP 风控值、原生属性、家宽/机房及共享人数检测。",
  },
  {
    id: "ipinfo",
    name: "IPinfo.io",
    region: "overseas",
    source: "recommended",
    officialUrl: "https://ipinfo.io/",
    buildTargetUrl: (ip) => `https://ipinfo.io/${encodeURIComponent(ip)}`,
    supportsEgressProbe: true,
    tags: ["权威 ASN", "公司主体", "Anycast"],
    description: "开发者常用的海外权威 IP 数据平台，清晰展示 ASN、所属机构与隐私检测。",
  },
  {
    id: "scamalytics",
    name: "Scamalytics",
    region: "overseas",
    source: "recommended",
    officialUrl: "https://scamalytics.com/",
    buildTargetUrl: (ip) => `https://scamalytics.com/ip/${encodeURIComponent(ip)}`,
    tags: ["欺诈评分", "VPN/Tor", "风控核验"],
    description: "海外专业 IP 欺诈风险评分（Fraud Score）与代理/VPN/Tor 识别工具。",
  },
  {
    id: "abuseipdb",
    name: "AbuseIPDB",
    region: "overseas",
    source: "recommended",
    officialUrl: "https://www.abuseipdb.com/",
    buildTargetUrl: (ip) => `https://www.abuseipdb.com/check/${encodeURIComponent(ip)}`,
    tags: ["黑名单", "滥用举报", "安全审计"],
    description: "查询目标 IP 是否存在垃圾邮件、暴力破解、扫描攻击等安全滥用举报记录。",
  },
  {
    id: "bgp-he-net",
    name: "HE BGP Toolkit",
    region: "overseas",
    source: "recommended",
    officialUrl: "https://bgp.he.net/",
    buildTargetUrl: (ip) => `https://bgp.he.net/ip/${encodeURIComponent(ip)}`,
    tags: ["BGP 路由", "AS 拓扑", "网络工程"],
    description: "Hurricane Electric 提供的 BGP 路由前缀、AS 自治域与对等互联查询。",
  },
];
