import fs from "node:fs";
import path from "node:path";

const localAppData = process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE, "AppData", "Local");
const customDataDir = String(process.env.CLOUDHUB_TOOLS_DATA_DIR || "").trim();
const customDirName = String(process.env.CLOUDHUB_TOOLS_DATA_DIR_NAME || "").trim();
if (customDirName && (customDirName === "." || customDirName === ".." || /[\\/]/.test(customDirName))) {
  throw new Error(`无效的数据目录名称: ${customDirName}`);
}
const isWebApiEntry = Boolean(process.argv[1] && path.basename(process.argv[1]) === "web-api.mjs");
const forceProdData = process.argv.includes("--prod-data");
const defaultDirName = process.argv.includes("--dev-data") || (isWebApiEntry && !forceProdData)
  ? "CloudHubTools-Dev"
  : "CloudHubTools";
export const dataDir = customDataDir
  ? path.resolve(customDataDir)
  : path.join(localAppData, customDirName || defaultDirName);
const legacyDataDir = path.join(localAppData, "AliyunTools");
export const dbPath = path.join(dataDir, "cloudhub_tools.sqlite3");
export const keyPath = path.join(dataDir, ".key");

function migrateLegacyData() {
  if (customDataDir || customDirName || defaultDirName !== "CloudHubTools") return;
  if (fs.existsSync(dataDir) || !fs.existsSync(legacyDataDir)) return;
  fs.mkdirSync(dataDir, { recursive: true });
  for (const [legacyName, currentName] of [["aliyun_tools.sqlite3", "cloudhub_tools.sqlite3"], [".key", ".key"]]) {
    const source = path.join(legacyDataDir, legacyName);
    if (fs.existsSync(source)) fs.copyFileSync(source, path.join(dataDir, currentName));
  }
}

export function ensureDataDir() {
  migrateLegacyData();
  fs.mkdirSync(dataDir, { recursive: true });
}

ensureDataDir();
