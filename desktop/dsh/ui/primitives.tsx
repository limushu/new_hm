import type { ReactNode, ButtonHTMLAttributes } from 'react'
import ReactMarkdown from 'react-markdown'
export { Check as IconCheckOutlineRegular, ChevronDown as IconChevronDownOutlineRegular,
  ChevronLeft as IconChevronLeftOutlineRegular,ChevronRight as IconChevronRightOutlineRegular,
  ChevronUp as IconChevronUpOutlineRegular,X as IconCloseOutlineRegular, SquarePen as IconEditOutlineRegular } from 'lucide-react'
export const clsx = (...classes:unknown[])=>classes.filter(Boolean).join(' ')
export function Button({variant,icon,className,children,...props}: ButtonHTMLAttributes<HTMLButtonElement> & {variant:string; icon?:ReactNode}) {
  return <button type="button" className={clsx('dsh-button','dsh-'+variant,className)} {...props}>{icon}{children}</button>
}
export function MarkdownText({text}:{text:string;labels?:unknown}){
  return <ReactMarkdown skipHtml components={{img:()=>null,a:({children})=><>{children}</>}}>{text}</ReactMarkdown>
}
export function extractMarkdownPlainText(text:string,{mode}:{mode:string}){
  return text.split(mode==='first-line'?/\n/:/\n\n/)[0].replace(/^[#>*\s]+/,'')
}
export function StateDot({state}:{state:string}){
  return <span aria-hidden className={'dsh-dot dsh-'+state}/>
}
export function Tooltip({children,label}:{children:ReactNode;label:string;side?:string;portal?:boolean}) {
  return <span title={label}>{children}</span>
}
