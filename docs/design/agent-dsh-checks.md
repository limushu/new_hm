# 案笺独立 Agent 的验收表

2026 年 12 月 17 日，Windows 开发验证。[版本与需求地图](case-agent-version-map.md)维护正式发布记录。本表中的“通过”表示所列行为已有开发验证，真实第三方账号表现、移动端及正式签名包单独验收。

## 范围与计数

以 [DSH 5cbf6b8d 的基础配置](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/bundle/base/cordis.patch.yml)、[标准 SDK 配置](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/bundle/sdk-app/cordis.patch.yml)和 [Web 配置](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/bundle/web-app/cordis.patch.yml)为参照。只读源码，案笺引擎独立运行。基础配置 104 个标识，标准 SDK 补丁 28 个，Web 补丁 147 个，合并去重后 233 个。保留可选、条件启用和平台特有模块，清单中的出现不代表每个环境默认启用。

把共同服务一个行为的配置项归入同一组，每组按表中的操作验收。每个来源标识只索引一次，其他组也可能依赖它。60 组等权是本次开发设定的核对口径，无官方等价度评分。通过达到 54 组才满足此表的 90% 门槛。部分、待测、未做均记零。独有的办案功能不折算为 DSH 通用能力。没有把测试条数、配置项个数、界面相似度或能输出工具名当成通过率。

运行 `node scripts/check-agent-alignment.mjs` 可重算分布。可选传入上述 DSH 快照根目录核对配置标识覆盖。脚本只检查清单和计数，测试结果仍需按下列步骤复核。

