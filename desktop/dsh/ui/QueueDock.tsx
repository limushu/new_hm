// ui-conversation/queue/QueueDock bound to SDK text and pinned file mentions.
import { InlineEditor } from './InlineEditor'
import { Tooltip, IconCheckOutlineRegular, IconCloseOutlineRegular, IconEditOutlineRegular } from './primitives'
import { Trash2 as IconTrashOutlineRegular, ArrowUp as IconSendOutlineRegular } from 'lucide-react'
import { useCallback, useEffect, useId, useMemo, useState } from 'react'
import { ChevronDown as IconChevronDownOutlineRegular, ChevronUp as IconChevronUpOutlineRegular, ListOrdered as IconQueueOutlineRegular } from 'lucide-react'
import { zh } from '@deepseek-ai/dsh-client-ui-conversation/src/client/locales.ts'
import css from './QueueDock.module.css'

type UserTextFacts = {trimWhitespace:boolean;collapseWhitespace:boolean}
type MessageId = string
export type QueueAction = {kind:'edit';content:[{type:'text'; text:string}]} | {kind:'remove'|'steer'}
const textOf = (text:string):string|null => text
type InboxState = {'next-turn': {id:string;source:{kind:'user';rpcId:string};content:string}[]}
export type Echo = {requestId:string;text:string;placement:'transcript'|'queued';message?:string;files?:string[]}
const extractTextContent=(text:string)=>text
const renderFactorySlot=(_:string,row:{text:string;facts:Partial<UserTextFacts>;interactive:boolean;ellipsis:boolean})=>row.text
const words:Record<string,string>=zh
const t=(key:string,fields?:Record<string,number>)=>
  (words[key]??key).replace(/\{(\w+)\}/g,(_,name)=>String(fields?.[name]??''))

const EMPTY_QUEUE = [] as const
const QUEUE_TEXT_FACTS: Readonly<Partial<UserTextFacts>> = {
  collapseWhitespace: true,
  trimWhitespace: true,
}

