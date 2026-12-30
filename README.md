# Relay

Relay moves work between teams. Each piece of work is one record. It goes through the queues of several
teams along a named route. People, agents and rules write to one log.

Relay is a demonstration. The company, the people and the work are made up.

The build has seven steps. The pull requests follow them in order: rules, service, screens, one agent, six
agents, a proof run, and a 3D view in its own repository.

## Start the service

```
npm run service
```

It listens on this computer only. It prints a link that works one time, for ten minutes. For a new link,
run `npm run login`. The data is in `data/`. Another folder, port or name for the log:
`RELAY_DATA`, `RELAY_PORT`, `RELAY_OPERATOR`.

## Where things are

- `config/` The made-up company, its limits and the routes.
- `src/core/` The rules. `decide.ts` takes the state and a command, and gives log entries or a refusal.
  `apply.ts` makes the state from the log. `queue.ts` has the order and the limits.
- `src/store/` The database, the results and the keys. The database refuses a change of the log.
- `src/server/` The web service.
- `docs/decisions.md` Where the code differs from the plan, and why.

## Check the code

Node 22.12 or later is necessary.

```sh
npm install
npm run check
```
