// No native bridge, local storage, referrer token or third-party runtime.
'use strict';
const byId = (id) => document.getElementById(id);
const put = (id, text) => {
  byId(id).textContent = text;
};
const hide = (id, value) => {
  byId(id).hidden = value;
};
const phase = {
  queued: '排队中',
  held: '待放行',
  running: '运行中',
  stopping: '正在停止',
  waiting: '等你确认',
  receiving: '待接收',
  complete: '已完成',
  truncated: '答复截断',
  failed: '未完成',
  stopped: '已停止',
  interrupted: '待核实',
};
let token, job, action, pending, delay;
function cancelPoll() {
  clearTimeout(delay);
  pending?.abort();
  pending = undefined;
}
function reset(message) {
  cancelPoll();
  token = undefined;
  job = undefined;
  action = undefined;
  byId('review').close();
  byId('steps').replaceChildren();
  byId('code').value = '';
  put('heading', '连接到案笺');
  put('mode', '任务进度');
  put('notice', message);
  put('check', '');
  for (const id of ['leave', 'again', 'job', 'confirm', 'actions']) hide(id, true);
  hide('join', false);
}
async function request(body, signal) {
  const response = await fetch('/v1/task', {
    method: 'POST',
    mode: 'same-origin',
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    signal,
    headers: { 'Content-Type': 'application/json', 'X-Anjian-Client': '1' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw response.status;
  return response.json();
}
function review(type, index) {
  if (!job?.control || !job.open) return;
  action = { type, index, revision: job.revision };
  const pause = type === 'pause';
  put(
    'review-title',
    pause
      ? '暂停后续调度？'
      : type === 'stopAll'
        ? '停止全部步骤？'
        : '停止第 ' + (index + 1) + ' 步？',
  );
  put(
    'effect',
    pause
      ? '已在运行的步骤会继续。回到案笺可以恢复调度。'
      : '本机停止办理，原有回执会保留。已提交的请求可能仍在服务端执行。',
  );
  put('submit', pause ? '确认暂停' : '确认停止');
  byId('review').showModal();
  byId('back').focus();
}
function draw(state) {
  job = state;
  hide('confirm', true);
  hide('job', false);
  put('mode', state.control ? '允许暂停和停止' : '仅查看');
  const count = state.phases.filter((p) => p === 'complete').length;
  put('heading', '已完成 ' + count + ' / ' + state.phases.length + ' 步');
  put(
    'notice',
    !state.open
      ? '本次办理已结束，请核对各步状态。'
      : state.paused
        ? '后续调度已暂停。'
        : '已连接 · 正在接收进度',
  );
  byId('ratio').max = state.phases.length;
  byId('ratio').value = count;
  byId('steps').replaceChildren(
    ...state.phases.map((p, i) => {
      const li = document.createElement('li');
      li.append('第 ' + (i + 1) + ' 步');
      const label = document.createElement('span');
      label.textContent = phase[p] ?? '请核对';
      li.append(label);
      if (state.control && ['queued', 'held', 'running', 'receiving', 'waiting'].includes(p)) {
        const button = document.createElement('button');
        button.textContent = '停止';
        button.setAttribute('aria-label', '停止第 ' + (i + 1) + ' 步');
        button.onclick = () => review('stop', i);
        li.append(button);
      }
      return li;
    }),
  );
  hide('actions', !state.open || !state.control);
  hide('pause', state.paused || !state.phases.some((p) => p === 'queued' || p === 'held'));
}
async function update(command) {
  if (!token) return;
  cancelPoll();
  const op = new AbortController();
  pending = op;
  hide('again', true);
  const timer = setTimeout(() => op.abort(), 12500);
  if (command) {
    hide('actions', true);
    byId('steps')
      .querySelectorAll('button')
      .forEach((b) => (b.disabled = true));
  }
  try {
    const r = await request(
      { ...(command ?? { type: 'watch', after: job?.revision }), token },
      op.signal,
    );
    if (pending !== op) return;
    if (r.type === 'progress') draw(r.snapshot);
    if (r.type === 'pending') put('notice', '等待主窗口确认。');
    delay = setTimeout(() => update(), r.type === 'pending' ? 1200 : 250);
  } catch (e) {
    if (pending !== op) return;
    if (e === 403) return reset('连接已撤销或过期，请回到案笺重新配对。');
    put(
      'notice',
      e === 409
        ? '进度已变化，本次操作未执行。请重新查看。'
        : command
          ? '未收到操作回执，请核实进度。'
          : '连接中断，以下为上次收到的状态。',
    );
    byId('steps')
      .querySelectorAll('button')
      .forEach((b) => (b.disabled = true));
    hide('actions', true);
    hide('again', false);
  } finally {
    clearTimeout(timer);
  }
}
byId('join').onsubmit = async (e) => {
  e.preventDefault();
  const code = byId('code').value;
  const name = byId('device').value;
  const button = byId('join').querySelector('button');
  if (button.disabled) return;
  button.disabled = true;
  byId('code').value = '';
  try {
    const r = await request({ type: 'pair', code, name }, AbortSignal.timeout(8000));
    token = r.token;
    hide('join', true);
    hide('leave', false);
    hide('confirm', false);
    put('check', r.challenge);
    put('heading', '核对连接');
    put('notice', '等待主窗口确认。');
    void update();
  } catch (e) {
    reset(
      e === 429 ? '尝试次数过多，请稍后再试。' : '未能连接。请检查浏览器名称、配对码和有效时间。',
    );
  } finally {
    button.disabled = false;
  }
};
byId('back').onclick = () => byId('review').close();
byId('pause').onclick = () => review('pause');
byId('stop').onclick = () => review('stopAll');
byId('submit').onclick = () => {
  byId('review').close();
  if (action) void update(action);
  action = undefined;
};
byId('again').onclick = () => {
  job = undefined;
  hide('job', true);
  void update();
};
byId('leave').onclick = async () => {
  const credential = token;
  reset('本页已断开。');
  try {
    await request({ type: 'leave', token: credential }, AbortSignal.timeout(5000));
  } catch {
    if (!token) put('notice', '本页已断开。请在主窗口核实连接已撤销。');
  }
};
