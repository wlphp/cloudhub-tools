<p align="center">
  <img src="public/cloudhub-logo.png" alt="云枢工具箱图标" width="112" />
</p>

<h1 align="center">云枢工具箱 · CloudHub Tools</h1>

<p align="center">
  本地优先的多云资产管理工作台
</p>

<p align="center">
  <a href="https://github.com/wlphp/cloudhub-tools/releases"><img alt="GitHub Release" src="https://img.shields.io/github/v/release/wlphp/cloudhub-tools?label=Release&logo=github"></a>
  <img alt="Windows" src="https://img.shields.io/badge/Windows-x64-0078D4?logo=windows&logoColor=white">
  <img alt="macOS" src="https://img.shields.io/badge/macOS-Intel%20%2B%20Apple%20Silicon-111111?logo=apple&logoColor=white">
  <img alt="Android" src="https://img.shields.io/badge/Android-ARM64-3DDC84?logo=android&logoColor=white">
  <img alt="iOS" src="https://img.shields.io/badge/iOS-Xcode%20Archive-555555?logo=apple&logoColor=white">
</p>

云枢工具箱面向需要同时维护多家云厂商资源的开发者、运维人员和小团队：把云账号、服务器、域名、对象存储、云数据库、Redis 与边缘资源集中到一个本机工作台中，统一搜索、筛选、同步和进入运维操作。域名解析、SSH/RDP、面板监控、对象存储浏览、证书、内网穿透和审计等能力围绕“云资产管理”主线展开；AI、备忘录、网络调试和桌面工具作为可按需启用的辅助能力。

一句话：**云服务器太多、云厂商太杂？用一个本地工作台，把账号、资产和运维入口统一管起来。**

基于 Tauri 2 + React 19 构建，桌面端与手机端同版本发布：

- **桌面端**：Windows x64、macOS（Apple Silicon / Intel）
- **手机端**：Android ARM64（APK）、iOS（未签名 Xcode 归档，需自行签名侧载）

账号凭证、同步资产和操作记录默认保存在当前设备。当前发布渠道暂不提供 Linux 安装包。

## 界面预览

桌面端 v0.1.195 亮色主题，以下截图使用公开演示数据，不包含真实账号或凭据。截图用于仓库文档说明；如需根据最新构建一键重拍并同步官网素材，可运行 `python scripts/capture-site-assets.py`。

| 账号管理 | 资产管理 |
| --- | --- |
| ![账号管理](docs/screenshots/accounts.png) | ![资产管理](docs/screenshots/resources.png) |
| **面板管理** | **终端管理** |
| ![面板管理](docs/screenshots/panels.png) | ![终端管理](docs/screenshots/terminal.png) |
| **软件商店** | **Claude 管理** |
| ![软件商店](docs/screenshots/store.png) | ![Claude 管理](docs/screenshots/claude.png) |

### 手机端预览

以下为手机端 v0.1.195 亮色主题截图，演示数据仅用于展示，不包含真实账号或凭据。

<table>
  <tr>
    <th>首页工作台</th>
    <th>云账号</th>
    <th>云服务器</th>
    <th>域名与 DNS</th>
  </tr>
  <tr>
    <td><img src="docs/screenshots/mobile-home.png" alt="手机端首页工作台" width="200" /></td>
    <td><img src="docs/screenshots/mobile-accounts.png" alt="手机端云账号列表" width="200" /></td>
    <td><img src="docs/screenshots/mobile-servers.png" alt="手机端云服务器列表" width="200" /></td>
    <td><img src="docs/screenshots/mobile-domains.png" alt="手机端域名与 DNS 列表" width="200" /></td>
  </tr>
</table>

## 核心功能

