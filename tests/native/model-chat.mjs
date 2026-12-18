// Windows packaged application + actual WebView IPC + loopback SSE. No external account or browser.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { createServer as listenSocket } from 'node:net';
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { chromium, expect } from '@playwright/test';
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import { verifyWebReply, verifyWebsiteResume, verifyDelegatedResearch } from './zhihe-webview.mjs';
import { verifyLivePairing, verifyAgentAutomations } from './agent-automations.mjs';
import {
  directoryReply,
  verifyDirectory,
  evidenceReply,
  verifyEvidence,
} from './agent-sources.mjs';
import { asideReply, releaseAside, verifyAside } from './agent-aside.mjs';
import { panelReply, verifyPanels } from './agent-panels.mjs';
import { connectorReply, verifyConnectors } from './agent-connectors.mjs';
import { workReply, verifyWorkBoard, releaseBoard } from './agent-board.mjs';
import { officeReply, verifyOffice } from './agent-office.mjs';
import { verifyBundle, bundleResponse } from './agent-bundle.mjs';
import { verifyWorkspace, workspaceReply } from './agent-workspace.mjs';
import { longWordReview } from './long-word-review.mjs';
if (process.platform !== 'win32') throw Error('Windows test required');
const testParent = resolve(process.env.ANJIAN_NATIVE_VERIFY_DIR || '.local');
mkdirSync(testParent, { recursive: true });
const root = mkdtempSync(join(testParent, 'model-chat-smoke-')),
  exe = join(root, 'anjian-agent-test-' + crypto.randomUUID() + '.exe');
