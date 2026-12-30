# Relay

Relay moves work between teams. Each piece of work is one record. It goes through the queues of several
teams along a named route. People, agents and rules write to one log.

A route is not only a line. After a stage, two teams can work on the same item at the same time. A later
stage can wait for both of them. A team can also give another team a subtask on the item. The file
`config/routes/customer-feature-rollout.json` shows it: each stage names the stages that it comes after.

Relay is a demonstration. The company, the people and the work are made up.

The build has seven steps. The pull requests follow them in order: rules, service, screens, one agent, six
agents, work at the same time with subtasks, and a 3D view of the floor.

## Start the service

```sh
npm install
npm run demo    # Optional. Fills an empty Relay with made-up work.
npm start       # Builds the page and starts the service.
```

The service listens on this computer only. It prints a link that works one time, for ten minutes. For a new link,
run `npm run login`. The data is in `data/`. Another folder, port or name for the log:
`RELAY_DATA`, `RELAY_PORT`, `RELAY_OPERATOR`.

## Start the agents

Do this in a second window while the service runs:

```sh
npm run agents                 # all six agents
npm run agents -- docs-agent   # only the agents that you name
```

Each team has one agent. An agent takes items from the queue of its team, one at a time, and writes the
result of its stage. The agents use the Claude account that is signed in to Claude Code on this computer,
or `ANTHROPIC_API_KEY`. Each session costs money or uses your plan.

`config/agents.json` sets the model, the most turns, the most cost of a session and the most sessions in a
day for each agent, and the most sessions of all agents at one time. `config/agents/` has the instructions:
one file for each agent, and `shared.md` with the rules that all agents have.

An agent has the ten tools of Relay. It has no shell, no files and no web. It cannot answer a question,
approve a gate or accept a result. People do that on the page: Mara approves the launch note, Theo approves
the message to customers, and the owner accepts the finished item. **Stop work** on the page ends the
sessions.

## Where things are

- `config/` The made-up company, its limits and the routes.
- `src/core/` The rules. `decide.ts` takes the state and a command, and gives log entries or a refusal.
  `apply.ts` makes the state from the log. `queue.ts` has the order and the limits.
- `src/store/` The database, the results and the keys. The database refuses a change of the log.
- `src/server/` The web service.
- `src/agent/` The program that starts agents.
- `src/web/` The page. It uses the rules of `src/core/` to show the state.
- `src/web/floor/` The floor in three dimensions. `layout.ts` gives each team, path and box its place as
  plain numbers. `scene.ts` draws them with three.js and decides nothing. `config/floor.json` has the
  measures and the colours.
- `docs/decisions.md` Where the code differs from the plan, and why.

## Check the code

Node 22.12 or later is necessary.

```sh
npm install
npm run check
npm run e2e     # Browser tests on the built page.
```

The browser tests need Chromium: `npx playwright install chromium`. To use a browser that is already there,
set `CHROMIUM` to its path.

While you change the page, run `npm run service` and `npm run dev` in two windows.
