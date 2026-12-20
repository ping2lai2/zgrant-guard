# ZGrant Guard

**Zcash Build Weekend · Category IV — Governance & Coordination · testnet only**

**In one minute**

- **Problem:** a grant committee approves a payout, a treasurer sends it, and months later nobody can prove *who* authorized *this exact* amount to *this exact* recipient. The answer is usually a chat screenshot.
- **What Guard does:** committee members sign the exact decision with their own keys (conflicts of interest excluded, threshold enforced). Guard only then builds a strict ZIP-321 payment request whose **shielded memo carries the decision fingerprint**, so the payment itself points to its authorization.
- **How to check it:** anyone exports the grant file and runs `zgg verify` offline: exit 0 if signatures, quorum, journal and payment request all match; exit 1 if anything was changed.

Guard builds a payment request only for a decision that reached the committee's configured threshold (the demo uses 2 of 3) under rules the committee itself endorsed, counting only members **who had the right to vote**: a member with a declared conflict of interest is not counted. Votes belong to one exact version of the decision: editing the recipient or amount creates a new version with zero votes (an already approved original stays approved unless the rules change), and any rules change starts a new voting period. The ZIP-321 request carries a **fingerprint of the decision in its shielded memo** (`ZGG2;g=<grant>;m=<milestone>;d=<full 256-bit decision hash, 64 hex>`), so the recipient, or anyone holding the viewing key, can match the payout to the exact decision. Guard checks the *request* the wallet opens, not the transaction the wallet builds.

> Question it answers: *who, and on what terms, authorized paying exactly this amount to exactly this recipient?*

**Demo video (1:43):** [`media/zgrant-guard-demo.mp4`](media/zgrant-guard-demo.mp4): the full multi-user flow on testnet (create grant → invite links → in-browser keys → votes with a recused member → ZIP-321 request → memo check → offline `zgg verify`). The payment in the video uses a labelled demo txid; the real testnet payment is under *Live testnet evidence* below.

![ZGrant Guard: committee, treasurer and recipient/auditor roles](apps/web/screenshots/hero.png)

## Verify in 30 seconds

```sh
corepack pnpm install
node cli/zgg.ts verify fixtures/demo/bundle.valid.json \
  --expect-rules a3c41a6747a21e1995f406c7d015df1bd5f3ce7efd7cbfecd7c10507e3de1ff4   # exit 0: quorum, request and memo check out
node cli/zgg.ts verify fixtures/demo/bundle.tampered.json   # exit 1: the request pays a different recipient than the committee approved
```

The pinned hash is in this repo only for convenience; in real use the rules hash is published independently (grant page, forum) before voting. A passing bundle proves who authorized which request, not that funds arrived.

## Live testnet evidence

A real shielded payment made from a Guard payment request on 20 Dec 2026 (Zingo PC 3.1.1 (210), testnet, lightwalletd `testnet.zec.rocks`, sent over the Nym mixnet):

- Decision: the demo grant with the recipient replaced by our own second testnet wallet (a new version, approved by Boris and Dana; Aliya recused), 0.01 TAZ, decision hash `992763ce…f82a8cf9`.
- txid `031569672252bcbd2080f35b437e7a93d6e62353fb786466347c3e66dfbac4ec`.
- The memo copied from the **recipient's** wallet was pasted into *Check Wallet Memo Fingerprint*: "Memo matches the approved decision".
- Bundle: [`fixtures/testnet/bundle.testnet.json`](fixtures/testnet/bundle.testnet.json) (`demo:false`, state `closed`):

```sh
node cli/zgg.ts verify fixtures/testnet/bundle.testnet.json \
  --expect-rules a3c41a6747a21e1995f406c7d015df1bd5f3ce7efd7cbfecd7c10507e3de1ff4   # exit 0
```

The txid in the journal is the treasurer's statement; look it up in any testnet explorer or lightwalletd to confirm it was mined.

## How Zcash is used