copyFileSync(resolve(process.argv[2] ?? 'target/debug/hm-app.exe'), exe);
writeFileSync(join(root, '.portable'), 'isolated smoke workspace');
mkdirSync(join(root, 'branding'));
copyFileSync(resolve('src-tauri/icons/icon.ico'), join(root, 'branding/hm-mark.ico'));
const prompts = [];
const models = [];
const longReview = longWordReview();
const originalParagraphs = [
  '约定交货日为三月十日。',
  '送货单记载六台设备。',
  '签收栏只有仓库章。',
  '对账单记载价款三万元。',
  '转账附言没有订单编号。',
  '往来邮件提到两次催告。',
];
let finishFirstAnswer;
let releaseControl;
const waitForControl = new Promise((resolve) => {
  releaseControl = resolve;
});
const controlGoal = '核对收款范围，完成后列出仍缺的凭据';
const correction = '只分析金额，其中三万元属另案，不要查阅当事人';
const queuedQuestion = '另列一份缺件清单';
const firstAnswer = new Promise((resolve) => (finishFirstAnswer = resolve));
const loopback = createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/v1/models') {
    res
      .writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ data: [{ id: 'fixture-law' }, { id: 'fixture-task' }] }));
    return;
  }
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
    res.writeHead(404).end();
    return;
  }
  try {
    req.setEncoding('utf8');
    let body = '';
    for await (const chunk of req) body += chunk;
    const payload = JSON.parse(body);
    prompts.push(payload.messages);
    models.push(payload.model);
    const last = payload.messages.at(-1).content;
    let answer = prompts.length === 1 ? '收到青竹' : '青竹';
    answer = longReview.reply(last) ?? answer;
    if (last.endsWith('基于底本生成新文件的 Skill。') || last.endsWith('只清点文件和重复项。')) {
      const name = last.endsWith('只清点文件和重复项。')
        ? 'resource.inventory'
        : 'resource.collect';
      assert(last.includes(name));
      answer = JSON.stringify({ tool: 'extension', name, input: {} });
    }
    if (last.includes('只清点文件和重复项。') && last.includes('本机查找得到')) {
      answer = '已完成本机盘点，结果请在下方核对。';
    }
    if (last.includes('基于底本生成新文件的 Skill。') && last.includes('本机查找得到')) {
      assert(!last.includes('意见书空白模板.docx'));
      assert(last.includes('尚未保存'));
      answer = JSON.stringify({
        tool: 'extension',
        name: 'skill.draft',
        input: {
          name: '核对意见书底本',
          description: '结合本案待办核对意见书的交付日期',
          instructions:
            '先查阅指定底本和本案待办，核对交付日期，保留不能确认的事项，提交逐处改写。',
          inputs: '文书类型和待核对事项',
          outcome: '一份可核对的 Word 草案',
          dependencies: ['resource.read', 'case.tasks', 'resource.compose'],
        },
      });
    }
    if (last.endsWith('用意见书空白模板新建文件')) {
      assert(last.includes('先查阅指定底本和本案待办'));
      answer = '请在下方资料库确认原样复制的底本。';
    }
    if (last.includes('验收以本案待办改写意见书')) {
      if (last.endsWith('验收以本案待办改写意见书')) {
        assert(last.includes('resource.read') && last.includes('先查阅指定底本和本案待办'));
        assert(!last.includes(originalParagraphs[0]));
        answer = JSON.stringify({
          tool: 'extension',
          name: 'resource.read',
          input: { query: '意见书空白模板' },
        });
      } else if (last.includes(originalParagraphs[0])) {
        assert(last.includes(originalParagraphs.at(-1)));
        answer = JSON.stringify({ tool: 'tasks', offset: 0 });
      } else {
        const ref = JSON.stringify(payload.messages).match(
          /(R[0-9a-f]{8}) · 《意见书空白模板\.docx》/u,
        )?.[1];
        assert(ref && last.includes('核对示例借条与转账材料'));
        answer = JSON.stringify({
          tool: 'extension',
          name: 'resource.compose',
          input: {
            name: '意见书核对稿.docx',
            reference: ref,
            changes: [
              {
                before: originalParagraphs[0],
                after: '本案待办为核对示例借条与转账材料，交付日期待核实。',
              },
            ],
          },
        });
      }
    }
    if (last.endsWith('验收改期原待办') || last.endsWith('验收完成原待办')) {
      assert(last.includes('case.task.change.draft'));
      answer = JSON.stringify({ tool: 'tasks', offset: 0 });
    } else if (last.includes('验收改期原待办') || last.includes('验收完成原待办')) {
      const data = JSON.parse(last.split('\n').at(-1));
      const row = JSON.parse(data.split('\n').at(-1)).tasks.find(
        (t) => t.title === '核对调整后的签章底稿',
      );
      assert(row.reference && !row.id && !row.revision && !row.caseId);
      const input = last.includes('验收改期原待办')
        ? { action: 'revise', reference: row.reference, due: '2026-12-28' }
        : { action: 'complete', reference: row.reference };
      answer = JSON.stringify({ tool: 'extension', name: 'case.task.change.draft', input });
    }
    if (last.endsWith('验收检索签收异议')) {
      assert.ok(last.includes('页码核验.pdf') && last.includes('"tool":"find"'));
      assert.ok(!last.includes('last-page-proof') && !last.includes('private-cover-code'));
      answer = JSON.stringify({ tool: 'find', material: 'M1', query: 'accept', offset: 0 });
    }
    if (last.endsWith('验收查阅附件第三页')) {
      assert.ok(last.includes('页码核验.pdf') && last.includes('"tool":"page"'));
      assert.ok(!last.includes('last-page-proof') && !last.includes('private-cover-code'));
      answer = JSON.stringify({ tool: 'page', material: 'M1', page: 3, offset: 0 });
    }
    if (last.includes('last-page-proof')) {
      assert.ok(!last.includes('private-cover-code') && last.includes('第 2 页未提取'));
      answer = last.includes('验收检索签收异议')
        ? '已查到买方的异议。'
        : '已核对第 3 页，第二页请查看原件。';
    }
    if (last.endsWith('验收查对话中的范围')) {
      assert.ok(last.includes('case.history.search'));
      answer = JSON.stringify({
        tool: 'extension',
        name: 'case.history.search',
        input: { query: '已明确核对范围' },
      });
    }
    if (last.includes('助手答复，待核实｜已明确核对范围')) {
      answer = '找到了上轮答复，作为线索。';
    }
    if (last.endsWith('验收制定取证步骤')) {
      assert.ok(
        last.includes('plan.update') && !last.includes('case.read') && !last.includes('user.ask'),
      );
      answer = JSON.stringify({
        tool: 'extension',
        name: 'plan.update',
        input: {
          items: [
            { text: '核实交付时间', state: 'in_progress' },
            { text: '整理付款明细', state: 'pending' },
          ],
        },
      });
    }
    if (last.endsWith('1. 核实交付时间')) {
      assert.ok(!last.includes('整理付款明细'));
      answer = JSON.stringify({
        tool: 'extension',
        name: 'plan.update',
        input: {
          items: [
            { text: '列举时间节点', state: 'in_progress' },
            { text: '核对时间来源', state: 'pending' },
          ],
        },
      });
    }
    if (last.includes('本轮最新办理计划') && last.includes('核对时间来源'))
      answer = '已列出时间节点，等待补充来源。';
    if (last.endsWith('验收本地澄清')) {
      assert.ok(last.includes('user.ask'));
      answer = JSON.stringify({
        tool: 'extension',
        name: 'user.ask',
        input: { prompt: '核对哪些证据？', options: ['付款', '发票', '签收'], multiple: true },
      });
    }
    if (last.includes('用户补充（仅供本任务参考') && last.includes('验收本地澄清')) {
      assert.ok(last.includes('付款') && last.includes('签收') && last.includes('仅限验收批次'));
      answer = '已明确核对范围';
    }
    if (last.endsWith('验收拟建本案待办')) {
      assert.ok(last.includes('case.task.draft'));
      answer = JSON.stringify({
        tool: 'extension',
        name: 'case.task.draft',
        input: { body: '核对签章底稿', due: '2026-12-18' },
      });
    }
    if (last.endsWith('验收安排核对日程')) {
      assert.ok(last.includes('case.event.draft'));
      assert.ok(last.includes('前1轮　已拒绝记录'));
      answer = JSON.stringify({
        tool: 'extension',
        name: 'case.event.draft',
        input: {
          body: '汇总签收凭据',
          schedule: {
            startDate: '2026-12-20',
            endDate: '2026-12-20',
            startTime: '13:00',
            endTime: '14:00',
            location: '待核对地点',
          },
        },
      });
    }
    if (last.endsWith('验收新增本案工作记录')) {
      assert.ok(last.includes('case.record.draft'));
      assert.ok(last.includes('前1轮　已标记待办完成'));
      assert.ok(last.includes('前2轮　已更新待办'));
      assert.ok(last.includes('前3轮　已保存待办'));
      assert(!last.includes('调整后的签章底稿'));
      answer = JSON.stringify({
        tool: 'extension',
        name: 'case.record.draft',
        input: { body: '受控草案，不应落库' },
      });
    }
    if (last.includes('自动化验收：核对凭证') && payload.model === 'fixture-task') {
      if (last.includes('本案未完成待办按计划日期排列') && last.includes('核对示例借条与转账材料'))
        answer = '核对完成，已查阅本案未完成待办。';
      else if (last.includes('"tool":"tasks"'))
        answer = JSON.stringify({ tool: 'tasks', offset: 0 });
      else answer = '没有找到本案任务。';
    }
    if (
      last.includes('ClawBot 能做什么') &&
      last.includes('自动化任务 → 微信提醒') &&
      last.includes('逐条确认')
    )
      answer = '可在自动化任务的微信提醒里连接，向本人投递。';
    if (last.includes('验收早安') && last.includes('draft_wechat')) {
      answer = last.includes('核对示例借条与转账材料')
        ? JSON.stringify({ tool: 'draft_wechat', text: '早安！今天请核对示例借条与转账材料。' })
        : '没有读取到已授权的案件台账。';
    }
    if (last.includes('验收六处原生批注')) {
      assert.ok(originalParagraphs.every((p) => last.includes(p)));
      answer = JSON.stringify({
        comments: originalParagraphs.map((quote, i) => ({
          quote,
          comment: '核验原始凭证 ' + (i + 1),
        })),
      });
    }
    if (last.includes('跨服务核阅验收')) {
      if (last.includes('用户已为本次任务启用远端研究')) {
        answer = JSON.stringify({ tool: 'research', query: '仅查询签收凭证的证据标准。' });
      } else if (last.includes('专家验收结果 Q7') && last.includes(originalParagraphs[0])) {
        answer = JSON.stringify({
          comments: [{ quote: originalParagraphs[0], comment: '主模型依据 Q7 建议核对签收凭证。' }],
        });
      }
    }
    if (last.includes('查阅本机摘录并核对末尾代号')) {
      if (last.includes('文件末尾验收代号-山茶七一')) answer = '本案材料末尾的代号是山茶七一。';
      else if (last.includes('下一段 offset=2400'))
        answer = JSON.stringify({ tool: 'read', material: 'M1', offset: 2400 });
      else if (last.includes('M1  本机摘录.md'))
        answer = JSON.stringify({ tool: 'read', material: 'M1' });
      else answer = JSON.stringify({ tool: 'materials', query: '本机摘录' });
    }
    if (last.endsWith(controlGoal)) {
      await waitForControl;
      answer = JSON.stringify({ tool: 'parties', offset: 0 });
    } else if (last.includes(correction)) {
      assert(last.includes(controlGoal));
      answer = '已按补充调整核对范围，未查阅当事人。';
    } else if (last.endsWith(queuedQuestion)) {
      assert(last.includes(controlGoal));
      answer = '排队问题已处理，请提供对应的付款凭证。';
    }
    answer =
      (await asideReply(last)) ??
      panelReply(last) ??
      connectorReply(last) ??
      (await workReply(last)) ??
      officeReply(last) ??
      bundleResponse(last) ??
      workspaceReply(last) ??
      evidenceReply(last) ??
      directoryReply(last) ??
      answer;
    if (last.endsWith('核查发票日期与交付日期是否一致')) answer = '已找到两组日期，需要交叉核对。';
    if (last.includes('独立续办轮次')) {
      assert(last.includes('核查发票日期与交付日期是否一致'));
      assert(!last.includes('原有草稿不发出'));
      const first = last.endsWith('第 1 / 2 轮');
      if (!first)
        assert(
          last.endsWith('第 2 / 2 轮') &&
            payload.messages.some((m) => m.content.includes('确认开票日')),
        );
      answer = JSON.stringify({
        goal: 'continue',
        progress: first ? '确认开票日。' : '两者相差三天。',
        next: first ? '核对实际交付日' : '询问差异原因',
      });
    }
    if (last.endsWith('验收指定网页 https://example.com/')) {
      assert(last.includes('source.web'));
      answer = JSON.stringify({ tool: 'extension', name: 'source.web', input: { page: 1 } });
    } else if (
      last.includes('验收指定网页 https://example.com/') &&
      last.includes('Example Domain')
    ) {
      assert(last.includes('读取于') && last.includes('正文摘要值'));
      answer = '已核对公开示例页。';
    }
    if (last.endsWith('检查重新连接')) answer = '重连后只收件一次';
    if (last.endsWith('验收角色设置')) {
      assert(
        last.includes('角色「证据核查」') &&
          last.includes('核对原始凭证后保留否定词') &&
          last.includes('本案核查流水'),
      );
      assert(
        !last.includes('source.crossref') &&
          last.includes('source.wikisource') &&
          !last.includes('case.task.draft') &&
          !JSON.stringify(payload).includes('旧会话中的保密标记894'),
      );
      answer = '本案规则已应用。';
    }
    if (last.endsWith('验收恢复默认')) {
      assert(
        !last.includes('核对原始凭证后保留否定词') &&
          !last.includes('本案核查流水') &&
          last.includes('source.crossref') &&
          last.includes('case.task.draft'),
      );
      answer = '已按默认规则办理。';
    }
    if (last.endsWith('末尾仍需保留。')) {
      assert(last.includes('〔凭据已隐藏〕'));
      answer = '示例凭据 Bearer synthetic_response_98765 到此结束。';
    }
    if (last.endsWith('定位图片并核对长结果的末段'))
      answer = JSON.stringify({ tool: 'materials', query: '长结果核验' });
    else if (last.includes('定位图片并核对长结果的末段')) {
      if (last.includes('未提供图像内容')) answer = '仅在本机定位图片，长结果已读到末段。';
      else if (last.includes('M2  长图证据.png'))
        answer = JSON.stringify({ tool: 'read', material: 'M2' });
      else if (last.includes('长材料完整末句'))
        answer = JSON.stringify({ tool: 'materials', query: '长图证据' });
      else if (last.includes('M1  长结果核验.md'))
        answer = JSON.stringify({ tool: 'read', material: 'M1' });
    }
    if (prompts.length === 1) await firstAnswer;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(
      'data: ' +
        JSON.stringify({ choices: [{ delta: { content: answer } }] }) +
        '\n\ndata: {"choices":[],"usage":{"prompt_tokens":256,"total_tokens":270}}\n\ndata: [DONE]\n\n',
    );
  } catch {
    res.writeHead(400).end();
  }
});
const bind = async (server) => {
  await new Promise((ok, no) => {
    server.once('error', no);
    server.listen(0, '127.0.0.1', ok);
  });
  return server.address().port;
};
const port = await bind(loopback);
async function verifyMeasurements(view, item, turns) {
  const file = join(root, 'measure-test.json');
  const route = { caseId: item.caseId, session: item.id };
  const before = await invoke('model_activity', { ...route, command: { action: 'inspect' } });
  const current = before.entries.filter((e) => e.kind === 'model' && e.turn === turns.length);
  assert.equal(current.length, 1);
  assert.equal(current[0].usage.totalTokens, 270);
  assert.equal(current[0].label, 'compatible');
  await view.getByRole('button', { name: '会话目录', exact: true }).click();
  const outline = view.getByRole('region', { name: '会话目录与办理记录' });
  await outline.getByRole('button', { name: '运行', exact: true }).click();
  await expect(outline).toContainText('模型尝试');
  for (const cancel of [true, false]) {
    const picker = spawn(
      'pwsh',
      [
        '-NoProfile',
        '-NonInteractive',
        '-STA',
        '-File',
        resolve('tests/native/pick-skill.ps1'),
        '-TaskPid',
        String(pid),
        '-ExpectedExecutable',
        exe,
        '-Title',
        '保存脱敏运行记录',
        '-File',
        file,
        ...(cancel ? ['-Cancel'] : []),
      ],
      { windowsHide: true, timeout: 23000 },
    );
    let errors = '';
    picker.stderr.on('data', (data) => (errors = (errors + data).slice(-600)));
    const finished = new Promise((done, fail) => {
      picker.on('error', fail);
      picker.on('close', done);
    });
    await outline.getByRole('button', { name: '导出脱敏记录' }).click();
    assert.equal(
      await finished,
      0,
      (cancel ? 'cancel' : 'save') +
        ' ' +
        errors +
        ' ' +
        (await outline.getByRole('alert').allTextContents()).join(' '),
    );
    await expect(outline).toContainText(cancel ? '已取消导出' : '已导出脱敏记录');
    if (cancel) assert.throws(() => readFileSync(file));
  }
  const data = readFileSync(file, 'utf8');
  assert.deepEqual(JSON.parse(data), before.entries);
  assert.equal(createHash('sha256').update(data).digest('hex'), before.digest);
  for (const privateValue of [
    item.id,
    item.caseId,
    turns.at(-1).requestId,
    root,
    '原有草稿不发出',
    '开票日',
    'fixture-law',
    '127.0.0.1',
  ])
    assert(!data.includes(privateValue));
  await outline.getByRole('button', { name: '暂停记录' }).click();
  await expect(outline).toContainText('恢复记录');
  await outline.getByRole('button', { name: '清空记录' }).click();
  await outline.getByRole('button', { name: '确认清空' }).click();
  await expect(outline).toContainText('暂无运行记录');
  const after = await invoke('model_activity', { ...route, command: { action: 'inspect' } });
  assert(!after.enabled && !after.entries.length);
  await outline.getByRole('button', { name: '关闭会话目录' }).click();
  console.log(
    'PASS: native metrics match provider usage; canceled and saved via Windows picker, compared JSON bytes, cleared without deleting any conversation.',
  );
}
async function verifyRetained(view, id) {
  const text = '正文确认开始。' + '本轮对照资料。'.repeat(315) + '长材料完整末句✓';
  await invoke('create_text_document', {
    target: { caseId: id },
    name: '长结果核验.md',
    body: text,
  });
  const image = join(root, '长图证据.png');
  copyFileSync(resolve('src-tauri/icons/128x128.png'), image);
  assert.equal(
    (await invoke('import_material_paths', { target: { caseId: id }, paths: [image] })).imported,
    1,
  );
  const now = prompts.length;
  await view.getByRole('button', { name: '允许智能体查阅本案材料' }).click();
  await view.page().getByRole('button', { name: '仅允许下一次提问' }).click();
  await view.locator('textarea[aria-autocomplete="list"]').fill('定位图片并核对长结果的末段');
  await view.getByRole('button', { name: '发送给自定义模型服务' }).click();
  await expect(view.locator('.ca-answer').last()).toContainText('仅在本机定位图片', {
    timeout: 12000,
  });
  const step = view.locator('.ca-agent-steps').last();
  await step.locator(':scope > summary').click();
  await step.getByRole('button', { name: /展开完整结果/ }).click();
  await expect(step.locator('.ca-result pre')).toContainText('正文确认开始。');
  await step.getByRole('button', { name: '末段', exact: true }).click();
  await expect(step.locator('.ca-result pre')).toContainText('长材料完整末句✓');
  const point = step.getByLabel('起始字');
  await point.fill('413');
  await point.press('Enter');
  await expect(step).toContainText('第 413–1612 字');
  await step.getByRole('button', { name: '查看本机图片' }).click();
  await expect
    .poll(async () =>
      step.getByRole('img', { name: '长图证据.png' }).evaluate((img) => img.naturalWidth),
    )
    .toBe(128);
  const digest = createHash('sha256').update(readFileSync(image)).digest('hex');
  await expect(step).toContainText(digest.slice(0, 12));
  assert.equal(prompts.length, now + 5);
  const sent = JSON.stringify(prompts.slice(now));
  assert(
    !sent.includes(readFileSync(image).toString('base64').slice(0, 60)) && !sent.includes(root),
  );
  console.log(
    'PASS: Windows long observation reopened at arbitrary character and tail; PNG version and actual decoded image checked locally without forwarding bytes.',
  );
}
async function verifyMaskedChat(view) {
  const input = view.locator('textarea[aria-autocomplete="list"]');
  const raw = 'sk-proj-synthetic_native_demo_123456789';
  const before = prompts.length;
  await input.fill('不要误发 ' + raw + ' 末尾仍需保留。');
  const mask = view.getByRole('button', { name: '遮挡后核对' });
  await expect(mask).toBeVisible();
  const submit = view.getByRole('button', { name: '发送给自定义模型服务' });
  await expect(submit).toBeDisabled();
  await input.press('Enter');
  assert.equal(prompts.length, before);
  await mask.click();
  await expect(input).toHaveValue('不要误发 〔凭据已隐藏〕 末尾仍需保留。');
  await submit.click();
  await expect(view.locator('.ca-answer').last()).toContainText(
    '示例凭据 〔凭据已隐藏〕 到此结束。',
  );
  const { id, caseId } = (await invoke('model_history_list'))[0];
  const saved = await invoke('model_history_open', { id });
  const summary = await invoke('model_activity', {
    caseId,
    session: id,
    command: { action: 'inspect' },
  });
  const archived = await invoke('archive_chat_transcript', { caseId, id });
  const text = await invoke('read_text_document', { id: archived });
  const result = JSON.stringify({ prompts: prompts.slice(before), saved, summary, text });
  for (const secret of [raw, 'synthetic_response_98765']) assert(!result.includes(secret));
  assert(
    text.includes('末尾仍需保留。') && text.includes('到此结束。') && text.includes('凭据已隐藏'),
  );
  assert.equal(prompts.length, before + 1);
  console.log(
    'PASS: recognized credentials are blocked before submission and absent in actual request, model answer, history, telemetry and archived transcript.',
  );
}
async function verifyPublicWeb(view) {
  const input = view.locator('textarea[aria-autocomplete="list"]');
  const start = prompts.length;
  await input.fill('验收指定网页 https://example.com/');
  await view.getByRole('button', { name: '发送给自定义模型服务' }).click();
  const consent = view.locator('.ca-turn-choice');
  await expect(consent).toContainText('匿名访问');
  assert.equal(prompts.length, start + 1);
  await consent.getByRole('button', { name: '允许并预览' }).click();
  await expect(consent).toContainText('Example Domain', { timeout: 26000 });
  assert.equal(prompts.length, start + 1);
  await consent.locator('.ca-share-row input').check();
  await consent.getByRole('button', { name: /发送 1 项/ }).click();
  await expect(view.locator('.ca-answer').last()).toContainText('已核对公开示例页');
  assert.equal(prompts.length, start + 2);
  const steps = view.locator('.ca-agent-steps').last();
  await steps.locator(':scope > summary').click();
  await expect(steps).toContainText('读取于');
  await expect(steps).toContainText('Example Domain');
  console.log(
    'PASS: HTTPS example page requested after consent, previewed before disclosure, source, timestamp and quote recorded.',
  );
}
async function verifySettings(view) {
  const popup = view.page().getByRole('dialog', { name: '工作设置' });
  async function open() {
    await view.getByRole('button', { name: /工作模式 ·/ }).click();
    await view
      .page()
      .getByRole('button', { name: /工作设置/ })
      .click();
    await expect(popup.getByLabel(/工作规则/)).toBeVisible();
  }
  const input = view.locator('textarea[aria-autocomplete="list"]');
  await input.fill('验收角色设置');
  await open();
  await popup.getByLabel(/工作角色/).selectOption('evidence');
  await popup.getByLabel(/工作规则/).fill('本案核查流水');
  await popup.getByLabel('自定义执行上限').check();
  await popup.getByLabel('普通任务', { exact: true }).fill('4');
  await popup.getByRole('button', { name: '个人设置' }).click();
  await popup.getByLabel(/工作规则/).fill('核对原始凭证后保留否定词');
  await popup.getByText('公开检索来源').click();
  await expect(popup.getByLabel(/中文维基文库/)).toBeChecked();
  await popup.getByLabel(/Crossref 文献检索/).uncheck();
  await popup.getByText(/模型能力与工具/).click();
  await popup.getByLabel(/case\.task\.draft/).uncheck();
  const submit = popup.getByRole('button', { name: '保存设置' });
  await submit.click();
  await expect(popup).toHaveCount(0);
  await expect(input).toHaveValue('验收角色设置');
  const beforeTools = prompts.length;
  await input.fill('/工具 验收角色设置');
  await input.press('Enter');
  const tools = view.page().getByRole('dialog', { name: '功能地图与使用指南' });
  const query = tools.getByRole('searchbox', { name: '搜索内置工具' });
  await query.fill('case.task.draft');
  await expect(tools.locator('section')).toContainText('已在工作设置中停用');
  await tools.getByLabel('工具可用范围').selectOption('ask');
  await expect(tools).toContainText('没有匹配项');
  await query.fill('source.directory');
  await expect(tools.locator('section')).toContainText('使用前询问');
  await tools.locator('footer').getByRole('button', { name: '关闭', exact: true }).click();
  await expect(input).toHaveValue('验收角色设置');
  await input.fill('/证据');
  await view.getByRole('option', { name: /本案证据摘录/ }).click();
  const evidence = view.page().getByRole('dialog', { name: '证据摘录' });
  await expect(evidence).toContainText('本案还没有摘录');
  await evidence.getByRole('button', { name: '关闭', exact: true }).click();
  assert.equal(prompts.length, beforeTools);
  console.log(
    'PASS: local slash navigation preserves the original draft and request count, matches active per-model exclusions and opens case evidence.',
  );
  await input.fill('验收角色设置');
  await view.getByRole('button', { name: '发送给自定义模型服务' }).click();
  await expect(view.locator('.ca-answer').last()).toHaveText('本案规则已应用。');
  const row = (await invoke('model_history_list'))[0];
  const turns = await invoke('model_history_open', { id: row.id });
  const receipt = turns.at(-1).steps.find((s) => s.settings);
  assert.equal(receipt.settings.steps, 4);
  assert.equal(receipt.settings.role, 'evidence');
  assert.deepEqual(receipt.settings.disabled.slice().sort(), [
    'case.task.draft',
    'source.crossref',
  ]);
  assert(!JSON.stringify(receipt).includes('本案核查流水'));
  await open();
  await expect(popup).toContainText('当前生效 · 证据核查');
  await popup.getByRole('button', { name: '重置此页' }).click();
  await popup.getByRole('button', { name: '个人设置' }).click();
  await popup.getByRole('button', { name: '重置此页' }).click();
  await submit.click();
  await expect(popup).toHaveCount(0);
  await input.fill('验收恢复默认');
  await view.getByRole('button', { name: '发送给自定义模型服务' }).click();
  await expect(view.locator('.ca-answer').last()).toHaveText('已按默认规则办理。');
  console.log(
    'PASS: native role, scoped rule, execution cap, disabled tool and reset verified against the actual model request and SQLite receipt.',
  );
}
async function verifyHistoryImport(view) {
  const file = join(root, 'proof-archive.zip');
  const history = view.getByRole('region', { name: /本案历史对话|本机历史对话/ }).first();
  const preview = view.getByRole('region', { name: '导入历史对话' });
  const encode = (value) => strToU8(JSON.stringify(value));
  const data = zipSync({
    'manifest.json': encode({ export_format_version: 3 }),
    'chat_session_index.json': encode([{ id: 'local-1' }, { id: 'hidden' }]),
    'chat_sessions/local-1.json': encode({
      id: 'local-1',
      current_message_id: 3,
      title: '测试迁移历史会话',
      messages: [
        {
          id: 1,
          parent_id: null,
          role: 'USER',
          status: 'FINISHED',
          fragments: [{ type: 'REQUEST', content: '旧会话中的保密标记894' }],
        },
        {
          id: 2,
          parent_id: 1,
          role: 'ASSISTANT',
          status: 'FINISHED',
          fragments: [{ type: 'RESPONSE', content: '旁支内容' }],
        },
        {
          id: 3,
          parent_id: 1,
          role: 'ASSISTANT',
          status: 'FINISHED',
          fragments: [
            { type: 'THINK', content: '不保留' },
            { type: 'RESPONSE', content: '结果仅作线索。历史原文末段✓' },
          ],
        },
      ],
    }),
  });
  writeFileSync(file, data);
  const before = prompts.length;
  await view.getByRole('button', { name: '历史对话', exact: true }).click();
  for (const again of [false, true]) {
    await history.getByRole('button', { name: '导入会话' }).click();
    const picker = spawn(
      'pwsh',
      [
        '-NoProfile',
        '-NonInteractive',
        '-STA',
        '-File',
        resolve('tests/native/pick-skill.ps1'),
        '-TaskPid',
        String(pid),
        '-ExpectedExecutable',
        exe,
        '-Title',
        '选择会话导出包',
        '-File',
        file,
      ],
      { windowsHide: true, timeout: 23000 },
    );
    let errors = '';
    picker.stderr.on('data', (d) => (errors += d));
    const finished = new Promise((done, fail) => {
      picker.on('error', fail);
      picker.on('close', done);
    });
    await preview.getByRole('button', { name: '选择导出文件' }).click();
    assert.equal(await finished, 0, errors);
    await expect(preview).toContainText('历史原文末段✓');
    await expect(preview).toContainText('跳过 1 个');
    await expect(preview.getByRole('button', { name: /导入所选/ })).toBeDisabled();
    await preview.getByLabel(/测试迁移历史会话/).check();
    await preview.getByRole('button', { name: /导入所选/ }).click();
    await expect(history).toContainText(again ? '跳过 1 个重复会话' : '已导入 1 个会话');
    await expect(history).toContainText('本机导入');
  }
  const stored = (await invoke('model_history_list')).filter((item) => item.imported);
  assert.equal(stored.length, 1);
  const rows = await invoke('model_history_open', { id: stored[0].id });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].answer, '结果仅作线索。历史原文末段✓');
  assert.equal(
    rows[0].imported.digest,
    createHash('sha256').update(data).digest('hex').slice(0, 12),
  );
  assert.deepEqual(readFileSync(file), Buffer.from(data));
  assert.equal(prompts.length, before);
  await history
    .getByRole('button', { name: /测试迁移历史会话/ })
    .first()
    .click();
  await expect(view.locator('.ca-imported-turn').first()).toContainText('需主动引用');
  console.log(
    'PASS: Windows import reads only the selected DeepSeek branch, checks bytes and origin, skips duplicates, and never calls the provider.',
  );
}
async function verifyLocalHistory(view) {
  const before = prompts.length;
  const item = (await invoke('model_history_list'))[0];
  const rows = await invoke('model_history_open', { id: item.id });
  await verifyMeasurements(view, item, rows);
  const last = view.locator('.ca-turn').last();
  await last.getByRole('button', { name: '评价或纠正回答' }).click();
  const form = last.getByRole('form', { name: '本条回答反馈' });
  await form.getByRole('button', { name: '需要改进' }).click();
  await form.getByLabel('反馈说明').fill('这份发票还有附注，待核原件。');
  await form.getByRole('button', { name: '保存反馈' }).click();
  await expect(form).toContainText('已保存在本机');
  const record = await invoke('model_session_action', {
    caseId: item.caseId,
    session: item.id,
    command: { action: 'inspect' },
  });
  assert.equal(record.feedback[0].request, rows.at(-1).requestId);
  assert.equal(record.feedback[0].response.topic, 'facts');
  await form.getByRole('button', { name: '关闭' }).click();
  await view.getByRole('button', { name: '历史对话' }).click();
  const list = view.locator('.ca-history').first();
  const row = list
    .locator('.ca-session-row')
    .filter({ has: view.page().locator('[aria-current=page]') });
  await row.getByRole('button', { name: '会话操作' }).click();
  await row.getByRole('button', { name: '重命名' }).click();
  await row.getByLabel('会话标题').fill('交付与开票时间核对');
  await row.getByLabel('会话标题').press('Enter');
  await expect(row).toContainText('交付与开票时间核对');
  await row.getByRole('button', { name: '会话操作' }).click();
  await row.getByRole('button', { name: '归档会话' }).click();
  await expect(row).toHaveCount(0);
  await list.getByRole('button', { name: '已归档', exact: true }).click();
  await expect(row).toContainText('交付与开票时间核对');
  await row.getByRole('button', { name: '会话操作' }).click();
  await row.getByRole('button', { name: '恢复会话' }).click();
  await expect(row).toHaveCount(0);
  await list.getByRole('button', { name: '返回当前对话' }).click();
  await expect(view.getByLabel('继续追问')).toHaveValue('原有草稿不发出');
  assert.deepEqual(await invoke('model_history_open', { id: item.id }), rows);
  assert.equal(prompts.length, before);
  console.log(
    'PASS: native feedback belongs to the correct answer. Rename and archive round trip kept original messages, drafts and model call count.',
  );
}
async function verifyRounds(view) {
  const count = prompts.length;
  const input = view.locator('textarea[aria-autocomplete="list"]');
  await input.fill('/goal 核查发票日期与交付日期是否一致');
  await view.getByRole('button', { name: '发送给自定义模型服务' }).click();
  await expect(view.locator('.ca-answer').last()).toHaveText('已找到两组日期，需要交叉核对。');
  await input.fill('原有草稿不发出');
  const bar = view.getByRole('region', { name: '会话目标' });
  await bar.getByRole('button', { name: '连续办理' }).click();
  await bar.getByLabel('最多续办轮数').selectOption('2');
  assert.equal(prompts.length, count + 1);
  await bar.getByRole('button', { name: '开始续办' }).click();
  await expect(bar).toContainText('已续办 2 / 2 轮 · 已到本次轮数上限', { timeout: 16000 });
  await expect(view.locator('.ca-answer').last()).toContainText('两者相差三天。');
  await expect(input).toHaveValue('原有草稿不发出');
  assert.equal(prompts.length, count + 3);
  console.log(
    'PASS: native bounded goal scheduled two independent requests, read prior progress, hit the authorized limit and preserved the draft.',
  );
}
async function verifyReconnect(view) {
  const count = prompts.length;
  const shutdown = new Promise((done) => loopback.close(done));
  loopback.closeAllConnections();
  await shutdown;
  await view.getByLabel('继续追问').fill('检查重新连接');
  await view.getByRole('button', { name: '发送给自定义模型服务' }).click();
  await expect(view.getByRole('status').filter({ hasText: '正在重试' })).toBeVisible({
    timeout: 14500,
  });
  await new Promise((ok, fail) => {
    loopback.once('error', fail);
    loopback.listen(port, '127.0.0.1', ok);
  });
  await expect(view.locator('.ca-answer').last()).toHaveText('重连后只收件一次', {
    timeout: 15500,
  });
  assert.equal(prompts.length, count + 1);
  await view.getByRole('button', { name: /模型上下文，270 tokens/ }).click();
  const breakdown = view.getByRole('region', { name: '上下文用量明细' });
  await breakdown.getByText('上轮实际请求 · 1 步').click();
  await expect(breakdown).toContainText(/连接重试 [12] 次/);
  await view.page().keyboard.press('Escape');
  console.log(
    'PASS: Windows connection refusal, visible retry, single accepted POST and request receipt.',
  );
}
const blocker = listenSocket((socket) => socket.destroy());
const blockPort = await bind(blocker);
const browserArguments =
  '--remote-debugging-port=0 --remote-debugging-address=127.0.0.1' +
  ' --proxy-server=http://127.0.0.1:' +
  blockPort +
  ' --disable-quic';
