# Rust 目录与调用路径

每个模块用一个入口。只有一个文件时使用 `名称.rs`，拆出子模块后改用 `名称/mod.rs`。入口和实现放在同一个目录里。原有公共导出保留，调用端无需跟着文件移动修改业务代码。

## 从需求定位代码

| 要修改的内容 | 从哪里开始 | 负责什么 |
| --- | --- | --- |
| 案件和材料规则 | [hm-core](../../crates/hm-core/src/lib.rs) | 案件、材料、日程、备份的校验与存储事务 |
| 可复用的业务操作 | [hm-application](../../crates/hm-application/src/lib.rs) | 调用同一份工作区数据，协调授权、执行、失败清理和重试 |
| 设备能力契约 | [hm-runtime](../../crates/hm-runtime/src/platform/mod.rs) | 定义驱动方法、能力声明、权限和错误类型 |
| 前端命令 | [ipc](../../src-tauri/src/ipc/mod.rs) | 按能力注册命令，检查窗口与请求参数，调用公共服务 |
| 平台或模型实现 | [platforms](../../src-tauri/src/platforms/mod.rs) | 选择、构造和注入设备驱动与模型连接 |
| 启动、恢复和退出 | [bootstrap.rs](../../src-tauri/src/bootstrap.rs) | 打开工作区、注册宿主服务、启动和停止后台任务 |

## 一个例子

通过文件选择器或拖拽导入材料，均由 [documents 命令](../../src-tauri/src/ipc/documents.rs) 调用 [DocumentService](../../crates/hm-application/src/documents/service.rs)。服务通过 [DocumentDriver](../../crates/hm-runtime/src/platform/documents.rs) 取得文件流，交给 [Store](../../crates/hm-core/src/materials/mod.rs) 写入并校验。增加一种文件提供器时，在平台侧实现该契约并注册。修改案件归属和重名冲突规则时，在公共层改一次。

## 常用目录

```text
crates/
  hm-core/src/
    cases/            案件、人员、流程、记录和费用
    case_system/      资源、属性与关系
    materials/        归档、Office 文件、批注和包校验
    agenda/           日程、任务变更和提醒时机
    store/            数据库、工作区读取、迁移与存储位置
    backup/           一致快照、恢复与同步数据
  hm-application/src/
    audio/            录音、听写与转写
    documents/        导入、交接、导出与打印
    backup/  sync/    工作区恢复与云端应用
    identity/         账号和会话
    model_chat/       模型、业务工具与会话
      conversation/   上下文、记忆和模型切换
      materials/      引文、原件及文档读取
      tasks/          执行、调度和恢复
      turn.rs         单轮发送与结果写入
    automations/      定时任务与用户授权
  hm-runtime/src/platform/
                      驱动契约、能力校验和错误类型
src-tauri/src/
  lib.rs              共享宿主状态与应用入口
  bootstrap.rs        装配与生命周期
  ipc/                命令注册及各能力的宿主适配
    model_chat/       模型配置、会话、工具与归档
    dsh/              标准 SDK 会话、插件与工具通信
    background/       后台任务、状态与前台恢复
  platforms/          desktop、windows、mobile 和 models
```

宿主中需要长期运行的任务与它所属的能力相邻。命令接收公共服务，具体的系统实现由平台装配层选择。移动端的原生实现位于 `crates/tauri-plugin-hm-*`。

[目录与依赖检查](../../scripts/check-subsystem-boundaries.mjs) 随 `npm run check` 运行，检查同名文件与目录并存、命令分散或遗漏、越层引用及公共用例中的平台分支。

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
