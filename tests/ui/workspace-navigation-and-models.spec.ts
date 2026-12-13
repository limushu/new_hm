import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

test.describe.configure({ timeout: 90_000 });

test('从全页或侧页进入主导航，取消或保存名称后再前往目标', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/?preview=1', { waitUntil: 'domcontentloaded' });
  const nav = page.locator('.sidebar nav');
  const detail = page.getByRole('region', { name: '案件详情' });
  await nav.getByRole('button', { name: '案件', exact: true }).click();
  await page.locator('.case-card').first().click();
  await nav.getByRole('button', { name: '设置' }).click();
  await expect(detail).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '外观' })).toBeVisible();
  await nav.getByRole('button', { name: '案件', exact: true }).click();
  await page.locator('.case-card').first().click();
  await page.getByRole('button', { name: '收起为侧页' }).click();
  const title = detail.getByLabel('案件名称');
  await title.fill('改名后返回案件看板');
  await nav.getByRole('button', { name: '设置' }).click();
  const guard = page.getByRole('dialog', { name: '离开前保存修改？' });
  await guard.getByRole('button', { name: '取消', exact: true }).click();
  await expect(title).toHaveValue('改名后返回案件看板');
  await nav.getByRole('button', { name: '案件', exact: true }).click();
  await guard.getByRole('button', { name: '保存并离开' }).click();
  await expect(detail).toHaveCount(0);
  await expect(page.locator('.case-card').filter({ hasText: '改名后返回案件看板' })).toBeVisible();
});

async function desktopPreview(page: Page, documentContent: string | null = null) {
  await page.addInitScript(
    (content) =>
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          invoke: async (name: string, args: unknown) => {
            if (content && name === 'open_word_document')
              return {
                content: Reflect.get(window, 'savedWord') || content,
                digest: Reflect.get(window, 'savedWord') ? 'edited' : 'original',
                comments: [],
              };
            if (content && name === 'save_word_document') {
              Reflect.set(window, 'savedWord', (args as { content: string }).content);
              return 'edited';
            }
            if (name === 'model_catalog') return [];
            if (name === 'research_status') return { installed: false, configured: false };
            if (name === 'research_model_profile' || name === 'research_thread') return null;
            if (name === 'model_history_list') return [];
            if (name === 'model_status') return { status: 'closed', connection: null, model: null };
            if (name === 'plugin:event|listen' || name === 'plugin:event|unlisten') return 0;
            const { previewCommand } = await import('/src/services/preview.ts');
            const data = await previewCommand(name, args);
            if (content && name === 'load_workspace')
              return {
                ...data,
                materials: [
                  ...data.materials,
                  ...data.cases.map((c: { id: string }) => ({
                    id: 'word-' + c.id,
                    caseId: c.id,
                    name: '导航样件.docx',
                    kind: 'file',
                    size: 1024,
                    notes: '',
                    createdAt: '2026-12-01',
                    deletedAt: null,
                    recordId: null,
                    proceedingId: null,
                    parentId: null,
                  })),
                ],
              };
            return data;
          },
          transformCallback: () => 1,
          unregisterCallback: () => {},
        },
      }),
    documentContent,
  );
}
test('笔记本今天侧栏固定助手入口，最近案件在独立区域滚动', async ({ page }) => {
  await desktopPreview(page);
  await page.setViewportSize({ width: 1093, height: 575 });
  await page.goto('/?preview=1');
  const trigger = page.locator('.sidebar-bottom').getByRole('button', { name: '案件助手' });
  await expect(trigger).toBeInViewport({ ratio: 1 });
  const box = await trigger.boundingBox();
  const context = page.locator('.sidebar-context');
  await expect
    .poll(() => context.evaluate((n) => n.scrollHeight - n.clientHeight))
    .toBeGreaterThan(0);
  await context.evaluate((n) => (n.scrollTop = n.scrollHeight));
  expect((await trigger.boundingBox())!.y).toBe(box!.y);
  await trigger.click();
  await expect(page.getByRole('dialog', { name: '案件助手', exact: true })).toBeVisible();
});