// Elevated WebView2 hosts ignore user environment flags. A disposable hosted
// runner can set the documented machine policy for this unique test EXE only.
const hostedRunner =
  process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_ENVIRONMENT === 'github-hosted';
const policyKey = 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments';
function setHostedPolicy(install) {
  const args = install
    ? ['add', policyKey, '/v', basename(exe), '/t', 'REG_SZ', '/d', browserArguments, '/f']
    : ['delete', policyKey, '/v', basename(exe), '/f'];
  const result = spawnSync('reg.exe', args, { windowsHide: true, encoding: 'utf8' });
  if (result.status !== 0) throw Error('Test WebView2 policy: ' + result.stderr);
}
let pid, browser, page;
function proofPdf(
  texts = ['private-cover-code', '', 'buyer did not accept last-page-proof'],
  size = 16 * 1024 * 1024,
) {
  const items = [
    '<< /Type /Catalog /Pages 2 0 R /Metadata 10 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 5 0 R 7 0 R] /Count 3 >>',
  ];
  for (const text of texts) {
    const stream = 'BT /F1 16 Tf 48 660 Td (' + text + ') Tj ET\n';
    items.push(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 9 0 R >> >> /Contents ' +
        (items.length + 2) +
        ' 0 R >>',
      '<< /Length ' + stream.length + ' >>\nstream\n' + stream + 'endstream',
    );
  }
  items.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  items.push(
    '<< /Type /Metadata /Subtype /XML /Length ' +
      size +
      ' >>\nstream\n' +
      ' '.repeat(size) +
      '\nendstream',
  );
  let data = '%PDF-1.7\n',
    xref = 'xref\n0 11\n0000000000 65535 f \n';
  items.forEach((o, i) => {
    xref += String(data.length).padStart(10, '0') + ' 00000 n \n';
    data += i + 1 + ' 0 obj\n' + o + '\nendobj\n';
  });
  return data + xref + 'trailer\n<< /Size 11 /Root 1 0 R >>\nstartxref\n' + data.length + '\n%%EOF';
}

