# 统一助手的界面回归检查

2.0.21 从案件、独立助手和已保存会话进入同一套会话界面。运行 `npx playwright test` 检查全部页面。Windows 正式发布额外选取助手、材料、连接和账号相关场景，入口见[发布工作流](../../.github/workflows/release.yml)。测试使用隔离工作区、样本文档和受控服务回执。实际账号登录、外部服务可用性、模型计费和真机表现需要单独核实。

## 业务边界

- 会话中的文件回执由 `src/features/research/dsh/providerTranscript.ts` 绑定原会话及已保存轮次。`chatDocuments.ts` 按案件、会话、轮次和文件名合并进行中的取回请求。`Outputs.tsx` 根据材料清单显示归档结果。下次打开时以本地历史为准。
- 取回和归档仍调用 `archive_chat_document`。桌面入口在 `src-tauri/src/ipc/model_chat/archive.rs`，原件校验、重复归档处理和材料保存由 `crates/hm-application/src/model_chat/materials/documents.rs` 负责。浏览器测试检查命令和界面，Rust 测试检查实际存储。
- 旧版自动化会话可继续响应本机读取申请。查看、撤销走 `assistant_read_permissions`，桌面入口在 `src-tauri/src/ipc/model_chat/tools.rs`。新助手的权限预设、目标与队列由 SDK 管理。

## 旧检查的去向

基线为 [v2.0.19 的浏览器用例](https://github.com/limushu/new_hm/tree/v2.0.19/tests/ui)。下表按原文件和行号记录当时失败的 67 项，参数化用例按原执行次数统计。多项检查会共用一个现行入口。仅存于旧版的行为不列为当前已通过的功能。

### 独立脚本 31 项

表中旧名均省略 `agent-` 和 `.spec.ts`，现行脚本位于 [tests/ui](../../tests/ui)。

| 旧名 | 项数 | 现行检查与覆盖范围 |
| --- | ---: | --- |
| activity、commands、compact | 4 | `assistant-commands` 检查触摸统计、本地指令、输入法、草稿和无额外发送。压缩由 SDK 接收，旧版逐轮跳转和本机压缩预览已退役。 |
| controls、retry | 4 | `assistant-unified` 检查目标、排队、停止与迟到回执。`case-assistant` 检查重连时停止和中断。 |
| library、sources | 4 | `agent-library` 和 `agent-sources` 分别覆盖本机检索、原句定位，以及筛选、翻页、照片核对、选择上限和提交编号。 |
| navigation、sessions | 5 | `case-assistant` 和 `assistant-unified` 检查新会话、搜索、恢复、首条发送和拒收。原轮次目录、阅读位置、单独纠错、改名置顶、归档恢复和旧重置流程没有等价入口。 |
| aside、board、evidence、import | 8 | 旧版单独问、分支看板、证据摘录和历史导入面板已退役。未覆盖原面板操作。 |
| connectors、panels、settings | 6 | 旧扩展清单、本机组件及分层工作设置没有现行入口。现行插件的安装与操作另见 `assistant-plugins`。 |

### case-assistant.spec.ts 21 项

| 原行号 | 项数 | 现行检查与覆盖范围 |
| --- | ---: | --- |
| 3、29、56 | 3 | `assistant-commands` 检查真实统计字段，`case-assistant` 检查会话搜索与恢复，`assistant-permissions` 检查逐请求授权。旧草稿估算环、整案查阅开关已退役。 |
| 81、120、201、237、310、815 | 6 | `case-assistant` 检查问询、澄清、登录后恢复、引用和拒收重试。旧登录颜色圆点已移除。 |
| 450、472、519、541 | 4 | `case-assistant` 检查按案号进入、收起案卷、文档失败与重试、真实 DOCX 打开编辑保存。`assistant-word` 检查分栏预览。 |
| 272、322、636、703 | 4 | 原批注选择器、动作预览、要点与待办建议没有等价入口。现行引用和材料审批只覆盖所选文件与归档授权。 |
| 864、903、982 | 4 | 原话片段查阅、勾选计划与工作模式中的批量入库已退役。SDK 计划指令不验证旧计划编辑器。 |

### workspace-navigation-and-models.spec.ts 15 项

| 原行号 | 项数 | 现行检查与覆盖范围 |
| --- | ---: | --- |
| 607、725、1085 | 4 | 保留从应用导航往返、深浅主题、侧栏 Word 离开保护。大文件分别从案卷和 `@` 引用，核对原件标识、大小、指纹与请求内容。 |
| 795、839 | 4 | 在已保存的自动化会话继续本机读取操作，检查三种决定、撤销、检索后选择和提交范围。 |
| 982、1035 | 2 | `assistant-unified` 和 `research` 检查模型与连接、草稿隔离、原会话续问。旧预算编辑面板没有等价入口。 |
| 646、695、890、1336、1361 | 5 | `case-assistant` 检查答复复制，`assistant-permissions` 检查 IM 目标变更与确认。旧跨格式修改、编辑原问题、技能起草及版本管理、整案授权和微信草稿投递面板没有等价入口。 |
