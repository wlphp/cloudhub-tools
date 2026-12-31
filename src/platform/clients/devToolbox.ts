import { invoke, isTauri } from "@tauri-apps/api/core";
import { invokeOrWeb, jsonRequest, nativeOnly } from "./base";

export type DevToolboxAesAlgorithm =
  | "aes-128-gcm"
  | "aes-256-gcm"
  | "aes-128-cbc"
  | "aes-192-cbc"
  | "aes-256-cbc"
  | "aes-128-ctr"
  | "aes-256-ctr"
  | "aes-128-ecb"
  | "aes-192-ecb"
  | "aes-256-ecb";
export type DevToolboxKeyEncoding = "hex" | "utf8";
export type DevToolboxOutputFormat = "hex_upper" | "hex_lower" | "base64";
export type DevToolboxHashAlgorithm =
  | "md5"
  | "sha1"
  | "sha224"
  | "sha256"
  | "sha384"
  | "sha512"
  | "sha512-256"
  | "hmac-md5"
  | "hmac-sha1"
  | "hmac-sha256"
  | "hmac-sha384"
  | "hmac-sha512";
export type DevToolboxSaltMode = "none" | "suffix" | "prefix" | "double_suffix";

export interface DevToolboxAesKeySummary {
  id: number;
  remark: string;
  algorithm: DevToolboxAesAlgorithm;
  keyEncoding: DevToolboxKeyEncoding;
  keyPreview: string;
  ivEncoding: DevToolboxKeyEncoding;
  ivPreview: string;
  hasIv: boolean;
  outputFormat: DevToolboxOutputFormat;
  isDefault: boolean;
  updatedAt: number;
}

export interface DevToolboxAesKeySecret {
  key: string;
  iv: string;
}

export interface DevToolboxAesKeyInput {
  id?: number;
  remark: string;
  algorithm: DevToolboxAesAlgorithm;
  keyEncoding: DevToolboxKeyEncoding;
  key?: string;
  ivEncoding: DevToolboxKeyEncoding;
  iv?: string;
  clearIv?: boolean;
  outputFormat: DevToolboxOutputFormat;
  isDefault?: boolean;
}

export interface DevToolboxTransformLine {
  line: number;
  input: string;
  output: string;
  error?: string | null;
}

export interface DevToolboxAesTransformResult {
  output: string;
  format: DevToolboxOutputFormat;
  lines: DevToolboxTransformLine[];
}

export interface DevToolboxHashLine {
  line: number;
  input: string;
  lower32: string;
  upper32: string;
  lower16: string;
  upper16: string;
}

export interface DevToolboxHashResult {
  lower: string;
  upper: string;
  lower16: string;
  upper16: string;
  lines: DevToolboxHashLine[];
}

export function listDevToolboxAesKeys() {
  return invokeOrWeb<DevToolboxAesKeySummary[]>(
    "dev_toolbox_aes_keys_list",
    undefined,
    { path: "/api/dev-toolbox-aes-keys" },
  );
}

export function revealDevToolboxAesKey(id: number) {
  return invokeOrWeb<DevToolboxAesKeySecret>(
    "dev_toolbox_aes_key_reveal",
    { id },
    { path: "/api/dev-toolbox-aes-keys-reveal", init: jsonRequest("POST", { id }) },
  );
}

export function saveDevToolboxAesKey(input: DevToolboxAesKeyInput) {
  return invokeOrWeb<DevToolboxAesKeySummary[]>(
    "dev_toolbox_aes_key_save",
    { input },
    { path: "/api/dev-toolbox-aes-keys", init: jsonRequest("POST", input) },
  );
}

export function deleteDevToolboxAesKey(id: number) {
  return invokeOrWeb<DevToolboxAesKeySummary[]>(
    "dev_toolbox_aes_key_delete",
    { id },
    { path: "/api/dev-toolbox-aes-keys-delete", init: jsonRequest("POST", { id }) },
  );
}

