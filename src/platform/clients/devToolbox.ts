import { invoke, isTauri } from "@tauri-apps/api/core";
import { invokeOrWeb, jsonRequest } from "./base";

export type DevToolboxAesAlgorithm = "aes-128-cbc" | "aes-192-cbc" | "aes-256-cbc";
export type DevToolboxKeyEncoding = "hex" | "utf8";
export type DevToolboxOutputFormat = "hex_upper" | "hex_lower" | "base64";
export type DevToolboxHashAlgorithm = "md5" | "sha1" | "sha256" | "sha512" | "hmac-sha256";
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
