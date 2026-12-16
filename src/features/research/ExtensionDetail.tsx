import { useState } from 'react';
import Button from '../../components/Button';
import type { Action, Extension, Grant, Tool } from '../../services/connectors';

type Props = { ext: Extension; scope: string; act: (action: Action) => void; update: () => void };
const sorted = (list: number[], i: number, value: boolean) =>
  value ? [...list, i].sort((a, b) => a - b) : list.filter((v) => v !== i);

function ToolInput({
  tool,
  submit,
}: {
  tool: Tool;
  submit: (args: Record<string, unknown>) => void;
}) {
  const [text, set] = useState('{}');
  const [error, note] = useState('');
  return (
    <div className="cx-stack">
      <details>
        <summary>参数定义</summary>
        <pre>{JSON.stringify(tool.inputSchema, null, 2)}</pre>
      </details>
      <label>
        调用参数（JSON 对象）
        <textarea
          rows={3}
          maxLength={16384}
          spellCheck={false}
          value={text}
          onChange={(e) => {
            note('');
            set(e.target.value);
          }}
        />
      </label>
      {error && <small role="alert">{error}</small>}
      <div>
        <Button
          onClick={() => {
            try {
              const value = JSON.parse(text);
              if (!value || Array.isArray(value) || typeof value !== 'object') throw Error();
              submit(value);
            } catch {
              note('请用 JSON 对象填写参数。');
            }
          }}
        >
          核对调用
        </Button>
      </div>
    </div>
  );
}
export function ExtensionDetail({ ext, scope, act, update }: Props) {
  const { manifest: m, base, grant, permit, catalog } = ext;
  const [removing, confirm] = useState<'remove' | 'disable' | 'revoke' | 'connect'>();
  const [selection, select] = useState<Grant>(() => grant ?? { resource: [], tool: [] });
  const [filter, find] = useState('');
  const matches = (s: string) => s.toLowerCase().includes(filter.trim().toLowerCase());
  const binding = permit ? { base, permit } : null;
  const selected = selection.resource.length + selection.tool.length;
  const changed = JSON.stringify(selection) !== JSON.stringify(grant);
  const labels = { remove: '卸载', disable: '停用', revoke: '撤销授权', connect: '连接并读取目录' };
  return (
    <>
      <h3>
        {m.name} · v{m.version}
      </h3>
      <div>{m.description}</div>
      <code>{m.endpoint}</code>
      <small>
        {m.id} ·{' '}
        {catalog
          ? '上次连接到 ' + catalog.server + ' ' + catalog.version + ' · MCP ' + catalog.protocol
          : '未启用'}{' '}
        · 已授权 {ext.grants} 个范围
      </small>
      <div className="cx-row">
        <Button onClick={() => confirm('connect')}>
          {ext.enabled ? '刷新服务目录' : '连接服务'}
        </Button>
        <Button onClick={update}>更新配置</Button>
        {binding && <Button onClick={() => confirm('revoke')}>撤销当前授权</Button>}
        {ext.enabled && <Button onClick={() => confirm('disable')}>停用</Button>}
        <Button variant="ghost" onClick={() => confirm('remove')}>
          卸载
        </Button>
      </div>
      {removing && (
        <section>
          {removing === 'connect' ? (
            <p>
              现在连接上方服务，读取名称、资源和工具目录。不会附带案件内容。目录或服务版本变更会撤回原有授权。
            </p>
          ) : removing === 'revoke' ? (
            <p>撤回{scope}的全部访问范围。已经提交的请求可能仍在服务端执行。</p>
          ) : (
            <p>
              将{labels[removing]}
              此扩展，并撤回本机当前账号所有案件与独立对话的授权。已提交请求和本机调用记录会保留。
            </p>
          )}
          <div className="cx-row">
            <Button onClick={() => confirm(undefined)}>取消</Button>
            <Button
              variant={removing === 'connect' ? 'primary' : 'danger'}
              onClick={() => {
                const type = removing;
                confirm(undefined);
                if (type === 'revoke') {
                  if (binding) act({ type, binding });
                } else act({ type, base });
              }}
            >
              确认{labels[removing]}
            </Button>
          </div>
        </section>
      )}
      {catalog && (
        <>
          <h3>{scope}的访问范围</h3>
          <p>
            勾选项可在{scope}
            内申请使用。向服务发出请求和向模型发送内容都要单独核对。远端清单由服务提供，说明与参数仅供核对。
          </p>
          <input
            type="search"
            aria-label="查找资源或工具"
            placeholder="查找已发现的资源或工具"
            value={filter}
            onChange={(e) => find(e.target.value)}
          />
          <div className="cx-row cx-grant">
            <span>已选 {selected} 项</span>
            <Button
              variant="primary"
              disabled={!changed || !selected}
              onClick={() => act({ type: 'permit', base, grant: selection, previous: permit })}
            >
              {grant ? '更新授权' : '允许使用所选项'}
            </Button>
          </div>
          <h3>资源 · {catalog.resources.length}</h3>
          {catalog.resources.map(
            (r, i) =>
              matches(r.name + ' ' + r.uri) && (
                <section key={r.uri}>
                  <label className="cx-choice">
                    <input
                      type="checkbox"
                      checked={selection.resource.includes(i)}
                      onChange={(e) =>
                        select({
                          ...selection,
                          resource: sorted(selection.resource, i, e.target.checked),
                        })
                      }
                    />
                    {r.name}
                  </label>
                  <small>
                    {r.uri} {r.mimeType}
                  </small>
                  {binding && grant?.resource.includes(i) && (
                    <div>
                      <Button
                        disabled={changed}
                        onClick={() =>
                          act({ type: 'preview', binding, op: { kind: 'read', uri: r.uri } })
                        }
                      >
                        核对读取
                      </Button>
                    </div>
                  )}
                </section>
              ),
          )}
          <h3>工具 · {catalog.tools.length}</h3>
          {catalog.tools.map(
            (t, i) =>
              matches(t.name + ' ' + t.description) && (
                <section key={t.name}>
                  <label className="cx-choice">
                    <input
                      type="checkbox"
                      checked={selection.tool.includes(i)}
                      onChange={(e) =>
                        select({ ...selection, tool: sorted(selection.tool, i, e.target.checked) })
                      }
                    />
                    {t.name}
                  </label>
                  {t.description && <p>{t.description}</p>}
                  {binding && grant?.tool.includes(i) && !changed ? (
                    <ToolInput
                      tool={t}
                      submit={(args) =>
                        act({
                          type: 'preview',
                          binding,
                          op: { kind: 'call', name: t.name, arguments: args },
                        })
                      }
                    />
                  ) : (
                    <details>
                      <summary>参数定义</summary>
                      <pre>{JSON.stringify(t.inputSchema, null, 2)}</pre>
                    </details>
                  )}
                </section>
              ),
          )}
        </>
      )}
    </>
  );
}
