# Energy planner

A personal day planner that tracks energy points and builds in rest. Plain HTML, CSS and JavaScript, no build step.

- `npm start` serves it at http://localhost:4173
- `npm test` checks the energy rules
- Pushing to `main` runs the tests and publishes the `app` folder to https://chrisag90.github.io/energy-planner/
- On a phone, open that address and choose Add to Home Screen.

Data is kept in the browser's local storage on each device. Use Settings to save or restore a backup.
Starting numbers (check-in effects, rest thresholds, weekly limits) are first guesses, all near the top of `app/logic.js` or in `week`.
