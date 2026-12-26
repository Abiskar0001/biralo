# Biralo on the web

The same food log as the Android app, for phones without the app. Plain HTML, CSS and JavaScript,
with no build step.

- `domain.js`: the feeding rules, the same as `app/.../domain` in Kotlin. Change both together.
- `api.js`: the database, and the outbox for meals logged without internet.
- `app.js`: the screens.

The key in `api.js` is public by design. The database only answers phones that were approved.

Try it on your computer: run `python -m http.server` in this folder and open http://localhost:8000
