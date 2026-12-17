# DeepSeek Harness UI

QuestionComposer, PlanReviewPanel and their style sheets, InputBar.module.css, the PendingQuestion implementation, Chinese translations, request contracts, draft types, answerBlockText and resolveSubmitMode are adapted from deepseek-ai/deepseek-harness 5cbf6b8d614020bb10f4c1343b0f26c61a40767f under the [MIT license](../LICENSE). Copyright (c) 2026 DeepSeek.

Upstream paths are packages/client/ui-user-questions/src/client, packages/interaction/user-questions/src/types.ts and packages/client/ui-conversation/src/client/{skeleton,input}. Local bindings replace the web application slot registry and component library. Question and plan decisions go to the standard SDK host callback.