test('文档仍在侧边编辑时，导航可取消，也可将修改写入原材料后再离开', async ({ page }) => {
  const sample = readFileSync('tests/native/fixtures/sample-report.docx').toString('base64');
  await desktopPreview(page, sample);
  await page.setViewportSize({ width: 1700, height: 920 });
  await page.goto('/?preview=1', { waitUntil: 'domcontentloaded' });
  const nav = page.locator('.sidebar nav');
  await nav.getByRole('button', { name: '案件', exact: true }).click();
  await page.locator('.case-card').first().click();
  await page.getByRole('tab', { name: '案件助手', exact: true }).click();
  const panel = page.getByRole('complementary', { name: '本案资料栏' });
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: /^材料\s*1$/ }).click();
  await panel.getByRole('button', { name: '查看导航样件.docx' }).click();
  await panel.getByRole('button', { name: '打开 Word 文档' }).click();
  const word = page.getByRole('dialog', { name: 'Word 文档 · 导航样件.docx' });
  await word.getByRole('button', { name: '编辑', exact: true }).click();
  const body = word
    .locator('[contenteditable=true]')
    .filter({ hasText: 'Sample for local archive test.' })
    .first();
  await body.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText('导航验收');
  await nav.getByRole('button', { name: '设置' }).click();
  const guard = page.getByRole('dialog', { name: '文档中有未保存的修改' });
  await guard.getByRole('button', { name: '继续编辑' }).click();
  await expect(body).toContainText('导航验收');
  await nav.getByRole('button', { name: '设置' }).click();
  await guard.getByRole('button', { name: '保存并继续' }).click();
  await expect(page.getByRole('heading', { name: '外观' })).toBeVisible();
  await expect(word).toHaveCount(0);
  expect(await page.evaluate(() => !!Reflect.get(window, 'savedWord'))).toBe(true);
});

for (const theme of ['light', 'dark']) {
  test(`首轮和追问均能区分两侧气泡，${theme}主题`, async ({ page }, info) => {
    await page.setViewportSize({ width: theme === 'dark' ? 1366 : 390, height: 768 });
    await page.goto('/tests/ui/fixtures/research.html?newUser');
    await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme);
    await page.getByRole('button', { name: '案件助手', exact: true }).click();
    const chat = page.getByRole('region', { name: 'DeepSeek普通对话' });
    await chat.getByLabel('普通对话问题').fill('哪些材料可以证明签收？');
    await chat.getByRole('button', { name: '发送给DeepSeek' }).click();
    await expect(chat.locator('.ca-answer-bubble')).toContainText('第二段。');
    await chat.getByLabel('继续追问').fill('请再列一项。');
    await chat.getByRole('button', { name: '发送给DeepSeek' }).click();
    await expect(chat.locator('.ca-turn')).toHaveCount(2);
    for (const turn of await chat.locator('.ca-turn').all()) {
      const question = turn.locator('.ca-question');
      const answer = turn.locator('.ca-answer-bubble');
      await expect(answer).toHaveCSS('border-top-style', 'solid');
      await expect(question).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      expect((await answer.boundingBox())!.x).toBeLessThan((await question.boundingBox())!.x);
    }
    await chat.screenshot({ path: info.outputPath('conversation.png') });
  });
}

test('模型配置从本案进入对应服务，可返回目录查看连接并用已存密钥选模型', async ({ page }, info) => {
  await page.setViewportSize({ width: 1100, height: 650 });
  await page.goto('/tests/ui/fixtures/research.html');
  await page.getByRole('button', { name: '案件助手', exact: true }).click();
  await page.getByRole('button', { name: /智合连接 ·/ }).click();
  await page.getByRole('button', { name: '切换模型与服务' }).click();
  await page.getByRole('button', { name: '连接设置', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '智合账号' })).toContainText('主站普通对话与研究');
  await page.getByRole('button', { name: '所有服务' }).click();
  const directory = page.locator('.model-settings-dialog');
  await expect(directory.getByRole('region', { name: '主办模型' }).getByRole('button')).toHaveCount(
    4,
  );
  await expect(directory.getByRole('region', { name: '法律研究' }).getByRole('button')).toHaveCount(
    2,
  );
  await directory.screenshot({ path: info.outputPath('model-settings.png') });
  await directory.getByRole('button', { name: /DeepSeek.*已连接/ }).click();
  const editor = page.getByRole('dialog', { name: 'DeepSeek', exact: true });
  await expect(editor.getByLabel('API 密钥')).toHaveValue('');
  await editor.getByRole('button', { name: '读取可用模型' }).click();
  await editor.getByRole('combobox', { name: '选择模型' }).click();
  await page.getByRole('option', { name: 'fixture-review', exact: true }).click();
  await editor.getByRole('button', { name: '验证并保存' }).click();
  await expect(editor).toHaveCount(0);
  expect(
    await page.evaluate(
      () =>
        Reflect.get(window, 'researchCalls')
          .filter((v: { name: string }) => v.name === 'research_model_save')
          .at(-1)?.args,
    ),
  ).toEqual({ provider: 'deepseek', token: '', model: 'fixture-review' });
});