1. **Decision fingerprint in the shielded memo.** The ZIP-321 request built from the approved decision puts `ZGG2;…;d=<64-hex decision hash>` into the memo. The recipient, or an auditor with a viewing key, sees in the payment itself which decision authorized it. Shielded memos let this link travel with the payment without publishing it on-chain.
2. **Strict ZIP-321 with independent parsing.** The request is generated, then parsed back by an independent strict parser and reconciled field by field: exactly one payment, only `address`/`amount`/`memo`, exact zatoshi amount, exact memo bytes. Anything extra is rejected.
3. **Testnet unified addresses with an Orchard receiver**, checked with a real UA decoder. Sapling-only, transparent, TEX and mainnet recipients are refused before voting, since NU8 testnet no longer accepts new Sapling payments. The memo is capped at **511 UTF-8 bytes** including the header, because Zingo caps memos at 511.
4. **Wallet memo check.** Paste the memo from the recipient's wallet and Guard tells you whether it matches the approved decision. This **does not prove receipt of funds.** A txid entered in Guard is the treasurer's statement; Guard does not scan the chain with a viewing key and does not control wallet signing.

## Architecture: how the pieces connect

```
 coordinator ─┐   invite links    ┌─ member (own browser: key generated locally,
              │ ───────────────▶  │   only the public key is uploaded)
              ▼                   ▼
        ┌──────────────── apps/web (React + Mantine, PWA) ────────────────┐
        │ role views: coordinator · committee member · treasurer ·        │
        │ recipient/auditor — all logic from packages/core + zip321        │
        └───────────────┬───────────────────────────────▲─────────────────┘
          POST signed   │ journal (strict extension)     │ GET grant / long-poll events
                        ▼                                │
        ┌──────── apps/server (grant relay, node:http, JSON files) ───────┐
        │ stores draft + bundle; verifies every append with packages/core; │
        │ never sees secret keys; capability tokens for invite/coordinator │
        └──────────────────────────────────────────────────────────────────┘
   treasurer: ZIP-321 link/QR ──▶ Zcash wallet (Zingo) ──▶ testnet, shielded memo ZGG2;…;d=<decision hash>
   auditor:   Export bundle.json ──▶ cli/zgg.ts verify  (offline, no server needed)
```

| Path | What it is |
|---|---|
| `packages/core` | Canonical hashing (RFC 8785), ed25519 signatures, quorum with recusals, hash-chained journal, bundle verification. Shared by web, server and CLI. |
| `packages/zip321` | Strict ZIP-321 builder/parser, testnet Unified Address (Orchard) check, memo fingerprint `ZGG2`. |
| `apps/web` | The app: create/open a grant, invite links, per-role screens, in-browser committee keys, payment request + QR, memo check, export. Also works fully offline in demo mode. |
| `apps/server` | Append-only grant relay. API contract: [`docs/server-api.md`](docs/server-api.md). |
| `cli/zgg.ts` | `zgg verify` and the file-based real mode (keygen, sign, add-approval). |
| `fixtures/` | Public DEMO keys and bundles (valid, tampered, broken, rules-pending) and the real testnet bundle. |

The server is a convenience, not a source of authority: every rule, vote and payment request is a signed, hash-chained journal entry, so the exported bundle verifies offline with `zgg verify`, without trusting the server or the web app.

## Quick start

Requires Node ≥ 22.18 (type stripping) and Corepack.

```sh
corepack pnpm install
corepack pnpm test            # ZIP-321 (node:test) + core, journal, CLI, server and web tests (Vitest)
corepack pnpm dev             # web UI at http://127.0.0.1:5173
node cli/zgg.ts verify fixtures/demo/bundle.valid.json   # exit 0 (call node directly: pnpm may rewrite exit codes)
```

### Multi-user flow with the grant server (recommended)

```sh
corepack pnpm server          # grant relay at http://127.0.0.1:8787 (stores grants in ./data)
corepack pnpm dev             # web UI; /api is proxied to the server
```

