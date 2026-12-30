import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { problemsOf } from '../core/settings.ts';
import type { Settings } from '../core/types.ts';

const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));

export function loadSettings(folder = 'config'): Settings {
  const routes = join(folder, 'routes');
  const settings: Settings = {
    company: read(join(folder, 'company.json')),
    routes: readdirSync(routes)
      .filter((file) => file.endsWith('.json'))
      .sort()
      .map((file) => read(join(routes, file))),
  };
  const problems = problemsOf(settings);
  if (problems.length > 0) throw new Error(`The settings are wrong:\n${problems.join('\n')}`);
  return settings;
}