- **多云账号中心**：维护 16 家云厂商账号、分组、默认地域和启用状态，按云厂商展示品牌图标；凭证经本机加密保存，支持账号连通性验证、余额查询，以及单账号/批量拉取资产时的**实时同步终端日志**。
- **统一资产视图与安全组**：按账号选择资源类型同步到本地缓存，集中查看服务器、轻量应用服务器、域名、对象存储、云数据库、Redis 和边缘安全加速等资产；支持按云厂商、地域、类型、状态和关键字筛选、收藏常用资源，以及**云服务器安全组入站/出站规则查看与管理**。
- **服务器与运维入口**：从资产直接进入 SSH 或 Windows RDP；桌面与手机双端均内置 SSH 终端，提供远程目录、文件上传下载、编辑、快捷命令和终端审计等辅助能力。
- **域名与 DNS**：双端查看域名、解析记录、WHOIS 和到期状态；在云厂商能力允许时直接添加、编辑、启停或删除解析记录。
- **对象存储与数据服务**：双端浏览存储桶、文件、容量、CNAME 与 CORS；统一查看云数据库和 Redis 实例信息，支持的服务商提供进一步管理入口。
- **面板与监控**：双端统一接入宝塔面板和 aaPanel，查看在线状态、版本、CPU、内存、磁盘与网络信息，支持快速重启、打开面板或关联服务器 SSH。
- **多渠道加密云同步与跨设备迁移**：本地优先的同时，支持按需配置 **WebDAV、S3 兼容存储、阿里云 OSS** 云同步渠道，提供加密备份上传、历史版本搜索与按模块恢复、上传/下载记录，以及**局域网二维码 / App 内微信式扫一扫**跨设备迁移。
- **本地审计、监控预警与应用锁**：操作日志、云 API 请求日志、资源与证书到期巡检、运维指标监控预警均保留在本机，并支持 **PIN 码 / 图案手势应用锁**保护敏感运维数据。

## 软件商店：按需启用，不喧宾夺主

云枢工具箱的主线是多云资产管理。其他能力以官方应用形式收纳在「软件商店」，可以按需启用、排序并自定义是否出现在首页或侧边栏；应用不加载第三方插件代码。

| 应用 | 分类 | 说明 | 平台 |
| --- | --- | --- | --- |
| 云效流水线 | 开发工具 | 管理云效连接、查看流水线及运行记录，按需触发执行 | 桌面 + 手机 |
| HTTPS 证书 | 运维工具 | 申请（Let's Encrypt / ZeroSSL）、导入和管理 HTTPS 证书及自动续期 | 桌面 + 手机 |
| 身份验证器 | 安全工具 | 管理本地 TOTP 动态验证码及验证器条目 | 桌面 + 手机 |
| AI 模型供应商 | AI 工具 | 统一管理 OpenAI / Claude / Gemini 兼容接口、模型清单与视觉能力开关 | 桌面 + 手机 |
| 备忘录 | 效率工具 | 按公司、个人等分组记录备忘，支持代码、账号密码等标签、全文检索与到点提醒 | 桌面 + 手机 |
| 邮箱客户端 | 效率工具 | 管理常用 IMAP / SMTP 邮箱连接，收发与检索邮件 | 桌面 + 手机 |
| 网络测速 / IP 查询 | 网络工具 | 带宽延迟测速、IP 归属地与纯净度 / 风控检测、实时监测 | 桌面 + 手机 |
| 编程工具箱 | 开发工具 | AES 加解密、秘钥管理、MD5 / SHA256 / HMAC 哈希摘要等常用开发工具 | 桌面 + 手机 |
| Claude 管理 / Claude Desktop | AI 工具 | 管理 Claude Code 与 Claude Desktop 供应商、模型映射、直连/聚合路由及本机配置 | 桌面 |
| Codex / Antigravity / Pi 管理 | AI 工具 | 管理 Codex、Antigravity、Pi 编码助手账号、配额、模型供应商与本地配置 | 桌面 |
| 内网穿透（FRP） | 运维工具 | 管理本地 FRP 连接、代理规则和运行状态 | 桌面 |
| 云盘挂载 | 存储工具 | 挂载阿里云盘、OSS / S3 / R2 / MinIO 等对象存储为本地磁盘（WinFsp / macFUSE） | 桌面 |
| HTTP 调试代理 | 开发工具 | 本地 HTTP / HTTPS 抓包代理，查看与调试请求响应 | 桌面 |
| 微信多开 | 桌面工具 | 启动本机微信，按账号保存并恢复登录配置 | Windows |
| Windows 系统工具 | 系统工具 | 硬件信息、WSL 管理、环境变量、开机启动项、局域网扫描、系统代理与 hosts | Windows |
| 指纹浏览器 | 浏览器工具 | 管理独立浏览器环境、代理和登录资料，浏览器内核首次使用时下载 | Windows |
| 桌面宠物 | 桌面工具 | 常驻桌面的 AI 陪伴宠物，承接备忘录提醒、语音对话与本机快捷操作 | 桌面 |

## AI 辅助与桌面宠物

