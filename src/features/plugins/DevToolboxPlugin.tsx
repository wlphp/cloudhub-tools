import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  ArrowDown,
  Check,
  Copy,
  Edit3,
  Globe,
  Hash,
  History,
  KeyRound,
  Lock,
  Plus,
  QrCode,
  Radar,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Star,
  Trash2,
  Unlock,
  Upload,
} from "lucide-react";
import { useDialogDocument } from "../../shared/DialogDocument";
import { ipLocationClient } from "../../platform/clients/ip-location";
import { PLUGIN_PAGE_HEAD_EXTRA_ID } from "./PluginSurface";
import { PlainTransferDialog, type ImportPreview } from "../../shared/PlainTransferDialog";
import { SharedDialog } from "../../shared/SharedDialog";
import { SecretField } from "../../shared/SecretField";
import { ToastNotice } from "../../shared/ToastNotice";
import {
  computeDevToolboxHash,
  deleteDevToolboxAesKey,
  exportDevToolboxPlainJsonFile,
  listDevToolboxAesKeys,
  revealDevToolboxAesKey,
  saveDevToolboxAesKey,
  setDefaultDevToolboxAesKey,
  transformDevToolboxAes,
  type DevToolboxAesAlgorithm,
  type DevToolboxAesKeySummary,
  type DevToolboxAesTransformResult,
  type DevToolboxHashAlgorithm,
  type DevToolboxHashResult,
  type DevToolboxKeyEncoding,
  type DevToolboxOutputFormat,
  type DevToolboxSaltMode,
} from "../../platform/clients/devToolbox";
import { DevToolboxRsaSection } from "./DevToolboxRsaSection";
import { DevToolboxPepperArgon2Section } from "./DevToolboxPepperArgon2Section";
import { DevToolboxQrSection } from "./DevToolboxQrSection";
import { DevToolboxSiteCheckSection } from "./DevToolboxSiteCheckSection";
import { AES_ALGORITHM_META, AesAlgorithmSelect } from "./AesAlgorithmSelect";
import { HASH_ALGORITHM_META, HashAlgorithmSelect, isHmacAlgorithm } from "./HashAlgorithmSelect";
import "./dev-toolbox.css";

type ActiveTab = "aes" | "hash" | "rsa" | "pepper" | "qr" | "site";

const LAST_RULE_STORAGE_KEY = "cloudhub.dev-toolbox.last-rule-id";
const AES_HISTORY_STORAGE_KEY = "cloudhub.dev-toolbox.aes-history";
const MAX_AES_HISTORY = 50;

const HASH_RULES_STORAGE_KEY = "cloudhub.dev-toolbox.hash-rules";
const LAST_HASH_RULE_STORAGE_KEY = "cloudhub.dev-toolbox.last-hash-rule-id";
const HASH_HISTORY_STORAGE_KEY = "cloudhub.dev-toolbox.hash-history";
const MAX_HASH_HISTORY = 50;

const VALID_AES_ALGORITHMS: DevToolboxAesAlgorithm[] = [
  "aes-128-gcm",
  "aes-256-gcm",
  "aes-128-cbc",
  "aes-192-cbc",
  "aes-256-cbc",
  "aes-128-ctr",
  "aes-256-ctr",
  "aes-128-ecb",
  "aes-192-ecb",
  "aes-256-ecb",
];
const VALID_KEY_ENCODINGS: DevToolboxKeyEncoding[] = ["hex", "utf8"];
const VALID_OUTPUT_FORMATS: DevToolboxOutputFormat[] = ["hex_upper", "hex_lower", "base64"];
const VALID_HASH_ALGORITHMS: DevToolboxHashAlgorithm[] = [
  "md5",
  "sha1",
  "sha224",
  "sha256",
  "sha384",
  "sha512",
  "sha512-256",
  "hmac-md5",
  "hmac-sha1",
  "hmac-sha256",
  "hmac-sha384",
  "hmac-sha512",
];

const VALID_SALT_MODES: DevToolboxSaltMode[] = ["none", "suffix", "prefix", "double_suffix"];
const VALID_HASH_CASES: HashOutputCase[] = ["lower", "upper", "lower16", "upper16"];

interface PlainAesRuleRecord {
  remark: string;
  algorithm: DevToolboxAesAlgorithm;
  keyEncoding: DevToolboxKeyEncoding;
  key: string;
  ivEncoding: DevToolboxKeyEncoding;
  iv: string;
  outputFormat: DevToolboxOutputFormat;
  isDefault: boolean;
}

interface PlainHashRuleRecord {
  remark: string;
  algorithm: DevToolboxHashAlgorithm;
  saltMode: DevToolboxSaltMode;
  salt: string;
  outputCase: HashOutputCase;
  isDefault: boolean;
}

function pickJsonTextFile(): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.style.position = "fixed";
    input.style.left = "-9999px";
    let settled = false;
    const finish = (value: string | null, err?: Error) => {
      if (settled) return;
      settled = true;
      window.removeEventListener("focus", handleFocus);
      input.remove();
      if (err) reject(err);
      else resolve(value);
    };
    const handleFocus = () => {
      window.setTimeout(() => {
        if (!settled && (!input.files || input.files.length === 0)) finish(null);
      }, 300);
    };
    input.addEventListener("cancel", () => finish(null));
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      if (!file) { finish(null); return; }
      file.text().then(text => finish(text)).catch(() => finish(null, new Error("读取导入文件失败")));
    });
    document.body.appendChild(input);
    window.addEventListener("focus", handleFocus);
    input.click();
  });
}

function parsePlainAesRules(rawText: string): PlainAesRuleRecord[] {
  let parsed: unknown;
  try { parsed = JSON.parse(rawText); } catch { throw new Error("导入文件不是有效的 JSON 格式"); }
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { rules?: unknown }).rules)
      ? (parsed as { rules: unknown[] }).rules
      : null;
  if (!list) throw new Error("未在文件中找到 rules 数组");
  const result: PlainAesRuleRecord[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const remark = typeof rec.remark === "string" ? rec.remark.trim() : "";
    const key = typeof rec.key === "string" ? rec.key.trim() : "";
    const algorithm = VALID_AES_ALGORITHMS.includes(rec.algorithm as DevToolboxAesAlgorithm)
      ? (rec.algorithm as DevToolboxAesAlgorithm)
      : null;
    if (!remark || !key || !algorithm) continue;
    const keyEncoding = VALID_KEY_ENCODINGS.includes(rec.keyEncoding as DevToolboxKeyEncoding)
      ? (rec.keyEncoding as DevToolboxKeyEncoding)
      : "utf8";
    const ivEncoding = VALID_KEY_ENCODINGS.includes(rec.ivEncoding as DevToolboxKeyEncoding)
      ? (rec.ivEncoding as DevToolboxKeyEncoding)
      : "utf8";
    const iv = typeof rec.iv === "string" ? rec.iv.trim() : "";
    const outputFormat = VALID_OUTPUT_FORMATS.includes(rec.outputFormat as DevToolboxOutputFormat)
      ? (rec.outputFormat as DevToolboxOutputFormat)
      : "hex_upper";
    result.push({ remark, algorithm, keyEncoding, key, ivEncoding, iv, outputFormat, isDefault: Boolean(rec.isDefault) });
  }
  if (!result.length) throw new Error("文件中没有可导入的有效 AES 规则");
  return result;
}

function parsePlainHashRules(rawText: string): PlainHashRuleRecord[] {
  let parsed: unknown;
  try { parsed = JSON.parse(rawText); } catch { throw new Error("导入文件不是有效的 JSON 格式"); }
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { rules?: unknown }).rules)
      ? (parsed as { rules: unknown[] }).rules
      : null;
  if (!list) throw new Error("未在文件中找到 rules 数组");
  const result: PlainHashRuleRecord[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const remark = typeof rec.remark === "string" ? rec.remark.trim() : "";
    const algorithm = VALID_HASH_ALGORITHMS.includes(rec.algorithm as DevToolboxHashAlgorithm)
      ? (rec.algorithm as DevToolboxHashAlgorithm)
      : null;
    if (!remark || !algorithm) continue;
    const saltMode = VALID_SALT_MODES.includes(rec.saltMode as DevToolboxSaltMode)
      ? (rec.saltMode as DevToolboxSaltMode)
      : "none";
    const salt = typeof rec.salt === "string" ? rec.salt : "";
    const outputCase = VALID_HASH_CASES.includes(rec.outputCase as HashOutputCase)
      ? (rec.outputCase as HashOutputCase)
      : "lower";
    result.push({ remark, algorithm, saltMode, salt, outputCase, isDefault: Boolean(rec.isDefault) });
  }
  if (!result.length) throw new Error("文件中没有可导入的有效摘要规则");
  return result;
}

type HashOutputCase = "lower" | "upper" | "lower16" | "upper16";

interface HashRule {
  id: string;
  remark: string;
  algorithm: DevToolboxHashAlgorithm;
  saltMode: DevToolboxSaltMode;
  salt: string;
  outputCase: HashOutputCase;
  isDefault: boolean;
}

interface HashHistoryRecord {
  id: string;
  createdAt: number;
  ruleId: string;
  ruleName: string;
  algorithm: DevToolboxHashAlgorithm;
  saltMode: DevToolboxSaltMode;
  outputCase: HashOutputCase;
  batch: boolean;
  input: string;
  output: string;
}

interface HashRuleFormState {
  id?: string;
  remark: string;
  algorithm: DevToolboxHashAlgorithm;
  saltMode: DevToolboxSaltMode;
  salt: string;
  outputCase: HashOutputCase;
  isDefault: boolean;
}

const EMPTY_HASH_RULE_FORM: HashRuleFormState = {
  remark: "",
  algorithm: "md5",
  saltMode: "none",
  salt: "",
  outputCase: "lower",
  isDefault: false,
};

interface AesHistoryRecord {
  id: string;
  createdAt: number;
  ruleId: number;
  ruleName: string;
  algorithm: DevToolboxAesAlgorithm;
  mode: "encrypt" | "decrypt";
  format: DevToolboxOutputFormat;
  batch: boolean;
  input: string;
  output: string;
}

interface KeyFormState {
  id?: number;
  remark: string;
  algorithm: DevToolboxAesAlgorithm;
  keyEncoding: DevToolboxKeyEncoding;
  key: string;
  ivEncoding: DevToolboxKeyEncoding;
  iv: string;
  clearIv: boolean;
  outputFormat: DevToolboxOutputFormat;
  isDefault: boolean;
}

const EMPTY_KEY_FORM: KeyFormState = {
  remark: "",
  algorithm: "aes-256-gcm",
  keyEncoding: "hex",
  key: "",
  ivEncoding: "hex",
  iv: "",
  clearIv: false,
  outputFormat: "hex_upper",
  isDefault: false,
};

