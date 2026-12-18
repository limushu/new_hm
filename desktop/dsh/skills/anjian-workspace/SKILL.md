---
name: anjian-workspace
description: 在案笺按名称查案件、按文件名查本案材料，了解当前案卷、日程、待办、费用或将文件归档到案件。
---

# 案笺工作区

案笺工作区是应用内的案件和业务数据，由 `mcp__anjian__workspace` 查询。当前工作目录只存放文件副本和生成的成品。模板库保存可复用的底本。

- 查案名含“供货”的案件用 `{"area":"cases","query":"供货"}`。独立对话未绑定案件，用户从案件进入后，该案就是“本案”。查询本案概况用 `{"area":"overview"}`。
- 查本案文件名含“报告”的材料用 `{"area":"materials","query":"报告"}`。省略 query 列出目录。下一页把返回的 next_offset 作为 offset。读取文件可用用户 @ 的路径或通过 `mcp__anjian__case_material` 获取所选材料的副本。
- 本案其他查询范围包括 timeline 脉络、parties 人员、tasks 待办、schedule 日程、fees 费用（分）、records 办理记录。`mcp__anjian__features` 提供应用入口说明。
- “归档到案件”“放进案卷”指把成品存入当前案件的「材料」。`mcp__anjian__archive_material` 接收工作目录中的成品路径，例如 `{"path":"报告.docx"}`。案笺负责确认并显示可打开的材料回执。仅交付文件可用 `present`。