function invoke(name, args = {}) {
  return page.evaluate(([n, a]) => window.__TAURI_INTERNALS__.invoke(n, a), [name, args]);
}
async function caseHeaderBounds(casePage) {
  const selectors = ['.case-title-row', '.case-properties', '.case-tabs', '.case-quick-actions'];
  const bounds = [];
  for (const selector of selectors) {
    const element = casePage.locator(selector);
    await expect(element).toBeVisible();
    const box = await element.boundingBox();
    assert(box && box.width > 0 && box.height > 0);
    bounds.push([box.x, box.y, box.width, box.height]);
  }
  return bounds;
}
function assertSameCaseHeader(before, after) {
  for (const [i, box] of before.entries()) {
    assert(
      box.every((value, j) => Math.abs(value - after[i][j]) <= 2),
      JSON.stringify({ before, after }),
    );
  }
}
packaged: try {
  if (hostedRunner) setHostedPolicy(true);
  async function launch() {
    const child = spawn(exe, [], {
      cwd: root,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
      env: {
        ...process.env,
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: browserArguments,
      },
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-1000);
    });
    await new Promise((done, reject) => {
      child.once('spawn', done);
      child.once('error', reject);
    });
    pid = child.pid;
    assert(pid > 0);
    let last;
    for (let i = 0; i < 240; i++) {
      if (child.exitCode !== null)
        throw Error(`Test app exited during startup (${child.exitCode}): ${stderr}`);
      try {
        const debugPort = Number(
          readFileSync(
            join(root, 'data', 'webview', 'EBWebView', 'DevToolsActivePort'),
            'utf8',
          ).split(/\r?\n/)[0],
        );
        const meta = await fetch('http://127.0.0.1:' + debugPort + '/json/version').then((r) =>
          r.json(),
        );
        browser = await chromium.connectOverCDP(meta.webSocketDebuggerUrl);
        break;
      } catch (error) {
        last = error;
        await new Promise((ok) => setTimeout(ok, 200));
      }
    }
    if (!browser) {
      const reportDir = join(root, 'startup');
      mkdirSync(reportDir, { recursive: true });
      const inspection = spawnSync(
        'pwsh',
        [
          '-NoProfile',
          '-NonInteractive',
          '-File',
          resolve('tests/native/inspect-startup.ps1'),
          '-TaskPid',
          String(pid),
          '-ExpectedExecutable',
          exe,
          '-OutputDirectory',
          reportDir,
        ],
        { windowsHide: true, encoding: 'utf8' },
      );
      try {
        const state = JSON.parse(
          readFileSync(join(reportDir, 'startup-processes.json'), 'utf8').replace(/^\uFEFF/, ''),
        );
        const webviews = state.processes.filter(
          (p) => p.Name === 'msedgewebview2.exe' && !p.CommandLine.includes('--type='),
        );
        console.error(
          'Owned WebView2 startup',
          webviews.map((p) =>
            p.CommandLine.match(
              /--(?:remote-debugging-port|user-data-dir|webview-exe-name)=(?:"[^"]+"|\S+)/g,
            ),
          ),
          state.listeners,
        );
      } catch {
        console.error('Owned window inspection unavailable.', inspection.stderr?.slice(-700));
      }
      throw Error('Owned WebView2 endpoint unavailable: ' + last?.message + ' ' + stderr);
    }
    page = browser.contexts()[0].pages()[0];
    // Hosted Windows desktops may start at 1024x768. Exercise the wide-case
    // navigation at its declared viewport; narrow layouts have separate checks.
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.waitForFunction(() => !!window.__TAURI_INTERNALS__);
  }
  async function shutdown() {
    await invoke('quit_app').catch(() => {});
    await expect
      .poll(
        () => {
          try {
            process.kill(pid, 0);
            return false;
          } catch {
            return true;
          }
        },
        { timeout: 15000 },
      )
      .toBe(true);
    await browser.close().catch(() => {});
    browser = null;
    page = null;
    pid = null;
  }
  await launch();
  const loc = await invoke('storage_info');
  assert.equal(loc.portable, true);
  assert.equal(resolve(loc.dataDirectory).toLowerCase(), join(root, 'data').toLowerCase());
  const id = 'af46b9c9-2e64-45b8-b8ea-023798e70191';
  await invoke('seed_example', { id });
  const proof = join(root, '页码核验.pdf');
  writeFileSync(proof, proofPdf());
  const pdfReport = await invoke('import_material_paths', {
    target: { caseId: id },
    paths: [proof],
  });
  assert.equal(pdfReport.imported, 1);
  const pdfFile = (await invoke('load_workspace')).materials.find((f) => f.name === '页码核验.pdf');
  const pdfPlan = await invoke('model_prepare_reference', {
    caseId: id,
    id: pdfFile.id,
    provider: 'compatible',
  });
  assert.equal(pdfPlan.kind, 'paged');
  assert.equal(pdfPlan.pages, 3);
  assert.equal(pdfPlan.missing, 1);
  const material = await invoke('create_text_document', {
    target: { caseId: id },
    name: '本机摘录.md',
    body: '青竹'.repeat(1600) + '文件末尾验收代号-山茶七一',
  });
  const excerpt = await invoke('model_material_excerpt', { caseId: id, id: material });
  assert.deepEqual(excerpt, { kind: 'text', text: '青竹'.repeat(1500), truncated: true });
  await assert.rejects(() =>
    invoke('model_material_excerpt', { caseId: 'other-case', id: material }),
  );
  const original = await invoke('model_original_file', { caseId: id, id: material });
  assert.equal(original.size, Buffer.byteLength('青竹'.repeat(1600) + '文件末尾验收代号-山茶七一'));
  await assert.rejects(() => invoke('model_original_file', { caseId: 'other-case', id: material }));
  const planReference = (provider, caseId = id) =>
    invoke('model_prepare_reference', { caseId, id: material, provider });
  assert.deepEqual(await planReference('deepseek'), {
    kind: 'local',
    file: original,
    characters: 3200 + '文件末尾验收代号-山茶七一'.length,
  });
  assert.deepEqual(await planReference('zhihe-main'), { kind: 'original', file: original });
  await assert.rejects(() => planReference('deepseek', 'other-case'));
  const catalog = Object.fromEntries(await invoke('model_catalog'));
  assert.deepEqual(Object.keys(catalog).sort(), [
    'chatgpt',
    'compatible',
    'deepseek',
    'openai',
    'zhihe-main',
  ]);
  assert.equal(catalog.chatgpt.history, 'messages');
  const accountSettings = await invoke('chatgpt_settings');
  assert.equal(typeof accountSettings.connected, 'boolean');
  assert.ok(!Object.keys(accountSettings).some((k) => /token|grant|secret/i.test(k)));
  await assert.rejects(() =>
    invoke('chatgpt_configure', { proxy: 'https://example.com/proxy', selected: null }),
  );
  assert.equal(catalog['zhihe-main'].history, 'providerSession');
  assert.equal(catalog.compatible.history, 'messages');
  assert.equal((await invoke('model_status', { provider: 'zhihe-main' })).status, 'closed');
  await invoke('research_model_save', {
    provider: 'compatible',
    token: '',
    model: 'fixture-law',
    endpoint: 'http://127.0.0.1:' + port + '/v1/',
  });
  const profile = await invoke('model_status', { provider: 'compatible' });
  assert.equal(profile.status, 'ready');
  await page.reload();
  await page.getByRole('button', { name: '案件', exact: true }).first().waitFor();
  const welcome = page.getByRole('dialog', { name: '欢迎使用案笺', exact: true });
  await welcome.getByRole('button', { name: '开始使用', exact: true }).click();
  await expect(welcome).toHaveCount(0);
  const scheduleNav = page
    .locator('.sidebar nav')
    .getByRole('button', { name: '自动化任务', exact: true });
  await scheduleNav.click();
  const schedulePage = page.getByRole('region', { name: '自动化任务', exact: true });
  await schedulePage.getByRole('button', { name: '任务模板' }).click();
  await schedulePage.getByRole('button', { name: '每日待办摘要', exact: true }).click();
  await expect(schedulePage.getByRole('button', { name: '绑定手机号' })).toBeVisible();
  await schedulePage.getByRole('button', { name: '编辑时间' }).click();
  const scheduleEditor = page.getByRole('dialog', { name: '编辑执行时间' });
  await scheduleEditor.getByLabel('每天执行的本机时间').fill('08:37');
  await scheduleEditor.getByRole('button', { name: '保存时间' }).click();
  assert.deepEqual((await invoke('scheduled_task_status')).schedule, {
    enabled: false,
    time: '08:37',
  });
  await schedulePage.getByRole('button', { name: '立即生成' }).click();
  await expect(
    schedulePage.getByRole('status').filter({ hasText: '已生成本机摘要。' }),
  ).toBeVisible();
  const manualDigest = await invoke('scheduled_task_status');
  assert.equal(manualDigest.runs.length, 1);
  assert.equal(manualDigest.recipient, null);
  assert.deepEqual(manualDigest.deliveries, []);
  const wechat = schedulePage.getByRole('region', { name: '个人微信提醒', exact: true });
  await expect(wechat.getByRole('button', { name: '扫码连接微信' })).toBeVisible();
  if (process.env.ANJIAN_LIVE_PAIR_QR === '1') await verifyLivePairing(page, wechat);
  assert.deepEqual(await invoke('personal_wechat', { request: { action: 'status' } }), {
    paired: false,
    enabled: false,
    active: false,
    receipts: [],
  });
  await assert.rejects(invoke('personal_wechat', { request: { action: 'test' } }), (e) =>
    String(e).includes('personal_binding_changed'),
  );
  console.log(
    'PASS: manual generation persists locally, SMS is opt-in and personal WeChat requires pairing and separate scheduled consent.',
  );

  await page.getByRole('button', { name: '收起主导航' }).click();
  await page.getByRole('button', { name: '展开主导航' }).click();
  await page.getByRole('button', { name: '设置', exact: true }).first().click();
  await page.getByRole('textbox', { name: '默认批注署名' }).fill('样案审阅组');
  await page.getByRole('button', { name: '保存署名' }).click();
  await expect
    .poll(async () => (await invoke('get_settings')).word_comment_author)
    .toBe('样案审阅组');
  await page.getByRole('button', { name: '今天', exact: true }).first().click();
  if (process.argv.includes('--unified')) {
    // Interactive Word, site, archive and SDK flows now run together in dsh.mjs.
    // Keep the installed model, scheduling and reminder checks on their own IPC driver.
    assert.equal(await invoke('model_dsh_installed'), true);
    finishFirstAnswer();
    const done = await verifyAgentAutomations(page, invoke, id);
    await shutdown();
    await launch();
    assert.equal((await invoke('model_history_open', { id: done.session })).length, 2);
    console.log('PASS: two automation turns survived application restart.');
    break packaged;
  }
  // Launch a general chat from the calendar before entering a case.
  await page.keyboard.press('Control+Shift+J');
  const general = page.getByRole('dialog', { name: '案件助手', exact: true });
  if (await invoke('model_dsh_installed')) {
    await general.locator('.dsh').getByRole('button', { name: '历史会话', exact: true }).click();
    await general.getByRole('button', { name: '查看旧版会话和工具' }).click();
  }
  await expect(general.getByRole('button', { name: '引用案件文件' })).toBeVisible();
  const generalInput = general.getByLabel('普通对话问题');
  await generalInput.fill('检查 @借款');
  await general.getByRole('option', { name: /借款合同纠纷/ }).click();
  const casePage = page.getByRole('region', { name: '案件详情' });
  const dlg = casePage.getByRole('tabpanel', { name: '案件助手', exact: true });
  const tabs = casePage.getByRole('tablist', { name: '案件功能' });
  await expect(tabs.getByRole('tab').last()).toHaveText('案件助手');
  await expect(tabs.getByRole('tab').last().locator('.assistant-mark')).toBeVisible();
  await expect(general).toHaveCount(0);
  // The chat opens compact. Verify its saved draft survives disclosure
  // and compare the expanded header with the other tabs at the same size.
  const compactTitle = casePage.getByRole('button', { name: /展开案件信息.*借款合同纠纷/ });
  await expect(compactTitle).toBeVisible();
  await expect(casePage.locator('.case-properties')).toBeHidden();
  const compactTabs = await tabs.boundingBox();
  await expect(dlg.getByLabel('普通对话问题')).toHaveValue('检查 ');
  await dlg.getByRole('option', { name: /本机摘录.md/ }).click();
  await expect(dlg.getByRole('button', { name: '移除本机摘录.md' })).toBeVisible();
  await compactTitle.click();
  await expect(casePage.getByLabel('案件名称', { exact: true })).toBeVisible();
  const expandedTabs = await tabs.boundingBox();
  assert(compactTabs && expandedTabs && expandedTabs.y > compactTabs.y);
  const headingBox = await casePage.locator('.case-toolbar').boundingBox();
  const titleBox = await casePage.locator('.case-title-row').boundingBox();
  const propertiesBox = await casePage.locator('.case-properties').boundingBox();
  assert(headingBox && titleBox && propertiesBox);
  assert(titleBox.y - headingBox.y >= 36, 'case title should have room below window controls');
  assert(propertiesBox.y >= titleBox.y + titleBox.height, 'case attributes belong below the title');
  const chatHeader = await caseHeaderBounds(casePage);
  await casePage.getByRole('tab', { name: '材料', exact: true }).click();
  await expect(dlg).not.toBeVisible();
  await expect(casePage).toHaveClass(/expanded/);
  assertSameCaseHeader(chatHeader, await caseHeaderBounds(casePage));
  const coverage = await casePage.evaluate((el) => ({
    left: el.getBoundingClientRect().left,
    right: el.getBoundingClientRect().right,
    edge: document.querySelector('.sidebar').getBoundingClientRect().right,
    width: document.documentElement.clientWidth,
  }));
  assert(
    Math.abs(coverage.left - coverage.edge) <= 2 && Math.abs(coverage.right - coverage.width) <= 2,
    JSON.stringify(coverage),
  );
  await page
    .locator('.sidebar-bottom')
    .getByRole('button', { name: '案件助手', exact: true })
    .click();
  await expect(dlg.getByLabel('普通对话问题')).toHaveValue('检查 ');
  await expect(compactTitle).toBeVisible();
  await dlg.getByRole('button', { name: '移除本机摘录.md' }).click();
  await expect(dlg.locator('.ca-workspaces')).toHaveCount(0);
  await expect(dlg.getByRole('complementary', { name: '本案资料栏' })).toContainText('本机摘录.md');
  await dlg
    .getByRole('complementary', { name: '本案资料栏' })
    .getByRole('button', { name: '概览', exact: true })
    .click();
  await expect(dlg.getByRole('complementary', { name: '本案资料栏' })).toContainText(
    '示例 · 借款合同纠纷',
  );
  await dlg.getByRole('button', { name: '收起案情栏' }).click();
  await expect(dlg.locator('.ca-inspector')).toHaveCount(0);
  await dlg.getByRole('button', { name: '查看案件概览' }).click();
  await expect(dlg.getByRole('complementary', { name: '本案资料栏' })).toContainText('本机摘录.md');
  if (process.env.CASE_ASSISTANT_PREVIEWS) {
    const out = resolve(process.env.CASE_ASSISTANT_PREVIEWS);
    mkdirSync(out, { recursive: true });
    await casePage.screenshot({ path: join(out, '案件对话-深色.png') });
    await casePage.getByRole('tab', { name: '材料', exact: true }).click();
    await casePage.screenshot({ path: join(out, '案件材料-深色.png') });
    await casePage.getByRole('tab', { name: '案件助手', exact: true }).click();
  }
  // Exercise the installed native event listener and the regular SQLite/file import use case.
  const dropFile = join(root, '本机拖入的材料.md');
  writeFileSync(dropFile, '仅在当前测试工作区归档的字符。');
  const dropPoint = await dlg.locator('.ca-composer').evaluate((el) => {
    const r = el.getBoundingClientRect();
    return {
      x: Math.round((r.left + r.width / 2) * devicePixelRatio),
      y: Math.round((r.top + 12) * devicePixelRatio),
    };
  });
  await invoke('plugin:event|emit', {
    event: 'tauri://drag-drop',
    payload: { position: dropPoint, paths: [dropFile] },
  });
  await expect(dlg.getByRole('button', { name: '移除本机拖入的材料.md' })).toBeVisible({
    timeout: 12000,
  });
  const archived = (await invoke('load_workspace')).materials.filter(
    (m) => m.caseId === id && m.name === '本机拖入的材料.md',
  );
  assert.equal(archived.length, 1);
  assert.equal(
    await invoke('read_text_document', { id: archived[0].id }),
    '仅在当前测试工作区归档的字符。',
  );
  assert.equal((await invoke('model_history_list')).length, 0);
  await dlg.getByRole('button', { name: '移除本机拖入的材料.md' }).click();
  assert.equal(
    (await invoke('load_workspace')).materials.filter((m) => m.id === archived[0].id).length,
    1,
  );
  const chat = dlg.getByRole('region', { name: '自定义模型服务普通对话' });
  await expect(chat).toBeVisible();
  await chat.getByLabel('普通对话问题').fill('请记住青竹');
  await chat.getByRole('button', { name: '发送给自定义模型服务' }).click();
  await expect.poll(() => prompts.length).toBe(1);
  await casePage.getByRole('tab', { name: '脉络', exact: true }).click();
  await expect(dlg).not.toBeVisible();
  finishFirstAnswer();
  await expect.poll(async () => (await invoke('model_history_list')).length).toBe(1);
  await page.keyboard.press('Control+Shift+J');
  await expect(chat.locator('.ca-answer')).toHaveText('收到青竹', { timeout: 15000 });
  await chat.getByLabel('继续追问').fill('记住的是哪两个字？');
  await chat.getByRole('button', { name: '发送给自定义模型服务' }).click();
  await expect(chat.locator('.ca-answer').last()).toHaveText('青竹', { timeout: 15000 });
  await chat.getByRole('button', { name: /模型上下文，270 tokens/ }).click();
  const breakdown = chat.getByRole('region', { name: '上下文用量明细' });
  await expect(breakdown).toContainText('256 输入 + 14 输出 tokens');
  await expect(breakdown.getByRole('progressbar', { name: '本机发送预算' })).toBeVisible();
  await expect(breakdown).toContainText('带入最近 2 轮');
  await breakdown.getByText('上轮实际请求 · 1 步').click();
  await expect(breakdown.getByText('带入历史 1 轮，省略 0 轮')).toBeVisible();
  await page.keyboard.press('Escape');
  assert.equal(prompts.length, 2);
  assert.deepEqual(
    prompts[1].map((m) => m.role),
    ['system', 'user', 'assistant', 'user'],
  );
  assert.equal(prompts[1][1].content, '请记住青竹');
  assert.ok(prompts[1].at(-1).content.includes('案笺（Anjian）'));
  assert.ok(prompts[1].at(-1).content.includes('自动化任务 → 微信提醒'));
  if (process.platform === 'win32') {
    const device = prompts[1]
      .at(-1)
      .content.split('\n')
      .find((line) => line.startsWith('本机能力（需授权并连接）'));
    assert.ok(device?.includes('打开方式') && device.includes('本人微信'));
  }
  assert(!JSON.stringify(prompts).includes('借款合同'));
  await chat.getByRole('button', { name: '提取待办' }).last().click();
  await chat.getByLabel('待办事项').fill('本机虚构验收待办');
  assert(!(await invoke('load_workspace')).tasks.some((t) => t.title === '本机虚构验收待办'));
  await chat.getByRole('button', { name: '确认保存' }).click();
  await expect(chat.getByRole('button', { name: '已添加到本案待办' })).toBeDisabled();
  assert(
    (await invoke('load_workspace')).tasks.some(
      (t) => t.title === '本机虚构验收待办' && t.caseId === id,
    ),
  );
  const configuredDigest = await invoke('configure_daily_digest', {
    enabled: false,
    time: '08:37',
  });
  assert.deepEqual(configuredDigest.schedule, { enabled: false, time: '08:37' });
  assert.equal(configuredDigest.nextRun, null);
  assert.equal(configuredDigest.recipient, null);
  assert.deepEqual(configuredDigest.deliveries, []);
  await assert.rejects(
    () => invoke('digest_sms_settings', { request: { action: 'challenge', phone: 'invalid' } }),
    /sms_invalid_phone/,
  );
  await assert.rejects(
    () => invoke('digest_sms_settings', { request: { action: 'enable', enabled: true } }),
    /请先验证/,
  );
  const generated = await invoke('run_daily_digest');
  assert(
    generated.runs[0].items.some((item) => item.title === '本机虚构验收待办' && item.caseId === id),
  );
  const refreshed = await invoke('run_daily_digest');
  assert.equal(refreshed.runs.length, 1);
  console.log(
    'PASS: native registry, isolated model config, real IPC, 2-turn loopback SSE, confirmed task in SQLite.',
  );
  if (process.argv.includes('--website')) {
    await verifyWebReply(page, dlg, root);
    console.log(
      'PASS: WebView2 website round trip, no completion badge, stop and collect without sending again.',
    );
  }
  await invoke('set_setting', { key: 'theme', value: 'light' });
  await shutdown();
  await launch();
  await page.getByRole('button', { name: '案件', exact: true }).first().waitFor();
  await page.getByRole('button', { name: '案件', exact: true }).first().click();
  await page.getByText('示例 · 借款合同纠纷', { exact: true }).first().click();
  await page.getByRole('tab', { name: '案件助手', exact: true }).click();
  const restoredDigest = await invoke('scheduled_task_status');
  assert.deepEqual(restoredDigest.schedule, { enabled: false, time: '08:37' });
  assert(restoredDigest.runs[0].items.some((item) => item.title === '本机虚构验收待办'));
  const reopened = page.getByRole('tabpanel', { name: '案件助手', exact: true });
  await expect(reopened.locator('.ca-answer')).toHaveCount(2);
  await expect(
    reopened.getByRole('region', {
      name: process.argv.includes('--website') ? '智合普通对话' : '自定义模型服务普通对话',
    }),
  ).toBeVisible();
  await reopened.getByRole('button', { name: '历史对话' }).click();
  const sessions = reopened.getByRole('region', { name: '本案历史对话' });
  await sessions.getByLabel('搜索历史对话').fill('请记住青竹');
  await sessions.getByRole('button', { name: /请记住青竹/ }).click();
  await expect(reopened.locator('.ca-answer')).toHaveCount(2);
  await expect(reopened.getByRole('button', { name: '已添加到本案待办' })).toBeDisabled();
  await reopened.getByLabel('继续追问').fill('重启后还记得吗？');
  await reopened.getByRole('button', { name: '发送给自定义模型服务' }).click();
  await expect(reopened.locator('.ca-answer')).toHaveCount(3);
  assert.deepEqual(
    prompts.at(-1).map((m) => m.role),
    ['system', 'user', 'assistant', 'user', 'assistant', 'user'],
  );
  const caseAccess = reopened.getByRole('button', { name: '允许智能体查阅本案材料' });
  await expect(caseAccess).toHaveAttribute('aria-pressed', 'false');
  await caseAccess.click();
  const accessPanel = page.getByRole('dialog', { name: '工具权限' });
  await accessPanel.getByRole('button', { name: '仅允许下一次提问' }).click();
  await expect(caseAccess).toHaveAttribute('aria-pressed', 'true');
  await reopened.getByLabel('继续追问').fill('查阅本机摘录并核对末尾代号');
  await reopened.getByRole('button', { name: '发送给自定义模型服务' }).click();
  await expect(reopened.locator('.ca-answer').last()).toHaveText('本案材料末尾的代号是山茶七一。', {
    timeout: 20000,
  });
  await expect(caseAccess).toHaveAttribute('aria-pressed', 'false');
  const trail = reopened.locator('.ca-agent-steps').last();
  await trail.locator('summary').click();
  await expect(trail.getByRole('button', { name: /本机摘录.md/ })).toHaveCount(2);
  const agentSession = (await invoke('model_history_list')).find(
    (s) => s.caseId === id && s.title === '请记住青竹',
  );
  const latest = (await invoke('model_history_open', { id: agentSession.id })).at(-1);
  assert.deepEqual(
    latest.steps.map((s) => s.label),
    ['查找本案文件', '阅读材料', '阅读材料'],
  );
  assert.equal(latest.steps[2].source.id, material);
  assert.equal(latest.steps[2].source.offset, 2400);
  assert.equal(latest.steps[2].source.version, original.digest);
  await reopened.getByRole('button', { name: /模型上下文，270 tokens/ }).click();
  const meter = reopened.getByRole('region', { name: '上下文用量明细' });
  await meter.getByText('上轮实际请求 · 4 步').click();
  await expect(meter).toContainText('case.materials@1');
  await expect(meter).toContainText('case.read@1');
  await expect(meter.locator('.ca-meter-steps section').last()).toContainText(
    latest.steps[2].source.version.slice(0, 12),
  );
  await page.keyboard.press('Escape');
  assert.equal(latest.question, '查阅本机摘录并核对末尾代号');
  await reopened.getByRole('button', { name: '记为本案要点' }).last().click();
  const sourceDialog = page.getByRole('dialog', { name: '本案要点' });
  await sourceDialog.getByText('核对原问答', { exact: true }).click();
  await expect(sourceDialog.locator('.note-source summary')).toHaveCount(2);
  await sourceDialog.locator('.note-source summary').last().click();
  await expect(sourceDialog).toContainText(latest.steps[2].source.version.slice(0, 12));
  await expect(sourceDialog).toContainText(latest.steps[2].source.quote);
  await page.keyboard.press('Escape');
  await trail
    .getByRole('button', { name: /本机摘录.md/ })
    .last()
    .click();
  const located = trail.getByRole('region', { name: '核对原文' });
  await expect(located).toContainText('已核对原件版本');
  await expect(located).toContainText('第 2401 字');
  await expect(located.locator('mark')).toHaveText(latest.steps[2].source.quote);
  await located.getByRole('button', { name: '打开材料' }).click();
  const caseDetails = page.getByRole('region', { name: '案件详情', exact: true });
  await expect(caseDetails.locator('.material-row.is-focused')).toContainText('本机摘录.md');
  await caseDetails.getByRole('tab', { name: '案件助手', exact: true }).click();
  await expect(reopened.locator('.ca-answer').last()).toContainText('山茶七一');
  if (process.env.CASE_ASSISTANT_PREVIEWS) {
    const out = resolve(process.env.CASE_ASSISTANT_PREVIEWS);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await caseDetails.screenshot({ path: join(out, '案件对话-浅色.png') });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 1,
      mobile: false,
    });
    try {
      await caseDetails.getByRole('button', { name: /展开案件信息/ }).click();
      const mobileHeader = await caseHeaderBounds(caseDetails);
      await caseDetails.getByRole('tab', { name: '材料', exact: true }).click();
      assertSameCaseHeader(mobileHeader, await caseHeaderBounds(caseDetails));
      await caseDetails.getByRole('tab', { name: '案件助手', exact: true }).click();
      const composer = reopened.locator('.ca-composer');
      await composer.scrollIntoViewIfNeeded();
      const box = await composer.boundingBox();
      assert(box && box.x >= 0 && box.x + box.width <= 391 && box.y + box.height <= 845);
      assert(await caseDetails.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      await caseDetails.screenshot({ path: join(out, '案件对话-窄屏.png') });
    } finally {
      await cdp.send('Emulation.clearDeviceMetricsOverride');
      await cdp.detach();
    }
  }
  console.log(
    'PASS: model-driven file search, two local reading steps, answer and archived source in the same case session.',
  );
  const originalName = '六段验收底稿.docx';
  const originalPath = join(root, originalName);
  const parts = unzipSync(readFileSync(resolve('tests/native/fixtures/sample-report.docx')));
  const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  parts['word/document.xml'] = strToU8(
    `<w:document xmlns:w="${ns}"><w:body>${originalParagraphs.map((p) => '<w:p><w:r><w:t>' + p + '</w:t></w:r></w:p>').join('')}</w:body></w:document>`,
  );
  const originalBytes = zipSync(parts);
  writeFileSync(originalPath, originalBytes);
  const point = await reopened.locator('.ca-composer').evaluate((el) => {
    const r = el.getBoundingClientRect();
    return {
      x: Math.round((r.left + 30) * devicePixelRatio),
      y: Math.round((r.top + 12) * devicePixelRatio),
    };
  });
  await invoke('plugin:event|emit', {
    event: 'tauri://drag-drop',
    payload: { position: point, paths: [originalPath] },
  });
  await reopened.getByRole('button', { name: '批注原件：' + originalName }).click();
  const originalId = (await invoke('load_workspace')).materials.find(
    (m) => m.caseId === id && m.name === originalName,
  ).id;
  const source = { kind: 'caseMaterial', caseId: id, id: originalId };
  await reopened.getByLabel('继续追问').fill('验收六处原生批注，请为每个原文段落各加一条。');
  await reopened.getByRole('button', { name: '发送给自定义模型服务' }).click();
  const proposal = reopened.getByRole('region', { name: '原件批注建议' });
  await expect(proposal.getByRole('button', { name: '写入所选批注（0）' })).toBeDisabled();
  const firstChange = proposal.getByRole('checkbox', { name: '采纳第 1 条批注' });
  await firstChange.check();
  await proposal.getByRole('button', { name: '暂不写入' }).click();
  await proposal.getByRole('button', { name: '审核 6 条批注' }).click();
  await expect(firstChange).toBeChecked();
  await proposal.getByRole('button', { name: '全选', exact: true }).click();
  await proposal.getByRole('checkbox', { name: '采纳第 3 条批注' }).uncheck();
  const author = '核阅 <林> & "姜"';
  const authorField = proposal.getByRole('textbox', { name: '批注署名' });
  await expect(authorField).toHaveValue('样案审阅组');
  await authorField.fill(' ');
  await expect(proposal.getByRole('button', { name: '写入所选批注（5）' })).toBeDisabled();
  await authorField.fill(author);
  assert.deepEqual(
    Buffer.from((await invoke('open_word_document', { source })).content, 'base64'),
    Buffer.from(originalBytes),
  );
  await proposal.getByRole('button', { name: '写入所选批注（5）' }).click();
  await expect(proposal.getByRole('button', { name: '已写入 · 打开原件' })).toBeVisible();
  const reviewed = await invoke('open_word_document', { source });
  assert.deepEqual(
    reviewed.comments.map((c) => c.author),
    Array(5).fill(author),
  );
  assert.equal((await invoke('get_settings')).word_comment_author, '样案审阅组');
  const wordParts = unzipSync(Buffer.from(reviewed.content, 'base64'));
  const anchors = await page.evaluate(
    ({ main, notes, ns }) => {
      const parse = (xml) => new DOMParser().parseFromString(xml, 'application/xml');
      const elements = (node, name) => [...node.getElementsByTagNameNS(ns, name)];
      const comments = new Map(
        elements(parse(notes), 'comment').map((c) => [c.getAttributeNS(ns, 'id'), c.textContent]),
      );
      return elements(parse(main), 'p').map((p) => {
        const keys = ['commentRangeStart', 'commentRangeEnd', 'commentReference'].map((k) =>
          elements(p, k).map((n) => n.getAttributeNS(ns, 'id')),
        );
        if (keys.every((k) => !k.length))
          return [
            elements(p, 't')
              .map((t) => t.textContent)
              .join(''),
            null,
          ];
        if (keys.some((k) => k.length !== 1 || k[0] !== keys[0][0]))
          throw Error('invalid native comment range');
        return [
          elements(p, 't')
            .map((t) => t.textContent)
            .join(''),
          comments.get(keys[0][0]),
        ];
      });
    },
    {
      main: strFromU8(wordParts['word/document.xml']),
      notes: strFromU8(wordParts['word/comments.xml']),
      ns,
    },
  );
  assert.deepEqual(
    anchors,
    originalParagraphs.map((p, i) => [p, i === 2 ? null : '核验原始凭证 ' + (i + 1)]),
  );
  const saved = await invoke('model_history_open', { id: agentSession.id });
  assert.equal(saved.at(-1).receipts.word_author, author);
  const approved = [0, 1, 3, 4, 5];
  await invoke('apply_chat_word_edit', {
    caseId: id,
    id: agentSession.id,
    turn: saved.length - 1,
    selected: approved,
  });
  await assert.rejects(() =>
    invoke('apply_chat_word_edit', {
      caseId: id,
      id: agentSession.id,
      turn: saved.length - 1,
      selected: approved,
      author: '另一署名',
    }),
  );
  await assert.rejects(() =>
    invoke('apply_chat_word_edit', {
      caseId: id,
      id: agentSession.id,
      turn: saved.length - 1,
      selected: [0, 1, 2, 3, 4, 5],
    }),
  );
  assert.equal((await invoke('open_word_document', { source })).digest, reviewed.digest);
  await assert.rejects(() =>
    invoke('apply_chat_word_edit', {
      caseId: crypto.randomUUID(),
      id: agentSession.id,
      turn: saved.length - 1,
      selected: approved,
    }),
  );
  console.log(
    'PASS: explicit selection, five approved native Word ranges, untouched rejected paragraph, original identity, retry and case isolation.',
  );
  await proposal.getByRole('button', { name: '已写入 · 打开原件' }).click();
  const doc = page.getByRole('dialog', { name: 'Word 文档 · ' + originalName });
  const review = doc.getByRole('complementary', { name: '文档批注' });
  const showComments = doc.getByRole('button', { name: '文档批注（5）' });
  if ((await showComments.getAttribute('aria-expanded')) !== 'true') await showComments.click();
  await expect(review.getByRole('button', { name: /查看第/ })).toHaveCount(5);
  await expect(review.getByText(author, { exact: false })).toHaveCount(5);
  await review.getByRole('button', { name: '查看第 2 条批注' }).click();
  await expect(review.getByText('此条批注的原文位置暂时无法定位。')).toHaveCount(0);
  await expect(doc.locator('.docx-text-highlight--active').first()).toBeVisible();
  await doc.getByRole('button', { name: '收起文档批注' }).click();
  const activeMark = doc.locator('.docx-text-highlight--active').first();
  await activeMark.scrollIntoViewIfNeeded();
  const bounds = await activeMark.boundingBox();
  assert.ok(bounds);
  await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await expect(review.getByRole('button', { name: '查看第 2 条批注' })).toHaveAttribute(
    'aria-current',
    'true',
  );
  await doc.getByRole('button', { name: '编辑', exact: true }).click();
  await expect(review.getByRole('button', { name: /查看第/ })).toHaveCount(5);
  await doc.getByRole('button', { name: '收起文档批注' }).click();
  const editorBody = doc
    .locator('[contenteditable=true]')
    .filter({ hasText: originalParagraphs[0] })
    .first();
  await editorBody.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText(' 已复核。');
  await doc.getByRole('button', { name: '保存', exact: true }).click();
  await expect(doc.getByRole('button', { name: '编辑', exact: true })).toBeEnabled();
  const revised = await invoke('open_word_document', { source });
  assert.equal(revised.comments.length, 5);
  assert.ok(revised.comments.every((c) => c.author === author));
  assert.deepEqual(
    revised.comments.map((c) => [c.id, c.author, c.text, c.paragraph]),
    reviewed.comments.map((c) => [c.id, c.author, c.text, c.paragraph]),
  );
  assert.ok(revised.comments.every((c) => c.quote.includes(originalParagraphs[c.paragraph])));
  assert.ok(
    strFromU8(unzipSync(Buffer.from(revised.content, 'base64'))['word/document.xml']).includes(
      '已复核。',
    ),
  );
  await doc.getByRole('button', { name: '关闭 Word 文档' }).click();
  console.log(
    'PASS: visible and navigable document annotations in reading and editing, preserved after an actual edit and save.',
  );
  if (process.argv.includes('--website')) {
    await verifyWebsiteResume(reopened, root);
    await verifyDelegatedResearch(page, reopened, root, originalName, source, invoke);
  }
  const automation = await verifyAgentAutomations(page, invoke, id);
  await longReview.verify(page, invoke, id, root);
  const activeChat = page.getByRole('tabpanel', { name: '案件助手', exact: true });
  await activeChat.getByLabel('继续追问').fill('请汇总所有在办案件并发到我的微信，验收早安。');
  await activeChat.getByRole('button', { name: '发送给自定义模型服务' }).click();
  const scope = page.getByRole('dialog', { name: '查阅在办案件台账' });
  await scope.getByRole('button', { name: '查阅并发送', exact: true }).click();
  const draft = activeChat.getByRole('region', { name: '微信消息草稿' });
  await expect(draft).toContainText('早安！今天请核对示例借条与转账材料。');
  await expect(draft.getByRole('button', { name: '扫码连接本人微信' })).toBeVisible();
  const taskSession = (await invoke('model_history_list')).find((s) =>
    s.title.includes('自动化验收'),
  );
  const recorded = (await invoke('model_history_open', { id: taskSession.id })).at(-1);
  assert.equal(recorded.steps[0].label, '查阅在办案件台账');
  const draftId = recorded.steps.at(-1).message.id;
  assert.equal(
    await invoke('personal_wechat', { request: { action: 'message_status', id: draftId } }),
    'draft',
  );
  await assert.rejects(
    invoke('personal_wechat', {
      request: {
        action: 'send_draft',
        session: taskSession.id,
        id: draftId,
        binding: crypto.randomUUID(),
      },
    }),
  );
  assert.equal(
    await invoke('personal_wechat', { request: { action: 'message_status', id: draftId } }),
    'draft',
  );
  await activeChat.getByLabel('继续追问').fill('ClawBot 能做什么？');
  await activeChat.getByRole('button', { name: '发送给自定义模型服务' }).click();
  await expect(activeChat.locator('.ca-answer').last()).toContainText(
    '可在自动化任务的微信提醒里连接，向本人投递。',
  );
  await expect(activeChat.getByRole('region', { name: '微信消息草稿' })).toHaveCount(1);
  console.log(
    'PASS: confirmed portfolio scope, model saw the actual ledger, a bound-only WeChat draft is saved without transmitting.',
  );
  console.log(
    'PASS: archived drop, case mention, desktop coverage, actual process restart and continued original API session.',
  );
  await draft.getByRole('button', { name: '放弃草稿' }).click();
  await page
    .getByRole('dialog', { name: '放弃这条微信草稿？' })
    .getByRole('button', { name: '确认放弃' })
    .click();
  await expect(draft).toContainText('已取消');
  const noteDialog = page.getByRole('dialog', { name: '本案要点' });
  await activeChat.getByRole('button', { name: '记为本案要点' }).last().click();
  await noteDialog.getByRole('textbox').fill('已核验本案代号 28-moss');
  await noteDialog.getByRole('button', { name: '保存要点' }).click();
  await expect(noteDialog.getByText('已核验本案代号 28-moss')).toBeVisible();
  await page.keyboard.press('Escape');
  await activeChat.getByRole('button', { name: '开始新话题' }).click();
  const grant = activeChat.getByRole('button', { name: '允许智能体查阅本案材料' });
  await expect(grant).toHaveAttribute('aria-pressed', 'false');
  await grant.click();
  await accessPanel.getByRole('button', { name: '仅允许下一次提问' }).click();
  await expect(grant).toHaveAttribute('aria-pressed', 'true');
  await activeChat.getByRole('button', { name: '本案要点', exact: true }).click();
  await noteDialog.getByRole('button', { name: '允许当前连接使用' }).click();
  await expect(noteDialog.getByRole('button', { name: '已允许 · 停用' })).toBeVisible();
  await page.keyboard.press('Escape');
  await activeChat.getByLabel('普通对话问题').fill('请核对本案代号');
  await activeChat.getByRole('button', { name: '发送给自定义模型服务' }).click();
  await expect(activeChat.locator('.ca-answer')).toHaveCount(1);
  assert.ok(prompts.at(-1).at(-1).content.includes('已核验本案代号 28-moss'));
  assert.equal(prompts.at(-1).length, 2);
  await activeChat.getByRole('button', { name: '本案要点', exact: true }).click();
  await noteDialog.getByRole('button', { name: '查看原话' }).click();
  await expect(noteDialog.getByText('ClawBot 能做什么？', { exact: true })).toBeVisible();
  await noteDialog.getByRole('button', { name: '返回要点' }).click();
  await noteDialog.getByRole('button', { name: '撤回', exact: true }).click();
  await noteDialog.getByRole('button', { name: '确认撤回' }).click();
  await expect(noteDialog.getByText('还没有保存要点')).toBeVisible();
  await page.keyboard.press('Escape');
  await activeChat.getByLabel('继续追问').fill('再次核对本案代号');
  await activeChat.getByRole('button', { name: '发送给自定义模型服务' }).click();
  await expect(activeChat.locator('.ca-answer')).toHaveCount(2);
  assert.ok(!JSON.stringify(prompts.at(-1)).includes('28-moss'));
  console.log(
    'PASS: rejected message, shared only a confirmed note in a new chat, inspected its source, revoked it before next request.',
  );
  const menu = page.getByRole('group', { name: '选择对话模型' });
  const picker = activeChat.locator('.ca-model-trigger');
  await picker.click();
  await menu.getByRole('button', { name: '能力与工具' }).click();
  const guide = page.getByRole('dialog', { name: '功能地图与使用指南' });
  await guide.getByRole('button', { name: '内置工具' }).click();
  const registry = guide.locator('.capability-directory section');
  const expectedTools = [
    'plan.update',
    'user.ask',
    'case.materials',
    'case.read',
    'case.find',
    'case.page',
    'case.history.search',
    'case.task.draft',
    'case.task.change.draft',
    'case.record.draft',
    'case.event.draft',
    'case.overview',
    'case.timeline',
    'case.parties',
    'case.tasks',
    'register.active',
    'inbox.draft',
    'skill.draft',
    'skill.load',
    'resource.collect',
    'resource.create',
    'resource.inventory',
    'resource.read',
    'resource.compose',
    'source.wikisource',
    'source.directory',
  ];
  for (const tool of expectedTools) {
    const entry = registry.filter({ has: page.getByText(tool, { exact: true }) });
    await expect(entry).toHaveCount(1);
    if (
      (tool.startsWith('case.') && !tool.endsWith('.draft')) ||
      tool.startsWith('source.') ||
      tool === 'register.active'
    ) {
      await expect(entry).toContainText('使用前询问');
    }
    if (tool.endsWith('.draft')) await expect(entry).toContainText('仅拟稿');
  }
  await expect(guide.getByText('查看案件脉络')).toBeVisible();
  await page.keyboard.press('Escape');
  const thread = (await invoke('model_history_list')).find((s) => s.title === '请核对本案代号');
  assert.ok(thread);
  const beforeSwitch = prompts.length;
  const filesToggle = activeChat.locator('.ca-inspect-toggle');
  if ((await filesToggle.getAttribute('aria-expanded')) === 'false') await filesToggle.click();
  await activeChat.locator('.inspector-tabs').getByRole('button', { name: /材料/ }).click();
  await activeChat.getByRole('button', { name: '引用本机摘录.md', exact: true }).click();
  const removeRef = activeChat.getByRole('button', { name: '移除本机摘录.md' });
  await expect(removeRef).toBeVisible();
  await activeChat.getByLabel('继续追问').fill('切换后保持草稿');
  await picker.click();
  await menu.getByRole('button', { name: '智合', exact: true }).click();
  const consent = page.getByRole('dialog', { name: '在当前会话使用智合？' });
  await expect(consent).toContainText('最近最多');
  await consent.getByRole('button', { name: '取消' }).click();
  await expect(removeRef).toBeVisible();
  await picker.click();
  await menu.getByRole('button', { name: '选择 自定义模型服务 的模型' }).click();
  await menu.getByRole('button', { name: 'fixture-task' }).click();
  await expect(picker).toContainText('fixture-task');
  await expect(activeChat.locator('.ca-answer')).toHaveCount(2);
  await expect(activeChat.getByLabel('继续追问')).toHaveValue('切换后保持草稿');
  await expect(removeRef).toBeVisible();
  await removeRef.click();
  assert.equal(prompts.length, beforeSwitch);
  await activeChat.getByRole('button', { name: '发送给自定义模型服务' }).click();
  await expect(activeChat.locator('.ca-answer')).toHaveCount(3);
  assert.equal(models.at(-1), 'fixture-task');
  assert.ok(JSON.stringify(prompts.at(-1)).includes('再次核对本案代号'));
  assert.ok(!JSON.stringify(prompts.at(-1)).includes('28-moss'));
  assert.equal((await invoke('model_history_open', { id: thread.id })).length, 3);
  assert.equal((await invoke('model_status', { provider: 'compatible' })).model, 'fixture-law');
  console.log(
    'PASS: tool directory, same conversation after model change, retained draft and role history, isolated global default.',
  );
  await activeChat.getByLabel('继续追问').fill('验收拟建本案待办');
  await activeChat.getByRole('button', { name: '发送给自定义模型服务' }).click();
  const taskProposal = activeChat.getByRole('region', { name: '待办草稿' });
  await expect(taskProposal).toContainText('核对签章底稿');
  assert(!(await invoke('load_workspace')).tasks.some((t) => t.title.includes('签章底稿')));
  await taskProposal.getByRole('button', { name: '核对待办' }).click();
  await activeChat.getByLabel('待办事项').fill('核对调整后的签章底稿');
  await activeChat.getByRole('button', { name: '确认保存' }).click();
  await expect(activeChat.getByRole('region', { name: '已添加到本案待办' })).toContainText(
    '核对调整后的签章底稿',
  );
  assert.equal(
    (await invoke('load_workspace')).tasks.filter(
      (t) => t.caseId === id && t.title === '核对调整后的签章底稿',
    ).length,
    1,
  );
  await activeChat.getByRole('button', { name: '查看待办', exact: true }).click();
  const taskDetails = page.getByRole('dialog', { name: '对象详情', exact: true });
  await expect(taskDetails).toContainText('核对调整后的签章底稿');
  await page.keyboard.press('Escape');
  await expect(taskDetails).toBeHidden();
  const originalTask = async () =>
    (await invoke('load_workspace')).tasks.filter(
      (t) => t.caseId === id && t.title === '核对调整后的签章底稿',
    );
  const pendingTask = (await originalTask())[0];
  const submitTaskRequest = async (text) => {
    await activeChat.getByLabel('继续追问').fill(text);
    await activeChat.getByRole('button', { name: '发送给自定义模型服务' }).click();
    await activeChat.getByRole('button', { name: '仅允许这一次' }).click();
  };
  await submitTaskRequest('验收改期原待办');
  const amended = activeChat.getByRole('region', { name: '待办变更' });
  await expect(amended).toContainText('2026-12-28');
  assert.deepEqual((await originalTask())[0], pendingTask);
  await amended.getByRole('button', { name: '核对变更' }).click();
  await activeChat.getByLabel('内部计划日期（可选）').fill('2026-12-29');
  await activeChat.getByRole('button', { name: '确认修改' }).click();
  await expect(activeChat.getByRole('region', { name: '已更新本案待办' })).toContainText(
    '2026-12-29',
  );
  assert.deepEqual(await originalTask(), [{ ...pendingTask, dueDate: '2026-12-29' }]);
  await submitTaskRequest('验收完成原待办');
  await activeChat
    .getByRole('region', { name: '待确认完成' })
    .getByRole('button', { name: '核对变更' })
    .click();
  assert.equal((await originalTask())[0].completed, false);
  await activeChat.getByRole('button', { name: '确认完成', exact: true }).click();
  await expect(activeChat.getByRole('region', { name: '已完成本案待办' })).toBeVisible();
  assert.deepEqual(await originalTask(), [
    { ...pendingTask, completed: true, dueDate: '2026-12-29' },
  ]);
  console.log(
    'PASS: authorized pending row, reviewed date change and separate completion affected the same task once.',
  );
  await activeChat.getByLabel('继续追问').fill('验收新增本案工作记录');
  await activeChat.getByRole('button', { name: '发送给自定义模型服务' }).click();
  await activeChat
    .getByRole('region', { name: '工作记录草稿' })
    .getByRole('button', { name: '拒绝' })
    .click();
  await expect(activeChat.getByRole('region', { name: '已拒绝，未保存' })).toBeVisible();
  assert(!(await invoke('load_workspace')).workRecords.some((r) => r.body.includes('受控草案')));
  await activeChat.getByLabel('继续追问').fill('验收安排核对日程');
  await activeChat.getByRole('button', { name: '发送给自定义模型服务' }).click();
  await activeChat
    .getByRole('region', { name: '日程草稿' })
    .getByRole('button', { name: '核对日程' })
    .click();
  await activeChat.getByLabel('地点（可选）').fill('核对现场');
  assert(!(await invoke('load_workspace')).calendarEvents.some((e) => e.title === '汇总签收凭据'));
  await activeChat.getByRole('button', { name: '确认保存' }).click();
  await activeChat.getByRole('button', { name: '查看日程', exact: true }).click();
  const eventDetails = page.getByRole('dialog', { name: '对象详情', exact: true });
  await expect(eventDetails).toContainText('汇总签收凭据');
  await page.keyboard.press('Escape');
  const event = (await invoke('load_workspace')).calendarEvents.filter(
    (e) => e.title === '汇总签收凭据',
  );
  assert.equal(event.length, 1);
  assert.equal(event[0].caseId, id);
  assert.equal(event[0].location, '核对现场');
  assert.equal(event[0].reminderMinutes, null);
  console.log(
    'PASS: reviewed a proposed event in the originating case, opened its live details and verified the calendar.',
  );
  console.log(
    'PASS: registered actions proposed on the active case, edited and confirmed task, withheld reviewed content, rejected record.',
  );
  const [method] = await invoke('assistant_skills', {
    caseId: id,
    request: {
      action: 'save',
      personal: false,
      enabled: true,
      draft: {
        name: '单次验证方法',
        description: '对照来源的专用方法2365',
        manualOnly: true,
        instructions: '方法正文仅此一轮8794',
      },
    },
  });
  assert(method.draft.manualOnly);
  const beforeClarify = prompts.length;
  await activeChat.getByLabel('继续追问').fill('验收本地澄清');
  await activeChat.getByRole('button', { name: '发送给自定义模型服务' }).click();
  const form = activeChat.getByRole('region', { name: '核对哪些证据？' });
  await form.getByRole('checkbox', { name: '签收' }).check();
  await form.getByRole('checkbox', { name: '付款' }).check();
  await form.getByLabel('补充回答').fill('仅限验收批次');
  assert.equal(prompts.length, beforeClarify + 1);
  await form.getByRole('button', { name: '继续办理' }).click();
  await expect(activeChat.locator('.ca-answer').last()).toHaveText('已明确核对范围');
  assert.equal(prompts.length, beforeClarify + 2);
  console.log(
    'PASS: a locally mediated clarification accepts multiple choices and a note, continuing the original case turn.',
  );
  const recallStart = prompts.length;
  await activeChat.getByLabel('继续追问').fill('验收查对话中的范围');
  await activeChat.getByRole('button', { name: '发送给自定义模型服务' }).click();
  await activeChat.getByRole('button', { name: '允许并预览' }).click();
  const excerpts = activeChat.getByRole('region', { name: '选择要发送的摘录' });
  await expect(excerpts).toContainText('助手答复，待核实｜已明确核对范围');
  await excerpts.getByRole('checkbox').check();
  assert.equal(prompts.length, recallStart + 1);
  await excerpts.getByRole('button', { name: '发送 1 项摘录' }).click();
  await expect(activeChat.locator('.ca-answer').last()).toHaveText('找到了上轮答复，作为线索。');
  assert.equal(prompts.length, recallStart + 2);
  await activeChat.locator('.ca-agent-steps summary').last().click();
  await activeChat.getByRole('button', { name: /助手答复，待核实 · 查看原话/ }).click();
  await expect(page.getByRole('dialog', { name: '本案要点' })).toContainText('验收本地澄清');
  await page.keyboard.press('Escape');
  console.log(
    'PASS: recall found the earlier answer, required separate inspection and disclosure and reopened its original turn.',
  );
  const beforePlan = prompts.length;
  const composer = activeChat.getByLabel('继续追问');
  await composer.fill('验收制定取证步骤');
  await activeChat.getByRole('button', { name: '引用本案信息' }).click();
  await activeChat.getByRole('button', { name: '仅拟计划', exact: true }).click();
  await activeChat.getByRole('button', { name: '发送给自定义模型服务' }).click();
  const planned = activeChat.locator('.ca-plan');
  await expect(planned).toContainText('尚未执行');
  await planned.getByRole('checkbox', { name: /整理付款明细/ }).uncheck();
  await planned.getByRole('button', { name: '填入输入框 · 1 项' }).click();
  await expect(composer).toHaveValue(/1\. 核实交付时间/);
  assert.equal(prompts.length, beforePlan + 1);
  await activeChat.getByRole('button', { name: '发送给自定义模型服务' }).click();
  await expect(activeChat.locator('.ca-answer').last()).toHaveText(
    '已列出时间节点，等待补充来源。',
  );
  await expect(planned.last()).toContainText('待继续');
  assert.equal(prompts.length, beforePlan + 3);
  console.log(
    'PASS: proposed steps, chose one into composer without sending, resumed explicitly and checked progress.',
  );
  const beforeMethod = prompts.length;
  const ordinary = JSON.stringify(prompts.slice(beforeClarify));
  for (const secret of ['单次验证方法', '专用方法2365', '方法正文仅此一轮8794'])
    assert(!ordinary.includes(secret));
  await composer.fill('/单次验证');
  await activeChat.getByRole('option', { name: /单次验证方法/ }).click();
  await expect(composer).toHaveValue('');
  await expect(activeChat.getByRole('button', { name: /预览单次验证方法/ })).toBeVisible();
  assert.equal(prompts.length, beforeMethod);
  await composer.fill('验收手动选用');
  await activeChat.getByRole('button', { name: '发送给自定义模型服务' }).click();
  await expect(activeChat.locator('.ca-answer').last()).toHaveText('青竹');
  assert.equal(prompts.length, beforeMethod + 1);
  const explicit = JSON.stringify(prompts.at(-1));
  assert(explicit.includes('方法正文仅此一轮8794'));
  assert(!explicit.includes(method.id) && !explicit.includes(method.revision));
  console.log(
    'PASS: a manual method was absent from discovery and selected by slash in the existing session. Selection did not send or expose private identifiers.',
  );
  const usedMethod = activeChat.locator('.ca-agent-steps').filter({ hasText: '手动选用' }).last();
  await usedMethod.locator(':scope > summary').click();
  await usedMethod.getByRole('button', { name: '再次选用' }).click();
  await activeChat.getByRole('button', { name: /移除单次验证方法/ }).click();
  assert.equal(prompts.length, beforeMethod + 1);
  const beforePage = prompts.length;
  if ((await filesToggle.getAttribute('aria-expanded')) === 'false') await filesToggle.click();
  await activeChat.locator('.inspector-tabs').getByRole('button', { name: /材料/ }).click();
  await activeChat.getByRole('button', { name: '引用页码核验.pdf', exact: true }).click();
  await expect(activeChat.getByText('本机查阅 · 3 页 · 1 页无文字')).toBeVisible({
    timeout: 20000,
  });
  await composer.fill('验收查阅附件第三页');
  await activeChat.getByRole('button', { name: '发送给自定义模型服务' }).click();
  await activeChat.getByRole('button', { name: '仅允许这一次' }).click({ timeout: 20000 });
  await expect(activeChat.locator('.ca-answer').last()).toHaveText(
    '已核对第 3 页，第二页请查看原件。',
    { timeout: 20000 },
  );
  assert.equal(prompts.length, beforePage + 2);
  assert(!JSON.stringify(prompts.slice(beforePage)).includes('方法正文仅此一轮8794'));
  await activeChat.locator('.ca-agent-steps summary').last().click();
  await activeChat
    .getByRole('button', { name: /页码核验.pdf · 第 3 页/ })
    .last()
    .click();
  const pdfTarget = activeChat.getByRole('region', { name: '核对原文' }).last();
  await expect(pdfTarget).toContainText('last-page-proof', { timeout: 20000 });
  await pdfTarget.getByRole('button', { name: '打开第 3 页' }).click();
  const preview = page.getByRole('dialog', { name: '预览 页码核验.pdf' });
  await expect(preview).toContainText('3 / 3', { timeout: 20000 });
  await expect
    .poll(() => preview.locator('canvas').evaluate((el) => el.height))
    .toBeGreaterThan(150);
  await preview.getByRole('button', { name: '关闭预览' }).click();
  assert.equal(prompts.length, beforePage + 2);
  console.log(
    'PASS: oversized PDF selected, page disclosure authorized once, page 3 cited and rendered from verified bytes.',
  );
  if ((await filesToggle.getAttribute('aria-expanded')) === 'false') await filesToggle.click();
  await activeChat.locator('.inspector-tabs').getByRole('button', { name: /材料/ }).click();
  await activeChat.getByRole('button', { name: '引用页码核验.pdf', exact: true }).click();
  await expect(activeChat.getByText('本机查阅 · 3 页 · 1 页无文字')).toBeVisible({
    timeout: 20000,
  });
  await composer.fill('验收检索签收异议');
  await activeChat.getByRole('button', { name: '发送给自定义模型服务' }).click();
  await activeChat.getByRole('button', { name: '仅允许这一次' }).click({ timeout: 20000 });
  await expect(activeChat.locator('.ca-answer').last()).toHaveText('已查到买方的异议。', {
    timeout: 20000,
  });
  const evidence = activeChat.locator('.ca-agent-steps').last();
  await evidence.locator('summary').click();
  const objection = 'buyer did not accept last-page-proof';
  await expect(evidence.locator('blockquote')).toHaveText(objection);
  await evidence.getByRole('button', { name: /页码核验.pdf · 第 3 页.*命中第 15 字/ }).click();
  await expect(evidence.locator('mark')).toHaveText(objection, { timeout: 20000 });
  // Validate the native lookup and the exact outbound text without touching the user's clipboard.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text) => Reflect.set(window, 'verifiedCitation', text),
      },
    });
  });
  await evidence.getByRole('button', { name: '复制引文' }).click();
  await expect(evidence.getByRole('button', { name: '已复制引文' })).toBeVisible({
    timeout: 20000,
  });
  const copiedCitation = await page.evaluate(() => {
    Reflect.deleteProperty(navigator, 'clipboard');
    return Reflect.get(window, 'verifiedCitation');
  });
  assert.equal(
    copiedCitation,
    objection +
      '\n《页码核验.pdf》 · PDF 第 3 页 · 文字层第 1 行 · 原件 SHA-256 前 12 位 ' +
      pdfPlan.file.digest.slice(0, 12),
  );
  assert.equal(prompts.length, beforePage + 4);
  console.log(
    'PASS: matching accept retained the negative qualifier in the PDF receipt and the verified passage.',
  );
  const folder = join(root, '样本 库');
  mkdirSync(folder);
  const template = join(folder, '意见书空白模板.docx');
  writeFileSync(template, originalBytes);
  writeFileSync(join(folder, '不应提供的名称.txt'), '绝不外发');
  writeFileSync(join(folder, '封面.md'), '项目____日期____');
  writeFileSync(join(folder, '重复文件.docx'), originalBytes);
  writeFileSync(join(folder, '待转换.wps'), '未转换');
  const beforeCollect = prompts.length;
  await activeChat.getByRole('button', { name: /工作模式 ·/ }).click();
  await activeChat.getByRole('button', { name: /自动查阅/ }).click();
  await activeChat.getByLabel('继续追问').fill('在“' + folder + '”只清点文件和重复项。');
  await activeChat.getByRole('button', { name: '发送给自定义模型服务' }).click();
  await activeChat.getByRole('button', { name: '查看盘点结果' }).click();
  const inventory = page.getByRole('dialog', { name: '文件盘点' });
  await expect(inventory).toContainText('合并重复 1 份');
  await expect(inventory).toContainText('不应提供的名称');
  await expect(inventory.getByRole('checkbox')).toHaveCount(0);
  await inventory.getByRole('button', { name: '关闭', exact: true }).click();
  const goal =
    '1. 检索“' +
    folder +
    '”，识别具有复用价值的模板文件。2. 建立真实的模板库，管理这些文件。3. 创建可以调用模板库、基于底本生成新文件的 Skill。';
  await activeChat.getByLabel('继续追问').fill(goal);
  await activeChat.getByRole('button', { name: '发送给自定义模型服务' }).click();
  await activeChat.getByRole('button', { name: '核对并入库' }).click();
  const assets = page.getByRole('dialog', { name: '整理本机资料' });
  await expect(assets).toContainText(folder);
  await assets.getByRole('button', { name: /意见书空白模板/ }).click();
  await expect(assets.locator('pre')).toContainText(originalParagraphs.at(-1));
  await assets.getByRole('button', { name: '返回列表' }).click();
  await assets.getByRole('button', { name: '选择当前列表' }).click();
  await expect(assets.getByRole('checkbox', { name: /^选择 /, checked: true })).toHaveCount(2);
  await expect(assets.getByLabel('名称', { exact: true })).toHaveValue('核对意见书底本');
  await expect(assets.getByRole('button', { name: /保存到本案库/ })).toBeDisabled();
  await assets.getByLabel('已核对步骤，确认在本案保存此方法').check();
  if (process.env.ANJIAN_VERIFY_SCREENSHOTS)
    await page.screenshot({ path: join(testParent, 'library.png') });
  await assets.getByRole('button', { name: /保存到本案库/ }).click();
  await expect(assets).toContainText('本案资料库共 2 份');
  assert.equal(prompts.length, beforeCollect + 4);
  for (const messages of prompts.slice(beforeCollect)) {
    assert(!JSON.stringify(messages).includes('不应提供的名称'));
    assert(!JSON.stringify(messages).includes('绝不外发'));
  }
  assert.deepEqual(readFileSync(template), Buffer.from(originalBytes));
  writeFileSync(template, '替换原始来源以证实从库取件');
  await assets.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(activeChat.getByRole('button', { name: '打开资料库' })).toContainText('已收录 2 份');
  console.log(
    'PASS: host ran two model-selected actions on an explicit local scope, deduped, grouped two documents under one skill and kept local results off the wire.',
  );
  await page.getByRole('tab', { name: '脉络', exact: true }).click();
  await expect(page.locator('.chronicle-timeline')).toBeVisible();
  const entry = page.locator('.chronicle-entry-title').filter({ hasText: originalName }).first();
  const more = page.getByRole('button', { name: /^查看更早记录/ });
  while ((await entry.count()) === 0 && (await more.isVisible())) {
    const visible = await page.locator('.chronicle-entry-title').count();
    await more.click();
    await expect
      .poll(() => page.locator('.chronicle-entry-title').count())
      .toBeGreaterThan(visible);
    console.log('Reached an earlier page of the case timeline.');
  }
  await entry.click({ timeout: 8000 });
  const details = page.getByRole('dialog', { name: '对象详情', exact: true });
  await expect(details.locator('.text-document-preview')).toContainText('已复核。');
  await details.getByRole('button', { name: '打开 Word 文档' }).click();
  await expect(doc).toBeVisible();
  await doc.getByRole('button', { name: '关闭 Word 文档' }).click();
  await expect(details).toBeVisible();
  await page.keyboard.press('Escape');
  console.log(
    'PASS: opened the edited DOCX from the timeline, read its last paragraph and returned from Word to the original object.',
  );
  // Model the crash window after the immutable answer has committed and
  // before the worker records its result. Only touch this portable fixture.
  const previousCount = prompts.length;
  await shutdown();
  const { DatabaseSync } = await import('node:sqlite');
  const schedules = new DatabaseSync(join(root, 'data', 'automations', 'schedules.sqlite3'));
  try {
    const update = schedules.prepare(
      "UPDATE agent_runs SET state='running',session=NULL WHERE id=? AND task=? AND state='complete'",
    );
    assert.equal(update.run(automation.run, automation.task).changes, 1);
    schedules.prepare('UPDATE agent_tasks SET session=NULL WHERE id=?').run(automation.task);
  } finally {
    schedules.close();
  }
  await launch();
  await page.locator('.sidebar nav').getByRole('button', { name: '自动化任务' }).click();
  const tasks = page.getByRole('region', { name: '自动化任务', exact: true });
  await tasks.getByRole('button', { name: '已结束', exact: true }).click();
  await tasks.getByRole('button', { name: /自动核对交付证据/ }).click();
  await expect(tasks.locator('.task-run').getByText('已完成', { exact: true })).toHaveCount(2);
  const runs = await invoke('automation_tasks', {
    request: { action: 'runs', id: automation.task },
  });
  assert.equal(runs.length, 2);
  assert.equal(runs[0].id, automation.run);
  assert.equal(runs[0].session, automation.session);
  assert.equal(prompts.length, previousCount);
  const decisions = await invoke('model_history_open', { id: thread.id });
  const byQuestion = (question) => {
    const matches = decisions.filter((turn) => turn.question === question);
    assert.equal(matches.length, 1, question);
    return matches[0];
  };
  assert.equal(JSON.parse(byQuestion(goal).receipts.library_receipt).count, 2);
  assert.equal(byQuestion('验收拟建本案待办').receipts.task, '已添加到本案待办');
  assert.equal(byQuestion('验收新增本案工作记录').receipts.record, '已拒绝，未保存');
  assert.equal(byQuestion('验收安排核对日程').receipts.event, '已添加到本案日程');
  assert.ok(
    byQuestion('验收本地澄清').steps.some((s) => s.detail.includes('付款、签收、仅限验收批次')),
  );
  assert(
    byQuestion('验收手动选用').steps.some(
      (s) =>
        s.label === '加载技能' &&
        s.detail.includes('单次验证方法') &&
        s.skillUse?.base?.id === method.id &&
        s.skillUse.via === 'selected',
    ),
  );
  const receipt = byQuestion('验收检索签收异议').steps.find((s) => s.source?.id === pdfFile.id);
  assert.equal(receipt.source.quote, objection);
  assert.equal(receipt.source.page, 3);
  const recall = byQuestion('验收查对话中的范围').steps.flatMap((s) => s.history ?? []);
  assert.equal(recall.length, 1);
  assert.equal(recall[0].quote, '已明确核对范围');
  assert.equal(recall[0].session, thread.id);
  assert.equal(decisions[recall[0].turn].question, '验收本地澄清');
  const restored = (await invoke('model_history_list')).find((s) => s.id === thread.id);
  assert.equal(
    (
      await invoke('model_status', {
        provider: restored.provider,
        connection: restored.connection,
        caseId: id,
        session: thread.id,
      })
    ).model,
    'fixture-task',
  );
  assert.equal(
    await invoke('personal_wechat', { request: { action: 'message_status', id: draftId } }),
    'canceled',
  );
  console.log(
    'PASS: restarted after the answer commit, recovered the exact task and session without another model call.',
  );
  await page.keyboard.press('Escape');
  await page
    .locator('.sidebar nav')
    .getByRole('button', { name: '案件', exact: true })
    .first()
    .click();
  await page.getByText('示例 · 借款合同纠纷', { exact: true }).first().click();
  await page.getByRole('tab', { name: '案件助手', exact: true }).click();
  const reopenedCase = page.getByRole('tabpanel', { name: '案件助手', exact: true });
  await reopenedCase.getByRole('button', { name: '开始新话题' }).click();
  const freshPrompt = reopenedCase.getByLabel('普通对话问题');
  await freshPrompt.fill('/核对意见书底本');
  await reopenedCase.getByRole('option', { name: /核对意见书底本/ }).click();
  await freshPrompt.fill('用意见书空白模板新建文件');
  await reopenedCase.getByRole('button', { name: '发送给自定义模型服务' }).click();
  await reopenedCase.getByRole('button', { name: '打开资料库' }).click();
  const collection = page.getByRole('dialog', { name: '资料库' });
  await expect(collection.getByLabel('搜索资料')).toHaveValue('意见书空白模板');
  await expect(collection).toContainText('意见书空白模板');
  await collection.getByRole('button', { name: '新建', exact: true }).click();
  const makeFile = page.getByRole('dialog', { name: '从底本新建文件' });
  await makeFile.getByLabel('新文件名').fill('新案底稿.docx');
  await makeFile.getByRole('button', { name: '确认新建' }).click();
  await expect(makeFile).toContainText('已创建并存入案件材料');
  const filed = (await invoke('load_workspace')).materials.filter(
    (f) => f.caseId === id && f.name === '新案底稿.docx',
  );
  assert.equal(filed.length, 1);
  const stored = await invoke('open_word_document', {
    source: { kind: 'caseMaterial', caseId: id, id: filed[0].id },
  });
  assert.deepEqual(Buffer.from(stored.content, 'base64'), Buffer.from(originalBytes));
  assert.equal(prompts.length, previousCount + 1);
  console.log(
    'PASS: explicit copy kept the exact original. The selected skill went through the model.',
  );
  await makeFile.getByRole('button', { name: '关闭', exact: true }).click();
  await reopenedCase.getByRole('button', { name: '开始新话题' }).click();
  await freshPrompt.fill('/核对意见书底本');
  await reopenedCase.getByRole('option', { name: /核对意见书底本/ }).click();
  await freshPrompt.fill('验收以本案待办改写意见书');
  await reopenedCase.getByRole('button', { name: '发送给自定义模型服务' }).click();
  await reopenedCase.getByRole('button', { name: '允许并预览' }).click();
  const share = reopenedCase.getByRole('region', { name: '选择要发送的摘录' });
  await expect(share).toContainText(originalParagraphs.at(-1));
  await share.getByRole('checkbox').check();
  await share.getByRole('button', { name: '发送 1 项摘录' }).click();
  await reopenedCase.getByRole('button', { name: '仅允许这一次' }).click();
  const composition = reopenedCase.getByRole('region', { name: '文书草稿 意见书核对稿.docx' });
  await composition.getByRole('button', { name: /核对 1 处改写/ }).click();
  await expect(composition.locator('ins')).toContainText('核对示例借条与转账材料');
  const draftName = '意见书核对稿.docx';
  const matchingDrafts = async () =>
    (await invoke('load_workspace')).materials.filter(
      (f) => f.caseId === id && f.name === draftName,
    );
  assert.equal((await matchingDrafts()).length, 0);
  const saveDraft = composition.getByRole('button', { name: '确认另存到本案' });
  await expect(saveDraft).toBeDisabled();
  await composition.getByRole('checkbox').check();
  await saveDraft.click();
  await expect(composition).toContainText('已存入案件材料');
  const results = await matchingDrafts();
  assert.equal(results.length, 1);
  const savedDraft = await invoke('open_word_document', {
    source: { kind: 'caseMaterial', caseId: id, id: results[0].id },
  });
  const resultXml = strFromU8(
    unzipSync(Buffer.from(savedDraft.content, 'base64'))['word/document.xml'],
  ).replace(/<[^>]*>/g, '');
  assert(
    resultXml.includes('核对示例借条与转账材料') &&
      resultXml.includes(originalParagraphs.at(-1)) &&
      !resultXml.includes(originalParagraphs[0]),
  );
  assert.equal(readFileSync(template, 'utf8'), '替换原始来源以证实从库取件');
  assert.equal(prompts.length, previousCount + 4);
  assert(!JSON.stringify(prompts.slice(previousCount)).includes('绝不外发'));
  console.log(
    'PASS: separate session approved a library excerpt, combined it with case tasks and reviewed actual Word changes before saving.',
  );
  const previousControls = prompts.length;
  await reopenedCase.getByRole('button', { name: '开始新话题' }).click();
  await freshPrompt.fill('/goal ' + controlGoal);
  await reopenedCase.getByRole('button', { name: '发送给自定义模型服务' }).click();
  const goalBar = reopenedCase.getByRole('region', { name: '会话目标' });
  await expect(goalBar).toContainText(controlGoal);
  await freshPrompt.fill(correction);
  await reopenedCase.getByRole('button', { name: '补充当前任务' }).click();
  const queue = reopenedCase.getByRole('region', { name: '待发送消息' });
  await expect(queue).toContainText('当前补充 1');
  await freshPrompt.fill(queuedQuestion);
  await freshPrompt.press('Enter');
  await expect(queue).toContainText('排队 1');
  await freshPrompt.fill('未发出的本案草稿');
  if (process.env.ANJIAN_VERIFY_SCREENSHOTS)
    await page.screenshot({ path: join(testParent, 'controls.png') });
  releaseControl();
  await expect(reopenedCase.locator('.ca-answer')).toHaveCount(2, { timeout: 20000 });
  await expect(reopenedCase.locator('.ca-answer').first()).toContainText('未查阅当事人');
  await expect(reopenedCase.locator('.ca-answer').last()).toContainText('排队问题已处理');
  await expect(reopenedCase.getByLabel('继续追问')).toHaveValue('未发出的本案草稿');
  assert.equal(prompts.length, previousControls + 3);
  await goalBar.getByRole('button', { name: '暂停目标' }).click();
  await expect(goalBar).toContainText('已暂停');
  await goalBar.getByRole('button', { name: '继续目标' }).click();
  await goalBar.getByRole('button', { name: '结束目标' }).click();
  await expect(goalBar).toContainText('已结束');
  console.log(
    'PASS: live API stream accepted a correction before executing a stale operation and dispatched one queued follow-up without clobbering typed text.',
  );
  await reopenedCase.getByLabel('继续追问').fill('');
  await reopenedCase.getByRole('button', { name: '开始新话题' }).click();
  await verifyDirectory(reopenedCase, freshPrompt, root, exe, pid, prompts);
  await verifyReconnect(reopenedCase);
  await verifyRounds(reopenedCase);
  await verifyLocalHistory(reopenedCase);
  await verifyHistoryImport(reopenedCase);
  await verifySettings(reopenedCase);
  await verifyMaskedChat(reopenedCase);
  await verifyEvidence({ chat: reopenedCase, id, root, exe, pid, prompts, invoke });
  await verifyRetained(reopenedCase, id);
  await verifyWorkspace({ chat: reopenedCase, root, exe, pid, prompts });
  await verifyBundle({ chat: reopenedCase, root, exe, pid, prompts, proofPdf });
  if (process.argv.includes('--office'))
    await verifyOffice({ chat: reopenedCase, root, exe, pid, id, invoke, prompts });
  if (process.argv.includes('--public')) await verifyPublicWeb(reopenedCase);
  await verifyWorkBoard({ chat: reopenedCase, prompts, invoke });
  await verifyConnectors({ chat: reopenedCase, prompts, invoke, id });
  await verifyPanels({ chat: reopenedCase, id, root, exe, pid, prompts, invoke });
  await verifyAside({ chat: reopenedCase, prompts, invoke });
} finally {
  releaseControl();
  releaseBoard();
  releaseAside();
  finishFirstAnswer();
  blocker.close();
  if (page)
    try {
      await invoke('quit_app');
    } catch {}
  if (pid)
    spawnSync(
      'pwsh',
      [
        '-NoProfile',
        '-NonInteractive',
        '-File',
        resolve('tests/native/stop-hidden.ps1'),
        '-TaskPid',
        String(pid),
        '-ExpectedExecutable',
        exe,
      ],
      { windowsHide: true },
    );
  if (browser) await browser.close().catch(() => {});
  if (hostedRunner) setHostedPolicy(false);
  await new Promise((ok) => loopback.close(ok));
}