export function setDefaultDevToolboxAesKey(id: number) {
  return invokeOrWeb<DevToolboxAesKeySummary[]>(
    "dev_toolbox_aes_key_set_default",
    { id },
    { path: "/api/dev-toolbox-aes-keys-default", init: jsonRequest("POST", { id }) },
  );
}

export function transformDevToolboxAes(payload: {
  keyId: number;
  mode: "encrypt" | "decrypt";
  input: string;
  batch?: boolean;
  formatOverride?: DevToolboxOutputFormat;
}) {
  return invokeOrWeb<DevToolboxAesTransformResult>(
    "dev_toolbox_aes_transform",
    payload,
    { path: "/api/dev-toolbox-aes-transform", init: jsonRequest("POST", payload) },
  );
}

export function computeDevToolboxHash(payload: {
  algorithm: DevToolboxHashAlgorithm;
  input: string;
  salt?: string;
  saltMode?: DevToolboxSaltMode;
  batch?: boolean;
}) {
  return invokeOrWeb<DevToolboxHashResult>(
    "dev_toolbox_hash_digest",
    payload,
    { path: "/api/dev-toolbox-hash-digest", init: jsonRequest("POST", payload) },
  );
}

export type DevToolboxAsymmetricKeyAlgorithm = "rsa" | "ecdsa-p256" | "ecdsa-p384" | "ed25519";
export type DevToolboxRsaKeyBits = 255 | 256 | 384 | 1024 | 2048 | 3072 | 4096;
export type DevToolboxRsaEncryptionPadding = "none" | "pkcs1v15" | "oaep-sha1" | "oaep-sha256";
export type DevToolboxRsaSignatureScheme =
  | "pkcs1v15-sha256"
  | "pkcs1v15-sha1"
  | "pkcs1v15-sha512"
  | "pss-sha256"
  | "ecdsa-sha256-asn1"
  | "ecdsa-sha256-p1363"
  | "ecdsa-sha384-asn1"
  | "ecdsa-sha384-p1363"
  | "ed25519";
export type DevToolboxRsaOutputFormat = "base64" | "hex_upper" | "hex_lower";

export interface DevToolboxRsaKeySummary {
  id: number;
  remark: string;
  keyAlgorithm: DevToolboxAsymmetricKeyAlgorithm;
  keyBits: DevToolboxRsaKeyBits;
  encryptionPadding: DevToolboxRsaEncryptionPadding;
  signatureScheme: DevToolboxRsaSignatureScheme;
  outputFormat: DevToolboxRsaOutputFormat;
  publicKeyPem: string;
  hasPublicKey: boolean;
  hasPrivateKey: boolean;
  privateKeyPreview: string;
  isDefault: boolean;
  updatedAt: number;
}

export interface DevToolboxRsaKeySecret {
  publicKeyPem: string;
  privateKeyPem: string;
}

export interface DevToolboxRsaKeyInput {
  id?: number;
  remark: string;
  keyAlgorithm?: DevToolboxAsymmetricKeyAlgorithm;
  keyBits: DevToolboxRsaKeyBits;
  encryptionPadding: DevToolboxRsaEncryptionPadding;
  signatureScheme: DevToolboxRsaSignatureScheme;
  outputFormat: DevToolboxRsaOutputFormat;
  publicKeyPem?: string;
  privateKeyPem?: string;
  clearPrivateKey?: boolean;
  isDefault?: boolean;
}

export interface DevToolboxRsaKeypairResult {
  publicKeyPem: string;
  privateKeyPem: string;
}

export interface DevToolboxRsaVerifyResult {
  valid: boolean;
  message: string;
}

export interface DevToolboxRsaKeyFilesResult {
  publicKeyPem: string | null;
  privateKeyPem: string | null;
  keyAlgorithm?: DevToolboxAsymmetricKeyAlgorithm | null;
  keyBits: DevToolboxRsaKeyBits | null;
  publicFile: string | null;
  privateFile: string | null;
  warnings: string[];
}

export function readDevToolboxRsaKeyFiles(paths: string[]) {
  return nativeOnly<DevToolboxRsaKeyFilesResult>("dev_toolbox_rsa_read_key_files", { paths });
}

