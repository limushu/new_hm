import { expect, test, type Page } from '@playwright/test';

async function mobileRuntime(page: Page, remote = false) {
  await page.addInitScript((remote) => {
    const forbidden = new Set([
      'autostart_status',
      'set_autostart',
      'get_update_status',
      'check_update',
      'install_update',
      'pick_materials',
      'pick_receipt_file',
      'save_ledger_with_receipt',
      'import_material_paths',
      'save_recording',
      'open_material',
      'export_material',
      'choose_backup_directory',
      'pick_restore_backup',
      'apply_restore_backup',
      'plugin:window|set_theme',
    ]);
    const callbacks = new Map<number, (event: unknown) => void>();
    let nextId = 0;
    Object.assign(window, {
      isTauri: true,
      mobileResumes: 0,
      forbiddenMobileCalls: [] as string[],
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
      __TAURI_INTERNALS__: {
        transformCallback: (callback: (event: unknown) => void) => {
          callbacks.set(++nextId, callback);
          return nextId;
        },
        unregisterCallback: (id: number) => callbacks.delete(id),
        invoke: async (name: string, args: unknown) => {
          if (forbidden.has(name)) {
            (window as unknown as { forbiddenMobileCalls: string[] }).forbiddenMobileCalls.push(
              name,
            );
            throw new Error(`Unsupported mobile command: ${name}`);
          }
          if (name === 'subsystem_manifest')
            return {
              version: 1,
              subsystems: [
                { id: 'host', state: 'ready', capabilities: remote ? ['remote-client'] : [] },
                { id: 'updates', state: 'unsupported', capabilities: [] },
                { id: 'maintenance', state: 'ready', capabilities: ['foreground-maintenance'] },
                { id: 'documents', state: 'unsupported', capabilities: [] },
                { id: 'recording', state: 'unsupported', capabilities: [] },
                { id: 'backup', state: 'ready', capabilities: ['local-backup'] },
              ],
            };
          if (name === 'resume_runtime') {
            (window as unknown as { mobileResumes: number }).mobileResumes++;
            return;
          }
          if (name === 'plugin:event|listen') return ++nextId;
          if (name === 'plugin:event|unlisten') return;
          if (name === 'run_backup')
            return {
              directory: '/isolated-mobile/backups/sample',
              createdAt: new Date().toISOString(),
              caseCount: 2,
              fileCount: 0,
            };
          // WebKit resolves imports in injected scripts against an internal URL.
          const { previewCommand } = await import(
            new URL('/src/services/preview.ts', location.origin).href
          );
          return previewCommand(name, args);
        },
      },
    });
  }, remote);
}

test('移动宿主保留本地备份和主题，隐藏桌面/尚未接入的系统入口', async ({ page }) => {
  await mobileRuntime(page);
  await page.goto('/?preview=1');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await expect(
    page.locator('#main-navigation nav').getByRole('button', { name: 'AI 助手' }),
  ).toHaveCount(0);
  await expect(page.getByLabel('开机启动')).toHaveCount(0);
  await expect(page.getByLabel('关闭窗口后留在托盘')).toHaveCount(0);
  await expect(page.getByLabel('日程系统通知')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '恢复备份', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '选择位置', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '检查更新', exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '版本', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '浅色', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.getByRole('button', { name: '立即备份', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('已备份 2 个案件');
  expect(
    await page.evaluate(
      () => (window as unknown as { forbiddenMobileCalls: string[] }).forbiddenMobileCalls,
    ),
  ).toEqual([]);
});

test('恢复前台触发维护，手机材料页保留业务操作但禁用上传和录音', async ({ page }) => {
  await mobileRuntime(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?preview=1');
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { mobileResumes: number }).mobileResumes))
    .toBeGreaterThan(0);
  const before = await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    return (window as unknown as { mobileResumes: number }).mobileResumes;
  });
  expect(
    await page.evaluate(() => (window as unknown as { mobileResumes: number }).mobileResumes),
  ).toBe(before);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { mobileResumes: number }).mobileResumes))
    .toBeGreaterThan(before);
  await page.getByRole('button', { name: '案件', exact: true }).click();
  await page.locator('.case-card').first().click();
  await page.getByRole('tab', { name: '材料', exact: true }).click();
  await expect(page.getByRole('button', { name: '录音', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: '添加材料', exact: true })).toBeDisabled();
  await expect(page.locator('.materials-panel')).not.toContainText('拖入');
  await expect(page.locator('.materials-panel')).toContainText('当前设备暂不支持添加文件');
  await page.getByRole('button', { name: '文件夹', exact: true }).click();
  await page.getByLabel('文件夹名称').fill('手机新建文件夹');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('.material-list')).toContainText('手机新建文件夹');
  expect(
    await page.evaluate(
      () => (window as unknown as { forbiddenMobileCalls: string[] }).forbiddenMobileCalls,
    ),
  ).toEqual([]);
});

