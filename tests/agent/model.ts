import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

interface Request {
  tools?: { name: string }[];
  messages: { role: string; content: string | { type: string; content?: unknown }[] }[];
}

/**
 * A model with a script. It answers like the Claude API, so a test can use the real Agent SDK without an
 * account. Each turn calls one tool, and the last turn says that it is done.
 */
export class ScriptModel {
  readonly requests: Request[] = [];
  private server: Server | undefined;
  private readonly turns: [name: string, input: unknown][];

  constructor(turns: [name: string, input: unknown][]) {
    this.turns = turns;
  }

  async start(): Promise<string> {
    this.server = createServer(async (request, response) => {
      let text = '';
      for await (const part of request) text += part;
      if (request.method !== 'POST' || !request.url?.startsWith('/v1/messages?')) {
        if (request.url !== '/v1/messages') {
          response.writeHead(404, { 'content-type': 'application/json' }).end('{}');
          return;
        }
      }
      const body = JSON.parse(text) as Request;
      this.requests.push(body);
      const done = body.messages.filter(
        (one) =>
          one.role === 'assistant' &&
          Array.isArray(one.content) &&
          one.content.some((block) => block.type === 'tool_use'),
      ).length;
      const turn = body.tools?.length ? this.turns[done] : undefined;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (type: string, data: object) =>
        response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      const usage = { input_tokens: 10, output_tokens: 10 };
      send('message_start', {
        message: {
          id: `msg_${this.requests.length}`,
          type: 'message',
          role: 'assistant',
          model: 'claude-opus-5-6',
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage,
        },
      });
      const block = turn
        ? { type: 'tool_use', id: `toolu_${done}`, name: turn[0], input: {} }
        : { type: 'text', text: '' };
      send('content_block_start', { index: 0, content_block: block });
      const delta = turn
        ? { type: 'input_json_delta', partial_json: JSON.stringify(turn[1]) }
        : { type: 'text_delta', text: 'The step is done.' };
      send('content_block_delta', { index: 0, delta });
      send('content_block_stop', { index: 0 });
      const stop_reason = turn ? 'tool_use' : 'end_turn';
      send('message_delta', { delta: { stop_reason, stop_sequence: null }, usage });
      send('message_stop', {});
      response.end();
    });
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  stop(): void {
    this.server?.close();
    this.server?.closeAllConnections();
  }
}
