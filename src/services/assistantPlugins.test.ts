import { it, expect, vi } from 'vitest';
import {
  AssistantPlugins,
  changeNotice,
  pluginSupport,
  type PluginAction,
  type PluginBundle,
} from './assistantPlugins';

const inventory = { scope: 'one', bundles: [], indexes: [], market: false };
const request: PluginAction = { kind: 'bundle', name: 'test', enabled: true };

it('插件区分停用、等待服务和可用的会话按钮', () => {
  const bundle: PluginBundle = {
    name: '@local/action',
    title: '文书筛选',
    description: '',
    official: false,
    enabled: false,
    removable: true,
    readOnly: false,
    missing: false,
    market: false,
    client: 'web',
    rows: [],
  };
  expect(pluginSupport(bundle)?.label).toBe('已停用');
  bundle.enabled = true;
  bundle.rows.push({ title: '筛选', enabled: true, web: false, readOnly: false, phase: 'pending' });
  expect(pluginSupport(bundle)?.label).toBe('等待依赖');
  bundle.rows[0].phase = 'active';
  expect(pluginSupport(bundle)?.label).toBe('界面受限');
  bundle.page = {
    name: bundle.name,
    title: bundle.title,
    digest: 'current',
    slot: 'sidebar-left',
    entry: 'sidebar.session.action',
  };
  expect(pluginSupport(bundle)?.label).toBe('会话侧栏');
  delete bundle.page.entry;
  expect(pluginSupport(bundle)?.label).toBe('会话插件页');
});

it('面板只使用当前账户回执，切换账户不重放旧操作', async () => {
  const driver = vi.fn(
    async (_caseId: string, _action: PluginAction, _scope?: string) => inventory,
  );
  const service = new AssistantPlugins('case-a', driver);
  await expect(service.run(request)).rejects.toThrow('加载');
  expect(driver).not.toHaveBeenCalled();
  await service.run({ kind: 'list' });
  driver.mockResolvedValueOnce({ ...inventory, scope: 'two' });
  await expect(service.run(request)).rejects.toThrow('账户');
  expect(driver).toHaveBeenLastCalledWith('case-a', request, 'one');
  expect(driver).toHaveBeenCalledTimes(2);
});
it('安装进行时不重复提交，中断或无回执时必须重新核对结果', async () => {
  const driver = vi.fn(async () => inventory);
  const service = new AssistantPlugins('case-a', driver);
  await service.run({ kind: 'list' });
  const install: PluginAction = { kind: 'install', spec: 'test@1.0.0' };
  const trial = service.run(install);
  await expect(service.run(install)).rejects.toThrow('等待');
  await expect(trial).rejects.toThrow('核对状态');
  expect(driver).toHaveBeenCalledTimes(2);
  await service.run({ kind: 'list' });
  expect(driver).toHaveBeenCalledTimes(3);
});
it('需要重启、配置被覆盖、构建脚本被阻止分别提示', () => {
  const result = { changed: true, stage: 'enable' };
  expect(changeNotice({ ...result, application: 'restart-required' })).toContain('重启');
  expect(changeNotice({ ...result, application: 'overridden' })).toContain('覆盖');
  expect(changeNotice({ ...result, application: 'failed', reason: 'build-blocked' })).toContain(
    '脚本授权',
  );
});
