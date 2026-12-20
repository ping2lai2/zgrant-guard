// ZGrant Guard — shared contract (owned by the coordinator; change only via Opus).
// All hashed objects contain only strings and small safe integers (JCS-safe).
// Hex strings are lowercase.

export type Hex = string;

// ---------------------------------------------------------------------------
// Rules and decisions (PROJECT.md §3)
// ---------------------------------------------------------------------------
export interface Member {
  id: string; // [a-z0-9-]{1,32}, unique
  name: string; // display name, non-empty
  pubkey: Hex; // ed25519 public key, 64 hex, unique
}

export interface Recusal {
  milestoneId: string;
  memberId: string;
}

export interface Rules {
  version: 1;
  grantId: string; // [a-z0-9-]{1,32}
  members: Member[];
  threshold: number; // integer, 1..members.length
  recusals: Recusal[]; // declared before voting; changing them = new rules
}

export interface Decision {
  v: 1;
  grantId: string;
  milestoneId: string;
  rulesHash: Hex; // sha256(JCS(rules))
  network: 'test';
  recipient: string; // testnet unified address with an Orchard receiver
  amountZat: string; // canonical positive decimal integer string
  memo: string; // human text for the recipient; no personal data
}

/** Committee endorsement of a rules version (contract v2, task K1).
 *  sig = ed25519 over the bytes of UTF-8 "zgg:rules:v1:" followed by the 32 raw rulesHash bytes
 *  (domain-separated from decision approvals, which sign the 32 raw decision-hash bytes). */
export interface RulesSignature {
  memberId: string; // a member of the rules being endorsed
  rulesHash: Hex; // sha256(JCS(rules)) of the latest rules-fixed entry
  sig: Hex; // 128 hex
}

export interface Approval {
  memberId: string;
  decisionHash: Hex; // sha256(JCS(decision)), 64 hex
  sig: Hex; // ed25519 signature (128 hex) over the 32 raw hash bytes
}

// ---------------------------------------------------------------------------
// Quorum evaluation (ARCHITECTURE.md §4) — implemented in quorum.ts (T1)
// ---------------------------------------------------------------------------
export type VoteStatus =
  | 'counted' // valid, eligible, first vote of this member for this decision
  | 'duplicate' // same member, same decision, already counted
  | 'recused' // member recused on this milestone: shown, not counted
  | 'rejected' // unknown memberId or signature does not verify with the member's key
  | 'rules-mismatch' // decision.rulesHash != hash of the current rules
  | 'unknown-decision'; // decisionHash matches none of the supplied decisions

export interface VoteResult {
  index: number; // position in the approvals input
  memberId: string;
  decisionHash: Hex;
  status: VoteStatus;
  equivocation: boolean; // member has valid eligible votes for 2+ different decisions
}

export interface DecisionTally {
  decisionHash: Hex; // recomputed hash
  counted: number;
  memberIds: string[]; // members whose vote counted, sorted
}

export type VerdictStatus = 'approved' | 'pending' | 'conflict' | 'unreachable';

export interface Verdict {
  status: VerdictStatus;
  approvedHash?: Hex; // set only when status === 'approved'
  rulesHash: Hex;
  threshold: number;
  eligibleMembers: string[]; // members not recused on the milestone
  tallies: DecisionTally[]; // one per supplied decision, input order
  perVote: VoteResult[]; // one per approval, input order
  equivocators: string[]; // sorted member ids
}

// ---------------------------------------------------------------------------
// Diff — diff.ts (T1)
// ---------------------------------------------------------------------------
export interface FieldDiff {
  field: keyof Decision;
  before: string;
  after: string;
}

// ---------------------------------------------------------------------------
// Payment request — payment.ts (T2)
// ---------------------------------------------------------------------------
export type ReconcileProblem =
  | 'uri-invalid' // parser reported any issue, empty segment, duplicate param
  | 'payment-count' // not exactly one payment, or its index is not 0
  | 'extra-param' // anything besides address/amount/memo (label, message, req-*, other)
  | 'network' // not a testnet address
  | 'no-orchard' // unified address without an Orchard receiver
  | 'recipient' // address differs from decision.recipient
  | 'amount' // amount differs from decision.amountZat (exact zatoshi)
  | 'memo-missing'
  | 'memo' // memo bytes differ from paymentMemo(decision)
  | 'memo-too-long'; // > MAX_MEMO_BYTES

export interface ReconcileResult {
  ok: boolean;
  problems: ReconcileProblem[]; // empty iff ok
}

export type WalletMemoStatus =
  | 'matches' // exact paymentMemo(decision) (trailing whitespace/NUL padding from wallets trimmed)
  | 'fingerprint-mismatch' // ZGG2 header present but g/m/d differ
  | 'text-mismatch' // header matches, free text differs
  | 'malformed'; // no parsable ZGG2 header (ZGG1 memos from contract v1 are 'malformed')

export interface WalletMemoResult {
  status: WalletMemoStatus;
  header?: { grantId: string; milestoneId: string; fingerprint: Hex }; // fingerprint = full 64-hex decisionHash (K2)
}

