import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';

const report = readFileSync('tests/native/fixtures/sample-report.docx');
const snapshot = {
  content: report.toString('base64'),
  digest: createHash('sha256').update(report).digest('hex'),
  comments: [],
};
const inspector = (page: Page) => page.getByRole('complementary', { name: '本案资料栏' });
const composer = (page: Page) => page.getByLabel('向案件助手提问');
const word = (page: Page, name: string) =>
  page.getByRole('dialog', { name: 'Word 文档 · ' + name, exact: true });
const calls = (page: Page) =>
  page.evaluate(
    () => Reflect.get(window, 'researchCalls') as { name: string; args: Record<string, unknown> }[],
  );

test.describe.configure({ timeout: 90_000 });
test.beforeEach(async ({ page }) => {
  await page.addInitScript((value) => Reflect.set(window, 'wordSnapshot', value), snapshot);
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&newUser&wordPreview');
});

async function expectDocx(pane: Locator) {
  await expect(pane).toBeVisible();
  expect(await pane.evaluate((el) => el.matches(':modal'))).toBe(false);
  await expect(pane.getByRole('combobox', { name: '文档缩放' })).toBeVisible({ timeout: 45_000 });
  await expect(pane.getByText('Sample for local archive test.').first()).toBeAttached();
}

async function expectSideBySide(page: Page, pane: Locator) {
  const chat = (await page.locator('.dsh').boundingBox())!;
  const doc = (await pane.boundingBox())!;
  expect(chat.x + chat.width).toBeLessThanOrEqual(doc.x + 1);
  expect(doc.x + doc.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
  expect(doc.width).toBeGreaterThan(300);
  await expect(composer(page)).toBeInViewport();
}

test('从案卷打开 Word，可边读边写提问、调整分栏、切回案卷并恢复文档', async ({ page }) => {
  const files = inspector(page);
  await files.getByRole('button', { name: /查看本案材料/ }).click();
  await files.getByRole('button', { name: '查看验收条件.docx' }).click();
  const pane = word(page, '验收条件.docx');
  await expectDocx(pane);
  await expectSideBySide(page, pane);
  await expect(files).toBeHidden();
  await expect(pane.getByRole('button', { name: '编辑', exact: true })).toBeEnabled();
  await composer(page).fill('核对签收时间');
  await page.screenshot({ path: test.info().outputPath('side-by-side.png') });
  const split = page.getByRole('separator', { name: '调整对话与文档宽度' });
  const initial = (await pane.boundingBox())!.width;
  await split.press('ArrowLeft');
  await expect.poll(async () => (await pane.boundingBox())!.width).toBeGreaterThan(initial + 20);

  const toggle = page.getByRole('button', { name: '案卷', exact: true });
  await toggle.click();
  await expect(files).toBeVisible();
  await expect(pane).toBeHidden();
  await toggle.click();
  await expectDocx(pane);
  await pane.getByRole('button', { name: '关闭 Word 文档' }).click();
  await expect(pane).toBeHidden();
  await expect(split).toBeHidden();
  await expect(files).toBeVisible();
  await expect(composer(page)).toHaveValue('核对签收时间');
  expect(
    (await calls(page)).filter((c) => c.name === 'dsh_dispatch' && c.args.type === 'query'),
  ).toEqual([]);
});

test('并排阅读时主动放大再还原，未保存的修改仅确认一次，取消、放弃和保存后可重开', async ({
  page,
}) => {
  const files = inspector(page);
  await files.getByRole('button', { name: /查看本案材料/ }).click();
  const open = files.getByRole('button', { name: '查看验收条件.docx' });
  await open.click();
  const pane = word(page, '验收条件.docx');
  await expectDocx(pane);
  await pane.getByLabel('专注文档，隐藏其他面板').click();
  await expect(page.locator('.word-pane:modal')).toHaveCount(1);
  await pane.getByLabel('恢复并排阅读').click();
  await expectSideBySide(page, pane);
  async function edit() {
    await pane.getByRole('button', { name: '编辑', exact: true }).click();
    await pane
      .locator('[contenteditable=true]')
      .filter({ hasText: 'Sample for local archive test.' })
      .first()
      .click();
    await page.keyboard.press('Control+End');
    await page.keyboard.insertText(' 已核对。');
    await expect(pane.getByText('未保存', { exact: true })).toBeVisible();
  }
  const warning = page.getByRole('dialog', { name: '文档中有未保存的修改' });
  await edit();
  await pane.getByLabel('关闭 Word 文档').click();
  await warning.getByText('继续编辑').click();
  await expect(pane.getByText('未保存', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '案卷', exact: true }).click();
  await warning.getByText('放弃修改并关闭').click();
  await expect(files).toBeVisible();
  await expect(warning).toHaveCount(0);
  await open.click();
  await expectDocx(pane);
  await expect(pane).not.toContainText('已核对');
  await edit();
  await pane.getByLabel('关闭 Word 文档').click();
  await warning.getByText('保存并继续').click();
  await expect(pane).toHaveCount(0);
  await expect(warning).toHaveCount(0);
  await open.click();
  await expect(pane).toContainText('已核对。', { timeout: 15000 });
});

test('@ 引用打开同一份 Word，窄屏上下共存，关闭后保留草稿、引用和收起状态', async ({ page }) => {
  await inspector(page).getByRole('button', { name: '收起案情栏' }).click();
  const ask = composer(page);
  await ask.fill('@');
  await page.getByRole('option').filter({ hasText: '验收条件.docx' }).click();
  const chip = page.getByTitle('预览 验收条件.docx');
  await chip.click();
  const pane = word(page, '验收条件.docx');
  await expectDocx(pane);
  await expectSideBySide(page, pane);
  await ask.fill('请对照');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(ask).toHaveValue('请对照');
  await page.screenshot({ path: test.info().outputPath('narrow.png') });
  await expect
    .poll(async () => {
      const chat = (await page.locator('.dsh').boundingBox())!;
      const doc = (await pane.boundingBox())!;
      return chat.y + chat.height <= doc.y + 1 || doc.y + doc.height <= chat.y + 1;
    })
    .toBe(true);
  await expect(pane).toBeInViewport({ ratio: 0.98 });
  await expect(ask).toBeInViewport();
  await ask.fill('请对照验收条件');
  await pane.getByRole('button', { name: '关闭 Word 文档' }).click();
  await expect(pane).toBeHidden();
  await expect(inspector(page)).toBeHidden();
  await expect(ask).toHaveValue('请对照验收条件');
  await expect(chip).toBeVisible();
  await page.setViewportSize({ width: 1600, height: 1000 });
  await expect(inspector(page)).toBeHidden();
  expect(
    (await calls(page)).filter((c) => c.name === 'open_word_document').map((c) => c.args.source),
  ).toEqual([{ kind: 'caseMaterial', caseId: 'case-fixture', id: 'file-a' }]);
});

test('旧版 DOC 只读显示超过摘录上限的完整正文，仍能选择外部打开', async ({ page }) => {
  const files = inspector(page);
  await files.getByRole('button', { name: /查看本案材料/ }).click();
  await files.getByRole('button', { name: '查看旧版验收单.doc' }).click();
  const pane = word(page, '旧版验收单.doc');
  await expect(pane.getByText('只读', { exact: true })).toBeVisible();
  const text = pane.getByRole('article');
  await expect(text).toContainText('旧版签收记录');
  await expect(text).toContainText('末段：全部验收完毕');
  await text.evaluate((el) => (el.scrollTop = el.scrollHeight));
  expect(await text.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await expectSideBySide(page, pane);
  await expect(pane.getByRole('button', { name: /^(编辑|保存)$/ })).toHaveCount(0);
  await expect(pane.locator('[contenteditable=true]')).toHaveCount(0);
  await pane.getByRole('button', { name: '文件操作' }).click();
  await expect(pane.getByRole('menuitem', { name: '用默认应用打开' })).toBeVisible();
  await composer(page).fill('核实末段');
  await pane.getByRole('button', { name: '关闭 Word 文档' }).click();
  await expect(composer(page)).toHaveValue('核实末段');
  expect((await calls(page)).some((c) => c.name === 'save_word_document')).toBe(false);
});

test('会话生成的 DOCX 可以直接预览该版本，外部打开须单独点击', async ({ page }) => {
  const ask = composer(page);
  await ask.fill('制作隔离样案报告');
  await ask.press('Enter');
  await expect(page.locator('.dsh-answer')).toContainText('测试答复');
  await page.evaluate(() => {
    const emit = Reflect.get(window, 'emitAgentEvent');
    emit({
      type: 'entry',
      kind: 'artifacts',
      paths: ['样案报告.docx'],
      time: Date.now(),
    });
    emit({
      type: 'entry',
      kind: 'assistant',
      text: '请查阅 [样案报告.docx](样案报告.docx)。',
      time: Date.now(),
    });
  });
  const card = page.getByRole('group', { name: '样案报告.docx' });
  await card.getByRole('button', { name: '预览' }).click();
  const pane = word(page, '样案报告.docx');
  await expectDocx(pane);
  await expectSideBySide(page, pane);
  await expect(pane.getByText('只读', { exact: true })).toBeVisible();
  await expect(pane.getByRole('button', { name: /^(编辑|保存)$/ })).toHaveCount(0);
  await ask.fill('请补充结论');
  const actions = async () =>
    (await calls(page))
      .filter((c) => c.name === 'dsh_output' && c.args.action !== 'inspect')
      .map((c) => c.args.action);
  expect(await actions()).toEqual(['previewWord']);
  expect(
    (await calls(page)).some((c) =>
      ['open_word_document', 'archive_assistant_output'].includes(c.name),
    ),
  ).toBe(false);
  await pane.getByRole('button', { name: '关闭 Word 文档' }).click();
  await expect(ask).toHaveValue('请补充结论');
  await page.locator('.dsh-answer').getByRole('button', { name: '样案报告.docx' }).click();
  await expectDocx(pane);
  await expectSideBySide(page, pane);
  await pane.getByRole('button', { name: '关闭 Word 文档' }).click();
  await expect(ask).toHaveValue('请补充结论');
  await card.getByRole('button', { name: /打开/ }).click();
  await expect.poll(actions).toEqual(['previewWord', 'previewWord', 'open']);
});