| 序号 | 验收行为 | 结论 | 验证入口或缺口 | DSH 配置标识 |
| --- | --- | --- | --- | --- |
| 01 | 模型连续选择不同工具，结果回送下一步，保留主问题 | 通过 | 引擎 goal、library_drafting，桌面起草 | `agent` `agent-loop` `system-prompt` `tools` |
| 02 | 按可用性投放工具名、参数和权限，拒绝未知版本和伪造引用 | 通过 | 引擎 permissions、skills，桌面工具目录 | `tool-registry-native` `typert` `typert-loader` |
| 03 | 切换服务和模型，按能力选择消息历史或服务端会话 | 通过 | 引擎 switching，桌面模型切换 | `llm` `llm-pi-ai` `llm-deepseek` `deepseek-llm-api-extensions` |
| 04 | 区分发送前失败和结果未知，按预算退避、取消和续收 | 通过 | tests/retry 与真实 TCP 断连测试，Windows model-chat.mjs 在重试时恢复本机服务只收件一次。网页已提交的请求按原标识续收，已有部分答复不会重发 | `llm-retry` `timeout-policy` |
| 05 | 重启只沿用原请求，已完成任务不重复调用 | 通过 | 桌面网页中止、定时任务恢复，消息驱动另测 | `session-checkpoint-policy` `session-data-persisted` `session-persistence-jsonl` |
| 06 | 检测重复和无进展，裁剪冗余工具历史并说明遗漏 | 通过 | 引擎 goal 连读 18 组长材料，source_access 重复请求，核对旧工具结果的首尾、压缩标记、最近正文和按步字节数 | `repeat-tool-reminder` `tool-result-pruner` |
| 07 | 按服务和轮次展示上下文用量，区分本机估计和服务回报 | 通过 | 引擎 context，UI 用量环 | `token-meter` `session-stats` |
| 08 | 主动或自动压缩长会话，保留约定、出处及未办事项 | 通过 | compaction_flow、controls、agent-compact、Windows 原生预览和请求。消息驱动支持 /compact、自动选择和撤回，网站连接明确显示由服务端维护 | `compaction-basic` `command-compact` |
| 09 | 大结果分段留存，支持从原偏移继续取回文本和图像 | 通过 | 长文分段拼合、请求隔离和大图分段取回经公共测试，Windows 验证原图解码及指定字符回查 | `spill-local` `spill-policy` `image-offload` |
| 10 | 按工作区加载规则、角色及模型配置，核对规则来源与优先级 | 通过 | Windows 受控请求核对个人与本案规则顺序、证据核查角色、停用工具和重置。tests/profile.rs 另验账号、模型、案件隔离及旧授权。只加载用户保存的规则，不执行目录中自带指令 | `agent-instructions` `agent-preset-registry` `ui-agent-preset` |
| 11 | 显式目标可在后续轮次保留、更新、暂停、结束，重启可恢复 | 通过 | 引擎 controls，桌面 /goal 和目标栏 | `goal` `command-goal` `ui-goal` |
| 12 | 无用户输入时按目标继续办理，阻塞时交给用户，旧版本不得继续 | 通过 | tests/goal_rounds 覆盖双驱动、重启、暂停前后、等待授权、重复进展和用户插话。Windows verifyRounds 选定两轮后自动沿用进展，保留草稿。仅当前打开的会话可自动发送，重开需明确继续 | `goal-round-driver` `tool-goal` |
| 13 | 只拟计划不执行，选定部分后再开始，随时回看计划 | 通过 | 引擎 progress，桌面计划操作 | `plan-mode` `ui-plan` |
| 14 | 步骤可更新，显示受阻与完成，模型不能代替宿主提供执行回执 | 通过 | 引擎 goal、progress，桌面计划记录 | `tool-todo` |
| 15 | 主动提问、单选、多选、补充、跳过和恢复 | 通过 | 引擎 clarification，桌面主动澄清 | `user-questions` `tool-ask-user` `ui-user-questions` |
| 16 | 处理中纠正任务，旧操作暂缓，同一会话继续 | 通过 | 引擎 controls，桌面阻塞首个 API 响应再补充 | `session-controller` `ui-conversation` |
| 17 | 排队、编辑和移除，下一轮按序提交，保留输入框草稿 | 通过 | 引擎 controls，UI agent-controls，桌面队列 | `commands` `ui-commands` `ui-input-trigger` |
| 18 | 新建、恢复、搜索、重命名、归档会话和自动标题 | 通过 | tests/organize、agent-sessions 与 Windows verifyLocalHistory，首问自动标题、搜索、改名与恢复原题、置顶和归档。归档后允许本机回查，默认工具检索跳过 | `session` `ui-session` `ui-session-panel` `session-title` `session-title-llm` |
| 19 | 另一会话查原话，选择片段，保留位置并能回到原文 | 通过 | 引擎 history_recall，桌面选择摘录和回查 | `session-query-sqlite` `session-reference` `message-quotes` `ui-reference` |
| 20 | 会话级操作、按轮次定位及轨迹导航 | 通过 | agent-navigation 目录按问题、答复、来源和办理步骤检索，定位原步骤或反馈。用户回读时不抢动滚动条，支持回到最新及按轮跳转 | `tool-session-control` `session-turn-outline` `ui-trajectory` |
| 21 | 一次性、限时授权、拒绝和撤回，批准与澄清分离 | 通过 | 引擎 permissions，桌面本案授权 | `permission` `approval` `ui-approval` `ui-permission` |
| 22 | 凭据保留本机，在界面、日志、导出和上下文中保护敏感值 | 通过 | Windows 以模拟凭据实测草稿拦截、手动遮挡、回环请求、答复、历史、统计和归档字节。privacy.rs 测分片与常见令牌。服务授权经凭据驱动单独装配。不能识别所有凭据，二进制原件和历史库不做清洗 | `authorization` `ui-secret-mask` `credentials` |
| 23 | 限定工作区、真实路径与读写，拦截链接逃逸和越权 | 通过 | Windows 目录驱动与可替换驱动验证只读、撤权、替换目录、硬链接和路径越界。仅覆盖会话文件 | `sandbox` `sandbox-policy` `fs-sandbox` `fs-observation-policy` |
| 24 | 切换工作区、展示当前范围并隔离案件、账号和授权 | 通过 | 引擎 source_access、memory_scope，桌面跨案隔离 | `working-directory` `working-directory-context` `workspace` `workspace-controller` `ui-workspace` |
| 25 | 选择本机位置，拒绝后继续，会话能复查实际范围 | 通过 | Windows WebView2 和系统目录选择器取消后重新选择，筛选 62 项，核对办理记录和实际模型请求，见 tests/native/agent-sources.mjs | `directory-picker` `ui-directory-picker-browse` `ui-directory-picker-native` |
| 26 | 递归查找、全文定位、分页、丢失及未覆盖范围反馈 | 通过 | Windows 目录驱动千张图片和末尾文书，source_access 验证 2,646 项中的选取、末段定位、未覆盖提示和异动，agent-sources 验证跨页筛选 | `tool-fs-search` |
| 27 | 文件树与文件读写、移动或重命名、删除，写入前检查目标 | 通过 | Windows 实际选择子目录、勾选片段、拟修改、移动、删除、冲突换名保存。支持范围见下方 | `tool-fs` `workspace-files` `ui-sidebar-files` `ui-file-actions` |
| 28 | 汇总本轮实际文件变动，查看差异、确认及恢复 | 通过 | Windows 按会话和轮次查看前后内容与回执，确认后可撤销，按原始字节复核。外部编辑不纳入清单 | `workspace-changes` |
| 29 | 拖放或点选附件，选择仅本机查阅或提供给指定连接 | 通过 | 引擎 selected_files，桌面拖放、附件及权限 | `attachment-local` `file-upload` `ui-attachment` `ui-file-drag` `file-reference-local` |
| 30 | 阅读和编辑常见办公格式，保留样式、图表、批注和末段 | 通过 | Windows 另存 DOCX、XLSX、PPTX。独立重读表格与演示，原包逐项比较图表、批注或备注、样式、末行末页。公式缓存只读 | `office-kit` `skill-office` `tool-document` `ui-sidebar-documentpreview` |
| 31 | 从答复回到真实产物，重启可开，同一文件归档防重 | 通过 | 桌面 Word 和文件归档，UI 文档下载 | `deliverable-file-references` `present` `ui-deliverables` `open-in-app` `ui-open-in-app` |
| 32 | 发现、批准后加载、手动限定、编辑、停用及旧版复用 | 通过 | 引擎 skills，桌面手选，UI 技能管理 | `skill` `tool-skill` `ui-skill` |
| 33 | 导入导出带相对资源及依赖声明的方法，校验来源、版本和路径 | 通过 | Windows 真实 ZIP 选择、导入、导出及依赖与字节核验，重开对话按相对路径只读所选文件 | `skill-filesystem` `upstream-skills` `workspace-dependencies` |
| 34 | 多个网络搜索提供器可发现、选择，保留结果出处 | 通过 | 公开维基文库及 Crossref 实际检索，Windows 停用及恢复后的实际请求与回执比对 | `tool-web` `web` `web-search-deepseek` `web-deepseek-api` `ui-settings-web-search` |
| 35 | 按用户指定公网地址读取网页，预览正文、时间和链接，防越权 | 通过 | Windows 真实 HTTPS 示例页预览和选择，公共测试覆盖指定地址、正文换版、重启及非公网目标 | `web-fetch-http` `ui-sidebar-browser` |
| 36 | 限定平台和目录的命令执行、授权、停止和输出检查 | 未做 | 主程序无通用命令解释器 | `tool-bash` `tool-pwsh` `subprocess` `shell-env` `pwsh-sandbox` `bash-sandbox` `ui-settings-shell` |
| 37 | 交互终端输入、输出和会话恢复 | 未做 | 尚无终端工作区 | `terminal-controller` `ui-sidebar-terminal` |
| 38 | 委托隔离的子任务，指定模型和范围，取回结果 | 通过 | 桌面主模型委托专家，原文和草案分别核对 | `subagent` `subagent-spawn-in-process` `tool-subagent` `subagent-model-selection-settings` `ui-subagent` `ui-settings-subagent` |
| 39 | 按检查点分支、并发执行、单独停止和重新汇总 | 通过 | Windows 从较早问答并发两步，前台可追问。分支独立停止，汇总只取指定回执。work_runs 另测乱序、取消前序和截断 | `subagent-fork-in-process` `tool-subagent-fork` `tool-subagent-control` |
| 40 | 持久团队、任务分配、消息和成员状态管理 | 通过 | 团队和流程可分开保存。Windows 改派待办、留言、成员状态、放行。工作区与案件隔离、版本冲突和重启另测 | `agent-team` `tool-agent-team` `ui-agent-team` |
| 41 | 可复用工作流、依赖和运行历史，每步复用同一权限检查 | 通过 | Windows 手工编排及 work.plan 拟稿、核对范围、依赖、复用安排。每步重走引擎。原请求追问跨重启，未同意不会启动 | `workflow-ptc` `tool-workflow` `ptc-runtime` `tool-registry-ptc` `ui-workflow-run` |
| 42 | 列出、检查、停止和续办后台作业，准确区分等待与完成 | 通过 | 会话目录的任务记录展示本会话作业，查看分支、停止单步、暂停后续、继续调度。work.results 单独勾选。等待、完成、截断、停止分开核对 | `jobs` `tool-jobs` `job-controller` `ui-jobs` |
| 43 | 定时触发、查看运行记录、恢复同一会话并防止重复 | 通过 | 桌面 Windows 时钟与重启恢复 | `timer` `schedule` `time-context` `tool-schedule` `ui-schedule` |
| 44 | MCP 服务注册、连接、资源发现、调用与撤权 | 通过 | Windows 回环 HTTP 验证服务注册、会话、事件流、翻页和资源读取，人工核对参数、调用一次、检查重放和撤销。仅无登录 HTTP 驱动，未测生产服务 | `mcp-resources` `mcp-manager` `mcp-account` |
| 45 | 发现扩展、安装审核、更新、停用和卸载 | 通过 | 扩展清单可搜索、审核安装、更新、停用、卸载。核对版本变化撤销旧许可，320 与 1366 两种宽度实测。仅声明式 MCP 扩展，无代码包分发 | `plugin-manager` `tool-plugin-manager` `ui-plugin-manager` `plugin-inventory` `plugin-package-inventory-deepseek` `plugin-recommendations` `client-ui-plugin-recommendations` |
| 46 | 从第二客户端使用独立协议管理任务和接收事件 | 通过 | 独立浏览器通过 /v1/task 长轮询接收指定任务的进度，主窗口逐端授权暂停和停止。Windows 两个独立 Edge 会话验证只读、控制、过期指令、单独撤权与断开。仅任务面板范围 | `typert-gateway` `sdk-app-startup` `sdk-jsonrpc-server` `api-remotes` `webserver` `web-runtime` `web-startup` |
| 47 | 经过认证的远程设备接入、状态和撤销 | 未做 | 业务同步不计作远程运行能力 | `remote-access` `authentication-token` `remote-connection` `device-hub` `ui-device-info` |
| 48 | 服务登录、状态、过期和退出，账号间隔离 | 通过 | 桌面受控网页登录、退出和权限清除，未用个人账号 | `ui-connector-account` `cli-account` `llm-deepseek-account` `deepseek-account` `deepseek-auth` `ui-account-notifications` `ui-settings-account` |
| 49 | 在会话内选择服务和具体模型，保留草稿与全局默认配置 | 通过 | 桌面服务与模型切换，UI workspace-navigation-and-models | `connection` `agent-default-model` `ui-model-selection` `ui-settings-models` |
| 50 | 流式答复、工具过程折叠、状态显示、停止和继续 | 通过 | 桌面网页、API 和 UI case-assistant | `ui-chat` `ui-session-status` `ui-tool` |
| 51 | 多栏布局和窄屏抽屉，主题、触控、长标题可用 | 通过 | agent-controls、agent-sessions、agent-navigation 和工作区主入口覆盖双侧栏、窄屏抽屉、长标题、触控控件，已核对 320 深色、390 浅色、420 和 1366。桌面浏览器模拟宽度，移动真机待验 | `ui-sidebar` `ui-sidebar-right` `ui-layout` `ui-dockkit` `ui-responsive` `ui-primitives` `ui-react` `ui-renderer` `ui-theme` `locale` `ui-brand-official` `resources` |
| 52 | 复制、引用、编辑重问、键盘和上下文快捷操作 | 通过 | agent-navigation、工作区与案件助手入口覆盖复制、选句引用、编辑再问、右键和 Ctrl+F、Alt+方向键。保留输入草稿，引用不会自动发送 | `ui-context-menu` `shortcuts` `ui-shortcuts` |
| 53 | 上下文建议、行动卡片、用户选择后填入或执行 | 通过 | 桌面待办、日程和材料，UI 建议追问 | `action-cards` `client-ui-action-cards` `creation-recommendations` `client-ui-creation-recommendations` `entry-customization` |
| 54 | 逐条反馈、纠正和回查反馈记录 | 通过 | tests/organize 和 Windows verifyLocalHistory 按原请求标识核对，分类、回查、修改、撤回，浏览器核对保留草稿、明确填入更正，保存本身无模型调用 | `message-feedback` `ui-message-feedback` `command-feedback` |
| 55 | 设置、能力与运行预算有统一入口并可回退 | 通过 | 工作模式 → 工作设置查看当前模型与工具，设置分步及普通步数、连接重试。已测取消、重置、实际拦截和窄屏深浅主题，见 agent-settings.spec.ts、tests/profile.rs 和 Windows verifySettings | `config-editor` `settings` `settings-controller` `ui-settings` `ui-settings-agent-loop` `ui-settings-general` |
| 56 | 查看并导出可脱敏的工具、模型、权限与用量记录 | 通过 | tests/activity、agent-activity 和 Windows verifyMeasurements 核对模型用量、按权限显示工具结果，取消与保存原生 JSON，比较实际字节摘要，旧版本不得导出。未登记名称归为其他 | `session-log-deepseek` `session-log-download` `ui-settings-session-log` |
| 57 | 导入外部聊天记录，来源保留且不继承权限 | 通过 | Windows 实测选择 DeepSeek 第 3 版 ZIP、当前分支、原件字节、重复检测、原话和来源重开。通用消息 JSON、跨账号拒绝、取消及更换原件、续问不带入旧内容见 tests/import.rs。个人账号的导出包未测试 | `deepseek-chat-import` |
| 58 | 历史、待处理状态、回执与资料持久化，重启后可重建 | 通过 | 引擎 task_runtime、resources，桌面任务和技能恢复 | `session-projection` `session-projection-cache` `storage` `storage-domain` `storage-json` |
| 59 | 运行时、工具耗时与失败率分项统计，数据可控 | 通过 | 每个会话本机可暂停、恢复、清空最近 1000 条。模型尝试、工具、会话执行分项计时，失败与拒绝区分，已测清空期间在途请求与恢复。未捕获的旧记录不推算 | `otel` `session-telemetry-otel` `product-analytics` `desktop-product-telemetry` |
| 60 | 扩展运行时、动态界面插槽、隔离执行与热更新 | 通过 | 见 [本机文字组件](agent-local-panels.md)。Windows 导入独立 Wasm 包，按包声明挂载输入框和回答操作，限额执行，无宿主导入。确认新版本后不重启即更换入口，旧授权失效。仅支持宿主渲染的文字组件 | `hmr` `client-hmr` `harness-dev-context` `cordis-host-runner` `cordis-client-runner` `tool-cordis` `ui-cordis` `modules` `script-realm` `script-realm-iframe` `ui-slots` `shared-texture` |