export function QueueDock({pendingSubmissions,running,updateQueue,appendToDraft,notify}:{
  pendingSubmissions:Echo[]
  running:boolean
  updateQueue:(id:string,action:QueueAction)=>Promise<void>
  appendToDraft:(text:string)=>boolean
  notify:(kind:'error',message:string)=>void
}) {
  const queueMutable = true
  // Map the SDK's messageId receipt onto the Web projection's rpcId.
  const inbox:InboxState={'next-turn':pendingSubmissions.flatMap(row=>row.message?[{
    id:row.message,source:{kind:'user',rpcId:row.requestId},content:row.text
  }]:[])}
  const queue = useMemo(() => {
    const rows = inbox?.['next-turn'] ?? EMPTY_QUEUE
    const inChat = new Set(pendingSubmissions.filter(item => item.placement === 'transcript').map(item => item.requestId))
    return inChat.size === 0 ? rows : rows.filter(({ source }) => (
      source.kind !== 'user' || !('rpcId' in source) || !inChat.has(source.rpcId)
    ))
  }, [inbox, pendingSubmissions])
  const pendingQueue = useMemo(() => {
    const admitted = new Set(queue.flatMap(({ source }) => (
      source.kind === 'user' && 'rpcId' in source ? [source.rpcId] : []
    )))
    return pendingSubmissions.filter(submission => (
      submission.placement === 'queued' && !admitted.has(submission.requestId)
    ))
  }, [pendingSubmissions, queue])
  const rowCount = queue.length + pendingQueue.length
  const [editing, setEditing] = useState<{ id: MessageId; text: string; original: string } | null>(null)
  const [busy, setBusy] = useState<MessageId | null>(null)
  const [collapsed, setCollapsed] = useState(true)
  const listId = useId()
  const cancelEdit = useCallback((): void => { setEditing(null) }, [])
  const changeEdit = useCallback((text: string): void => {
    setEditing(current => current === null ? null : { ...current, text })
  }, [])

  useEffect(() => {
    if (rowCount === 0 && !collapsed) setCollapsed(true)
    // A save in flight decides its own edit.
    if (editing === null || busy === editing.id || (queueMutable && queue.some(row => row.id === editing.id))) return
    // The row left the queue unsaved: the agent took it, it was steered, or another
    // Client removed it. Changed text moves to the composer instead of being dropped.
    if (queueMutable && editing.text.trim() !== '' && editing.text !== editing.original && !appendToDraft(editing.text)) {
      notify('error', t('queue.editFailed'))
    }
    setEditing(null)
  }, [appendToDraft, busy, collapsed, editing, notify, queue, queueMutable, rowCount, t])

  const applyAction = useCallback(async (
    itemId: MessageId,
    action: QueueAction,
    failure: string,
    succeeded?: () => void,
  ): Promise<void> => {
    setBusy(itemId)
    try {
      await updateQueue(itemId, action)
      // Batched with clearing busy, so a saved edit never looks unsaved once its row leaves.
      succeeded?.()
    } catch {
      notify('error', failure)
    } finally {
      setBusy(current => current === itemId ? null : current)
    }
  }, [notify, updateQueue])

  const saveEdit = useCallback(async (): Promise<void> => {
    if (editing === null || editing.text.trim() === '') return
    await applyAction(
      editing.id,
      { kind: 'edit', content: [{ type: 'text', text: editing.text }] },
      t('queue.editFailed'),
      cancelEdit,
    )
  }, [applyAction, cancelEdit, editing, t])
  // Control clicks discard the reply, so the click handler itself returns nothing.
  const commitEdit = useCallback((): void => { void saveEdit() }, [saveEdit])

  if (rowCount === 0) return null

  const interactionActive = queueMutable && (editing !== null || busy !== null)
  const expanded = !collapsed || interactionActive
  const listVisible = rowCount === 1 || expanded

  return (
    <div className={css.dock} data-queue-dock="">
      <div className={css.panel}>
        {rowCount > 1 && (
          <button
            type="button"
            className={css.header}
            aria-controls={listId}
            aria-expanded={expanded}
            disabled={interactionActive}
            onClick={() => { setCollapsed(value => !value) }}
          >
            <span className={css.lead} aria-hidden><IconQueueOutlineRegular /></span>
            <span className={css.count}>{t('queue.count', { n: rowCount })}</span>
            {!listVisible && pendingQueue.length > 0 && (
              <span className={css.status} role="status">{t('queue.sending')}</span>
            )}
            <span className={css.chevron} aria-hidden>
              {expanded ? <IconChevronDownOutlineRegular /> : <IconChevronUpOutlineRegular />}
            </span>
          </button>
        )}
        <ul id={listId} className={css.list} hidden={!listVisible}>
          {listVisible && queue.map((row) => {
            const attachments = pendingSubmissions.find(s => s.message === row.id)?.files ?? []
            const text = textOf(row.content)
            // Disabled buttons fire no hover events, so these hints stay native titles.
            const editHint = text === null ? t('queue.edit.unsupported') : undefined
            const steerHint = running ? undefined : t('queue.steer.unavailable')
            return (
              <li key={row.id} className={css.row}>
                {/* Single-item strip has no count header, so the row itself carries the queue glyph. */}
                {rowCount === 1 && <span className={css.lead} aria-hidden><IconQueueOutlineRegular /></span>}
                {editing?.id === row.id
                  ? (
                    <InlineEditor
                      value={editing.text}
                      label={t('queue.edit')}
                      onChange={changeEdit}
                      onSave={commitEdit}
                      onCancel={cancelEdit}
                    />
                  )
                  : (
                    <>
                      {attachments?.map((file,index) => <span key={index} title={file} className={css.preview}>{file}</span>)}
                      <span className={css.preview}>{renderFactorySlot('conversation.user.text', {
                        text: extractTextContent(row.content),
                        facts: QUEUE_TEXT_FACTS,
                        interactive: false, ellipsis: true,
                      })}</span>
                    </>
                  )}
                {queueMutable && <div className={css.actions}>
                  {editing?.id === row.id
                    ? (
                      <>
                        <Tooltip portal label={t('queue.save')} side="bottom" delayMs={500}>
                          <button
                            type="button"
                            className={css.action}
                            aria-label={t('queue.save')}
                            disabled={busy !== null || editing.text.trim() === ''}
                            onClick={() => { void saveEdit() }}
                          >
                            <IconCheckOutlineRegular size={14} />
                          </button>
                        </Tooltip>
                        <Tooltip portal label={t('queue.cancelEdit')} side="bottom" delayMs={500}>
                          <button
                            type="button"
                            className={css.action}
                            aria-label={t('queue.cancelEdit')}
                            disabled={busy !== null}
                            onClick={() => { setEditing(null) }}
                          >
                            <IconCloseOutlineRegular size={14} />
                          </button>
                        </Tooltip>
                      </>
                    )
                    : (
                      <>
                        <Tooltip portal label={t('queue.edit')} side="bottom" delayMs={500} disabled={text === null}>
                          <button
                            type="button"
                            className={css.action}
                            aria-label={t('queue.edit')}
                            title={editHint}
                            disabled={busy !== null || text === null}
                            onClick={() => {
                              if (text !== null) setEditing({ id: row.id, text, original: text })
                            }}
                          >
                            <IconEditOutlineRegular size={14} />
                          </button>
                        </Tooltip>
                        <Tooltip portal label={t('queue.remove')} side="bottom" delayMs={500}>
                          <button
                            type="button"
                            className={css.action}
                            aria-label={t('queue.remove')}
                            disabled={busy !== null}
                            onClick={() => {
                              void applyAction(
                                row.id,
                                { kind: 'remove' },
                                t('queue.removeFailed'),
                              )
                            }}
                          >
                            <IconTrashOutlineRegular size={14} />
                          </button>
                        </Tooltip>
                        <Tooltip portal label={t('queue.steer')} side="bottom" delayMs={500} disabled={!running}>
                          <button
                            type="button"
                            className={css.action}
                            aria-label={t('queue.steer')}
                            title={steerHint}
                            disabled={busy !== null || !running}
                            onClick={() => {
                              void applyAction(
                                row.id,
                                { kind: 'steer' },
                                t('queue.steerFailed'),
                              )
                            }}
                          >
                            <IconSendOutlineRegular />
                          </button>
                        </Tooltip>
                      </>
                    )}
                </div>}
              </li>
            )
          })}
          {listVisible && pendingQueue.map((submission) => {
            return (
              <li key={submission.requestId} className={`${css.row} ${css.pendingRow}`} data-submission-echo="">
                {rowCount === 1 && <span className={css.lead} aria-hidden><IconQueueOutlineRegular /></span>}
                {submission.files?.map((file,index) => <span key={index} title={file} className={css.preview}>{file}</span>)}
                <span className={css.preview}>{renderFactorySlot('conversation.user.text', {
                  text: submission.text,
                  facts: QUEUE_TEXT_FACTS,
                  interactive: false, ellipsis: true,
                })}</span>
                <span className={css.status} role="status">{t('queue.sending')}</span>
                {queueMutable && <div className={css.actions}>
                  <button
                    type="button"
                    className={css.action}
                    aria-label={t('queue.edit')}
                    title={t('queue.sending')}
                    disabled
                  >
                    <IconEditOutlineRegular size={14} />
                  </button>
                  <button
                    type="button"
                    className={css.action}
                    aria-label={t('queue.remove')}
                    title={t('queue.sending')}
                    disabled
                  >
                    <IconTrashOutlineRegular size={14} />
                  </button>
                  <button
                    type="button"
                    className={css.action}
                    aria-label={t('queue.steer')}
                    title={t('queue.sending')}
                    disabled
                  >
                    <IconSendOutlineRegular />
                  </button>
                </div>}
              </li>
            )
          })}
        </ul>
      </div>
    </div>
  )
}
