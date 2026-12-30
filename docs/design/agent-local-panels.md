# 本机文字组件

本页对应 Windows 1.10.38。案笺自己定义组件包、安装与授权规则、界面位置和运行接口。DSH 的扩展生命周期、界面插槽与隔离执行用于设计对照。案笺无需安装 DSH 或连接其 SDK。

## 从一个示例开始

1. 在案件助手输入 `/组件` 或打开「技能库 → 本机组件」。选择「提取金额线索」，核对文件、用途和摘要，确认安装。安装成功后显示「已停用」。
2. 点「仅手动启用」，回输入框键入 `/提取金额`，选中组件。粘贴「流水待核对。暂列18万元。3万属于另案。附件尾注。」并点「仅在本机运行」。只应出现两句含金额的原话。修改输入后旧结果消失。手动加入草稿时会重新核对，仍需自行发送。
3. 在同一范围打开另一段会话，点已完成回答下方的「组件」。可以编辑交给组件的副本。原回答保持不变。如有多个已启用的组件，先选择要用的一个。
4. 需要模型参与时，在组件管理里选择「允许助手申请」，核对该版本。后续提问时模型可知编号、名称、用途及版本，可提出要处理的文字。核对申请后点「允许并预览」。只有主动选择并确认的摘录作为结果交给模型。想收回时改为「仅手动」、停用或移除。
5. 同编号更新必须提高版本。新包经核对后立即替换，旧授权失效，旧预览不能加入草稿或发送。新版本仍要单独启用。已发送的消息无法由组件管理撤回。

「提取金额线索」按字面筛选，可能误收「元旦」，也会漏掉大写金额等表达。请结合上下文核对。出现「3 万属于另案」不能据此认定偿还。另一示例「整理多余空行」处理普通行文本，不要求指定文书、案由或办案步骤。

## 组件编写约定

可以直接查看两个可导入包 [amounts.json](../examples/panels/amounts.json)、[lines.json](../examples/panels/lines.json) 以及对应的 [amounts.wat](../examples/panels/amounts.wat)、[lines.wat](../examples/panels/lines.wat)。应用测试会重新编译这两份源码并逐字节比对模块。正式导入时只选择 JSON 文件。

| 字段 | 约束 |
| --- | --- |
| `format` | 整数 1，不接受未定义字段 |
| `id` | 首字母为小写英文字母，只含小写英文字母、数字、点或短横线，至多 48 字节。同一编号代表一个更新序列 |
| `version` | 正的 32 位无符号整数 |
| `name`、`description` | 必填，去除首尾空白，至多 32、160 个 Unicode 标量。不要在描述中放入私人资料 |
| `places` | `composer` 代表输入框命令菜单，`answer` 代表回答操作区，可选择一个或两个，不重复 |
| `layout` | `text` 用纯文本，`lines` 将结果按行编号。超过 250 行时回到完整纯文本 |
| `module` | wasm32 二进制的标准 Base64 字符串，解码后上限 64 KiB。整个 JSON 文件上限 96 KiB |

导出一块非共享的 `memory`，初始至少 2 页，每页 65,536 字节，最多 64 页。宿主将输入 UTF-8 字节写在偏移 0，调用导出的 `transform(i32) -> i32`。参数是输入字节数，返回值是从偏移 65,536 起的输出字节数。输入最多 32 KiB，输出最多 48 KiB。返回 0 表示无结果，不传入文件句柄、页面、时钟、案件对象或主题环境。每次重新实例化。组件不能依赖上一次执行的内存状态。

以下模块会复制整个输入，便于验证首尾和非 ASCII 字符。用 WAT 编译器生成 wasm 后，把二进制按标准 Base64 编码，替换示例中的 `module`，同时换上自己的编号与说明。

```wat
(module
  (memory (export "memory") 2 2)
  (func (export "transform") (param $n i32) (result i32)
    (memory.copy (i32.const 65536) (i32.const 0) (local.get $n))
    (local.get $n)))
```

## 执行和授权边界

- `crates/hm-application/src/model_chat/panels/mod.rs` 和 `panels/store.rs` 持有清单、预览、授权、版本与执行用例。本机 SQLite 以账号、案件或独立会话范围和组件编号为键，每范围至多 12 个。预览十分钟内有效。确认时重读原件并校验整包 SHA-256，导入文件只读。摘要不能证明发布者身份。
- `panels/wasm.rs` 实现可替换的运行驱动。使用 [Wasmi](https://docs.rs/wasmi/2.0.6/wasmi/index.html) 的[执行预算](https://docs.rs/wasmi/2.0.6/wasmi/struct.Config.html#method.consume_fuel)和[实例限制](https://docs.rs/wasmi/2.0.6/wasmi/struct.StoreLimitsBuilder.html)。单次预算 8,000,000 单位，函数至多 256 个，表至多一张、1,024 项。不接受导入或启动函数。采用循环分派以免依赖原生尾调用优化。预算约束指令执行，不能直接换算为秒数。解释器与宿主在同一进程中运行，未做独立进程或操作系统级隔离。
- `panels/tool.rs` 向公共工具注册表提供 `panel.transform`。模型申请的输入最多 3,072 字节，分享的结果最多 9,000 字节。审核前后用同一版本重算，对照输入、输出、组件版本、包摘要、账号和案件。权限核对使用完整本机参数，后续模型请求中的助手调用摘要省略处理文字。用户自己写进问题或引用的材料仍按普通会话规则发送。
- `src-tauri/src/ipc/model_chat/mod.rs` 装配驱动并核对当前账号，使用既有文档选择器。`LocalPanels.tsx`、`useLocalPanels.ts` 和 `composerCommands.ts` 按能力和位置渲染。组件文字作为纯文本显示，不能提供网页、任意脚本、样式或宿主回调。用户确认更新后刷新当前窗口中的入口，没有开发服务器监听或未确认的自动下载。

## 复验

运行 `cargo test --locked -p hm-application --lib model_chat::panels` 复验字节、边界输入、资源限制、版本与撤销。[旧版界面用例](https://github.com/limushu/new_hm/blob/v2.0.19/tests/ui/agent-panels.spec.ts)对应的入口已退役。现行覆盖见[统一助手的界面回归检查](assistant-regression.md)。Windows 的 `tests/native/agent-panels.mjs` 由 `tests/native/model-chat.mjs` 调用，使用专用测试资料和回环模型服务。正式发布需要单独走版本流程。
