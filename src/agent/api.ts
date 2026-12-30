import { randomUUID } from 'node:crypto';
import type { Item } from '../core/types.ts';
import type { Entry, Order } from '../store/store.ts';

/** One step that an agent can claim or holds. */
export interface Work {
  item: Item;
  stage: string;
  claim: number;
}

export type Reply = { ok: true } | { ok: false; code: string; text: string };

/** The part of the web service that the dispatcher uses. The key is the key of one agent. */
export class Api {
  readonly url: string;
  private key = '';
  private readonly newKey: () => string;

  constructor(url: string, newKey: () => string) {
    this.url = url;
    this.newKey = newKey;
  }

  private async call(path: string, body?: unknown): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      if (this.key === '') this.key = this.newKey();
      const answer = await fetch(this.url + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { authorization: `Bearer ${this.key}`, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (answer.status !== 401 || attempt > 0) return answer.json();
      // A key ends after some days. The program can run for longer.
      this.key = '';
    }
  }

  /** Reads something that must be there. */
  private async read(path: string): Promise<unknown> {
    const answer = (await this.call(path)) as { ok?: boolean; text?: string };
    if (answer.ok === false) throw new Error(answer.text);
    return answer;
  }

  next = () => this.read('/api/next') as Promise<{ next: Work | null; held: Work[] }>;
  item = async (id: string) => ((await this.read(`/api/items/${id}`)) as { item: Item }).item;
  log = async (id: string) =>
    ((await this.read(`/api/items/${id}/log`)) as { entries: Entry[] }).entries;
  command = (command: Order) =>
    this.call('/api/commands', { request: randomUUID(), command }) as Promise<Reply>;
  report = (id: string, claim: number) =>
    this.call(`/api/items/${id}/report`, { claim }) as Promise<
      { ok: true; stopped: boolean } | { ok: false }
    >;
  session = async (id: string, claim: number): Promise<string> => {
    const answer = (await this.call(`/api/items/${id}/session`, { claim })) as { key?: string };
    if (!answer.key) throw new Error('The claim has ended');
    return answer.key;
  };
}
