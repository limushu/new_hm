import { useEffect, useRef, useState } from 'react'
import { CircleX as IconCloseCircleFillRegular, ClipboardList as IconPlanOutlineRegular } from 'lucide-react'
import css from './PlanModeControl.module.css'
import type {zh} from '@deepseek-ai/dsh-client-ui-plan/src/client/locales.ts'
type PlanChipProps={
  useProjection:(name:'plan')=>{active:boolean;pending:boolean}|undefined
  exitPlanMode:()=>Promise<string|null>
  locked:boolean
  t:(key:keyof typeof zh)=>string
}

export function PlanChip({ useProjection, locked, exitPlanMode, t }: PlanChipProps) {
  const plan = useProjection('plan')
  const [leaving, setLeaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const aliveRef = useRef(true)

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  if (plan === undefined) return null
  const target = plan.pending ? !plan.active : plan.active
  if (!target) return null

  const off = (): void => {
    // No leaving/locked guard: both disable the button, so no click arrives.
    setLeaving(true)
    setError(null)
    void exitPlanMode().then((failure) => {
      if (!aliveRef.current) return
      setLeaving(false)
      setError(failure)
    }, (reason: unknown) => {
      if (!aliveRef.current) return
      setLeaving(false)
      setError(reason instanceof Error ? reason.message : String(reason))
    })
  }

  return (
    <span className={css.wrap}>
      <button
        type="button"
        className={css.chip}
        aria-label={t('chip.on.aria')}
        title={t('chip.on.title')}
        disabled={locked || leaving}
        onClick={off}
      >
        <span className={css.glyph} aria-hidden>
          <IconPlanOutlineRegular className={css.restGlyph} size={14} />
          <IconCloseCircleFillRegular className={css.hoverGlyph} size={14} />
        </span>
        {t('chip.label')}
      </button>
      {error !== null && <span className={css.error} role="status" title={error}>{t('chip.exitFailed')}</span>}
    </span>
  )
}
