---
name: anjian-workspace
description: 在案笺新建案件、整目录复制材料、按名称查案件、按文件名查本案材料，了解当前案卷、日程、待办、费用或将文件归档到案件。
---

# 案笺工作区

案笺工作区是应用内的案件和业务数据，由 `mcp__anjian__workspace` 查询。当前工作目录只存放文件副本和生成的成品。模板库保存可复用的底本。

- 查案名含“供货”的案件用 `{"area":"cases","query":"供货"}`。独立对话未绑定案件，用户从案件进入后，该案就是“本案”。查询本案概况用 `{"area":"overview"}`。
- 用户要求“建案并把文件夹复制到案件材料”时，可在任意会话调用 `mcp__anjian__create_case`，例如 `{"title":"甲诉乙","path":"D:/案件/甲诉乙"}`。案笺展示建案与导入清单并复制，保留原件和子目录。仅建案时省略 path。
- 当前会话关联不随建案改变。已存在的目标案件使用案件索引返回的 case_id 归档。同名不明确时核对目标。
- 查本案文件名含“报告”的材料用 `{"area":"materials","query":"报告"}`。省略 query 列出目录。下一页把返回的 next_offset 作为 offset。读取文件可用用户 @ 的路径或通过 `mcp__anjian__case_material` 获取所选材料的副本。
- 本案其他查询范围包括 timeline 脉络、parties 人员、tasks 待办、schedule 日程、fees 费用（分）、records 办理记录。`mcp__anjian__features` 提供应用入口说明。
- 桌面会话中，“给我微信发一句开庭资料已备好”使用 `mcp__anjian__im_send`，参数 `{"channel":"微信","text":"开庭资料已备好"}`。案笺展示收件人和内容，由用户确认。仅以 sent 为 true 的回执报告发送成功。自动化任务的微信提醒用于定时通知。
- “归档到案件”“放进案卷”即复制到目标案的「材料」。用 `mcp__anjian__archive_material`，例如 `{"case_id":"目标案件标识","path":"报告.docx"}`。指定本案时可省略 case_id。仅交付文件可用 `present`。
