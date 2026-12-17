import { useEffect, useId, useRef, useState } from 'react';
import {
  ArrowUp,
  ListChecks,
  AtSign,
  Blocks,
  BookOpenText,
  Check,
  FileText,
  LoaderCircle,
  Paperclip,
  Plus,
  Sparkles,
  BookOpen,
  Square,
  X,
} from 'lucide-react';
import type { ComponentEntry } from '../../services/localPanels';
import type { Material } from '../../domain/types';
import { canCiteMaterial, materialReference, sendsOriginal } from './materialReference';
import { VoiceInput } from '../../components/VoiceTextArea';
import { errorMessage } from '../../services/errors';
import {
  modelChat,
  runCaseTool,
  type CaseTool,
  type ContextBudget,
} from '../../services/modelChat';
import {
  localCommand,
  type PageCommands,
  compactCommand,
  matchCommand,
  useComposerCommands,
  type Command,
  type CommandMatch,
} from './composerCommands';
import type { SkillChoice } from '../../services/modelChat';
import ContextMeter from './ContextMeter';

import AssistantMode, { type Mode } from './AssistantMode';
import { planning, planGoal, type AssistantNavigation, type ContextPart } from './caseAssistant';

type Props = {
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  editId?: string;
  onEdit: (id?: string) => void;
  reviewId?: string;
  onReview: (id?: string) => void;
  experts: { id: string; label: string }[];
  researchProvider: string;
  researchConnected: boolean;
  onResearchProvider: (id: string) => void;
  connectResearch: (id: string) => void;
  budget?: ContextBudget;
  onNote?: (version: string) => void;
  windowTokens?: number | null;
  modelPicker: React.ReactNode;
  visible: boolean;
  caseId: string;
  cases?: AssistantNavigation['cases'];
  onEnterCase?: (id: string, question: string) => void;
  browseMaterials: boolean;
  pick?: () => void;
  locked: boolean;
  onVoiceActivity: (active: boolean) => void;
  materials: Material[];
  options: ContextPart[];
  provider: string;
  originals: readonly string[];
  service: string;
  caseAgent?: boolean;
  mode: Mode;
  changeMode: (value: Mode) => void;
  workspaceRead?: boolean;
  onMode?: () => void;
  onSettings?: () => void;
  pages: PageCommands;
  panels?: { rows: ComponentEntry[]; open: (entry: ComponentEntry, text: string) => void };
  openCompaction: () => void;
  selectSkill: (entry: SkillChoice) => boolean;
  commandScope: string | null;
  refs: ContextPart[];
  add: (part: ContextPart) => void;
  setRefs: React.Dispatch<React.SetStateAction<ContextPart[]>>;
  question: string;
  setQuestion: (text: string) => void;
  followup: boolean;
  pending: boolean;
  buffering?: boolean;
  askAside?: () => void;
  enqueue?: (mode: 'queue' | 'steer', text: string) => Promise<void>;
  stopping: boolean;
  canSend: boolean;
  send: () => void;
  stop: () => void;
  caseTitle?: string;
};
type Menu =
  | CommandMatch
  | { kind: 'mention'; start: number; end: number; filter: string }
  | { kind: 'all'; filter: string };
