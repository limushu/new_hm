import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { join } from 'node:path';
const btn = (target, name) => target.getByRole('button', { name, exact: true });
export async function verifyCompanion({ chat, dialog, prompts }) {
  const start = prompts.length;
  await btn(chat, '核对分工 · 1 人 · 1 步').click();
  await expect(dialog.getByLabel('任务要求 1')).toHaveValue('核对起止地点与票面日期K832');
  await dialog.getByLabel('由我放行').check();
  await btn(dialog, '添加步骤').click();
  await dialog.getByLabel('任务要求 2').fill('办理时不要外发的样本U721');
  await dialog.getByLabel('由我放行').last().check();
  await btn(dialog, '核对发送范围').click();
  await btn(dialog, '确认启动 2 步').click();
  const run = dialog.getByRole('article', { name: '任务 差旅核对K832' });
  await btn(run, '浏览器配对').click();
  const host = chat.page().getByRole('dialog', { name: '浏览器配对', exact: true });
  const browser = await chromium.launch({
    channel: 'msedge',
    headless: true,
    args: ['--no-proxy-server', '--disable-background-networking'],
  });
  try {
    let endpoint;
    const api = (body, headers = {}) =>
      fetch(endpoint + 'v1/task', {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/json', 'x-anjian-client': '1', ...headers },
        body: JSON.stringify(body),
      });
    async function pair(name, control, width) {
      await btn(host, '生成一次性配对码').click();
      const codeNode = host.getByLabel('一次性配对码');
      await expect(codeNode).toBeVisible();
      const code = await codeNode.textContent();
      endpoint = await host.getByLabel('进度页地址').textContent();
      assert(/^http:\/\/127\.0\.0\.1:\d+\/$/.test(endpoint));
      const pairing = { type: 'pair', code, name };
      assert.equal((await api(pairing, { origin: 'https://example.org' })).status, 403);
      assert.equal((await api(pairing, { 'x-anjian-client': '0' })).status, 403);
      assert.equal((await api({ type: 'resume', token: '' })).status, 400);
      assert.equal((await fetch(endpoint + '?other=1')).status, 403);
      assert.equal((await fetch(endpoint + 'v1/task')).status, 404);
      const client = await browser.newPage({
        viewport: { width, height: 740 },
        colorScheme: control ? 'dark' : 'light',
      });
      await client.goto(endpoint);
      const error = client.locator('#notice');
      await client.getByLabel('浏览器名称').fill(name);
      await client.getByLabel('一次性配对码').fill(code);
      const receipt = client.waitForResponse((r) => r.url() === endpoint + 'v1/task');
      await btn(client, '请求连接').click();
      const data = await (await receipt).json();
      assert.equal(data.type, 'paired');
      await expect(error).toContainText('等待主窗口');
      assert.equal((await api(pairing)).status, 403);
      const token = data.token;
      const watch = () => api({ type: 'watch', token });
      assert.deepEqual(await (await watch()).json(), { type: 'pending' });
      const device = host.getByRole('region', { name: '连接 ' + name });
      await expect(device.getByLabel('连接校验码')).toHaveText(data.challenge, { timeout: 8000 });
      await expect(btn(device, '允许查看进度')).toBeDisabled();
      await device.getByLabel('两处六位数相同').check();
      if (control) await device.getByLabel(/允许暂停后续/).check();
      await btn(device, control ? '允许查看与控制' : '允许查看进度').click();
      await expect(device).toContainText('在线');
      await expect(client.locator('#steps li')).toHaveCount(2, { timeout: 10000 });
      await expect(client.locator('#steps li').first()).toContainText('待放行');
      const view = await (await watch()).json();
      assert.equal(view.snapshot.control, control);
      assert.equal((await api({ type: 'watch', token, session: 'other' })).status, 400);
      const body = JSON.stringify(view) + (await client.locator('body').innerText());
      for (const s of ['起止地点', '另案', 'K832', 'U721', 'Q817', 'M835', code, token])
        assert(!body.includes(s));
      assert(
        await client.evaluate(
          () =>
            document.body.scrollWidth <= innerWidth &&
            localStorage.length === 0 &&
            sessionStorage.length === 0,
        ),
      );
      if (process.env.ANJIAN_VERIFY_SCREENSHOTS)
        await client.screenshot({
          path: join(process.env.ANJIAN_NATIVE_VERIFY_DIR, 'companion-' + width + '.png'),
        });
      return { client, device, watch, token, revision: view.snapshot.revision };
    }
    const a = await pair('只读窗口', false, 320);
    await expect(btn(a.client, '停止全部')).not.toBeVisible();
    assert.equal((await api({ type: 'pause', token: a.token, revision: a.revision })).status, 403);
    const b = await pair('经办窗口', true, 760);
    await btn(b.client, '暂停后续').click();
    await btn(b.client, '确认暂停').click();
    await expect(b.client.locator('#notice')).toContainText('已暂停', { timeout: 9000 });
    await expect(a.client.locator('#notice')).toContainText('已暂停', { timeout: 9000 });
    assert.equal((await api({ type: 'pause', token: b.token, revision: b.revision })).status, 409);
    await btn(b.client, '停止第 2 步').click();
    await btn(b.client, '取消').click();
    await expect(a.client.locator('#steps li').last()).toContainText('待放行');
    await btn(b.client, '停止第 2 步').click();
    await btn(b.client, '确认停止').click();
    await expect(a.client.locator('#steps li').last()).toContainText('已停止', { timeout: 9000 });
    await btn(a.device, '断开连接').click();
    await expect(a.device).toHaveCount(0);
    await expect(a.client.locator('#notice')).toContainText('撤销', { timeout: 9000 });
    assert.equal((await a.watch()).status, 403);
    await host.getByRole('button', { name: /断开所有任务/ }).click();
    await btn(host, '确认全部断开').click();
    await expect(b.device).toHaveCount(0);
    await btn(host, '关闭').click();
    await expect(run.locator('li').first()).toContainText('待放行');
    await expect(run.locator('li').last()).toContainText('已停止');
    await expect(btn(run, '继续调度')).toBeVisible();
    await expect
      .poll(
        () =>
          fetch(endpoint).then(
            () => false,
            () => true,
          ),
        { timeout: 6000 },
      )
      .toBe(true);
    await btn(run, '停止全部').click();
    await btn(run, '确认停止全部').click();
    await btn(dialog, '关闭').click();
    assert.equal(prompts.length, start);
    console.log(
      'PASS: two isolated Edge clients paired with one live Windows job, bounded status events, pause and single stop, viewer and stale refusals, individual and global revoke and listener shutdown.',
    );
  } finally {
    await browser.close();
  }
}
