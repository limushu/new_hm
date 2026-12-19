# DeepSeek Harness UI

QuestionComposer, PlanReviewPanel and their style sheets, InputBar.module.css, the PendingQuestion implementation, Chinese translations, request contracts, draft types, answerBlockText and resolveSubmitMode are adapted from deepseek-ai/deepseek-harness 5cbf6b8d614020bb10f4c1343b0f26c61a40767f under the [MIT license](../LICENSE). Copyright (c) 2026 DeepSeek.

Upstream paths are packages/client/ui-user-questions/src/client, packages/interaction/user-questions/src/types.ts and packages/client/ui-conversation/src/client/{skeleton,input}. Local bindings replace the web application slot registry and component library. Question and plan decisions go to the standard SDK host callback.

The pinned @deepseek-ai/dsh-client-ui-* packages supply SubmitMachine, submission policy, StopSequence, context occupancy, the conversation dictionary, tool title keys, draft storage and selector binding directly from their source exports. TypeScript resolves the corresponding declaration files. The application supplies the SDK callback, file references and business operations.

TodoPanel uses the component body and CSS from packages/client/ui-conversation/src/client/skeleton. StateDot, useOngoingLoaderClock and ongoingLoaderClock come from packages/client/ui-primitives/src/client. The component imports use local icon bindings. These files are from the same upstream revision and license above.

ApprovalPanel and ApprovalCard use packages/client/ui-approval/src/client. The SDK approval/request channel provides one-shot outcomes and optional localized reasons. Slot types and primitives bind to Anjian, and the optional web-only warning portal is absent from this SDK binding. The decision handling and keyboard guards are upstream code.

QuestionReplyBubble, reply text helpers, UserMessageBubble and the clipboard helper come from ui-user-questions and ui-primitives at the same revision. The SDK transports structured answers directly. The Web log reducer is not needed to reconstruct answers from text.

The same MIT-licensed release supplies the client input trigger controller, search index, conversation node assembler, chat projection, tool models, processing activity, icons and dictionaries. Imports point to npm sources pinned at 0.3.0-rc.2. The desktop host exposes public lifecycle coordinates, tool summaries, file references and dispatch receipts. Provider transcripts and older local history can lack event coordinates and retain their stored text.

InputControls uses InputBar layout observation, command launcher, state selection and button elements. The host supplies a text field, case attachment picker and service controls. GoalBar, PlanChip, InlineEditor, MenuView, command sections, ModelSelect, PermissionSelect, DisclosureRow, TextShimmer, Tag and ExitCodeBadge use upstream presentation and local bindings. Menu, MenuSurface, SubmenuPanel, RiskConfirmation, Modal and Toast resolve portals in the active native dialog when present. ToolRow uses the text summary and disclosure sections with the available output fields. QueueDock binds text and pinned file references to the upstream editor, controls, pending rows and folding logic. The standard SDK supplies session/query receipts and session/wait. The local Cordis binding uses the installed session controller’s updateQueue and cancel methods on the same live agent. The inbox projection in ../inbox.mjs is taken from dsh-agent-loop/src/inbox.ts, through inboxProjectionDefinition with types removed. No synthetic user turn is submitted for goal completion.

The source correspondence check in scripts/check-dsh-sources.mjs compares the listed component sections, portal bindings and styles to the installed sources. It does not assert identity of the whole Web application.
