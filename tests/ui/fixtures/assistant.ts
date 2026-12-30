import { expect, type Page } from '@playwright/test';

export const composer = (page: Page) => page.getByLabel('向案件助手提问');

export const readAnswers = (page: Page) =>
  page.evaluate(() =>
    Reflect.get(window, 'researchCalls')
      .filter(
        (c: { name: string; args?: { type?: string } }) =>
          c.name === 'dsh_dispatch' && c.args?.type === 'answer',
      )
      .map((c: { args: unknown }) => c.args),
  );

export async function agentQueries(page: Page) {
  return page.evaluate(() =>
    (
      Reflect.get(window, 'researchCalls') as {
        name: string;
        args: { type: string; id: string; text: string };
      }[]
    )
      .filter((v) => v.name === 'dsh_dispatch' && v.args.type === 'query')
      .map((v) => v.args),
  );
}
export async function project(page: Page, event: Record<string, unknown>) {
  await page.evaluate((e) => Reflect.get(window, 'emitAgentEvent')(e), event);
}
export async function openFixture(page: Page) {
  await page.goto('/tests/ui/fixtures/research.html?agent&embedded&newUser');
  const input = composer(page);
  await input.fill('开始隔离测试');
  await input.press('Enter');
  await expect(page.locator('.dsh-answer')).toContainText('测试答复');
  await page.evaluate(() => Reflect.set(window, 'holdQuery', true));
  return input;
}
