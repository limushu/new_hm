import SubsystemProvider from '../../../src/platform/SubsystemProvider';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useAssistantStandby } from '../../../src/features/research/assistantStartup';
import CaseResearch from '../../../src/features/research/CaseResearch';
import '../../../src/styles.css';
import '../../../src/themes.css';
import '../../../src/components/workspace.css';
import '../../../src/components/buttons.css';
import '../../../src/features/cases/case-workspace.css';
import { emptyWorkspace, type CaseFile, type Material } from '../../../src/domain/types';
import type { Commands } from '../../../src/domain/types';
import type { SkillEntry, SkillRequest, SessionTurn } from '../../../src/services/modelChat';
import type {
  ControlCommand,
  SessionControls,
  SessionInfo,
  SessionAction,
} from '../../../src/services/modelChat';
const info: SessionInfo = { feedback: [], pinned: false, archived: false };
const panel: SessionControls = { messages: [] };
let skills: SkillEntry[] = [];
const calls: unknown[] = [];
const savedTurns: SessionTurn[] = [];
let note: { text: string; enabled: boolean } | undefined;
let mainStatus = 'closed';
const legacyChat = new URLSearchParams(location.search).has('legacyChat');
const effortFixture = new URLSearchParams(location.search).has('efforts');
const planConnection = (model: string | null) =>
  model === 'gpt-6-sol' ? 'second-connection' : 'plan-connection';
const plan = {
  account: null as string | null,
  connected: effortFixture,
  proxy: null as string | null,
  detectedProxy: 'http://127.0.0.1:7888',
  models: effortFixture
    ? ['gpt-6.3-astra', 'gpt-6-sol'].map((slug) => ({ slug, display_name: slug }))
    : [],
  selected: (effortFixture ? 'gpt-6.3-astra' : null) as string | null,
};
let draftState = 'draft';
const canPrepare = new URLSearchParams(location.search).has('warm');
const withAgent = new URLSearchParams(location.search).has('agent');
const wordPreview = new URLSearchParams(location.search).has('wordPreview');
let notifyAgent: (value: unknown) => void;
const topicFixture = new URLSearchParams(location.search).has('topics');
const agentRows: unknown[] = topicFixture
  ? JSON.parse(sessionStorage.getItem('sample.agent') ?? '[]')
  : [];
