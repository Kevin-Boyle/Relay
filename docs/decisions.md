# Decisions

Places where the code does more than the plan says, or something different, with the reason.

## Rules

- **(Replaced, see the last section.) An item can make three side requests in its life.** The plan says three open ones. An item waits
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

## Screens

- **No undo after an answer.** The drawing had one. The log keeps each answer, and the item can move at
  once, so an undo would not be true. The page asks for a second step only where words go for good.
- **An outbox page.** It shows the approved messages to customers. Relay sends nothing.
- **The page makes the state with the same rules as the service.** It gets log entries and not a new state.
  All entries of one command come together.
- **A person starts the item again after an answer or an approval.** The item was back in the queue, and the
  place in the team was free for other work.

## Agents

- **A program starts the agent, not the agent itself.** The program claims, reports and gives the item back.
  The agent gets a key for one claim, and the key gives nothing after that claim.
- **The tools do not take an item or a claim number.** Both come from the key.
- **A question ends the session.** The next session starts from the item and its log. Nothing waits in memory.
- **After three failed sessions in one step the lead of the team decides.** If a person takes the step, the
  agent leaves it alone. The other items of that queue wait until the person starts it.
- **No sign-in or no money stops the program.** The item goes back and this does not count as a failure.
- **The limit of sessions in a day starts again with the program.** It protects against a program that runs
  alone, and not against a person who starts it again.
- **A session checks its own tools at the start.** It ends when there is one more or one less than the list.
- **Each team has one agent, and all agents have the same tools.** They differ in their instructions only.
  The rules that all agents share are in one file.
- **get_work tells the state of the approval.** The agent of a stage with a gate then knows if it writes,
  corrects or hands off, and does not have to work it out from the log.
- **All agents together have a limit of sessions at one time.** An agent takes a place only when it has
  work, so an agent without work cannot keep another one waiting.
- **The product agent writes the scope from the title and the outcome.** A new item has nothing else. The
  agent asks when they do not say who gets the feature.
- **A session has 60 seconds to end by itself after its claim ended.** The run with the real model showed
  that a stop right after the handoff made four of five sessions look failed and lost their cost.
- **Not built yet from step 5 of the plan:** the notice in Slack and the command line tool.

## Work at the same time and subtasks

Kevin saw the six agents work and said that work is not always one handoff after another. These
decisions change the first design.

- **A route is a graph.** A stage names the stages that it comes after. Two stages that come after the same
  stage start together. A stage that comes after two stages waits for both. Without a name, a stage comes
  after the one before it in the list, so an old route still works.
- **An item has one step for each stage.** Each step has its own holder, queue place, question and approval.
  The item itself is only open, ready or ended.
- **A claim number names the step.** No two claims of one item have the same number, so the commands of a
  holder need no stage.
- **A subtask replaces the side request.** It is a stage that a holder adds to the item for another team. It
  is not a second item. The holder chooses to continue or to stop until it is done. The stage cannot hand
  off while its subtask is open. The owner or the team that asked can drop it.
- **An agent always stops for its subtask.** It has no memory between sessions.
- **A subtask takes no seat in the limits of a team.** The stage that asked holds a seat until the subtask is
  done. With a seat for the subtask, two full teams with a subtask for each other would wait without an end.
  The random test found this.
- **An item can get six subtasks in its life,** and a subtask cannot have a subtask.
- **Work that goes back starts again only what follows it.** A stage at the same time that does not follow
  the target continues. Subtasks of the stages that start again go away.
- **A session reads the results of its own item only.** Subtasks are in the same item, so the tool takes no
  item.

## The floor

- **The floor is a page of Relay and not its own repository.** The plan had a second repository. In Relay the
  floor reads the same live state as the board, with the same rules, and needs no second sign-in.
- **A team stands where its stage is in the route.** Stages at the same time stand side by side. The paths
  between the teams show where the work splits and where it comes together.
- **An item has one box for each open step.** Two boxes of one item have the same colour and a line between
  them. A subtask is a smaller box with a line to the stage that asked for it.
- **The floor shows no made-up activity.** A figure stands only where a person or an agent holds a step.
- **A list beside the picture has the same work as text.** The picture is hidden from a screen reader.
