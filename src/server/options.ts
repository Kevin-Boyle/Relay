import type { Store } from '../store/store.ts';

export function options() {
  return {
    folder: process.env.RELAY_DATA ?? 'data',
    port: Number(process.env.RELAY_PORT ?? 4750),
    operator: process.env.RELAY_OPERATOR ?? 'operator',
  };
}

export const loginLink = (store: Store, port: number): string =>
  `http://127.0.0.1:${port}/#login=${store.makeKey({ kind: 'login' }, 10)}`;