- **自由灵活的 AI 服务**：不限制模型供应商，支持自由配置 **OpenAI（Chat Completions / Responses）、Claude Messages、Gemini** 等兼容协议与自定义中转地址，支持按模型或一键批量开启/关闭图片视觉（识图）能力；可用于表单识别填写、SSH 命令草稿、错误与日志分析、DNS 解析建议、资源摘要与资产搜索。涉及截图或日志时可先涂黑敏感区域，再由用户确认是否提交。
- **桌面宠物**：常驻桌面的宠物窗口，承接备忘录到点提醒、AI 聊天、语音唤醒与生活状态气泡，并可确认执行关机、重启等本机操作。

## 手机端

手机 App 与桌面端同版本发布（Android ARM64 APK / iOS 未签名 Xcode 归档），现已具备完整移动运维体验：

- **全新首页工作台**：顶部实时采集状态、4 项核心指标卡片（云账号、已保存资源、已收藏、未解除预警）、资源类型分布环形图与自定义常用快捷入口。
- **全链路移动运维**：覆盖多云账号（含实时同步终端）、云服务器与安全组、域名 DNS、对象存储、云数据库、Redis、SSH 终端、宝塔/aaPanel 运维面板、HTTPS 证书、身份验证器、监控预警、备忘录、邮箱、IP 查询与编程工具箱。
- **内置扫一扫与云同步**：内置微信式 App 内全屏扫码界面（支持相册选图、闪光灯与桌面迁移二维码导入），配合 WebDAV / S3 / 阿里云 OSS 加密云同步与 PIN / 图案手势应用锁，双端无缝衔接。

桌面端可通过侧边栏「手机端下载」扫码或跳转 Releases 获取安装包。

## 已接入云服务商

阿里云、腾讯云、火山引擎、天翼云、Oracle Cloud、华为云、百度智能云、京东云、UCloud、青云 QingCloud、金山云、七牛云、AWS、Microsoft Azure、Google Cloud 和 Vultr（以及 Cloudflare 等 DNS / 边缘能力支持）。

各云厂商的 API 能力和授权模型不同，因此同步资源类型、资源详情和可写操作并不完全一致。应用会在界面中标注仅支持读取的能力；例如部分云厂商当前仅支持资产或存储桶清单同步。

## 支持的资源类型

- 服务器、轻量应用服务器与安全组规则
- 域名与 DNS 解析
- 对象存储桶与文件管理
- 云数据库与 Redis
- 边缘安全加速
- Vultr 的块存储、私有网络、防火墙、保留 IP、负载均衡、快照和 Kubernetes 等资源

## 本地数据与安全

- 账号密钥、面板 API Key 和已保存的 SSH 密码均使用本机生成的密钥加密后保存，AccessKey Secret 不会在账号列表中明文显示。
- 支持配置 **PIN 码 / 图案手势应用锁**，防止他人直接查看本机云资产与凭据。
- 支持按需通过 **WebDAV / S3 / 阿里云 OSS** 进行带密码保护的加密云同步与多版本回滚，默认不开启任何云端上传。
- 打开资源管理时优先读取本机缓存；只有在用户主动同步、刷新或执行对应操作时，才向目标云厂商请求数据。
- 浏览器预览模式不提供账号 Secret 明文读取和密钥导出；仅桌面端可执行需要原生能力的敏感操作。
- 对外截图、演示和录屏应使用公开演示数据，并主动遮挡账号标识、域名、IP、邮箱、令牌、密钥、SSH 主机信息和日志内容。
- Windows 数据库默认位于 `%LOCALAPPDATA%\CloudHubTools\cloudhub_tools.sqlite3`。
- macOS 数据库默认位于 `~/Library/Application Support/CloudHubTools/cloudhub_tools.sqlite3`。
- 操作日志和 API 日志仅保存在当前设备。
- 界面语言当前为简体中文，英文界面翻译持续完善中。

## 本地运行

### 环境要求

- Node.js
- Rust 工具链
- Windows：Visual Studio C++ Build Tools
- macOS：Xcode Command Line Tools
- 手机端：Android SDK / NDK（Android），Xcode（iOS，仅 macOS 构建）

### Windows

双击 `run-desktop-dev.bat`，或在 PowerShell 中运行：

```powershell
./run-desktop-dev.bat
```

首次启动需要编译 Rust 依赖。前端开发服务默认运行在 `http://127.0.0.1:1420`；账号加密存储、SSH 和本机数据库等功能需要通过 Tauri 桌面客户端使用。