export function listDevToolboxRsaKeys() {
  return invokeOrWeb<DevToolboxRsaKeySummary[]>(
    "dev_toolbox_rsa_keys_list",
    undefined,
    { path: "/api/dev-toolbox-rsa-keys" },
  );
}

export function revealDevToolboxRsaKey(id: number) {
  return invokeOrWeb<DevToolboxRsaKeySecret>(
    "dev_toolbox_rsa_key_reveal",
    { id },
    { path: `/api/dev-toolbox-rsa-keys/${id}/reveal`, init: { method: "POST" } },
  );
}

export function generateDevToolboxRsaKeypair(
  keyBits: DevToolboxRsaKeyBits,
  keyAlgorithm: DevToolboxAsymmetricKeyAlgorithm = "rsa",
) {
  return invokeOrWeb<DevToolboxRsaKeypairResult>(
    "dev_toolbox_rsa_generate_keypair",
    { keyBits, keyAlgorithm },
    { path: "/api/dev-toolbox-rsa-keys/generate", init: jsonRequest("POST", { keyBits, keyAlgorithm }) },
  );
}

export function saveDevToolboxRsaKey(input: DevToolboxRsaKeyInput) {
  return invokeOrWeb<DevToolboxRsaKeySummary>(
    "dev_toolbox_rsa_key_save",
    { input },
    { path: "/api/dev-toolbox-rsa-keys", init: jsonRequest("POST", input) },
  );
}

export function deleteDevToolboxRsaKey(id: number) {
  return invokeOrWeb<void>(
    "dev_toolbox_rsa_key_delete",
    { id },
    { path: `/api/dev-toolbox-rsa-keys/${id}`, init: { method: "DELETE" } },
  );
}

export function setDefaultDevToolboxRsaKey(id: number) {
  return invokeOrWeb<void>(
    "dev_toolbox_rsa_key_set_default",
    { id },
    { path: `/api/dev-toolbox-rsa-keys/${id}/default`, init: { method: "POST" } },
  );
}

export function transformDevToolboxRsa(payload: {
  keyId: number;
  mode: "encrypt" | "decrypt" | "sign";
  input: string;
  batchLines?: boolean;
}) {
  return invokeOrWeb<DevToolboxAesTransformResult>(
    "dev_toolbox_rsa_transform",
    payload,
    { path: "/api/dev-toolbox-rsa-transform", init: jsonRequest("POST", payload) },
  );
}

export function verifyDevToolboxRsa(payload: {
  keyId: number;
  input: string;
  signature: string;
}) {
  return invokeOrWeb<DevToolboxRsaVerifyResult>(
    "dev_toolbox_rsa_verify",
    payload,
    { path: "/api/dev-toolbox-rsa-verify", init: jsonRequest("POST", payload) },
  );
}

