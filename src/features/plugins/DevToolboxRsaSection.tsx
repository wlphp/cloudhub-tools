import { useCallback, useEffect, useId, useMemo, useRef, useState, type DragEvent, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  ArrowDown,
  Check,
  Copy,
  Download,
  Edit3,
  FileKey2,
  History,
  KeyRound,
  Lock,
  LockKeyhole,
  Plus,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Star,
  Trash2,
  Unlock,
  Upload,
} from "lucide-react";
import { platformErrorMessage, runningInTauri } from "../../platform/api";
import { useDialogDocument } from "../../shared/DialogDocument";
import { SharedDialog } from "../../shared/SharedDialog";
import {
  deleteDevToolboxRsaKey,
  exportDevToolboxPlainJsonFile,
  exportDevToolboxPlainTextFile,
  generateDevToolboxRsaKeypair,
  listDevToolboxRsaKeys,
  readDevToolboxRsaKeyFiles,
  revealDevToolboxRsaKey,
  saveDevToolboxRsaKey,
  setDefaultDevToolboxRsaKey,
  transformDevToolboxRsa,
  verifyDevToolboxRsa,
  type DevToolboxAsymmetricKeyAlgorithm,
  type DevToolboxRsaEncryptionPadding,
  type DevToolboxRsaKeyBits,
  type DevToolboxRsaKeyFilesResult,
  type DevToolboxRsaKeySummary,
  type DevToolboxRsaOutputFormat,
  type DevToolboxRsaSignatureScheme,
  type DevToolboxRsaVerifyResult,
} from "../../platform/clients/devToolbox";

type RsaWorkspaceMode = "crypto" | "sign";

const LAST_RSA_RULE_STORAGE_KEY = "cloudhub.dev-toolbox.last-rsa-rule-id";
const RSA_HISTORY_STORAGE_KEY = "cloudhub.dev-toolbox.rsa-history";
const MAX_RSA_HISTORY = 50;

const VALID_KEY_ALGORITHMS: DevToolboxAsymmetricKeyAlgorithm[] = ["rsa", "ecdsa-p256", "ecdsa-p384", "ed25519"];
const VALID_RSA_BITS: DevToolboxRsaKeyBits[] = [1024, 2048, 3072, 4096];
const VALID_RSA_PADDINGS: DevToolboxRsaEncryptionPadding[] = ["pkcs1v15", "oaep-sha1", "oaep-sha256"];
const VALID_RSA_SCHEMES: DevToolboxRsaSignatureScheme[] = [
  "pkcs1v15-sha256",
  "pkcs1v15-sha1",
  "pkcs1v15-sha512",
  "pss-sha256",
];
const VALID_ECDSA_P256_SCHEMES: DevToolboxRsaSignatureScheme[] = ["ecdsa-sha256-asn1", "ecdsa-sha256-p1363"];
const VALID_ECDSA_P384_SCHEMES: DevToolboxRsaSignatureScheme[] = ["ecdsa-sha384-asn1", "ecdsa-sha384-p1363"];
const VALID_ED25519_SCHEMES: DevToolboxRsaSignatureScheme[] = ["ed25519"];
const VALID_RSA_FORMATS: DevToolboxRsaOutputFormat[] = ["base64", "hex_upper", "hex_lower"];

function normalizeKeyAlgorithm(value?: string | null): DevToolboxAsymmetricKeyAlgorithm {
  const normalized = (value ?? "rsa").trim().toLowerCase();
  if (VALID_KEY_ALGORITHMS.includes(normalized as DevToolboxAsymmetricKeyAlgorithm)) {
    return normalized as DevToolboxAsymmetricKeyAlgorithm;
  }
  return "rsa";
}

function defaultBitsForAlgorithm(alg: DevToolboxAsymmetricKeyAlgorithm): DevToolboxRsaKeyBits {
  switch (alg) {
    case "ecdsa-p256":
      return 256;
    case "ecdsa-p384":
      return 384;
    case "ed25519":
      return 255;
    case "rsa":
    default:
      return 2048;
  }
}

function defaultPaddingForAlgorithm(alg: DevToolboxAsymmetricKeyAlgorithm): DevToolboxRsaEncryptionPadding {
  return alg === "rsa" ? "pkcs1v15" : "none";
}

function validSchemesForAlgorithm(alg: DevToolboxAsymmetricKeyAlgorithm): DevToolboxRsaSignatureScheme[] {
  switch (alg) {
    case "ecdsa-p256":
      return VALID_ECDSA_P256_SCHEMES;
    case "ecdsa-p384":
      return VALID_ECDSA_P384_SCHEMES;
    case "ed25519":
      return VALID_ED25519_SCHEMES;
    case "rsa":
    default:
      return VALID_RSA_SCHEMES;
  }
}

function defaultSchemeForAlgorithm(alg: DevToolboxAsymmetricKeyAlgorithm): DevToolboxRsaSignatureScheme {
  return validSchemesForAlgorithm(alg)[0];
}

function formatAlgorithmLabel(alg: DevToolboxAsymmetricKeyAlgorithm): string {
  switch (alg) {
    case "ecdsa-p256":
      return "ECDSA P-256";
    case "ecdsa-p384":
      return "ECDSA P-384";
    case "ed25519":
      return "Ed25519";
    case "rsa":
    default:
      return "RSA";
  }
}


interface RsaHistoryEntry {
  id: string;
  action: "encrypt" | "decrypt" | "sign" | "verify";
  ruleRemark: string;
  ruleSummary: string;
  input: string;
  output: string;
  createdAt: number;
}

interface PlainRsaRuleRecord {
  remark: string;
  keyAlgorithm?: DevToolboxAsymmetricKeyAlgorithm;
  keyBits: DevToolboxRsaKeyBits;
  encryptionPadding: DevToolboxRsaEncryptionPadding;
  signatureScheme: DevToolboxRsaSignatureScheme;
  outputFormat: DevToolboxRsaOutputFormat;
  publicKeyPem: string;
  privateKeyPem: string;
  isDefault: boolean;
}

interface RsaRuleFormState {
  id?: number;
  remark: string;
  keyAlgorithm: DevToolboxAsymmetricKeyAlgorithm;
  keyBits: DevToolboxRsaKeyBits;
  encryptionPadding: DevToolboxRsaEncryptionPadding;
  signatureScheme: DevToolboxRsaSignatureScheme;
  outputFormat: DevToolboxRsaOutputFormat;
  publicKeyPem: string;
  privateKeyPem: string;
  hasExistingPrivateKey: boolean;
  isDefault: boolean;
}

const RSA_KEY_FILE_MAX_COUNT = 6;
const RSA_KEY_FILE_MAX_BYTES = 256 * 1024;

