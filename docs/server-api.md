# Grant server API (contract v1, branch `server-pipeline`)

The server is a **dumb, append-only relay**. It stores grants and invites, and accepts journal appends only if core verification passes. Authority still comes from member signatures; any client and the CLI can verify a grant offline. The server never sees secret keys.

Runtime: Node ≥ 22.18, plain `node:http`, no framework, no new deps. Storage: one JSON file per grant in `DATA_DIR` (default `./data`), writes via temp file + rename, per-grant in-process mutex. Started by `node apps/server/server.ts` (default port 8787). Vite dev server proxies `/api` → `http://127.0.0.1:8787`.

Tokens: 32 random bytes, base64url. Capability URLs; never logged.

## Lifecycle

1. **Draft.** Coordinator creates a grant draft: grantId, milestone, threshold, member slots `{id, name}`, recusals, and optionally the first decision (recipient, amountZat, memo). The server returns `coordinatorToken` and one `inviteToken` per member.
2. **Key setup.** Each member opens their invite link, creates a key **in their own browser**, and the client POSTs only the public key. The coordinator does **not** generate members' keys, because whoever holds a key can vote as that member.
3. **Fix rules.** When every slot has a pubkey, the coordinator presses *Fix rules*. The client builds `rules`, then creates the journal (`rules-fixed`) and the first decision, and PUTs them. The grant becomes **active**.
4. **Active.** Any participant with the grant link loads the grant, performs their role action client-side (endorse, approve, open request, claim, close), and POSTs the new journal. The server accepts it only if it is a strict extension of the stored journal and `verifyJournal` has no integrity errors. Semantic refusals are still enforced client-side, and verify reports them.

## Endpoints (JSON in and out; errors are `{error: code, message}` with 4xx)

| Method | Path | Auth | Body / result |
|---|---|---|---|
| POST | `/api/grants` | none | `{grantId, milestoneId, threshold, members:[{id,name}], recusals:[{milestoneId,memberId}], decision?:{recipient,amountZat,memo}}` → `201 {grantId, coordinatorToken, invites:[{memberId, inviteToken}]}`. 409 if grantId exists |
| GET | `/api/grants/:grantId` | none | `{grantId, status:'draft'|'active', draft:{…members:[{id,name,pubkey|null}]…}, bundle: Bundle|null, revision}` |
| POST | `/api/grants/:grantId/members/:memberId/pubkey` | `?invite=<token>` | `{pubkey}` (64 hex, valid strict ed25519 point via core) → `200`. 403 bad token, 409 if already set (unless same value) or grant active |
| POST | `/api/grants/:grantId/activate` | `?coord=<token>` | `{bundle}`: must contain `rules-fixed` whose rules members, pubkeys, threshold and recusals match the draft exactly, and decisions with matching grantId/rulesHash → `200 {revision}` |
| POST | `/api/grants/:grantId/journal` | none (signatures are the authority) | `{baseRevision, bundle}` → `200 {revision}` if bundle.journal strictly extends the stored one, head consistent, `verifyJournal` integrity OK. 409 `stale` if baseRevision ≠ current, so the client re-fetches |
| GET | `/api/grants/:grantId/events?since=<rev>` | none | long-poll up to 25 s → `{revision}` when changed (clients then GET) |

## Links (web)

- Grant: `/#/g/<grantId>`. The role is chosen on the page; a member is identified by their loaded or remembered key.
- Invite: `/#/g/<grantId>/invite/<memberId>/<inviteToken>`. Opens "Create your committee key" for that member.
- Coordinator: `/#/g/<grantId>/coord/<coordinatorToken>`. Shown once after creation; the client keeps it in localStorage.

## Landing page

Two options: **Create a grant** (wizard → draft → invite links to copy per member) and **Open a grant** (paste a link or grant ID). Demo mode stays available as "Try the demo" and works offline without the server.


## Invariants added after review (20 Dec)

- `POST /journal` returns `409 rules-immutable` if the appended part contains a `rules-fixed` entry: rules are fixed once, at activation, from the coordinator-approved draft.
- The Vite dev proxy redacts `invite=` / `coord=` tokens before logging upstream errors.