export async function exportDevToolboxPlainJsonFile(filename: string, payload: unknown): Promise<string | null> {
  const content = JSON.stringify(payload, null, 2);
  if (isTauri()) {
    try {
      return await invoke<string>("dev_toolbox_export_plain_json_file", { filename, content });
    } catch {
      // 移动端 Tauri 未注册该桌面命令且无桌面目录，降级为浏览器下载。
    }
  }
  const blob = new Blob([content], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return null;
}

export async function exportDevToolboxPlainTextFile(
  filename: string,
  content: string,
  mimeType = "text/plain;charset=utf-8",
): Promise<string | null> {
  if (isTauri()) {
    try {
      return await invoke<string>("dev_toolbox_export_plain_json_file", { filename, content });
    } catch {
      // 移动端 Tauri 未注册该桌面命令且无桌面目录，降级为浏览器下载。
    }
  }
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return null;
}

export interface DevToolboxPepperArgon2HashResult {
  mixedHex: string;
  hash: string;
}

export interface DevToolboxPepperArgon2VerifyResult {
  valid: boolean;
  mixedHex: string;
  detail: string;
}

export function generateDevToolboxPepperArgon2Hash(payload: {
  cardNo: string;
  password: string;
  pepper: string;
  separator?: string;
}) {
  return invokeOrWeb<DevToolboxPepperArgon2HashResult>(
    "dev_toolbox_pepper_argon2_hash",
    payload,
    {
      path: "/api/dev-toolbox-pepper-argon2/hash",
      init: {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
    },
  );
}

export type DevToolboxPortScanStatus = "open" | "closed" | "timeout";

export interface DevToolboxPortScanItem {
  port: number;
  status: DevToolboxPortScanStatus;
  responseTimeMs: number | null;
  resolvedIp?: string | null;
  tunnelSuspected?: boolean | null;
  detail?: string | null;
}

export function scanDevToolboxPorts(payload: { host: string; ports: number[] }) {
  return invokeOrWeb<DevToolboxPortScanItem[]>(
    "dev_toolbox_port_scan",
    payload,
    { path: "/api/dev-toolbox-port-scan", init: jsonRequest("POST", payload) },
  );
}

export function pingDevToolboxInTerminal(target: string) {
  return invokeOrWeb<void>(
    "dev_toolbox_ping_in_terminal",
    { target },
    { path: "/api/dev-toolbox-ping-terminal", init: jsonRequest("POST", { target }) },
  );
}

export type DevToolboxNetworkTool = "ping" | "flushdns" | "tracert";

export function openDevToolboxNetworkToolInTerminal(tool: DevToolboxNetworkTool, target?: string) {
  return invokeOrWeb<void>(
    "dev_toolbox_network_tool_in_terminal",
    { tool, target },
    { path: "/api/dev-toolbox-network-tool-terminal", init: jsonRequest("POST", { tool, target }) },
  );
}

export type DevToolboxSiteAccountSource = "panel" | "managedHost" | "domainAsset";
export type DevToolboxSitePanelMatchSource = "siteDomain" | "panelHost";

export interface DevToolboxSiteLinkedAccount {
  id: number;
  accountName: string;
  cloudType: string;
  groupName: string | null;
  source: DevToolboxSiteAccountSource;
}

export interface DevToolboxSitePanelMatch {
  panelId: number;
  panelName: string;
  panelUrl: string;
  groupName: string | null;
  panelStatus: string;
  matchedSiteName: string | null;
  matchedDomains: string[];
  matchSource: DevToolboxSitePanelMatchSource;
  linkedAccounts: DevToolboxSiteLinkedAccount[];
}

export interface DevToolboxSiteOwnership {
  domain: string;
  panels: DevToolboxSitePanelMatch[];
  accounts: DevToolboxSiteLinkedAccount[];
}

export function lookupDevToolboxSiteOwnership(payload: { domain: string; resolvedIps?: string[] }) {
  return invokeOrWeb<DevToolboxSiteOwnership>(
    "dev_toolbox_lookup_site_ownership",
    payload,
    { path: "/api/dev-toolbox-site-ownership", init: jsonRequest("POST", payload) },
  );
}

export interface DevToolboxTlsCertReport {
  domain: string;
  port: number;
  resolvedIp: string | null;
  verified: boolean;
  verifyError: string | null;
  subject: string;
  issuer: string;
  serialHex: string;
  notBefore: number;
  notAfter: number;
  daysRemaining: number;
  expired: boolean;
  notYetValid: boolean;
  sans: string[];
  checkedAt: number;
}

export function checkDevToolboxTlsCert(payload: { domain: string; port?: number }) {
  return invokeOrWeb<DevToolboxTlsCertReport>(
    "dev_toolbox_check_tls_cert",
    payload,
    { path: "/api/dev-toolbox-tls-cert", init: jsonRequest("POST", payload) },
  );
}

export function readDevToolboxClipboardImage() {
  return nativeOnly<string | null>("dev_toolbox_read_clipboard_image");
}

export function verifyDevToolboxPepperArgon2Hash(payload: {
  cardNo: string;
  password: string;
  pepper: string;
  hash: string;
  separator?: string;
}) {
  return invokeOrWeb<DevToolboxPepperArgon2VerifyResult>(
    "dev_toolbox_pepper_argon2_verify",
    payload,
    {
      path: "/api/dev-toolbox-pepper-argon2/verify",
      init: {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
    },
  );
}