1. Open the web UI → **Create a grant**: grant ID, committee members (ID + display name only), threshold, recusals, the first payout (testnet UA, amount, memo). No keys are entered here.
2. Guard shows one **personal invite link per member**, a private **coordinator link** and the shared **grant link**. Send each member their invite link.
3. Each member opens the invite → **Create my key** (Ed25519 in the browser; the key file is downloaded, only the public key goes to the server). The coordinator sees keys arrive live.
4. When all keys are registered the coordinator clicks **Fix rules & start voting**.
5. Each member opens the grant link with their key loaded → **Endorse rules** → **Approve this decision**. Every signature is appended to the shared journal; everyone's page updates live. Recused members' approvals are recorded but not counted.
6. Treasurer opens the grant link → **Treasurer** → **Open payment request** (ZIP-321 link + QR) → pays → enters the txid → **Close milestone**.
7. Anyone can **Export bundle.json** and run `node cli/zgg.ts verify bundle.json` → exit 0.

The server is a dumb append-only relay (API: [`docs/server-api.md`](docs/server-api.md)): it never holds secret keys, accepts a journal update only if it strictly extends the stored journal and passes the same integrity checks, and the bundle stays verifiable offline without it. Invite and coordinator links carry capability tokens; treat them as private.

### Demo script (web UI, offline, public DEMO keys)

**Reset demo** starts with the rules already endorsed by all three DEMO members (status *Voting*); in real mode the committee endorses the rules first (see below).

1. Sign as **Aliya** and **Boris**. Aliya is recused on milestone `m1`, so the result is **"1 of 2 — payout stopped"**.
2. Sign as **Dana** → **Quorum reached**.
3. **Edit a copy** and change the recipient. The copy has **0 votes**, and the diff shows `recipient`. Go back to the original.
4. **Open payment request**: a `zcash:` link and QR appear, and the ZIP-321 reconciliation shows all checks green. Open the link in a testnet wallet (target: Zingo PC 3.1.1-210, *Pay URI*, Ctrl+Shift+P): amount 0.01 TAZ and memo `ZGG2;g=demo-grant;m=m1;d=…`. *Manually verified on 20 Dec 2026 in **Zingo PC 3.1.1 (210)**, testnet (lightwalletd `testnet.zec.rocks`): Pay URI imported the shielded recipient, 0.01 TAZ and the full memo `ZGG2;g=demo-grant;m=m1;d=1222c878…69fd96f955` + text (115 of 511 bytes) unchanged. Not covered by automated tests.*
5. Reload the page → **"Needs reconciliation"**: enter a txid or cancel with a reason. A second request is impossible.
6. Enter a txid (tick **demo txid** if no real payment was made) → **Close milestone**. Reload → closed.
7. Paste the memo from the wallet into **Verify memo** → "Memo matches the approved decision".
8. **Export bundle.json**, then run `node cli/zgg.ts verify <file>` → exit 0.

Reset with **Reset demo** (top right).

### CLI

```
zgg verify <bundle.json> [--expect-rules <64hex>]   exit 0 ok · 1 check failed · 2 corrupt/usage
zgg init --rules <rules.json> --decision <decision.json> [--decision ...] --out <bundle.json>
                                                    new bundle: rules fixed in the journal, decisions attached
zgg add-approval <bundle.json> <signature.json>... --out <new.json>
                                                    append rules endorsements and approvals made on other machines
                                                    (endorsements are applied first; votes for stale rules are refused)
zgg rules-hash <rules.json>                        prints the rulesHash to put into decision.json and publish
zgg sign-rules <rules.json> --key <key.json>       prints a rules endorsement (RulesSignature) for this member
zgg sign <decision.json> --key <key.json>          prints an Approval for this member
zgg keygen <memberId>                              new ed25519 key (keep secretKey private)
zgg demo-keys                                      lists the public DEMO keys
```

### Real mode (no DEMO keys)

Each member keeps their own key; nobody shares a secret. `zgg` below is shorthand for `node cli/zgg.ts`.

