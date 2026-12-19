// The SDK bridge keeps the display-safe text of a result, never the full
// command, file contents, or provider credentials. Use the upstream text row.
import {memo,useState,type ReactNode} from 'react'
import clsx from 'clsx'
import {DisclosureRow} from './DisclosureRow'
import {TextShimmer} from './TextShimmer'
import {ExitCodeBadge} from './ExitCodeBadge'
import type {ToolRowState,ToolRowVariant} from '@deepseek-ai/dsh-client-ui-tool/src/client/tool/models/tool-call-model.ts'
import {zh} from '@deepseek-ai/dsh-client-ui-conversation/src/client/locales.ts'
import css from './ToolRow.module.css'

type TranslateNS<N extends 'conversation'> = N extends 'conversation' ? (key:keyof typeof zh)=>string : never
const t:TranslateNS<'conversation'>=key=>zh[key]

export function stateStatus(state: ToolRowState, t: TranslateNS<'conversation'>): string | null {
  switch (state) {
    case 'preparing': return t('row.preparing')
    case 'running': return t('row.running')
    case 'error': return t('row.failed')
    case 'stopped': return t('row.stopped')
    default: return null
  }
}

export const ToolRow=memo(function ToolRow({state,variant,toolName,icon,title,summaryText,exitLabel,outputText}:{
  state:ToolRowState; variant:ToolRowVariant; toolName:string; icon:ReactNode; title:string
  summaryText:string;exitLabel:string|null;outputText:string|null
}){
  const [expanded,setExpanded]=useState(false)
  const toggleExpand=()=>setExpanded(value=>!value)
  const expandable = state !== 'preparing' && outputText !== null
  const open = expanded && expandable
  const status = stateStatus(state, t)
  const running = state === 'running' || state === 'preparing'
  const collapsedContent = (summaryText !== '' || exitLabel !== null) && (
    <>
      <span className={css.sep} data-shimmer-decoration aria-hidden />
        <span
          className={clsx(
            css.summary,
            exitLabel === null && state === 'error' && css.errorSummary,
            exitLabel === null && state === 'stopped' && css.stoppedSummary,
          )}
        >
          <TextShimmer>{summaryText}</TextShimmer>
        </span>
      {exitLabel !== null && <ExitCodeBadge label={exitLabel} />}
    </>
  )
  const expandedContent=open && (
    <div className={css.bodyWrap}>
      <div className={css.ioCard}>
        <div className={css.ioSection}>
          <span className={css.ioLabel}>{t('row.output')}</span>
          <span className={css.ioText} data-error={state === 'error' || undefined}>
            {outputText}
          </span>
        </div>
      </div>
    </div>
  )
  return (
    <div className={css.root} data-inspect-scope data-variant={variant} data-tool={toolName} data-state={state}>
      {status !== null && <span className={css.visuallyHidden}>{status}</span>}
      <DisclosureRow
        rowClassName={css.row}
        leadingClassName={css.leading}
        titleClassName={css.title}
        icon={icon}
        title={title}
        running={running}
        open={open}
        expandable={expandable}
        expandOnRowClick
        keepContentWhenOpen
        onToggle={toggleExpand}
        collapsedContent={collapsedContent}
      >
        {expandedContent}
      </DisclosureRow>
    </div>
  )
})
