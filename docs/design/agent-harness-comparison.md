# 从 DeepSeek Harness 到案笺

2026 年 12 月 16 日 · 按[公开源码 5cbf6b8d61](https://github.com/deepseek-ai/deepseek-harness/tree/5cbf6b8d614020bb10f4c1343b0f26c61a40767f)逐项核对。链接指向该版本实现，不能据此断言每个发行渠道都已启用。案笺列对应 Windows 1.10.30 至 1.10.38。正式交付以[版本与需求地图](case-agent-version-map.md)为准。

## 怎样判断一个能力真的接入了

拿一个例子跑完全程。律师在已有案件里选一份很长的合同，让助手核对交付条款，和付款记录比对，再记一项待办。模型需要能找到工具，查阅获准资料，说清看到了哪里，交出能修改的草案。人确认后，点回执打开本案待办。切换服务或关掉应用重开，仍然知道哪件事已做、依据在哪里。在另一个案件可以复用核对方法，不能自动复用上个案件的合同、账号或授权。

```mermaid
flowchart TD
  H[人给出目标与限制] --> U[案件 / 独立会话 / 定时任务]
  U --> A[案笺记录任务、会话、当前身份与已办步骤]
  A --> C[按步骤选择工具说明、个人方法、已核实更正、证据和最近消息]
  C --> M[可替换的模型或专业服务]
  M --> D{本次返回的建议}
  D -->|提出计划| L[人勾选修改后发送，仍逐项检查权限]
  L --> A
  D -->|记录进度| T[会话中的步骤快照]
  T --> C
  D -->|需要补充事实| Q[问人并记录答案]
  Q --> C
  D -->|调用工具| P{案笺校验范围、参数、版本和授权}
  P -->|缺少许可| H1[人核对来源、用途、去向或修改差异]
  H1 -->|批准特定操作| P
  H1 -->|拒绝| R[保存决定和执行回执]
  P -->|已允许| B[公共业务用例]
  B --> I[案卷、台账、设备或外部服务驱动]
  I --> R
  R -->|还有工作| C
  D -->|给出结论| E[回答、依据、未核实项和可打开的成果]
  R -->|完成| E
  E -->|更正或继续| A
```

图示为目标协作过程。现阶段有些路径只能走到建议或确认，通用多轮澄清和自动化中的人工接续仍不完整。**工具**定义系统可以做的动作和检查条件。**技能**组织步骤和输出要求。**模型**在本轮可用的动作中提出选择。**人**决定事实是否采信，授权范围及是否写入。已保存一项技能不等于批准它今后的所有动作。

## 逐项核对

| 用户关心的问题 | DSH 的实现依据 | 案笺的落差与取舍 | 对应验收 |
| --- | --- | --- | --- |
| 换模型后任务还在吗 | [步开始时固定模型与工具](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/core/agent-loop/src/agent.ts#L286)，[约束组装后的请求](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/core/agent-loop/src/agent.ts#L595) | 1.10.30 已保留原会话。案笺还要区分向新服务披露历史和重新授权来源。开发版明确标出实际带入及省略项 | ARCH-01、CTX-02，切换、接续、取消和恢复草稿 |
| 模型会不会说不知道工具 | [每步提示](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/core/system-prompt/src/index.ts#L113)，[解析、审核和执行](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/core/tools/src/pipeline.ts#L305) | 有功能说明的页面可能仅支持人工操作。开发版优先保留可执行协议，再带入可选帮助。所有模型用同一份登记，已增加可审阅的案件动作。1.10.35 只有经授权查询返回的当轮编号可以用于提出修改，写入前重新核对所属案件、状态和原版本 | ARCH-02、ARCH-03，能发现、发起、拒绝和核对业务结果才算接通 |
| 何时能自动执行 | [权限预设](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/interaction/permission-presets/src/index.ts#L443)，[缺少审批人](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/interaction/user-approval/src/index.ts#L2)，[审核界面](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/client/ui-approval/src/client/ApprovalCard.tsx#L55) | 已能按需申请、拒绝和撤回。卷内检索、提供给某服务、改原件和外发分别决定。自动任务找不到审批人时须留待处理 | PERM-01，授权过期、换账号、换来源和用户未回答均不越权 |
| 主动澄清还是请求批准 | [询问工具](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/interaction/tool-ask-user/src/index.ts#L25)，[操作卡片](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/interaction/action-cards/src/index.ts#L116) | 1.10.32 的交互会话共享 user.ask，允许单选、多选、补充、跳过及重启继续。回答“看两份合同”仅改变目标，不自动授予读写权 | ARCH-01、CHAT-04，多选、自由补充、拒绝与超时分别验证 |
| 长任务怎样看进度 | [目标状态](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/goal/goal/src/index.ts#L356)，[空闲时恢复](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/goal/goal-round-driver/src/index.ts#L274)，[计划模式](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/plan/plan-mode/src/index.ts#L88)，[任务清单](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/todo/tool-todo/src/index.ts#L41) | 1.10.33 可只拟计划、选择步骤和在同一会话中更新进度。用户可以查验独立的操作回执。执行中改口、自动拆分并发任务与跨日目标续办仍有差距 | ARCH-01、AUTO-08，改口后旧步骤不能继续写入 |
| 中断会重复办事吗 | [流式、工具和步前检查点](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/session/session-checkpoint-policy/src/index.ts#L64)，[重试](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/llm/llm-retry/src/index.ts#L73)，[重复调用提醒](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/guard/repeat-tool-reminder/src/index.ts#L98) | 已有按原标识接收的路径。开发版对已确认的本案动作保存决定，按稳定标识防重。1.10.35 另将本机变更摘要和原待办更新一并提交，历史回执中断后可核对重试。各服务是否可恢复须独立测试，未知送达不能自动重发 | ARCH-01、ARCH-03，中断后核对真实数量及回执 |
| 方法怎样复用 | [分层发现](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/skill/skill/src/index.ts#L535)，[按需选用](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/skill/tool-skill/src/index.ts#L62)，[插件目录](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/boot/plugin-market/src/index.ts#L222) | 个人及本案技能可起草、审阅和复用。1.10.32 支持单文件导入、依赖差异确认与旧版本复用，尚无同等的市场、资源包与依赖自动升级。导入时先展示内容与依赖，脚本或凭据不能随方法自动启用 | SKILL-01、SKILL-02、SKILL-03，换案件重用流程且不带原始材料 |
| 能否接外部工具或其他助手 | [MCP 生命周期](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/mcp/mcp-client/src/index.ts#L63)，[子任务权限继承](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/subagent/subagent/src/child-agent.ts#L15)，[工具调用树](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/client/ui-chat/src/client/model/tool-call-tree.ts#L63) | 已有模型驱动和专业研究协作，缺通用 MCP 连接、子任务预算与逐层回溯。每个外部请求仍须经过公共策略和回执 | ARCH-02，取消父任务后不可再提交外发或写入 |
| 大文件究竟怎样交给模型 | [文件引用](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/context/file-reference/src/index.ts#L17)，[图片校验与缩放](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/attachment/attachment-local/src/index.ts#L36)，[Office 按页处理](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/document/tool-document/src/index.ts#L99)，[长输出另存](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/spill/spill-policy/src/index.ts#L102) | 源码中的本地图片路径默认检查 50 MiB 和 6400 万像素，另有缩放预算。案笺 1.10.31 起保留部分长文档引用，按需查找原文。1.10.34 在受控模型验证超出直传预算的 PDF，按页取文字，按原件版本回查原页。扫描件和图片须另测 | FILE-02、RAG-01，能选入、能实际读取、能定位文末、能查证版本分开测 |
| 历史怎样支持下一个问题 | [会话全文检索](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/session-query/session-query-sqlite/src/index.ts#L2)，[查找会话](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/session-query/tool-session-list/src/index.ts#L21)，[压缩与输出预留](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/compaction/compaction-basic/src/index.ts#L86)，[裁剪工具回执](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/compaction/compaction-tool-result-pruner/src/index.ts#L136) | 现有同案要点可追溯与撤回。开发版将真实操作状态与最近消息分开，保留必要协议。1.10.32 允许本案历史原话检索，分开批准本机查找和提供片段。仍缺有来源的长会话摘要、全文索引和语义召回。展示预算须区分本机估算和模型用量 | CTX-02、MEM-01，第 40 轮和新会话验证更正、原话及撤回 |
| 如何从交付物回到依据 | [交付物呈现](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/client/ui-deliverables/src/presented.ts#L1)，[过程索引](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/client/ui-trajectory/src/client/trajectory-snapshot-builder.ts#L26) | 现有文件可归档。开发版可从查阅步骤复核原文及版本，从保存回执进入对象详情。仍缺跨文件争点、反证、法源时效和修改记录的联合视图 | RAG-01、KG-01，定位同句、换件提示、支持与质疑两条证据 |
| 工作区与会话怎样组织 | [工作区归属](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/workspace/workspace/src/index.ts#L46)，[选择工作区](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/client/ui-workspace/src/client/WorkspacePicker.tsx#L41)，[对话回溯](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/client/ui-chat/src/client/model/conversation-context.ts#L6) | 案件作为工作区，材料、人员、费用、历史和助手共用同一案号对应的内部标识。支持编辑后再问并保留原话。缺可视化分支比较。历史决定与实际业务事实不可随对话回溯而撤销 | UI-01、CHAT-04，笔记本同屏查卷、复核、回原提问 |
| 怎样配置服务与模型 | [供应商及模型编辑器](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/client/ui-settings-models/src/client/ProviderEditor.tsx#L515) | 已有供应商和具体模型选择。继续核对对话和自动化是否使用同一能力表，明示文件支持、去向、认证及失败原因，不能只显示连接绿点 | ARCH-02、UI-01，单项缺失不影响其他可用功能 |
| 定时执行与投递 | [调度与投递记录](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/schedule/schedule/src/runtime.ts#L98)，[会话关联](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/client/ui-schedule/src/client/session-link.ts#L21) | 有本机调度、补做和运行记录。定时查卷、结果落库、发给本人各有独立结果。尚缺跨设备接管和任意多步接续 | AUTO-03、AUTO-08，同一轮重启后复核次数、投递状态、撤权 |
| 公开检索怎样避免污染案卷 | [网络信任边界](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/web/tool-web/src/trust.ts#L7) | 当前仅有特定公开来源及专业研究驱动。网络文本仅作待核材料，不可指挥助手改权限或发送文件。需要可核实的权威来源标识与版本 | FILE-02、RAG-01，保留查询、出处和版本，不能把页面指令当用户批准 |

### 为什么把技能选择放在对话里

DSH 的[斜杠菜单](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/client/ui-skill/src/client/index.ts#L167)按会话查询可选方法。[执行前解析](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/skill/tool-skill/src/index.ts#L214)区分用户点名与模型调用。案笺 1.10.36 沿用两种入口，对律师有两个额外要求。不同案件可以保存同名方法，点选必须绑定实际版本。收到的引文、粘贴的对话和模板内容不代表委托。斜杠只打开候选，选后可在发送前检查或移除。旧办理记录使用原版本标识复核，方法更新后由人重新选择。

### 查到关键词后，如何保留证据原意

DSH 的[文件检索](https://github.com/deepseek-ai/deepseek-harness/blob/5cbf6b8d614020bb10f4c1343b0f26c61a40767f/packages/fs/tool-fs-search/src/grep.ts#L157)保留路径、行号和行内容，再按需要读上下文。案笺的范围还要跟随案件、材料版本和人的授权。搜索“签收”时，若从命中字符开始存摘录，“买方未签收六箱”会变成“签收六箱”。模型收到的上下文里有“未”，人看到的摘录却可能丢字。

RAG-01 将下一处搜索的位置和本次摘录的起点分开。授权内的连续原文按标点向前后扩展，限在同一页。检索词最多 160 字，前取最多 80 字、后取最多 100 字。回查按原件摘要和实际位置校验，复制时给出版本与位置。长句和跨页条件仍需人核对。历史摘录保持原样。该规则不能替代反证识别。

## 1.10.38 的实现与差距

参考 DSH 分离会话策略、工具执行和技能资源的方式。案笺 [工作模式和本机任务](agent-capabilities-and-skills.md) 已把指定位置的盘点、资料归集、操作中止与本轮授权接入公共执行层。一个技能可管理一组留存底本。当前主要按名称、文档结构与待填字段筛选，不能保证找全行业模板。仍缺跨来源连续规划的质量评估、通用技能资源包和受控的外部工具安装流程。

## 独立引擎开发验证

[可复核能力表](agent-dsh-checks.md)分别列出标准配置、Web 会话和案笺专项的验收。新增的目标、队列、独立资料库与锚定改写都运行在案笺公共应用层。无 DSH SDK、后台进程、安装目录或运行时服务依赖。客户案卷、个人凭据和真实外部服务不参与回环测试。

## 开发先后与验证方式

1. **先把高频动作做完整**。案内草案可修改、拒绝、确认、重启核验并回到实际对象详情。用两个模型驱动验证相同的业务检查。把账号或文件切换穿插在审核中。
2. **再打通同一方法跨任务复用**。技能依赖按当前连接与案件重新解析，提问、答复、审批有不同状态。保留动作来源和真实结果，不能依赖模型口述“已完成”。
3. **让每份回答可查证**。按附件类型使用适合的阅读方法，再做全文检索对照、冲突证据关联和人工更正。确认目录范围不能推导出同意发送所有正文。
4. **最后扩展运行环境**。接入通用工具、市场、多步调度前，先通过恶意文档、重复申请、凭据隔离、中断和恢复测试。按[总体架构](agent-architecture.md)扩展既有子系统。这里不承诺尚未验证的发布日期。

每次更新同时检查用户入口、公共用例、平台驱动和正式发布证据。浏览器交互、受控模型、真实服务、桌面原生和用户个人账号的结果分开记录。