function algorithmLabel(algo: DevToolboxAesAlgorithm) {
  return AES_ALGORITHM_META[algo]?.label ?? algo.toUpperCase();
}

function outputFormatLabel(fmt: DevToolboxOutputFormat) {
  if (fmt === "hex_lower") return "小写 Hex";
  if (fmt === "base64") return "Base64";
  return "大写 Hex";
}

function requiredBytes(algo: DevToolboxAesAlgorithm) {
  return AES_ALGORITHM_META[algo]?.keyBytes ?? 16;
}

function readLastRuleId(): number | null {
  try {
    const raw = window.localStorage.getItem(LAST_RULE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function writeLastRuleId(id: number | null) {
  try {
    if (id && id > 0) window.localStorage.setItem(LAST_RULE_STORAGE_KEY, String(id));
    else window.localStorage.removeItem(LAST_RULE_STORAGE_KEY);
  } catch {
    // 隐私模式写入失败可忽略
  }
}

function readAesHistory(): AesHistoryRecord[] {
  try {
    const raw = window.localStorage.getItem(AES_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeAesHistory(records: AesHistoryRecord[]) {
  try {
    window.localStorage.setItem(AES_HISTORY_STORAGE_KEY, JSON.stringify(records.slice(0, MAX_AES_HISTORY)));
  } catch {
    // 隐私模式写入失败可忽略
  }
}

function formatHistoryTime(ts: number) {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function hashAlgorithmLabel(algo: DevToolboxHashAlgorithm) {
  return HASH_ALGORITHM_META[algo]?.label ?? "MD5";
}

function saltModeLabel(algo: DevToolboxHashAlgorithm, mode: DevToolboxSaltMode) {
  if (isHmacAlgorithm(algo)) return "HMAC 密钥";
  if (mode === "suffix") return "后缀加盐";
  if (mode === "prefix") return "前缀加盐";
  if (mode === "double_suffix") return "二次加盐";
  return "不加盐";
}

function outputCaseLabel(algo: DevToolboxHashAlgorithm, c: HashOutputCase) {
  if (algo === "md5") {
    if (c === "lower16") return "16 位小写";
    if (c === "upper16") return "16 位大写";
  }
  return c === "upper" || c === "upper16" ? "完整大写" : "完整小写";
}

function maskSaltPreview(salt: string) {
  if (!salt) return "无";
  if (salt.length <= 2) return "**";
  return `${salt[0]}${"*".repeat(Math.min(6, salt.length - 2))}${salt[salt.length - 1]}`;
}

function readHashRules(): HashRule[] {
  try {
    const raw = window.localStorage.getItem(HASH_RULES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeHashRules(rules: HashRule[]) {
  try {
    window.localStorage.setItem(HASH_RULES_STORAGE_KEY, JSON.stringify(rules));
  } catch {
    // 隐私模式写入失败可忽略
  }
}

function readLastHashRuleId(): string | null {
  try {
    return window.localStorage.getItem(LAST_HASH_RULE_STORAGE_KEY) || null;
  } catch {
    return null;
  }
}

function writeLastHashRuleId(id: string | null) {
  try {
    if (id) window.localStorage.setItem(LAST_HASH_RULE_STORAGE_KEY, id);
    else window.localStorage.removeItem(LAST_HASH_RULE_STORAGE_KEY);
  } catch {
    // 隐私模式写入失败可忽略
  }
}

function readHashHistory(): HashHistoryRecord[] {
  try {
    const raw = window.localStorage.getItem(HASH_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeHashHistory(records: HashHistoryRecord[]) {
  try {
    window.localStorage.setItem(HASH_HISTORY_STORAGE_KEY, JSON.stringify(records.slice(0, MAX_HASH_HISTORY)));
  } catch {
    // 隐私模式写入失败可忽略
  }
}

export function DevToolboxPlugin() {
  const actionDocument = useDialogDocument();
  const [headExtraTarget, setHeadExtraTarget] = useState<HTMLElement | null>(null);
  const [egressInfo, setEgressInfo] = useState<{ ip: string; location: string } | null>(null);
  const [egressLoading, setEgressLoading] = useState(false);
  const [egressError, setEgressError] = useState("");
  const [activeTab, setActiveTab] = useState<ActiveTab>("aes");

  // AES 规则库
  const [keys, setKeys] = useState<DevToolboxAesKeySummary[]>([]);
  const [keysLoading, setKeysLoading] = useState(true);
  const [selectedKeyId, setSelectedKeyId] = useState<number | null>(() => readLastRuleId());
  const [aesBatch, setAesBatch] = useState(false);

  // 加密区状态
  const [encryptInput, setEncryptInput] = useState("");
  const [encryptResult, setEncryptResult] = useState<DevToolboxAesTransformResult | null>(null);
  const [encryptError, setEncryptError] = useState("");
  const [encryptBusy, setEncryptBusy] = useState(false);

  // 解密区状态
  const [decryptInput, setDecryptInput] = useState("");
  const [decryptResult, setDecryptResult] = useState<DevToolboxAesTransformResult | null>(null);
  const [decryptError, setDecryptError] = useState("");
  const [decryptBusy, setDecryptBusy] = useState(false);

  // 规则管理列表弹层 & 新增/编辑弹层 & 历史记录弹层
  const [rulesDialogOpen, setRulesDialogOpen] = useState(false);
  const [ruleSearch, setRuleSearch] = useState("");
  const [historyDialogOpen, setHistoryDialogOpen] = useState(false);
  const [aesHistory, setAesHistory] = useState<AesHistoryRecord[]>(() => readAesHistory());
  const [keyDialogOpen, setKeyDialogOpen] = useState(false);
  const [keyForm, setKeyForm] = useState<KeyFormState>(EMPTY_KEY_FORM);
  const [keyFormSaving, setKeyFormSaving] = useState(false);
  const [keyFormError, setKeyFormError] = useState("");

  // 哈希摘要规则与历史
  const [hashRules, setHashRules] = useState<HashRule[]>(() => readHashRules());
  const [selectedHashRuleId, setSelectedHashRuleId] = useState<string | null>(() => readLastHashRuleId());
  const [hashBatch, setHashBatch] = useState(false);
  const [hashInput, setHashInput] = useState("");
  const [hashResult, setHashResult] = useState<DevToolboxHashResult | null>(null);
  const [hashError, setHashError] = useState("");
  const [hashBusy, setHashBusy] = useState(false);

  const [hashRulesDialogOpen, setHashRulesDialogOpen] = useState(false);
  const [hashRuleSearch, setHashRuleSearch] = useState("");
  const [hashRuleFormOpen, setHashRuleFormOpen] = useState(false);
  const [hashRuleForm, setHashRuleForm] = useState<HashRuleFormState>(EMPTY_HASH_RULE_FORM);
  const [hashRuleFormError, setHashRuleFormError] = useState("");
  const [hashHistoryDialogOpen, setHashHistoryDialogOpen] = useState(false);
  const [hashHistory, setHashHistory] = useState<HashHistoryRecord[]>(() => readHashHistory());

  const [copiedFlag, setCopiedFlag] = useState("");
  const [aesTransferOpen, setAesTransferOpen] = useState(false);
  const [hashTransferOpen, setHashTransferOpen] = useState(false);
  const [transferNotice, setTransferNotice] = useState("");

  useEffect(() => {
    setHeadExtraTarget(actionDocument.getElementById(PLUGIN_PAGE_HEAD_EXTRA_ID));
  }, [actionDocument]);

  const loadEgressIp = useCallback(async () => {
    setEgressLoading(true);
    setEgressError("");
    try {
      const report = await ipLocationClient.probeEgress();
      const valid = (report.results || []).filter(item => item.ok && item.ip?.trim());
      const domestic = valid.filter(item => item.region === "domestic");
      const ordered = [...domestic, ...valid.filter(item => item.region !== "domestic")];
      const best = ordered.find(item => item.ip && !item.ip.includes(":")) || ordered[0];
      if (best?.ip) {
        const location = [best.location, best.isp].filter(Boolean).join(" · ");
        setEgressInfo({ ip: best.ip.trim(), location: location || "未知归属地" });
      } else {
        setEgressError("未能获取出口 IP");
      }
    } catch (error) {
      setEgressError(error instanceof Error ? error.message : "出口 IP 探测失败");
    } finally {
      setEgressLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadEgressIp();
  }, [loadEgressIp]);
  const pendingAesImportRef = useRef<{ token: string; rules: PlainAesRuleRecord[] } | null>(null);
  const pendingHashImportRef = useRef<{ token: string; rules: PlainHashRuleRecord[] } | null>(null);

  const exportAesRules = async (ids: string[], acknowledgePlain: boolean) => {
    if (!acknowledgePlain || !ids.length) return false;
    const idSet = new Set(ids);
    const targets = keys.filter(item => idSet.has(String(item.id)));
    if (!targets.length) return false;
    const rules: PlainAesRuleRecord[] = [];
    for (const item of targets) {
      const secret = await revealDevToolboxAesKey(item.id);
      rules.push({
        remark: item.remark,
        algorithm: item.algorithm,
        keyEncoding: item.keyEncoding,
        key: secret.key,
        ivEncoding: item.ivEncoding,
        iv: secret.iv ?? "",
        outputFormat: item.outputFormat,
        isDefault: item.isDefault,
      });
    }
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "");
    await exportDevToolboxPlainJsonFile(`cloudhub-aes-rules-${stamp}.json`, {
      format: "cloudhub-dev-toolbox-aes-rules",
      version: 1,
      exportedAt: new Date().toISOString(),
      rules,
    });
    return true;
  };

  const prepareAesRulesImport = async (): Promise<ImportPreview | null> => {
    const text = await pickJsonTextFile();
    if (text === null) return null;
    const parsed = parsePlainAesRules(text);
    const token = `aes-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    pendingAesImportRef.current = { token, rules: parsed };
    return {
      token,
      rows: parsed.map((rule, index) => ({
        index,
        title: rule.remark,
        detail: `${algorithmLabel(rule.algorithm)} · Key ${rule.keyEncoding.toUpperCase()} · ${outputFormatLabel(rule.outputFormat)}${rule.iv ? " · 含 IV" : " · 全零 IV"}`,
      })),
    };
  };

  const importAesRules = async (token: string, indices: number[]) => {
    const staged = pendingAesImportRef.current;
    if (!staged || staged.token !== token) throw new Error("导入预览已失效，请重新选择文件");
    const indexSet = new Set(indices);
    const existingKeys = new Set(keys.map(k => `${k.remark}\0${k.algorithm}\0${k.keyEncoding}\0${k.outputFormat}`));
    let imported = 0;
    let skipped = 0;
    let latestList = keys;
    for (let i = 0; i < staged.rules.length; i++) {
      if (!indexSet.has(i)) continue;
      const rule = staged.rules[i];
      const signature = `${rule.remark}\0${rule.algorithm}\0${rule.keyEncoding}\0${rule.outputFormat}`;
      if (existingKeys.has(signature)) {
        skipped++;
        continue;
      }
      latestList = await saveDevToolboxAesKey({
        remark: rule.remark,
        algorithm: rule.algorithm,
        keyEncoding: rule.keyEncoding,
        key: rule.key,
        ivEncoding: rule.ivEncoding,
        iv: rule.iv || undefined,
        clearIv: !rule.iv,
        outputFormat: rule.outputFormat,
        isDefault: latestList.length === 0 ? true : rule.isDefault,
      });
      existingKeys.add(signature);
      imported++;
    }
    pendingAesImportRef.current = null;
    setKeys(latestList);
    return { imported, skipped };
  };

  const exportHashRules = async (ids: string[], acknowledgePlain: boolean) => {
    if (!acknowledgePlain || !ids.length) return false;
    const idSet = new Set(ids);
    const targets = hashRules.filter(item => idSet.has(item.id));
    if (!targets.length) return false;
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "");
    await exportDevToolboxPlainJsonFile(`cloudhub-hash-rules-${stamp}.json`, {
      format: "cloudhub-dev-toolbox-hash-rules",
      version: 1,
      exportedAt: new Date().toISOString(),
      rules: targets.map(item => ({
        remark: item.remark,
        algorithm: item.algorithm,
        saltMode: item.saltMode,
        salt: item.salt,
        outputCase: item.outputCase,
        isDefault: item.isDefault,
      })),
    });
    return true;
  };

  const prepareHashRulesImport = async (): Promise<ImportPreview | null> => {
    const text = await pickJsonTextFile();
    if (text === null) return null;
    const parsed = parsePlainHashRules(text);
    const token = `hash-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    pendingHashImportRef.current = { token, rules: parsed };
    return {
      token,
      rows: parsed.map((rule, index) => ({
        index,
        title: rule.remark,
        detail: `${hashAlgorithmLabel(rule.algorithm)} · ${saltModeLabel(rule.algorithm, rule.saltMode)} · ${outputCaseLabel(rule.algorithm, rule.outputCase)}`,
      })),
    };
  };

  const importHashRules = async (token: string, indices: number[]) => {
    const staged = pendingHashImportRef.current;
    if (!staged || staged.token !== token) throw new Error("导入预览已失效，请重新选择文件");
    const indexSet = new Set(indices);
    const existingKeys = new Set(hashRules.map(r => `${r.remark}\0${r.algorithm}\0${r.saltMode}\0${r.outputCase}`));
    const added: HashRule[] = [];
    let skipped = 0;
    for (let i = 0; i < staged.rules.length; i++) {
      if (!indexSet.has(i)) continue;
      const rule = staged.rules[i];
      const signature = `${rule.remark}\0${rule.algorithm}\0${rule.saltMode}\0${rule.outputCase}`;
      if (existingKeys.has(signature)) {
        skipped++;
        continue;
      }
      added.push({
        id: `hash-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 7)}`,
        remark: rule.remark,
        algorithm: rule.algorithm,
        saltMode: rule.saltMode,
        salt: rule.salt,
        outputCase: rule.outputCase,
        isDefault: false,
      });
      existingKeys.add(signature);
    }
    pendingHashImportRef.current = null;
    if (added.length > 0) {
      const merged = [...hashRules, ...added];
      if (!merged.some(r => r.isDefault) && merged.length > 0) merged[0].isDefault = true;
      writeHashRules(merged);
      setHashRules(merged);
    }
    return { imported: added.length, skipped };
  };

  const selectedKey = useMemo(
    () => keys.find(item => item.id === selectedKeyId) ?? keys.find(item => item.isDefault) ?? keys[0] ?? null,
    [keys, selectedKeyId],
  );

  const filteredKeys = useMemo(() => {
    const q = ruleSearch.trim().toLowerCase();
    if (!q) return keys;
    return keys.filter(item =>
      item.remark.toLowerCase().includes(q)
      || algorithmLabel(item.algorithm).toLowerCase().includes(q)
      || outputFormatLabel(item.outputFormat).toLowerCase().includes(q),
    );
  }, [keys, ruleSearch]);

  const selectedHashRule = useMemo(
    () => hashRules.find(item => item.id === selectedHashRuleId) ?? hashRules.find(item => item.isDefault) ?? hashRules[0] ?? null,
    [hashRules, selectedHashRuleId],
  );

  const filteredHashRules = useMemo(() => {
    const q = hashRuleSearch.trim().toLowerCase();
    if (!q) return hashRules;
    return hashRules.filter(item =>
      item.remark.toLowerCase().includes(q)
      || hashAlgorithmLabel(item.algorithm).toLowerCase().includes(q)
      || saltModeLabel(item.algorithm, item.saltMode).toLowerCase().includes(q),
    );
  }, [hashRules, hashRuleSearch]);

  function selectRule(id: number | null) {
    setSelectedKeyId(id);
    writeLastRuleId(id);
  }

  function resolveInitialRuleId(list: DevToolboxAesKeySummary[], preferId?: number | null): number | null {
    if (preferId && list.some(item => item.id === preferId)) return preferId;
    const saved = readLastRuleId();
    if (saved && list.some(item => item.id === saved)) return saved;
    return list.find(item => item.isDefault)?.id ?? list[0]?.id ?? null;
  }

  async function loadKeys(preferId?: number) {
    setKeysLoading(true);
    try {
      const list = await listDevToolboxAesKeys();
      setKeys(list);
      const nextId = resolveInitialRuleId(list, preferId ?? selectedKeyId);
      selectRule(nextId);
    } catch (error) {
      setEncryptError(error instanceof Error ? error.message : String(error));
    } finally {
      setKeysLoading(false);
    }
  }

  useEffect(() => {
    void loadKeys();
  }, []);

  async function copyText(label: string, text: string) {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedFlag(label);
      window.setTimeout(() => setCopiedFlag(prev => (prev === label ? "" : prev)), 1500);
    } catch {
      setEncryptError("复制到剪贴板失败，请手动选中复制");
    }
  }

  function openCreateKeyDialog() {
    setKeyFormError("");
    setKeyForm({ ...EMPTY_KEY_FORM, isDefault: keys.length === 0 });
    setKeyDialogOpen(true);
  }

  function openEditKeyDialog(item: DevToolboxAesKeySummary) {
    setKeyFormError("");
    setKeyForm({
      id: item.id,
      remark: item.remark,
      algorithm: item.algorithm,
      keyEncoding: item.keyEncoding,
      key: "",
      ivEncoding: item.ivEncoding,
      iv: "",
      clearIv: false,
      outputFormat: item.outputFormat,
      isDefault: item.isDefault,
    });
    setKeyDialogOpen(true);
  }

  async function handleSaveKey(event: FormEvent) {
    event.preventDefault();
    setKeyFormError("");
    setKeyFormSaving(true);
    try {
      const previousIds = new Set(keys.map(item => item.id));
      const updated = await saveDevToolboxAesKey({
        id: keyForm.id,
        remark: keyForm.remark.trim(),
        algorithm: keyForm.algorithm,
        keyEncoding: keyForm.keyEncoding,
        key: keyForm.key.trim() ? keyForm.key.trim() : undefined,
        ivEncoding: keyForm.ivEncoding,
        iv: keyForm.clearIv ? "" : (keyForm.iv.trim() ? keyForm.iv.trim() : undefined),
        clearIv: keyForm.clearIv,
        outputFormat: keyForm.outputFormat,
        isDefault: keyForm.isDefault,
      });
      setKeys(updated);
      const createdId = updated.find(item => !previousIds.has(item.id))?.id;
      const targetId = keyForm.id ?? createdId ?? updated[0]?.id ?? null;
      if (targetId) selectRule(targetId);
      setKeyDialogOpen(false);
    } catch (error) {
      setKeyFormError(error instanceof Error ? error.message : String(error));
    } finally {
      setKeyFormSaving(false);
    }
  }

  async function handleDeleteKey(item: DevToolboxAesKeySummary) {
    if (!window.confirm(`确定删除规则“${item.remark}”吗？删除后无法恢复。`)) return;
    setEncryptError("");
    setDecryptError("");
    try {
      const updated = await deleteDevToolboxAesKey(item.id);
      setKeys(updated);
      const nextId = resolveInitialRuleId(updated, selectedKeyId === item.id ? null : selectedKeyId);
      selectRule(nextId);
    } catch (error) {
      setEncryptError(error instanceof Error ? error.message : String(error));
    }
  }

  async function handleSetDefault(item: DevToolboxAesKeySummary) {
    setEncryptError("");
    try {
      const updated = await setDefaultDevToolboxAesKey(item.id);
      setKeys(updated);
    } catch (error) {
      setEncryptError(error instanceof Error ? error.message : String(error));
    }
  }

  function pushAesHistory(
    rule: DevToolboxAesKeySummary,
    mode: "encrypt" | "decrypt",
    format: DevToolboxOutputFormat,
    input: string,
    output: string,
  ) {
    const record: AesHistoryRecord = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      createdAt: Date.now(),
      ruleId: rule.id,
      ruleName: rule.remark,
      algorithm: rule.algorithm,
      mode,
      format,
      batch: aesBatch,
      input,
      output,
    };
    setAesHistory(prev => {
      const next = [record, ...prev].slice(0, MAX_AES_HISTORY);
      writeAesHistory(next);
      return next;
    });
  }

  async function handleEncrypt() {
    if (!selectedKey) {
      setEncryptError("请先点击“规则管理”新建并选择一条 AES 规则");
      return;
    }
    if (!encryptInput.trim()) {
      setEncryptError("请输入要加密的明文内容");
      return;
    }
    setEncryptError("");
    setEncryptBusy(true);
    try {
      const formatUsed = selectedKey.outputFormat;
      const result = await transformDevToolboxAes({
        keyId: selectedKey.id,
        mode: "encrypt",
        input: encryptInput,
        batch: aesBatch,
      });
      setEncryptResult(result);
      pushAesHistory(selectedKey, "encrypt", formatUsed, encryptInput, result.output);
    } catch (error) {
      setEncryptError(error instanceof Error ? error.message : String(error));
      setEncryptResult(null);
    } finally {
      setEncryptBusy(false);
    }
  }

  async function handleDecrypt() {
    if (!selectedKey) {
      setDecryptError("请先点击“规则管理”新建并选择一条 AES 规则");
      return;
    }
    if (!decryptInput.trim()) {
      setDecryptError("请输入要解密的密文内容");
      return;
    }
    setDecryptError("");
    setDecryptBusy(true);
    try {
      const formatUsed = selectedKey.outputFormat;
      const result = await transformDevToolboxAes({
        keyId: selectedKey.id,
        mode: "decrypt",
        input: decryptInput,
        batch: aesBatch,
      });
      setDecryptResult(result);
      pushAesHistory(selectedKey, "decrypt", formatUsed, decryptInput, result.output);
    } catch (error) {
      setDecryptError(error instanceof Error ? error.message : String(error));
      setDecryptResult(null);
    } finally {
      setDecryptBusy(false);
    }
  }

  function applyHistoryRecord(item: AesHistoryRecord) {
    if (keys.some(k => k.id === item.ruleId)) {
      selectRule(item.ruleId);
    }
    setAesBatch(item.batch);
    if (item.mode === "encrypt") {
      setEncryptInput(item.input);
      setEncryptResult({ output: item.output, format: item.format, lines: [] });
      setEncryptError("");
    } else {
      setDecryptInput(item.input);
      setDecryptResult({ output: item.output, format: item.format, lines: [] });
      setDecryptError("");
    }
    setHistoryDialogOpen(false);
  }

  function removeHistoryRecord(id: string) {
    setAesHistory(prev => {
      const next = prev.filter(item => item.id !== id);
      writeAesHistory(next);
      return next;
    });
  }

  function clearHistoryRecords() {
    setAesHistory([]);
    writeAesHistory([]);
  }

  function sendEncryptOutputToDecrypt() {
    if (!encryptResult?.output) return;
    setDecryptInput(encryptResult.output);
    setDecryptResult(null);
    setDecryptError("");
  }

  async function handleComputeHash() {
    if (!selectedHashRule) {
      setHashError("请先点击“规则管理”新建并选择一条摘要规则");
      return;
    }
    if (!hashInput) {
      setHashError("请输入需要计算摘要的明文内容");
      return;
    }
    setHashError("");
    setHashBusy(true);
    try {
      const result = await computeDevToolboxHash({
        algorithm: selectedHashRule.algorithm,
        input: hashInput,
        salt: selectedHashRule.salt,
        saltMode: isHmacAlgorithm(selectedHashRule.algorithm) ? "none" : selectedHashRule.saltMode,
        batch: hashBatch,
      });
      setHashResult(result);

      let summaryOutput = "";
      if (hashBatch && result.lines.length > 0) {
        const useUpper = selectedHashRule.outputCase === "upper" || selectedHashRule.outputCase === "upper16";
        summaryOutput = result.lines.map(l => (useUpper ? l.upper32 : l.lower32)).join("\n");
      } else {
        const pick = selectedHashRule.algorithm === "md5" ? selectedHashRule.outputCase : (selectedHashRule.outputCase === "upper" || selectedHashRule.outputCase === "upper16" ? "upper" : "lower");
        summaryOutput = result[pick];
      }

      const record: HashHistoryRecord = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        createdAt: Date.now(),
        ruleId: selectedHashRule.id,
        ruleName: selectedHashRule.remark,
        algorithm: selectedHashRule.algorithm,
        saltMode: selectedHashRule.saltMode,
        outputCase: selectedHashRule.outputCase,
        batch: hashBatch,
        input: hashInput,
        output: summaryOutput,
      };
      setHashHistory(prev => {
        const next = [record, ...prev].slice(0, MAX_HASH_HISTORY);
        writeHashHistory(next);
        return next;
      });
    } catch (error) {
      setHashError(error instanceof Error ? error.message : String(error));
      setHashResult(null);
    } finally {
      setHashBusy(false);
    }
  }

  function selectHashRule(id: string | null) {
    setSelectedHashRuleId(id);
    writeLastHashRuleId(id);
  }

  function openCreateHashRuleDialog() {
    setHashRuleFormError("");
    setHashRuleForm({ ...EMPTY_HASH_RULE_FORM, isDefault: hashRules.length === 0 });
    setHashRuleFormOpen(true);
  }

  function openEditHashRuleDialog(rule: HashRule) {
    setHashRuleFormError("");
    setHashRuleForm({
      id: rule.id,
      remark: rule.remark,
      algorithm: rule.algorithm,
      saltMode: rule.saltMode,
      salt: "",
      outputCase: rule.outputCase,
      isDefault: rule.isDefault,
    });
    setHashRuleFormOpen(true);
  }

  function handleSaveHashRule(event: FormEvent) {
    event.preventDefault();
    const remark = hashRuleForm.remark.trim();
    if (!remark) {
      setHashRuleFormError("请填写规则备注名称");
      return;
    }
    const hmacAlgo = isHmacAlgorithm(hashRuleForm.algorithm);
    const needSalt = hmacAlgo || hashRuleForm.saltMode !== "none";
    const existing = hashRuleForm.id ? hashRules.find(item => item.id === hashRuleForm.id) : undefined;
    const finalSalt = needSalt ? (hashRuleForm.salt !== "" ? hashRuleForm.salt : (existing?.salt ?? "")) : "";
    if (needSalt && !finalSalt) {
      setHashRuleFormError(hmacAlgo ? "请输入 HMAC 密钥" : "请输入盐值 Salt");
      return;
    }

    const ruleId = hashRuleForm.id ?? `hr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const nextRule: HashRule = {
      id: ruleId,
      remark,
      algorithm: hashRuleForm.algorithm,
      saltMode: hmacAlgo ? "none" : hashRuleForm.saltMode,
      salt: finalSalt,
      outputCase: hashRuleForm.algorithm === "md5"
        ? hashRuleForm.outputCase
        : (hashRuleForm.outputCase === "upper" || hashRuleForm.outputCase === "upper16" ? "upper" : "lower"),
      isDefault: hashRuleForm.isDefault,
    };

    const nextList = (() => {
      const base = hashRuleForm.id
        ? hashRules.map(item => (item.id === ruleId ? nextRule : item))
        : [...hashRules, nextRule];
      if (nextRule.isDefault) {
        return base.map(item => ({ ...item, isDefault: item.id === ruleId }));
      }
      if (!base.some(item => item.isDefault) && base.length > 0) {
        base[0] = { ...base[0], isDefault: true };
      }
      return base;
    })();

    setHashRules(nextList);
    writeHashRules(nextList);
    selectHashRule(ruleId);
    setHashRuleFormOpen(false);
  }

  function handleDeleteHashRule(rule: HashRule) {
    if (!window.confirm(`确定删除规则“${rule.remark}”吗？删除后无法恢复。`)) return;
    const filtered = hashRules.filter(item => item.id !== rule.id);
    if (filtered.length > 0 && !filtered.some(item => item.isDefault)) {
      filtered[0] = { ...filtered[0], isDefault: true };
    }
    setHashRules(filtered);
    writeHashRules(filtered);
    if (selectedHashRuleId === rule.id) {
      selectHashRule(filtered.find(item => item.isDefault)?.id ?? filtered[0]?.id ?? null);
    }
  }

  function handleSetDefaultHashRule(rule: HashRule) {
    const next = hashRules.map(item => ({ ...item, isDefault: item.id === rule.id }));
    setHashRules(next);
    writeHashRules(next);
  }

  function applyHashHistoryRecord(item: HashHistoryRecord) {
    if (hashRules.some(r => r.id === item.ruleId)) {
      selectHashRule(item.ruleId);
    }
    setHashBatch(item.batch);
    setHashInput(item.input);
    setHashError("");
    setHashHistoryDialogOpen(false);
  }

  function removeHashHistoryRecord(id: string) {
    setHashHistory(prev => {
      const next = prev.filter(item => item.id !== id);
      writeHashHistory(next);
      return next;
    });
  }

  function clearHashHistoryRecords() {
    setHashHistory([]);
    writeHashHistory([]);
  }

  const keyBytesHint = requiredBytes(keyForm.algorithm);

  return (
    <section className="dev-toolbox">
      {headExtraTarget && createPortal(
        <div className="dev-toolbox-egress-pill" title={egressInfo ? `本机出口 IP：${egressInfo.ip}（${egressInfo.location}）` : "本机流量出口 IP 与归属地"}>
          <Globe size={13} className="dev-toolbox-egress-icon" aria-hidden="true" />
          <span className="dev-toolbox-egress-label">本机出口</span>
          {egressLoading && !egressInfo ? (
            <span className="dev-toolbox-egress-muted">探测中…</span>
          ) : egressInfo ? (
            <>
              <button
                type="button"
                className="dev-toolbox-egress-ip"
                onClick={() => {
                  void navigator.clipboard.writeText(egressInfo.ip).then(
                    () => setTransferNotice(`已复制出口 IP：${egressInfo.ip}`),
                    () => setTransferNotice("复制出口 IP 失败"),
                  );
                }}
                title="点击复制出口 IP"
              >
                <code>{egressInfo.ip}</code>
                <Copy size={11} aria-hidden="true" />
              </button>
              <span className="dev-toolbox-egress-loc">{egressInfo.location}</span>
            </>
          ) : (
            <span className="dev-toolbox-egress-muted">{egressError || "暂未获取"}</span>
          )}
          <button
            type="button"
            className="dev-toolbox-egress-refresh"
            disabled={egressLoading}
            onClick={() => void loadEgressIp()}
            title="刷新本机出口 IP"
            aria-label="刷新本机出口 IP"
          >
            <RefreshCw size={12} className={egressLoading ? "is-spinning" : undefined} aria-hidden="true" />
          </button>
        </div>,
        headExtraTarget,
      )}
      <header className="dev-toolbox-header">
        <div className="dev-toolbox-tabs" role="tablist" aria-label="编程工具箱功能切换">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "aes"}
            className={`dev-toolbox-tab${activeTab === "aes" ? " is-active" : ""}`}
            onClick={() => setActiveTab("aes")}
          >
            <KeyRound size={15} aria-hidden="true" />
            <span>可逆 AES 加解密</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "hash"}
            className={`dev-toolbox-tab${activeTab === "hash" ? " is-active" : ""}`}
            onClick={() => setActiveTab("hash")}
          >
            <Hash size={15} aria-hidden="true" />
            <span>不可逆密码与摘要</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "rsa"}
            className={`dev-toolbox-tab${activeTab === "rsa" ? " is-active" : ""}`}
            onClick={() => setActiveTab("rsa")}
          >
            <ShieldCheck size={15} aria-hidden="true" />
            <span>RSA / 椭圆曲线</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "pepper"}
            className={`dev-toolbox-tab${activeTab === "pepper" ? " is-active" : ""}`}
            onClick={() => setActiveTab("pepper")}
          >
            <Hash size={15} aria-hidden="true" />
            <span>Pepper + Argon2id</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "qr"}
            className={`dev-toolbox-tab${activeTab === "qr" ? " is-active" : ""}`}
            onClick={() => setActiveTab("qr")}
          >
            <QrCode size={15} aria-hidden="true" />
            <span>二维码识别</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "site"}
            className={`dev-toolbox-tab${activeTab === "site" ? " is-active" : ""}`}
            onClick={() => setActiveTab("site")}
          >
            <Radar size={15} aria-hidden="true" />
            <span>网站检测</span>
          </button>
        </div>
        <p className="dev-toolbox-subtitle">
          {activeTab === "aes"
            ? "选择已保存的规则即可直接加解密，默认自动延续上次使用的规则"
            : activeTab === "hash"
              ? "选择已保存的摘要规则即可一键计算，默认自动延续上次使用的规则"
              : activeTab === "rsa"
                ? "支持 RSA 与椭圆曲线（ECDSA P-256 / P-384、Ed25519）多规则管理，提供 RSA 加解密及非对称签名验签"
                : activeTab === "qr"
                  ? "粘贴、拖拽或选择二维码图片，本地识别并复制其中的内容"
                  : activeTab === "site"
                    ? "本地端口扫描与阿里云域名检测，快速排查端口开放、DNS、备案与网站状态"
                    : "支持 HMAC-SHA256 绑定卡号/密码/Pepper 后生成与验证 Argon2id 哈希（兼容 PHP password_hash）"}
        </p>
      </header>

      {activeTab === "rsa" ? (
        <DevToolboxRsaSection onToast={(notice) => setTransferNotice(notice.message)} />
      ) : activeTab === "qr" ? (
        <DevToolboxQrSection onToast={(notice) => setTransferNotice(notice.message)} />
      ) : activeTab === "site" ? (
        <DevToolboxSiteCheckSection />
      ) : activeTab === "pepper" ? (
        <DevToolboxPepperArgon2Section />
      ) : activeTab === "aes" ? (
        <div className="dev-toolbox-panel dev-toolbox-work-panel">
          <div className="dev-toolbox-toolbar">
            <div className="dev-toolbox-field-inline">
              <label htmlFor="dev-toolbox-key-select">当前规则</label>
              <select
                id="dev-toolbox-key-select"
                value={selectedKey?.id ?? ""}
                onChange={event => selectRule(event.target.value ? Number(event.target.value) : null)}
                disabled={keysLoading || keys.length === 0}
              >
                {keysLoading ? (
                  <option value="">正在读取规则…</option>
                ) : keys.length === 0 ? (
                  <option value="">暂无规则，请先添加</option>
                ) : (
                  keys.map(item => (
                    <option key={item.id} value={item.id}>
                      {item.remark}（{algorithmLabel(item.algorithm)} · {outputFormatLabel(item.outputFormat)}）
                    </option>
                  ))
                )}
              </select>
            </div>

            <button
              type="button"
              className="dev-toolbox-btn"
              onClick={() => { setRuleSearch(""); setRulesDialogOpen(true); }}
            >
              <SlidersHorizontal size={14} aria-hidden="true" />
              <span>规则管理（{keys.length}）</span>
            </button>

            <button
              type="button"
              className="dev-toolbox-btn"
              onClick={() => setHistoryDialogOpen(true)}
            >
              <History size={14} aria-hidden="true" />
              <span>历史记录（{aesHistory.length}）</span>
            </button>

            <label className="dev-toolbox-checkbox">
              <input
                type="checkbox"
                checked={aesBatch}
                onChange={event => setAesBatch(event.target.checked)}
              />
              <span>按行批量处理</span>
            </label>
          </div>

          {!keysLoading && keys.length === 0 && (
            <div className="dev-toolbox-empty-banner">
              <span>尚未配置 AES 加解密规则，添加一条规则（备注、算法、Key 与可选 IV）后即可开始使用。</span>
              <button type="button" className="dev-toolbox-btn" onClick={() => setAesTransferOpen(true)}>
                <Upload size={14} aria-hidden="true" />
                <span>导入 / 导出</span>
              </button>
              <button type="button" className="dev-toolbox-btn is-primary" onClick={openCreateKeyDialog}>
                <Plus size={14} aria-hidden="true" />
                <span>新建规则</span>
              </button>
            </div>
          )}

          {/* 加密区域 */}
          <div className="dev-toolbox-section">
            <div className="dev-toolbox-io-grid">
              <div className="dev-toolbox-io-box">
                <div className="dev-toolbox-io-head">
                  <span>明文输入</span>
                  <button
                    type="button"
                    className="dev-toolbox-link-btn"
                    onClick={() => { setEncryptInput(""); setEncryptResult(null); setEncryptError(""); }}
                  >
                    清空
                  </button>
                </div>
                <textarea
                  rows={6}
                  value={encryptInput}
                  onChange={event => setEncryptInput(event.target.value)}
                  placeholder={aesBatch ? "每行一条明文，支持批量加密…" : "输入需要加密的文本或卡密…"}
                />
              </div>

              <div className="dev-toolbox-io-box">
                <div className="dev-toolbox-io-head">
                  <span>加密结果</span>
                  <button
                    type="button"
                    className="dev-toolbox-link-btn"
                    disabled={!encryptResult?.output}
                    onClick={() => void copyText("encrypt-output", encryptResult?.output ?? "")}
                  >
                    {copiedFlag === "encrypt-output" ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                    <span>{copiedFlag === "encrypt-output" ? "已复制" : "复制结果"}</span>
                  </button>
                </div>
                <textarea
                  rows={6}
                  readOnly
                  value={encryptResult?.output ?? ""}
                  placeholder="执行后在此显示加密结果…"
                />
              </div>
            </div>

            <div className="dev-toolbox-actions-row">
              <button
                type="button"
                className="dev-toolbox-btn is-primary"
                disabled={encryptBusy || !selectedKey}
                onClick={() => void handleEncrypt()}
              >
                <Lock size={13} aria-hidden="true" />
                <span>{encryptBusy ? "加密中…" : "执行加密"}</span>
              </button>
              <button
                type="button"
                className="dev-toolbox-btn"
                disabled={!encryptResult?.output}
                onClick={sendEncryptOutputToDecrypt}
              >
                <ArrowDown size={13} aria-hidden="true" />
                <span>填入下方解密</span>
              </button>
            </div>

            {encryptError && <p className="dev-toolbox-error" role="alert">{encryptError}</p>}

            {aesBatch && encryptResult && encryptResult.lines.length > 0 && (
              <div className="dev-toolbox-table-wrap">
                <table className="dev-toolbox-table">
                  <thead>
                    <tr>
                      <th>行</th>
                      <th>明文</th>
                      <th>密文</th>
                    </tr>
                  </thead>
                  <tbody>
                    {encryptResult.lines.map(line => (
                      <tr key={line.line}>
                        <td>{line.line}</td>
                        <td className="is-mono">{line.input || "—"}</td>
                        <td className={line.error ? "is-error" : "is-mono"}>
                          {line.error ? line.error : (line.output || "—")}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* 解密区域 */}
          <div className="dev-toolbox-section">
            <div className="dev-toolbox-io-grid">
              <div className="dev-toolbox-io-box">
                <div className="dev-toolbox-io-head">
                  <span>密文输入</span>
                  <button
                    type="button"
                    className="dev-toolbox-link-btn"
                    onClick={() => { setDecryptInput(""); setDecryptResult(null); setDecryptError(""); }}
                  >
                    清空
                  </button>
                </div>
                <textarea
                  rows={6}
                  value={decryptInput}
                  onChange={event => setDecryptInput(event.target.value)}
                  placeholder={aesBatch ? "每行一条密文，支持批量解密…" : "粘贴待解密的密文（Hex 或 Base64）…"}
                />
              </div>

              <div className="dev-toolbox-io-box">
                <div className="dev-toolbox-io-head">
                  <span>解密明文</span>
                  <button
                    type="button"
                    className="dev-toolbox-link-btn"
                    disabled={!decryptResult?.output}
                    onClick={() => void copyText("decrypt-output", decryptResult?.output ?? "")}
                  >
                    {copiedFlag === "decrypt-output" ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                    <span>{copiedFlag === "decrypt-output" ? "已复制" : "复制结果"}</span>
                  </button>
                </div>
                <textarea
                  rows={6}
                  readOnly
                  value={decryptResult?.output ?? ""}
                  placeholder="执行后在此显示解密明文…"
                />
              </div>
            </div>

            <div className="dev-toolbox-actions-row">
              <button
                type="button"
                className="dev-toolbox-btn is-primary"
                disabled={decryptBusy || !selectedKey}
                onClick={() => void handleDecrypt()}
              >
                <Unlock size={13} aria-hidden="true" />
                <span>{decryptBusy ? "解密中…" : "执行解密"}</span>
              </button>
            </div>

            {decryptError && <p className="dev-toolbox-error" role="alert">{decryptError}</p>}

            {aesBatch && decryptResult && decryptResult.lines.length > 0 && (
              <div className="dev-toolbox-table-wrap">
                <table className="dev-toolbox-table">
                  <thead>
                    <tr>
                      <th>行</th>
                      <th>密文</th>
                      <th>明文</th>
                    </tr>
                  </thead>
                  <tbody>
                    {decryptResult.lines.map(line => (
                      <tr key={line.line}>
                        <td>{line.line}</td>
                        <td className="is-mono">{line.input || "—"}</td>
                        <td className={line.error ? "is-error" : "is-mono"}>
                          {line.error ? line.error : (line.output || "—")}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="dev-toolbox-panel dev-toolbox-hash-panel">
          <div className="dev-toolbox-toolbar">
            <div className="dev-toolbox-field-inline">
              <label htmlFor="dev-toolbox-hash-rule-select">当前规则</label>
              <select
                id="dev-toolbox-hash-rule-select"
                value={selectedHashRule?.id ?? ""}
                onChange={event => selectHashRule(event.target.value || null)}
                disabled={hashRules.length === 0}
              >
                {hashRules.length === 0 ? (
                  <option value="">暂无规则，请先添加</option>
                ) : (
                  hashRules.map(item => (
                    <option key={item.id} value={item.id}>
                      {item.remark}（{hashAlgorithmLabel(item.algorithm)} · {saltModeLabel(item.algorithm, item.saltMode)} · {outputCaseLabel(item.algorithm, item.outputCase)}）
                    </option>
                  ))
                )}
              </select>
            </div>

            <button
              type="button"
              className="dev-toolbox-btn"
              onClick={() => { setHashRuleSearch(""); setHashRulesDialogOpen(true); }}
            >
              <SlidersHorizontal size={14} aria-hidden="true" />
              <span>规则管理（{hashRules.length}）</span>
            </button>

            <button
              type="button"
              className="dev-toolbox-btn"
              onClick={() => setHashHistoryDialogOpen(true)}
            >
              <History size={14} aria-hidden="true" />
              <span>历史记录（{hashHistory.length}）</span>
            </button>

            <label className="dev-toolbox-checkbox">
              <input
                type="checkbox"
                checked={hashBatch}
                onChange={event => setHashBatch(event.target.checked)}
              />
              <span>按行批量计算</span>
            </label>
          </div>

          {hashRules.length === 0 && (
            <div className="dev-toolbox-empty-banner">
              <span>尚未配置摘要规则，添加一条规则（备注、摘要算法、加盐方式与输出格式）后即可直接计算。</span>
              <button type="button" className="dev-toolbox-btn" onClick={() => setHashTransferOpen(true)}>
                <Upload size={14} aria-hidden="true" />
                <span>导入 / 导出</span>
              </button>
              <button type="button" className="dev-toolbox-btn is-primary" onClick={openCreateHashRuleDialog}>
                <Plus size={14} aria-hidden="true" />
                <span>新建规则</span>
              </button>
            </div>
          )}

          <div className="dev-toolbox-io-box">
            <div className="dev-toolbox-io-head">
              <span>待计算明文</span>
              <button
                type="button"
                className="dev-toolbox-link-btn"
                onClick={() => { setHashInput(""); setHashResult(null); setHashError(""); }}
              >
                清空
              </button>
            </div>
            <textarea
              rows={5}
              value={hashInput}
              onChange={event => setHashInput(event.target.value)}
              placeholder={hashBatch ? "每行一条明文，将逐行输出摘要结果…" : "输入需要生成摘要或密码哈希的明文…"}
            />
          </div>

          <div className="dev-toolbox-actions-row">
            <button
              type="button"
              className="dev-toolbox-btn is-primary"
              disabled={hashBusy || !selectedHashRule}
              onClick={() => void handleComputeHash()}
            >
              <Hash size={13} aria-hidden="true" />
              <span>{hashBusy ? "计算中…" : "生成摘要"}</span>
            </button>
          </div>

          {hashError && <p className="dev-toolbox-error" role="alert">{hashError}</p>}

          {hashResult && !hashBatch && (
            <div className="dev-toolbox-hash-cards">
              {[
                { key: "lower", label: "完整小写", value: hashResult.lower },
                { key: "upper", label: "完整大写", value: hashResult.upper },
                ...(selectedHashRule?.algorithm === "md5"
                  ? [
                    { key: "lower16", label: "16 位小写", value: hashResult.lower16 },
                    { key: "upper16", label: "16 位大写", value: hashResult.upper16 },
                  ]
                  : []),
              ].map(row => (
                <div className={`dev-toolbox-hash-row${selectedHashRule?.outputCase === row.key ? " is-preferred" : ""}`} key={row.key}>
                  <span className="dev-toolbox-hash-label">
                    {row.label}
                    {selectedHashRule?.outputCase === row.key && <em className="dev-toolbox-badge is-current">默认</em>}
                  </span>
                  <code className="dev-toolbox-hash-value">{row.value}</code>
                  <button
                    type="button"
                    className="dev-toolbox-btn"
                    onClick={() => void copyText(row.key, row.value)}
                  >
                    {copiedFlag === row.key ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                    <span>{copiedFlag === row.key ? "已复制" : "复制"}</span>
                  </button>
                </div>
              ))}
            </div>
          )}

          {hashResult && hashBatch && hashResult.lines.length > 0 && (
            <div className="dev-toolbox-table-wrap">
              <table className="dev-toolbox-table">
                <thead>
                  <tr>
                    <th>行</th>
                    <th>明文</th>
                    <th>小写结果</th>
                    <th>大写结果</th>
                  </tr>
                </thead>
                <tbody>
                  {hashResult.lines.map(line => (
                    <tr key={line.line}>
                      <td>{line.line}</td>
                      <td className="is-mono">{line.input}</td>
                      <td className="is-mono">{line.lower32}</td>
                      <td className="is-mono">{line.upper32}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {hashHistoryDialogOpen && (
        <SharedDialog
          title="摘要计算历史记录"
          subtitle="仅保留最近 50 条本地计算记录，可一键回填或复制"
          size="large"
          onClose={() => setHashHistoryDialogOpen(false)}
          footer={(
            <>
              {hashHistory.length > 0 && (
                <button type="button" className="secondary" onClick={clearHashHistoryRecords}>
                  清空记录
                </button>
              )}
              <button type="button" className="secondary" onClick={() => setHashHistoryDialogOpen(false)}>
                关闭
              </button>
            </>
          )}
        >
          <div className="dev-toolbox-rules-modal">
            {hashHistory.length === 0 ? (
              <div className="dev-toolbox-empty-card">
                <p>暂无摘要计算历史记录</p>
                <span>执行“生成摘要”后，系统会自动在此记录规则、明文与摘要结果。</span>
              </div>
            ) : (
              <div className="dev-toolbox-table-wrap is-modal-list">
                <table className="dev-toolbox-table">
                  <thead>
                    <tr>
                      <th>时间 / 规则</th>
                      <th>算法 / 加盐</th>
                      <th>明文</th>
                      <th>结果</th>
                      <th className="is-actions">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {hashHistory.map(item => (
                      <tr key={item.id}>
                        <td>
                          <div className="dev-toolbox-rule-meta-cell">
                            <strong>{item.ruleName}</strong>
                            <small>{formatHistoryTime(item.createdAt)}</small>
                          </div>
                        </td>
                        <td>
                          <div className="dev-toolbox-rule-meta-cell">
                            <span>{hashAlgorithmLabel(item.algorithm)}{item.batch ? " · 批量" : ""}</span>
                            <small>{saltModeLabel(item.algorithm, item.saltMode)} · {outputCaseLabel(item.algorithm, item.outputCase)}</small>
                          </div>
                        </td>
                        <td className="is-mono dev-toolbox-history-cell">{item.input}</td>
                        <td className="is-mono dev-toolbox-history-cell">{item.output}</td>
                        <td className="is-actions">
                          <div className="dev-toolbox-row-actions">
                            <button
                              type="button"
                              className="dev-toolbox-btn"
                              onClick={() => applyHashHistoryRecord(item)}
                            >
                              回填
                            </button>
                            <button
                              type="button"
                              className="dev-toolbox-icon-btn"
                              title="复制结果"
                              onClick={() => void copyText(`hash-hist-${item.id}`, item.output)}
                            >
                              {copiedFlag === `hash-hist-${item.id}` ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                            </button>
                            <button
                              type="button"
                              className="dev-toolbox-icon-btn is-danger"
                              title="删除记录"
                              onClick={() => removeHashHistoryRecord(item.id)}
                            >
                              <Trash2 size={13} aria-hidden="true" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </SharedDialog>
      )}

      {hashRulesDialogOpen && (
        <SharedDialog
          title="摘要规则管理"
          subtitle="统一管理不可逆密码与摘要规则，盐值/密钥仅保存在本地"
          size="large"
          onClose={() => setHashRulesDialogOpen(false)}
          footer={(
            <button type="button" className="secondary" onClick={() => setHashRulesDialogOpen(false)}>
              关闭
            </button>
          )}
        >
          <div className="dev-toolbox-rules-modal">
            <div className="dev-toolbox-rules-bar">
              <div className="dev-toolbox-search-box">
                <Search size={14} aria-hidden="true" />
                <input
                  type="search"
                  aria-label="搜索摘要规则"
                  value={hashRuleSearch}
                  onChange={event => setHashRuleSearch(event.target.value)}
                  placeholder="搜索规则名称、算法或加盐方式…"
                />
              </div>
              <button type="button" className="dev-toolbox-btn" onClick={() => setHashTransferOpen(true)}>
                <Upload size={14} aria-hidden="true" />
                <span>导入 / 导出</span>
              </button>
              <button type="button" className="dev-toolbox-btn is-primary" onClick={openCreateHashRuleDialog}>
                <Plus size={14} aria-hidden="true" />
                <span>新建规则</span>
              </button>
            </div>

            {filteredHashRules.length === 0 ? (
              <div className="dev-toolbox-empty-card">
                <p>{hashRules.length === 0 ? "尚未添加任何摘要规则" : "没有匹配的规则"}</p>
                <span>{hashRules.length === 0 ? "点击右上角“新建规则”录入名称、摘要算法、加盐方式与输出格式。" : "请尝试调整搜索关键词。"}</span>
              </div>
            ) : (
              <div className="dev-toolbox-table-wrap is-modal-list">
                <table className="dev-toolbox-table">
                  <thead>
                    <tr>
                      <th>规则名称</th>
                      <th>算法 / 输出</th>
                      <th>加盐 / 密钥预览</th>
                      <th className="is-actions">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredHashRules.map(item => {
                      const isCurrent = selectedHashRule?.id === item.id;
                      return (
                        <tr key={item.id} className={isCurrent ? "is-active-row" : undefined}>
                          <td>
                            <div className="dev-toolbox-rule-name-cell">
                              <strong>{item.remark}</strong>
                              {isCurrent && <span className="dev-toolbox-badge is-current">当前使用</span>}
                              {item.isDefault && <span className="dev-toolbox-badge is-default">默认</span>}
                            </div>
                          </td>
                          <td>
                            <div className="dev-toolbox-rule-meta-cell">
                              <span className="dev-toolbox-algo-cell">
                                <span>{hashAlgorithmLabel(item.algorithm)}</span>
                                {HASH_ALGORITHM_META[item.algorithm]?.status === "broken" && (
                                  <span className="dev-toolbox-badge is-danger">已攻破</span>
                                )}
                                {HASH_ALGORITHM_META[item.algorithm]?.status === "legacy" && (
                                  <span className="dev-toolbox-badge is-warn">不推荐</span>
                                )}
                              </span>
                              <small>{outputCaseLabel(item.algorithm, item.outputCase)}</small>
                            </div>
                          </td>
                          <td className="is-mono">
                            <div className="dev-toolbox-rule-preview-cell">
                              <span>{saltModeLabel(item.algorithm, item.saltMode)}</span>
                              <small>{item.salt ? maskSaltPreview(item.salt) : "无需盐值"}</small>
                            </div>
                          </td>
                          <td className="is-actions">
                            <div className="dev-toolbox-row-actions">
                              {!isCurrent && (
                                <button
                                  type="button"
                                  className="dev-toolbox-btn"
                                  onClick={() => {
                                    selectHashRule(item.id);
                                    setHashRulesDialogOpen(false);
                                  }}
                                >
                                  选用
                                </button>
                              )}
                              {!item.isDefault && (
                                <button
                                  type="button"
                                  className="dev-toolbox-icon-btn"
                                  title="设为默认规则"
                                  onClick={() => handleSetDefaultHashRule(item)}
                                >
                                  <Star size={13} aria-hidden="true" />
                                </button>
                              )}
                              <button
                                type="button"
                                className="dev-toolbox-icon-btn"
                                title="编辑规则"
                                onClick={() => openEditHashRuleDialog(item)}
                              >
                                <Edit3 size={13} aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                className="dev-toolbox-icon-btn is-danger"
                                title="删除规则"
                                onClick={() => handleDeleteHashRule(item)}
                              >
                                <Trash2 size={13} aria-hidden="true" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </SharedDialog>
      )}

      {hashRuleFormOpen && (
        <SharedDialog
          title={hashRuleForm.id ? "编辑摘要规则" : "新建摘要规则"}
          subtitle="保存摘要算法、加盐策略与默认输出格式，盐值仅保存在本地"
          size="small"
          onClose={() => setHashRuleFormOpen(false)}
          onSubmit={handleSaveHashRule}
          footer={(
            <>
              <button type="button" className="secondary" onClick={() => setHashRuleFormOpen(false)}>
                取消
              </button>
              <button type="submit" className="primary">
                保存规则
              </button>
            </>
          )}
        >
          <div className="modal-form-layout dev-toolbox-key-form">
            <div className="dev-toolbox-form-field">
              <label htmlFor="dev-toolbox-hash-rule-remark">规则备注名称 *</label>
              <input
                id="dev-toolbox-hash-rule-remark"
                type="text"
                required
                maxLength={64}
                value={hashRuleForm.remark}
                onChange={event => setHashRuleForm(prev => ({ ...prev, remark: event.target.value }))}
                placeholder="例如：用户密码 MD5 / 接口签名 HMAC"
              />
            </div>

            <div className="dev-toolbox-form-row">
              <div className="dev-toolbox-form-field">
                <label htmlFor="dev-toolbox-hash-rule-algo">摘要算法</label>
                <HashAlgorithmSelect
                  id="dev-toolbox-hash-rule-algo"
                  value={hashRuleForm.algorithm}
                  onChange={algo => setHashRuleForm(prev => ({ ...prev, algorithm: algo }))}
                />
              </div>

              <div className="dev-toolbox-form-field">
                <label htmlFor="dev-toolbox-hash-rule-case">默认输出格式</label>
                <select
                  id="dev-toolbox-hash-rule-case"
                  value={hashRuleForm.algorithm === "md5" ? hashRuleForm.outputCase : (hashRuleForm.outputCase === "upper" || hashRuleForm.outputCase === "upper16" ? "upper" : "lower")}
                  onChange={event => setHashRuleForm(prev => ({ ...prev, outputCase: event.target.value as HashOutputCase }))}
                >
                  <option value="lower">完整小写</option>
                  <option value="upper">完整大写</option>
                  {hashRuleForm.algorithm === "md5" && <option value="lower16">16 位小写</option>}
                  {hashRuleForm.algorithm === "md5" && <option value="upper16">16 位大写</option>}
                </select>
              </div>
            </div>

            {(() => {
              const meta = HASH_ALGORITHM_META[hashRuleForm.algorithm];
              if (!meta) return null;
              const isDanger = meta.status === "broken" || meta.status === "legacy";
              return (
                <div className={`dev-toolbox-algo-alert ${isDanger ? "is-danger" : "is-info"}`} role={isDanger ? "alert" : "note"}>
                  <span className="dev-toolbox-algo-alert-icon" aria-hidden="true">
                    {isDanger ? <AlertTriangle size={14} /> : <ShieldCheck size={14} />}
                  </span>
                  <div className="dev-toolbox-algo-alert-body">
                    <strong>
                      {meta.status === "broken"
                        ? `安全警告：${meta.label} 已被攻破`
                        : meta.status === "legacy"
                          ? `安全提示：${meta.label} 已不推荐`
                          : `${meta.label} 说明`}
                    </strong>
                    <span>{meta.hint}</span>
                  </div>
                </div>
              );
            })()}

            <div className="dev-toolbox-form-row">
              <div className="dev-toolbox-form-field">
                <label htmlFor="dev-toolbox-hash-rule-salt-mode">
                  {isHmacAlgorithm(hashRuleForm.algorithm) ? "签名模式" : "加盐方式"}
                </label>
                {isHmacAlgorithm(hashRuleForm.algorithm) ? (
                  <select id="dev-toolbox-hash-rule-salt-mode" value="hmac" disabled>
                    <option value="hmac">HMAC 密钥</option>
                  </select>
                ) : (
                  <select
                    id="dev-toolbox-hash-rule-salt-mode"
                    value={hashRuleForm.saltMode}
                    onChange={event => setHashRuleForm(prev => ({ ...prev, saltMode: event.target.value as DevToolboxSaltMode }))}
                  >
                    <option value="none">不加盐（纯摘要）</option>
                    <option value="suffix">后缀加盐（hash(原文 + 盐)）</option>
                    <option value="prefix">前缀加盐（hash(盐 + 原文)）</option>
                    <option value="double_suffix">二次加盐（hash(hash(原文) + 盐)）</option>
                  </select>
                )}
              </div>

              <div className="dev-toolbox-form-field">
                <label htmlFor="dev-toolbox-hash-rule-salt">
                  {isHmacAlgorithm(hashRuleForm.algorithm) ? "HMAC 密钥 *" : "盐值 Salt"}
                </label>
                <SecretField
                  id="dev-toolbox-hash-rule-salt"
                  secretLabel={isHmacAlgorithm(hashRuleForm.algorithm) ? "HMAC 密钥" : "盐值"}
                  value={hashRuleForm.salt}
                  disabled={!isHmacAlgorithm(hashRuleForm.algorithm) && hashRuleForm.saltMode === "none"}
                  onChange={event => setHashRuleForm(prev => ({ ...prev, salt: event.target.value }))}
                  placeholder={
                    !isHmacAlgorithm(hashRuleForm.algorithm) && hashRuleForm.saltMode === "none"
                      ? "当前为不加盐模式"
                      : hashRuleForm.id
                        ? "留空保留原值"
                        : "输入盐值或密钥…"
                  }
                  reveal={hashRuleForm.id
                    ? async () => hashRules.find(item => item.id === hashRuleForm.id)?.salt ?? ""
                    : undefined}
                />
              </div>
            </div>

            <label className="dev-toolbox-checkbox">
              <input
                type="checkbox"
                checked={hashRuleForm.isDefault}
                onChange={event => setHashRuleForm(prev => ({ ...prev, isDefault: event.target.checked }))}
              />
              <span>设为默认规则</span>
            </label>

            {hashRuleFormError && <p className="dev-toolbox-error" role="alert">{hashRuleFormError}</p>}
          </div>
        </SharedDialog>
      )}

      {historyDialogOpen && (
        <SharedDialog
          title="AES 加解密历史记录"
          subtitle="仅保留最近 50 条本地操作记录，可一键回填或复制"
          size="large"
          onClose={() => setHistoryDialogOpen(false)}
          footer={(
            <>
              {aesHistory.length > 0 && (
                <button type="button" className="secondary" onClick={clearHistoryRecords}>
                  清空记录
                </button>
              )}
              <button type="button" className="secondary" onClick={() => setHistoryDialogOpen(false)}>
                关闭
              </button>
            </>
          )}
        >
          <div className="dev-toolbox-rules-modal">
            {aesHistory.length === 0 ? (
              <div className="dev-toolbox-empty-card">
                <p>暂无加解密历史记录</p>
                <span>执行加密或解密后，系统会自动在此记录规则、输入与结果摘要。</span>
              </div>
            ) : (
              <div className="dev-toolbox-table-wrap is-modal-list">
                <table className="dev-toolbox-table">
                  <thead>
                    <tr>
                      <th>时间 / 规则</th>
                      <th>模式</th>
                      <th>输入</th>
                      <th>结果</th>
                      <th className="is-actions">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {aesHistory.map(item => (
                      <tr key={item.id}>
                        <td>
                          <div className="dev-toolbox-rule-meta-cell">
                            <strong>{item.ruleName}</strong>
                            <small>{formatHistoryTime(item.createdAt)}</small>
                          </div>
                        </td>
                        <td>
                          <div className="dev-toolbox-rule-meta-cell">
                            <span>{item.mode === "encrypt" ? "加密" : "解密"}{item.batch ? " · 批量" : ""}</span>
                            <small>{algorithmLabel(item.algorithm)} · {outputFormatLabel(item.format)}</small>
                          </div>
                        </td>
                        <td className="is-mono dev-toolbox-history-cell">{item.input}</td>
                        <td className="is-mono dev-toolbox-history-cell">{item.output}</td>
                        <td className="is-actions">
                          <div className="dev-toolbox-row-actions">
                            <button
                              type="button"
                              className="dev-toolbox-btn"
                              onClick={() => applyHistoryRecord(item)}
                            >
                              回填
                            </button>
                            <button
                              type="button"
                              className="dev-toolbox-icon-btn"
                              title="复制结果"
                              onClick={() => void copyText(`hist-${item.id}`, item.output)}
                            >
                              {copiedFlag === `hist-${item.id}` ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                            </button>
                            <button
                              type="button"
                              className="dev-toolbox-icon-btn is-danger"
                              title="删除记录"
                              onClick={() => removeHistoryRecord(item.id)}
                            >
                              <Trash2 size={13} aria-hidden="true" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </SharedDialog>
      )}

      {rulesDialogOpen && (
        <SharedDialog
          title="AES 规则管理"
          subtitle="统一管理 AES（GCM / CBC / CTR / ECB）秘钥与 IV / Nonce 规则，秘钥在本机加密存储"
          size="large"
          onClose={() => setRulesDialogOpen(false)}
          footer={(
            <button type="button" className="secondary" onClick={() => setRulesDialogOpen(false)}>
              关闭
            </button>
          )}
        >
          <div className="dev-toolbox-rules-modal">
            <div className="dev-toolbox-rules-bar">
              <div className="dev-toolbox-search-box">
                <Search size={14} aria-hidden="true" />
                <input
                  type="search"
                  aria-label="搜索规则"
                  value={ruleSearch}
                  onChange={event => setRuleSearch(event.target.value)}
                  placeholder="搜索规则名称、算法或输出格式…"
                />
              </div>
              <button type="button" className="dev-toolbox-btn" onClick={() => setAesTransferOpen(true)}>
                <Upload size={14} aria-hidden="true" />
                <span>导入 / 导出</span>
              </button>
              <button type="button" className="dev-toolbox-btn is-primary" onClick={openCreateKeyDialog}>
                <Plus size={14} aria-hidden="true" />
                <span>新建规则</span>
              </button>
            </div>

            {keysLoading ? (
              <p className="dev-toolbox-empty">正在读取规则列表…</p>
            ) : filteredKeys.length === 0 ? (
              <div className="dev-toolbox-empty-card">
                <p>{keys.length === 0 ? "尚未添加任何规则" : "没有匹配的规则"}</p>
                <span>{keys.length === 0 ? "点击右上角“新建规则”录入备注、算法、Key 与 IV。" : "请尝试调整搜索关键词。"}</span>
              </div>
            ) : (
              <div className="dev-toolbox-table-wrap is-modal-list">
                <table className="dev-toolbox-table">
                  <thead>
                    <tr>
                      <th>规则名称</th>
                      <th>算法 / 格式</th>
                      <th>Key / IV 预览</th>
                      <th className="is-actions">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredKeys.map(item => {
                      const isCurrent = selectedKey?.id === item.id;
                      return (
                        <tr key={item.id} className={isCurrent ? "is-active-row" : undefined}>
                          <td>
                            <div className="dev-toolbox-rule-name-cell">
                              <strong>{item.remark}</strong>
                              {isCurrent && <span className="dev-toolbox-badge is-current">当前使用</span>}
                              {item.isDefault && <span className="dev-toolbox-badge is-default">默认</span>}
                            </div>
                          </td>
                          <td>
                            <div className="dev-toolbox-rule-meta-cell">
                              <span className="dev-toolbox-algo-cell">
                                <span>{algorithmLabel(item.algorithm)}</span>
                                {AES_ALGORITHM_META[item.algorithm]?.status === "broken" && (
                                  <span className="dev-toolbox-badge is-danger">不安全</span>
                                )}
                                {AES_ALGORITHM_META[item.algorithm]?.status === "recommended" && (
                                  <span className="dev-toolbox-badge is-current">推荐</span>
                                )}
                              </span>
                              <small>{outputFormatLabel(item.outputFormat)}</small>
                            </div>
                          </td>
                          <td className="is-mono">
                            <div className="dev-toolbox-rule-preview-cell">
                              <span>Key: {item.keyPreview}</span>
                              <span>IV: {item.ivPreview}</span>
                            </div>
                          </td>
                          <td className="is-actions">
                            <div className="dev-toolbox-row-actions">
                              {!isCurrent && (
                                <button
                                  type="button"
                                  className="dev-toolbox-btn"
                                  onClick={() => {
                                    selectRule(item.id);
                                    setRulesDialogOpen(false);
                                  }}
                                >
                                  选用
                                </button>
                              )}
                              {!item.isDefault && (
                                <button
                                  type="button"
                                  className="dev-toolbox-icon-btn"
                                  title="设为默认规则"
                                  onClick={() => void handleSetDefault(item)}
                                >
                                  <Star size={13} aria-hidden="true" />
                                </button>
                              )}
                              <button
                                type="button"
                                className="dev-toolbox-icon-btn"
                                title="编辑规则"
                                onClick={() => openEditKeyDialog(item)}
                              >
                                <Edit3 size={13} aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                className="dev-toolbox-icon-btn is-danger"
                                title="删除规则"
                                onClick={() => void handleDeleteKey(item)}
                              >
                                <Trash2 size={13} aria-hidden="true" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </SharedDialog>
      )}

      {keyDialogOpen && (
        <SharedDialog
          title={keyForm.id ? "编辑 AES 规则" : "新建 AES 规则"}
          subtitle="秘钥与 IV 将使用本机加密存储，仅在您点击回显按钮时解密展示"
          size="small"
          onClose={() => setKeyDialogOpen(false)}
          onSubmit={handleSaveKey}
          footer={(
            <>
              <button type="button" className="secondary" onClick={() => setKeyDialogOpen(false)}>
                取消
              </button>
              <button type="submit" className="primary" disabled={keyFormSaving}>
                {keyFormSaving ? "保存中…" : "保存规则"}
              </button>
            </>
          )}
        >
          <div className="modal-form-layout dev-toolbox-key-form">
            <div className="dev-toolbox-form-field">
              <label htmlFor="dev-toolbox-rule-remark">规则备注名称 *</label>
              <input
                id="dev-toolbox-rule-remark"
                type="text"
                required
                maxLength={64}
                value={keyForm.remark}
                onChange={event => setKeyForm(prev => ({ ...prev, remark: event.target.value }))}
                placeholder="例如：生产环境 / 测试环境 / 业务 A"
              />
            </div>

            <div className="dev-toolbox-form-row">
              <div className="dev-toolbox-form-field">
                <label htmlFor="dev-toolbox-rule-algo">AES 算法</label>
                <AesAlgorithmSelect
                  id="dev-toolbox-rule-algo"
                  value={keyForm.algorithm}
                  onChange={algo => setKeyForm(prev => ({ ...prev, algorithm: algo }))}
                />
              </div>

              <div className="dev-toolbox-form-field">
                <label htmlFor="dev-toolbox-rule-format">默认输出格式</label>
                <select
                  id="dev-toolbox-rule-format"
                  value={keyForm.outputFormat}
                  onChange={event => setKeyForm(prev => ({ ...prev, outputFormat: event.target.value as DevToolboxOutputFormat }))}
                >
                  <option value="hex_upper">大写 Hex</option>
                  <option value="hex_lower">小写 Hex</option>
                  <option value="base64">Base64</option>
                </select>
              </div>
            </div>

            {(() => {
              const meta = AES_ALGORITHM_META[keyForm.algorithm];
              if (!meta) return null;
              const isDanger = meta.status === "broken";
              return (
                <div className={`dev-toolbox-algo-alert ${isDanger ? "is-danger" : "is-info"}`} role={isDanger ? "alert" : "note"}>
                  <span className="dev-toolbox-algo-alert-icon" aria-hidden="true">
                    {isDanger ? <AlertTriangle size={14} /> : <ShieldCheck size={14} />}
                  </span>
                  <div className="dev-toolbox-algo-alert-body">
                    <strong>
                      {isDanger ? `安全警告：${meta.label} 不安全` : `${meta.label} 说明`}
                    </strong>
                    <span>{meta.hint}</span>
                  </div>
                </div>
              );
            })()}

            <div className="dev-toolbox-form-row">
              <div className="dev-toolbox-form-field">
                <label htmlFor="dev-toolbox-rule-key-enc">Key 编码</label>
                <select
                  id="dev-toolbox-rule-key-enc"
                  value={keyForm.keyEncoding}
                  onChange={event => setKeyForm(prev => ({ ...prev, keyEncoding: event.target.value as DevToolboxKeyEncoding }))}
                >
                  <option value="hex">Hex（{keyBytesHint * 2} 位十六进制）</option>
                  <option value="utf8">UTF-8（{keyBytesHint} 字节文本）</option>
                </select>
              </div>

              <div className="dev-toolbox-form-field">
                <label htmlFor="dev-toolbox-rule-key">秘钥 Key {keyForm.id ? "（留空保持不变）" : "*"}</label>
                <SecretField
                  id="dev-toolbox-rule-key"
                  secretLabel="AES Key"
                  value={keyForm.key}
                  onChange={event => setKeyForm(prev => ({ ...prev, key: event.target.value }))}
                  placeholder={keyForm.id ? "留空则保留当前已保存的 Key" : `输入 ${keyForm.keyEncoding === "hex" ? `${keyBytesHint * 2} 位 Hex` : `${keyBytesHint} 字节 UTF-8`}`}
                  reveal={keyForm.id ? async () => (await revealDevToolboxAesKey(keyForm.id!)).key : undefined}
                />
              </div>
            </div>

            {(() => {
              const ivBytes = AES_ALGORITHM_META[keyForm.algorithm]?.ivBytes ?? 16;
              if (ivBytes === 0) {
                return null;
              }
              const isGcm = ivBytes === 12;
              return (
                <>
                  <div className="dev-toolbox-form-row">
                    <div className="dev-toolbox-form-field">
                      <label htmlFor="dev-toolbox-rule-iv-enc">{isGcm ? "Nonce 编码" : "IV 编码"}</label>
                      <select
                        id="dev-toolbox-rule-iv-enc"
                        value={keyForm.ivEncoding}
                        onChange={event => setKeyForm(prev => ({ ...prev, ivEncoding: event.target.value as DevToolboxKeyEncoding }))}
                      >
                        <option value="hex">Hex（{ivBytes * 2} 位十六进制）</option>
                        <option value="utf8">UTF-8（{ivBytes} 字节文本）</option>
                      </select>
                    </div>

                    <div className="dev-toolbox-form-field">
                      <label htmlFor="dev-toolbox-rule-iv">
                        {isGcm ? "Nonce 随机数（可选，12 字节全零可留空）" : "IV 偏移量（可选，全零 IV 可留空）"}
                      </label>
                      <SecretField
                        id="dev-toolbox-rule-iv"
                        secretLabel={isGcm ? "AES Nonce" : "AES IV"}
                        value={keyForm.iv}
                        disabled={keyForm.clearIv}
                        onChange={event => setKeyForm(prev => ({ ...prev, iv: event.target.value }))}
                        placeholder={keyForm.id ? (isGcm ? "留空保持原 Nonce；勾选下方可清空" : "留空保持原 IV；勾选下方可清空") : `可选，留空默认 ${ivBytes} 字节全零`}
                        reveal={keyForm.id ? async () => (await revealDevToolboxAesKey(keyForm.id!)).iv : undefined}
                      />
                    </div>
                  </div>

                  {keyForm.id && (
                    <label className="dev-toolbox-checkbox">
                      <input
                        type="checkbox"
                        checked={keyForm.clearIv}
                        onChange={event => setKeyForm(prev => ({ ...prev, clearIv: event.target.checked, iv: "" }))}
                      />
                      <span>{isGcm ? "清空已保存的 Nonce（改用全零 Nonce）" : "清空已保存的 IV（改用全零 IV）"}</span>
                    </label>
                  )}
                </>
              );
            })()}

            <label className="dev-toolbox-checkbox">
              <input
                type="checkbox"
                checked={keyForm.isDefault}
                onChange={event => setKeyForm(prev => ({ ...prev, isDefault: event.target.checked }))}
              />
              <span>设为默认规则</span>
            </label>

            {keyFormError && <p className="dev-toolbox-error" role="alert">{keyFormError}</p>}
          </div>
        </SharedDialog>
      )}

      {aesTransferOpen && (
        <PlainTransferDialog
          title="AES 规则"
          rows={keys.map(item => ({
            id: String(item.id),
            title: item.remark,
            detail: `${algorithmLabel(item.algorithm)} · Key ${item.keyEncoding.toUpperCase()} · ${outputFormatLabel(item.outputFormat)}${item.hasIv ? " · 含 IV" : " · 全零 IV"}`,
          }))}
          prepareImport={prepareAesRulesImport}
          importSelected={importAesRules}
          exportSelected={exportAesRules}
          onClose={() => { pendingAesImportRef.current = null; setAesTransferOpen(false); }}
          onDone={message => { setAesTransferOpen(false); setTransferNotice(message); }}
        />
      )}

      {hashTransferOpen && (
        <PlainTransferDialog
          title="摘要规则"
          rows={hashRules.map(item => ({
            id: item.id,
            title: item.remark,
            detail: `${hashAlgorithmLabel(item.algorithm)} · ${saltModeLabel(item.algorithm, item.saltMode)} · ${outputCaseLabel(item.algorithm, item.outputCase)}`,
          }))}
          prepareImport={prepareHashRulesImport}
          importSelected={importHashRules}
          exportSelected={exportHashRules}
          onClose={() => { pendingHashImportRef.current = null; setHashTransferOpen(false); }}
          onDone={message => { setHashTransferOpen(false); setTransferNotice(message); }}
        />
      )}

      <ToastNotice message={transferNotice} onDismiss={() => setTransferNotice("")} />
    </section>
  );
}
