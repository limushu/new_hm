import { harness, type Route, type Decision, type EventData } from './dsh';
import { errorMessage } from './errors';

export type RobotBinding = {
  caseId: string;
  title: string;
  route: Route;
  scope: string;
  version: string;
};
type State = {
  binding?: RobotBinding;
  phase: 'idle' | 'starting' | 'running' | 'stopping' | 'error';
  panel?: string;
  visible?: boolean;
  error?: string;
  requests: Decision[];
};
const idle: State = { phase: 'idle', requests: [] };
type Driver = Pick<typeof harness, 'open' | 'close' | 'dispatch'> &
  Partial<Pick<typeof harness, 'wechatAccess'>>;

// The desktop owns this subscription. Closing a settings view or a chat must
// neither terminate the listener nor start a second one for the next case.
export class AssistantRobot {
  private state = idle;
  private listeners = new Set<() => void>();
  private attempt = 0;
  private id?: string;
  private timer?: ReturnType<typeof setTimeout>;
  constructor(private driver: Driver = harness) {}
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  snapshot = () => this.state;
  private set(state: State) {
    this.state = state;
    for (const fn of this.listeners) fn();
  }
  show = (visible: boolean) => this.set({ ...this.state, visible });
  async start(binding: RobotBinding) {
    if (!['idle', 'error'].includes(this.state.phase)) return;
    const token = ++this.attempt;
    this.set({ phase: 'starting', binding, visible: true, requests: [] });
    this.timer = setTimeout(() => {
      if (token === this.attempt) void this.stop('启动超时，请检查插件后重试。');
    }, 90000);
    const receive = (e: EventData) => {
      if (token !== this.attempt) return;
      if (e.type === 'ready') {
        if (!e.panel || !/^https:\/\/anjian-im\.localhost\/[\da-f-]{36}\/$/.test(e.panel)) {
          void this.stop('机器人面板地址无效。');
          return;
        }
        clearTimeout(this.timer);
        this.set({ ...this.state, phase: 'running', panel: e.panel });
      } else if (e.type === 'fatal') {
        void this.stop('机器人服务已停止，请核对账号、模型和插件状态后再启动。');
      } else if (e.type === 'ask') {
        this.set({ ...this.state, requests: [...this.state.requests, e] });
      } else if (e.type === 'cancel' || e.type === 'settled') {
        this.set({
          ...this.state,
          requests: this.state.requests.filter((item) => item.id !== e.id && item.call !== e.id),
        });
      }
    };
    try {
      const opened = await this.driver.open(
        binding.caseId,
        binding.route,
        undefined,
        receive,
        false,
        { scope: binding.scope, version: binding.version },
      );
      if (token !== this.attempt) await this.driver.close(opened.id);
      else this.id = opened.id;
    } catch (e) {
      if (token === this.attempt) await this.stop(errorMessage(e));
    }
  }
  async answer(id: string, value: unknown) {
    if (!this.id || !this.state.requests.some((q) => q.id === id)) throw Error('请求已失效');
    await this.driver.dispatch(this.id, { type: 'answer', id, value });
  }
  async wechatAccess(enabled?: boolean, expected?: string) {
    const id = this.id;
    if (!id || this.state.phase !== 'running' || !this.driver.wechatAccess)
      throw Error('请在服务启动后刷新');
    const access = await this.driver.wechatAccess(id, enabled, expected);
    if (this.id !== id || !access) throw Error('无法核对微信绑定，请刷新');
    return access;
  }
  async stop(error?: string) {
    const token = ++this.attempt;
    clearTimeout(this.timer);
    const id = this.id;
    this.id = undefined;
    if (id) {
      this.set({ ...idle, phase: 'stopping' });
      await this.driver.close(id);
    }
    if (token === this.attempt) this.set(error ? { ...idle, phase: 'error', error } : idle);
  }
}
export const assistantRobot = new AssistantRobot();
