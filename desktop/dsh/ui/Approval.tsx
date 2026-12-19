// DSH ui-approval. SDK approval/request supplies the one-shot channel.
// Host bindings replace the Web slot contracts and document portal.
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Button, StateDot } from './primitives'
import css from './ApprovalPanel.module.css'

export const zh = {
  waiting: '等待审批',
  'detail.aria': '审批详情',
  escalation: '工具 {toolName} 请求越权执行',
  reject: '拒绝',
  allow: '允许',
  allowOnce: '允许一次',
  rememberChoice: '记住我的选择',
  rememberChoiceForApp: '记住对此应用的选择',
} satisfies Record<string, string>

/** Approval dictionary key union. */
export type ApprovalKey = keyof typeof zh


type ToolCallId = string
type Localized = { t: (key: ApprovalKey, args?: Record<string,string>)=>string }
export interface ApprovalCardInput {
  /** Identity whose change resets the pending submission. */
  requestKey: string
  /** Localized question describing the requested operation. */
  title: string
  /** Localized scope or consequence of the decision. */
  description?: string
  /** Caller-localized warning label and explanation, with paragraphs separated by blank lines (`\n\n`). */
  warning?: { label: string; title: string; detail: string }
  /** Subject metadata for human recognition; the caller admits icon URLs. Never an authorization identity. */
  subject?: { name: string; icon?: string }
  /** Optional tool-owned detail rendered through the existing child slot. */
  callId?: ToolCallId
  /** Caller-specific scope label; ordinary approvals use Allow once and rememberable approvals use Allow. */
  allowLabel?: string
  /** Whether the caller still accepts an answer. */
  canAnswer: () => boolean
  /** Grant this request with the caller's stated scope. */
  onAllow: () => Promise<void>
  /** Refuse this request. */
  onReject: () => Promise<void>
  /** Persistent choices paired with the remember checkbox; absent when the caller cannot save decisions. */
  remember?: {
    /** Grant persistently when the remember checkbox is checked. */
    onAllow: () => Promise<void>
    /** Refuse persistently when the remember checkbox is checked. */
    onReject: () => Promise<void>
  }
}

type CardProps = ApprovalCardInput & Localized & {
  renderSlot:(name:string, detail:{callId:string})=>ReactNode
}
type ApprovalComposerProps = Localized & {
  matched: {
    key:string
    callId?:string
    reason?:string
    displayReason?:Record<string,string>
    toolName:string
    answerable:boolean
    answer:(decision:'allowed-once'|'rejected')=>Promise<void>
  }
  resolveReason:(reason:Record<string,string>)=>string
  renderFactorySlot:(name:string, request:ApprovalCardInput)=>ReactNode
}

function Checkbox({label,onChange,...props}: {label:string;className:string;checked:boolean;disabled:boolean;onChange:(v:boolean)=>void}) {
  return <label className={props.className}><input type="checkbox" checked={props.checked} disabled={props.disabled} onChange={(e)=>onChange(e.target.checked)}/>{label}</label>
}

export function ApprovalPanel(props: ApprovalComposerProps) {
  const approval = props.matched
  const reason = approval.displayReason === undefined ? approval.reason : props.resolveReason(approval.displayReason)
  return props.renderFactorySlot('conversation.approval.card', {
    requestKey: approval.key,
    title: reason ?? props.t('escalation', { toolName: approval.toolName }),
    ...(approval.callId === undefined ? {} : { callId: approval.callId }),
    canAnswer: () => approval.answerable,
    onAllow: () => approval.answer('allowed-once'),
    onReject: () => approval.answer('rejected'),
  })
}

/**
 * Render one decision with caller-owned actions and an optional remember toggle.
 * @param props Request identity, copy, actions and correlated detail.
 * @returns The shared approval card, reset for each request.
 */
export function ApprovalCard(props: CardProps) {
  return <ApprovalFlow key={props.requestKey} {...props} />
}

function ApprovalFlow(props: CardProps) {
  const { requestKey, title, description, subject, allowLabel, canAnswer, onAllow, onReject, remember, t } = props
  const detail = props.callId === undefined ? null : props.renderSlot('conversation.approval.detail', { callId: props.callId })
  const [answered, setAnswered] = useState(false)
  const [remembered, setRemembered] = useState(false)
  const waiting = useRef(false)
  const active = useRef(true)
  const composing = useRef(false)
  const compositionEnded = useRef(false)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  const currentAllow = remembered && remember !== undefined ? remember.onAllow : onAllow
  const currentReject = remembered && remember !== undefined ? remember.onReject : onReject
  const answer = useCallback((send: () => Promise<void>): void => {
    if (waiting.current || !canAnswer()) return
    waiting.current = true
    setAnswered(true)
    void send().catch(() => {
      if (!active.current || !canAnswer()) return
      waiting.current = false
      setAnswered(false)
    })
  }, [canAnswer])
  const keydown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const element = event.target as Element
    if (event.defaultPrevented || !event.currentTarget.contains(document.activeElement)
      || element.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]') !== null) return
    if (event.key !== 'Enter' && event.key !== 'Escape') return
    if (event.key === 'Enter' && element.closest('button, a[href], [role="button"]') !== null) return
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
    event.preventDefault()
    event.stopPropagation()
    // oxlint-disable-next-line typescript/no-deprecated -- IME 229 covers engines without isComposing.
    if (event.repeat || composing.current || compositionEnded.current || event.nativeEvent.isComposing || event.keyCode === 229) return
    answer(event.key === 'Enter' ? currentAllow : currentReject)
  }
  const answerReject = useCallback(() => { answer(currentReject) }, [answer, currentReject])
  const answerAllow = useCallback(() => { answer(currentAllow) }, [answer, currentAllow])
  return (
    <div className={css.root} data-approval-key={requestKey} aria-busy={answered}
      onKeyDown={keydown}
      onKeyUpCapture={() => { compositionEnded.current = false }}
      onCompositionStartCapture={() => { composing.current = true }}
      onCompositionEndCapture={() => { composing.current = false; compositionEnded.current = true }}>
      <div className={[css.card, subject !== undefined && css.withSubject, remember !== undefined && css.withRemember].filter(Boolean).join(' ')}>
        <div className={css.strip}><StateDot state={answered ? 'ongoing' : 'warning'} />{t('waiting')}</div>
        <div
          className={css.body}
          data-approval-scroll=""
          tabIndex={0}
          role="group"
          aria-label={t('detail.aria')}
        >
          {subject !== undefined && <div className={css.subject}>
            {subject.icon !== undefined && <img src={subject.icon} alt="" width={40} height={40} draggable={false} />}
            <strong>{subject.name}</strong>
          </div>}
          <div className={css.heading}>
            <div className={css.headline}>{title}</div>
          </div>
          {description !== undefined && <p className={css.description}>{description}</p>}
          {detail !== null && <div className={css.command}>{detail}</div>}
        </div>
        <div className={css.actionRow}>
          {remember !== undefined && (
            <Checkbox
              className={css.remember}
              checked={remembered}
              disabled={answered}
              label={subject === undefined ? t('rememberChoice') : t('rememberChoiceForApp')}
              onChange={setRemembered}
            />
          )}
          <div className={css.actions}>
            <Button variant="outline" className={css.reject} disabled={answered} onClick={answerReject}>
              {t('reject')}
            </Button>
            <Button variant="primary" disabled={answered} onClick={answerAllow}>
              {allowLabel ?? t(remember === undefined ? 'allowOnce' : 'allow')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
