// Host bindings for the official QuestionComposer and pending waterfall.
import { useMemo, useSyncExternalStore, useState } from 'react'
import { QuestionComposer } from './QuestionComposer'
import { PendingQuestion, type QuestionAnswer, type AskUserQuestionItem, type QuestionComposerProps } from './slots'
import { zh } from './locales'
import type {QuestionDraftProgress} from './draft-store'
import { MarkdownText } from './primitives'
const dictionary:Record<string,string>={...zh,submit:'提交',submitting:'提交中…',copy:'复制',copied:'已复制','codeBlock.title':'代码','codeBlock.wrap':'换行','codeBlock.unwrap':'取消换行','markdown.footnotes':'脚注'}
const t:QuestionComposerProps['t']=(key,params)=>(dictionary[key]??key).replace(/\{(\w+)\}/g,(_,k)=>String(params?.[k]??''))
export function Question({sessionId,questions,answer,append}:{sessionId:string;questions:AskUserQuestionItem[];answer:(value:QuestionAnswer|{cancelled:true})=>void;append:(value:string)=>void}){
  const [plan,setPlan]=useState('')
  const bridge=useMemo(()=>{
    const matched=new PendingQuestion(sessionId,questions)
    matched.attachWaterfall({deadline:undefined,resolve:answer,reject:()=>answer({cancelled:true}),delegate:()=>answer({cancelled:true})})
    const progressByRequest:Record<string,QuestionDraftProgress>={}
    return {
      matched,t,appendToDraft:append,
      actions:{
        replace:(key,progress)=>{ progressByRequest[key]=progress },
        clear:key=>{ delete progressByRequest[key] },
        prune:keys=>{ for(const key in progressByRequest)if(!keys.includes(key))delete progressByRequest[key] }
      },
      useQuestionCard:(_,read)=>read(useSyncExternalStore(matched.subscribe,matched.snapshot)),
      useStore:read=>read({progressByRequest}),
      renderSlot:(_,owner)=><button type="button" onClick={()=>setPlan(owner.review.plan)}>查看完整计划</button>,
    } satisfies QuestionComposerProps
  },[sessionId,questions,answer,append])
  return <>{plan && <section className="dsh-preview"><button onClick={()=>setPlan('')}>收起计划</button><MarkdownText text={plan}/></section>}<QuestionComposer {...bridge}/></>
}
