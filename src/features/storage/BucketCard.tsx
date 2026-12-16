import { MoreMenu } from "../../shared/MoreMenu";
import { SharedDialog } from "../../shared/SharedDialog";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowUp, CheckSquare, Copy, Database, Download, Ellipsis, Eye, File, Folder, Home, Link2, Pencil, RefreshCw, Save, Search, Square, Upload, X } from "lucide-react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { openUrl } from "@tauri-apps/plugin-opener";
import { runningInTauri } from "../../platform/api";
import { storageClient } from "../../platform/clients";
import { platformErrorMessage } from "../../platform/api";
import type { OssDetail, OssObjectListing, OssUploadSelection } from "../../platform/clients/storage";
import type { Account } from "../../shared/types";
import { displayValue } from "../../shared/utils/display";
import { cloudProvider } from "../cloud/catalog";
import { AiAssistButton } from "../ai/AiAssistButton";
import { ossAiSummary } from "../resources/aiResourceSummary";
import "./storage.css";

function formatBytes(value: unknown): string {
  let bytes = Number(value || 0);
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let index = 0;
  while (bytes >= 1024 && index < units.length - 1) { bytes /= 1024; index += 1; }
  return `${bytes.toFixed(index ? 2 : 0)} ${units[index]}`;
}

function formatCloudDate(value: unknown): string {
  if (!value) return "-";
  const text = String(value).trim();
  if (!text || text === "-") return "-";
  const date = new Date(text.includes("T") ? text : text.replace(" ", "T"));
  return Number.isNaN(date.getTime()) ? text : date.toLocaleString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function isViewableObject(name: string): boolean {
  return /\.(avif|bmp|gif|jpe?g|png|svg|webp|html?|pdf|txt|csv|json|xml|md|mp3|m4a|ogg|wav|mp4|webm|mov)$/i.test(name);
}

function isEditableTextObject(name: string): boolean {
  return /\.(txt|md|markdown|csv|tsv|json|jsonc|xml|ya?ml|toml|ini|conf|log|html?|css|scss|js|jsx|mjs|cjs|ts|tsx|sql|sh|bat|ps1|properties|env|svg)$/i.test(name);
}

type OssObject = {
  Key: string;
  LastModified: string;
  ETag: string;
  Size: string;
};

export function BucketCard({
  account,
  item,
  quickAction,
  onQuickActionOpened,
  onConfirm,
  onPrompt,
  onDomainsLoaded,
}: {
  account: Account;
  item: Record<string, unknown>;
  quickAction?: "files" | "stat" | null;
  onQuickActionOpened?: () => void;
  onConfirm: (message: string) => Promise<boolean>;
  onPrompt: (message: string, initialValue?: string) => Promise<string | null>;
  onDomainsLoaded?: (domains: string[]) => void;
}) {
  const [objectListing, setObjectListing] = useState<OssObjectListing | null>(null);
  const [objectDialog, setObjectDialog] = useState<"files" | "stat" | null>(null);
  const [objectPrefix, setObjectPrefix] = useState("");
  const [objectFilter, setObjectFilter] = useState("");
  const [selectedObjectKeys, setSelectedObjectKeys] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [detail, setDetail] = useState<OssDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(true);
  const [objectsLoading, setObjectsLoading] = useState(false);
  const [objectTransfer, setObjectTransfer] = useState<{ kind: "upload" | "download"; key: string } | null>(null);
  const [objectTransferMessage, setObjectTransferMessage] = useState("");
  const [textEditorObject, setTextEditorObject] = useState<(OssObject & { name: string }) | null>(null);
  const [textEditorValue, setTextEditorValue] = useState("");
  const [textEditorOriginal, setTextEditorOriginal] = useState("");
  const [textEditorLoading, setTextEditorLoading] = useState(false);
  const [textEditorSaving, setTextEditorSaving] = useState(false);
  const [textEditorError, setTextEditorError] = useState("");
  const [textEditorNotice, setTextEditorNotice] = useState("");
  const textEditorGutterRef = useRef<HTMLPreElement | null>(null);
  const textEditorLineNumbers = useMemo(() => {
    const count = Math.max(1, textEditorValue.split("\n").length);
    return Array.from({ length: count }, (_, i) => i + 1).join("\n");
  }, [textEditorValue]);
  const [isDragOver, setIsDragOver] = useState(false);
  const [cnameDialog, setCnameDialog] = useState(false);
  const [cnameValue, setCnameValue] = useState("");
  const [cnameToken, setCnameToken] = useState<Record<string, string> | null>(null);
  const [cnameLoading, setCnameLoading] = useState(false);
  const [cnameMessage, setCnameMessage] = useState("");
  const bucketName = String(item.Name || "");
  const location = String(item.Location || "");
  const isTencent = account.cloud_type === "tencent";
  const isVolcengine = account.cloud_type === "volcengine";
  const isCtyun = account.cloud_type === "ctyun";
  const isHuawei = account.cloud_type === "huawei";
  const isBaidu = account.cloud_type === "baidu";
  const supportsObjectTransfer = ["aliyun", "ctyun"].includes(account.cloud_type);
  const supportsSignedObjectUrl = account.cloud_type === "aliyun";
  const isReadOnlyBucketProvider = ["volcengine", "huawei", "baidu", "ucloud", "qiniu", "aws", "azure", "gcp", "jdcloud", "qingcloud", "ksyun"].includes(account.cloud_type);
  const endpoint = String(item.ExtranetEndpoint || (bucketName && location ? (isTencent ? `${bucketName}.cos.${location}.myqcloud.com` : isVolcengine ? `${bucketName}.tos-${location}.volces.com` : isCtyun || isHuawei || isBaidu ? "-" : `${bucketName}.${location}.aliyuncs.com`) : "-"));
  const intranetEndpoint = String(item.IntranetEndpoint || (bucketName && location && !isTencent && !isVolcengine && !isCtyun && !isHuawei && !isBaidu ? `${bucketName}.${location}-internal.aliyuncs.com` : "-"));
  const ctyunRegionNames: Record<string, string> = {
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
};

const storageClassNames: Record<string, string> = { Standard: "标准存储", IA: "低频访问", Archive: "归档存储", ColdArchive: "冷归档存储", DeepColdArchive: "深度冷归档" };
  async function fetchDetail() {
    try {
      return await storageClient.detail(account.id, bucketName, location);
    } catch (error) {
      return { storage: 0, objectCount: 0, multipartUploadCount: 0, liveChannelCount: 0, monthTraffic: 0, monthRequests: 0, acl: String(item.Acl || "private"), cnames: [], cors: [], errors: [`存储桶详情读取失败：${platformErrorMessage(error)}`] };
    }
  }
  async function loadDetail() {
    if (isReadOnlyBucketProvider) {
      setDetail(null);
      setDetailLoading(false);
      setError(`${cloudProvider(account.cloud_type).label}当前仅支持存储桶清单。`);
      return;
    }
    setDetailLoading(true);
    try {
      const value = await fetchDetail();
      setDetail(value);
      onDomainsLoaded?.(value.cnames.map((cname) => cname.Domain));
      if (value.errors.length) setError(value.errors.join("；"));
    } catch (reason) {
      setDetail(null);
      setError(platformErrorMessage(reason));
    } finally {
      setDetailLoading(false);
    }
  }
  async function loadObjects(kind: "files" | "stat", prefix = objectPrefix, marker = "") {
    if (isReadOnlyBucketProvider) {
      setError(`${cloudProvider(account.cloud_type).label}当前仅支持存储桶清单。`);
      return;
    }
    if (kind === "stat") {
      if (isCtyun) {
        setError("天翼云 ZOS 当前接口未提供桶容量统计。");
        return;
      }
      setObjectDialog("stat");
      if (!detail && !detailLoading) await loadDetail();
      return;
    }
    setObjectsLoading(true);
    setObjectDialog("files");
    try {
      setError("");
      const listing = await storageClient.objects(account.id, bucketName, location, prefix, marker);
      setObjectListing(marker && objectListing ? {
        ...listing,
        objects: [...objectListing.objects, ...listing.objects],
        prefixes: [...objectListing.prefixes, ...listing.prefixes],
      } : listing);
      setObjectPrefix(prefix);
      setObjectFilter("");
      setSelectedObjectKeys(new Set());
    } catch (reason) {
      setObjectListing(null);
      setError(platformErrorMessage(reason));
    } finally {
      setObjectsLoading(false);
    }
  }
  useEffect(() => {
    if (isReadOnlyBucketProvider) {
      setDetailLoading(false);
      onDomainsLoaded?.([]);
      setError(`${cloudProvider(account.cloud_type).label}当前仅支持存储桶清单。`);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const value = await fetchDetail();
        if (!cancelled) {
          setDetail(value);
          onDomainsLoaded?.(value.cnames.map((cname) => cname.Domain));
          if (value.errors.length) setError(value.errors.join("；"));
        }
      } catch (reason) {
        if (!cancelled) setError(platformErrorMessage(reason));
      } finally {
        if (!cancelled) setDetailLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [account.id, bucketName, location, isReadOnlyBucketProvider]);
  useEffect(() => {
    if (!quickAction) return;
    if (quickAction === "files") void loadObjects("files", "");
    else void loadObjects("stat");
    onQuickActionOpened?.();
    // The parent clears quickAction after this one-shot request is consumed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quickAction]);
  async function copyEndpoint() {
    try {
      await navigator.clipboard.writeText(endpoint);
      setNotice("域名已复制");
    } catch {
      setNotice("复制失败，请手动复制");
    }
  }
  async function copyCname(domain: string) {
    try {
      await navigator.clipboard.writeText(domain);
      setNotice(`域名已复制：${domain}`);
    } catch {
      setNotice("复制失败，请手动复制");
    }
  }
  async function setPublicRead() {
    if (!(await onConfirm(`确定要将存储桶【${bucketName}】设置为公共读吗？\n公共读权限允许任何人读取存储桶中的文件。`))) return;
    try {
      await storageClient.publicRead(account.id, bucketName, location);
      setNotice("已设置为公共读");
      await loadDetail();
    } catch (reason) {
      setNotice(`设置失败：${platformErrorMessage(reason)}`);
    }
  }
  async function setCors() {
    const origins = await onPrompt("允许来源（输入 * 表示允许所有来源）", "*");
    if (origins === null) return;
    try {
      await storageClient.cors(account.id, bucketName, location, origins);
      setNotice("CORS 配置已保存");
      await loadDetail();
    } catch (reason) { setNotice(`CORS 设置失败：${platformErrorMessage(reason)}`); }
  }
  async function createCnameToken() {
    if (!validateCname()) return;
    setCnameLoading(true);
    setCnameMessage("");
    setCnameToken(null);
    try {
      const result = await storageClient.cnameToken(account.id, bucketName, location, cnameValue);
      if (!result.token) throw new Error("OSS 未返回验证 Token，请重新获取");
      setCnameToken(result);
      setCnameMessage("验证 Token 已生成，请配置下面的 TXT 记录，等待 DNS 生效后绑定域名。");
    } catch (reason) { setCnameMessage(`获取 Token 失败：${platformErrorMessage(reason)}`); } finally { setCnameLoading(false); }
  }
  async function bindCname() {
    if (!validateCname()) return;
    setCnameLoading(true);
    setCnameMessage("");
    try {
      await storageClient.bindCname(account.id, bucketName, location, cnameValue);
      setCnameMessage("域名已绑定，请添加下面的 CNAME 解析记录。");
      await loadDetail();
    } catch (reason) { setCnameMessage(`绑定失败：${platformErrorMessage(reason)}`); } finally { setCnameLoading(false); }
  }
  async function deleteCname(domain: string) {
    if (!(await onConfirm(`确定删除自定义域名【${domain}】吗？`))) return;
    try {
      await storageClient.deleteCname(account.id, bucketName, location, domain);
      setNotice("自定义域名已删除");
      await loadDetail();
    } catch (reason) { setNotice(`删除失败：${platformErrorMessage(reason)}`); }
  }
  const acl = detail?.acl || String(item.Acl || "private");
  function validateCname() {
    if (cnameValue.includes("*")) {
      setCnameMessage("普通 OSS 存储桶请填写具体域名，例如 img.example.com，不能填写泛域名 *.example.com。");
      return false;
    }
    if (cnameValue.length > 253 || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i.test(cnameValue)) {
      setCnameMessage("请输入有效的完整域名，例如 img.example.com。");
      return false;
    }
    return true;
  }
  const cnameHost = cnameValue.toLowerCase();
  const tokenHost = `_dnsauth.${cnameHost}`;
  useEffect(() => {
    if (!cnameDialog) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.stopImmediatePropagation(); setCnameDialog(false); }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [cnameDialog]);
  const filterText = objectFilter.trim().toLocaleLowerCase();
  const folderRows = (objectListing?.prefixes || [])
    .map((prefix) => ({ key: prefix, name: prefix.slice(objectPrefix.length).replace(/\/$/, ""), prefix }))
    .filter((folder) => !filterText || folder.name.toLocaleLowerCase().includes(filterText));
  const fileRows = (objectListing?.objects || [])
    .map((object) => ({ ...object, name: object.Key.slice(objectPrefix.length) }))
    .filter((object) => !filterText || object.name.toLocaleLowerCase().includes(filterText));
  const selectableKeys = [...folderRows.map((folder) => folder.key), ...fileRows.map((object) => object.Key)];
  const selectedFileKeys = fileRows.map((object) => object.Key).filter((key) => selectedObjectKeys.has(key));
  const allVisibleSelected = selectableKeys.length > 0 && selectableKeys.every((key) => selectedObjectKeys.has(key));
  const pathSegments = objectPrefix ? objectPrefix.replace(/\/$/, "").split("/") : [];
  const parentPrefix = pathSegments.length ? `${pathSegments.slice(0, -1).join("/")}${pathSegments.length > 1 ? "/" : ""}` : "";
  function toggleObjectSelection(key: string) {
    setSelectedObjectKeys((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }
  function toggleAllVisibleObjects() {
    setSelectedObjectKeys((current) => {
      const next = new Set(current);
      if (allVisibleSelected) selectableKeys.forEach((key) => next.delete(key));
      else selectableKeys.forEach((key) => next.add(key));
      return next;
    });
  }
  async function copyObjectPaths() {
    if (!selectedObjectKeys.size) return;
    try {
      await navigator.clipboard.writeText([...selectedObjectKeys].sort().join("\n"));
      setNotice(`已复制 ${selectedObjectKeys.size} 个对象路径`);
    } catch {
      setNotice("复制失败，请手动复制对象路径");
    }
  }
  async function uploadSelection(selection: OssUploadSelection): Promise<boolean> {
    const objectKey = `${objectPrefix}${selection.name}`;
    const exists = objectListing?.objects.some((object) => object.Key === objectKey) ?? false;
    const overwrite = exists ? await onConfirm(`对象【${objectKey}】已经存在。\n继续上传将覆盖原文件，确定继续吗？`) : false;
    if (exists && !overwrite) {
      await storageClient.discardUpload(selection.token);
      return false;
    }
    setObjectTransfer({ kind: "upload", key: objectKey });
    setObjectTransferMessage(`正在上传 ${selection.name}（${formatBytes(selection.size)}）…`);
    await storageClient.upload(account.id, bucketName, location, objectKey, selection.token, overwrite);
    return true;
  }
  async function uploadObject() {
    if (!supportsObjectTransfer) { setObjectTransferMessage("当前云厂商暂不支持文件上传与下载"); return; }
    if (!runningInTauri) { setObjectTransferMessage("上传文件仅支持桌面客户端"); return; }
    try {
      setError("");
      setObjectTransfer({ kind: "upload", key: "" });
      setObjectTransferMessage("请选择要上传的本机文件…");
      const selection = await storageClient.selectUploadFile();
      if (!selection) { setObjectTransferMessage("已取消上传"); return; }
      if (await uploadSelection(selection)) {
      setObjectTransferMessage(`已上传到 ${isCtyun ? "zos" : "oss"}://${bucketName}/${objectPrefix}${selection.name}`);
        await loadObjects("files", objectPrefix);
      } else setObjectTransferMessage("已取消上传");
    } catch (reason) {
      setError(`上传失败：${platformErrorMessage(reason)}`);
      setObjectTransferMessage("上传未完成，请根据错误提示重试");
    } finally { setObjectTransfer(null); }
  }
  async function uploadDroppedObjects(paths: string[]) {
    if (!supportsObjectTransfer || !runningInTauri || objectTransfer || !paths.length) return;
    const uniquePaths = [...new Set(paths)].slice(0, 20);
    setIsDragOver(false);
    setObjectTransfer({ kind: "upload", key: "" });
    setObjectTransferMessage(`已接收 ${uniquePaths.length} 个文件，准备上传…`);
    try {
      setError("");
      let uploaded = 0;
      for (const sourcePath of uniquePaths) {
        const selection = await storageClient.stageUploadFile(sourcePath);
        if (await uploadSelection(selection)) uploaded += 1;
      }
      setObjectTransferMessage(uploaded ? `已上传 ${uploaded} 个文件` : "已取消上传");
      if (uploaded) await loadObjects("files", objectPrefix);
    } catch (reason) {
      setError(`拖拽上传失败：${platformErrorMessage(reason)}`);
      setObjectTransferMessage("部分文件可能未完成，请根据错误提示重试");
    } finally { setObjectTransfer(null); }
  }
  useEffect(() => {
    if (!runningInTauri || objectDialog !== "files" || !supportsObjectTransfer) return;
    let unlisten: (() => void) | undefined;
    void getCurrentWebview().onDragDropEvent((event) => {
      if (event.payload.type === "over") setIsDragOver(true);
      else if (event.payload.type === "drop") void uploadDroppedObjects(event.payload.paths);
      else setIsDragOver(false);
    }).then((dispose) => { unlisten = dispose; }).catch(() => {});
    return () => { unlisten?.(); setIsDragOver(false); };
    // The listener follows the current directory so dropped files use its prefix.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [objectDialog, objectPrefix, supportsObjectTransfer, objectTransfer]);
  async function downloadObject(object: OssObject & { name: string }) {
    if (!supportsObjectTransfer) {
      setObjectTransferMessage("当前云厂商暂不支持文件上传与下载");
      return;
    }
    if (!runningInTauri) {
      setObjectTransferMessage("下载文件仅支持桌面客户端");
      return;
    }
    setObjectTransfer({ kind: "download", key: object.Key });
    setObjectTransferMessage(`请选择 ${object.name} 的下载位置…`);
    setError("");
    try {
      const target = await storageClient.download(account.id, bucketName, location, object.Key);
      setObjectTransferMessage(target ? `下载完成：${target}` : "已取消下载");
    } catch (reason) {
      setError(`下载失败：${platformErrorMessage(reason)}`);
      setObjectTransferMessage("下载未完成，请根据错误提示重试");
    } finally {
      setObjectTransfer(null);
    }
  }
  async function getObjectUrl(object: OssObject & { name: string }) {
    if (!supportsSignedObjectUrl || !runningInTauri) { setObjectTransferMessage("在线查看和临时链接目前仅支持桌面客户端的阿里云 OSS"); return null; }
    return storageClient.objectUrl(account.id, bucketName, location, object.Key);
  }
  async function viewObject(object: OssObject & { name: string }) {
    try {
      setError("");
      const url = await getObjectUrl(object);
      if (!url) return;
      await openUrl(url);
      setObjectTransferMessage(`已打开在线查看：${object.name}`);
    } catch (reason) { setError(`在线查看失败：${platformErrorMessage(reason)}`); }
  }
  async function editTextObject(object: OssObject & { name: string }) {
    if (!supportsObjectTransfer || !runningInTauri) { setObjectTransferMessage("在线编辑目前仅支持桌面客户端的阿里云 OSS 与天翼云 ZOS"); return; }
    if (!isEditableTextObject(object.name)) return;
    if (Number(object.Size) > 2 * 1024 * 1024) { setObjectTransferMessage("在线编辑仅支持 2 MiB 以内的文本文件，请先下载编辑后再上传"); return; }
    setTextEditorObject(object);
    setTextEditorValue("");
    setTextEditorOriginal("");
    setTextEditorError("");
    setTextEditorNotice("");
    setTextEditorLoading(true);
    try {
      const content = await storageClient.readText(account.id, bucketName, location, object.Key);
      setTextEditorValue(content);
      setTextEditorOriginal(content);
    } catch (reason) {
      setTextEditorError(platformErrorMessage(reason));
    } finally { setTextEditorLoading(false); }
  }
  async function saveTextObject() {
    if (!textEditorObject || textEditorSaving || textEditorValue === textEditorOriginal) return;
    setTextEditorSaving(true);
    setTextEditorError("");
    setTextEditorNotice("");
    try {
      await storageClient.writeText(account.id, bucketName, location, textEditorObject.Key, textEditorValue);
      setTextEditorOriginal(textEditorValue);
      setTextEditorNotice(isCtyun ? "已保存到 ZOS" : "已保存到 OSS");
      void loadObjects("files", objectPrefix);
    } catch (reason) { setTextEditorError(`保存失败：${platformErrorMessage(reason)}`); }
    finally { setTextEditorSaving(false); }
  }
  async function leaveTextEditor() {
    if (textEditorSaving) return;
    if (textEditorValue !== textEditorOriginal && !(await onConfirm("文件有未保存的修改，确定放弃并返回列表吗？"))) return;
    setTextEditorObject(null);
  }
  async function closeObjectDialog() {
    if (textEditorObject && textEditorValue !== textEditorOriginal) {
      if (!(await onConfirm("文件有未保存的修改，确定放弃并关闭文件列表吗？"))) return;
    }
    if (textEditorSaving) return;
    setTextEditorObject(null);
    setObjectDialog(null);
  }
  useEffect(() => {
    if (!textEditorObject || textEditorLoading || textEditorSaving) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void saveTextObject();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [textEditorObject, textEditorValue, textEditorOriginal, textEditorLoading, textEditorSaving]);
  async function copyObjectUrl(object: OssObject & { name: string }) {
    try {
      setError("");
      const url = await getObjectUrl(object);
      if (!url) return;
      await navigator.clipboard.writeText(url);
      setObjectTransferMessage(`URL 已复制：${object.name}`);
    } catch (reason) { setError(`复制 URL 失败：${platformErrorMessage(reason)}`); }
  }
  async function downloadSelectedObjects() {
    if (!selectedFileKeys.length || objectTransfer) return;
    if (!supportsObjectTransfer) { setObjectTransferMessage("当前云厂商暂不支持文件上传与下载"); return; }
    if (!runningInTauri) { setObjectTransferMessage("下载文件仅支持桌面客户端"); return; }
    if (!(await onConfirm(`将下载当前目录中选中的 ${selectedFileKeys.length} 个文件。\n下载时请选择保存目录，若存在同名文件会被替换，确定继续吗？`))) return;
    setObjectTransfer({ kind: "download", key: "*" });
    setObjectTransferMessage(`正在准备下载 ${selectedFileKeys.length} 个文件，请选择保存目录…`);
    setError("");
    try {
      const targets = await storageClient.downloadMany(account.id, bucketName, location, selectedFileKeys);
      setObjectTransferMessage(targets ? `已下载 ${targets.length} 个文件` : "已取消批量下载");
    } catch (reason) {
      setError(`批量下载失败：${platformErrorMessage(reason)}`);
      setObjectTransferMessage("批量下载未完成，请根据错误提示重试");
    } finally { setObjectTransfer(null); }
  }
  return (
    <article className="bucket-card">
      <div className="bucket-header">
        <strong><Database size={16} aria-hidden="true" />{displayValue(item.Name)}</strong>
        <span className="bucket-acl">{acl === "public-read-write" ? "公共读写" : acl === "public-read" ? "公共读" : "私有"}</span>
        {notice && <div className="bucket-notice">{notice}</div>}
      </div>
      <div className="bucket-overview">
        <div title={isCtyun && location ? `地域 ID：${location}` : undefined}>
          <span>地域：</span>
          {isCtyun ? (ctyunRegionNames[location] || displayValue(item.Location)) : displayValue(item.Location)}
        </div>
        <div>
          <span>存储类型：</span>
          {storageClassNames[String(item.StorageClass || "Standard")] || displayValue(item.StorageClass)}
        </div>
      </div>
      <div className="bucket-detail-box">
        {isReadOnlyBucketProvider ? <span>{cloudProvider(account.cloud_type).label}当前仅同步存储桶清单。</span> : detailLoading ? <span className="bucket-detail-loading"><RefreshCw className="spin" size={13} /> 正在读取存储桶详情…</span> : isCtyun ? <>
          <span>访问权限：{acl === "public-read-write" ? "公共读写" : acl === "public-read" ? "公共读" : "私有"}</span>
          <span>CORS 配置：{detail?.cors?.length ? detail.cors.map((rule, index) => <i className="bucket-cors" key={index} title={`来源：${rule.origin.join(", ")}\n方法：${rule.method.join(", ")}\nHeader：${rule.header.join(", ")}`}>{rule.origin.join(", ") || "*"}</i>) : "未配置"}</span>
        </> : <>
          <span>存储容量：{formatBytes(detail?.storage)}</span>
          <span>文件数量：{detail?.objectCount || 0} 个</span>
          <span>当月流量：{formatBytes(detail?.monthTraffic)}</span>
          <span>当月请求：{detail?.monthRequests || 0} 次</span>
          <span>自定义域名：{detail?.cnames?.length ? detail.cnames.map((cname) => <span className="bucket-cname-item" key={cname.Domain}><button className="bucket-cname-copy" type="button" title={`复制域名 ${cname.Domain}`} aria-label={`复制域名 ${cname.Domain}`} onClick={() => void copyCname(cname.Domain)}><Copy size={12} aria-hidden="true" /></button><button className="bucket-cname" type="button" title={`删除域名 ${cname.Domain}`} onClick={() => void deleteCname(cname.Domain)}>{cname.Domain}<X size={12} aria-hidden="true" /></button></span>) : "未绑定"}</span>
          <span>CORS 配置：{detail?.cors?.length ? detail.cors.map((rule, index) => <i className="bucket-cors" key={index} title={`来源：${rule.origin.join(", ")}\n方法：${rule.method.join(", ")}\nHeader：${rule.header.join(", ")}`}>{rule.origin.join(", ") || "*"}</i>) : "未配置"}</span>
        </>}
      </div>
      <details className="bucket-connection-details">
        <summary>域名与创建信息</summary>
        {isCtyun ? (() => {
          const raw = (item._raw && typeof item._raw === "object" ? item._raw : {}) as Record<string, unknown>;
          const endpointHost = endpoint.replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
          const bucketPublicUrl = bucketName && endpointHost && endpointHost !== "-" ? `https://${bucketName}.${endpointHost}` : "-";
          const intranetIpv4 = String(
            (intranetEndpoint && intranetEndpoint !== "-" ? intranetEndpoint : "") ||
              raw.intranetEndpoint ||
              raw.internalEndpoint ||
              raw.ipv4Endpoint ||
              "-",
          );
          const intranetIpv6 = String(
            item.IntranetIpv6Endpoint ||
              raw.intranetIpv6Endpoint ||
              raw.ipv6Endpoint ||
              raw.internalIpv6Endpoint ||
              "-",
          );
          const copyText = (label: string, value: string) => {
            if (!value || value === "-") return;
            void navigator.clipboard.writeText(value).then(() => setNotice(`已复制${label}：${value}`)).catch(() => setNotice("复制失败"));
          };
          const rows = [
            { label: "终端节点 (Endpoint)", value: endpoint },
            { label: "Bucket 外网访问", value: bucketPublicUrl },
            { label: "同资源池内网访问 (IPv4)", value: intranetIpv4 },
            { label: "同资源池内网访问 (IPv6)", value: intranetIpv6 },
          ].filter((row) => row.value && row.value !== "-");
          return (
            <div className="bucket-info">
              {rows.map((row) => (
                <div key={row.label}>
                  <span>{row.label}</span>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                    <code>{row.value}</code>
                    {row.value && row.value !== "-" ? (
                      <button
                        type="button"
                        className="bucket-cname-copy"
                        title={`复制${row.label}`}
                        aria-label={`复制${row.label}`}
                        onClick={() => copyText(row.label, row.value)}
                      >
                        <Copy size={12} aria-hidden="true" />
                      </button>
                    ) : null}
                  </span>
                </div>
              ))}
              <div><span>创建时间</span><time>{formatCloudDate(item.CreationDate)}</time></div>
            </div>
          );
        })() : (
          <div className="bucket-info">
            <div><span>外网域名</span><code>{endpoint}</code></div>
            <div><span>内网域名</span><code>{intranetEndpoint}</code></div>
            <div><span>创建时间</span><time>{formatCloudDate(item.CreationDate)}</time></div>
          </div>
        )}
      </details>
      <div className="bucket-actions">
      {(!isReadOnlyBucketProvider || isCtyun) && <>
        <button
          className="layui-btn layui-btn-xs layui-btn-normal"
          disabled={objectsLoading}
          onClick={() => void loadObjects("files")}
        >
          <RefreshCw className={objectsLoading ? "spin" : undefined} size={13} />
          {objectsLoading ? "读取中…" : "文件列表"}
        </button>
        {!isCtyun && <button
          className="layui-btn layui-btn-xs"
          disabled={objectsLoading}
          onClick={() => void loadObjects("stat")}
        >
          <RefreshCw className={objectsLoading ? "spin" : undefined} size={13} />
          {objectsLoading ? "读取中…" : "容量统计"}
        </button>}
        {!isTencent && <button className="layui-btn layui-btn-xs layui-btn-warm" onClick={() => void setPublicRead()}>设置公共读</button>}
        {!isTencent && <button className="layui-btn layui-btn-xs layui-btn-danger" onClick={() => void setCors()}>设置跨域</button>}
        {!isTencent && !isCtyun && <button className="layui-btn layui-btn-xs bucket-cname-btn" onClick={() => { setCnameDialog(true); setCnameToken(null); setCnameMessage(""); }}>添加域名</button>}
        <button className="layui-btn layui-btn-xs layui-btn-primary" onClick={() => void copyEndpoint()}>复制域名</button>
      </>}
      {!isReadOnlyBucketProvider && <span className="bucket-ai-action"><AiAssistButton task="diagnose" title="AI 存储配置建议" text={() => ossAiSummary(item, runningInTauri ? null : detail)} disabled={detailLoading} /></span>}
      </div>
      {error && <div className="bucket-inline-error">{error}</div>}
      {objectDialog && (
        <SharedDialog
          sizeStorageKey={`storage:${account.cloud_type}:${objectDialog}`}
          title={textEditorObject ? "在线编辑" : objectDialog === "files" ? "文件列表" : "容量统计"}
          eyebrow={bucketName}
          className="resource-modal oss-object-dialog"
          backdropClassName="resource-modal-backdrop"
          closeLabel="关闭文件列表"
          closeDisabled={textEditorSaving}
          preserveSize={objectDialog === "files"}
          onClose={() => void closeObjectDialog()}
          footer={
            textEditorObject ? (
              <div className="oss-text-editor-footer">
                <span className="oss-text-editor-hint">
                  保存会直接覆盖云端对象 · 快捷键：Ctrl/⌘ + S
                </span>
                <div className="oss-text-editor-footer-actions">
                  <button
                    type="button"
                    className="secondary"
                    disabled={textEditorSaving}
                    onClick={() => void leaveTextEditor()}
                  >
                    <ArrowLeft size={14} aria-hidden="true" />
                    返回文件列表
                  </button>
                  <button
                    type="button"
                    className="primary"
                    disabled={textEditorLoading || textEditorSaving || textEditorValue === textEditorOriginal}
                    onClick={() => void saveTextObject()}
                  >
                    <Save size={14} aria-hidden="true" />
                    {textEditorSaving ? "保存中…" : "保存"}
                  </button>
                </div>
              </div>
            ) : undefined
          }
        >
            {error && <div className="error-list">{error}</div>}
            {objectDialog === "stat" ? (
              <div className="oss-stat-grid">
                <div><span>存储桶</span><strong>{bucketName}</strong></div>
                <div><span>文件数量</span><strong>{detail?.objectCount || 0} 个</strong></div>
                <div><span>存储容量</span><strong>{formatBytes(detail?.storage)}</strong></div>
                <div><span>分片数量</span><strong>{detail?.multipartUploadCount || 0} 个</strong></div>
                <div><span>活跃直播通道</span><strong>{detail?.liveChannelCount || 0} 个</strong></div>
              </div>
            ) : textEditorObject ? (
              <section className="oss-text-editor" aria-label={`编辑 ${textEditorObject.name}`}>
                <div className="oss-text-editor-toolbar">
                  <strong title={textEditorObject.Key}>{textEditorObject.Key || textEditorObject.name}</strong>
                  <span>{textEditorValue.length.toLocaleString()} 字符 · UTF-8 · 最大 2 MiB</span>
                </div>
                {textEditorError && <div className="error-list" role="alert">{textEditorError}</div>}
                {textEditorNotice && <div className="oss-transfer-status" role="status" aria-live="polite">{textEditorNotice}</div>}
                {textEditorLoading ? (
                  <div className="detail-empty"><RefreshCw className="spin" size={17} />正在读取文件内容…</div>
                ) : (
                  <div className="oss-text-editor-surface">
                    <pre ref={textEditorGutterRef} className="oss-text-editor-gutter" aria-hidden="true">
                      {textEditorLineNumbers}
                    </pre>
                    <textarea
                      className="oss-text-editor-input"
                      aria-label="文件内容"
                      spellCheck={false}
                      wrap="off"
                      value={textEditorValue}
                      onScroll={(event) => {
                        if (textEditorGutterRef.current) {
                          textEditorGutterRef.current.scrollTop = event.currentTarget.scrollTop;
                        }
                      }}
                      onChange={(event) => {
                        setTextEditorValue(event.target.value);
                        setTextEditorNotice("");
                      }}
                    />
                  </div>
                )}
              </section>
            ) : (
              <div className="oss-browser">
                <div className="oss-browser-toolbar">
                <div className="oss-browser-pathbar">
                  <div className="oss-browser-nav" aria-label="目录导航">
                    <button title="向上一级" disabled={!objectPrefix || objectsLoading} onClick={() => void loadObjects("files", parentPrefix)}><ArrowUp size={16} /></button>
                    <button title="返回存储桶根目录" disabled={!objectPrefix || objectsLoading} onClick={() => void loadObjects("files", "")}><Home size={16} /></button>
                    <button title="刷新当前目录" disabled={objectsLoading} onClick={() => void loadObjects("files", objectPrefix)}><RefreshCw className={objectsLoading ? "spin" : undefined} size={16} /></button>
                  </div>
                  <div className="oss-browser-address" title={`oss://${bucketName}/${objectPrefix}`}><span>oss://{bucketName}/</span>{pathSegments.map((segment, index) => <button key={`${segment}-${index}`} onClick={() => void loadObjects("files", `${pathSegments.slice(0, index + 1).join("/")}/`)}>{segment}/</button>)}</div>
                  <label className="oss-browser-search"><Search size={15} /><input value={objectFilter} onChange={(event) => setObjectFilter(event.target.value)} aria-label="按名称筛选文件" placeholder="按名称筛选" /></label>
                </div>
                <div className="oss-browser-actions">
                  <button className="oss-browser-command oss-upload-command" disabled={!supportsObjectTransfer || Boolean(objectTransfer) || objectsLoading} title={!supportsObjectTransfer ? "当前云厂商暂不支持对象上传" : runningInTauri ? `上传到 ${isCtyun ? "zos" : "oss"}://${bucketName}/${objectPrefix}，也可拖拽文件到列表上传` : "仅桌面客户端支持上传"} onClick={() => void uploadObject()}><Upload size={15} />{objectTransfer?.kind === "upload" ? "上传中…" : "上传文件"}</button>
                  <button className="oss-browser-command oss-batch-download-command" disabled={!supportsObjectTransfer || !selectedFileKeys.length || Boolean(objectTransfer)} title={selectedFileKeys.length ? `批量下载选中的 ${selectedFileKeys.length} 个文件` : "先勾选文件"} onClick={() => void downloadSelectedObjects()}><Download size={15} />批量下载{selectedFileKeys.length ? ` (${selectedFileKeys.length})` : ""}</button>
                  <button className="oss-browser-command" disabled={!selectedObjectKeys.size} onClick={() => void copyObjectPaths()}><Copy size={15} />复制路径{selectedObjectKeys.size ? ` (${selectedObjectKeys.size})` : ""}</button>
                  <button className="oss-browser-icon" title={allVisibleSelected ? "取消全选" : "全选当前目录"} disabled={!selectableKeys.length} onClick={toggleAllVisibleObjects}>{allVisibleSelected ? <CheckSquare size={17} /> : <Square size={17} />}</button>
                  <span>{objectListing ? `${folderRows.length} 个目录，${fileRows.length} 个文件` : "正在读取目录..."}</span>
                </div>
                </div>
                {supportsObjectTransfer && isDragOver && <div className="oss-drop-zone is-drag-over" role="status" aria-label="拖拽文件上传区域"><Upload size={16} /><span>松开鼠标以上传文件</span></div>}
                {(objectTransferMessage || !supportsObjectTransfer) && <div className={`oss-transfer-status${objectTransfer ? " is-active" : ""}`} role="status" aria-live="polite">{objectTransfer && <RefreshCw className="spin" size={14} />}{objectTransferMessage || "当前云厂商暂只支持对象浏览；文件上传与下载已在阿里云 OSS 可用。"}</div>}
                <div className="resource-table-wrap oss-object-table">
                  {objectsLoading && !objectListing ? <div className="detail-empty"><RefreshCw className="spin" size={17} />正在读取目录...</div> : folderRows.length || fileRows.length ? <table><thead><tr><th className="oss-object-check"><input aria-label="全选" type="checkbox" checked={allVisibleSelected} onChange={toggleAllVisibleObjects} /></th><th>名称</th><th>类型 / 大小</th><th>最后修改时间</th><th>ETag</th><th className="oss-object-operation">操作</th></tr></thead><tbody>
                    {folderRows.map((folder) => <tr className="oss-folder-row" key={folder.key}><td className="oss-object-check"><input aria-label={`选择目录 ${folder.name}`} type="checkbox" checked={selectedObjectKeys.has(folder.key)} onChange={() => toggleObjectSelection(folder.key)} /></td><td><button className="oss-object-name" title={`打开 ${folder.name}`} onClick={() => void loadObjects("files", folder.prefix)}><Folder size={17} /><span>{folder.name}</span></button></td><td><span className="oss-object-kind">目录</span></td><td>-</td><td>-</td><td className="oss-object-operation">-</td></tr>)}
                    {fileRows.map((object) => <tr key={object.Key}>
                      <td className="oss-object-check"><input aria-label={`选择文件 ${object.name}`} type="checkbox" checked={selectedObjectKeys.has(object.Key)} onChange={() => toggleObjectSelection(object.Key)} /></td>
                      <td><span className="oss-object-file" title={object.name}><File size={16} /><span>{object.name}</span></span></td>
                      <td>{formatBytes(object.Size)}</td>
                      <td>{formatCloudDate(object.LastModified)}</td>
                      <td><code className="oss-object-etag" title={object.ETag}>{object.ETag || "-"}</code></td>
                      <td className="oss-object-operation"><div className="oss-object-actions">
                        <button className="oss-file-command oss-file-download" disabled={!supportsObjectTransfer || Boolean(objectTransfer)} title={supportsObjectTransfer ? `下载 ${object.name} 并指定保存位置` : "当前云厂商暂不支持对象下载"} onClick={() => void downloadObject(object)}>{objectTransfer?.kind === "download" && objectTransfer.key === object.Key ? <RefreshCw className="spin" size={14} aria-hidden="true" /> : <Download size={14} aria-hidden="true" />}下载</button>
                        {isViewableObject(object.name) && <button className="oss-file-command" disabled={!supportsSignedObjectUrl || Boolean(objectTransfer)} title={`在线查看 ${object.name}`} onClick={() => void viewObject(object)}><Eye size={14} aria-hidden="true" />查看</button>}
                        <MoreMenu label="更多" triggerIcon={<Ellipsis size={14} aria-hidden="true" />} triggerClassName="oss-file-command" triggerTitle={`更多操作：${object.name}`} triggerAriaLabel={`更多操作：${object.name}`} items={[
                          ...(isEditableTextObject(object.name) ? [{ id: "edit", label: "在线编辑", icon: <Pencil size={14} aria-hidden="true" />, disabled: !supportsObjectTransfer || !runningInTauri || Boolean(objectTransfer) || Number(object.Size) > 2 * 1024 * 1024, title: Number(object.Size) > 2 * 1024 * 1024 ? "文件超过 2 MiB，暂不支持在线编辑" : !runningInTauri ? "仅桌面客户端支持在线编辑" : "在线编辑文本文件", onSelect: () => void editTextObject(object) }] : []),
                          { id: "copy-url", label: "复制临时链接", icon: <Link2 size={14} aria-hidden="true" />, disabled: !supportsSignedObjectUrl || Boolean(objectTransfer), onSelect: () => void copyObjectUrl(object) },
                        ]} />
                      </div></td>
                    </tr>)}
                  </tbody></table> : <div className="detail-empty">{error || (objectFilter ? "没有符合筛选条件的对象" : "此目录暂无对象")}</div>}
                  {objectListing?.isTruncated && objectListing.nextMarker && <div className="oss-browser-more"><button className="secondary" disabled={objectsLoading} onClick={() => void loadObjects("files", objectPrefix, objectListing.nextMarker)}>{objectsLoading ? "读取中..." : "加载更多"}</button></div>}
                </div>
              </div>
            )}
        </SharedDialog>
      )}
      {cnameDialog && (
        <SharedDialog sizeStorageKey={`storage:${account.cloud_type}:cname`} title="添加自定义域名" eyebrow={bucketName} className="resource-modal oss-cname-dialog" backdropClassName="resource-modal-backdrop" closeLabel="关闭自定义域名" onClose={() => setCnameDialog(false)}>
            <label className="oss-cname-input"><span>域名</span><input disabled={cnameLoading} value={cnameValue} onChange={(event) => { setCnameValue(event.target.value.trim()); setCnameToken(null); setCnameMessage(""); }} placeholder="例如 img.example.com" /></label>
            <div className="oss-cname-steps"><p>1. 获取验证 Token。</p><p>2. 在 DNS 服务商添加 TXT 记录验证域名。</p><p>3. DNS 生效后绑定域名，再添加 CNAME 记录。</p></div>
            {cnameMessage && <div className="oss-cname-steps" role="status" aria-live="polite">{cnameMessage}</div>}
            <p>填写具体域名，不支持 *.example.com。以下记录名为完整名称，在 DNS 控制台填写时请去掉当前 DNS 区域的后缀。</p>
            {cnameToken && <div className="oss-cname-records"><strong>TXT 验证记录</strong><div><span>类型</span><code>TXT</code></div><div><span>完整记录名</span><code>{tokenHost}</code></div><div><span>记录值</span><code>{cnameToken.token || "未返回 Token"}</code></div><strong>CNAME 解析记录</strong><div><span>类型</span><code>CNAME</code></div><div><span>完整记录名</span><code>{cnameHost}</code></div><div><span>记录值</span><code>{endpoint}</code></div></div>}
            <div className="oss-cname-actions"><button className="layui-btn layui-btn-primary" disabled={!cnameValue || cnameLoading} onClick={() => void createCnameToken()}>{cnameLoading ? "处理中…" : "获取验证 Token"}</button><button className="layui-btn" disabled={!cnameValue || cnameLoading} onClick={() => void bindCname()}>绑定域名</button></div>
        </SharedDialog>
      )}
    </article>
  );
}
