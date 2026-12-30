import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Options, query } from '@anthropic-ai/claude-agent-sdk';
import { TOOLS } from '../server/tool-names.ts';
import { type Job, NoModel } from './dispatcher.ts';

/** Problems of the account. A new attempt does not solve them. */
const FINAL = new Set([
  'authentication_failed',
  'oauth_org_not_allowed',
  'account_on_hold',
  'verification_required',
  'billing_error',
  'model_not_found',
  'cloud_credential_error',
]);
const FOR_A_TIME = new Set(['rate_limit', 'overloaded', 'server_error']);

export const ALLOWED = Object.keys(TOOLS).map((name) => `mcp__relay__${name}`);

/** The settings of a session. The agent has the tools of Relay and no shell, no files and no web. */
export function sessionOptions(job: Job, cwd: string): Options {
  const { agent } = job;
  return {
    systemPrompt: agent.prompt,
    model: agent.model,
    effort: agent.effort,
    maxTurns: agent.maxTurns,
    maxBudgetUsd: agent.maxCostUsd,
    cwd,
    tools: [],
    allowedTools: ALLOWED,
    permissionMode: 'dontAsk',
    settingSources: [],
    skills: [],
    plugins: [],
    strictMcpConfig: true,
    persistSession: false,
    mcpServers: {
      relay: {
        type: 'http',
        url: job.mcpUrl,
        headers: { authorization: `Bearer ${job.key}` },
        alwaysLoad: true,
      },
    },
    // The settings of Relay are not for the agent.
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter(([name]) => !name.startsWith('RELAY_')),
      ),
      // All tools are few and always there. The search for tools would add an entry of its own.
      ENABLE_TOOL_SEARCH: 'false',
    },
  };
}

/** Says what is wrong with the tools that the session really has. */
export function toolProblem(tools: readonly string[]): string | null {
  const extra = tools.filter((name) => !ALLOWED.includes(name));
  if (extra.length > 0) return `The session has tools that it must not have: ${extra.join(', ')}`;
  const missing = ALLOWED.filter((name) => !tools.includes(name));
  if (missing.length > 0) return `The session does not have: ${missing.join(', ')}`;
  return null;
}

export async function runClaude(job: Job): Promise<string> {
  const cwd = mkdtempSync(join(tmpdir(), 'relay-agent-'));
  const abortController = new AbortController();
  const stop = () => abortController.abort();
  job.signal.addEventListener('abort', stop);
  if (job.signal.aborted) stop();
  try {
    const prompt = `Do your step of ${job.item.id}. Start with get_work.`;
    const options = { ...sessionOptions(job, cwd), abortController };
    let end = '';
    let trouble = '';
    for await (const message of query({ prompt, options })) {
      if (message.type === 'system' && message.subtype === 'init') {
        const problem = toolProblem(message.tools);
        if (problem) throw new Error(problem);
      }
      if (message.type === 'assistant') trouble = message.error ?? '';
      if (message.type !== 'result') continue;
      const text = 'result' in message ? message.result : message.errors.join(' ');
      if (FINAL.has(trouble)) {
        const help =
          'Sign in with Claude Code, or set ANTHROPIC_API_KEY. Then start the agents again.';
        throw new NoModel(`${text} ${help}`, true);
      }
      if (FOR_A_TIME.has(trouble)) throw new NoModel(text, false);
      const cost = `${message.num_turns} turns, $${message.total_cost_usd.toFixed(2)}`;
      if (message.subtype !== 'success') {
        throw new Error(`${message.subtype} after ${cost}. ${text}`);
      }
      if (message.is_error) throw new Error(text);
      end = cost;
    }
    return end;
  } finally {
    stop();
    job.signal.removeEventListener('abort', stop);
    rmSync(cwd, { recursive: true, force: true });
  }
}