test.describe('手机 AI 助手', () => {
  test.use({ hasTouch: true });
  test('手机主导航直接打开 AI 助手，竖屏横屏都不挤掉其他入口', async ({ page }, info) => {
    const relay: string[] = [];
    page.on('websocket', (socket) => {
      if (socket.url().includes('supabase.co')) relay.push(socket.url());
    });
    await mobileRuntime(page, true);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/?preview=1');
    const nav = page.locator('#main-navigation nav');
    const entry = nav.getByRole('button', { name: 'AI 助手', exact: true });
    await expect(entry).toBeVisible();
    const local = page.locator('.mobile-utilities').getByRole('button', { name: '本机助手' });
    await expect(local).toBeVisible();
    for (const [width, height] of [
      [320, 568],
      [390, 844],
      [844, 390],
    ]) {
      if (width !== 320) {
        await nav.getByRole('button', { name: '设置', exact: true }).tap();
        await page
          .getByRole('button', { name: width === 390 ? '浅色' : '深色', exact: true })
          .tap();
        await expect(page.locator('html')).toHaveAttribute(
          'data-theme',
          width === 390 ? 'light' : 'dark',
        );
        await nav.getByRole('button', { name: '今天', exact: true }).tap();
      }
      await page.setViewportSize({ width, height });
      await expect(entry).toBeVisible();
      const bounds = await nav.getByRole('button').evaluateAll((buttons) =>
        buttons.map((b) => {
          const { left, right, width, height } = b.getBoundingClientRect();
          return { left, right, width, height, overflow: b.scrollWidth - b.clientWidth };
        }),
      );
      for (const b of bounds) {
        expect(b.left).toBeGreaterThanOrEqual(0);
        expect(b.right).toBeLessThanOrEqual(width);
        expect(b.width).toBeGreaterThanOrEqual(44);
        expect(b.height).toBeGreaterThanOrEqual(44);
        expect(b.overflow).toBeLessThanOrEqual(1);
      }
      await expect(nav.getByRole('button')).toHaveText([
        '今天',
        '案件',
        'AI 助手',
        '联系对象',
        '回收站',
        '设置',
      ]);
      await page.screenshot({ path: info.outputPath('nav-' + width + '.png') });
      await entry.tap();
      const dialog = page.getByRole('dialog', { name: 'AI 助手 · 电脑' });
      await expect(dialog.getByText('拍摄配对码')).toBeVisible();
      await expect(dialog.getByText('输入文字配对码')).toBeVisible();
      await page.screenshot({ path: info.outputPath('setup-' + width + '.png') });
      await dialog.getByRole('button', { name: '关闭', exact: true }).tap();
      await expect(dialog).toHaveCount(0);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await nav.getByRole('button', { name: '设置', exact: true }).tap();
    await page.getByRole('button', { name: '连接电脑', exact: true }).tap();
    await expect(page.getByRole('dialog', { name: 'AI 助手 · 电脑' })).toBeVisible();
    await page.getByRole('button', { name: '关闭', exact: true }).tap();
    await expect(page.getByRole('heading', { name: '远程工作区' })).toBeVisible();
    await local.tap();
    await expect(page.getByRole('dialog', { name: '案件助手', exact: true })).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'AI 助手 · 电脑' })).toHaveCount(0);
    expect(relay).toEqual([]);
  });
});