function wrapPemBlock(label: string, compactBase64: string): string {
  const lines: string[] = [];
  for (let i = 0; i < compactBase64.length; i += 64) {
    lines.push(compactBase64.slice(i, i + 64));
  }
  return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----`;
}

function extractPemBlocks(content: string): Array<{ label: string; block: string }> {
  const blocks: Array<{ label: string; block: string }> = [];
  const normalized = content.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  let currentLabel: string | null = null;
  let currentLines: string[] = [];
  for (const rawLine of normalized.split("\n")) {
    const line = rawLine.trim();
    if (!currentLabel) {
      const match = /^-----BEGIN ([A-Z0-9 _-]+)-----$/.exec(line);
      if (match) {
        currentLabel = match[1].trim();
        currentLines = [line];
      }
    } else {
      currentLines.push(line);
      if (line === `-----END ${currentLabel}-----`) {
        blocks.push({ label: currentLabel, block: currentLines.join("\n") });
        currentLabel = null;
        currentLines = [];
      }
    }
  }
  return blocks;
}

function base64ToArrayBuffer(b64: string): ArrayBuffer | null {
  try {
    const binary = window.atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes.buffer;
  } catch {
    return null;
  }
}

async function inspectWebCryptoAsymmetricKey(
  format: "spki" | "pkcs8",
  compactBase64: string,
): Promise<{ ok: boolean; algorithm: DevToolboxAsymmetricKeyAlgorithm | null; bits: DevToolboxRsaKeyBits | null }> {
  if (!window.crypto?.subtle) return { ok: false, algorithm: null, bits: null };
  const buffer = base64ToArrayBuffer(compactBase64);
  if (!buffer) return { ok: false, algorithm: null, bits: null };
  const usages: KeyUsage[] = format === "spki" ? ["verify"] : ["sign"];
  try {
    const key = await window.crypto.subtle.importKey(
      format,
      buffer,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      usages,
    );
    const modulusLength = (key.algorithm as RsaHashedKeyAlgorithm).modulusLength;
    const bits = VALID_RSA_BITS.includes(modulusLength as DevToolboxRsaKeyBits)
      ? (modulusLength as DevToolboxRsaKeyBits)
      : null;
    return { ok: true, algorithm: "rsa", bits };
  } catch {
    // 继续尝试椭圆曲线
  }
  const eccAttempts: Array<{
    alg: DevToolboxAsymmetricKeyAlgorithm;
    bits: DevToolboxRsaKeyBits;
    params: EcKeyImportParams | AlgorithmIdentifier;
  }> = [
    { alg: "ecdsa-p256", bits: 256, params: { name: "ECDSA", namedCurve: "P-256" } },
    { alg: "ecdsa-p384", bits: 384, params: { name: "ECDSA", namedCurve: "P-384" } },
    { alg: "ed25519", bits: 255, params: { name: "Ed25519" } },
  ];
  for (const attempt of eccAttempts) {
    try {
      await window.crypto.subtle.importKey(format, buffer, attempt.params, false, usages);
      return { ok: true, algorithm: attempt.alg, bits: attempt.bits };
    } catch {
      // 尝试下一个曲线
    }
  }
  return { ok: false, algorithm: null, bits: null };
}

async function parseBrowserRsaKeyFiles(files: File[]): Promise<DevToolboxRsaKeyFilesResult> {
  if (files.length === 0) throw new Error("未收到可识别的密钥文件");
  if (files.length > RSA_KEY_FILE_MAX_COUNT) {
    throw new Error(`单次最多拖入 ${RSA_KEY_FILE_MAX_COUNT} 个文件`);
  }

  let keyAlgorithm: DevToolboxAsymmetricKeyAlgorithm | null = null;
  let publicKeyPem: string | null = null;
  let privateKeyPem: string | null = null;
  let keyBits: DevToolboxRsaKeyBits | null = null;
  let publicFile: string | null = null;
  let privateFile: string | null = null;
  const warnings: string[] = [];

  for (const file of files) {
    const fileName = file.name || "文件";
    if (file.size > RSA_KEY_FILE_MAX_BYTES) {
      warnings.push(`${fileName}：文件超过 256 KB，已跳过`);
      continue;
    }
    const content = (await file.text()).replace(/^\uFEFF/, "");
    const blocks = extractPemBlocks(content);
    let matchedThisFile = false;

    if (blocks.length > 0) {
      for (const { label, block } of blocks) {
        const upper = label.toUpperCase();
        if (upper === "ENCRYPTED PRIVATE KEY" || block.includes("ENCRYPTED")) {
          warnings.push(`${fileName}：暂不支持带口令加密的私钥 PEM，请先解密为明文 PKCS#8 / PKCS#1`);
          continue;
        }
        const body = block
          .split("\n")
          .filter((line) => !line.startsWith("-----"))
          .join("")
          .replace(/\s+/g, "");
        if (upper === "PUBLIC KEY" || upper === "RSA PUBLIC KEY") {
          publicKeyPem = block;
          publicFile = fileName;
          matchedThisFile = true;
          if (upper === "PUBLIC KEY") {
            const inspected = await inspectWebCryptoAsymmetricKey("spki", body);
            if (inspected.algorithm) keyAlgorithm = inspected.algorithm;
            if (inspected.bits) keyBits = inspected.bits;
          } else {
            keyAlgorithm = "rsa";
          }
          continue;
        }
        if (upper === "PRIVATE KEY" || upper === "RSA PRIVATE KEY") {
          privateKeyPem = block;
          privateFile = fileName;
          matchedThisFile = true;
          if (upper === "PRIVATE KEY") {
            const inspected = await inspectWebCryptoAsymmetricKey("pkcs8", body);
            if (inspected.algorithm) keyAlgorithm = inspected.algorithm;
            if (inspected.bits) keyBits = inspected.bits;
          } else {
            keyAlgorithm = "rsa";
          }
          continue;
        }
        if (upper === "EC PRIVATE KEY") {
          warnings.push(`${fileName}：检测到 SEC1 EC PRIVATE KEY，请转换为 PKCS#8 格式（openssl pkcs8 -topk8 -nocrypt）后导入`);
          continue;
        }
        if (upper === "CERTIFICATE") {
          warnings.push(`${fileName}：检测到 X.509 证书，请导入公钥 PEM（PUBLIC KEY）或私钥 PEM（PRIVATE KEY）`);
        }
      }
    } else {
      const compact = content.replace(/\s+/g, "");
      if (compact.length >= 40 && /^[A-Za-z0-9+/=]+$/.test(compact)) {
        const spki = await inspectWebCryptoAsymmetricKey("spki", compact);
        if (spki.ok) {
          publicKeyPem = wrapPemBlock("PUBLIC KEY", compact);
          publicFile = fileName;
          if (spki.algorithm) keyAlgorithm = spki.algorithm;
          if (spki.bits) keyBits = spki.bits;
          matchedThisFile = true;
        } else {
          const pkcs8 = await inspectWebCryptoAsymmetricKey("pkcs8", compact);
          if (pkcs8.ok) {
            privateKeyPem = wrapPemBlock("PRIVATE KEY", compact);
            privateFile = fileName;
            if (pkcs8.algorithm) keyAlgorithm = pkcs8.algorithm;
            if (pkcs8.bits) keyBits = pkcs8.bits;
            matchedThisFile = true;
          }
        }
      }
    }

    if (!matchedThisFile && !warnings.some((item) => item.startsWith(`${fileName}：`))) {
      warnings.push(`${fileName}：未识别到有效的 RSA / 椭圆曲线公钥或私钥内容`);
    }
  }

  if (!publicKeyPem && !privateKeyPem) {
    throw new Error(warnings.length > 0 ? warnings.join("；") : "未识别到有效的 RSA / 椭圆曲线公钥或私钥 PEM 文件");
  }

  return { keyAlgorithm, publicKeyPem, privateKeyPem, keyBits, publicFile, privateFile, warnings };
}

function RsaIconActionButton({
  tip,
  danger = false,
  onClick,
  children,
}: {
  tip: string;
  danger?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  const ownerDoc = useDialogDocument();
  const id = useId();
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const [coords, setCoords] = useState<{ left: number; top: number; placement: "top" | "bottom" } | null>(null);

  const show = () => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const placement = rect.top > 46 ? "top" : "bottom";
    const viewWidth = ownerDoc.defaultView?.innerWidth ?? window.innerWidth;
    const centerX = rect.left + rect.width / 2;
    setCoords({
      left: Math.max(48, Math.min(centerX, viewWidth - 48)),
      top: placement === "top" ? rect.top - 7 : rect.bottom + 7,
      placement,
    });
  };

  const hide = () => setCoords(null);

  useEffect(() => {
    if (!coords) return;
    const view = ownerDoc.defaultView ?? window;
    view.addEventListener("scroll", hide, true);
    view.addEventListener("resize", hide);
    return () => {
      view.removeEventListener("scroll", hide, true);
      view.removeEventListener("resize", hide);
    };
  }, [coords, ownerDoc]);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`dev-toolbox-icon-btn${danger ? " is-danger" : ""}`}
        aria-label={tip}
        aria-describedby={coords ? id : undefined}
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocus={show}
        onBlur={hide}
        onClick={() => {
          hide();
          onClick();
        }}
      >
        {children}
      </button>
      {coords
        ? createPortal(
            <div
              id={id}
              role="tooltip"
              className={`dev-toolbox-floating-tip is-${coords.placement}`}
              style={{ left: coords.left, top: coords.top }}
            >
              {tip}
            </div>,
            ownerDoc.body,
          )
        : null}
    </>
  );
}