```sh
# 1. each member, on their own machine; publish only "pubkey"
zgg keygen aliya > aliya.key.json
zgg keygen boris > boris.key.json
zgg keygen dana  > dana.key.json
# 2. coordinator writes rules.json and decision.json (copy the shape of
#    fixtures/demo/rules.json and fixtures/demo/decision.json: put the members' pubkeys
#    into rules.json, keep "v": 1 in decision.json), then gets the rules hash,
#    sets it as "rulesHash" in decision.json and publishes it independently (grant page, chat)
zgg rules-hash rules.json            # prints the 64-hex rulesHash
zgg init --rules rules.json --decision decision.json --out bundle.json
# 3. each voting member, own machine: endorse the rules, then sign the decision
zgg sign-rules rules.json --key boris.key.json > boris.rules.json
zgg sign decision.json    --key boris.key.json > boris.approval.json
zgg sign-rules rules.json --key dana.key.json  > dana.rules.json
zgg sign decision.json    --key dana.key.json  > dana.approval.json
# 4. coordinator collects the files; endorsements are applied before votes
zgg add-approval bundle.json boris.rules.json dana.rules.json boris.approval.json dana.approval.json --out bundle.2.json
# 5. anyone: verify against the hash published in step 2
read -r PUBLISHED_RULES_HASH         # paste the published 64-hex hash
zgg verify bundle.2.json --expect-rules "$PUBLISHED_RULES_HASH"   # exit 0, approval-only
```

The threshold is whatever the rules set (1 to the number of members) and is fixed by the rules hash you pin with `--expect-rules`; check it before trusting a bundle. Votes count only after at least *threshold* members have endorsed the current rules (`rules-pending` until then; see `fixtures/demo/bundle.rules-pending.json`). The bundle can then be imported into the web UI to open the payment request. In the UI, **Add external signature** accepts the same Approval or rules-endorsement JSON, **Sign with my key** signs in the browser with a key held only in memory, and **Start a new grant** creates your own committee and decision. **Declare recusal** fixes new rules: members must endorse the new rules and re-approve; to rebind the decision to the new rules use **Edit a copy**. With two of three recused the UI shows *Quorum unreachable — threshold is never lowered*. A non-demo txid must be a 64-character hex Zcash txid.

Without `--expect-rules` the result is marked *internal consistency only*: compare the printed `rulesHash` with the published one.

| Fixture | `zgg verify` |
|---|---|
| `fixtures/demo/bundle.valid.json` (full flow, demo txid) | 0 `payment-request-checked` |
| `fixtures/demo/bundle.approval-only.json` | 0 `approval-only` |
| `fixtures/demo/bundle.tampered.json` (request pays another address) | 1 |
| `fixtures/demo/bundle.broken.json` (last journal entry edited) | 2 |
| `fixtures/demo/bundle.rules-pending.json` (rules not yet endorsed) | 1 `rules-pending` |

## Model

- **Rules**: members, ed25519 public keys, threshold 2, recusals. `rulesHash = sha256(JCS(rules))`, fixed in the journal before voting and endorsed by at least *threshold* members: each signs UTF-8 `zgg:rules:v1:` ‖ the 32 raw `rulesHash` bytes (domain-separated from decision signatures). Changing a recusal produces new rules, and old votes no longer count: only approvals recorded after the latest `rules-fixed` entry are counted, even if earlier rules are restored. Committee keys must be canonical, non-small-order ed25519 points; signatures are verified in strict (non-ZIP-215) mode.
- **Decision**: `{v:1, grantId, milestoneId, rulesHash, network:"test", recipient, amountZat, memo}`. `decisionHash = sha256(JCS(decision))` per RFC 8785. Members sign the 32 raw hash bytes.
- **Quorum**: a signature is checked with the key registered for that member. Duplicates count once. Recused votes are shown but not counted. Votes are grouped by decision version. Quorum for two versions → **conflict, stop**. Fewer eligible members than the threshold → **unreachable**; the threshold is never lowered. A vote for a version missing from the bundle → blocked.
- **Journal**: append-only and hash-chained (`seq`, `prevHash`). Rules, votes and requests come **only** from the journal. Payout status is derived from it: `rules-pending → voting → approved → request-open → sent (claimed) → closed`. A request is written to the journal **before** the link/QR is shown.

