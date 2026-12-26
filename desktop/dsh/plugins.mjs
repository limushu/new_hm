// A short-lived settings client for the account's existing SDK profile. Never
// initialize an agent session, read a conversation or configure a model here.
import { readFileSync, writeFileSync, realpathSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { join, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runProfile } from '@deepseek-ai/dsh/lib/profile-boot.js';
import { loadLayeredEnv, resolveBundleDir } from '@deepseek-ai/dsh-app-boot';
import { EXTENSION_BUNDLES, MORE_BUNDLES } from '@deepseek-ai/dsh-official-bundles';
import { packageManager } from './launcher.mjs';

const MARKET = '@deepseek-ai/dsh-experimental-plugin-market-bundle';
const COMMUNITY = 'dshmarket';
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
// Only read the installed ./client export. Never import it into the manager,
// or accept a file path or source code from a card or a WebView.
function webExport(value) {
  return typeof value === 'string'
    ? value
    : value && typeof value === 'object'
      ? webExport(value.browser ?? value.import ?? value.default)
      : undefined;
}
function clientPage(profile, bundle, rows, load = false) {
  if (
    !bundle.installed ||
    !bundle.enabled ||
    bundle.error ||
    bundle.availability === 'missing' ||
    [COMMUNITY, MARKET, '@xmanrui/dsh-im'].includes(bundle.name) ||
    (rows.length && !rows.some((row) => row.enabled && !['failed', 'pending'].includes(row.phase)))
  )
    return;
  try {
    const dir = realpathSync(
      resolveBundleDir('dsh', bundle.name, profile.installAnchor, profile.dir),
    );
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    if (manifest.name !== bundle.name) return;
    const file = webExport(manifest.exports?.['./client']);
    if (!file?.startsWith('./') || !/\.m?js$/i.test(file)) return;
    const path = realpathSync(join(dir, file));
    const suffix = relative(dir, path);
    if (
      !suffix ||
      suffix.startsWith('..') ||
      isAbsolute(suffix) ||
      statSync(path).size > 6 * 1024 * 1024
    )
      return;
    const source = readFileSync(path, 'utf8');
    const action =
      source.includes('sidebar.session.action') && !source.includes('sidebar.panellist');
    const slot =
      action || source.includes('sidebar.panellist')
        ? 'sidebar-left'
        : source.includes('sidebar.right.pane.tab')
          ? 'sidebar-right'
          : source.includes('conversation.view')
            ? 'page'
            : undefined;
    if (!slot || !source.includes('__ModuleLoader__')) return;
    const digest = createHash('sha256').update(source).digest('hex');
    const title =
      [
        label(bundle.meta?.title),
        label(manifest.displayName),
        label(manifest.dsh?.title),
        ...rows.map((r) => r.title),
        label(manifest.description)?.slice(0, 40),
      ].find(
        (s) => s && !s.includes(':') && s !== label(bundle.name) && !s.includes('local/view-'),
      ) || (bundle.name.startsWith('@dsh-local/view-') ? '个性化页面' : official(bundle.name));
    return {
      name: bundle.name,
      version: bundle.version,
      title,
      slot,
      ...(action ? { entry: 'sidebar.session.action' } : {}),
      digest,
      ...(load ? { source } : {}),
    };
  } catch {
    return;
  }
}
// A live server row does not imply that its Web settings page is available here.
function clientSurface(profile, bundle) {
  if (!bundle.installed || bundle.availability === 'missing') return;
  try {
    const dir = resolveBundleDir('dsh', bundle.name, profile.installAnchor, profile.dir);
    const { dsh } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const profiles = dsh?.compatibility?.profiles;
    if (Array.isArray(profiles) && profiles.length && profiles.every((p) => p === 'web'))
      return 'web-only';
    if (dsh?.client?.platform === 'web') return 'web';
  } catch {
    // Missing optional metadata is not evidence of compatibility.
  }
}
function rank(name) {
  const first = EXTENSION_BUNDLES.indexOf(name);
  return first >= 0 ? first : EXTENSION_BUNDLES.length + 1 + MORE_BUNDLES.indexOf(name);
}
async function inventory(ctx, manager) {
  const bundles = await manager.listBundles();
  const entries = new Map((await manager.listPlugins()).map((p) => [p.entryId, p]));
  const market = ctx.get('pluginMarket');
  return {
    bundles: bundles
      .filter((b) => managed(b) && (b.enabled || b.installed || b.listedByDefault !== false))
      .sort((a, b) => rank(a.name) - rank(b.name))
      .map((b) => {
        const rows = targets(entries, b);
        const page = clientPage(ctx.profileContext, b, rows);
        return {
          name: b.name,
          title: page?.title || label(b.meta?.title) || official(b.name),
          page,
          description: label(b.meta?.description) || label(b.description),
          version: b.version || b.installTarget?.version,
          official: b.official,
          more: MORE_BUNDLES.includes(b.name),
          client: clientSurface(ctx.profileContext, b),
          icon:
            typeof b.meta?.icon === 'string' &&
            b.meta.icon.length <= 65536 &&
            /^data:image\/(?:png|svg\+xml|webp|jpeg);base64,[\w+/=]+$/.test(b.meta.icon)
              ? b.meta.icon
              : undefined,
          enabled: b.enabled,
          removable: b.removable,
          missing: b.availability === 'missing',
          readOnly: !!b.readOnlyReason,
          issue: b.error?.code,
          install: b.installTarget?.spec,
          market: b.name === MARKET,
          // The community bundle registers a Web slot and is distinct from
          // the optional SDK index editor. Do not identify it by display name.
          community:
            b.name === COMMUNITY
              ? b.enabled &&
                !b.error &&
                b.availability !== 'missing' &&
                rows.some((row) => row.enabled && row.phase === 'active')
              : undefined,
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
function page(result, offset) {
  return {
    page: {
      total: result.total,
      next: result.nextOffset,
      offset,
      categories: Object.entries(result.metadata.categories).map(([id, item]) => ({
        id,
        title: label(item.title) || id,
      })),
      entries: result.entries.map((e) => {
        const v = e.versions.find(
          (v) => v.version === e.defaultVersion && v.compatibility.compatible,
        );
        return {
          name: e.name,
          title: e.name === '@xmanrui/dsh-im' ? 'IM 机器人' : label(e.title) || e.name,
          description: label(e.description),
          category: label(result.metadata.categories[e.metadata.category]?.title),
          categoryId: e.metadata.category,
          author: label(e.author),
          published: v?.publishTimestamp,
          downloads: e.metadata.sortKeys.downloads_30d,
          keywords: Array.isArray(e.metadata.keywords)
            ? e.metadata.keywords.slice(0, 8).map(label).filter(Boolean)
            : [],
          stars: e.metadata.sortKeys.github_stars,
          version: v?.version,
          spec: v?.install.spec,
          registry: v?.install.registry,
          status: e.installation.status,
        };
      }),
    },
  };
}
async function run(ctx, request) {
  const manager = ctx.get('pluginManager');
  if (!manager) return problem('unavailable');
  const { kind, name, enabled } = request;
  if (kind === 'list') return inventory(ctx, manager);
  if (kind === 'pages') {
    const { bundles } = await inventory(ctx, manager);
    return { pages: bundles.flatMap((b) => (b.page ? [b.page] : [])) };
  }
  if (kind === 'client') {
    const [bundle] = await manager.listBundles({ names: [name] });
    if (!bundle || bundle.name !== name || bundle.version !== request.version)
      return problem('changed');
    const entries = new Map((await manager.listPlugins()).map((p) => [p.entryId, p]));
    const page = clientPage(ctx.profileContext, bundle, targets(entries, bundle), true);
    return page && page.digest === request.digest ? { client: page.source } : problem('changed');
  }
  if (kind === 'resolve-im') {
    const id = '@xmanrui/dsh-im';
    const bundle = (await inventory(ctx, manager)).bundles.find((b) => b.name === id);
    if (
      !bundle?.enabled ||
      bundle.missing ||
      bundle.issue ||
      bundle.version !== request.version ||
      !bundle.rows.some(
        (row) =>
          ['include:xmanrui-dsh-im', 'xmanrui-dsh-im'].includes(row.id) &&
          row.enabled &&
          row.phase === 'active',
      )
    )
      return problem('changed');
    const profile = ctx.profileContext;
    return { dir: resolveBundleDir('dsh', id, profile.installAnchor, profile.dir) };
  }
  if (kind === 'detail') {
    const bundle = (await manager.listBundles()).find((b) => b.name === name);
    if (
      !bundle ||
      !managed(bundle) ||
      bundle.availability === 'missing' ||
      request.version !== bundle.version
    )
      return problem('changed');
    try {
      const doc = await manager.readBundleDetail(bundle.name, 'zh-CN');
      return { document: doc.status === 'found' ? doc.markdown : null };
    } catch {
      return problem('detail-unavailable');
    }
  }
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
      return page(result, offset);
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
function send(response) {
  writeFileSync(1, '\nANJIAN_PLUGINS ' + JSON.stringify(response) + '\n');
}
async function browse(profile) {
  const manager = profile.get('pluginManager');
  if (!manager || !(await inventory(profile, manager)).bundles.some((b) => b.community)) {
    return send(problem('market-disabled'));
  }
  const bundles = await manager.listBundles();
  const { exemptions } = manager.listVersionExemptions();
  // No installed plugin, profile writer or chat stays running during browsing.
  await profile.fiber.dispose();
  const { communityReader } = await import('./community-market.mjs');
  const reader = await communityReader(bundles, exemptions);
  let idle;
  try {
    const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
    for await (const line of input) {
      clearTimeout(idle);
      try {
        const query = JSON.parse(line);
        if (query.kind === 'community-detail') {
          try {
            send({ document: await reader.detail(query) });
          } catch {
            send(problem('detail-unavailable'));
          }
        } else send(page(await reader.search(query), query.offset));
      } catch {
        send(problem('market-unavailable'));
      }
      idle = setTimeout(() => input.close(), 90000);
    }
  } finally {
    clearTimeout(idle);
    await reader.close();
  }
}
const browsing = process.argv[2] === '--community';
let ctx;
let request;
let response;
try {
  if (!browsing) request = JSON.parse(readFileSync(0, 'utf8'));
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
  if (browsing) await browse(ctx);
  else response = await run(ctx, request);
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
if (response) send(response);
process.exit(0);
