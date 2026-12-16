import { useRef, useState } from 'react';
import Button from '../../components/Button';
import { Check, FileInput } from 'lucide-react';
import { readManifest, type Candidate, type Manifest } from '../../services/connectors';
const initial: Manifest = { id: '', name: '', endpoint: '', description: '', version: 1 };
type Props = {
  seed?: Manifest;
  discover: (raw: string) => Promise<Candidate[]>;
  install: (candidate: Candidate) => void;
};
export function ExtensionCatalog({ seed, discover, install }: Props) {
  const [manual, mode] = useState(!!seed);
  const [form, edit] = useState(seed ? { ...seed, version: seed.version + 1 } : initial);
  const [raw, write] = useState('');
  const [found, show] = useState<Candidate[]>([]);
  const [filter, search] = useState('');
  const [error, fail] = useState('');
  const [review, confirm] = useState('');
  const generation = useRef(0);
  function reset() {
    generation.current++;
    search('');
    show([]);
    fail('');
    confirm('');
  }
  async function scan(text: string) {
    reset();
    const current = generation.current;
    const items = await discover(text);
    if (current === generation.current) show(items);
  }
  return (
    <>
      <div className="cx-row">
        <Button
          aria-pressed={!manual}
          onClick={() => {
            reset();
            mode(false);
          }}
        >
          扩展清单
        </Button>
        <Button
          aria-pressed={manual}
          onClick={() => {
            reset();
            mode(true);
          }}
        >
          填写服务地址
        </Button>
      </div>
      {manual ? (
        <div className="cx-stack">
          <label>
            扩展名称
            <input
              maxLength={64}
              value={form.name}
              onChange={(e) => {
                reset();
                edit({ ...form, name: e.target.value });
              }}
            />
          </label>
          <div className="cx-row">
            <label>
              标识
              <input
                placeholder="如 ledger-tools"
                maxLength={48}
                readOnly={!!seed}
                value={form.id}
                onChange={(e) => {
                  reset();
                  edit({ ...form, id: e.target.value });
                }}
              />
            </label>
            <label>
              版本号
              <input
                type="number"
                min={1}
                value={form.version}
                onChange={(e) => {
                  reset();
                  edit({ ...form, version: Number(e.target.value) });
                }}
              />
            </label>
          </div>
          <label>
            MCP 地址
            <input
              placeholder="https://example.org/mcp"
              autoComplete="off"
              maxLength={720}
              value={form.endpoint}
              onChange={(e) => {
                reset();
                edit({ ...form, endpoint: e.target.value });
              }}
            />
          </label>
          <label>
            用途
            <input
              maxLength={240}
              value={form.description}
              onChange={(e) => {
                reset();
                edit({ ...form, description: e.target.value });
              }}
            />
          </label>
          <p>标识用小写字母开头，可用小写字母、数字、短横线、点和下划线。更新请增大版本号。</p>
        </div>
      ) : (
        <>
          <label>
            粘贴扩展清单
            <textarea
              rows={5}
              value={raw}
              placeholder='{"id":"ledger","name":"资料核对","version":1,"description":"查阅公开目录","endpoint":"https://example.org/mcp"}'
              onChange={(e) => {
                reset();
                write(e.target.value);
              }}
            />
          </label>
          <div className="cx-row">
            <label className="cx-file">
              <FileInput size={16} />
              选择清单
              <input
                aria-label="选择扩展清单"
                type="file"
                accept=".json,application/json"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  reset();
                  write('');
                  const current = generation.current;
                  try {
                    const text = await readManifest(file);
                    if (generation.current !== current) return;
                    write(text);
                    await scan(text);
                  } catch (reason) {
                    if (generation.current !== current) return;
                    fail(reason instanceof Error ? reason.message : '清单无法读取');
                  }
                }}
              />
            </label>
            <small>UTF-8 JSON，单项或数组，最多 128 KiB</small>
          </div>
        </>
      )}
      <p>
        支持无登录的公网 HTTPS 和本机 http://127.0.0.1:端口/mcp（端口 1024
        以上）。请勿填写账号、口令或令牌。安装只写入本机配置，连接时才会访问服务。
      </p>
      <div>
        <Button
          disabled={!manual && !raw.trim()}
          onClick={() => void scan(manual ? JSON.stringify(form) : raw)}
        >
          查找扩展
        </Button>
      </div>
      {error && <p role="alert">{error}</p>}
      {!!found.length && <h3>找到 {found.length} 项扩展</h3>}
      {found.length > 1 && (
        <input
          type="search"
          aria-label="过滤扩展"
          value={filter}
          onChange={(e) => search(e.target.value)}
          placeholder="搜索名称、标识或用途"
        />
      )}
      {found
        .filter(({ manifest: m }) =>
          [m.name, m.id, m.description].join(' ').toLowerCase().includes(filter.toLowerCase()),
        )
        .map((c) => {
          const m = c.manifest;
          return (
            <section key={m.id} aria-label={'候选扩展 ' + m.name}>
              <div className="cx-row">
                <strong>{m.name}</strong>
                <span>
                  {m.id} · {c.previous ? 'v' + c.oldVersion + ' → ' : ''}v{m.version}
                </span>
              </div>
              <div>{m.description}</div>
              {c.oldEndpoint && c.oldEndpoint !== m.endpoint && <p>原地址　{c.oldEndpoint}</p>}
              <code>{m.endpoint}</code>
              <small>清单 SHA-256　{c.digest}</small>
              {c.available ? (
                <>
                  {c.previous && <p>更新会停用旧版本，并撤回其他案件和独立对话中的旧授权。</p>}
                  <label className="cx-choice">
                    <input
                      type="checkbox"
                      checked={review === c.digest}
                      onChange={(e) => confirm(e.target.checked ? c.digest : '')}
                    />
                    已核对来源、版本和服务地址
                  </label>
                  <div>
                    <Button
                      icon={Check}
                      variant="primary"
                      disabled={review !== c.digest}
                      onClick={() => install(c)}
                    >
                      {c.previous ? '确认更新' : '确认安装'}
                    </Button>
                  </div>
                </>
              ) : (
                <small>本机已有相同或更高版本。</small>
              )}
            </section>
          );
        })}
    </>
  );
}
