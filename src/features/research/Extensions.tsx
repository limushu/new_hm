import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, RefreshCw } from 'lucide-react';
import Button from '../../components/Button';
import Dialog from '../../components/Dialog';
import { errorMessage } from '../../services/errors';
import {
  connectors,
  type Action,
  type Panel,
  type Proposed,
  type Manifest,
} from '../../services/connectors';
import { generalChatId } from './caseAssistant';
import { ExtensionDetail } from './ExtensionDetail';
import { ExtensionCatalog } from './ExtensionCatalog';
import './extensions.css';

type Props = {
  caseId: string;
  close: () => void;
  request?: Proposed;
  insert?: (text: string) => void;
};
const tabs = { list: '已安装', discover: '发现扩展', recent: '最近调用' };
const states = {
  complete: '已收到结果',
  unknown: '结果待核实',
  blocked: '未发出调用',
  error: '服务报告失败',
};
export default function Extensions({ caseId, close, request, insert }: Props) {
  const [panel, show] = useState<Panel>();
  const [tab, choose] = useState<keyof typeof tabs>('list');
  const [id, select] = useState<string>(request?.binding.base.id ?? '');
  const [seed, edit] = useState<Manifest>();
  const [query, search] = useState('');
  const [checked, confirm] = useState(false);
  const [busy, lock] = useState(false);
  const [error, fail] = useState('');
  const [message, tell] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  const guard = useRef(false);
  const scope = caseId === generalChatId ? '独立对话' : '本案';
  function top() {
    requestAnimationFrame(() => ref.current?.closest('.dialog-body')?.scrollTo(0, 0));
  }
  function change(value: keyof typeof tabs, focus = '') {
    if (guard.current) return;
    choose(value);
    select(focus);
    search('');
    edit(undefined);
    fail('');
    tell('');
    confirm(false);
    show((v) => (v ? { ...v, review: null, result: null } : v));
    top();
  }
  async function act(action: Action) {
    if (guard.current) return;
    guard.current = true;
    lock(true);
    fail('');
    tell('');
    confirm(false);
    try {
      const v = await connectors(caseId, action);
      show(v);
      if (action.type === 'install') {
        select(action.manifest.id);
        choose('list');
        tell('已安装，尚未连接。');
      }
      if (action.type === 'remove') {
        select('');
        choose('list');
        tell('扩展已卸载。');
      }
      if (action.type === 'disable') tell('已停用并撤回所有授权。');
      if (action.type === 'revoke') tell('已撤销' + scope + '的授权。');
      if (action.type === 'connect') tell('目录已读取，请核对可用范围。');
      if (action.type === 'permit') tell('已保存' + scope + '的授权。');
      if (action.type !== 'discover') top();
      return v;
    } catch (e) {
      fail(errorMessage(e));
      if (action.type === 'execute' || action.type === 'review') {
        const next = await connectors(caseId, { type: 'list' }).catch(() => undefined);
        show(next);
        choose('recent');
        select('');
        top();
      }
    } finally {
      guard.current = false;
      lock(false);
    }
  }
  useEffect(() => {
    void act(request ? { type: 'review', request } : { type: 'list' });
  }, [caseId, request]);
  const ext = panel?.installed.find((v) => v.base.id === id);
  const review = panel?.review;
  const result = panel?.result;
  const read = review?.request.op.kind === 'read';
  const detail = !!review || !!result;
  return (
    <Dialog
      className="cx-dialog"
      title="扩展与 MCP"
      showFooter={false}
      onClose={() => {
        if (!guard.current) close();
      }}
      headerActions={
        !detail && (
          <button
            type="button"
            className="icon-button"
            aria-label="刷新本机扩展"
            disabled={busy}
            onClick={() => void act({ type: 'list' })}
          >
            <RefreshCw size={16} />
          </button>
        )
      }
    >
      <div className="cx" ref={ref}>
        {busy && <p role="status">正在核对…</p>}
        {message && <p role="status">{message}</p>}
        {panel && !panel.supported && <p>当前平台没有安装 MCP 驱动。</p>}
        {panel?.supported && (
          <fieldset disabled={busy}>
            {review ? (
              <section>
                <h3>{review.title}</h3>
                <p>
                  {ext?.manifest.name} · v{ext?.manifest.version} · {scope}
                </p>
                <code>{review.endpoint}</code>
                <h3>{read ? '资源标识' : '将发送的工具和参数'}</h3>
                <pre>{JSON.stringify(review.request.op, null, 2)}</pre>
                <p>
                  {read
                    ? '将向该服务请求正文，结果只在本机显示。'
                    : '外部工具可能修改数据或产生费用。会发送上方全部参数，调用结果只在本机显示。'}
                </p>
                <label className="cx-choice">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) => confirm(e.target.checked)}
                  />
                  已核对接收服务、内容和影响
                </label>
                <div className="cx-row">
                  <Button onClick={() => (request ? close() : change('list', id))}>取消</Button>
                  <Button
                    variant="primary"
                    disabled={!checked}
                    onClick={() => void act({ type: 'execute', review })}
                  >
                    {read ? '确认读取' : '确认调用一次'}
                  </Button>
                </div>
              </section>
            ) : result ? (
              <section>
                <h3>本机结果 · {ext?.manifest.name}</h3>
                <p>外部内容，使用前请核实。未发送给模型。</p>
                <pre>{result}</pre>
                <div className="cx-row">
                  <Button onClick={() => change('list', id)}>返回扩展</Button>
                  {insert && result.length <= 16000 && (
                    <Button onClick={() => insert(result)}>加入未发送的草稿</Button>
                  )}
                </div>
              </section>
            ) : (
              <>
                <div className="cx-row cx-tabs">
                  {(Object.keys(tabs) as (keyof typeof tabs)[]).map((k) => (
                    <button
                      type="button"
                      key={k}
                      aria-pressed={tab === k}
                      onClick={() => {
                        change(k);
                        if (k === 'recent') void act({ type: 'list' });
                      }}
                    >
                      {tabs[k]}
                    </button>
                  ))}
                </div>
                {tab === 'discover' && (
                  <ExtensionCatalog
                    seed={seed}
                    discover={async (bundle) =>
                      (await act({ type: 'discover', bundle }))?.candidates ?? []
                    }
                    install={({ manifest, previous, digest }) =>
                      void act({ type: 'install', manifest, previous, digest })
                    }
                  />
                )}
                {tab === 'list' && !ext && (
                  <>
                    <p>
                      安装在本机当前账号下。每个案件和独立对话分别授权，调用时核对实际发送内容。
                    </p>
                    {panel.installed.length > 1 && (
                      <input
                        type="search"
                        placeholder="筛选已安装扩展"
                        aria-label="筛选已安装扩展"
                        value={query}
                        onChange={(e) => search(e.target.value)}
                      />
                    )}
                    {!panel.installed.length && (
                      <div>
                        <Button onClick={() => change('discover')}>接入第一个服务</Button>
                      </div>
                    )}
                    {panel.installed
                      .filter((v) =>
                        JSON.stringify(v.manifest).toLowerCase().includes(query.toLowerCase()),
                      )
                      .map((e) => (
                        <button
                          type="button"
                          key={e.base.id}
                          className="cx-service"
                          onClick={() => change('list', e.base.id)}
                        >
                          <span>
                            <strong>
                              {e.manifest.name} · v{e.manifest.version}
                            </strong>
                            <small>
                              {e.enabled ? (e.permit ? scope + '已授权' : '待授权') : '未启用'}　
                              {e.manifest.description}
                            </small>
                          </span>
                          <ChevronRight size={16} />
                        </button>
                      ))}
                  </>
                )}
                {tab === 'recent' && (
                  <>
                    <p>
                      仅显示{scope}最近 20
                      次调用。若结果待核实，请先向服务查询。记录不保存参数或返回正文。
                    </p>
                    {!panel.recent.length && <p>还没有调用。</p>}
                    {panel.recent.map((r, i) => (
                      <section key={i}>
                        <strong>
                          {r.service} · {r.name}
                        </strong>
                        <small>
                          {new Date(r.at).toLocaleString()} · {states[r.state]}
                        </small>
                      </section>
                    ))}
                  </>
                )}
              </>
            )}
            {tab === 'list' && ext && (
              <div hidden={detail}>
                <Button variant="ghost" icon={ArrowLeft} onClick={() => change('list')}>
                  已安装扩展
                </Button>
                <div className="cx-stack">
                  <ExtensionDetail
                    key={ext.base.version + '-' + ext.permit}
                    ext={ext}
                    scope={scope}
                    act={(v) => void act(v)}
                    update={() => {
                      change('discover');
                      edit(ext.manifest);
                    }}
                  />
                </div>
              </div>
            )}
          </fieldset>
        )}
        {error && (
          <p role="alert" className="error-message">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