if (topicFixture) savedTurns.push(...JSON.parse(sessionStorage.getItem('sample.site') ?? '[]'));
const stops = new Map<string, () => void>();
const samples = [
  {
    id: 'file-a',
    name: '验收条件.docx',
    size: Reflect.get(window, 'longMaterial') ? 35_123_456 : 3072,
    caseId: 'case-fixture',
    kind: 'file',
    deletedAt: null,
  },
  { id: 'file-b', name: '不要发送.pdf', caseId: 'case-other', kind: 'file', deletedAt: null },
  {
    id: 'file-trash',
    name: '已删除材料.txt',
    caseId: 'case-fixture',
    kind: 'file',
    deletedAt: '2026-01-01',
  },
] as Material[];
if (wordPreview) samples.push({ ...samples[0], id: 'file-legacy', name: '旧版验收单.doc' });
Object.assign(window, {
  isTauri: true,
  researchCalls: calls,
  emitAgentEvent: (value: unknown) => notifyAgent(value),
  setFixtureWebsiteStatus: (status: 'login' | 'ready') => {
    mainStatus = status;
  },
  __TAURI_INTERNALS__: {
    transformCallback: () => 1,
    unregisterCallback: () => {},
    invoke: async (name: string, args: Record<string, unknown>) => {
      if (name === 'model_dsh_installed') return withAgent;
      if (withAgent && name === 'dsh_open') {
        calls.push({
          name,
          args: { route: args.route, session: args.session, caseId: args.caseId },
        });
        notifyAgent = (args.onEvent as { onmessage: (value: unknown) => void }).onmessage;
        notifyAgent(args.prepare ? { type: 'prepared', view: [] } : { type: 'ready' });
        return { session: 'fixture-agent', id: 'instance', workspace: 'fixture-work' };
      }
      if (withAgent && name === 'dsh_dispatch') {
        const message = args.message as { type: string; text: string; id: string };
        if (message.type === 'close') return;
        calls.push({ name, args: message });
        if (message.type === 'activate') {
          notifyAgent({ type: 'ready' });
          return;
        }
        if (message.type === 'park') return;
        if (message.type === 'control') {
          const { operation } = args.message as { operation: string };
          const rejected = Reflect.get(window, 'rejectControlOnce') ? '状态已变化' : undefined;
          Reflect.deleteProperty(window, 'rejectControlOnce');
          notifyAgent({ type: 'controlled', id: message.id, rejected });
          if (operation === 'cancel' && !rejected) {
            notifyAgent({
              type: 'entry',
              kind: 'boundary',
              boundary: 'turn/end',
              turn: 2,
              finish: 'aborted',
              time: Date.now(),
            });
            notifyAgent({ type: 'status', status: 'idle' });
          }
          return;
        }
        if (message.type === 'answer') {
          if (Reflect.get(window, 'failAnswerOnce')) {
            Reflect.deleteProperty(window, 'failAnswerOnce');
            throw Error('回答未送达，请重试');
          }
          notifyAgent({ type: 'settled', id: message.id });
          notifyAgent({ type: 'status', status: 'idle' });
          return;
        }
        if (Reflect.get(window, 'failDispatchOnce')) {
          Reflect.deleteProperty(window, 'failDispatchOnce');
          throw Error('模拟本地发送失败');
        }
        if (Reflect.get(window, 'holdQuery')) return;
        notifyAgent({ type: 'accepted', id: message.id });
        for (const [kind, text] of [
          ['user', message.text],
          ['assistant', '测试答复'],
        ]) {
          const row = { kind, text, type: 'entry', time: Date.now() };
          agentRows.push(row);
          if (topicFixture) sessionStorage.setItem('sample.agent', JSON.stringify(agentRows));
          notifyAgent(row);
        }
        if (effortFixture) {
          const totals = {
            calls: 2,
            childCalls: 1,
            uncachedInputTokens: 20,
            cacheReadTokens: 80,
            cacheWriteTokens: 0,
            outputTokens: 40,
            reasoningTokens: 14,
            reasoningCalls: 2,
            tools: 1,
            failures: 0,
            retries: 1,
          };
          notifyAgent({
            type: 'usage',
            usage: {
              turn: totals,
              session: totals,
              context: { pressureTokens: 145 },
              partial: false,
            },
          });
        }
        notifyAgent({ type: 'status', status: 'idle' });
        return;
      }
      if (withAgent && name === 'dsh_output' && args.action === 'inspect') {
        calls.push({ name, args });
        if (args.path !== '样案报告.docx' || args.caseId !== 'case-fixture')
          throw Error('文件不可用');
        const snapshot = wordPreview && Reflect.get(window, 'wordSnapshot');
        return {
          name: args.path,
          path: args.path,
          size: snapshot ? atob(snapshot.content).length : 2400,
          sha256: snapshot ? snapshot.digest : 'b'.repeat(64),
        };
      }
      if (wordPreview && name === 'dsh_output') {
        calls.push({ name, args });
        const file = args.file as { path: string; name: string; sha256: string; size: number };
        const snapshot = Reflect.get(window, 'wordSnapshot');
        if (
          args.caseId !== 'case-fixture' ||
          file.path !== '样案报告.docx' ||
          file.name !== file.path ||
          file.sha256 !== snapshot.digest ||
          file.size !== atob(snapshot.content).length
        )
          throw { code: 'agent_source_changed' };
        if (args.action === 'previewWord') return snapshot;
        if (args.action === 'open') return true;
        throw Error('未预期的成品操作');
      }
      if (withAgent && name === 'archive_assistant_output') {
        calls.push({ name, args });
        const base = { type: 'entry', kind: 'receipt', time: Date.now(), file: args.file };
        if (Reflect.get(window, 'declineArchive')) return { ...base, failed: true };
        return { ...base, material: 'file-a', text: '已归入本案材料' };
      }
      if (withAgent && name === 'dsh_pin_material') {
        if (args.caseId !== 'case-fixture' || args.key !== 'file-a') throw Error('材料不在本案');
        calls.push({ name, args });
        return {
          id: 'file-a',
          name: '验收条件.docx',
          size: samples[0].size,
          mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          digest: 'a'.repeat(64),
        };
      }
      if (withAgent && name === 'dsh_history' && args.scopeOnly) {
        const { provider } = args.route as { provider: string };
        return {
          canPrepare,
          scope: JSON.stringify([provider, Reflect.get(window, 'testAccount') ?? 'initial']),
        };
      }
      if (withAgent && name === 'dsh_history') {
        calls.push({ name, args });
        return args.session
          ? { rows: agentRows, view: [], workspace: 'fixture-work' }
          : {
              rows:
                agentRows.length &&
                (!topicFixture || (args.route as { provider: string }).provider === 'chatgpt')
                  ? [{ session: 'fixture-agent', time: Date.now(), title: '模拟会话' }]
                  : [],
              skills: [
                {
                  name: 'sample-only',
                  description: '虚构报告核查',
                  body: '技能正文不应出现在菜单',
                },
              ],
            };
      }
      if (name === 'open_word_document') {
        const source = args.source as { kind: string; caseId: string; id: string };
        if (wordPreview) {
          calls.push({ name, args });
          if (source.kind !== 'caseMaterial' || source.caseId !== 'case-fixture')
            throw Error('材料不在本案');
          if (source.id === 'file-legacy')
            return {
              legacyText: '旧版签收记录\n' + '收货人签字。\n'.repeat(500) + '末段：全部验收完毕',
            };
        }
        if (source.id === 'file-a') return Reflect.get(window, 'wordSnapshot');
      }
      if (name === 'subsystem_manifest')
        return {
          version: 1,
          subsystems: [
            ...(wordPreview
              ? [{ id: 'documents', state: 'ready', capabilities: ['external-open'] }]
              : []),
            { id: 'recording', state: 'ready', capabilities: ['record-audio'] },
            { id: 'speech', state: 'ready', capabilities: ['transcribe-audio'] },
            { id: 'maintenance', state: 'ready', capabilities: ['personal-wechat'] },
            ...(new URLSearchParams(location.search).has('localPanels')
              ? [
                  {
                    id: 'modelChat',
                    state: 'ready',
                    capabilities: ['model-conversation', 'local-panels'],
                  },
                ]
              : []),
          ],
        };
      if (name === 'start_dictation') {
        if (Reflect.get(window, 'denyMic')) throw { code: 'microphone_permission_denied' };
        return { capture: 'recording', speech: null };
      }
      if (name === 'finish_dictation')
        return {
          capture: null,
          speech: {
            phase: 'completed',
            totalSeconds: 1,
            completedSeconds: 1,
            segments: [{ startSeconds: 0, endSeconds: 1, text: '请核对签收单' }],
            partial: null,
            error: null,
          },
        };
      if (name === 'dictation_state') return { capture: 'recording', speech: null };
      if (name === 'discard_dictation') return;
      if (name === 'model_activity')
        return {
          digest: 'temporary',
          version: 0,
          limit: 1000,
          enabled: true,
          entries: [
            {
              kind: 'model',
              label: 'compatible',
              elapsedMs: 1000,
              retries: 0,
              usage: { inputTokens: 100, outputTokens: 32, totalTokens: 132 },
              turn: 1,
              status: 'complete',
            },
            {
              kind: 'model',
              label: 'compatible',
              elapsedMs: 390,
              retries: 0,
              turn: null,
              status: 'failed',
            },
            {
              kind: 'tool',
              label: 'case.read',
              elapsedMs: 1,
              authorization: 'denied',
              turn: 1,
              status: 'denied',
            },
            { kind: 'runtime', label: 'turn', elapsedMs: 1220, turn: 1, status: 'complete' },
          ],
        };
      if (name === 'model_session_action') {
        const command = args.command as SessionAction;
        if (command.action === 'feedback') {
          const row = info.feedback.find((r) => r.request === command.request);
          if (row?.revision !== command.revision) throw { code: 'agent_session_changed' };
          info.feedback = info.feedback.filter((r) => r.request !== command.request);
          info.feedback.push({
            request: command.request,
            response: command.response,
            updated: Date.now(),
            revision: crypto.randomUUID(),
          });
        } else if (command.action !== 'inspect') {
          if (info.revision !== command.revision) throw { code: 'agent_session_changed' };
          if (command.action === 'archive') info.archived = command.enabled;
          if (command.action === 'pin') info.pinned = command.enabled;
          if (command.action === 'rename') info.title = command.title;
          info.revision = crypto.randomUUID();
        }
        return structuredClone(info);
      }
      if (name === 'model_history_list') {
        const records = savedTurns.length
          ? [
              {
                id: 'fixture-main',
                provider: 'zhihe-main',
                connection: 'official-web',
                caseId: 'case-fixture',
                title: info.title ?? savedTurns[0].question,
                customTitle: !!info.title,
                revision: info.revision,
                archived: info.archived,
                pinned: info.pinned,
                updated: Date.now(),
              },
            ]
          : [];
        return topicFixture
          ? [
              ...records,
              {
                id: 'other-web',
                caseId: 'case-fixture',
                provider: 'zhihe-main',
                connection: 'official-web',
                title: '另一个网页会话',
                updated: 1000,
              },
            ]
          : records;
      }
      if (name === 'case_chat_notes') {
        const request = args.request as {
          turn?: number;
          action: string;
          query?: string;
          text: string;
          enabled: boolean;
        };
        if (request.action === 'save') note = { text: request.text, enabled: true };
        if (request.action === 'forget') note = undefined;
        if (request.action === 'share' && note) note.enabled = request.enabled;
        if (!note && !['source', 'search'].includes(request.action)) return [];
        return savedTurns
          .map((t, turn) => ({ ...t, turn }))
          .filter((t) => request.turn === undefined || t.turn === request.turn)
          .filter(
            (t) =>
              !request.query ||
              t.question.includes(request.query) ||
              t.answer.includes(request.query),
          )
          .map(({ turn, ...t }) => ({
            ...t,
            session: 'fixture-main',
            turn,
            title: t.question,
            version: note ? '12345678' : '',
            enabled: !!note?.enabled,
            text: note?.text ?? null,
          }));
      }
      if (legacyChat && name === 'model_history_open') {
        calls.push({ name, args });
        return [{ question: '旧会话问题', answer: '原来保存的回复', refs: [] }];
      }
      if (legacyChat && name === 'model_switch') {
        calls.push({ name, args });
        return;
      }
      if (name === 'model_history_open' && args.id === 'other-web')
        return [{ question: '另一段会话的提问', answer: '不相关的回复', refs: [] }];
      if (name === 'model_history_open') return savedTurns.slice();
      if (name === 'model_pending_turn') return null;
      if (name === 'model_compact') {
        const { action } = args.command as { action: string };
        calls.push({ name, args });
        if (action !== 'preview') Reflect.set(window, 'activeCompaction', action === 'apply');
        return {
          revision: 'v2',
          active: !!Reflect.get(window, 'activeCompaction'),
          supported: true,
          through: 5,
          remaining: 2,
          bytes: 820,
          originalBytes: 6814,
          text: '第 1 轮 · 用户 只核对本案的 15 万\n第 4 轮 · 用户更正 3 万元属于另案\n引用位置 第 2 步第 3 页第 27 字',
          coverage: { turns: [1, 2, 4, 5], missing: 1, bytes: 820, manual: true },
        };
      }
      if (name === 'model_control') {
        const cmd = args.command as ControlCommand;
        if (cmd.action === 'set_goal')
          panel.goal = { revision: crypto.randomUUID(), text: cmd.text, phase: 'active' };
        if (cmd.action === 'change' && panel.goal)
          panel.goal = { ...panel.goal, phase: cmd.phase, revision: crypto.randomUUID() };
        if (cmd.action === 'add')
          panel.messages.push({
            id: crypto.randomUUID(),
            request: cmd.request,
            mode: cmd.mode,
            text: cmd.text,
            revision: crypto.randomUUID(),
            held: false,
          });
        if (cmd.action === 'remove') panel.messages = panel.messages.filter((m) => m.id !== cmd.id);
        if (cmd.action === 'edit')
          panel.messages = panel.messages.map((m) =>
            m.id === cmd.id ? { ...m, text: cmd.text, revision: crypto.randomUUID() } : m,
          );
        return structuredClone(panel);
      }
      if (name === 'model_context_budget') {
        const draft = args.draft as {
          provider: string;
          conversationId: string | null;
          textBytes: number;
          caseAgent: boolean;
          noteQuery?: string;
        };
        const web = draft.provider === 'zhihe-main';
        const previous = !!draft.conversationId && !web;
        return {
          mode: web ? 'providerSession' : 'messages',
          notes:
            draft.caseAgent && draft.noteQuery && note?.enabled
              ? {
                  versions: ['12345678'],
                  bytes: 248,
                  omitted: 1,
                  exclusions: [{ version: 'a912034b', reason: 'count' }],
                }
              : undefined,
          limitBytes: web ? 32768 : 131072,
          inputBytes: draft.textBytes + (web ? 0 : 320),
          directoryBytes: web ? 0 : 320,
          guide: web ? { mode: 'omitted', transferOmitted: false, transferBytes: 0 } : undefined,
          toolBytes: 0,
          fileTextBytes: 0,
          specialized: false,
          lastSteps: previous
            ? [
                {
                  delegated: false,
                  providerSession: false,
                  includedTurns: 0,
                  omittedTurns: 0,
                  toolTurns: 0,
                  inputBytes: 330,
                  guide: { mode: 'tools', transferOmitted: true, transferBytes: 0 },
                  historyBytes: 0,
                  files: [],
                  usage: { inputTokens: 480, outputTokens: 160 },
                },
              ]
            : [],
          historyBytes: previous ? 36 : 0,
          includedTurns: previous ? 1 : 0,
          omittedTurns: 0,
          lastModel: previous
            ? { inputTokens: 480, outputTokens: 160, totalTokens: 640, windowTokens: 8000 }
            : null,
        };
      }
      if (name === 'case_assistant_tool') {
        calls.push({ name, args });
        return { label: '案卷材料目录', text: '验收条件.docx', total: 1, truncated: false };
      }
      if (name === 'model_catalog')
        return ['zhihe-main', 'deepseek', 'openai', 'compatible', 'chatgpt'].map((id) => [
          id,
          {
            installed: true,
            history: id === 'zhihe-main' ? 'providerSession' : 'messages',
            backgroundTasks: id !== 'zhihe-main',
            textFiles: id !== 'zhihe-main',
            streaming: id !== 'zhihe-main',
            originals: id === 'openai' || id === 'zhihe-main',
            originalExtensions:
              id === 'zhihe-main'
                ? ['docx', 'md', 'txt', 'pdf', 'xlsx', 'csv', 'jpg', 'jpeg', 'png']
                : id === 'openai'
                  ? ['pdf', 'png', 'jpg', 'jpeg']
                  : [],
            researchExpert: id === 'zhihe-main' ? '智合' : null,
            collectReply: id === 'zhihe-main',
          },
        ]);
      if (name === 'chatgpt_settings' || name === 'chatgpt_models') return { ...plan };
      if (name === 'chatgpt_select_model') {
        if (args.connection !== planConnection(plan.selected)) throw Error('模型连接已变化');
        calls.push({ name, args });
        plan.selected = args.selected as string;
        return;
      }
      if (name === 'chatgpt_configure') {
        plan.proxy = args.proxy as string | null;
        if (args.selected) plan.selected = args.selected as string;
        calls.push({ name, args });
        return;
      }
      if (name === 'model_status' && args.provider === 'chatgpt')
        return {
          status: plan.connected ? 'ready' : 'configure',
          model: plan.selected,
          reasoningEfforts: effortFixture ? ['low', 'medium', 'high', 'xhigh', 'max'] : undefined,
          connection: plan.connected ? planConnection(plan.selected) : null,
        };
      if (name === 'model_connect' && args.provider === 'chatgpt') {
        Object.assign(plan, {
          account: 'tester@example.test',
          connected: true,
          selected: 'plan-model',
          models: [{ slug: 'plan-model', display_name: '测试模型' }],
        });
        calls.push({ name, args });
        return;
      }
      if (name === 'model_status')
        return args.provider === 'zhihe-main'
          ? {
              status: mainStatus,
              connection: mainStatus === 'ready' ? 'official-web' : null,
              model: null,
            }
          : {
              status: args.provider === 'deepseek' ? 'ready' : 'configure',
              connection: args.provider === 'deepseek' ? 'fixture-connection' : null,
              model: 'synthetic-chat',
            };
      if (name === 'model_connect') {
        mainStatus = 'ready';
        calls.push({ name });
        if (Reflect.get(window, 'connectWindowTransition')) throw { code: 'main_chat_window' };
        return;
      }
      if (
        ['model_prepare_reference', 'model_material_excerpt', 'model_original_file'].includes(name)
      )
        calls.push({ name, args });
      if (name === 'model_locate_source') {
        if (
          args.caseId !== 'case-fixture' ||
          args.id !== 'fixture-api' ||
          args.turn !== 0 ||
          args.step !== 0
        )
          throw { code: 'model_thread_changed' };
        if (Reflect.get(window, 'sourceChanged')) throw { code: 'research_attachment_changed' };
        return {
          file: { id: 'file-a', name: '验收条件.docx', digest: 'a'.repeat(64) },
          textOnly: false,
          line: 121,
          offset: 12560,
          before: '交接记录。',
          quote: '验收须签字。',
          after: '款项另行结算。',
        };
      }
      if (name === 'model_prepare_reference') {
        if (args.caseId !== 'case-fixture' || args.id !== 'file-a') throw Error('材料不在本案');
        if (Reflect.get(window, 'longMaterial'))
          return {
            kind: 'local',
            characters: 321456,
            file: {
              id: 'file-a',
              name: '验收条件.docx',
              mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
              size: 35123456,
              digest: 'a'.repeat(64),
            },
          };
        if (args.provider !== 'zhihe-main') return { kind: 'excerpt', text: '虚构材料摘录' };
        return {
          kind: 'original',
          file: {
            id: 'file-a',
            name: '验收条件.docx',
            mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            size: 512,
            digest: 'original-contract',
          },
        };
      }
      if (name === 'model_original_file' && args.id === 'file-a' && args.caseId === 'case-fixture')
        return {
          id: 'file-a',
          name: '验收条件.docx',
          mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          size: 512,
          digest: 'original-contract',
        };
      if (name === 'model_material_excerpt') {
        if (args.caseId !== 'case-fixture' || args.id !== 'file-a') throw Error('材料不在本案');
        return { kind: 'text', text: '虚构材料摘录', truncated: false };
      }
      if (name === 'model_disconnect') {
        mainStatus = 'closed';
        calls.push({ name });
        return;
      }
      if (name === 'model_reset') return;
      if (
        name === 'model_send' &&
        (args.request as { provider: string }).provider === 'zhihe-main'
      ) {
        const request = args.request as Record<string, unknown>;
        calls.push({ name, args: request });
        (args.onText as { onmessage: (e: unknown) => void }).onmessage({ type: 'ready' });
        if (mainStatus !== 'ready') throw { code: 'model_login_required' };
        if (Reflect.get(window, 'slowWebsiteReply')) await new Promise((r) => setTimeout(r, 700));
        if (Reflect.get(window, 'rejectUpload')) throw { code: 'main_chat_upload' };
        (args.onText as { onmessage: (e: unknown) => void }).onmessage({
          type: 'submitted',
          text: 'fixture-main',
        });
        if (request.goal)
          panel.goal = {
            revision: crypto.randomUUID(),
            text: String(request.goal),
            phase: 'active',
          };
        if (request.queueRevision) {
          const item = panel.messages.find((m) => m.id === request.requestId);
          if (!item || request.queueRevision !== item.revision)
            throw { code: 'agent_control_changed' };
          panel.messages = panel.messages.filter((m) => m !== item);
        }
        if (Reflect.get(window, 'controlScenario') && request.goal) {
          await new Promise<void>((done) => Reflect.set(window, 'returnTestStep', done));
          panel.messages = panel.messages.filter((m) => m.mode !== 'steer');
        }
        if (request.collectRequestId && Reflect.get(window, 'missingReceipt'))
          throw { code: 'model_reply_unavailable' };
        const offered = Reflect.get(window, 'offerChoice');
        if (offered && !request.decision)
          return {
            state: 'waiting',
            conversationId: 'fixture-main',
            answer: '',
            interaction:
              typeof offered === 'object'
                ? offered
                : {
                    id: 'test-choice',
                    options: ['按时间', '按类型'],
                    prompt: '如何整理？',
                    multiple: false,
                  },
          };
        if (request.decision && Reflect.get(window, 'choiceUnready'))
          throw { code: 'model_choice_not_ready' };
        if (request.collectRequestId)
          return {
            state: 'complete',
            conversationId: 'fixture-main',
            answer: '稍后完成的原答复',
            suggestions: ['继续核对'],
          };
        if (Reflect.get(window, 'mainInterrupted')) throw { code: 'model_reply_pending' };
        const answer = String(
          Reflect.get(window, 'mainFixtureAnswer') ||
            (request.conversationId === 'fixture-main' ? '青竹' : '收到'),
        );
        const display = request.display as { question: string; refs: string[] };
        const work = Reflect.get(window, 'workProposal');
        const recall = Reflect.get(window, 'historyExcerpts');
        const plan = Reflect.get(window, 'workPlan');
        const local = Reflect.get(window, 'localCollection');
        const steps = local
          ? [{ label: '整理可复用资料', detail: '已核对文件', source: null, resource: local }]
          : plan
            ? [{ label: '更新会话办理计划', detail: '检查计划', source: null, plan }]
            : recall
              ? [
                  {
                    label: '搜索本案历史问答',
                    detail: '已同意提供 · 1 段',
                    source: null,
                    history: recall,
                  },
                ]
              : work
                ? [{ label: '拟建', detail: '请核对', source: null, work }]
                : undefined;
        savedTurns.push({
          ...display,
          answer,
          state: 'complete',
          requestId: String(request.requestId),
          steps,
        });
        if (topicFixture) sessionStorage.setItem('sample.site', JSON.stringify(savedTurns));
        const docs =
          Reflect.get(window, 'fixtureDelivery') && savedTurns.length === 1
            ? ['验收条件.docx']
            : [];
        return {
          state: 'complete',
          conversationId: 'fixture-main',
          answer,
          documents: docs,
          steps,
        };
      }
      if (name === 'research_status') return { installed: true, configured: true };
      if (name === 'research_models') return ['synthetic-chat', 'fixture-review'];
      if (name === 'model_choices' && args.provider === 'chatgpt' && effortFixture)
        return ['gpt-6.3-astra', 'gpt-6-sol'].map((id) => ({
          id,
          name: id,
          connection: planConnection(id),
        }));
      if (name === 'model_choices')
        return ['synthetic-chat', 'fixture-review'].map((id) => ({
          id,
          name: id,
          connection: id === 'synthetic-chat' ? 'fixture-connection' : 'fixture-review-connection',
        }));
      if (name === 'research_model_save') {
        calls.push({ name, args });
        return;
      }
      if (name === 'research_thread') return null;
      if (name === 'research_model_profile')
        return args.provider === 'deepseek'
          ? {
              model: 'synthetic-chat',
              endpoint: 'https://example.invalid/v1/',
              connection: 'fixture-connection',
            }
          : null;
      if (name === 'research_draft_files') {
        if (args.caseId !== 'case-fixture' || (args.ids as string[]).some((id) => id !== 'file-a'))
          throw Error('材料不在本案');
        return (args.ids as string[]).map((id) => ({
          id,
          name: '验收条件.docx',
          mime: 'text/plain',
          size: 18,
          digest: 'synthetic-digest',
          sample: '虚构材料摘录',
        }));
      }
      if (name === 'personal_wechat') {
        const action = args.request as {
          action: string;
          id?: string;
          binding?: string;
          session?: string;
        };
        if (action.action === 'status')
          return {
            paired: true,
            binding: 'fixture-binding',
            active: true,
            enabled: false,
            receipts: [],
          };
        if (action.action === 'reject_draft') return (draftState = 'canceled');
        if (action.action === 'message_status') return draftState;
        if (
          action.action === 'send_draft' &&
          action.id === 'fixture-draft' &&
          action.binding === 'fixture-binding' &&
          action.session === 'fixture-api'
        ) {
          calls.push({ name, args: action });
          draftState = 'accepted';
          return draftState;
        }
        throw Error('Unexpected personal_wechat action');
      }
      if (name === 'assistant_read_permissions') {
        const cmd = args.request as { action: string; id?: string };
        calls.push({ name, args });
        if (cmd.action === 'revoke' && cmd.id === 'lease-test')
          Reflect.set(window, 'temporaryRead', false);
        return Reflect.get(window, 'temporaryRead')
          ? [
              {
                id: 'lease-test',
                operation: '查看当事人及立场',
                target: '本案当事人姓名和立场',
                title: '待办核对',
                model: 'gpt-6.3-astra',
                provider: 'ChatGPT',
                session: 'saved-chat',
                expires: Date.now() + 1_800_000,
              },
            ]
          : [];
      }
      if (name === 'pick_skill_file' || name === 'export_skill_file') {
        calls.push({ name, args });
        return name === 'pick_skill_file' ? (Reflect.get(window, 'skillFile') ?? null) : true;
      }
      if (name === 'assistant_skill_index') {
        calls.push({ name, args });
        return skills
          .slice(0, 1)
          .filter((v) => v.enabled)
          .map(({ id, revision, version, personal, draft }) => ({
            id,
            revision,
            version,
            personal,
            manualOnly: draft.manualOnly,
            name: draft.name,
            description: draft.description,
          }));
      }
      if (name === 'assistant_resources' && Reflect.get(window, 'localCollection')) {
        const request = args.request as { action: string; keys?: string[] };
        calls.push({ name, args });
        if (request.action === 'collections') return { kind: 'collections', rows: [] };
        if (request.action === 'list')
          return {
            kind: 'list',
            duplicates: 1,
            incomplete: false,
            skipped: 0,
            rows: [
              {
                name: '常用文书/法律意见书空白模板.docx',
                category: '疑似底本',
                key: '1',
                available: true,
                recommended: true,
              },
              {
                name: '民事代理/一审/代理词.docx',
                category: '含待填字段',
                key: '2',
                available: true,
                recommended: true,
              },
              {
                name: '项目组/汇报.wps',
                category: '待转换',
                key: '3',
                available: true,
                recommended: false,
              },
            ],
          };
        if (request.action === 'save')
          return {
            kind: 'saved',
            count: request.keys?.length,
            added: request.keys?.length,
            base: { id: 'local', revision: 'rev' },
            personal: false,
          };
        if (request.action === 'browse')
          return {
            kind: 'library',
            rows: [
              {
                key: '1',
                name: '常用模板.docx',
                category: '疑似底本',
                origin: '本机',
                enabled: true,
                creatable: true,
              },
            ],
          };
      }
      if (name === 'assistant_skills') {
        const req = args.request as SkillRequest;
        calls.push({ name, args });
        if (req.action === 'save') {
          skills = [
            {
              draft: req.draft,
              source: req.source,
              id: 'skill-a',
              revision: 'revision-' + (skills.length + 1),
              digest: '0123456789abcde',
              version: skills.length + 1,
              personal: req.personal,
              enabled: req.enabled,
            },
            ...skills,
          ];
        } else if (req.action === 'versions') return skills;
        else if (req.action === 'activate')
          skills[0] = { ...skills[0], enabled: req.enabled, revision: skills[0].revision + 'x' };
        else if (req.action === 'delete') skills = [];
        return skills.slice(0, 1);
      }
      if (name === 'model_stop') {
        stops.get(String(args.requestId))?.();
        return true;
      }
      if (name === 'model_send') {
        const { onText } = args;
        const { requestId, ...payload } = args.request as Record<string, unknown>;
        const channel = onText as { onmessage: (v: unknown) => void };
        const id = String(requestId);
        calls.push({ name, args: payload });
        channel.onmessage({ type: 'ready' });
        if (Reflect.get(window, 'mixedReviewScenario')) {
          return {
            state: 'complete',
            answer: '请核对原件与替换文字。',
            conversationId: 'fixture-api',
            steps: [
              {
                label: '原件修改建议',
                detail: '验收条件.docx',
                source: null,
                edit: {
                  material: 'file-a',
                  digest: 'current',
                  mixed: [1],
                  changes: [
                    { before: '约定日期为三月', after: '约定日期为四月' },
                    { before: '收到货款', after: '核对金额和凭证' },
                  ],
                },
              },
            ],
          };
        }
        if (Reflect.get(window, 'skillScenario') && payload.skill) {
          return {
            state: 'complete',
            answer: '第二段',
            conversationId: 'fixture-api',
            steps: [
              {
                label: '加载技能',
                detail: '逐项核对 · 第 2 版',
                source: null,
                skillUse: { base: payload.skill, version: 2, via: 'selected' },
              },
            ],
          };
        }
        if (Reflect.get(window, 'skillScenario') && !payload.skill) {
          return {
            state: 'complete',
            answer: '请审阅技能草案',
            steps: [
              {
                skill: {
                  name: '逐项核对',
                  description: '核对两个来源的数字',
                  inputs: '两个来源',
                  instructions: '逐项比对内容再列出不同',
                  outcome: '提供出处',
                  dependencies: [],
                },
                label: '起草技能',
                detail: '草案',
                source: null,
              },
            ],
            conversationId: 'fixture-api',
          };
        }
        if ((payload.decision as { selected: number[] } | undefined)?.selected[0] === 2)
          Reflect.set(window, 'temporaryRead', true);
        const selection = payload.decision as { id: string; selected: number[] } | undefined;
        if (Reflect.get(window, 'stagedScenario') && selection?.id !== 'choose-sources') {
          const large = Reflect.get(window, 'stagedScenario') === 'large';
          const preview =
            selection?.id === 'find-sources'
              ? large
                ? Array.from({ length: 128 }, (_, i) =>
                    i < 50
                      ? 'R' + String(i + 1).padStart(12, '0') + ' · 资料/回执' + (i + 1) + '.docx'
                      : '现场' + (i + 1) + '.jpg · 仅名称',
                  )
                : ['R1 · 条款模板.docx', 'R2 · 隐私记录.docx', 'R3 · 客户提供的版本.docx']
              : undefined;
          return {
            state: 'waiting',
            answer: '',
            conversationId: legacyChat ? 'saved-chat' : 'fixture-api',
            interaction: {
              id: preview ? 'choose-sources' : 'find-sources',
              prompt: '本机检索',
              multiple: !!preview,
              options: preview ? ['不提供', ...preview] : ['仅允许这一次', '拒绝'],
              permission: {
                provider: 'ChatGPT',
                model: 'gpt-6.3-astra',
                version: 1,
                capability: 'source.directory',
                disclosure: preview ? 'names' : undefined,
                operation: '检索本机目录',
                target: '检索词「合同」',
                purpose: '先在本机预览，勾选后才会交给模型。',
                preview,
                selectedReads: !!preview && large,
                nameSelection:
                  preview && large
                    ? {
                        maxItems: 32,
                        maxBytes: 10000,
                        readable: Array.from({ length: 50 }, (_, i) => i + 1),
                        photos: Array.from({ length: 78 }, (_, i) => i + 51),
                      }
                    : undefined,
                summary: preview ? '列出 ' + preview.length + ' 项，未读取正文' : undefined,
              },
            },
          };
        }
        if (Reflect.get(window, 'permissionScenario') && !payload.decision) {
          return {
            state: 'waiting',
            conversationId: legacyChat ? 'saved-chat' : 'fixture-api',
            answer: '',
            interaction: {
              permission: {
                operation: '查看当事人及立场',
                target: '本案当事人姓名和立场',
                provider: 'ChatGPT',
                capability: 'case.parties',
                model: 'gpt-6.3-astra',
                rememberMinutes: 30,
                version: 1,
              },
              prompt: '查看当事人及立场',
              id: 'local-approval',
              options: ['仅允许这一次', '拒绝', '本会话允许 30 分钟'],
              multiple: false,
            },
          };
        }
        if (payload.wechat === 'draft') {
          return {
            state: 'complete',
            answer: '微信消息已拟好，请核对正文后确认发送。',
            conversationId: legacyChat ? 'saved-chat' : 'fixture-api',
            steps: [
              {
                label: '准备微信消息',
                detail: '本人微信',
                source: null,
                message: { id: 'fixture-draft', text: '早安，今日有一项待办。' },
              },
            ],
          };
        }
        if (Reflect.get(window, 'retryScenario')) {
          channel.onmessage({ type: 'submitted', text: legacyChat ? 'saved-chat' : 'fixture-api' });
          channel.onmessage({ type: 'running', text: legacyChat ? 'saved-chat' : 'fixture-api' });
          channel.onmessage({ type: 'retrying', text: 1 });
          await new Promise<void>((yes) => {
            stops.set(id, yes);
            Reflect.set(window, 'failConnection', yes);
          });
          stops.delete(id);
          if (Reflect.get(window, 'retryScenario') === 'break') throw Error('连接未建立');
          return { state: 'stopped', answer: '' };
        }
        channel.onmessage({ type: 'delta', text: '第一段。' });
        const mode = Reflect.get(window, 'researchStreamMode');
        if (mode === 'fail') throw Error('模拟连接中断');
        if (mode === 'hold') {
          await new Promise<void>((yes) => stops.set(id, yes));
          stops.delete(id);
          return { state: 'stopped', answer: '第一段。' };
        }
        channel.onmessage({ type: 'delta', text: '第二段。' });
        const steps = Reflect.get(window, 'longMaterial')
          ? [
              {
                label: '检索材料正文',
                detail: '验收条件.docx · 第 12201–13400 字',
                source: {
                  id: 'file-a',
                  name: '验收条件.docx',
                  version: 'a'.repeat(64),
                  quote: '验收须签字。',
                  offset: 12560,
                },
              },
            ]
          : [];
        return {
          state: 'complete',
          answer: '第一段。第二段。',
          conversationId: legacyChat ? 'saved-chat' : 'fixture-api',
          steps,
        };
      }
      if (name === 'research_tools')
        return {
          connection: 'fixture',
          tools: [
            {
              name: 'dispatch_task',
              description: '',
              inputSchema: {
                type: 'object',
                properties: { question: { type: 'string' } },
                required: ['question'],
              },
            },
          ],
        };
      if (name === 'research_call' || name === 'research_answer') {
        calls.push({ name, args });
        return '虚构研究答复，请核验。';
      }
      throw Error('Unexpected ' + name);
    },
  },
});
const fixtureCase = {
  id: 'case-fixture',
  title: withAgent ? '青榆供货案（演示）' : '不应披露的案名',
  currentProceedingId: 'flow-fixture',
  statusId: 'in_progress',
} as CaseFile;
// Most scenarios restore an existing user's explicit website selection.
if (
  !new URLSearchParams(location.search).has('newUser') &&
  !localStorage.getItem('anjian.assistant.primaryProvider')
)
  localStorage.setItem('anjian.assistant.primaryProvider', 'zhihe-main');
