# Decisions

Places where the code does more than the plan says, or something different, with the reason.

## Rules

- **An item can make three side requests in its life.** The plan says three open ones. An item waits
  while its side request is open, so it never has more than one open. The limit on the total stops an
  agent that asks without an end.
- **Returned work and side requests pass the second team limit.** That limit counts work and waiting
  items. If it held them, two teams that wait for each other could stop for good.
- **The person who approves a gate cannot do the work of that stage.** The settings check finds a stage
  where nobody else can do it.
- **A stage makes only its own results.** A later team thus cannot change a text after its approval.
- **The owner cannot take a stage with a gate off the route.** A gate is where something would leave
  the company.
- **Expedite ends when the item goes to another team.** The lead of one team sets it for that team only.
- **A long history also asks the owner.** After 15 steps the item waits until the owner says how it
  continues.
- **A report of an agent is not in the log.** Agents report each minute, and the log must stay readable.

## Service

- **A key is a person's browser or an agent, never both.** The browser key is a cookie and the agent key
  is a header. A browser request must also come from a page of the service.
- **The browser says which made-up person acts.** One real person plays all the staff. The log has both
  names.
- **A result is a file, and the log has its hash.** The service does not open a file that was changed by
  hand.
- **At the start the service makes each state again from the log.** It does not start when they differ.
