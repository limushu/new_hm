import service from '../../supabase/client.public.json';
import type { DeviceStore, Relay } from '../services/remote/transport';

// Supabase Realtime broadcast, JSON protocol v1. No database changes,
// presence metadata, workspace identity token or retained broadcast history.
export const realtime: Relay = (room, handlers) => {
  const topic = 'realtime:aj1-' + room;
  let socket: WebSocket | undefined;
  let timer: ReturnType<typeof setTimeout>;
  let heartbeat: ReturnType<typeof setInterval>;
  let attempt = 0;
  let closed = false;
  let seq = 0;
  let ready = false;
  const setReady = (next: boolean) => {
    if (ready !== next) handlers.connection((ready = next));
  };
  function reset() {
    clearTimeout(timer);
    clearInterval(heartbeat);
    const old = socket;
    socket = undefined;
    old?.close();
    setReady(false);
    if (!closed)
      timer = setTimeout(
        connect,
        Math.min(15000, 650 * 2 ** Math.min(5, attempt++)) + Math.random() * 300,
      );
  }
  function send(target: string, event: string, payload: unknown) {
    if (!socket || socket.readyState !== WebSocket.OPEN) throw Error('中继未连接');
    const ref = String(++seq);
    socket.send(JSON.stringify({ topic: target, event, payload, ref }));
    return ref;
  }
  function connect() {
    if (closed) return;
    let ws: WebSocket;
    try {
      const url = new URL('/realtime/v1/websocket', service.url);
      url.protocol = 'wss:';
      url.search = new URLSearchParams({ apikey: service.publicKey, vsn: '1.0.0' }).toString();
      socket = ws = new WebSocket(url);
    } catch {
      reset();
      return;
    }
    timer = setTimeout(reset, 12000);
    let join: string, ping: string | undefined;
    ws.onerror = ws.onclose = () => {
      if (ws === socket) reset();
    };
    ws.onopen = () => {
      if (ws !== socket) return;
      join = send(topic, 'phx_join', {
        config: {
          broadcast: { ack: false, self: false },
          presence: { enabled: false },
          postgres_changes: [],
          private: false,
        },
      });
    };
    ws.onmessage = ({ data }) => {
      if (socket !== ws || typeof data !== 'string' || data.length > 210000) return;
      let frame;
      try {
        frame = JSON.parse(data);
      } catch {
        return;
      }
      if (!frame) return;
      const { ref, event, payload } = frame;
      if (frame.topic === 'phoenix' && event === 'phx_reply' && ref === ping) ping = undefined;
      if (frame.topic !== topic) return;
      if (event === 'phx_close' || event === 'phx_error') {
        reset();
        return;
      }
      if (event === 'phx_reply' && ref === join && !ready) {
        if (payload?.status !== 'ok') {
          reset();
          return;
        }
        clearTimeout(timer);
        attempt = 0;
        heartbeat = setInterval(() => {
          if (ping || ws.readyState !== WebSocket.OPEN) reset();
          else ping = send('phoenix', 'heartbeat', {});
        }, 20000);
        setReady(true);
      } else if (
        ready &&
        event === 'broadcast' &&
        payload?.event === 'box' &&
        typeof payload?.payload?.body === 'string'
      )
        handlers.packet(payload.payload.body);
    };
  }
  function reconnect(event: Event) {
    if (closed || document.visibilityState === 'hidden') return;
    if (event.type === 'visibilitychange' && ready && socket?.readyState === WebSocket.OPEN) {
      // Keep an intact stream (e.g. when Windows is restored from the tray).
      // A dead socket fails heartbeat, which will create a new subscription.
      return;
    }
    reset();
    clearTimeout(timer);
    connect();
  }
  window.addEventListener('online', reconnect);
  document.addEventListener('visibilitychange', reconnect);
  connect();
  return {
    async publish(body) {
      const ws = socket;
      if (!ready || !ws || body.length > 205000) throw Error('无法传输，请检查连接');
      while (ws.bufferedAmount > 350000 && ws === socket)
        await new Promise((r) => setTimeout(r, 50));
      if (ws !== socket) throw Error('中继已重连');
      send(topic, 'broadcast', { type: 'broadcast', event: 'box', payload: { body } });
    },
    close() {
      closed = true;
      window.removeEventListener('online', reconnect);
      document.removeEventListener('visibilitychange', reconnect);
      reset();
    },
  };
};

// IndexedDB stores the structured-cloned, non-exportable key on this device.
// Deliberately outside workspace data, cloud sync, backups and localStorage.
function transaction<T>(write: boolean, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('anjian-device-pair', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('pair');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction('pair', write ? 'readwrite' : 'readonly');
        const request = run(tx.objectStore('pair'));
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject(tx.error);
      } catch (e) {
        reject(e);
      } finally {
        db.close();
      }
    };
  });
}
export const devices: DeviceStore = {
  read: (slot) => transaction(false, (store) => store.get(slot)),
  async write(slot, device) {
    if (device) await transaction(true, (store) => store.put(device, slot));
    else await transaction(true, (store) => store.delete(slot));
  },
};
