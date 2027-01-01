# Energy planner

A personal planner for the goals you set yourself, with a quick daily check-in against each. It also helps with one unhelpful pattern at a time, with a morning prompt, an evening look back, and a day plan that tracks energy points and builds in rest. Goals, patterns and evening notes are hidden from assistants unless sharing is turned on in Settings. The app is plain HTML, CSS and JavaScript, no build step. It runs in two ways:

- **On its own**, as static files. Data stays in the browser on each device. Pushing to `main` runs the tests and publishes `app` to https://chrisag90.github.io/energy-planner/
- **With its server**, which adds a sign-in, syncing between devices and an MCP connector, so Claude or Gemini can help plan a day. It also sends rest reminders and the morning and evening prompts when the app is closed; on an iPhone or iPad, only once it's on the home screen.

## Commands
- `npm install`, then `npm run set-password`, then `npm start` runs the server at http://localhost:4180
- `npm test` checks the energy rules, goals, syncing, sign-in and the MCP tools
- `npm run static` serves the app without the server at http://localhost:4173

## Server settings
Set as environment variables. The server needs HTTPS in front of it when it is online.

| Name | Default | |
| --- | --- | --- |
| `PUBLIC_URL` | `http://localhost:4180` | The exact address people use, with no path |
| `PORT`, `HOST` | `4180`, `127.0.0.1` | Where it listens |
| `DATA_FILE` | `data/planner.db` | The database. Back this up |
| `PLANNER_ZONE` | `Europe/London` | Decides what "today" is for the agent. Reminders use each device's own time zone |
| `TRUST_PROXY` | `loopback` | Which proxy may report a visitor's address |

The connector address is `PUBLIC_URL` followed by `/mcp`. Changing the password signs out every device and disconnects any assistants.

## Where things are
- `app/logic.js`: energy rules, shared by the app and the server. The starting numbers are first guesses.
- `app/sync.js`: splits the plan into pieces so edits from two places are both kept.
- `server/mcp.js`: what an agent can see and do, and how it is asked to behave. It covers everything in the app except sharing, sign-in, notifications on a device, backups and deleting everything. Goals, patterns and evening notes refuse to open or change while sharing is off.
- `server/notify.js`: sends the daily prompts, planned rests and the end of a short break to each device that turned notifications on. Prompts never say what someone is working on. Its keys are in the database, so a restored backup keeps working.
- `server/auth.js`: the password, sessions and sign-in for Claude and Gemini.

## Running it with Docker
Put `PUBLIC_URL=https://your.address` in `.env`, make a `data` folder owned by user 1000 (or set `PLANNER_UID` to a user nothing else uses), then:

- `docker compose up -d --build` starts or updates it on `127.0.0.1:8092`. Put an HTTPS proxy in front that sets `X-Forwarded-For`.
- `docker compose exec planner node server/set-password.js` sets the password.
- `docker compose exec -T planner node server/backup.js` saves a copy in `data/backups` and keeps the last 14. Run it nightly.
- To restore: `docker compose down`, move `planner.db`, `planner.db-wal` and `planner.db-shm` aside, copy a backup to `data/planner.db`, then start it again.
