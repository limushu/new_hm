// InputBar sections from ui-conversation at the revision in NOTICE.md.
// The standard SDK accepts /commands and queues prompts. It has no Web retry RPC.
import { useLayoutEffect, useRef, type ReactNode, type MouseEvent } from 'react'
import { IconPlusOutlineMedium } from '@deepseek-ai/dsh-client-ui-primitives/src/client/icons/index.tsx'
import { observeControlRow } from '@deepseek-ai/dsh-client-ui-conversation/src/client/skeleton/control-row-layout.ts'
import { zh } from '@deepseek-ai/dsh-client-ui-conversation/src/client/locales.ts'
import { DEFAULT_BUSY_ENTER_BEHAVIOR, resolveSubmitMode } from './submission-policy'
import css from './InputBar.module.css'

const labels = { ...zh, 'input.commands':'会话工具', 'input.send':'发送', 'input.stop':'停止任务' }
const t = (key:keyof typeof labels)=>labels[key]

type Props = {
  editor: { readonly current: HTMLTextAreaElement | null }
  draft:string
  empty:boolean
  running:boolean
  sending:boolean
  uploadsPending:boolean
  disabled:boolean
  queueEnabled:boolean
  commandMenuOpen:boolean
  toggleCommandMenu:()=>void
  stopAction?:()=>void
  submit:()=>void
  modes:ReactNode
  controls:ReactNode
}

export function InputControls({editor,draft,empty,running,sending,uploadsPending,disabled,queueEnabled,commandMenuOpen,toggleCommandMenu,stopAction,submit,modes,controls}:Props) {
  const rowRef = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    const row = rowRef.current
    if (row === null) return
    return observeControlRow(row)
  }, [])
  const keepFocus = (event:MouseEvent<HTMLButtonElement>)=>{
    event.preventDefault()
    editor.current?.focus({preventScroll:true})
  }
  const locked = sending || disabled
  const onToggleCommandMenu = toggleCommandMenu
  const machineBusy = sending
  const steeringAvailable = stopAction !== undefined
  const blocked = queueEnabled ? undefined : 'busy'
  const input = {phase:'plain'}
  const busyEnter = DEFAULT_BUSY_ENTER_BEHAVIOR
  const primaryStops = running && steeringAvailable && !sending && (empty || blocked !== undefined)
  const primaryRetries = false
  // Disabled native buttons may omit mouseleave; their tooltip must close from state.
  const primaryDisabled = primaryStops ? stopAction === undefined
    : (!primaryRetries && empty) || disabled || machineBusy || uploadsPending
  const interruptible = running && steeringAvailable && sending
  const primarySubmitMode = resolveSubmitMode(busyEnter, running, 'enter', steeringAvailable)
  const plainMessageDraft = !empty && input?.phase === 'plain' && !draft.trimStart().startsWith('/')
  const primaryLabel = primaryStops
    ? t('input.stop')
    : sending
      ? t('input.sending')
      : primaryRetries
        ? t('input.continue')
        : running && steeringAvailable && !disabled && !uploadsPending && plainMessageDraft
          ? t(primarySubmitMode === 'steer' ? 'input.send.steer' : 'input.send.queue')
          : t('input.send')
  const onPrimary = () => {
    if (primaryStops) stopAction?.()
    else if (!primaryDisabled) submit()
  }
  return (
        <div ref={rowRef} className={css.row}>
          <div className={css.tools}>
              <button
                type="button"
                className={css.add}
                aria-label={t('input.commands')}
                aria-haspopup="listbox"
                aria-expanded={commandMenuOpen}
                disabled={locked || toggleCommandMenu === undefined}
                onMouseDown={keepFocus}
                onClick={onToggleCommandMenu}
              >
                <IconPlusOutlineMedium size={14} />
              </button>
            <div className={css.modes}>{modes}</div>
          </div>
          <div className={css.trailing}>
            <div className={css.standardControls}>{controls}</div>
            {interruptible && (
                <button
                  type="button"
                  className={css.primary}
                  aria-label={t('input.stop')}
                  disabled={stopAction === undefined}
                  onMouseDown={keepFocus}
                  onClick={stopAction}
                >
                  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden>
                    <rect x="3" y="3" width="10" height="10" rx="3" fill="currentColor" />
                  </svg>
                </button>
            )}
            {(primaryStops || !running || steeringAvailable) && (
                <button
                  type="button"
                  className={css.primary}
                  aria-label={primaryLabel}
                  aria-busy={sending}
                  data-sending={sending ? '' : undefined}
                  disabled={primaryDisabled}
                  onMouseDown={keepFocus}
                  onClick={onPrimary}
                >
                  {primaryStops ? (
                    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden>
                      <rect x="3" y="3" width="10" height="10" rx="3" fill="currentColor" />
                    </svg>
                  ) : sending ? (
                    <svg className={css.sendingSpinner} viewBox="0 0 16 16" width="16" height="16" aria-hidden>
                      <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeOpacity="0.35" strokeWidth="2" />
                      <path d="M8 2a6 6 0 0 1 6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                    </svg>
                  ) : (
                    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden>
                      <path d="M8.3125 0.980183C8.66767 1.0531 8.97902 1.20418 9.2627 1.43233C9.48724 1.61297 9.73029 1.85793 9.97949 2.10714L14.707 6.83468L13.293 8.24874L9 3.95577V15.0417H7V3.95577L2.70703 8.24874L1.29297 6.83468L6.02051 2.10714C6.26971 1.85793 6.51277 1.61297 6.7373 1.43233C6.97662 1.23986 7.28445 1.04402 7.6875 0.980183C7.8973 0.947006 8.1031 0.95516 8.3125 0.980183Z" fill="currentColor" />
                    </svg>
                  )}
                </button>
            )}
          </div>
        </div>
  )
}