## Trust boundaries (honest limits)

- The committee endorses the rules, but the endorsing keys are listed in those same rules: a fully substituted committee could endorse and approve its own bundle. Pin the independently published `rulesHash` with `--expect-rules`.
- Rollback or full rewrite of the local journal is not detected without an external record of the head hash.
- Hidden relationships and collusion are not detected.
- A committee signature is **not** a transaction signature. Guard checks the *payment request*, not the built transaction (PCZT-level checks are out of scope).
- The journal is local: sending outside Guard, or repeating the request from another device, is not controlled.
- Several browser tabs are guarded by a compare-and-set check immediately before every write, plus reload on change. `localStorage` has no cross-tab lock, so two tabs writing in the same instant are not strictly serialized. Use one tab.
- The memo carries the full 32-byte decision hash, which *identifies* the decision; authority is proven by the full bundle. `ZGG1` (v1, truncated hash) memos are rejected as malformed.
- A matching memo does not prove funds arrived. "Received" requires the txid, amount and confirmations seen in the recipient's wallet.
- With the grant server, members sign on their own devices and the server relays the signed journal; it can withhold or roll back updates (it cannot forge signatures), so the final bundle is still checked offline with `zgg verify` and the published `rulesHash`. Without the server, people coordinate by passing files or *Send to next person* links; two coordinators working in parallel produce diverging journals, which Guard refuses to merge rather than guessing.
- Committee keys can be created in the browser (*My committee key*); the key file is downloaded and kept by the member. *Remember on this device* (off by default) stores it unencrypted in that browser's local storage — fine for testnet, not a key vault.
- Committee keys are unrelated to wallet keys. **DEMO keys in `fixtures/demo` are public test fixtures, never use them for anything real.** All data is fictional, testnet only.

## Roadmap

1. **Done in this build: invite links + shared relay** (see *Multi-user flow*). Next: anchor the journal head on-chain or in a public log so a server rollback is detectable.
2. **Mobile approver**: installable app (PWA first) with push "your signature is needed" and the key kept in the phone's secure storage (passkey / Secure Enclave / Keystore).
3. **Automatic payment check with a viewing key**: given the recipient's UFVK, Guard finds the payment on-chain and checks amount, memo and confirmations itself, so the txid is no longer only the treasurer's statement.
4. **Rules endorsement and first approval in one action**; grant templates for repeated milestones.
5. **Hosted relay** with accounts-free capability links and rate limits (the current relay is a single-process testnet prototype).

## Provenance

- Built during the hackathon weekend. The `packages/zip321` parser is copied from our own *Zcash Checkout Inspector*, written the same weekend. It vendors the MIT-licensed UA decoder from `Mgarpy/shielded-zec-checkout` (see `packages/zip321/vendor/mgarpy/NOTICE`), loaded through a generated ESM wrapper so it also runs in the browser.
- UI: React + [Mantine](https://mantine.dev) (dark and light themes), EN/RU/KZ interface.
- Dependencies: `@noble/curves` / `@noble/hashes` 2.5.1, `canonicalize` 5.1.0, React, Vite, `qrcode-generator` (local QR, no external services).

## Team and AI usage

- Team: solo entry.

  | Member | Role |
  | --- | --- |
  | Evgeny ([Telegram @ping2lai2](https://t.me/ping2lai2), GitHub `ping2lai2`) | Owner: scope and product decisions, AI team coordination, some hands-on coding, testnet wallet checks, demo video, submission |

- AI usage: Claude Opus coordinated the work: architecture, contract, integration and this README. Implementation was done by DeepSeek Harness (core quorum, journal, CLI) and Antigravity (payment layer, web UI). ChatGPT Codex did the research, plan critique and code reviews. All of this ran as supervised Orca workers. The human owner (Evgeny) set the scope and is responsible for the testnet wallet checks and the submission.

License: MIT.
