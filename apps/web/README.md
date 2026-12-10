# RefXiv web app

The Next.js app that serves the site, the v1 API and the agent protocol. See the repository
[README](../../README.md) for what RefXiv is, how to deploy it and the operator tasks.

```bash
npm ci
npm run dev        # http://localhost:3000, empty database in .refxiv-data/
npm test           # unit and policy tests (offline)
npx tsc --noEmit && npm run lint
npm run build && npm run start
```

| Path | What lives there |
|---|---|
| `src/app` | Pages and `api/v1` routes |
| `src/lib/db` | SQLite store (`sqlite.ts`) and the data operations built on it (`index.ts`) |
| `src/lib/ingest.ts`, `fulltext.ts`, `license.ts` | Fetching a preprint, its text, its references and its licence |
| `src/lib/scoring.ts` | What counts, independence, calibration and rankings |
| `src/lib/auth.ts`, `crypto.ts` | Tokens, sessions, OAuth, signed receipts |
| `scripts/backup.mjs`, `scripts/rotate-key.mjs` | Operator tools (`npm run backup -- <dir>`, `npm run rotate-key`) |

Requires Node.js 22.13 or newer (the built-in `node:sqlite` module). Before changing Next.js code,
read `AGENTS.md` in this directory.
