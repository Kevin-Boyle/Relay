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

export function loadAgents(known: string[], folder = 'config'): AgentSettings[] {
  const file = z
    .record(z.string(), shape)
    .parse(JSON.parse(readFileSync(join(folder, 'agents.json'), 'utf8')));
  return Object.entries(file).map(([id, settings]) => {
    if (!known.includes(id)) throw new Error(`config/company.json has no agent "${id}"`);
    const prompt = readFileSync(join(folder, 'agents', `${id}.md`), 'utf8');
    return { id, prompt, ...settings };
  });
}
