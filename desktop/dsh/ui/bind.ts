import { bindSnapshotSelector as bind } from '@deepseek-ai/dsh-client-ui-renderer/src/client/bind.ts';
import type { ObservableSnapshot, SnapshotSelectorHook } from '@deepseek-ai/dsh-client-store';
export const bindSnapshotSelector: <T>(source: ObservableSnapshot<T>)=>SnapshotSelectorHook<T> = bind;
