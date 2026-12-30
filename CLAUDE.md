# Relay

A demonstration of work that moves between teams of people and agents. README.md tells how to run it.

## Commands

- npm run check Type check, lint and tests. Run it before each commit.
- npm run e2e Browser tests on the built page.
- npm start Page build and service. npm run demo fills an empty Relay first.
- npm run agents Starts the docs agent. It uses a real Claude account, so do not run it in a test.

## Rules

1. All data is made up. Do not add names, customers or work of a real company.
2. src/core holds the rules. It imports only src/core. It has no database, no network, no clock and no
   random call. The caller gives it the time.
3. Only the rules in src/core decide if an action is permitted. The other folders ask them.
4. An agent never answers a question, decides a gate or accepts a result.
5. Put names, limits and times in config/.
6. Do not weaken a test to make it pass.

## Writing

Comments, commit messages and pull request text use ASD-STE100 Simplified Technical English: short
sentences, active voice. A comment gives the reason for the code.
