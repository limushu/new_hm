// A short-lived settings client for the account's existing SDK profile. Never
// initialize an agent session, read a conversation or configure a model here.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runProfile } from '@deepseek-ai/dsh/lib/profile-boot.js';
import { loadLayeredEnv } from '@deepseek-ai/dsh-app-boot';
import { packageManager } from './launcher.mjs';

const MARKET = '@deepseek-ai/dsh-experimental-plugin-market-bundle';
const label = (text) =>
  (typeof text === 'string' ? text : text?.zh || text?.['zh-CN'] || text?.en || '')
    .replace(/\b(?:DeepSeek Harness|DSH)\b/gi, '助手')
    .slice(0, 500);
const valid = (s, length = 512) =>
  typeof s === 'string' && s.trim() && s.length <= length && !/[\0-\x1f]/.test(s);
const official = (name) => name.replace(/^@deepseek-ai\/dsh-/, '');
const managed = (bundle) =>
  bundle.optional || bundle.installed || bundle.installTarget || bundle.removable;
const problem = (code) => ({ problem: code });
const status = (result) => ({
  application: result.application,
  changed: result.changed,
  stage: result.stage,
  reason:
    result.error?.code === 'operation-error'
      ? (result.packageResult?.kind ?? result.error.code)
      : (result.error?.code ?? result.packageResult?.kind ?? result.restartReason),
});
const targets = (entries, bundle) =>
  bundle.rows.map((row) => {
    const live = entries.get(row.entryId);
    return {
      id: row.entryId,
      title: label(row.meta?.title ?? live?.meta?.title) || row.rowId,
      enabled: live?.enabled ?? false,
      phase: live?.fiberPhase ?? null,
      readOnly:
        !bundle.enabled || !!bundle.readOnlyReason || !live?.patchId || !!live.readOnlyReason,
      web: /^@deepseek-ai\/dsh-client-ui-/.test(row.moduleName),
    };
  });
async function inventory(ctx, manager) {
  const bundles = await manager.listBundles();
  const entries = new Map((await manager.listPlugins()).map((p) => [p.entryId, p]));
  const market = ctx.get('pluginMarket');
  return {
    bundles: bundles
      .filter((b) => managed(b) && (b.enabled || b.installed || b.listedByDefault !== false))
      .map((b) => {
        const rows = targets(entries, b);
        return {
          name: b.name,
          title: label(b.meta?.title) || official(b.name),
          description: label(b.meta?.description) || label(b.description),
          version: b.version || b.installTarget?.version,
          official: b.official,
          enabled: b.enabled,
          removable: b.removable,
          missing: b.availability === 'missing',
          readOnly: !!b.readOnlyReason,
          issue: b.error?.code,
          install: b.installTarget?.spec,
          market: b.name === MARKET,
          rows,
        };
      }),
    market: !!market,
    indexes:
      market
        ?.listIndexes()
        .map((i) => ({ url: i.url, title: label(i.title), failed: !!i.error })) ?? [],
  };
}
async function run(ctx, request) {
  const manager = ctx.get('pluginManager');
  if (!manager) return problem('unavailable');
  const { kind, name, enabled } = request;
  if (kind === 'list') return inventory(ctx, manager);
  if (kind === 'search' || kind === 'indexes') {
    const market = ctx.get('pluginMarket');
    if (!market) return problem('no-market');
    const indexes = market.listIndexes().map((i) => i.url);
    if (kind === 'indexes') {
      const { urls, previous } = request;
      if (JSON.stringify(indexes) !== JSON.stringify(previous)) return problem('changed');
      if (!Array.isArray(urls) || urls.some((s) => !valid(s, 2048)))
        return problem('invalid-source');
      await market.setIndexes(urls);
    } else {
      const { url, text, offset } = request;
      if (
        !indexes.includes(url) ||
        typeof text !== 'string' ||
        text.length > 200 ||
        !Number.isSafeInteger(offset) ||
        offset < 0
      )
        return problem('invalid-source');
      const result = await market.search(url, {
        text,
        offset,
        limit: 20,
        sort: { kind: 'relevance' },
      });
      return {
        page: {
          total: result.total,
          next: result.nextOffset,
          offset,
          entries: result.entries.map((e) => {
            const v = e.versions.find(
              (v) => v.version === e.defaultVersion && v.compatibility.compatible,
            );
            return {
              name: e.name,
              title: label(e.title) || e.name,
              description: label(e.description),
              version: v?.version,
              spec: v?.install.spec,
              registry: v?.install.registry,
              status: e.installation.status,
            };
          }),
        },
      };
    }
  } else {
    let result;
    if (kind === 'install') {
      const { spec, expected, registry } = request;
      if (
        !valid(spec, 2048) ||
        spec.startsWith('-') ||
        spec !== spec.trim() ||
        (expected && (!valid(expected.name) || !valid(expected.version, 100))) ||
        (registry && (!valid(registry, 2048) || !/^https?:\/\//i.test(registry)))
      )
        return problem('invalid-spec');
      // Forward ONLY the confirmed target. Never grant build approvals or
      // version exemptions implicitly, including on a retry.
      result = await manager.installBundle(spec, {
        enabled: true,
        saveExact: true,
        ...(expected ? { expected: { name: expected.name, version: expected.version } } : {}),
        ...(registry ? { registry } : {}),
      });
    } else {
      const bundle = (await manager.listBundles()).find((b) => b.name === name);
      if (!bundle || !managed(bundle) || bundle.readOnlyReason) return problem('read-only');
      if (kind === 'remove' && bundle.removable && request.version === bundle.version) {
        result = await manager.removeBundle(name);
      } else if (kind === 'bundle' && typeof enabled === 'boolean') {
        result = await manager.setBundleEnabled(name, enabled);
      } else if (kind === 'row' && typeof enabled === 'boolean' && valid(request.id)) {
        const entries = new Map((await manager.listPlugins()).map((p) => [p.entryId, p]));
        const row = targets(entries, bundle).find((r) => r.id === request.id);
        if (!row || row.readOnly || row.web) return problem('read-only');
        result = await manager.setPluginEnabled(row.id, enabled);
      } else return problem('changed');
    }
    return { change: status(result), ...(await inventory(ctx, manager)) };
  }
  return inventory(ctx, manager);
}
let ctx;
let request;
let response;
try {
  request = JSON.parse(readFileSync(0, 'utf8'));
  process.env.DSH_TELEMETRY_DISABLED = '1';
  process.env.DSH_TELEMETRY_MODE = 'OFF';
  ({ ctx } = await runProfile({
    profile: 'sdk-preset',
    environment: loadLayeredEnv('dsh'),
    args: [],
    packageManager,
    // The management child owns stdio. Only its JSON-RPC listener is omitted.
    patchFiles: [fileURLToPath(new URL('./management.json', import.meta.url))],
  }));
  response = await run(ctx, request);
} catch {
  response = problem(
    request?.kind === 'search'
      ? 'search-failed'
      : request?.kind === 'indexes'
        ? 'invalid-source'
        : 'operation-error',
  );
} finally {
  await ctx?.fiber.dispose().catch(() => {});
}
// No plugin logs, package command output or local profile paths enter chat or IPC.
writeFileSync(1, '\nANJIAN_PLUGINS ' + JSON.stringify(response) + '\n');
process.exit(0);
