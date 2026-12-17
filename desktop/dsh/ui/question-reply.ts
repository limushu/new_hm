import type { AskUserQuestionItem,QuestionComposerProps } from './slots'
export function answerBlockText(
  question: Pick<AskUserQuestionItem, 'question' | 'header'>,
  values: readonly string[],
  t: QuestionComposerProps['t'],
): string {
  const heading = question.header && question.header !== question.question
    ? `${question.header} — ${question.question}`
    : question.question
  const answer = values.length === 0
    ? t('reply.skipped')
    : `${t('reply.answerLabel')}${values.join(', ')}`
  return `${heading}\n${answer}`
}
