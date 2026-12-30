import { upstream, withAfter } from './queue.ts';
import type { Settings } from './types.ts';

/** Finds mistakes in the settings that would leave an item without a way to its end. */
export function problemsOf({ company, routes }: Settings): string[] {
  const problems: string[] = [];
  const people = new Set(company.people.map((one) => one.id));
  const teams = new Set(company.teams.map((one) => one.id));
  const person = (id: string, where: string) => {
    if (!people.has(id)) problems.push(`${where}: "${id}" is not a person`);
  };
  const team = (id: string, where: string) => {
    if (!teams.has(id)) problems.push(`${where}: "${id}" is not a team`);
  };
  const once = (ids: string[], where: string) => {
    if (new Set(ids).size !== ids.length) problems.push(`${where}: an id is there two times`);
  };

  once(
    [...company.people, ...company.agents].map((one) => one.id),
    'people and agents',
  );
  once(
    company.teams.map((one) => one.id),
    'teams',
  );
  person(company.admin, 'admin');
  for (const one of company.people) team(one.team, one.id);
  for (const one of company.agents) {
    team(one.team, one.id);
    person(one.responsible, one.id);
  }
  for (const one of company.teams) {
    person(one.lead, one.id);
    if (one.inWork < 1 || one.open < one.inWork) problems.push(`${one.id}: the limits are wrong`);
  }
  once(
    routes.map((one) => one.type),
    'routes',
  );
  for (const route of routes) {
    if (route.stages.length === 0) problems.push(`${route.type}: there are no stages`);
    once(
      route.stages.map((one) => one.id),
      route.type,
    );
    const stages = withAfter(route.stages);
    const made = new Set(stages.flatMap((stage) => stage.makes));
    stages.forEach((stage, index) => {
      const where = `${route.type}, ${stage.id}`;
      team(stage.team, where);
      // A stage waits only for stages before it in the list, so no stage can wait for itself.
      const earlier = new Set(stages.slice(0, index).map((one) => one.id));
      for (const id of stage.after ?? []) {
        if (!earlier.has(id)) problems.push(`${where}: "${id}" is not a stage before it`);
      }
      if (stage.parent !== undefined) problems.push(`${where}: a route has no subtasks`);
      const before = upstream(stages, stage.id);
      const there = new Set(stages.filter((one) => before.has(one.id)).flatMap((one) => one.makes));
      for (const name of stage.needs) {
        if (!there.has(name)) problems.push(`${where}: no stage before it makes "${name}"`);
      }
      // Two stages that run at the same time must not write the same result.
      const twice = stages.find(
        (one, other) => other < index && one.makes.some((name) => stage.makes.includes(name)),
      );
      if (twice) problems.push(`${where}: ${twice.id} makes the same result`);
      if (!stage.gate) return;
      const { approver, result } = stage.gate;
      person(approver, where);
      if (!stage.makes.includes(result)) problems.push(`${where}: it does not make "${result}"`);
      // A person cannot approve their own work, so somebody else must be able to do it.
      const others = [...company.people, ...company.agents].filter(
        (one) => one.team === stage.team && one.id !== approver,
      );
      if (others.length === 0) problems.push(`${where}: nobody but the approver can do the work`);
    });
    once(
      route.doneChecks.map((one) => one.id),
      `${route.type}, done checks`,
    );
    for (const check of route.doneChecks) {
      if (check.by === 'person') continue;
      const ok =
        'approved' in check.by
          ? route.stages.some(
              (stage) => stage.gate?.result === (check.by as { approved: string }).approved,
            )
          : made.has(check.by.result);
      if (!ok) problems.push(`${route.type}: no stage can prove "${check.text}"`);
    }
  }
  return problems;
}