## 验证路径

以下表格保留独立助手的历史验收范围。2.0.21 起的现行入口及原脚本去向见[统一助手的界面回归检查](assistant-regression.md)。

- 引擎使用 `cargo test --locked -p hm-application --lib model_chat`。主要测试在 [model_chat/tests](../../crates/hm-application/src/model_chat/tests)。消息历史和服务端会话由不同配置的受控驱动复现。
- 公开文库单测使用 `cargo test --locked -p hm-application --lib public_collection_returns_a_pinned_revision -- --ignored --nocapture`。只发公开查询词，验证读取指定版本。文库和测试网页不提供法律结论。
- 浏览器检查使用 `npx playwright test`。使用独立测试数据核对界面入口。
- 桌面使用 `npx tauri build --debug --no-bundle --ci` 和 `node --no-warnings tests/native/model-chat.mjs target/debug/hm-app.exe --website`。测试在独立工作区打开 WebView2、SQLite、受控网页和回环流式模型。代码见 [桌面验收](../../tests/native/model-chat.mjs)。本地开发文件不对外分发。
- 评审同时执行 `npm run check` 和 `npm run docs:check`。正式 Windows 版遵循原有标签工作流和签名检查。

## 专项场景与实现位置

| 场景 | 核对要点 | 公共模块及驱动 |
| --- | --- | --- |
| 中途补充、暂停、排队及恢复 | 在原请求返回前改口，检查旧工具执行次数为零。队列更改版本后旧内容不能发送。恢复时已经提交的请求沿用原标识 | 公共层 `controls.rs`、`agent/directions.rs` 和 `jobs.rs`。桌面装配在 `src-tauri/src/ipc/model_chat/mod.rs`。界面 `SessionDock.tsx` |
| 独立资料库和技能 | 空库以外的多库关联，个人和本案范围，旧资料迁移，修改、停用、重启及重复保存 | 公共层 `skills.rs`、`resources/collections.rs`、`resources/store.rs`。位置选取和原件获取经 ResourceDriver |
| 跨会话用底本起草 | 入库后替换外部文件，重启并另开会话。核实所选摘录、本案依据和成稿差异，确认后核对 Word 末段、原件字节和回执。另测原样副本 | 公共层 `resources/reading.rs`、`resources/drafting.rs` 与核心 Word 修改器。界面 `CompositionReview.tsx` |
| 长任务和会话压缩 | 连读 18 组原文使累计长度高于请求预算，旧结果显示省略标记并保留原始运行数据。检查历史用量、撤销、缺失旧字段、跨账号拒绝、变更后原确认失效 | 公共层 `agent/pruning.rs`、`compaction.rs` 和 `context.rs`，桌面 `model_compact`，会话 `CompactConversation.tsx` 和 `ContextMeter.tsx` |
| 目录查阅与资料披露 | 文件名检索和指定正文定位分开审批。勾选本轮按需阅读时，仅已选可读取文件可继续。翻页、筛选与办理记录中的选取路径均留在本机 | 公共层 `sources/mod.rs`、`passage.rs`、`agent/permissions.rs`。Windows 目录枚举和原件版本校验在 `platforms/windows/sources.rs`，选择器在桌面驱动。界面 `DisclosureList.tsx` |
| 工作区规则与办案角色 | 规则保存在本机，只适用于保存时的账号、连接和模型。个人、本案、当轮指示按顺序提高优先级，停用工具取两页并集。每次执行校验连接与授权。定时任务和单独委托不自动继承规则 | 公共层 `profile.rs`、`agent.rs`、`context.rs`，能力取自驱动契约，桌面 `agent_settings`，界面 `AgentSettings.tsx` |
| 从个人导出包恢复问答 | 只导入已选会话的完整文本对。预览校验后重新读取原件，按账号和案件去重。导入内容默认不进入模型上下文、模型切换摘录或自动查找，手选引用另行处理 | 公共层 `history/import.rs` 和 `history/import/format.rs`，选择器由 DocumentDriver 提供。界面 `ImportHistory.tsx` |
| 从长结果中找回原句与原图 | 获准的文字超过 6 KiB 时在本机随会话保存，每轮合计最多 1 MiB。超过 12 KiB 的单次结果可用本轮凭据从任意字符续读。案卷 PNG、JPEG 保留版本引用，原件需仍可用，最多 16 MiB。按字节读取，图片不随续读发给模型 | `agent/retained.rs`、`ResultViewer.tsx`。`tests/retained.rs` 复核重启、拆段、篡改和隔离。Windows `verifyRetained` 复核末段和 PNG 实际解码 |
| 会话工作区 | 授权保存在进程内并绑定账号、案件和对话。审批后才能提供所选名称或正文。修改已有文件需使用本轮已读版本，替换范围须来自授权片段并且原文唯一。确认前核对快照和路径，记录前后内容，写后按字节核对。撤销生成逆向差异，仍须确认 | 公共规则和驱动契约在 `workspace/`，Windows 在 `platforms/windows/sources/workspace.rs` 固定父目录、检查真实身份，阻止重解析点、硬链接与案笺数据目录，按句柄移动或删除。界面 `WorkspaceFiles.tsx`。`tests/workspace_files.rs`、Windows 驱动及 `tests/native/agent-workspace.mjs` |
| 公开检索和指定链接 | 公开文库与 Crossref 分别注册、可停用。检索结果名称和内容需分别预览。文献书目、登记摘要与全文分开标注。单页读取只允许用户原问题中的公开 HTTPS 域名、标准端口，禁重定向。检查解析到的全部地址并固定连接地址，不继承代理、令牌或站点会话。页面仅按不可信文本处理 | `sources/`、`AgentSettings.tsx`、`tests/web_access.rs`。Windows `verifySettings`、`verifyPublicWeb`。联网测试使用公开示例页和书目检索词。协议见 [Crossref REST API](https://www.crossref.org/documentation/retrieve-metadata/rest-api/)，特殊用途地址参考 [IANA IPv4](https://www.iana.org/assignments/iana-ipv4-special-registry/) 和 [IANA IPv6](https://www.iana.org/assignments/iana-ipv6-special-registry/) |
| 技能随附资料 | 根目录或单层外目录内的 `SKILL.md` 与 `assets/`、`templates/`、`examples/`、`references/`。可读取 `metadata.anjian-dependencies`，不安装依赖。含 `anjian.json` 的包比对版本、依赖和逐件 SHA-256，未提供清单的包另行提示。与资料库共用同一保存事务和查阅授权 | 公共用例 `resources/bundle.rs`、`resources/collections.rs`，复用 `DocumentDriver`。Windows `tests/native/agent-bundle.mjs` 经系统选择器导入导出、复核清单、启用后跨会话按相对路径访问同名文件。`SkillBundle.tsx` 显示确认范围 |
| 台账改标题、演示稿改两种字体间的文字 | 按工作簿及演示关系定位，不用 ZIP 顺序。隐藏行列和隐藏页不发给模型。公式缓存、保护内容和重复引用的共享文本不能改。另存前要求原件匹配并重读变更结果 | `hm-core/office`、`package`、`word_comments` 和 `resources/{inspect,drafting}`。Windows 运行 `tests/native/model-chat.mjs --office`，Python 使用 xlsxwriter、openpyxl、python-pptx 生成并独立重读，逐项比较解压后字节 |
| 分支、团队、工作流与作业管理 | 选定检查点后只能取已确认的同路由问答，按任务编号核实完成回执。成员、依赖、留言、暂缓和版本按账号和本案隔离。模型可拟分工，实际调度须经人确认 | 公共层 `model_chat/board`、`task_runtime`、`tests/work_runs`。Tauri 的 `model_board` 负责核对工作区、装配驱动和调度。`WorkBoard`、`WorkPlanner`、`WorkRun` 共用 `workBoard.ts`。浏览器 [旧版 agent-board.spec.ts](https://github.com/limushu/new_hm/blob/v2.0.19/tests/ui/agent-board.spec.ts) 与 Windows `agent-board.mjs` |
| 连接扩展并控制实际外发 | 安装版本化 JSON 清单，显式连接，按账号和案件授权到资源与工具。只披露选中项，返回的文本和说明视作外部数据。读取按段核对正文。调用预览绑定服务、参数、版本、授权和一次性编号。提交前重查目录，重放或撤权时不发出工具调用 | 公共用例 `model_chat/connectors`，`inventory.rs` 维护安装版本、授权和回执，`tools.rs` 提供会话提案。Windows 装配 `StreamableHttp`，Tauri `model_connectors` 校验窗口及用户。`ExtensionCatalog`、`ExtensionDetail`、`Extensions`。[旧版 agent-connectors.spec.ts](https://github.com/limushu/new_hm/blob/v2.0.19/tests/ui/agent-connectors.spec.ts) 和 `tests/native/agent-connectors.mjs` |
| 核对资料库或临时目录的 PDF 文字层 | 只读获准文件，物理页序保留无文字页。查词、续读、命中前后的原句定位和同一份文件的 SHA-256 在不同入口一致。资料库旧摘录回查和复制时按账号、案件、技能或库版本和原件再校验。只复制摘录及定位信息 | `attachments/pdf_text.rs`、`passage.rs`、`resources/{text,reading}.rs`、`sources/mod.rs`。Windows 目录驱动按原始字节交付，`LibraryReader`、`AgentSteps`、`sourceCitation.ts`。`tests/native/agent-bundle.mjs` 对照临时目录和技能包内同一份 PDF，剪贴板使用测试接收器 |
| 在本机其他浏览器管理单个任务 | 两分钟单次配对码与主窗口确认分开。已授权浏览器一小时内只能查该任务状态，选择允许控制后可暂停或停止。命令按看见的状态版本核对。退出案笺清空授权，断开浏览器不改变任务 | 公共层 `board/links.rs`、`board/control.rs`，Windows `src-tauri/src/ipc/model_chat/companion/mod.rs` 提供回环地址和进度页。`TaskClients` 管理邀请和连接。`tests/native/agent-companion.mjs` 通过两个独立的 Edge 上下文检查进度、权限、撤销及端口关闭 |
| 从本案以前的摘录查争点 | 人工整理已读原句。资料库副本与案卷原件区分，临时线索可标注。新话题在本机检索、再次核对后由用户选择 | `agent/evidence/ledger` 管理来源绑定、日期、意见、按版本复核和 `case.evidence.search`，原文仅存于原会话办理记录。`EvidenceBook.tsx` 提供按日期筛选排序、批量查看和插入草稿，`tests/native/agent-sources.mjs` 用 Windows 开发构建验证换话题、原件核对、草稿、逐项选择和删除标注。仅本机，删除来源会话将删除关联标注 |
| 在多层文件夹中定位现场照片 | 用户按当前待选行查看图片，能看到位置、字节数和已看同件的提示，可翻阅图片。授予名称不授予图片读取 | `agent/permissions/photos.rs` 校验账号、会话和当前待确认项，`sources/photos.rs` 做体积和长宽检查，`platforms/windows/sources.rs` 打开已核对的文件。`tests/native/agent-sources.mjs` 读取实际 PNG、比较同件、拦截替换和核对出站内容 |
| 从命令打开当前工具清单 | 使用相同工作设置、模型、会话与当前草稿发现扩展，区分仅拟计划和被停用的工具 | `ModelChat::discover_draft` 与 `ToolDirectory.tsx`，Windows 受控服务验证停用工具的目录状态与实际请求，[旧版 agent-commands.spec.ts](https://github.com/limushu/new_hm/blob/v2.0.19/tests/ui/agent-commands.spec.ts) 验证窄屏、全角斜杠、输入法、草稿和无发送 |
| 本机组件处理原话 | 在本案安装「提取金额线索」并启用。比较调用前后模型请求。升级时改变名称、版本及插槽，核对撤销授权、拒绝旧回执和当前会话入口更新 | `panels` 管理版本和授权，`panels/wasm.rs` 运行限额模块，`LocalPanels.tsx` 渲染。`tests/native/agent-panels.mjs` 实测 Windows，[旧版 agent-panels.spec.ts](https://github.com/limushu/new_hm/blob/v2.0.19/tests/ui/agent-panels.spec.ts) 验证窄屏、长文字和失效回执 |
| 主任务中途单独问 | 可选只附主问题的可见文字，两边各自处理和取消。主任务先完成时，取件需核对最后保存的同一轮。同一条单问不重发，工具和待办不共享 | 公共层 `board/aside.rs`、`board/runner.rs`、`board/control.rs`，桌面复用 `model_board`，`AsideQuestion.tsx` 和 `WorkBoard.tsx`。`tests/work_runs.rs` 验证两个完成顺序，`tests/native/agent-aside.mjs` 复核实际出站内容、答复和停止 |
| 两处资料互相矛盾 | 两个来源的片段分别授权，未取得的内容不能推定。核对金额更正和相反证据的出处 | Windows 用案卷清单和获准读取的外部说明函验证原文编号、版本和待补事项。用户更正 18 万元中的 3 万元属另案，本机按整数分试算本案暂计 15 万元。`agent/evidence.rs`、`EvidenceComparisonCard.tsx` 和 `tests/native/agent-sources.mjs`。关系和理由需要人工判断 |

## 已知限制

- 单独提问限能同时执行后台任务并保留消息记录的连接，当前主任务需有可核对的请求。每个主请求同时一条，每次 1,600 字。可附不超过 12 KiB 的主问题原话。单问不执行工具，不继承主任务的附件、历史、目标或授权。答复面板最多显示 16,000 字，完整内容保留在对应分支。

- [本机文字组件](agent-local-panels.md)采用受限 WebAssembly，只支持宿主提供的输入框、回答操作和纯文本结果。用户确认版本后在当前窗口刷新。没有直接兼容 Cordis、任意网页脚本、共享纹理、开发服务器热重载或进程级隔离。Windows 使用测试组件和回环模型，未验证其他平台。

- 本案证据摘录在本机按账号和案件隔离。每次最多整理或复用 8 条，带入草稿前最多 16,000 字。资料库使用留存副本，临时目录和外部旧摘录不自动复用。导入轮次不能充当原件凭证，导入后本机新查阅的材料可以使用。检索按原词或日期匹配，未做语义搜索。删除来源会话会连同标注删除。

- [浏览器配对与本机协议](agent-companion.md)限 Windows 本机，生成邀请后才在回环地址监听。第二客户端按状态版本长轮询，可能合并短暂状态，完整回执留在主窗口。设备名称由连接方填写，不能代替核对六位数。可停止或暂停已安排工作的后续步骤，放行、继续、查阅内容和授权仍在案笺中完成。只在本机以两个独立 Edge 窗口验证，不计入跨设备接入。

- 扩展支持本机导入声明式 MCP 清单和手填服务地址。版本为正整数，清单摘要不能证明来源。无市场分发、脚本插件、stdio、OAuth 或长期推送。按 [MCP 生命周期](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle) 与 [传输](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) 实现按需连接、JSON 和事件流响应，支持 [文本资源](https://modelcontextprotocol.io/specification/2025-11-25/server/resources) 和 [工具](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) 的列表、读取或调用。仅接受无登录的公网 HTTPS 与明确的本机回环地址。目录每类最多 8 页，128 份资源、64 个工具。客户端校验顶层必填、基本类型等常见约束，复杂 JSON Schema 仍由服务端检查。Windows 验证使用受控本机 HTTP 服务，未用第三方生产服务或账号。未知回执需自行核实，不能保证服务端只执行一次。

- 分支需要支持后台执行的消息连接，成员共享一个指定模型，分开保存会话。最多 8 名成员、12 步，每次运行并行两步。分支检查点预览最多 6 轮、48 KiB，界面提示未纳入轮数。后续步骤只使用指定的完整前序答复。重启不自动重发，分支等待确认时在分支处理，回主会话继续调度。停止已外发请求只能保证本机停止后续办理。没有验证供应商取消计费或系统休眠唤醒。

- Office 验收针对 DOCX、XLSX、PPTX 的已有文字或普通数值及原包保护。数值按原值显示，公式只读且不会重算，修改后应在署名提交前用办公软件复核。没有在桌面 Office 做像素级渲染、换行溢出或打印校对。

- 技能 ZIP 最多 32 MiB，展开合计最多 64 MiB、128 份文档，清单和说明分别限 64 KiB。允许的资料后缀为 md、txt、csv、docx、xlsx、pptx、pdf、dotx、xltx 和 potx，另受原件和正文提取预算约束。不解包执行脚本，不监视系统目录。导出基于已保存版本和启用的关联原件。文件摘要不能证明发行人身份。依赖是调用前检查的工具声明，未附送解释器或安装程序。

- 公开检索覆盖中文维基文库和 Crossref，未接入 DeepSeek 付费搜索。指定网页为静态 HTML 或 UTF-8 文本，每次最多 2 MiB，最多识别前 8 个候选网址。需要登录、重定向、动态渲染、其他编码或必须走代理的网站可能不可读。提取不计算页面样式，不能保证排除全部隐藏内容。网页工具默认不请求其他资源。单独执行 `cargo test --locked -p hm-application --lib live_public -- --ignored --nocapture` 和 Windows 验证脚本的 `--public` 参数可复验。

- 会话工作区支持既有本机文件夹内的 UTF-8 TXT、MD、Markdown、CSV 与日志，单件最多 512 KiB。每级最多检查 2,048 项。仅汇总通过会话工具执行的变更，不监控外部编辑和 Git。磁盘写入期间独占目标，写前在本机会话库保留副本。断电时可能存在未完成写入，需查看待核实记录。删除后的恢复仅还原文字字节和路径，不含原来的权限或附加数据流。没有授予命令行权限。

- 会话文本检查由 `model_chat/conversation/privacy.rs` 统一执行，主要覆盖常见密钥前缀、授权头、具名的密码和令牌、带凭据的网址以及私钥标记。未命名密码、变形编码和二进制原件仍需用户自行核对。导入历史按识别结果遮挡。旧记录的显示保护不会删除旧库和既有归档中的原文。输入框在点击遮挡前仍保留可编辑的草稿。

- 消息型连接使用本机摘录，保留早期问答的首尾、用户更正、原文位置及未完成计划。摘录不超过 12 KiB，优先级和缺失轮数可查。未覆盖的中段仍应查原话。不会另发一次请求生成摘要，也无法改写服务端维护的上下文。
- 通用 Windows 目录查找按名称递归匹配，最多检查 25,000 个条目、24 层子目录或 10 秒。本机预览上限为 2,048 项、1 MiB 名称文本。每次确认最多 32 项、10,000 字节。未覆盖与跳过条目另行提示。DOCX、TXT、MD、CSV 与 PDF 文字层可在已选文件中定位正文。Windows 当前待选列表可逐张查看 PNG 和 JPEG。单张最多 16 MiB、4800 万像素，单边最多 32768 像素。列表版本依据创建和修改时间及长度，已看文件按字节摘要比对。未做图像理解、相似照片识别或自动移除。模型只收到用户选中的相对名称。整理资料库走独立的原件校验与分类预算。
- 当前排队仅接收文字。恢复会话后主动继续，未授权的附件、技能和工具不会从前一轮转入。流式服务中断时没有服务端续收凭据的请求禁止自动重投。
- 资料库在本机按账号和案件隔离。库内正文查阅按名称、类别和库名分页，单次对最多 6 份查找原词，按字符续读。资料库与临时目录每份最多 32 MiB，PDF 最多 2,000 页、提取正文最多 32 MiB。提取不到文字的页面不做 OCR。单独勾选一份资料时支持回查该版留存副本，多个勾选项需分别取证。锚定改写支持 DOCX、XLSX、PPTX、UTF-8 TXT 和 Markdown。签名文档、歧义锚点或无法安全验证的格式拒绝改写。正文预览不覆盖页眉、批注、修订和所有隐藏内容。
- 受控模型用于复现正常、错误及恶意返回。真实模型对工具的选择率、真实网站适配、个人账号与真机状态均需另行核验。