function loadRsaHistory(): RsaHistoryEntry[] {
  try {
    const raw = window.localStorage.getItem(RSA_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveRsaHistory(entries: RsaHistoryEntry[]) {
  try {
    window.localStorage.setItem(RSA_HISTORY_STORAGE_KEY, JSON.stringify(entries.slice(0, MAX_RSA_HISTORY)));
  } catch {
    // 忽略本地存储写入失败
  }
}

function formatPaddingLabel(padding: DevToolboxRsaEncryptionPadding): string {
  switch (padding) {
    case "pkcs1v15":
      return "PKCS1 v1.5";
    case "oaep-sha1":
      return "OAEP-SHA1";
    case "oaep-sha256":
      return "OAEP-SHA256";
    case "none":
      return "仅签名/验签";
  }
}

function formatSchemeLabel(scheme: DevToolboxRsaSignatureScheme): string {
  switch (scheme) {
    case "pkcs1v15-sha256":
      return "RSA2 (SHA256)";
    case "pkcs1v15-sha1":
      return "RSA (SHA1)";
    case "pkcs1v15-sha512":
      return "RSA-SHA512";
    case "pss-sha256":
      return "PSS-SHA256";
    case "ecdsa-sha256-asn1":
      return "ECDSA-SHA256 (DER)";
    case "ecdsa-sha256-p1363":
      return "ES256 (P1363)";
    case "ecdsa-sha384-asn1":
      return "ECDSA-SHA384 (DER)";
    case "ecdsa-sha384-p1363":
      return "ES384 (P1363)";
    case "ed25519":
      return "Ed25519 (EdDSA)";
  }
}

function formatOutputLabel(format: DevToolboxRsaOutputFormat): string {
  switch (format) {
    case "base64":
      return "Base64";
    case "hex_upper":
      return "大写 Hex";
    case "hex_lower":
      return "小写 Hex";
  }
}

function formatRuleSpec(rule: DevToolboxRsaKeySummary): string {
  const alg = normalizeKeyAlgorithm(rule.keyAlgorithm);
  if (alg === "rsa") {
    return `RSA ${rule.keyBits}位 · ${formatPaddingLabel(rule.encryptionPadding)} · ${formatSchemeLabel(rule.signatureScheme)} · ${formatOutputLabel(rule.outputFormat)}`;
  }
  return `${formatAlgorithmLabel(alg)} · ${formatSchemeLabel(rule.signatureScheme)} · ${formatOutputLabel(rule.outputFormat)}`;
}

function formatHistoryTime(ts: number): string {
  return new Date(ts).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function createEmptyForm(isFirst: boolean): RsaRuleFormState {
  return {
    remark: "",
    keyAlgorithm: "rsa",
    keyBits: 2048,
    encryptionPadding: "pkcs1v15",
    signatureScheme: "pkcs1v15-sha256",
    outputFormat: "base64",
    publicKeyPem: "",
    privateKeyPem: "",
    hasExistingPrivateKey: false,
    isDefault: isFirst,
  };
}

export function DevToolboxRsaSection({
  onToast,
}: {
  onToast: (notice: { message: string; tone?: "success" | "error" | "info" }) => void;
}) {
  const [rules, setRules] = useState<DevToolboxRsaKeySummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedRuleId, setSelectedRuleId] = useState<number | null>(null);
  const [workspaceMode, setWorkspaceMode] = useState<RsaWorkspaceMode>("crypto");
  const [batchLines, setBatchLines] = useState(false);

  // 加解密状态
  const [plainInput, setPlainInput] = useState("");
  const [encryptOutput, setEncryptOutput] = useState("");
  const [cipherInput, setCipherInput] = useState("");
  const [decryptOutput, setDecryptOutput] = useState("");

  // 签名验签状态
  const [signInput, setSignInput] = useState("");
  const [signOutput, setSignOutput] = useState("");
  const [verifyInput, setVerifyInput] = useState("");
  const [verifySignature, setVerifySignature] = useState("");
  const [verifyResult, setVerifyResult] = useState<DevToolboxRsaVerifyResult | null>(null);

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // 规则管理弹窗
  const [ruleModalOpen, setRuleModalOpen] = useState(false);
  const [ruleSearch, setRuleSearch] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<RsaRuleFormState>(() => createEmptyForm(false));
  const [generatingKeypair, setGeneratingKeypair] = useState(false);
  const [savingRule, setSavingRule] = useState(false);
  const [keyDropActive, setKeyDropActive] = useState(false);
  const [keyDropBusy, setKeyDropBusy] = useState(false);
  const [keyDropNotice, setKeyDropNotice] = useState<{ tone: "success" | "warn" | "error"; text: string } | null>(null);
  const rsaFormRef = useRef<HTMLFormElement | null>(null);
  const rsaKeyFileInputRef = useRef<HTMLInputElement | null>(null);

  // 导入导出弹窗
  const [transferMode, setTransferMode] = useState<"export" | "import" | null>(null);
  const [transferExportContent, setTransferExportContent] = useState("");
  const [transferImportText, setTransferImportText] = useState("");
  const [transferBusy, setTransferBusy] = useState(false);

  // 历史记录弹窗
  const [historyModalOpen, setHistoryModalOpen] = useState(false);
  const [history, setHistory] = useState<RsaHistoryEntry[]>(() => loadRsaHistory());

  const copiedTimerRef = useRef<number | null>(null);

  const selectedRule = useMemo(
    () => rules.find((item) => item.id === selectedRuleId) ?? null,
    [rules, selectedRuleId],
  );

  const selectedIsEcc = Boolean(selectedRule && normalizeKeyAlgorithm(selectedRule.keyAlgorithm) !== "rsa");

  useEffect(() => {
    if (selectedIsEcc && workspaceMode === "crypto") {
      setWorkspaceMode("sign");
    }
  }, [selectedIsEcc, workspaceMode]);

  const filteredRules = useMemo(() => {
    const q = ruleSearch.trim().toLowerCase();
    if (!q) return rules;
    return rules.filter(
      (item) =>
        item.remark.toLowerCase().includes(q) ||
        formatRuleSpec(item).toLowerCase().includes(q),
    );
  }, [rules, ruleSearch]);

  async function reloadRules(preferId?: number | null) {
    setLoading(true);
    try {
      const list = await listDevToolboxRsaKeys();
      setRules(list);
      let nextId = preferId ?? null;
      if (nextId && !list.some((item) => item.id === nextId)) {
        nextId = null;
      }
      if (!nextId) {
        const stored = Number(window.localStorage.getItem(LAST_RSA_RULE_STORAGE_KEY) || "0");
        if (stored && list.some((item) => item.id === stored)) {
          nextId = stored;
        }
      }
      if (!nextId) {
        const def = list.find((item) => item.isDefault) ?? list[0] ?? null;
        nextId = def ? def.id : null;
      }
      setSelectedRuleId(nextId);
      if (nextId) {
        window.localStorage.setItem(LAST_RSA_RULE_STORAGE_KEY, String(nextId));
      }
    } catch (error) {
      onToast({ message: `加载 RSA 规则失败: ${String(error)}`, tone: "error" });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void reloadRules();
    return () => {
      if (copiedTimerRef.current) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  function handleSelectRule(id: number) {
    setSelectedRuleId(id);
    window.localStorage.setItem(LAST_RSA_RULE_STORAGE_KEY, String(id));
  }

  function pushHistory(entry: Omit<RsaHistoryEntry, "id" | "createdAt">) {
    const next: RsaHistoryEntry[] = [
      {
        ...entry,
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        createdAt: Date.now(),
      },
      ...history,
    ].slice(0, MAX_RSA_HISTORY);
    setHistory(next);
    saveRsaHistory(next);
  }

  async function copyText(text: string, id: string) {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      if (copiedTimerRef.current) window.clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = window.setTimeout(() => setCopiedId(null), 1500);
      onToast({ message: "已复制到剪贴板", tone: "success" });
    } catch {
      onToast({ message: "复制失败，请手动复制", tone: "error" });
    }
  }

  async function handleTransform(mode: "encrypt" | "decrypt" | "sign") {
    if (!selectedRule) {
      onToast({ message: "请先在「规则管理」中新增或选择一条 RSA 规则", tone: "error" });
      return;
    }
    const input = mode === "encrypt" ? plainInput : mode === "decrypt" ? cipherInput : signInput;
    if (!input.trim()) {
      onToast({ message: "请输入待处理内容", tone: "error" });
      return;
    }
    setBusyAction(mode);
    try {
      const res = await transformDevToolboxRsa({
        keyId: selectedRule.id,
        mode,
        input,
        batchLines,
      });
      if (mode === "encrypt") {
        setEncryptOutput(res.output);
      } else if (mode === "decrypt") {
        setDecryptOutput(res.output);
      } else {
        setSignOutput(res.output);
      }
      pushHistory({
        action: mode,
        ruleRemark: selectedRule.remark,
        ruleSummary: formatRuleSpec(selectedRule),
        input,
        output: res.output,
      });
    } catch (error) {
      onToast({ message: String(error), tone: "error" });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleVerify() {
    if (!selectedRule) {
      onToast({ message: "请先在「规则管理」中新增或选择一条 RSA 规则", tone: "error" });
      return;
    }
    if (!verifyInput.trim() || !verifySignature.trim()) {
      onToast({ message: "请同时输入原文和待验证的签名", tone: "error" });
      return;
    }
    setBusyAction("verify");
    try {
      const res = await verifyDevToolboxRsa({
        keyId: selectedRule.id,
        input: verifyInput,
        signature: verifySignature,
      });
      setVerifyResult(res);
      pushHistory({
        action: "verify",
        ruleRemark: selectedRule.remark,
        ruleSummary: formatRuleSpec(selectedRule),
        input: `${verifyInput}\n[签名] ${verifySignature}`,
        output: res.message,
      });
    } catch (error) {
      onToast({ message: String(error), tone: "error" });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleExportPem(item: DevToolboxRsaKeySummary, kind: "public" | "private") {
    try {
      const secret = await revealDevToolboxRsaKey(item.id);
      const pem = kind === "public" ? secret.publicKeyPem : secret.privateKeyPem;
      if (!pem.trim()) {
        onToast?.({
          tone: "error",
          message: `该规则未配置${kind === "public" ? "公钥" : "私钥"}`,
        });
        return;
      }
      const safeName = (item.remark || `rsa_${item.id}`).replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, "_");
      const filename = `${safeName}_${kind === "public" ? "public" : "private"}.pem`;
      const savedPath = await exportDevToolboxPlainJsonFile(filename, pem);
      onToast?.({
        tone: "success",
        message: savedPath ? `已导出到 ${savedPath}` : `已导出 ${filename}`,
      });
    } catch (err) {
      onToast?.({
        tone: "error",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async function handleExportKeypair(item: DevToolboxRsaKeySummary) {
    try {
      const secret = await revealDevToolboxRsaKey(item.id);
      if (!secret.publicKeyPem.trim() || !secret.privateKeyPem.trim()) {
        onToast?.({
          tone: "error",
          message: "该规则未同时配置公钥和私钥，无法下载完整密钥对",
        });
        return;
      }
      const safeName = (item.remark || `rsa_${item.id}`).replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, "_");
      const filename = `${safeName}_keypair.pem`;
      const content = `${secret.publicKeyPem.trim()}\n\n${secret.privateKeyPem.trim()}\n`;
      const savedPath = await exportDevToolboxPlainTextFile(filename, content, "application/x-pem-file;charset=utf-8");
      onToast?.({
        tone: "success",
        message: savedPath ? `已导出到 ${savedPath}` : `已导出 ${filename}`,
      });
    } catch (err) {
      onToast?.({
        tone: "error",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const applyParsedKeyFiles = useCallback((result: DevToolboxRsaKeyFilesResult) => {
    const detectedAlg = result.keyAlgorithm ? normalizeKeyAlgorithm(result.keyAlgorithm) : null;
    setForm((prev) => {
      const nextAlg = detectedAlg ?? prev.keyAlgorithm;
      const nextBits =
        nextAlg === "rsa"
          ? result.keyBits && VALID_RSA_BITS.includes(result.keyBits)
            ? result.keyBits
            : prev.keyAlgorithm === "rsa"
              ? prev.keyBits
              : 2048
          : defaultBitsForAlgorithm(nextAlg);
      const nextPadding =
        nextAlg === "rsa"
          ? prev.encryptionPadding === "none"
            ? "pkcs1v15"
            : prev.encryptionPadding
          : "none";
      const validSchemes = validSchemesForAlgorithm(nextAlg);
      const nextScheme = validSchemes.includes(prev.signatureScheme)
        ? prev.signatureScheme
        : defaultSchemeForAlgorithm(nextAlg);
      return {
        ...prev,
        keyAlgorithm: nextAlg,
        keyBits: nextBits,
        encryptionPadding: nextPadding,
        signatureScheme: nextScheme,
        ...(result.publicKeyPem ? { publicKeyPem: result.publicKeyPem } : {}),
        ...(result.privateKeyPem ? { privateKeyPem: result.privateKeyPem } : {}),
      };
    });
    const filled: string[] = [];
    if (result.publicKeyPem) filled.push(`公钥${result.publicFile ? ` (${result.publicFile})` : ""}`);
    if (result.privateKeyPem) filled.push(`私钥${result.privateFile ? ` (${result.privateFile})` : ""}`);
    const algText = detectedAlg
      ? detectedAlg === "rsa"
        ? ` · RSA${result.keyBits ? ` ${result.keyBits} 位` : ""}`
        : ` · ${formatAlgorithmLabel(detectedAlg)}`
      : result.keyBits
        ? ` · ${result.keyBits} 位`
        : "";
    const warnText = result.warnings.length > 0 ? `；提示：${result.warnings.join("；")}` : "";
    setKeyDropNotice({
      tone: result.warnings.length > 0 ? "warn" : "success",
      text: `已识别并填充：${filled.join("、")}${algText}${warnText}`,
    });
  }, []);

  const handleImportKeyPaths = useCallback(async (paths: string[]) => {
    if (!paths.length) return;
    setKeyDropBusy(true);
    setKeyDropNotice(null);
    try {
      const result = await readDevToolboxRsaKeyFiles(paths);
      applyParsedKeyFiles(result);
    } catch (reason) {
      setKeyDropNotice({
        tone: "error",
        text: platformErrorMessage(reason, "识别密钥文件失败"),
      });
    } finally {
      setKeyDropBusy(false);
    }
  }, [applyParsedKeyFiles]);

  const handleImportBrowserKeyFiles = useCallback(async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (!files.length) return;
    setKeyDropBusy(true);
    setKeyDropNotice(null);
    try {
      const result = await parseBrowserRsaKeyFiles(files);
      applyParsedKeyFiles(result);
    } catch (reason) {
      setKeyDropNotice({
        tone: "error",
        text: platformErrorMessage(reason, "识别密钥文件失败"),
      });
    } finally {
      setKeyDropBusy(false);
    }
  }, [applyParsedKeyFiles]);

  useEffect(() => {
    if (!runningInTauri || !formOpen) {
      setKeyDropActive(false);
      return;
    }
    let disposed = false;
    const listener = getCurrentWebview().onDragDropEvent((event) => {
      if (disposed) return;
      const payload = event.payload;
      if (payload.type === "leave") {
        setKeyDropActive(false);
        return;
      }
      const box = rsaFormRef.current?.getBoundingClientRect();
      const x = payload.position.x / window.devicePixelRatio;
      const y = payload.position.y / window.devicePixelRatio;
      const inside = Boolean(box && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom);
      setKeyDropActive(inside && payload.type !== "drop");
      if (payload.type === "drop" && inside && payload.paths.length > 0) {
        void handleImportKeyPaths(payload.paths);
      }
    });
    return () => {
      disposed = true;
      setKeyDropActive(false);
      void listener.then((unlisten) => unlisten()).catch(() => {});
    };
  }, [formOpen, handleImportKeyPaths]);

  function handleFormDragOver(event: DragEvent<HTMLElement>) {
    if (Array.from(event.dataTransfer.types).includes("Files")) {
      event.preventDefault();
      if (!runningInTauri) setKeyDropActive(true);
    }
  }

  function handleFormDragLeave(event: DragEvent<HTMLElement>) {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setKeyDropActive(false);
    }
  }

  function handleFormDrop(event: DragEvent<HTMLElement>) {
    if (runningInTauri) {
      event.preventDefault();
      return;
    }
    const files = Array.from(event.dataTransfer.files);
    if (!files.length) return;
    event.preventDefault();
    setKeyDropActive(false);
    void handleImportBrowserKeyFiles(files);
  }

  function openCreateForm() {
    setForm(createEmptyForm(rules.length === 0));
    setKeyDropNotice(null);
    setKeyDropActive(false);
    setFormOpen(true);
  }

  async function openEditForm(rule: DevToolboxRsaKeySummary) {
    try {
      const secret = await revealDevToolboxRsaKey(rule.id);
      const alg = normalizeKeyAlgorithm(rule.keyAlgorithm);
      setForm({
        id: rule.id,
        remark: rule.remark,
        keyAlgorithm: alg,
        keyBits: alg === "rsa" ? rule.keyBits : defaultBitsForAlgorithm(alg),
        encryptionPadding: alg === "rsa" ? rule.encryptionPadding : "none",
        signatureScheme: validSchemesForAlgorithm(alg).includes(rule.signatureScheme)
          ? rule.signatureScheme
          : defaultSchemeForAlgorithm(alg),
        outputFormat: rule.outputFormat,
        publicKeyPem: secret.publicKeyPem,
        privateKeyPem: secret.privateKeyPem,
        hasExistingPrivateKey: rule.hasPrivateKey,
        isDefault: rule.isDefault,
      });
      setKeyDropNotice(null);
      setKeyDropActive(false);
      setFormOpen(true);
    } catch (error) {
      onToast({ message: `读取规则密钥失败: ${String(error)}`, tone: "error" });
    }
  }

  async function handleGenerateKeypair() {
    setGeneratingKeypair(true);
    setKeyDropNotice(null);
    try {
      const pair = await generateDevToolboxRsaKeypair(form.keyBits, form.keyAlgorithm);
      setForm((prev) => ({
        ...prev,
        publicKeyPem: pair.publicKeyPem,
        privateKeyPem: pair.privateKeyPem,
        hasExistingPrivateKey: true,
      }));
      const label = form.keyAlgorithm === "rsa" ? `${form.keyBits} 位 RSA` : formatAlgorithmLabel(form.keyAlgorithm);
      onToast({ message: `已生成 ${label} 密钥对`, tone: "success" });
    } catch (error) {
      onToast({ message: String(error), tone: "error" });
    } finally {
      setGeneratingKeypair(false);
    }
  }

  async function handleSaveRule(event: FormEvent) {
    event.preventDefault();
    setSavingRule(true);
    try {
      const saved = await saveDevToolboxRsaKey({
        id: form.id,
        remark: form.remark,
        keyAlgorithm: form.keyAlgorithm,
        keyBits: form.keyBits,
        encryptionPadding: form.encryptionPadding,
        signatureScheme: form.signatureScheme,
        outputFormat: form.outputFormat,
        publicKeyPem: form.publicKeyPem,
        privateKeyPem: form.privateKeyPem,
        isDefault: form.isDefault,
      });
      setFormOpen(false);
      await reloadRules(saved.id);
      onToast({ message: form.id ? "密钥规则已更新" : "密钥规则已保存", tone: "success" });
    } catch (error) {
      onToast({ message: String(error), tone: "error" });
    } finally {
      setSavingRule(false);
    }
  }

  async function handleDeleteRule(id: number) {
    try {
      await deleteDevToolboxRsaKey(id);
      await reloadRules(selectedRuleId === id ? null : selectedRuleId);
      onToast({ message: "密钥规则已删除", tone: "success" });
    } catch (error) {
      onToast({ message: String(error), tone: "error" });
    }
  }

  async function handleSetDefaultRule(id: number) {
    try {
      await setDefaultDevToolboxRsaKey(id);
      await reloadRules(id);
      onToast({ message: "已设为默认规则", tone: "success" });
    } catch (error) {
      onToast({ message: String(error), tone: "error" });
    }
  }

  async function openExportDialog() {
    if (rules.length === 0) {
      onToast({ message: "暂无可导出的密钥规则", tone: "info" });
      return;
    }
    setTransferBusy(true);
    try {
      const records: PlainRsaRuleRecord[] = [];
      for (const rule of rules) {
        const secret = await revealDevToolboxRsaKey(rule.id);
        records.push({
          remark: rule.remark,
          keyAlgorithm: normalizeKeyAlgorithm(rule.keyAlgorithm),
          keyBits: rule.keyBits,
          encryptionPadding: rule.encryptionPadding,
          signatureScheme: rule.signatureScheme,
          outputFormat: rule.outputFormat,
          publicKeyPem: secret.publicKeyPem,
          privateKeyPem: secret.privateKeyPem,
          isDefault: rule.isDefault,
        });
      }
      setTransferExportContent(JSON.stringify({ version: 1, type: "rsa-rules", rules: records }, null, 2));
      setTransferMode("export");
    } catch (error) {
      onToast({ message: `导出准备失败: ${String(error)}`, tone: "error" });
    } finally {
      setTransferBusy(false);
    }
  }

  function parseImportedRsaRules(rawText: string): PlainRsaRuleRecord[] {
    const parsed = JSON.parse(rawText);
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.rules) ? parsed.rules : null;
    if (!list || list.length === 0) {
      throw new Error("未检测到有效的规则数组");
    }
    return list.map((item: Record<string, unknown>, index: number) => {
      const remark = String(item.remark ?? "").trim();
      if (!remark) throw new Error(`第 ${index + 1} 条规则缺少备注`);
      const rawAlg = String(item.keyAlgorithm ?? "rsa").trim().toLowerCase();
      if (!VALID_KEY_ALGORITHMS.includes(rawAlg as DevToolboxAsymmetricKeyAlgorithm)) {
        throw new Error(`第 ${index + 1} 条规则密钥算法无效`);
      }
      const keyAlgorithm = rawAlg as DevToolboxAsymmetricKeyAlgorithm;
      const keyBits = (keyAlgorithm === "rsa"
        ? Number(item.keyBits ?? 2048)
        : defaultBitsForAlgorithm(keyAlgorithm)) as DevToolboxRsaKeyBits;
      if (keyAlgorithm === "rsa" && !VALID_RSA_BITS.includes(keyBits)) {
        throw new Error(`第 ${index + 1} 条规则位数无效`);
      }
      const encryptionPadding = (keyAlgorithm === "rsa"
        ? String(item.encryptionPadding ?? "pkcs1v15")
        : "none") as DevToolboxRsaEncryptionPadding;
      if (keyAlgorithm === "rsa" && !VALID_RSA_PADDINGS.includes(encryptionPadding)) {
        throw new Error(`第 ${index + 1} 条规则加密填充模式无效`);
      }
      const allowedSchemes = validSchemesForAlgorithm(keyAlgorithm);
      const signatureScheme = String(item.signatureScheme ?? defaultSchemeForAlgorithm(keyAlgorithm)) as DevToolboxRsaSignatureScheme;
      if (!allowedSchemes.includes(signatureScheme)) {
        throw new Error(`第 ${index + 1} 条规则签名算法无效`);
      }
      const outputFormat = String(item.outputFormat ?? "base64") as DevToolboxRsaOutputFormat;
      if (!VALID_RSA_FORMATS.includes(outputFormat)) {
        throw new Error(`第 ${index + 1} 条规则输出格式无效`);
      }
      return {
        remark,
        keyAlgorithm,
        keyBits,
        encryptionPadding,
        signatureScheme,
        outputFormat,
        publicKeyPem: String(item.publicKeyPem ?? ""),
        privateKeyPem: String(item.privateKeyPem ?? ""),
        isDefault: Boolean(item.isDefault),
      };
    });
  }

  async function confirmImportRsaRules() {
    setTransferBusy(true);
    try {
      const parsed = parseImportedRsaRules(transferImportText);
      let lastId: number | null = null;
      for (const item of parsed) {
        const saved = await saveDevToolboxRsaKey(item);
        lastId = saved.id;
      }
      setTransferImportText("");
      setTransferMode(null);
      await reloadRules(lastId);
      onToast({ message: `已导入 ${parsed.length} 条 RSA 规则`, tone: "success" });
    } catch (error) {
      onToast({ message: `导入失败: ${String(error)}`, tone: "error" });
    } finally {
      setTransferBusy(false);
    }
  }

  return (
    <div className="dev-toolbox-panel dev-toolbox-work-panel">
      <div className="dev-toolbox-toolbar">
        <div className="dev-toolbox-field-inline">
          <label htmlFor="dev-toolbox-rsa-select">当前规则</label>
          <select
            id="dev-toolbox-rsa-select"
            value={selectedRuleId ?? ""}
            disabled={loading || rules.length === 0}
            onChange={(e) => handleSelectRule(Number(e.target.value))}
          >
            {rules.length === 0 ? (
              <option value="">暂无规则，请先在「规则管理」中新增</option>
            ) : (
              rules.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.remark}（{formatRuleSpec(item)}）
                </option>
              ))
            )}
          </select>
        </div>

          <button
            type="button"
            className="dev-toolbox-btn"
            onClick={() => setRuleModalOpen(true)}
          >
            <SlidersHorizontal size={14} aria-hidden="true" />
            <span>规则管理 ({rules.length})</span>
          </button>

          <button
            type="button"
            className="dev-toolbox-btn"
            onClick={() => setHistoryModalOpen(true)}
          >
            <History size={14} aria-hidden="true" />
            <span>历史记录 ({history.length})</span>
          </button>

        <div className="dev-toolbox-submode-group" role="tablist" aria-label="非对称密钥操作模式">
          <button
            type="button"
            role="tab"
            aria-selected={workspaceMode === "crypto"}
            disabled={selectedIsEcc}
            title={selectedIsEcc ? "椭圆曲线规则仅支持签名与验签，不支持直接加解密" : undefined}
            className={`dev-toolbox-submode-btn${workspaceMode === "crypto" ? " is-active" : ""}`}
            onClick={() => {
              if (!selectedIsEcc) setWorkspaceMode("crypto");
            }}
          >
            <Lock size={13} aria-hidden="true" />
            <span>公钥加密 / 私钥解密</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={workspaceMode === "sign"}
            className={`dev-toolbox-submode-btn${workspaceMode === "sign" ? " is-active" : ""}`}
            onClick={() => setWorkspaceMode("sign")}
          >
            <ShieldCheck size={13} aria-hidden="true" />
            <span>私钥签名 / 公钥验签</span>
          </button>
        </div>

          {workspaceMode === "crypto" ? (
            <label className="dev-toolbox-checkbox">
              <input
                type="checkbox"
                checked={batchLines}
                onChange={(e) => setBatchLines(e.target.checked)}
              />
              <span>按行批量处理</span>
            </label>
          ) : null}
        </div>

        {workspaceMode === "crypto" ? (
          <>
            <div className="dev-toolbox-section">
              <div className="dev-toolbox-io-grid">
                <div className="dev-toolbox-io-box">
                  <div className="dev-toolbox-io-head">
                    <label htmlFor="dev-toolbox-rsa-plain">明文输入</label>
                    <button
                      type="button"
                      className="dev-toolbox-link-btn"
                      onClick={() => setPlainInput("")}
                    >
                      清空
                    </button>
                  </div>
                  <textarea
                    id="dev-toolbox-rsa-plain"
                    rows={5}
                    placeholder="输入需要公钥加密的文本（注意 RSA 单次加密长度受密钥位数和填充模式限制）..."
                    value={plainInput}
                    onChange={(e) => setPlainInput(e.target.value)}
                  />
                </div>

                <div className="dev-toolbox-io-box">
                  <div className="dev-toolbox-io-head">
                    <label htmlFor="dev-toolbox-rsa-encrypt-out">加密结果</label>
                    <button
                      type="button"
                      className="dev-toolbox-link-btn"
                      disabled={!encryptOutput}
                      onClick={() => void copyText(encryptOutput, "rsa-enc")}
                    >
                      {copiedId === "rsa-enc" ? <Check size={13} /> : <Copy size={13} />}
                      <span>复制结果</span>
                    </button>
                  </div>
                  <textarea
                    id="dev-toolbox-rsa-encrypt-out"
                    rows={5}
                    readOnly
                    placeholder="执行公钥加密后在此显示密文..."
                    value={encryptOutput}
                  />
                </div>
              </div>
              <div className="dev-toolbox-actions-row">
                <button
                  type="button"
                  className="dev-toolbox-btn is-primary"
                  disabled={busyAction !== null}
                  onClick={() => void handleTransform("encrypt")}
                >
                  <Lock size={14} aria-hidden="true" />
                  <span>{busyAction === "encrypt" ? "加密中..." : "公钥加密"}</span>
                </button>
                <button
                  type="button"
                  className="dev-toolbox-btn"
                  disabled={!encryptOutput}
                  onClick={() => setCipherInput(encryptOutput)}
                >
                  <ArrowDown size={14} aria-hidden="true" />
                  <span>填入下方解密</span>
                </button>
              </div>
            </div>

            <div className="dev-toolbox-section">
              <div className="dev-toolbox-io-grid">
                <div className="dev-toolbox-io-box">
                  <div className="dev-toolbox-io-head">
                    <label htmlFor="dev-toolbox-rsa-cipher">密文输入</label>
                    <button
                      type="button"
                      className="dev-toolbox-link-btn"
                      onClick={() => setCipherInput("")}
                    >
                      清空
                    </button>
                  </div>
                  <textarea
                    id="dev-toolbox-rsa-cipher"
                    rows={5}
                    placeholder="粘贴待私钥解密的密文（Base64 或 Hex）..."
                    value={cipherInput}
                    onChange={(e) => setCipherInput(e.target.value)}
                  />
                </div>

                <div className="dev-toolbox-io-box">
                  <div className="dev-toolbox-io-head">
                    <label htmlFor="dev-toolbox-rsa-decrypt-out">解密明文</label>
                    <button
                      type="button"
                      className="dev-toolbox-link-btn"
                      disabled={!decryptOutput}
                      onClick={() => void copyText(decryptOutput, "rsa-dec")}
                    >
                      {copiedId === "rsa-dec" ? <Check size={13} /> : <Copy size={13} />}
                      <span>复制结果</span>
                    </button>
                  </div>
                  <textarea
                    id="dev-toolbox-rsa-decrypt-out"
                    rows={5}
                    readOnly
                    placeholder="执行私钥解密后在此显示明文..."
                    value={decryptOutput}
                  />
                </div>
              </div>
              <div className="dev-toolbox-actions-row">
                <button
                  type="button"
                  className="dev-toolbox-btn is-primary"
                  disabled={busyAction !== null}
                  onClick={() => void handleTransform("decrypt")}
                >
                  <Unlock size={14} aria-hidden="true" />
                  <span>{busyAction === "decrypt" ? "解密中..." : "私钥解密"}</span>
                </button>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="dev-toolbox-section">
              <div className="dev-toolbox-io-grid">
                <div className="dev-toolbox-io-box">
                  <div className="dev-toolbox-io-head">
                    <label htmlFor="dev-toolbox-rsa-sign-in">待签名原文</label>
                    <button
                      type="button"
                      className="dev-toolbox-link-btn"
                      onClick={() => setSignInput("")}
                    >
                      清空
                    </button>
                  </div>
                  <textarea
                    id="dev-toolbox-rsa-sign-in"
                    rows={5}
                    placeholder="输入需要使用私钥签名的原文内容..."
                    value={signInput}
                    onChange={(e) => setSignInput(e.target.value)}
                  />
                </div>

                <div className="dev-toolbox-io-box">
                  <div className="dev-toolbox-io-head">
                    <label htmlFor="dev-toolbox-rsa-sign-out">签名结果</label>
                    <button
                      type="button"
                      className="dev-toolbox-link-btn"
                      disabled={!signOutput}
                      onClick={() => void copyText(signOutput, "rsa-sign")}
                    >
                      {copiedId === "rsa-sign" ? <Check size={13} /> : <Copy size={13} />}
                      <span>复制签名</span>
                    </button>
                  </div>
                  <textarea
                    id="dev-toolbox-rsa-sign-out"
                    rows={5}
                    readOnly
                    placeholder="执行私钥签名后在此显示签名字符串..."
                    value={signOutput}
                  />
                </div>
              </div>
              <div className="dev-toolbox-actions-row">
                <button
                  type="button"
                  className="dev-toolbox-btn is-primary"
                  disabled={busyAction !== null}
                  onClick={() => void handleTransform("sign")}
                >
                  <FileKey2 size={14} aria-hidden="true" />
                  <span>{busyAction === "sign" ? "签名中..." : "私钥签名"}</span>
                </button>
                <button
                  type="button"
                  className="dev-toolbox-btn"
                  disabled={!signOutput}
                  onClick={() => {
                    setVerifyInput(signInput);
                    setVerifySignature(signOutput);
                    setVerifyResult(null);
                  }}
                >
                  <ArrowDown size={14} aria-hidden="true" />
                  <span>填入下方验签</span>
                </button>
              </div>
            </div>

            <div className="dev-toolbox-section">
              <div className="dev-toolbox-io-grid">
                <div className="dev-toolbox-io-box">
                  <div className="dev-toolbox-io-head">
                    <label htmlFor="dev-toolbox-rsa-verify-in">待验签原文</label>
                    <button
                      type="button"
                      className="dev-toolbox-link-btn"
                      onClick={() => {
                        setVerifyInput("");
                        setVerifyResult(null);
                      }}
                    >
                      清空
                    </button>
                  </div>
                  <textarea
                    id="dev-toolbox-rsa-verify-in"
                    rows={5}
                    placeholder="输入待验证的原文..."
                    value={verifyInput}
                    onChange={(e) => {
                      setVerifyInput(e.target.value);
                      setVerifyResult(null);
                    }}
                  />
                </div>

                <div className="dev-toolbox-io-box">
                  <div className="dev-toolbox-io-head">
                    <label htmlFor="dev-toolbox-rsa-verify-sig">待验证签名</label>
                    <button
                      type="button"
                      className="dev-toolbox-link-btn"
                      onClick={() => {
                        setVerifySignature("");
                        setVerifyResult(null);
                      }}
                    >
                      清空
                    </button>
                  </div>
                  <textarea
                    id="dev-toolbox-rsa-verify-sig"
                    rows={5}
                    placeholder="粘贴待验证的签名字符串（Base64 或 Hex）..."
                    value={verifySignature}
                    onChange={(e) => {
                      setVerifySignature(e.target.value);
                      setVerifyResult(null);
                    }}
                  />
                </div>
              </div>
              <div className="dev-toolbox-actions-row">
                <button
                  type="button"
                  className="dev-toolbox-btn is-primary"
                  disabled={busyAction !== null}
                  onClick={() => void handleVerify()}
                >
                  <ShieldCheck size={14} aria-hidden="true" />
                  <span>{busyAction === "verify" ? "验签中..." : "公钥验签"}</span>
                </button>
                {verifyResult ? (
                  <span className={`dev-toolbox-verify-badge ${verifyResult.valid ? "is-valid" : "is-invalid"}`}>
                    {verifyResult.message}
                  </span>
                ) : null}
              </div>
            </div>
          </>
        )}

      {ruleModalOpen ? (
      <SharedDialog
        onClose={() => {
          setRuleModalOpen(false);
          setFormOpen(false);
        }}
        title="RSA 密钥与规则管理"
        subtitle="支持配置多对公私钥、密钥位数、加解密填充、签名算法与输出格式，私钥加密存储在本地"
        size="large"
      >
        <div className="dev-toolbox-rules-modal">
          <div className="dev-toolbox-rules-bar">
            <div className="dev-toolbox-search-box">
              <Search size={14} aria-hidden="true" />
              <input
                type="text"
                placeholder="搜索规则备注或算法..."
                value={ruleSearch}
                onChange={(e) => setRuleSearch(e.target.value)}
              />
            </div>
            <button
              type="button"
              className="dev-toolbox-btn"
              disabled={transferBusy}
              onClick={() => void openExportDialog()}
            >
              <Upload size={14} aria-hidden="true" />
              <span>导出规则</span>
            </button>
            <button
              type="button"
              className="dev-toolbox-btn"
              onClick={() => {
                setTransferImportText("");
                setTransferMode("import");
              }}
            >
              <Plus size={14} aria-hidden="true" />
              <span>导入规则</span>
            </button>
            <button
              type="button"
              className="dev-toolbox-btn is-primary"
              onClick={openCreateForm}
            >
              <Plus size={14} aria-hidden="true" />
              <span>新增规则</span>
            </button>
          </div>

          {filteredRules.length === 0 ? (
            <div className="dev-toolbox-empty-card">
              <p className="dev-toolbox-empty">暂无匹配的 RSA 规则</p>
            </div>
          ) : (
            <div className="dev-toolbox-table-wrap is-modal-list">
              <table className="dev-toolbox-table">
                <thead>
                  <tr>
                    <th>规则备注</th>
                    <th>算法规格</th>
                    <th>密钥状态</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRules.map((item) => (
                    <tr key={item.id}>
                      <td>
                        <div className="dev-toolbox-rule-name-cell">
                          <strong>{item.remark}</strong>
                          {item.id === selectedRuleId ? (
                            <span className="dev-toolbox-badge is-current">当前使用</span>
                          ) : null}
                          {item.isDefault ? <span className="dev-toolbox-badge is-default">默认</span> : null}
                        </div>
                      </td>
                      <td>
                        <div className="dev-toolbox-rule-meta-cell">{formatRuleSpec(item)}</div>
                      </td>
                      <td>
                        <div className="dev-toolbox-rule-preview-cell">
                          <span>公钥：{item.hasPublicKey ? "已配置" : "未配置"}</span>
                          <span>私钥：{item.hasPrivateKey ? item.privateKeyPreview : "未配置"}</span>
                        </div>
                      </td>
                      <td>
                        <div className="dev-toolbox-row-actions">
                          {item.id !== selectedRuleId ? (
                            <button
                              type="button"
                              className="dev-toolbox-btn"
                              onClick={() => {
                                handleSelectRule(item.id);
                                setRuleModalOpen(false);
                              }}
                            >
                              使用
                            </button>
                          ) : null}
                          {!item.isDefault ? (
                            <RsaIconActionButton
                              tip="设为默认规则"
                              onClick={() => void handleSetDefaultRule(item.id)}
                            >
                              <Star size={14} aria-hidden="true" />
                            </RsaIconActionButton>
                          ) : null}
                          {item.hasPublicKey && item.hasPrivateKey ? (
                            <RsaIconActionButton
                              tip="下载完整密钥对 (.pem)"
                              onClick={() => void handleExportKeypair(item)}
                            >
                              <Download size={14} aria-hidden="true" />
                            </RsaIconActionButton>
                          ) : null}
                          {item.hasPublicKey ? (
                            <RsaIconActionButton
                              tip="导出公钥 PEM"
                              onClick={() => void handleExportPem(item, "public")}
                            >
                              <LockKeyhole size={14} aria-hidden="true" />
                            </RsaIconActionButton>
                          ) : null}
                          {item.hasPrivateKey ? (
                            <RsaIconActionButton
                              tip="导出私钥 PEM"
                              onClick={() => void handleExportPem(item, "private")}
                            >
                              <KeyRound size={14} aria-hidden="true" />
                            </RsaIconActionButton>
                          ) : null}
                          <RsaIconActionButton
                            tip="编辑规则"
                            onClick={() => void openEditForm(item)}
                          >
                            <Edit3 size={14} aria-hidden="true" />
                          </RsaIconActionButton>
                          <RsaIconActionButton
                            tip="删除规则"
                            danger
                            onClick={() => void handleDeleteRule(item.id)}
                          >
                            <Trash2 size={14} aria-hidden="true" />
                          </RsaIconActionButton>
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
      ) : null}

      {formOpen ? (
      <SharedDialog
        onClose={() => setFormOpen(false)}
        title={form.id ? "编辑 RSA / 椭圆曲线规则" : "新增 RSA / 椭圆曲线规则"}
        subtitle="密钥算法与位数/曲线决定生成的密钥；加解密填充、签名算法与输出格式只影响后续使用方式"
        size="large"
        footer={(
          <div className="dev-toolbox-dialog-footer" style={{ alignItems: "center" }}>
            <label className="dev-toolbox-checkbox" style={{ marginRight: "auto" }}>
              <input
                type="checkbox"
                checked={form.isDefault}
                onChange={(e) => setForm((prev) => ({ ...prev, isDefault: e.target.checked }))}
              />
              <span>设为默认规则</span>
            </label>
            <button
              type="button"
              className="secondary"
              onClick={() => setFormOpen(false)}
            >
              取消
            </button>
            <button
              type="submit"
              form="rsa-rule-form"
              className="primary"
              disabled={savingRule}
            >
              {savingRule ? "保存中..." : "保存规则"}
            </button>
          </div>
        )}
      >
        <form
          ref={rsaFormRef}
          id="rsa-rule-form"
          className={`modal-form-layout${keyDropActive ? " is-key-drag-over" : ""}`}
          onSubmit={(e) => void handleSaveRule(e)}
          onDragOver={handleFormDragOver}
          onDragLeave={handleFormDragLeave}
          onDrop={handleFormDrop}
        >
          <div className="dev-toolbox-form-row dev-toolbox-form-row-three">
            <div className="dev-toolbox-form-field">
              <label htmlFor="rsa-rule-remark">规则备注</label>
              <input
                id="rsa-rule-remark"
                type="text"
                required
                placeholder="例如：支付网关 RSA2 / JWT ES256"
                value={form.remark}
                onChange={(e) => setForm((prev) => ({ ...prev, remark: e.target.value }))}
              />
            </div>

            <div className="dev-toolbox-form-field">
              <label htmlFor="rsa-rule-algorithm">密钥算法</label>
              <select
                id="rsa-rule-algorithm"
                value={form.keyAlgorithm === "rsa" ? "rsa" : "ecc"}
                onChange={(e) => {
                  const nextFamily = e.target.value;
                  setForm((prev) => {
                    if (nextFamily === "rsa") {
                      if (prev.keyAlgorithm === "rsa") return prev;
                      return {
                        ...prev,
                        keyAlgorithm: "rsa",
                        keyBits: defaultBitsForAlgorithm("rsa"),
                        encryptionPadding: defaultPaddingForAlgorithm("rsa"),
                        signatureScheme: defaultSchemeForAlgorithm("rsa"),
                      };
                    }
                    if (prev.keyAlgorithm !== "rsa") return prev;
                    const nextAlg: DevToolboxAsymmetricKeyAlgorithm = "ecdsa-p256";
                    return {
                      ...prev,
                      keyAlgorithm: nextAlg,
                      keyBits: defaultBitsForAlgorithm(nextAlg),
                      encryptionPadding: defaultPaddingForAlgorithm(nextAlg),
                      signatureScheme: defaultSchemeForAlgorithm(nextAlg),
                    };
                  });
                }}
              >
                <option value="rsa">RSA（加解密 + 签名/验签）</option>
                <option value="ecc">椭圆曲线 ECC（仅签名/验签）</option>
              </select>
              <p className="dev-toolbox-field-hint">椭圆曲线密钥更短、签名更快，仅用于签名/验签</p>
            </div>

            <div className="dev-toolbox-form-field">
              <label htmlFor="rsa-rule-bits">{form.keyAlgorithm === "rsa" ? "密钥位数" : "曲线规格"}</label>
              {form.keyAlgorithm === "rsa" ? (
                <select
                  id="rsa-rule-bits"
                  value={form.keyBits}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, keyBits: Number(e.target.value) as DevToolboxRsaKeyBits }))
                  }
                >
                  <option value={1024}>1024 位（仅兼容老系统，不推荐）</option>
                  <option value={2048}>2048 位（推荐 · 支付 / 通用接口）</option>
                  <option value={3072}>3072 位（较高安全 · 长期密钥）</option>
                  <option value={4096}>4096 位（极高安全 · 性能略慢）</option>
                </select>
              ) : (
                <select
                  id="rsa-rule-bits"
                  value={form.keyAlgorithm}
                  onChange={(e) => {
                    const nextAlg = e.target.value as DevToolboxAsymmetricKeyAlgorithm;
                    setForm((prev) => ({
                      ...prev,
                      keyAlgorithm: nextAlg,
                      keyBits: defaultBitsForAlgorithm(nextAlg),
                      encryptionPadding: defaultPaddingForAlgorithm(nextAlg),
                      signatureScheme: defaultSchemeForAlgorithm(nextAlg),
                    }));
                  }}
                >
                  <option value="ecdsa-p256">ECDSA P-256（ES256，推荐 · 通用 JWT / 开放接口）</option>
                  <option value="ecdsa-p384">ECDSA P-384（ES384 · 金融 / 政企高安全合规）</option>
                  <option value="ed25519">Ed25519（EdDSA · SSH / 现代 API 高性能签名）</option>
                </select>
              )}
              <p className="dev-toolbox-field-hint">
                {form.keyAlgorithm === "rsa"
                  ? "决定生成的 RSA 公私钥长度，常规业务选 2048 位即可"
                  : form.keyAlgorithm === "ecdsa-p256"
                    ? "最通用的标准曲线（约等价 RSA 3072 位），常用于 JWT (ES256)、HTTPS 证书及各类开放平台签名"
                    : form.keyAlgorithm === "ecdsa-p384"
                      ? "更高强度曲线（约等价 RSA 7680 位），常用于金融、政企等高安全合规场景"
                      : "现代高速曲线，签名极短且抗侧信道攻击，常用于 SSH、微服务与现代 API 鉴权"}
              </p>
            </div>
          </div>

          <div className="dev-toolbox-form-row dev-toolbox-form-row-single">
            <div className="dev-toolbox-form-field">
              <label>快速生成</label>
              <button
                type="button"
                className="secondary"
                style={{ width: "100%", justifyContent: "center", height: "34px", display: "inline-flex", alignItems: "center", gap: "6px" }}
                disabled={generatingKeypair}
                onClick={() => void handleGenerateKeypair()}
              >
                <Sparkles size={14} aria-hidden="true" />
                <span>
                  {generatingKeypair
                    ? "生成中..."
                    : form.keyAlgorithm === "rsa"
                      ? `生成 ${form.keyBits} 位 RSA 密钥对`
                      : `生成 ${formatAlgorithmLabel(form.keyAlgorithm)} 密钥对`}
                </span>
              </button>
              <p className="dev-toolbox-field-hint">
                按上方“密钥算法 / 位数”重新生成并覆盖下方公私钥 PEM；加解密填充、签名算法与输出格式不参与生成，仅决定后续使用方式。
              </p>
            </div>
          </div>

          <div className="dev-toolbox-rsa-dropzone-wrap">
            <div className={`dev-toolbox-rsa-dropzone${keyDropActive ? " is-active" : ""}`}>
              <div className="dev-toolbox-rsa-dropzone-copy">
                <Upload size={14} aria-hidden="true" />
                <span>
                  {keyDropActive
                    ? "松开即可自动识别公钥 / 私钥并填充到下方"
                    : keyDropBusy
                      ? "正在识别密钥文件…"
                      : "拖入 RSA / 椭圆曲线公钥或私钥文件自动识别填充（支持 .pem / .key / .pub / .txt）"}
                </span>
              </div>
              <button
                type="button"
                className="secondary dev-toolbox-rsa-dropzone-btn"
                disabled={keyDropBusy}
                onClick={() => rsaKeyFileInputRef.current?.click()}
              >
                <FileKey2 size={13} aria-hidden="true" />
                <span>选择文件</span>
              </button>
              <input
                ref={rsaKeyFileInputRef}
                type="file"
                multiple
                accept=".pem,.key,.pub,.txt,.cer,.crt"
                className="dev-toolbox-rsa-file-input"
                aria-label="选择 RSA 或椭圆曲线公钥/私钥文件"
                onChange={(event) => {
                  const files = event.currentTarget.files;
                  if (files && files.length > 0) void handleImportBrowserKeyFiles(files);
                  event.currentTarget.value = "";
                }}
              />
            </div>
            {keyDropNotice ? (
              <p
                className={`dev-toolbox-rsa-drop-notice is-${keyDropNotice.tone}`}
                role={keyDropNotice.tone === "error" ? "alert" : "status"}
              >
                {keyDropNotice.text}
              </p>
            ) : null}
          </div>

          <div className="dev-toolbox-form-row">
            <div className="dev-toolbox-form-field">
              <label htmlFor="rsa-rule-pub">
                {form.keyAlgorithm === "rsa" ? "公钥 PEM（PKCS#8 / PKCS#1）" : "公钥 PEM（SPKI PUBLIC KEY）"}
              </label>
              <textarea
                id="rsa-rule-pub"
                className="dev-toolbox-pem-textarea"
                placeholder="-----BEGIN PUBLIC KEY-----&#10;...&#10;-----END PUBLIC KEY-----"
                value={form.publicKeyPem}
                onChange={(e) => setForm((prev) => ({ ...prev, publicKeyPem: e.target.value }))}
              />
            </div>

            <div className="dev-toolbox-form-field">
              <label htmlFor="rsa-rule-priv">
                {form.keyAlgorithm === "rsa" ? "私钥 PEM（PKCS#8 / PKCS#1）" : "私钥 PEM（PKCS#8 PRIVATE KEY）"}
                {form.hasExistingPrivateKey && !form.privateKeyPem ? "（留空则保留原私钥）" : ""}
              </label>
              <textarea
                id="rsa-rule-priv"
                className="dev-toolbox-pem-textarea"
                placeholder="-----BEGIN PRIVATE KEY-----&#10;...&#10;-----END PRIVATE KEY-----"
                value={form.privateKeyPem}
                onChange={(e) => setForm((prev) => ({ ...prev, privateKeyPem: e.target.value }))}
              />
            </div>
          </div>

          <div className="dev-toolbox-form-row dev-toolbox-form-row-three">
            <div className="dev-toolbox-form-field">
              <label htmlFor="rsa-rule-padding">加解密填充</label>
              <select
                id="rsa-rule-padding"
                value={form.encryptionPadding}
                disabled={form.keyAlgorithm !== "rsa"}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    encryptionPadding: e.target.value as DevToolboxRsaEncryptionPadding,
                  }))
                }
              >
                {form.keyAlgorithm === "rsa" ? (
                  <>
                    <option value="pkcs1v15">PKCS1 v1.5</option>
                    <option value="oaep-sha1">OAEP-SHA1</option>
                    <option value="oaep-sha256">OAEP-SHA256</option>
                  </>
                ) : (
                  <option value="none">不支持直接加解密（仅签名/验签）</option>
                )}
              </select>
              <p className="dev-toolbox-field-hint">
                {form.keyAlgorithm === "rsa" ? "加解密时使用，需与对接方一致" : "椭圆曲线规则仅支持签名与验签"}
              </p>
            </div>

            <div className="dev-toolbox-form-field">
              <label htmlFor="rsa-rule-scheme">签名算法</label>
              <select
                id="rsa-rule-scheme"
                value={form.signatureScheme}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    signatureScheme: e.target.value as DevToolboxRsaSignatureScheme,
                  }))
                }
              >
                {form.keyAlgorithm === "rsa" ? (
                  <>
                    <option value="pkcs1v15-sha256">RSA2 (PKCS1 v1.5 + SHA256)</option>
                    <option value="pkcs1v15-sha1">RSA (PKCS1 v1.5 + SHA1)</option>
                    <option value="pkcs1v15-sha512">RSA-SHA512 (PKCS1 v1.5)</option>
                    <option value="pss-sha256">RSA-PSS (SHA256)</option>
                  </>
                ) : form.keyAlgorithm === "ecdsa-p256" ? (
                  <>
                    <option value="ecdsa-sha256-asn1">ECDSA-SHA256 (ASN.1 DER，通用标准)</option>
                    <option value="ecdsa-sha256-p1363">ES256 (IEEE P1363，JWT / WebCrypto)</option>
                  </>
                ) : form.keyAlgorithm === "ecdsa-p384" ? (
                  <>
                    <option value="ecdsa-sha384-asn1">ECDSA-SHA384 (ASN.1 DER，通用标准)</option>
                    <option value="ecdsa-sha384-p1363">ES384 (IEEE P1363，JWT / WebCrypto)</option>
                  </>
                ) : (
                  <option value="ed25519">Ed25519 (EdDSA)</option>
                )}
              </select>
              <p className="dev-toolbox-field-hint">签名/验签时使用，需与对接方一致</p>
            </div>

            <div className="dev-toolbox-form-field">
              <label htmlFor="rsa-rule-format">密文/签名格式</label>
              <select
                id="rsa-rule-format"
                value={form.outputFormat}
                onChange={(e) =>
                  setForm((prev) => ({
                    ...prev,
                    outputFormat: e.target.value as DevToolboxRsaOutputFormat,
                  }))
                }
              >
                <option value="base64">Base64</option>
                <option value="hex_upper">大写 Hex</option>
                <option value="hex_lower">小写 Hex</option>
              </select>
              <p className="dev-toolbox-field-hint">仅影响结果编码，不改变密钥</p>
            </div>
          </div>

        </form>
      </SharedDialog>
      ) : null}

      {historyModalOpen ? (
      <SharedDialog
        onClose={() => setHistoryModalOpen(false)}
        title="RSA 操作历史记录"
        subtitle="仅保留最近 50 条本地操作记录，可一键回填或复制"
        size="large"
        footer={(
          <>
            {history.length > 0 ? (
              <button
                type="button"
                className="dev-toolbox-btn"
                onClick={() => {
                  setHistory([]);
                  saveRsaHistory([]);
                }}
              >
                <Trash2 size={14} aria-hidden="true" />
                <span>清空历史</span>
              </button>
            ) : null}
            <button
              type="button"
              className="dev-toolbox-btn"
              onClick={() => setHistoryModalOpen(false)}
            >
              关闭
            </button>
          </>
        )}
      >
        <div className="dev-toolbox-rules-modal">
          {history.length === 0 ? (
            <div className="dev-toolbox-empty-card">
              <p>暂无 RSA 操作历史记录</p>
              <span>执行加解密、签名或验签后，系统会自动在此记录规则、输入与结果摘要。</span>
            </div>
          ) : (
            <div className="dev-toolbox-table-wrap is-modal-list">
              <table className="dev-toolbox-table">
                <thead>
                  <tr>
                    <th>时间 / 规则</th>
                    <th>操作</th>
                    <th>输入</th>
                    <th>结果</th>
                    <th className="is-actions">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((item) => (
                    <tr key={item.id}>
                      <td>
                        <div className="dev-toolbox-rule-meta-cell">
                          <strong>{item.ruleRemark}</strong>
                          <small>{formatHistoryTime(item.createdAt)}</small>
                        </div>
                      </td>
                      <td>
                        <div className="dev-toolbox-rule-meta-cell">
                          <span>
                            {item.action === "encrypt"
                              ? "公钥加密"
                              : item.action === "decrypt"
                                ? "私钥解密"
                                : item.action === "sign"
                                  ? "私钥签名"
                                  : "公钥验签"}
                          </span>
                          <small>{item.ruleSummary}</small>
                        </div>
                      </td>
                      <td className="is-mono dev-toolbox-history-cell" title={item.input}>
                        {item.input}
                      </td>
                      <td className="is-mono dev-toolbox-history-cell" title={item.output}>
                        {item.output}
                      </td>
                      <td className="is-actions">
                          <button
                            type="button"
                            className="dev-toolbox-icon-btn"
                            title="复制结果"
                            onClick={() => void copyText(item.output, `rsa-hist-${item.id}`)}
                          >
                            <Copy size={14} />
                          </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </SharedDialog>
      ) : null}

      {transferMode !== null ? (
      <SharedDialog
        onClose={() => setTransferMode(null)}
        title={transferMode === "export" ? "导出 RSA 规则" : "导入 RSA 规则"}
        subtitle="导出内容包含明文公私钥，请妥善保管"
        size="large"
      >
        {transferMode === "export" ? (
          <>
            <textarea
              className="dev-toolbox-textarea dev-toolbox-pem-textarea"
              readOnly
              value={transferExportContent}
            />
            <div className="dev-toolbox-dialog-footer">
              <button
                type="button"
                className="dev-toolbox-secondary-btn"
                onClick={() => void copyText(transferExportContent, "rsa-export")}
              >
                <Copy size={14} />
                <span>复制 JSON</span>
              </button>
              <button
                type="button"
                className="dev-toolbox-primary-btn"
                onClick={async () => {
                  const path = await exportDevToolboxPlainJsonFile(
                    "cloudhub-rsa-rules.json",
                    JSON.parse(transferExportContent),
                  );
                  onToast({
                    message: path ? `已导出到 ${path}` : "已触发浏览器下载",
                    tone: "success",
                  });
                }}
              >
                <Upload size={14} />
                <span>导出文件</span>
              </button>
            </div>
          </>
        ) : (
          <>
            <textarea
              className="dev-toolbox-textarea dev-toolbox-pem-textarea"
              placeholder="粘贴导出的 RSA 规则 JSON..."
              value={transferImportText}
              onChange={(e) => setTransferImportText(e.target.value)}
            />
            <div className="dev-toolbox-dialog-footer">
              <button
                type="button"
                className="dev-toolbox-secondary-btn"
                onClick={() => setTransferMode(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="dev-toolbox-primary-btn"
                disabled={transferBusy || !transferImportText.trim()}
                onClick={() => void confirmImportRsaRules()}
              >
                <span>{transferBusy ? "导入中..." : "确认导入"}</span>
              </button>
            </div>
          </>
        )}
      </SharedDialog>
      ) : null}
    </div>
  );
}