桌面调试构建使用独立的 `CloudHubTools-Dev` 数据目录（不读取正式版数据），开发版窗口显示“开发版”并禁用正式版更新与网关自动启动；需要测试数据时可通过导出/导入功能显式迁移。

桌面端升级数据库 schema 前，会自动在数据目录的 `schema-backups/` 下保存数据库快照与配套密钥；遇到高于当前客户端支持的 schema 版本时会拒绝打开，请使用兼容的新客户端，不要手动修改 `user_version`。

### 前端开发预览

```powershell
npm install
npm run web:api   # 一个终端启动本地 API，默认端口 1430
npm run dev       # 另一个终端启动前端
```

修改端口时，API 进程使用 `CLOUDHUB_TOOLS_WEB_API_PORT`，前端进程使用 `VITE_CLOUDHUB_TOOLS_WEB_API_PORT`，两者必须设为相同值。

本地 API 默认只允许来自 `http://127.0.0.1:1420` 与 `http://localhost:1420` 的浏览器请求；其他本机地址可通过逗号分隔的 `CLOUDHUB_TOOLS_WEB_ALLOWED_ORIGINS` 配置。浏览器预览不提供账号 Secret 明文读取或密钥导出，这些敏感操作仅能在 Tauri 桌面端执行。

### 手机端开发

```powershell
npm run dev:mobile    # 以手机端目标启动前端
npm run tauri android # Android 开发与构建
npm run tauri ios     # iOS 开发与构建（仅 macOS）
```

Windows 用户也可以双击 `run-mobile-web.bat` 启动手机端 Web 调试。它使用 `http://127.0.0.1:1421`，避开桌面端默认使用的 1420 端口，并在服务就绪后自动打开浏览器；本地 Web API 使用 1430 端口。

## 构建与发布

### 构建桌面安装包

```powershell
npm install
npm run tauri build
```

安装包将生成到 `src-tauri\target\release\bundle\`。Windows 默认生成 NSIS 安装器和 MSI（MSI 同时生成英文和简体中文版本）。

### 构建 macOS 安装包

必须在 macOS 系统中执行：

```bash
npm install

# 通用包，同时支持 Apple Silicon 和 Intel Mac
npm run bundle:mac

# 仅 Apple Silicon
npm run bundle:mac:arm64

# 仅 Intel Mac
npm run bundle:mac:x64
```

生成的 `.app` 和 `.dmg` 位于 `src-tauri/target/<target>/release/bundle/`。未使用 Apple Developer 证书签名的包仅适合内部测试；对外发布前请完成签名和公证。

### GitHub Release

推送形如 `v0.1.84` 的版本标签会自动创建 GitHub Release，并上传以下安装包：

- Windows x64（NSIS 与 MSI）
- macOS Apple Silicon（M 系列芯片）和 macOS Intel
- Android ARM64 APK（使用已有签名证书签名后上传）
- iOS 未签名 Xcode 归档（不能直接作为 IPA 安装，需自行签名侧载）

已安装的桌面客户端会在启动时检查新版本，也可以在“系统设置”中手动检查、下载并安装更新。维护发布流程需要在 GitHub Actions Secrets 中配置 `TAURI_SIGNING_PRIVATE_KEY` 签名更新包，私钥不能提交到仓库。

## 技术栈

- 前端：React 19、TypeScript、Vite
- 桌面端与手机端：Tauri 2、Rust
- 终端：xterm.js
- 本地存储：SQLite
- 端到端测试：Playwright

## 许可证

本项目采用 [PolyForm Noncommercial License 1.0.0](LICENSE) 授权，源码公开但禁止商业用途。
该许可证允许个人、研究、教育、公益和政府机构等非商业使用；商业使用需获得版权所有者的单独授权。
由于包含非商业限制，本项目不属于 OSI 严格定义的“开源软件”。

## ❤️ 赞助商

> [想出现在这里？](https://github.com/wlphp/cloudhub-tools/issues/new?title=%E8%B5%9E%E5%8A%A9%E5%90%88%E4%BD%9C)

<table>
  <tr>
    <td align="center" width="240">
      <a href="https://linux.do"><strong>LINUX DO</strong><br><sub>新的理想型社区</sub></a>
    </td>
    <td>
      感谢 <a href="https://linux.do">Linux.do</a> 社区对本项目的支持！欢迎前往 Linux.do，与社区开发者交流并分享技术经验。
    </td>
  </tr>
</table>
