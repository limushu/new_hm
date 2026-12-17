# Windows 案件助手与 DeepSeek Harness

## 入口

在 **设置 → 模型与服务** 配置支持流式响应和工具调用的模型。打开案件助手，输入框边的 DSH 标记表示当前使用内嵌引擎。智合网站会话和旧版会话仍在原服务运行。要切回内嵌引擎，在模型与服务里选择「新建 DSH 会话」。

在独立对话里可以提出“清点 D 盘的可复用模板，让我挑选，建立模板库，保存能按底本另写文书的技能”。案笺显示本机扫描范围和结果，按内容查重。安装目录、临时目录和隐藏项目默认跳过。若达到时间、数量或大小限制，界面提示仅覆盖部分内容。建议先从常用文书目录开始。预览底本后只勾选要长期保存的文件。保存到个人模板库会保存完整副本，可能包含旧案信息、批注和修订。确认新技能时请查看说明。可在技能菜单核对结果。

下次进入案件，可以直接提出“请使用答辩状模板，为我当前案件写答辩状”。模型读取技能，按该技能记录的库标识查询已选底本。提交案情和正文前可查看具体内容。用有明确字段或唯一原文的 Word 文档作底本更适合保留版式。核对新正文后另存为本案材料。核对末段、页眉页脚、批注、签章和旧案信息后再使用。无法解析的文档、不可唯一定位的替换或已失效的版本不会冒充成功。

## 实现边界

- 引擎采用官方 [DeepSeek Harness SDK](https://github.com/deepseek-ai/deepseek-harness/tree/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/sdk/client) 的标准 sdk 配置。版本与完整性摘要在 desktop/dsh/package-lock.json。desktop/dsh/host.mjs 负责连接 SDK、转发会话事件和提供 MCP 服务。推理循环、内置工具、计划、技能发现、问询和会话恢复由 SDK 执行。desktop/dsh/ui 保留上游组件来源与许可。
- 案笺通过现有模型驱动核对连接、目标和本机凭据。Windows 边界位于 src-tauri/src/subsystems/dsh。会话进程只得到本机临时连接令牌。固定地址的本机 HTTP 服务仅监听回环地址，使用每个进程独立的随机令牌。高权限插件管理、运行时配置工具和遥测不开放。文件及命令操作通过 SDK 的单次审批。应用会话、技能和可执行运行环境留在本机。
- 业务用例位于 crates/hm-application/src/model_chat/resources 及其 harness 模块。已有资源库保存底本版本和访问范围，技能保存 library 标识。每次读写核对账户、案件、底本和审批。文件另存沿用 hm-core 的 Word、Office、归档及读取接口。会话工具 features 提供功能和入口索引，只有已注册的操作可从 DSH 直接执行。
- Android 和 iOS 保留原有助手。本次只打包 Windows x64 的 Node 和 SDK 依赖。安装包使用既有签名和升级流程。开发验证执行 python scripts/prepare-dsh-runtime.py 后运行 npx tauri build --debug --ci --no-bundle --config src-tauri/tauri.dsh.conf.json。
- tests/native/dsh.mjs 使用隔离数据库、测试文档和本机推理应答服务，启动打包后的程序及真实 SDK，验证问询、工具、保存技能、跨案件读取、样式、末段、原件及恢复。模型的实际推理质量、个人套餐登录及真实微信送达需使用对应账号验收。