// ---------------------------------------------------------------------------
// Journal (ARCHITECTURE.md §5) — journal.ts (T3)
// ---------------------------------------------------------------------------
export interface JournalPayloads {
  'rules-fixed': { rules: Rules };
  // Contract v2 (K1): after each rules-fixed, approvals count only once at least `threshold`
  // distinct members of THOSE rules have endorsed them with a rules-signature recorded EARLIER in
  // the journal (same rules period). Recused members may endorse (recusal is per milestone).
  // A rules-signature for another rulesHash, unknown member or bad sig is a SEMANTIC failure.
  'rules-signature': RulesSignature;
  approval: Approval;
  'request-opened': { decisionHash: Hex; uri: string };
  'paid-claimed': { txid: string; demo: boolean };
  cancelled: { reason: string };
  closed: Record<string, never>;
}
export type JournalEntryType = keyof JournalPayloads;

export type JournalEntry = {
  [K in JournalEntryType]: {
    seq: number; // 0, 1, 2, ... without gaps
    prevHash: Hex; // hash of previous entry; "0"*64 for seq 0
    type: K;
    payload: JournalPayloads[K];
    at: string; // ISO-8601 timestamp supplied by the caller
  };
}[JournalEntryType];

export type PayoutStatus =
  | 'rules-pending' // latest rules endorsed by fewer than threshold members; votes do not count yet
  | 'voting' // rules fixed and endorsed, no quorum yet
  | 'approved' // quorum for exactly one decision, no open request
  | 'request-open' // request-opened is the last payout entry; UI shows "needs reconciliation" after reload
  | 'sent-claimed' // paid-claimed recorded (txid as claimed by treasurer)
  | 'closed'
  | 'blocked'; // conflict or unreachable

export type PayoutAction = 'endorse-rules' | 'approve' | 'open-request' | 'claim-paid' | 'cancel' | 'close';

export interface PayoutState {
  status: PayoutStatus;
  verdict: Verdict;
  openRequest?: { decisionHash: Hex; uri: string };
  claim?: { txid: string; demo: boolean };
  allowed: PayoutAction[];
}

export interface JournalVerifyResult {
  // ok=false only for STRUCTURAL corruption (bundle code 2): bad schema, seq gap, broken prevHash
  // chain, first entry not rules-fixed, illegal transition order.
  // SEMANTIC failures (request-opened without quorum for its decisionHash, uri !== buildRequest(decision),
  // conflict/unreachable) keep ok=true, set state.status='blocked' and are listed in errors (code 1).
  ok: boolean;
  errors: string[]; // human-readable, no secrets
  head?: { seq: number; hash: Hex };
  state?: PayoutState; // present iff ok
}

// ---------------------------------------------------------------------------
// Bundle (ARCHITECTURE.md §3, §6) — bundle.ts (T3)
// ---------------------------------------------------------------------------
export interface Bundle {
  v: 1;
  decisions: Decision[];
  journal: JournalEntry[];
  head: { seq: number; hash: Hex };
}

export type BundleVerifyKind = 'approval-only' | 'payment-request-checked' | 'failed' | 'corrupt';

export interface BundleVerifyResult {
  code: 0 | 1 | 2;
  kind: BundleVerifyKind;
  rulesHash?: Hex;
  pinned: boolean; // true iff expectRules was supplied and matched
  reasons: string[];
}

// ---------------------------------------------------------------------------
// Public function signatures (implementations live in the named modules).
// T4 may stub these until the real modules are merged.
// ---------------------------------------------------------------------------
export interface CoreApi {
  // canon.ts (T0)
  canonicalJson(value: unknown): string;
  sha256Hex(data: Uint8Array | string): Hex;
  rulesHash(rules: Rules): Hex;
  decisionHash(decision: Decision): Hex;
  parseStrictJson(text: string): unknown;
  // validate.ts (T0)
  validateRules(value: unknown): ValidationResult<Rules>;
  validateDecision(value: unknown, rules?: Rules): ValidationResult<Decision>;
  formatPaymentMemo(grantId: string, milestoneId: string, fingerprint: Hex, text: string): string;
  // sign.ts (T1)
  signDecision(decisionHash: Hex, memberId: string, secretKey: Uint8Array): Approval;
  verifyApproval(approval: Approval, rules: Rules): boolean;
  // Contract v2 (K1)
  signRules(rulesHash: Hex, memberId: string, secretKey: Uint8Array): RulesSignature;
  verifyRulesSignature(signature: RulesSignature, rules: Rules): boolean; // key registered in `rules`, strict ed25519
  // quorum.ts (T1)
  evaluate(rules: Rules, decisions: Decision[], approvals: Approval[]): Verdict;
  // diff.ts (T1)
  diffDecisions(before: Decision, after: Decision): FieldDiff[];
  // payment.ts (T2)
  paymentMemo(decision: Decision): string;
  buildRequest(decision: Decision): string;
  reconcile(uri: string, decision: Decision): ReconcileResult;
  checkWalletMemo(text: string, decision: Decision): WalletMemoResult;
  // journal.ts (T3)
  appendEntry<K extends JournalEntryType>(
    journal: JournalEntry[],
    type: K,
    payload: JournalPayloads[K],
    at: string
  ): JournalEntry[]; // returns a new array; throws on STRUCTURAL illegality only (order/shape).
  // Callers (web) must run verifyJournal(newJournal, decisions) and refuse to persist/show a request
  // unless ok && state.status === 'request-open' with no errors.
  entryHash(entry: JournalEntry): Hex;
  verifyJournal(journal: JournalEntry[], decisions: Decision[]): JournalVerifyResult;
  // bundle.ts (T3)
  exportBundle(journal: JournalEntry[], decisions: Decision[]): Bundle;
  verifyBundle(input: string, opts?: { expectRules?: Hex }): BundleVerifyResult;
}

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; errors: string[] };
