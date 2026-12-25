// dshmarket publishes its own catalog in the SDK's format 1. Mount only the
// SDK reader here. No web shell, per-profile index writes, custom URL or model.
import { Context } from '@deepseek-ai/cordis';
import PluginMarket from '@deepseek-ai/dsh-plugin-market';
import { join } from 'node:path';

const sources = [
  'https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json',
  'https://dshmarket.com/index.json',
];

// The index has thousands of records. Keep the SDK's validated in-memory
// document and search index across pages, restricted to this account snapshot.
export async function communityReader(bundles, exemptions, indexes = sources) {
  const ctx = new Context();
  ctx.provide('pluginManager', {
    listBundles: async ({ names }) => bundles.filter((b) => names.includes(b.name)),
    listVersionExemptions: () => ({ exemptions }),
  });
  try {
    await ctx.plugin(PluginMarket, {
      indexes,
      maxBytes: 32 * 1024 * 1024,
      fetchTimeoutMs: 32000,
      detailCacheDir: join(process.env.DSH_HOME, 'temp', 'market'),
    });
  } catch (err) {
    await ctx.fiber.dispose();
    throw err;
  }
  let previous;
  return {
    close: () => ctx.fiber.dispose(),
    // Resolve against the same fixed SDK index as the listing. The UI never
    // supplies a URL or local path. No plugin code is run for this preview.
    async detail({ name, version }) {
      if (
        typeof name !== 'string' ||
        !name ||
        name.length > 256 ||
        typeof version !== 'string' ||
        !version ||
        version.length > 128
      )
        throw new Error('Invalid market entry');
      const result = await ctx.pluginMarket.readEntryDetail(
        previous ?? indexes[0],
        name,
        version,
        'zh-CN',
      );
      if (result.status !== 'found') return null;
      return result.markdown.length > 64000
        ? result.markdown.slice(0, 64000) + '\n\n（仅展示说明前 64,000 字符）'
        : result.markdown;
    },
    async search({ kind, text, category, order, offset, refresh }) {
      if (
        kind !== 'community' ||
        typeof text !== 'string' ||
        text.length > 200 ||
        typeof category !== 'string' ||
        category.length > 150 ||
        !['popular', 'newest', 'relevance'].includes(order) ||
        !Number.isSafeInteger(offset) ||
        offset < 0
      )
        throw new Error('Invalid market query');
      const sort =
        order === 'popular'
          ? { kind: 'key', id: 'github_stars', direction: 'desc' }
          : order === 'newest'
            ? { kind: 'published', direction: 'desc' }
            : { kind: 'relevance' };
      const query = {
        text,
        category: category || undefined,
        offset,
        limit: 20,
        sort,
        refresh: refresh === true,
      };
      // Only the fixed index URL goes over the network. SDK search, ranking,
      // compatibility checks and comparison to local packages happen locally.
      // Prefer the last successful source (including its cached document).
      // Only start the author's other endpoint on a slow or failed first read.
      const [first, second] = [...new Set([previous ?? indexes[0], ...indexes])];
      const read = async (url) => ({ url, listing: await ctx.pluginMarket.search(url, query) });
      let timer;
      try {
        const primary = read(first);
        const fallback = new Promise((resolve) => {
          timer = setTimeout(resolve, 3500);
          primary.catch(() => resolve());
        }).then(() => read(second));
        const result = await Promise.any([primary, fallback]);
        previous = result.url;
        return result.listing;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
