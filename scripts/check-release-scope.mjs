import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(path, 'utf8');
const { version } = JSON.parse(read('package.json'));
const sections = read('docs/design/case-agent-version-map.md').split(/^## /m);
const scope = sections.find((part) => part.split(/\r?\n/, 1)[0] === 'Windows ' + version);
const notes = read('docs/windows-release-notes.md');
const ids = (text) => new Set(text.match(/\b[A-Z]{2,}-\d{2,}\b/g) ?? []);
assert.ok(scope, '请登记当前 Windows 版本的需求与验收条件');
assert.ok(notes.startsWith('# 案笺 ' + version + ' · Windows'), '发布说明与当前版本不一致');
assert.ok(ids(scope).size > 0, '请为本版需求分配编号');
assert.deepEqual(ids(scope), ids(notes), '本版发布说明与交付地图的需求编号须一致');
