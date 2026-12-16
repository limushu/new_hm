import { Plus, Trash2, UsersRound, GitFork } from 'lucide-react';
import Button from '../../components/Button';
import type { Plan, Member, Step } from '../../services/workBoard';

export const blank = (): Plan => ({
  name: '',
  members: [{ name: '主办', role: '按任务要求核实信息，列明依据和未解决的问题。' }],
  steps: [{ member: 0, task: '', after: [], hold: false }],
});
export const example = (): Plan => ({
  name: '分别核对，再汇总',
  members: [
    { name: '事实核对', role: '只依据提供的材料核对日期、主体、金额和归属，注明出处。' },
    { name: '独立复核', role: '查找相反证据和缺口。不得把主张当事实，不把另案款项当作还款。' },
    { name: '主办', role: '复核两份结果，以原文为准，保留真实分歧。' },
  ],
  steps: [
    { member: 0, task: '把已能核实的事实、原文依据和计算过程逐项列出。', after: [], hold: false },
    { member: 1, task: '独立列出冲突的说法、未能验证的内容和应补的材料。', after: [], hold: false },
    {
      member: 2,
      task: '结合两份核对结果整理结论，区分可确认事实、争议与待办。',
      after: [0, 1],
      hold: false,
    },
  ],
});
type Props = { plan: Plan; set: (v: Plan) => void };
export function validatePlan(plan: Plan, launch: boolean) {
  const names = plan.members.map((m) => m.name.trim().toLowerCase());
  if (!plan.name.trim()) return '先给这项工作起个名字。';
  if (plan.members.some((m) => !m.name.trim() || !m.role.trim())) return '请补全成员名称和职责。';
  if (new Set(names).size !== names.length) return '成员名称不能相同。';
  if (launch && !plan.steps.length) return '请添加至少一步任务。';
  if (plan.steps.some((s) => !s.task.trim())) return '请填写每一步任务或移除空白步骤。';
  return '';
}
export function WorkPlanner({ plan, set }: Props) {
  const { members, steps } = plan;
  function member(index: number, change: Partial<Member>) {
    set({ ...plan, members: members.map((m, i) => (index === i ? { ...m, ...change } : m)) });
  }
  function step(index: number, change: Partial<Step>) {
    set({ ...plan, steps: steps.map((s, i) => (index === i ? { ...s, ...change } : s)) });
  }
  function removeMember(n: number) {
    set({
      ...plan,
      members: members.filter((_, i) => i !== n),
      steps: steps.map((s) => ({ ...s, member: s.member > n ? s.member - 1 : s.member })),
    });
  }
  function removeStep(n: number) {
    set({
      ...plan,
      steps: steps
        .filter((_, i) => i !== n)
        .map((s) => ({
          ...s,
          after: s.after.filter((a) => a !== n).map((a) => (a > n ? a - 1 : a)),
        })),
    });
  }
  return (
    <>
      <label>
        工作名称
        <input
          placeholder="例如 核查项目交付记录"
          value={plan.name}
          maxLength={60}
          onChange={(e) => set({ ...plan, name: e.target.value })}
        />
      </label>
      <div className="wb-row">
        <h3>
          <UsersRound size={16} />
          成员 · {members.length}
        </h3>
        <Button
          icon={Plus}
          disabled={members.length >= 8}
          onClick={() => set({ ...plan, members: [...members, { name: '', role: '' }] })}
        >
          添加成员
        </Button>
      </div>
      <p>每位成员使用同一连接，按自己的职责在独立会话中工作。只保存团队时，请移除所有步骤。</p>
      {members.map((m, i) => {
        const inUse = steps.some((s) => s.member === i);
        return (
          <div className="wb-member" key={i}>
            <label>
              成员 {i + 1}
              <input
                value={m.name}
                maxLength={32}
                onChange={(e) => member(i, { name: e.target.value })}
              />
            </label>
            <label>
              职责 {i + 1}
              <textarea
                rows={2}
                maxLength={600}
                value={m.role}
                onChange={(e) => member(i, { role: e.target.value })}
              />
            </label>
            <Button
              variant="ghost"
              icon={Trash2}
              title={inUse ? '请先改派该成员的任务' : '移除成员'}
              aria-label={'移除成员 ' + (i + 1)}
              disabled={members.length === 1 || inUse}
              onClick={() => removeMember(i)}
            />
          </div>
        );
      })}
      <div className="wb-row">
        <h3>
          <GitFork size={16} />
          步骤 · {steps.length}
        </h3>
      </div>
      <p>没有前置任务的步骤可同时开始，每次最多并行两步。汇总时只提供所勾选步骤的完整答复。</p>
      {steps.map((s, i) => (
        <section className="wb-stage" key={i} aria-label={'步骤 ' + (i + 1)}>
          <div className="wb-row">
            <strong>{String(i + 1).padStart(2, '0')}</strong>
            <select
              aria-label={'执行成员 ' + (i + 1)}
              value={s.member}
              onChange={(e) => step(i, { member: Number(e.target.value) })}
            >
              {members.map((m, k) => (
                <option key={k} value={k}>
                  {m.name || '成员 ' + (k + 1)}
                </option>
              ))}
            </select>
            <Button
              variant="ghost"
              icon={Trash2}
              aria-label={'移除步骤 ' + (i + 1)}
              disabled={steps.some((v) => v.after.includes(i))}
              title={
                steps.some((v) => v.after.includes(i)) ? '请先取消后续步骤对本步的依赖' : '移除步骤'
              }
              onClick={() => removeStep(i)}
            />
          </div>
          <textarea
            aria-label={'任务要求 ' + (i + 1)}
            rows={3}
            maxLength={1600}
            placeholder="写下要办的事情和希望得到的结果"
            value={s.task}
            onChange={(e) => step(i, { task: e.target.value })}
          />
          <div className="wb-row wb-checks">
            {!!i && <span>等这些步骤完成</span>}
            {steps.slice(0, i).map((v, k) => (
              <label key={k} title={v.task}>
                <input
                  type="checkbox"
                  checked={s.after.includes(k)}
                  onChange={(e) =>
                    step(i, {
                      after: e.target.checked
                        ? [...s.after, k].sort((a, b) => a - b)
                        : s.after.filter((a) => a !== k),
                    })
                  }
                />
                第 {k + 1} 步
              </label>
            ))}
            <label>
              <input
                type="checkbox"
                checked={s.hold}
                onChange={(e) => step(i, { hold: e.target.checked })}
              />
              由我放行
            </label>
          </div>
        </section>
      ))}
      <div>
        <Button
          icon={Plus}
          disabled={steps.length >= 12}
          onClick={() =>
            set({ ...plan, steps: [...steps, { task: '', member: 0, after: [], hold: false }] })
          }
        >
          添加步骤
        </Button>
      </div>
    </>
  );
}