if (new URLSearchParams(location.search).has('embedded')) {
  // Mirror the bounded flex parent that hosts the assistant in a real case.
  Object.assign(document.getElementById('root')!.style, {
    display: 'flex',
    flexDirection: 'column',
    height: '100dvh',
  });
}
function Fixture() {
  const [alternate, setAlternate] = useState(false);
  const second = {
    ...fixtureCase,
    id: 'case-other',
    title: '另一隔离样案',
    currentProceedingId: 'flow-other',
  };
  const twoCases = new URLSearchParams(location.search).has('twoCases');
  const [calendarEvents, setCalendarEvents] = useState(emptyWorkspace.calendarEvents);
  const [tasks, setTasks] = useState(emptyWorkspace.tasks);
  const [workRecords, setRecords] = useState(emptyWorkspace.workRecords);
  const [materials, setMaterials] = useState(samples);
  const standby = new URLSearchParams(location.search).has('standby');
  const [entered, setEntered] = useState(!standby);
  const connections = useAssistantStandby(
    standby ? (alternate ? second.id : fixtureCase.id) : undefined,
    entered,
  );
  if (!entered)
    return (
      <>
        <button onClick={() => setAlternate((v) => !v)}>切换样案</button>
        <button onClick={() => setEntered(true)}>打开本案助手</button>
      </>
    );
  return (
    <SubsystemProvider>
      {twoCases && <button onClick={() => setAlternate((v) => !v)}>切换样案</button>}
      <CaseResearch
        connections={standby ? connections : undefined}
        entry={
          legacyChat
            ? { provider: 'chatgpt', connection: 'plan-connection', sessionId: 'saved-chat' }
            : undefined
        }
        embedded={new URLSearchParams(location.search).has('embedded')}
        item={
          new URLSearchParams(location.search).has('general')
            ? undefined
            : alternate
              ? second
              : fixtureCase
        }
        data={{
          ...emptyWorkspace,
          cases: [
            fixtureCase,
            ...(twoCases ? [second] : []),
            { ...fixtureCase, id: 'case-deleted', title: '回收站案件', deletedAt: 'yesterday' },
          ],
          caseParties: twoCases
            ? [
                {
                  id: 'a1',
                  caseId: fixtureCase.id,
                  name: '模拟委托单位',
                  side: 'client',
                  serviceType: '代理',
                  contactId: null,
                },
                {
                  id: 'b1',
                  caseId: second.id,
                  name: '乙案专属当事人',
                  side: 'opponent',
                  serviceType: '',
                  contactId: null,
                },
              ]
            : [],
          proceedingPartyRoles: twoCases
            ? [{ partyId: 'a1', proceedingId: 'flow-fixture', role: '被告' }]
            : [],
          caseDetails: twoCases
            ? [
                {
                  caseId: fixtureCase.id,
                  notes: '仅本案可见的核对说明',
                } as (typeof emptyWorkspace.caseDetails)[number],
                {
                  caseId: second.id,
                  notes: '另一份案件摘要',
                } as (typeof emptyWorkspace.caseDetails)[number],
              ]
            : [],
          proceedings: [
            {
              id: 'flow-fixture',
              caseId: fixtureCase.id,
              name: '一审',
              stage: '立案',
              caseNumber: '示例案128',
              court: '示例法院',
              judge: '示例承办法官',
            } as (typeof emptyWorkspace.proceedings)[number],
          ],
          materials,
          tasks,
          workRecords,
          calendarEvents,
        }}
        save={async (name, args) => {
          calls.push({ name, args });
          if (name === 'save_chat_work') {
            const { review, turn } = args as Commands['save_chat_work']['args'];
            const original = savedTurns[turn];
            if (
              Reflect.get(window, 'failWork') ||
              !original ||
              original.requestId !== review.requestId
            )
              throw { code: 'agent_action_changed' };
            const reject = review.decision === 'reject';
            const result = reject
              ? { label: '已拒绝，未保存', id: null, body: null, due: null }
              : {
                  label: {
                    task: '已添加到本案待办',
                    record: '已存为工作记录',
                    event: '已添加到本案日程',
                  }[review.kind],
                  schedule: review.schedule,
                  id: review.kind + '-created-' + turn,
                  body: review.body,
                  due: review.due,
                };
            if (result.id) {
              const ref = { id: result.id, caseId: fixtureCase.id };
              const schedule = review.schedule;
              if (review.kind === 'event' && schedule)
                setCalendarEvents((rows) => [
                  ...rows,
                  { ...ref, ...schedule, title: review.body, notes: '' },
                ]);
              if (review.kind === 'task')
                setTasks((rows) => [
                  ...rows,
                  { ...ref, title: review.body, dueDate: review.due, completed: false },
                ]);
              if (review.kind === 'record')
                setRecords((rows) => [
                  ...rows,
                  { ...ref, body: review.body, createdAt: '2026-12-16' },
                ]);
            }
            savedTurns[turn] = {
              ...original,
              receipts: {
                ...original.receipts,
                [review.kind]: result.label,
                [review.kind + '_receipt']: JSON.stringify(result),
              },
            };
            return result as never;
          }
          if (name === 'save_word_document') {
            const data = args as { expected: string; content: string };
            if (data.expected !== Reflect.get(window, 'wordSnapshot').digest)
              throw { code: 'word_comment_changed' };
            Reflect.set(window, 'wordSnapshot', { content: data.content, digest: 'edited' });
            return 'edited' as never;
          }
          if (name === 'rename_material' || name === 'trash_item') {
            const { id, name: next } = args as { id: string; name?: string };
            setMaterials((items) =>
              items.map((m) =>
                m.id !== id
                  ? m
                  : name === 'rename_material'
                    ? { ...m, name: next! }
                    : { ...m, deletedAt: '2026-12-13' },
              ),
            );
          }
          if (name === 'archive_chat_document') {
            await new Promise<void>((resolve, reject) =>
              Reflect.set(window, 'finishDelivery', (ok: boolean) =>
                ok ? resolve() : reject({ code: 'model_document_download' }),
              ),
            );
            return 'file-a' as never;
          }
          return undefined as never;
        }}
      />
    </SubsystemProvider>
  );
}
createRoot(document.getElementById('root')!).render(<Fixture />);