function matchMention(text: string, caret: number): Menu | null {
  const match = /(?:^|[^\p{L}\p{N}_@]|[\p{Script=Han}])[@＠]([^@＠\s]{0,100})$/u.exec(
    text.slice(0, caret),
  );
  return match
    ? { kind: 'mention', start: caret - match[1].length - 1, end: caret, filter: match[1] }
    : null;
}
export default function ChatComposer(p: Props) {
  const [voiceActive, setVoiceActive] = useState(false);
  useEffect(() => {
    p.onVoiceActivity(voiceActive);
    return () => p.onVoiceActivity(false);
  }, [voiceActive, p.onVoiceActivity]);
  const planOnly = p.mode === 'plan' || planning(p.question);
  const [credentialHint, setCredentialHint] = useState<{ input: string; masked: string }>();
  const masked = credentialHint?.input === p.question ? credentialHint.masked : undefined;
  useEffect(() => {
    let active = true;
    setCredentialHint(undefined);
    const input = p.question;
    if (!input.trim()) return;
    const timer = window.setTimeout(() => {
      void modelChat
        .maskCredentials(input)
        .then((value) => {
          if (active && typeof value === 'string' && value !== input)
            setCredentialHint({ input, masked: value });
        })
        .catch(() => {
          /* The application layer also checks every send. */
        });
    }, 150);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [p.question]);
  const general = !p.caseTitle && !!p.onEnterCase;
  const initialMenu =
    p.browseMaterials && p.caseTitle ? { kind: 'all' as const, filter: '' } : null;
  const [menu, setMenu] = useState<Menu | null>(initialMenu),
    [active, setActive] = useState(0),
    [reading, setReading] = useState(false);
  const [preview, setPreview] = useState(''),
    [issue, setIssue] = useState('');
  const area = p.inputRef,
    scope = useRef<HTMLDivElement>(null),
    seq = useRef(0),
    list = useId();
  const commandMenu = menu?.kind === 'command' ? menu : undefined;
  const { commands, loading, error } = useComposerCommands(
    p.caseId,
    p.commandScope,
    commandMenu?.filter,
    p.pages,
    p.panels?.rows,
  );
  const shortcut = localCommand(p.question);
  const part = p.refs.find((r) => r.key === preview);
  type Choice = {
    key: string;
    label: string;
    description: string;
    command?: Command;
    material?: Material;
    info?: ContextPart;
    caseId?: string;
    tool?: CaseTool;
  };
  const entries: Choice[] = general
    ? (p.cases ?? []).map((c) => ({
        key: 'case:' + c.id,
        caseId: c.id,
        label: c.title,
        description: c.detail || '案件',
      }))
    : [
        ...(menu?.kind === 'all'
          ? [
              {
                key: 'tool:materialIndex',
                label: '案卷材料目录',
                description: '读取本案文件清单',
                tool: 'materialIndex' as const,
              },
              {
                key: 'tool:timeline',
                label: '案件时间线',
                description: '读取本案时间节点',
                tool: 'timeline' as const,
              },
            ]
          : []),
        ...p.materials.map((material) => ({
          key: 'file:' + material.id,
          label: material.name,
          material,
          description: sendsOriginal(material.name, p.originals) ? '可传原件' : '本机读取',
        })),
        ...(menu?.kind === 'all' ? p.options : []).map((info) => ({
          key: info.key,
          label: info.label,
          info,
          description: '案件信息',
        })),
      ];
  const needle = (menu?.filter ?? '').trim().toLocaleLowerCase();
  const choices: Choice[] = commandMenu
    ? commands.map((command) => ({ ...command, command }))
    : entries.filter(
        (c) =>
          c.label.toLocaleLowerCase().includes(needle) ||
          (!!c.caseId && c.description.toLocaleLowerCase().includes(needle)),
      );
  // Keep keyboard navigation visible without moving the conversation behind it.
  useEffect(() => {
    if (!menu || !choices.length) return;
    const row = document.getElementById(list + '-' + active);
    const box = row?.closest<HTMLElement>('.ca-picker');
    if (!row || !box) return;
    const view = box.getBoundingClientRect();
    const bounds = row.getBoundingClientRect();
    if (bounds.bottom > view.bottom) box.scrollTop += bounds.bottom - view.bottom;
    if (bounds.top < view.top) box.scrollTop -= view.top - bounds.top;
  }, [active, menu, list, choices.length]);
  const usable = (c: Choice) => !c.material || canCiteMaterial(c.label, p.originals);
  function close() {
    seq.current++;
    setReading(false);
    setMenu(null);
    setPreview('');
  }
  useEffect(
    () => () => {
      seq.current++;
    },
    [p.caseId],
  );
  useEffect(() => {
    if (p.pending) {
      seq.current++;
      setReading(false);
      setMenu(null);
      setPreview('');
      setIssue('');
    }
  }, [p.pending]);
  useEffect(() => {
    if (!p.visible || (!menu && !preview)) return;
    const click = (e: PointerEvent) => {
      if (scope.current && !scope.current.contains(e.target as Node)) close();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close();
        area.current?.focus();
      }
    };
    document.addEventListener('pointerdown', click);
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('pointerdown', click);
      document.removeEventListener('keydown', key, true);
    };
  }, [!!menu, !!preview, p.visible]);
  function match(text: string, caret: number) {
    if (p.pending || planning(text)) return null;
    return matchCommand(text, caret) ?? (p.caseTitle || general ? matchMention(text, caret) : null);
  }
  function update(text: string, caret: number) {
    if (!p.pending && planning(text)) {
      p.changeMode('plan');
      text = planGoal(text);
      caret = 0;
    }
    p.setQuestion(text);
    setIssue('');
    setPreview('');
    setActive(0);
    setMenu(match(text, caret));
  }
  function remove(key: string) {
    if (p.editId && key === 'file:' + p.editId) p.onEdit(undefined);
    if (p.reviewId && key === 'file:' + p.reviewId) p.onReview(undefined);
    p.setRefs((rs) => rs.filter((r) => r.key !== key));
    setPreview('');
  }
  function openPage(page: keyof PageCommands, rest: string) {
    const open = p.pages[page];
    if (!open) {
      setIssue('此处不能打开该功能，请检查案件、会话与设备支持。');
      return;
    }
    if (p.pending || voiceActive || reading || p.locked) return;
    close();
    setIssue('');
    p.setQuestion(rest);
    open();
  }
  function submit() {
    if (shortcut) openPage(shortcut.page, shortcut.rest);
    else p.send();
  }
  async function choose(c: (typeof choices)[number]) {
    if (reading || voiceActive || p.locked || p.pending || !usable(c)) return;
    if (commandMenu && c.command) {
      const command = c.command;
      const rest = p.question.slice(commandMenu.end).trimStart();
      if (command.action === 'panel') {
        close();
        p.setQuestion(rest);
        p.panels?.open(command.entry, rest);
        return;
      }
      if (command.action === 'open') return openPage(command.page, rest);
      if (command.action === 'skill' && !p.selectSkill(command.entry)) return;
      close();
      if (command.action === 'plan') p.changeMode('plan');
      p.setQuestion(command.action === 'goal' ? '/goal ' + rest : rest);
      if (command.action === 'compact') p.openCompaction();
      else requestAnimationFrame(() => area.current?.focus());
      return;
    }
    if (c.caseId) {
      const text =
        menu?.kind === 'mention'
          ? p.question.slice(0, menu.start) + p.question.slice(menu.end)
          : p.question;
      p.onEnterCase?.(c.caseId, text);
      return;
    }
    const ticket = ++seq.current;
    setReading(true);
    setIssue('');
    try {
      const existing = p.refs.find((r) => r.key === c.key);
      const result = c.tool && !existing ? await runCaseTool(p.caseId, c.tool) : undefined;
      const next =
        existing ??
        c.info ??
        (result
          ? { key: c.key, label: result.label, text: result.text, truncated: result.truncated }
          : undefined) ??
        (c.material ? await materialReference(p.caseId, c.material, p.provider) : null);
      if (ticket !== seq.current || !next) return;
      p.add(next);
      const showPreview = !!(c.info || c.tool || (!next.file && c.material));
      let caret: number | undefined;
      if (menu?.kind === 'mention') {
        const text = p.question.slice(0, menu.start) + p.question.slice(menu.end);
        p.setQuestion(text);
        caret = menu.start;
      }
      setMenu(null);
      setPreview(showPreview ? c.key : '');
      if (!showPreview) {
        requestAnimationFrame(() => {
          area.current?.focus();
          if (caret !== undefined) area.current?.setSelectionRange(caret, caret);
        });
      }
    } catch (e) {
      if (ticket === seq.current) setIssue(errorMessage(e));
    } finally {
      if (ticket === seq.current) setReading(false);
    }
  }
  return (
    <div className="ca-composer" ref={scope}>
      {menu && (
        <div className="ca-picker">
          {menu.kind === 'all' ? (
            <input
              type="search"
              autoFocus
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  setActive((i) =>
                    choices.length
                      ? (i + (e.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length
                      : 0,
                  );
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  if (choices[active]) void choose(choices[active]);
                }
              }}
              aria-label={general ? '搜索可引用的案件' : '搜索本案资料'}
              placeholder={general ? '搜索案件名称或案号…' : '搜索文件或案件信息…'}
              value={menu.filter}
              onChange={(e) => {
                setMenu({ kind: 'all', filter: e.target.value });
                setActive(0);
              }}
            />
          ) : commandMenu ? (
            <div className="ca-picker-title">
              <Sparkles size={14} /> 技能与命令<span>选择不会发送</span>
            </div>
          ) : (
            <div className="ca-picker-title">
              <AtSign size={14} /> {general ? '进入案件并引用材料' : '本案文件'}
            </div>
          )}
          {menu.kind === 'all' && !menu.filter && (
            <button
              type="button"
              className="ca-local-pick"
              onClick={() => {
                close();
                p.changeMode('plan');
                requestAnimationFrame(() => area.current?.focus());
              }}
            >
              <ListChecks size={15} />
              仅拟计划
            </button>
          )}
          {menu.kind === 'all' && !menu.filter && (
            <button
              type="button"
              className="ca-local-pick"
              onClick={() => {
                close();
                p.pages.skills?.();
              }}
            >
              <Sparkles size={15} /> 选用或管理技能
            </button>
          )}
          {menu.kind === 'all' && p.pick && (
            <button
              type="button"
              className="ca-local-pick"
              onClick={() => {
                close();
                p.pick?.();
              }}
            >
              <Paperclip size={15} />
              从设备归档并引用
            </button>
          )}
          {loading && <p role="status">正在读取技能目录…</p>}
          {error && <p role="alert">{error}</p>}
          <div
            role="listbox"
            aria-label={commandMenu ? '技能与命令' : general ? '可引用的案件' : '本案资料'}
            id={list}
          >
            {choices.map((c, i) => (
              <button
                type="button"
                key={c.key}
                id={list + '-' + i}
                role="option"
                aria-selected={i === active}
                disabled={reading || !!loading || !usable(c)}
                // Reflow while opening the menu must not change a keyboard selection.
                onMouseMove={(e) => {
                  if (e.movementX || e.movementY) setActive(i);
                }}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void choose(c)}
              >
                {c.command ? (
                  c.command.action === 'panel' ? (
                    <Blocks size={16} />
                  ) : c.command.action === 'skill' ? (
                    <Sparkles size={16} />
                  ) : c.command.action === 'plan' ? (
                    <ListChecks size={16} />
                  ) : (
                    <BookOpen size={16} />
                  )
                ) : c.caseId ? (
                  <BookOpenText size={16} />
                ) : (
                  <FileText size={16} />
                )}
                <span>
                  {c.label}
                  {(c.command?.action === 'panel' || c.command?.action === 'skill') && (
                    <small className="ca-method-note">
                      {c.command.action === 'panel'
                        ? c.command.entry.info.description
                        : c.command.entry.description}
                    </small>
                  )}
                </span>
                <small>{usable(c) ? c.description : '不支持此格式'}</small>
                {p.refs.some((r) => r.key === c.key) && <Check size={13} />}
              </button>
            ))}
            {!choices.length && !loading && !error && (
              <p>
                {commandMenu
                  ? '没有匹配的技能或命令。按 Esc 关闭或在技能库中启用。'
                  : general
                    ? (p.cases?.length ?? 0)
                      ? '没有找到这个案件，试试案号或其他关键词。'
                      : '还没有案件，可以先直接提问。'
                    : '没有匹配的本案资料'}
              </p>
            )}
          </div>
          {reading && <small role="status">正在读取材料…</small>}
        </div>
      )}
      {part && (
        <div className="ca-picker ca-preview">
          <div>
            <strong>{part.label}</strong>
            <button
              type="button"
              aria-label="收起引用预览"
              onClick={() => {
                setPreview('');
                area.current?.focus();
              }}
            >
              <X size={15} />
            </button>
          </div>
          {part.skill ? (
            <p>
              {part.text}。发送时会核对当前版本，并将该版操作说明交给{p.service}
              。如需调整，请打开技能库。
            </p>
          ) : part.local ? (
            <p>
              本机查阅 · {part.pages ? `${part.pages} 页 · 文字层 ` : ''}
              {part.characters?.toLocaleString('zh-CN')} 字。
              {part.pages
                ? part.missing
                  ? `其中 ${part.missing} 页没有可读文字，图片和印章请核对原页。`
                  : '图片和印章请核对原页。'
                : ''}
              发送时仅提供文件名和大小。
              {p.caseAgent
                ? '已允许查卷，模型可按需查找并读取片段。'
                : '查找或读取正文前，会向你申请授权。'}
            </p>
          ) : part.file ? (
            p.editId === part.key.slice(5) || p.reviewId === part.key.slice(5) ? (
              <p>在本机读取 Word，只把审阅所需的正文交给模型。</p>
            ) : (
              <p>
                原文件 · {Math.ceil(part.file.size / 1024)} KB · 随本条消息上传至{p.service}
              </p>
            )
          ) : (
            <>
              <small>
                {part.truncated ? '开头 3000 字，可编辑后发送' : '可编辑本轮发送的摘录'}
              </small>
              <textarea
                autoFocus
                aria-label={part.label + '发送预览'}
                value={part.text}
                onChange={(e) =>
                  p.setRefs((rs) =>
                    rs.map((r) => (r.key === part.key ? { ...r, text: e.target.value } : r)),
                  )
                }
              />
            </>
          )}
        </div>
      )}
      {issue && (
        <p role="alert" className="ca-error">
          {issue}
        </p>
      )}
      {!!p.refs.length && (
        <div className="ca-chips">
          {p.refs.map((r) => (
            <div className="ca-chip" key={r.key}>
              <button
                type="button"
                title="查看本轮引用"
                aria-label={'预览' + r.label}
                onClick={() => {
                  setMenu(null);
                  setPreview(r.key);
                }}
              >
                {r.skill ? <Sparkles size={15} /> : <FileText size={15} />}
                <span>{r.label}</span>
                <small>
                  {r.key === 'file:' + p.editId || r.key === 'file:' + p.reviewId
                    ? '本地原件'
                    : r.skill
                      ? '技能'
                      : r.local
                        ? r.pages
                          ? `本机查阅 · ${r.pages} 页${r.missing ? ` · ${r.missing} 页无文字` : ''}`
                          : '本机查阅'
                        : r.file
                          ? '原文件'
                          : '摘录'}
                </small>
              </button>
              {r.key.startsWith('file:') && /\.docx$/i.test(r.label) && (
                <button
                  type="button"
                  className="ca-review-mode"
                  aria-label={'批注原件：' + r.label}
                  aria-pressed={p.reviewId === r.key.slice(5)}
                  onClick={() =>
                    p.onReview(p.reviewId === r.key.slice(5) ? undefined : r.key.slice(5))
                  }
                >
                  批注原件
                </button>
              )}
              {r.key.startsWith('file:') && /\.docx$/i.test(r.label) && (
                <button
                  type="button"
                  className="ca-review-mode"
                  aria-label={'修改原件：' + r.label}
                  aria-pressed={p.editId === r.key.slice(5)}
                  onClick={() => p.onEdit(p.editId === r.key.slice(5) ? undefined : r.key.slice(5))}
                >
                  修改原件
                </button>
              )}
              <button type="button" aria-label={'移除' + r.label} onClick={() => remove(r.key)}>
                <X size={13} />
              </button>
            </div>
          ))}
        </div>
      )}
      {planOnly && (
        <div className="ca-planning-mode" role="status">
          <ListChecks size={15} />
          <span>
            {p.refs.length || p.researchProvider
              ? '请先移除引用并关闭专项研究'
              : '只列步骤，不读取文件或执行操作'}
          </span>
          <button
            type="button"
            disabled={p.pending || p.locked}
            onClick={() => {
              p.changeMode('ask');
              p.setQuestion(planGoal(p.question));
              area.current?.focus();
            }}
            aria-label="退出仅拟计划"
          >
            <X size={14} />
          </button>
        </div>
      )}
      <textarea
        ref={area}
        aria-label={p.followup ? '继续追问' : '普通对话问题'}
        aria-controls={menu ? list : undefined}
        aria-activedescendant={menu && choices[active] ? list + '-' + active : undefined}
        aria-autocomplete="list"
        rows={2}
        disabled={p.locked || reading}
        value={p.question}
        placeholder={
          p.pending
            ? '输入补充，或按 Enter 排到下一轮…'
            : p.caseTitle
              ? '问案件助手，@ 引用材料，/ 选技能…'
              : general
                ? '提问，@ 查找案件，/ 选技能…'
                : '提问，或输入 / 选技能…'
        }
        onChange={(e) => update(e.target.value, e.target.selectionStart)}
        onClick={(e) => {
          setActive(0);
          setMenu(match(p.question, e.currentTarget.selectionStart));
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (commandMenu && e.key === 'Tab' && !e.shiftKey && choices[active] && !loading) {
            e.preventDefault();
            void choose(choices[active]);
            return;
          }
          if (menu && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            setActive((i) =>
              choices.length
                ? (i + (e.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length
                : 0,
            );
            return;
          }
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            if (masked !== undefined) return;
            if (shortcut && (p.pending || !menu || !choices.length || !!loading)) {
              if (p.pending) setIssue('请等待当前请求结束，再打开' + shortcut.label + '。');
              else submit();
              return;
            }
            if (compactCommand.test(p.question)) {
              close();
              if (p.pending) setIssue('当前任务结束后可以压缩会话。');
              else if (!voiceActive) p.send();
              return;
            }
            if (p.pending) {
              if (p.enqueue && !p.buffering && p.question.trim())
                void p.enqueue(e.ctrlKey || e.metaKey ? 'steer' : 'queue', p.question);
              return;
            }
            if (menu) {
              if (!loading && choices[active]) void choose(choices[active]);
            } else if (p.canSend && !voiceActive) submit();
          }
        }}
      />
      {masked !== undefined && (
        <div className="ca-credential-warning" role="alert">
          <span>检测到疑似凭据，已暂停发送。</span>
          <button
            type="button"
            onClick={() => {
              update(masked, masked.length);
              area.current?.focus();
            }}
          >
            遮挡后核对
          </button>
        </div>
      )}
      {p.pending && (shortcut || compactCommand.test(p.question)) && (
        <small role="status">
          当前任务结束后可以{shortcut ? '打开' + shortcut.label : '压缩会话'}。
        </small>
      )}
      {masked === undefined &&
        p.pending &&
        !shortcut &&
        !compactCommand.test(p.question) &&
        !!p.question.trim() && (
          <div className="ca-buffer-actions">
            <button
              disabled={!p.enqueue || p.buffering}
              type="button"
              title="在下一步前加入当前任务 · Ctrl+Enter"
              onClick={() => void p.enqueue?.('steer', p.question)}
            >
              补充当前任务
            </button>
            {p.askAside && (
              <button
                type="button"
                disabled={p.buffering || !p.enqueue}
                title="同时问另一个问题，主任务继续"
                onClick={p.askAside}
              >
                单独问
              </button>
            )}
            <button
              disabled={!p.enqueue || p.buffering}
              type="button"
              title="当前任务完成后发送 · Enter"
              onClick={() => void p.enqueue?.('queue', p.question)}
            >
              排到下一轮
            </button>
          </div>
        )}
      <div className="ca-composer-bar">
        <div className="ca-source-tools">
          {!planOnly && (p.caseTitle || general) && (
            <button
              type="button"
              className="ca-context-trigger"
              aria-label={general ? '引用案件文件' : '引用本案信息'}
              title={general ? '查找案件以引用材料（@）' : '添加本案文件或信息（@）'}
              disabled={p.pending || p.locked || reading || voiceActive}
              aria-expanded={!!menu}
              onClick={() => {
                setPreview('');
                setIssue('');
                setActive(0);
                setMenu(menu ? null : { kind: 'all', filter: '' });
              }}
            >
              <Plus size={19} />
            </button>
          )}
          <AssistantMode
            mode={planOnly ? 'plan' : p.mode}
            change={p.changeMode}
            settings={p.onSettings}
            inCase={!!p.caseTitle}
            disabled={p.pending || p.locked || reading || voiceActive}
          />
          {!planOnly && p.onMode && (
            <button
              type="button"
              className="ca-mode"
              aria-label={p.caseTitle ? '允许智能体查阅本案材料' : '允许智能体查阅在办案件台账'}
              aria-pressed={p.caseTitle ? p.caseAgent : p.workspaceRead}
              aria-haspopup="dialog"
              title="工具权限 · 管理临时授权，选择本轮可查阅的范围"
              disabled={p.pending || p.locked || reading || voiceActive}
              onClick={p.onMode}
            >
              <BookOpen size={15} />
              {p.mode === 'ask' && (p.caseAgent || p.workspaceRead) && <span>本轮已允许</span>}
            </button>
          )}
          {(!planOnly || !!p.researchProvider) && p.caseTitle && p.experts.length > 0 && (
            <div className="ca-research-tools">
              {p.experts.map((expert) => (
                <label
                  key={expert.id}
                  title={`本轮由案笺委托${expert.label}研究，结果交回当前主模型`}
                >
                  <input
                    type="checkbox"
                    aria-label={p.experts.length === 1 ? '先检索类案' : `委托${expert.label}研究`}
                    checked={p.researchProvider === expert.id}
                    disabled={p.pending || p.locked}
                    onChange={(e) => p.onResearchProvider(e.target.checked ? expert.id : '')}
                  />
                  <Sparkles size={14} aria-hidden="true" />
                  <span>{expert.label}研究</span>
                </label>
              ))}

              {p.researchProvider && !p.researchConnected && (
                <button
                  type="button"
                  disabled={p.pending || p.locked}
                  onClick={() => p.connectResearch(p.researchProvider)}
                >
                  连接研究服务
                </button>
              )}
            </div>
          )}{' '}
        </div>
        <div className="ca-send-tools">
          <ContextMeter
            hasDraft={!!p.question.trim() || p.refs.length > 0}
            budget={p.budget}
            onNote={p.onNote}
            windowTokens={p.windowTokens}
            pending={p.pending}
          />
          {p.modelPicker}
          <VoiceInput
            compact
            value={p.question}
            onValueChange={p.setQuestion}
            onVoiceActivity={setVoiceActive}
            disabled={p.pending || p.locked || reading}
          />
          <button
            className="ca-send"
            type="button"
            aria-label={
              p.pending ? '停止接收' : shortcut ? '打开' + shortcut.label : '发送给' + p.service
            }
            title={p.pending ? '停止接收' : shortcut ? '打开' + shortcut.label : '发送'}
            disabled={
              p.pending
                ? p.stopping
                : masked !== undefined || !p.canSend || reading || voiceActive || !!menu
            }
            onClick={p.pending ? p.stop : submit}
          >
            {p.pending ? (
              <Square size={13} fill="currentColor" strokeWidth={1.5} />
            ) : reading ? (
              <LoaderCircle size={16} />
            ) : shortcut ? (
              <BookOpen size={17} />
            ) : (
              <ArrowUp size={19} />
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
