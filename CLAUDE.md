\# Iris Vision



Voice-first AI assistant for blind and visually impaired users.

Core loop: voice in → AI parses intent → action executes → Iris speaks back.

Primary use case: controlling Gmail by voice — read, compose, and send emails hands-free.

Users speak in casual natural language. Intent parsing deciphers what they mean and maps it to an action.



\## UI

\- The entire screen is one large tap target — no buttons, no navigation, no UI clutter

\- Every single action triggers haptic feedback

\- Background is an animated particle cloud system that reacts to voice and app state



\## Rules

\- Ask before adding dependencies

\- One focused change at a time

\- After each task, list files changed

\- Every error response must include a `spoken\_message` string

\- Minimal comments — use clear names instead



\## Git

\- Before committing, verify the change works (run the app or relevant test)

\- Only commit if verification passes

\- Write clear commit messages describing what changed

\- Commit after each completed phase

