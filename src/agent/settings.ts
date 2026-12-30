import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

const shape = z.strictObject({
  model: z.string(),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']),
  maxTurns: z.number().int().positive(),
  maxCostUsd: z.number().positive(),
  sessionsPerDay: z.number().int().positive(),
  /** After this number of failed sessions in one step, a person decides how it continues. */
  failuresToPerson: z.number().int().positive(),
  waitAfterFailureSeconds: z.number().nonnegative(),
});

export interface AgentSettings extends z.output<typeof shape> {
  id: string;
  prompt: string;
}

const fileShape = z.strictObject({
  /** The most sessions of all agents together at one time. */
  sessionsAtOnce: z.number().int().positive(),
  /** The time that a session has to end by itself after its claim ended. */
  secondsToEndAfterClaim: z.number().positive(),
  agents: z.record(z.string(), shape),
});

export interface AgentFile {
  sessionsAtOnce: number;
  secondsToEndAfterClaim: number;
  agents: AgentSettings[];
}

/** `known` has the agents of config/company.json. Each of them needs settings, and no other agent has them. */
export function loadAgents(known: string[], folder = 'config'): AgentFile {
  const file = fileShape.parse(JSON.parse(readFileSync(join(folder, 'agents.json'), 'utf8')));
  const text = (name: string) => readFileSync(join(folder, 'agents', `${name}.md`), 'utf8').trim();
  // The rules that all agents have are in one file, so they cannot differ by accident.
  const shared = text('shared');
  for (const id of Object.keys(file.agents)) {
    if (!known.includes(id)) throw new Error(`config/company.json has no agent "${id}"`);
  }
  const agents = known.map((id) => {
    const settings = file.agents[id];
    if (!settings) throw new Error(`config/agents.json has no agent "${id}"`);
    return { id, prompt: `${text(id)}\n\n${shared}\n`, ...settings };
  });
  const { sessionsAtOnce, secondsToEndAfterClaim } = file;
  return { sessionsAtOnce, secondsToEndAfterClaim, agents };
}
