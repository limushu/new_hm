/** An untrusted broadcast driver. Only sealed, bounded packets cross this port. */
export type Relay = (
  topic: string,
  events: {
    connection: (ready: boolean) => void;
    packet: (body: string) => void;
  },
) => { publish: (body: string) => Promise<void>; close: () => void };

export type Device = {
  room: string;
  paused?: boolean;
  key: CryptoKey;
  name: string;
  since: number;
};
export interface DeviceStore {
  read(slot: string): Promise<Device | undefined>;
  write(slot: string, device?: Device): Promise<void>;
}
export const offline = '连接已断开，请重新查看会话状态。未自动重发。';
