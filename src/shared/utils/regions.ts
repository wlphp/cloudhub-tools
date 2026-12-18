/**
 * 云厂商地域 ID 到中文显示名称的映射与格式化工具。
 */

export const CTYUN_REGION_NAMES: Record<string, string> = {
  "b6bb383e876c11ea8a5e0242ac110002": "北京5",
  "bb9fdb42056f11eda1610242ac110002": "华东1",
  "200000001852": "华北2",
  "200000002530": "华南2",
  "200000002368": "西南1",
  "200000002927": "西南2",
  "200000001790": "上海9",
  "200000003330": "上海15",
  "a17034a4794111eaaa590242ac110002": "上海7",
  "a10d954c70f411eab3650242ac110002": "重庆2",
  "2cdd393e876f11ea98880242ac110002": "四川2",
  "07323cf87fa811ea977e0242ac110002": "拉萨3",
  "9859b8964d5d11eaba270242ac110002": "九江2",
  "6019b5007a0b11eab5db0242ac110002": "内蒙6",
  "dc3aceb4412211ecb8e70242ac110002": "西安5",
  "200000001851": "西安7",
  "45d9efdad66f11ec9aab0242ac110002": "安徽4",
  "705213b6876e11eaa5740242ac110002": "海南2",
  "415089caaea711eab0790242ac110002": "云南2",
  "995b39bae63811ec8c4b0242ac110002": "广东5",
  "21c52b2a876e11ea9f6a0242ac110002": "杭州2",
  "200000003329": "杭州7",
  "52c69bbc042411ec8dac0242ac110002": "南京5",
  "200000001703": "山东20",
  "200000001704": "广西5",
  "200000001781": "湖北41",
  "200000002401": "长沙42",
  "200000002527": "南昌5",
  "200000002374": "香港2",
  "200000002689": "太原4",
  "200000003335": "沈阳8",
  "200000003327": "芜湖4",
  "200000002586": "郑州5",
  "200000003664": "庆阳2",
  "200000003573": "呼和浩特3",
  "200000004098": "乌鲁木齐7",
  "49829300a71211ea95240242ac110002": "山西2",
  "8062c840876e11ea9d060242ac110002": "湖北4",
  "200000001681": "辽宁5",
  "9833d24065a211eaa6070242ac110002": "湖南4",
  "aaf589124d5d11eaa04d0242ac110002": "贵州3",
  "ee554404876e11eaab640242ac110002": "青海2",
  "200000001627": "福建25",
  "57548b92758811ebb16c0242ac110002": "厦门3",
  "dff35c48876e11eaadc90242ac110002": "甘肃2",
  "200000001788": "乌鲁木齐27",
  "200000001747": "河北3",
  "200000001748": "中卫16",
  "public": "全局",
};

export const ALIYUN_REGION_NAMES: Record<string, string> = {
  "cn-hangzhou": "华东1（杭州）",
  "cn-shanghai": "华东2（上海）",
  "cn-nanjing": "华东5（南京）",
  "cn-fuzhou": "华东6（福州）",
  "cn-wuhan-lr": "华中1（武汉）",
  "cn-qingdao": "华北1（青岛）",
  "cn-beijing": "华北2（北京）",
  "cn-zhangjiakou": "华北3（张家口）",
  "cn-huhehaote": "华北5（呼和浩特）",
  "cn-wulanchabu": "华北6（乌兰察布）",
  "cn-shenzhen": "华南1（深圳）",
  "cn-heyuan": "华南2（河源）",
  "cn-guangzhou": "华南3（广州）",
  "cn-chengdu": "西南1（成都）",
  "cn-hongkong": "中国香港",
  "ap-southeast-1": "新加坡",
  "ap-southeast-2": "澳大利亚（悉尼）",
  "ap-southeast-3": "马来西亚（吉隆坡）",
  "ap-southeast-5": "印度尼西亚（雅加达）",
  "ap-southeast-6": "菲律宾（马尼拉）",
  "ap-southeast-7": "泰国（曼谷）",
  "ap-northeast-1": "日本（东京）",
  "ap-northeast-2": "韩国（首尔）",
  "us-west-1": "美国（硅谷）",
  "us-east-1": "美国（弗吉尼亚）",
  "eu-central-1": "德国（法兰克福）",
  "eu-west-1": "英国（伦敦）",
  "me-east-1": "阿联酋（迪拜）",
  "me-central-1": "沙特（利雅得）",
};

/**
 * 将地域 ID 解析为优先展示的中文地域名称。
 * 优先级：接口或缓存显式返回的中文名 > 内置云厂商映射表 > 原始地域 ID。
 */
export function formatRegionName(
  regionId: string,
  cloudType?: string,
  explicitName?: string | null,
): string {
  const id = String(regionId || "").trim();
  const explicit = String(explicitName || "").trim();
  if (explicit && explicit !== id) {
    return explicit;
  }
  if (!id) return "";
  if (cloudType === "ctyun") {
    return CTYUN_REGION_NAMES[id] || id;
  }
  if (cloudType === "aliyun") {
    return ALIYUN_REGION_NAMES[id] || id;
  }
  if (!cloudType) {
    return CTYUN_REGION_NAMES[id] || ALIYUN_REGION_NAMES[id] || id;
  }
  return id;
}
