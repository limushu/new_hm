# Rust 能力接口与驱动分层

核心业务只依赖稳定的业务模型和字节流。应用层依赖能力接口，驱动实现接口，Tauri 负责装配与 IPC。新增平台对已有能力的支持通常只需要新增驱动及装配；新增业务规则或无法由旧契约表达的能力仍需扩展相应层。

## 依赖方向

```mermaid
flowchart TD
  UI[TS 界面] --> IPC[Tauri IPC / 子系统入口]
  IPC --> App[hm-application 用例编排]
  App --> Core[hm-core 业务规则与事务]
  App --> Ports[hm-runtime 能力契约]
  Drivers[平台驱动] --> Ports
  Root[Tauri 装配层] --> Drivers
  Root --> IPC
```

hm-core 不依赖 hm-runtime、hm-application 或 Tauri；hm-application 不依赖 Tauri、操作系统 SDK 或平台驱动。驱动不决定案件归属、材料命名冲突和事务规则。

## 当前目录

```text
crates/
  hm-core/src/
    materials.rs                 归档、校验与失败清理
    store.rs, backup.rs          仓库事务、恢复日志和 DirectoryCommit 契约
  hm-application/src/
    documents/service.rs        文件选择、拖入、交接、导出与打印会话
    audio.rs                    录音、听写与转写共用的会话和锁
    backup/operations.rs        目录与归档文件的备份、确认和恢复
    workspace.rs                工作区锁、整体替换与变更通知
    sync/workspace.rs           账号、前台租约、冲突、快照与云端应用
    identity/session.rs         串行读取和交互式账号操作
    host.rs                     主题、开机启动与托盘偏好
    research/service.rs         研究会话、案件链接与服务配置
    model_chat/providers/plan.rs 套餐设置接口与模型能力目录
  hm-runtime/src/platform/
    documents.rs, ports.rs      文档、目录、打印、浏览器与宿主接口
    local_file.rs               标准文件系统的快照读取与链接检查
    backup.rs                   备份传输与文档提供器适配
    assistant.rs                已安装助手的进程启动契约
    speech.rs, recording.rs     语音任务与录音会话契约
    error.rs, capabilities.rs   驱动错误与已安装能力检查
    sandbox.rs                  缺少本地能力时的明确错误
src-tauri/src/
  lib.rs                        应用启动与命令注册
  ipc/                          参数、窗口授权、线程调度和结果传递
  subsystems/
    mod.rs                      宿主插件注册、启动与退出顺序
    agenda/, maintenance/       设备日程协调与维护任务
    automations.rs, automations/ 自动化任务、后台调度和消息入口
    model_chat.rs, dsh/         模型命令、SDK 会话、协议与工具衔接
    updates/                    桌面更新检查与安装
  platforms/
    mod.rs, models.rs           驱动选择、注入与能力声明
    models/                     智合网页、套餐和兼容接口实现
    desktop/                    对话框、导出、托盘、桌面窗口与系统打开
    windows/                    目录固定、助手启动、凭据与设备驱动
    mobile/                     沙箱适配，原生接口由 tauri-plugin-hm-* 提供
src/platform/
  recording.ts                  录音 IPC 客户端、按 Rust 描述选择后端
  recording-webview.ts          旧 WebView 录音兼容实现
```

## 文档契约

Document 是不透明资源，不是可跨平台传递的路径。它拥有名称，并能从头打开读取流；借用流不能超过资源的生命周期。驱动持有提供器的访问许可，在资源释放时撤销。Android URI、iOS 安全访问和桌面路径都封装在驱动内。

材料选择和拖入都调用 `DocumentService::import`。选择器提供带访问许可的 `Document`，本地拖入按需打开路径。公共 `import_sources` 校验数量并逐项汇总结果，再由 `Store::import_reader` 归档。对话框和打开来源的操作在获取工作区锁之前完成。

`DocumentService::export_material` 在锁内定位并打开已归档材料，释放锁后交给文档提供器。导出材料或助手生成的字节都核对写入长度。取消、短写和成功分别返回不同结果。

选择器返回 None 表示取消；权限拒绝、中断、不支持、状态错误和 I/O 失败由标准 DriverError 分类。文档、录音和宿主驱动 IPC 保留结构化错误字段；前端统一将错误码翻译为中文。旧业务校验通过显式 legacy_error 路径保留原提示，尚未全部迁移。原生选择器标题通过 dialogTitle 从前端语言资源传入。

## 录音契约

RecordingDriver 提供能力描述和开始会话；RecordingSession 提供状态、暂停、继续、结束和取消，负责在 Drop 时释放麦克风。结束返回 Document 产物，不假定 WebM，也不暴露原生临时路径。

RecordingService 拒绝重复开始和非法暂停，结束后释放会话、保留产物。归档失败保留产物，重试从头读取；归档成功或取消后释放产物。TS 界面通过统一控制接口操作，会根据返回产物保留对应扩展名，不固定要求 WebM。

iOS 已接入 AVFoundation 原生录音驱动，支持权限、暂停与中断；桌面显式允许 WebView 兼容后端，Android 尚未安装原生录音驱动，不启用移动 WebView 回退。参见[设备内转写](../speech-transcription.md)和[备份与录音分层核对](../backup-subsystem.md)。

录音驱动已有 iOS 模拟器原生测试；真实设备权限、中断、格式与生命周期验收仍需按实际构建完成。

## 有意保留的迁移边界

凭据附加和桌面备份目录依赖本地文件系统。完整备份通过 `BackupDriver` 传输，可由 `FileBackupDriver` 复用系统文档提供器。详见[备份子系统](../backup-subsystem.md)。

桌面更新、后台调度和 SDK 进程通信仍由宿主负责。驱动按平台在启动时装配。注册一种能力不代表用户已授权。新增入口应调用已有应用服务，新增平台实现应在装配处注册。

## 验证

hm-application 的无平台测试使用内存提供器和测试录音驱动，覆盖无本地路径归档、提供器读取中断清理、资源释放、录音状态控制和归档失败重试。现有 hm-core SQLite / 备份回归继续运行；CI 加入应用层测试及 Clippy。

## 错误与本地化

驱动返回 code、kind、resource 和可选 detail，不在驱动中拼接中文提示。detail 用于诊断，普通错误不会直接向用户展示；只有显式 legacy_error 兼容旧业务校验提示。

前端 src/i18n/zh-CN.ts 保存错误文案、能力名称和原生对话框标题；src/platform/ipc.ts 统一将 IPC 拒绝转换为可读 Error，同时保留机器字段。批量导入逐项返回 name 和结构化 error，文件名作为数据保留原文。

hm-core 的既有 Validation(String)、旧更新与维护提示仍有中文文案，后续需按业务类别逐步改为稳定错误码。品牌名称、历史安装路径以及用户内容不做英文改名。

## 驱动接入与同步

[WorkspaceSync](../../crates/hm-application/src/sync/workspace.rs) 通过 `SyncDriver` 访问云端。装配层在 Windows 注册[CloudKit Web Services 驱动](../../src-tauri/src/platforms/windows/cloud.rs)，在 iOS 注册 CloudKit 驱动。缺少对应能力的平台返回不支持。驱动接入和真实账号验收的范围见[平台驱动地图](platform-driver-map.md)。
