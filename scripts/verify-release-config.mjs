import fs from "node:fs";

function readJson(path) {
  return JSON.parse(fs.readFileSync(path, "utf8"));
}

const packageJson = readJson("package.json");
const tauriConfig = readJson("src-tauri/tauri.conf.json");
const workflow = fs.readFileSync(".github/workflows/release.yml", "utf8");
const failures = [];
const cargoManifest = fs.readFileSync("src-tauri/Cargo.toml", "utf8");
const commonDependencies = cargoManifest.split("[dependencies]")[1]?.split(/\r?\n\[/)[0] || "";
const commonTauri = commonDependencies.match(/^tauri\s*=.*$/m)?.[0] || "";
const macConfig = readJson("src-tauri/tauri.macos.conf.json");
if (macConfig.app?.macOSPrivateApi || tauriConfig.app?.macOSPrivateApi) {
  if (!tauriConfig.app?.macOSPrivateApi || !commonTauri.includes('"macos-private-api"')) {
    failures.push("macOS 透明窗口配置必须与通用 tauri 依赖的 macos-private-api 特性一致，不能仅在 target 依赖中声明");
  }
}

if (packageJson.version !== tauriConfig.version) {
  failures.push(`package.json version (${packageJson.version}) 与 Tauri version (${tauriConfig.version}) 不一致`);
}
if (tauriConfig.bundle?.active !== true) failures.push("Tauri bundle.active 必须为 true");
if (tauriConfig.bundle?.createUpdaterArtifacts !== true) failures.push("Tauri updater artifacts 未启用");
if (!String(tauriConfig.plugins?.updater?.pubkey || "").trim()) failures.push("Tauri updater 公钥为空");
const endpoints = tauriConfig.plugins?.updater?.endpoints || [];
if (!endpoints.length || endpoints.some((endpoint) => !String(endpoint).startsWith("https://"))) {
  failures.push("Tauri updater endpoint 必须存在且全部使用 HTTPS");
}

for (const command of [
  "npm run build",
  "npm run verify:platform-contracts",
  "npm run verify:rust-boundary",
  "npm run verify:resource-contracts",
  "node scripts/verify-web-api-security.mjs",
  "node scripts/verify-web-api-logs.mjs",
  "npm run test:ui",
  // cargo check / cargo test 已随发布提速（0434314）移出 CI，改为发布前在本地门禁执行
]) {
  if (!workflow.includes(command)) failures.push(`发布 workflow 缺少门禁：${command}`);
}
for (const platform of ["windows-2022", "macos-15-intel"]) {
  if (!workflow.includes(platform)) failures.push(`发布 workflow 缺少平台：${platform}`);
}
// macOS arm64 托管跑机在 v0.1.176 发布时连续因容量不足被取消排队，改为在 Intel 跑机上
// 交叉编译 aarch64 目标；产物架构不变，因此这里校验构建目标而不是跑机标签。
if (!workflow.includes("--target aarch64-apple-darwin")) {
  failures.push("发布 workflow 缺少 macOS Apple Silicon（aarch64）构建目标");
}
if (/name:\s*Linux|--target x86_64-unknown-linux-gnu/.test(workflow)) {
  failures.push("发布范围暂不包含 Linux，请移除 Linux 桌面构建任务");
}
if (!workflow.includes("tauri-apps/tauri-action@v1")) failures.push("发布 workflow 缺少 Tauri 打包动作");
if (!workflow.includes("--bundles nsis")) failures.push("Windows 发布 workflow 必须生成 NSIS 安装包");
if (workflow.includes(",msi") || workflow.includes("msi,")) failures.push("CI 无法稳定打包 MSI（WiX light.exe 需 .NET 3.5 重启生效），Windows 仅保留 NSIS");
if (!workflow.includes("TAURI_SIGNING_PRIVATE_KEY is required for signed updater artifacts.")) failures.push("发布 workflow 缺少更新器签名 Secret 预检");
if (!workflow.includes("npm run verify:bundle-artifacts -- --platform windows")) failures.push("发布 workflow 缺少 Windows 安装包产物审计");
if (!workflow.includes("node scripts/normalize-updater-json.mjs")) failures.push("发布 workflow 缺少更新清单 URL 规范化步骤（latest.json 的 api assets 地址需改写为公开下载链接）");
if (!/normalize-updater-json[\s\S]{0,200}needs:\s*release|needs:\s*release[\s\S]{0,200}normalize-updater-json/.test(workflow)) failures.push("更新清单规范化步骤必须等待 release 任务完成后执行，避免覆盖 tauri-action 上传的清单");

const giteeWorkflowPath = ".github/workflows/gitee-release-sync.yml";
if (!fs.existsSync(giteeWorkflowPath)) {
  failures.push("缺少 Gitee 发布镜像工作流，发布完成后无法同步附件");
} else {
  const giteeWorkflow = fs.readFileSync(giteeWorkflowPath, "utf8");
  if (!giteeWorkflow.includes("workflow_dispatch")) failures.push("Gitee 镜像工作流缺少 workflow_dispatch，无法在 Android 签名上传后手动补齐同步");
  if (!giteeWorkflow.includes("node scripts/sync-gitee-release.mjs")) failures.push("Gitee 镜像工作流缺少附件同步脚本调用");
  if (!giteeWorkflow.includes("GITEE_TOKEN")) failures.push("Gitee 镜像工作流缺少 GITEE_TOKEN 注入");
  if (!giteeWorkflow.includes("node scripts/verify-gitee-release.mjs")) failures.push("Gitee 镜像工作流缺少同步后的附件校验步骤");
}

if (failures.length) {
  console.error("Release configuration checks failed:");
  for (const failure of failures) console.error(`- ${failure}`);
  process.exitCode = 1;
} else {
  console.log("Release configuration checks passed: version, updater, CI gates, and platform matrix");
}
