import { convertFileSrc } from '@tauri-apps/api/core';
import { getCurrentWebview, type DragDropEvent } from '@tauri-apps/api/webview';
import { nativeRuntime } from '../services/repository';

export const materialSource = (path: string) => (nativeRuntime ? convertFileSrc(path) : path);

export async function watchMaterialDrop(
  element: HTMLElement,
  receive: (event: DragDropEvent) => void,
) {
  if (!nativeRuntime) return () => {};
  let inside = false;
  const stop = await getCurrentWebview().onDragDropEvent(({ payload }) => {
    // Native coordinates are physical pixels. Only the visible drop surface may consume the file.
    const hit =
      payload.type !== 'leave' &&
      document.elementFromPoint(
        payload.position.x / window.devicePixelRatio,
        payload.position.y / window.devicePixelRatio,
      );
    if (hit && element.contains(hit)) {
      inside = payload.type !== 'drop';
      receive(payload);
    } else if (inside) {
      inside = false;
      receive({ type: 'leave' });
    }
  });
  return () => {
    void Promise.resolve(stop()).catch(() => {});
  };
}
