// ZGrant Guard CLI (T3): verify bundles, init grants, collect approvals, sign decisions,
// key generation and demo keys. Runs directly on Node 22.18+ type stripping; no build step.
import { getRandomValues } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ed25519 } from '@noble/curves/ed25519.js';
import {
  appendEntry,
  bytesToHexLower,
  decisionHash,
  endorsementSummary,
  exportBundle,
  hexToBytes,
  ID_RE,
  isHex,
  parseStrictJson,
  rulesHash,
  signDecision,
  signRules,
  validateDecision,
  validateRules,
  verifyApproval,
  verifyBundle,
  verifyJournal,
  verifyRulesSignature,
} from '@zgg/core';
import type { Approval, Decision, JournalEntry, Rules, RulesSignature } from '@zgg/core';

const USAGE = `Usage:
  zgg verify <bundle.json> [--expect-rules <64hex>]
  zgg init --rules <rules.json> --decision <decision.json> [--decision <more.json> ...] --out <bundle.json>
  zgg add-approval <bundle.json> <approval.json|rules-signature.json> [...] --out <new-bundle.json>
  zgg sign <decision.json> --key <key.json>
  zgg sign-rules <rules.json> --key <key.json>
  zgg rules-hash <rules.json>
  zgg keygen <memberId>
  zgg demo-keys`;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isErrnoError(error: unknown, code: string): boolean {
  return error instanceof Error && (error as NodeJS.ErrnoException).code === code;
}

const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/g;

/** Escapes C0, DEL and C1 controls so untrusted text cannot inject terminal commands or lines. */
function escapeControl(value: string): string {
  return value.replace(CONTROL_RE, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Same strict shape checks as the journal's approval payload validation. */
function approvalShapeError(value: unknown): string | null {
  if (!isPlainObject(value)) return 'approval must be a JSON object';
  const keys = Object.keys(value);
  const required = ['memberId', 'decisionHash', 'sig'];
  if (keys.length !== required.length || !required.every((key) => key in value)) {
    return 'approval must have exactly memberId, decisionHash and sig';
  }
  const { memberId, decisionHash: hash, sig } = value as Record<string, unknown>;
  if (typeof memberId !== 'string') return 'approval.memberId must be a string';
  if (!isHex(hash, 32)) return 'approval.decisionHash must be 64 lowercase hex';
  if (!isHex(sig, 64)) return 'approval.sig must be 128 lowercase hex';
  return null;
}

/** Same strict shape checks as the journal's rules-signature payload validation (K1). */
function rulesSignatureShapeError(value: unknown): string | null {
  if (!isPlainObject(value)) return 'rules-signature must be a JSON object';
  const keys = Object.keys(value);
  const required = ['memberId', 'rulesHash', 'sig'];
  if (keys.length !== required.length || !required.every((key) => key in value)) {
    return 'rules-signature must have exactly memberId, rulesHash and sig';
  }
  const { memberId, rulesHash: hash, sig } = value as Record<string, unknown>;
  if (typeof memberId !== 'string') return 'rules-signature.memberId must be a string';
  if (!isHex(hash, 32)) return 'rules-signature.rulesHash must be 64 lowercase hex';
  if (!isHex(sig, 64)) return 'rules-signature.sig must be 128 lowercase hex';
  return null;
}

/** Parses the value-file options --rules/--decision/--out in any order. */
interface InitOptions {
  rulesPath?: string;
  decisionPaths: string[];
  outPath?: string;
}

function parseInitArgs(args: string[]): InitOptions | number {
  const options: InitOptions = { decisionPaths: [] };
  const valueOptions: ReadonlyArray<'--rules' | '--decision' | '--out'> = [
    '--rules',
    '--decision',
    '--out',
  ];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const eq = arg.indexOf('=');
    const name = eq >= 0 ? arg.slice(0, eq) : arg;
    if (valueOptions.includes(name as (typeof valueOptions)[number])) {
      const value = eq >= 0 ? arg.slice(eq + 1) : args[i + 1];
      if (eq < 0) i++;
      if (value === undefined || value.length === 0) {
        return usageError(`${name} requires a file path`);
      }
      if (name === '--rules') {
        if (options.rulesPath !== undefined) return usageError('--rules specified twice');
        options.rulesPath = value;
      } else if (name === '--decision') {
        options.decisionPaths.push(value);
      } else {
        if (options.outPath !== undefined) return usageError('--out specified twice');
        options.outPath = value;
      }
    } else if (arg.startsWith('-')) {
      return usageError(`unknown option ${arg}`);
    } else {
      return usageError(`unexpected argument ${arg}`);
    }
  }
  if (options.rulesPath === undefined) return usageError('init requires --rules <rules.json>');
  if (options.decisionPaths.length === 0) {
    return usageError('init requires at least one --decision <decision.json>');
  }
  if (options.outPath === undefined) return usageError('init requires --out <bundle.json>');
  return options;
}

function cmdInit(args: string[]): number {
  const options = parseInitArgs(args);
  if (typeof options === 'number') return options;

  const rulesText = readTextFile(options.rulesPath!);
  if (rulesText === undefined) return 2;
  let rulesValue: unknown;
  try {
    rulesValue = parseStrictJson(rulesText);
  } catch (error) {
    process.stderr.write(`zgg init: invalid rules JSON: ${escapeControl(errorMessage(error))}\n`);
    return 2;
  }
  const rulesCheck = validateRules(rulesValue);
  if (!rulesCheck.ok) {
    process.stderr.write(`zgg init: invalid rules: ${escapeControl(rulesCheck.errors.join('; '))}\n`);
    return 2;
  }
  const rules = rulesCheck.value;
  const hash = rulesHash(rules);

  const decisions: Decision[] = [];
  const milestones = new Set<string>();
  for (const decisionPath of options.decisionPaths) {
    const decisionText = readTextFile(decisionPath);
    if (decisionText === undefined) return 2;
    let decisionValue: unknown;
    try {
      decisionValue = parseStrictJson(decisionText);
    } catch (error) {
      process.stderr.write(
        `zgg init: invalid decision JSON in ${escapeControl(decisionPath)}: ${escapeControl(errorMessage(error))}\n`
      );
      return 2;
    }
    // R6-2: validate each decision against the rules (grantId and friends), not just its rulesHash.
    const check = validateDecision(decisionValue, rules);
    if (!check.ok) {
      process.stderr.write(
        `zgg init: invalid decision in ${escapeControl(decisionPath)}: ${escapeControl(check.errors.join('; '))}\n`
      );
      return 2;
    }
    if (check.value.rulesHash !== hash) {
      process.stderr.write(
        `zgg init: decision in ${escapeControl(decisionPath)} has rulesHash ${check.value.rulesHash} but the rules hash is ${hash}\n`
      );
      return 2;
    }
    decisions.push(check.value);
    milestones.add(check.value.milestoneId);
  }
  if (milestones.size > 1) {
    process.stderr.write('zgg init: all decisions must share the same milestoneId\n');
    return 2;
  }

  if (existsSync(options.outPath!)) {
    process.stderr.write(`zgg init: refusing to overwrite existing file ${escapeControl(options.outPath!)}\n`);
    return 2;
  }
  const journal = appendEntry([], 'rules-fixed', { rules }, new Date().toISOString());
  const bundle = exportBundle(journal, decisions);
  try {
    // R6-6: exclusive creation — never clobber a file that appeared after the existence check.
    writeFileSync(options.outPath!, `${JSON.stringify(bundle, null, 2)}\n`, {
      encoding: 'utf8',
      flag: 'wx',
    });
  } catch (error) {
    if (isErrnoError(error, 'EEXIST')) {
      process.stderr.write(
        `zgg init: refusing to overwrite existing file ${escapeControl(options.outPath!)}\n`
      );
      return 2;
    }
    process.stderr.write(
      `zgg init: cannot write ${escapeControl(options.outPath!)}: ${escapeControl(errorMessage(error))}\n`
    );
    return 2;
  }
  process.stdout.write(
    `zgg init: wrote ${escapeControl(options.outPath!)} with rulesHash ${hash} and ${decisions.length} decision(s)\n`
  );
  return 0;
}

function cmdAddApproval(args: string[]): number {
  let bundlePath: string | undefined;
  let outPath: string | undefined;
  const approvalPaths: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--out' || arg.startsWith('--out=')) {
      if (outPath !== undefined) return usageError('--out specified twice');
      const value = arg === '--out' ? args[i + 1] : arg.slice('--out='.length);
      if (arg === '--out') i++;
      if (value === undefined || value.length === 0) return usageError('--out requires a file path');
      outPath = value;
    } else if (arg.startsWith('-')) {
      return usageError(`unknown option ${arg}`);
    } else if (bundlePath === undefined) {
      bundlePath = arg;
    } else {
      approvalPaths.push(arg);
    }
  }
  if (bundlePath === undefined) return usageError('add-approval requires a bundle file');
  if (approvalPaths.length === 0) {
    return usageError('add-approval requires at least one approval file');
  }
  if (outPath === undefined) return usageError('add-approval requires --out <new-bundle.json>');
  if (outPath === bundlePath) {
    return usageError('add-approval --out must be different from the input bundle');
  }
  if (existsSync(outPath)) {
    process.stderr.write(`zgg add-approval: refusing to overwrite existing file ${escapeControl(outPath)}\n`);
    return 2;
  }

  const bundleText = readTextFile(bundlePath);
  if (bundleText === undefined) return 2;

  const checkedBundle = verifyBundle(bundleText);
  if (checkedBundle.code === 2) {
    process.stderr.write('zgg add-approval: bundle is corrupt:\n');
    for (const reason of checkedBundle.reasons) {
      process.stderr.write(`  - ${escapeControl(reason)}\n`);
    }
    return 2;
  }

  let parsed: unknown;
  try {
    parsed = parseStrictJson(bundleText);
  } catch (error) {
    process.stderr.write(
      `zgg add-approval: invalid bundle JSON: ${escapeControl(errorMessage(error))}\n`
    );
    return 2;
  }
  if (!isPlainObject(parsed) || !Array.isArray(parsed.decisions) || !Array.isArray(parsed.journal)) {
    process.stderr.write('zgg add-approval: bundle must have decisions and journal arrays\n');
    return 2;
  }
  const decisions = parsed.decisions as Decision[];
  const journal = parsed.journal as JournalEntry[];

  // Current rules are the latest rules-fixed entry (the bundle verified, so rules are valid).
  let rules: Rules | undefined;
  for (const entry of journal) {
    if (entry.type === 'rules-fixed') {
      const check = validateRules(entry.payload.rules);
      if (check.ok) rules = check.value;
    }
  }
  if (rules === undefined) {
    process.stderr.write('zgg add-approval: bundle has no rules-fixed entry\n');
    return 2;
  }
  const currentRulesHash = rulesHash(rules);

  const decisionByHash = new Map<string, Decision>();
  for (const decision of decisions) {
    decisionByHash.set(decisionHash(decision), decision);
  }

  // R6-5: refuse to append to a journal that is already blocked by an invalid/semantic error.
  // Ordinary incomplete bundles (rules-pending, voting) stay writable.
  const inputVerify = verifyJournal(journal, decisions);
  if (!inputVerify.ok || inputVerify.state === undefined) {
    process.stderr.write('zgg add-approval: bundle is corrupt:\n');
    for (const reason of inputVerify.errors) {
      process.stderr.write(`  - ${escapeControl(reason)}\n`);
    }
    return 2;
  }
  if (inputVerify.state.status === 'blocked') {
    process.stderr.write('zgg add-approval: refusing to append to a blocked journal:\n');
    for (const reason of inputVerify.errors) {
      process.stderr.write(`  - ${escapeControl(reason)}\n`);
    }
    return 1;
  }

  // R6-1/R6-4: duplicate detection is scoped to the latest rules period.
  // Endorsement dedup: one rules-signature per distinct member per period (including earlier
  // files in this batch). Vote dedup: a member may resubmit a vote unless core already counted
  // one for the same member+decision in the latest period.
  let latestPeriodStart = 0;
  for (let i = journal.length - 1; i >= 0; i--) {
    if (journal[i]!.type === 'rules-fixed') {
      latestPeriodStart = i;
      break;
    }
  }
  const latestPeriodSignatures: RulesSignature[] = [];
  const endorsedMemberIds = new Set<string>();
  for (let i = latestPeriodStart + 1; i < journal.length; i++) {
    const entry = journal[i]!;
    if (entry.type === 'rules-signature') {
      latestPeriodSignatures.push(entry.payload);
      endorsedMemberIds.add(entry.payload.memberId);
    }
  }
  // Counted votes in the latest period, exactly as computed by core verify/quorum:
  // only approvals recorded after the endorsement threshold count, and only 'counted'
  // statuses block a resubmission (premature, rejected and other-period votes do not).
  const countedVotes = new Set<string>();
  for (const vote of inputVerify.state.verdict.perVote) {
    if (vote.status === 'counted') countedVotes.add(`${vote.memberId}\u0000${vote.decisionHash}`);
  }
  const batchCountedVotes = new Set<string>();

  const pendingSignatures: { filePath: string; payload: RulesSignature }[] = [];
  const pendingApprovals: { filePath: string; payload: Approval }[] = [];
  for (const filePath of approvalPaths) {
    const fileText = readTextFile(filePath);
    if (fileText === undefined) return 2;
    let value: unknown;
    try {
      value = parseStrictJson(fileText);
    } catch (error) {
      process.stderr.write(
        `zgg add-approval: invalid JSON in ${escapeControl(filePath)}: ${escapeControl(errorMessage(error))}\n`
      );
      return 2;
    }
    const approvalError = approvalShapeError(value);
    const signatureError = rulesSignatureShapeError(value);
    if (approvalError !== null && signatureError !== null) {
      const kind = isPlainObject(value) && 'rulesHash' in value ? 'rules-signature' : 'approval';
      const shapeError = kind === 'rules-signature' ? signatureError : approvalError;
      process.stderr.write(
        `zgg add-approval: invalid ${kind} in ${escapeControl(filePath)}: ${escapeControl(shapeError)}\n`
      );
      return 1;
    }
    if (signatureError === null) {
      // RulesSignature file (contract v2 K1): verify against the current rules.
      const signature = value as RulesSignature;
      if (!verifyRulesSignature(signature, rules)) {
        const foreign = signature.rulesHash !== rulesHash(rules);
        process.stderr.write(
          `zgg add-approval: rules-signature in ${escapeControl(filePath)} does not verify for member ${escapeControl(signature.memberId)} under the current rules${foreign ? ` (rulesHash does not match the current rules)` : ''}\n`
        );
        return 1;
      }
      if (endorsedMemberIds.has(signature.memberId)) {
        const exact = latestPeriodSignatures.some((existing) => existing.sig === signature.sig);
        process.stderr.write(
          exact
            ? `zgg add-approval: rules-signature in ${escapeControl(filePath)} is an exact duplicate of an already recorded rules-signature\n`
            : `zgg add-approval: rules-signature in ${escapeControl(filePath)} is a duplicate: member ${escapeControl(signature.memberId)} has already endorsed the current rules in this period\n`
        );
        return 1;
      }
      endorsedMemberIds.add(signature.memberId);
      latestPeriodSignatures.push(signature);
      pendingSignatures.push({ filePath, payload: signature });
      continue;
    }
    const approval = value as Approval;
    const decision = decisionByHash.get(approval.decisionHash);
    if (decision === undefined) {
      process.stderr.write(
        `zgg add-approval: approval in ${escapeControl(filePath)} references unknown decisionHash ${approval.decisionHash}\n`
      );
      return 1;
    }
    // R6-3: the matched decision must belong to the current (latest) rules period.
    if (decision.rulesHash !== currentRulesHash) {
      process.stderr.write(
        `zgg add-approval: approval in ${escapeControl(filePath)} is for stale rules: the decision's rulesHash ${decision.rulesHash} does not match the current rules hash ${currentRulesHash}\n`
      );
      return 1;
    }
    if (!verifyApproval(approval, rules)) {
      process.stderr.write(
        `zgg add-approval: signature in ${escapeControl(filePath)} does not verify for member ${escapeControl(approval.memberId)} under the current rules\n`
      );
      return 1;
    }
    const voteKey = `${approval.memberId}\u0000${approval.decisionHash}`;
    if (countedVotes.has(voteKey) || batchCountedVotes.has(voteKey)) {
      process.stderr.write(
        `zgg add-approval: approval in ${escapeControl(filePath)} is a duplicate: member ${escapeControl(approval.memberId)} already has a counted vote for this decision in the current rules period\n`
      );
      return 1;
    }
    batchCountedVotes.add(voteKey);
    pendingApprovals.push({ filePath, payload: approval });
  }

  // R6-1: within one batch, all rules-signatures are appended before the approvals,
  // regardless of the argument order on the command line.
  const at = new Date().toISOString();
  let newJournal = journal;
  try {
    for (const { payload } of pendingSignatures) {
      newJournal = appendEntry(newJournal, 'rules-signature', payload, at);
    }
    for (const { payload } of pendingApprovals) {
      newJournal = appendEntry(newJournal, 'approval', payload, at);
    }
  } catch (error) {
    // Illegal transition: the journal already has an open request or is closed.
    process.stderr.write(`zgg add-approval: ${escapeControl(errorMessage(error))}\n`);
    return 1;
  }

  // R6-5: check the prospective post-batch state. A newly recorded legitimate conflict is
  // allowed and reported; an approval that would still not count is refused (R6-1).
  const prospective = verifyJournal(newJournal, decisions);
  if (!prospective.ok || prospective.state === undefined) {
    process.stderr.write('zgg add-approval: the batch would corrupt the bundle:\n');
    for (const reason of prospective.errors) {
      process.stderr.write(`  - ${escapeControl(reason)}\n`);
    }
    return 1;
  }
  const postState = prospective.state;
  const endorsementCount = endorsementSummary(newJournal);
  const endorsed = endorsementCount?.endorsed ?? 0;
  const memberCount = rules.members.length;
  if (endorsed < rules.threshold) {
    for (const { filePath, payload } of pendingApprovals) {
      const decision = decisionByHash.get(payload.decisionHash);
      const recused =
        decision !== undefined &&
        rules.recusals.some(
          (recusal) =>
            recusal.milestoneId === decision.milestoneId && recusal.memberId === payload.memberId
        );
      if (recused) continue; // Recused votes stay recorded but uncounted, as today.
      process.stderr.write(
        `zgg add-approval: approval in ${escapeControl(filePath)} would not count: the rules must be endorsed first (${endorsed} of ${memberCount} members have endorsed, ${rules.threshold} required)\n`
      );
      return 1;
    }
  } else {
    for (const { filePath, payload } of pendingApprovals) {
      const vote = [...postState.verdict.perVote]
        .reverse()
        .find(
          (entry) =>
            entry.memberId === payload.memberId && entry.decisionHash === payload.decisionHash
        );
      if (vote === undefined || (vote.status !== 'counted' && vote.status !== 'recused')) {
        process.stderr.write(
          `zgg add-approval: approval in ${escapeControl(filePath)} would not count (${vote?.status ?? 'unknown status'})\n`
        );
        return 1;
      }
    }
  }

  const bundle = exportBundle(newJournal, decisions);
  try {
    // R6-6: exclusive creation — never clobber a file that appeared after the existence check.
    writeFileSync(outPath, `${JSON.stringify(bundle, null, 2)}\n`, {
      encoding: 'utf8',
      flag: 'wx',
    });
  } catch (error) {
    if (isErrnoError(error, 'EEXIST')) {
      process.stderr.write(
        `zgg add-approval: refusing to overwrite existing file ${escapeControl(outPath)}\n`
      );
      return 2;
    }
    process.stderr.write(
      `zgg add-approval: cannot write ${escapeControl(outPath)}: ${escapeControl(errorMessage(error))}\n`
    );
    return 2;
  }

  // Summary: exactly what verify reports (endorsements, countable votes, status).
  const verdict = postState.verdict;
  const approvalsAppended = pendingApprovals.length;
  const signaturesAppended = pendingSignatures.length;
  const appendedParts: string[] = [];
  if (approvalsAppended > 0) appendedParts.push(`${approvalsAppended} approval(s)`);
  if (signaturesAppended > 0) appendedParts.push(`${signaturesAppended} rules-signature(s)`);
  const lines: string[] = [
    `zgg add-approval: appended ${appendedParts.join(' and ')}; wrote ${escapeControl(outPath)}`,
  ];
  if (endorsementCount !== undefined) {
    lines.push(
      `rules endorsed: ${endorsementCount.endorsed} of ${memberCount} members (${endorsementCount.threshold} required)${
        endorsementCount.endorsed < endorsementCount.threshold ? ' (votes do not count yet)' : ''
      }`
    );
  }
  lines.push('votes:');
  for (const tally of verdict.tallies) {
    lines.push(`  - ${tally.decisionHash}: ${tally.counted}/${verdict.threshold} counted`);
  }
  lines.push(`verdict: ${verdict.status}`);
  lines.push(`state: ${postState.status}`);
  process.stdout.write(`${lines.join('\n')}\n`);
  return 0;
}

function usageError(message?: string): number {
  if (message !== undefined) process.stderr.write(`zgg: ${escapeControl(message)}\n`);
  process.stderr.write(`${USAGE}\n`);
  return 2;
}

function readTextFile(path: string): string | undefined {
  let bytes: Uint8Array;
  try {
    bytes = readFileSync(path);
  } catch (error) {
    process.stderr.write(
      `zgg: cannot read ${escapeControl(path)}: ${escapeControl(errorMessage(error))}\n`
    );
    return undefined;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    process.stderr.write(`zgg: cannot read ${escapeControl(path)}: file is not valid UTF-8\n`);
    return undefined;
  }
}

function stateOfBundleText(text: string): { verdict: string; status: string } {
  try {
    const parsed = parseStrictJson(text);
    if (isPlainObject(parsed) && Array.isArray(parsed.journal) && Array.isArray(parsed.decisions)) {
      const result = verifyJournal(
        parsed.journal as JournalEntry[],
        parsed.decisions as Decision[]
      );
      if (result.state !== undefined) {
        return { verdict: result.state.verdict.status, status: result.state.status };
      }
      return { verdict: 'invalid', status: 'invalid' };
    }
  } catch {
    // fall through
  }
  return { verdict: 'unknown', status: 'unknown' };
}

function cmdVerify(args: string[]): number {
  let bundlePath: string | undefined;
  let expectRules: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--expect-rules') {
      if (expectRules !== undefined) return usageError('--expect-rules specified twice');
      const value = args[i + 1];
      if (value === undefined || value.length === 0) {
        return usageError('--expect-rules requires a 64-hex value');
      }
      if (!isHex(value, 32)) return usageError('--expect-rules must be 64 lowercase hex');
      expectRules = value;
      i++;
    } else if (arg.startsWith('--expect-rules=')) {
      if (expectRules !== undefined) return usageError('--expect-rules specified twice');
      const value = arg.slice('--expect-rules='.length);
      if (value.length === 0) return usageError('--expect-rules requires a 64-hex value');
      if (!isHex(value, 32)) return usageError('--expect-rules must be 64 lowercase hex');
      expectRules = value;
    } else if (arg.startsWith('-')) {
      return usageError(`unknown option ${arg}`);
    } else if (bundlePath === undefined) {
      bundlePath = arg;
    } else {
      return usageError(`unexpected argument ${arg}`);
    }
  }
  if (bundlePath === undefined) return usageError('verify requires a bundle file');

  const text = readTextFile(bundlePath);
  if (text === undefined) return 2;

  const result = verifyBundle(text, expectRules !== undefined ? { expectRules } : undefined);
  const lines: string[] = [];
  lines.push(`result: ${result.kind}`);
  if (result.code === 2) {
    // Corrupt input: never print derived verdict/state or untrusted rulesHash claims.
    if (result.reasons.length > 0) {
      lines.push('reasons:');
      for (const reason of result.reasons) lines.push(`  - ${escapeControl(reason)}`);
    } else {
      lines.push('reasons: none');
    }
    process.stdout.write(`${lines.join('\n')}\n`);
    return result.code;
  }
  const bundleState = stateOfBundleText(text);
  lines.push(`rulesHash: ${result.rulesHash ?? '(unreadable)'}`);
  lines.push(`verdict: ${bundleState.verdict}`);
  lines.push(`state: ${bundleState.status}`);
  lines.push(`pinned: ${result.pinned}`);
  if (!result.pinned) {
    lines.push('internal consistency only — compare rulesHash with the published one');
  }
  if (result.reasons.length > 0) {
    lines.push('reasons:');
    for (const reason of result.reasons) lines.push(`  - ${escapeControl(reason)}`);
  } else {
    lines.push('reasons: none');
  }
  process.stdout.write(`${lines.join('\n')}\n`);
  return result.code;
}

/** Reads a key file for `command`; returns the pair or an exit code. Never echoes key contents. */
function readSecretKeyFile(path: string, command: string): { memberId: string; secretKey: Uint8Array } | number {
  const keyText = readTextFile(path);
  if (keyText === undefined) return 2;
  let keyValue: unknown;
  try {
    keyValue = parseStrictJson(keyText);
  } catch {
    // Never echo key-file contents or key names from parse errors.
    process.stderr.write(`zgg ${command}: invalid key JSON\n`);
    return 2;
  }
  if (!isPlainObject(keyValue)) {
    process.stderr.write(`zgg ${command}: key file must be a JSON object\n`);
    return 2;
  }
  const { memberId, secretKey } = keyValue;
  if (typeof memberId !== 'string' || !ID_RE.test(memberId)) {
    process.stderr.write(`zgg ${command}: key file memberId must match [a-z0-9-]{1,32}\n`);
    return 2;
  }
  if (!isHex(secretKey, 32)) {
    process.stderr.write(`zgg ${command}: key file secretKey must be 64 lowercase hex\n`);
    return 2;
  }
  return { memberId, secretKey: hexToBytes(secretKey) };
}

function cmdSign(args: string[]): number {
  let decisionPath: string | undefined;
  let keyPath: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--key') {
      if (keyPath !== undefined) return usageError('--key specified twice');
      const value = args[i + 1];
      if (value === undefined || value.length === 0) return usageError('--key requires a file path');
      keyPath = value;
      i++;
    } else if (arg.startsWith('--key=')) {
      if (keyPath !== undefined) return usageError('--key specified twice');
      const value = arg.slice('--key='.length);
      if (value.length === 0) return usageError('--key requires a file path');
      keyPath = value;
    } else if (arg.startsWith('-')) {
      return usageError(`unknown option ${arg}`);
    } else if (decisionPath === undefined) {
      decisionPath = arg;
    } else {
      return usageError(`unexpected argument ${arg}`);
    }
  }
  if (decisionPath === undefined || keyPath === undefined) {
    return usageError('sign requires a decision file and --key <key.json>');
  }

  const decisionText = readTextFile(decisionPath);
  if (decisionText === undefined) return 2;
  let decisionValue: unknown;
  try {
    decisionValue = parseStrictJson(decisionText);
  } catch (error) {
    process.stderr.write(`zgg sign: invalid decision JSON: ${escapeControl(errorMessage(error))}\n`);
    return 2;
  }
  const checked = validateDecision(decisionValue);
  if (!checked.ok) {
    process.stderr.write(`zgg sign: invalid decision: ${escapeControl(checked.errors.join('; '))}\n`);
    return 2;
  }
  const decision = checked.value;

  const key = readSecretKeyFile(keyPath, 'sign');
  if (typeof key === 'number') return key;
  const approval = signDecision(decisionHash(decision), key.memberId, key.secretKey);
  process.stdout.write(`${JSON.stringify(approval, null, 2)}\n`);
  return 0;
}

function cmdSignRules(args: string[]): number {
  let rulesPath: string | undefined;
  let keyPath: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--key') {
      if (keyPath !== undefined) return usageError('--key specified twice');
      const value = args[i + 1];
      if (value === undefined || value.length === 0) return usageError('--key requires a file path');
      keyPath = value;
      i++;
    } else if (arg.startsWith('--key=')) {
      if (keyPath !== undefined) return usageError('--key specified twice');
      const value = arg.slice('--key='.length);
      if (value.length === 0) return usageError('--key requires a file path');
      keyPath = value;
    } else if (arg.startsWith('-')) {
      return usageError(`unknown option ${arg}`);
    } else if (rulesPath === undefined) {
      rulesPath = arg;
    } else {
      return usageError(`unexpected argument ${arg}`);
    }
  }
  if (rulesPath === undefined || keyPath === undefined) {
    return usageError('sign-rules requires a rules file and --key <key.json>');
  }

  const rulesText = readTextFile(rulesPath);
  if (rulesText === undefined) return 2;
  let rulesValue: unknown;
  try {
    rulesValue = parseStrictJson(rulesText);
  } catch (error) {
    process.stderr.write(`zgg sign-rules: invalid rules JSON: ${escapeControl(errorMessage(error))}\n`);
    return 2;
  }
  const checked = validateRules(rulesValue);
  if (!checked.ok) {
    process.stderr.write(`zgg sign-rules: invalid rules: ${escapeControl(checked.errors.join('; '))}\n`);
    return 2;
  }

  const key = readSecretKeyFile(keyPath, 'sign-rules');
  if (typeof key === 'number') return key;
  const signature = signRules(rulesHash(checked.value), key.memberId, key.secretKey);
  process.stdout.write(`${JSON.stringify(signature, null, 2)}\n`);
  return 0;
}

/** Prints only the 64-hex rulesHash of a validated rules file (for init's decision.rulesHash). */
function cmdRulesHash(args: string[]): number {
  if (args.length !== 1) return usageError('rules-hash requires exactly one rules file');
  const rulesPath = args[0]!;
  const rulesText = readTextFile(rulesPath);
  if (rulesText === undefined) return 2;
  let rulesValue: unknown;
  try {
    rulesValue = parseStrictJson(rulesText);
  } catch (error) {
    process.stderr.write(`zgg rules-hash: invalid rules JSON: ${escapeControl(errorMessage(error))}\n`);
    return 2;
  }
  const checked = validateRules(rulesValue);
  if (!checked.ok) {
    process.stderr.write(`zgg rules-hash: invalid rules: ${escapeControl(checked.errors.join('; '))}\n`);
    return 2;
  }
  process.stdout.write(`${rulesHash(checked.value)}\n`);
  return 0;
}

function cmdKeygen(args: string[]): number {
  if (args.length !== 1) return usageError('keygen requires exactly one memberId');
  const memberId = args[0]!;
  if (!ID_RE.test(memberId)) {
    process.stderr.write('zgg keygen: memberId must match [a-z0-9-]{1,32}\n');
    return 2;
  }
  const secretBytes = new Uint8Array(32);
  getRandomValues(secretBytes);
  const secretKey = bytesToHexLower(secretBytes);
  const pubkey = bytesToHexLower(ed25519.getPublicKey(secretBytes));
  process.stderr.write(
    `zgg keygen: WARNING: keep this secret key private; anyone holding it can sign as ${escapeControl(memberId)}.\n`
  );
  process.stdout.write(`${JSON.stringify({ memberId, secretKey, pubkey }, null, 2)}\n`);
  return 0;
}

function cmdDemoKeys(args: string[]): number {
  if (args.length !== 0) return usageError('demo-keys takes no arguments');
  const dir = fileURLToPath(new URL('../fixtures/demo/', import.meta.url));
  const files = readdirSync(dir)
    .filter((name) => name.endsWith('.DEMO.key.json'))
    .sort();
  const lines: string[] = ['DEMO KEYS — public test fixtures only; never use for real funds or decisions'];
  for (const file of files) {
    const text = readTextFile(join(dir, file));
    if (text === undefined) return 2;
    const value = parseStrictJson(text);
    if (!isPlainObject(value)) continue;
    const memberId = typeof value.memberId === 'string' ? value.memberId : file;
    const pubkey = typeof value.pubkey === 'string' ? value.pubkey : '(missing)';
    lines.push(`${escapeControl(memberId)} ${escapeControl(pubkey)}`);
  }
  process.stdout.write(`${lines.join('\n')}\n`);
  return 0;
}

function run(argv: string[]): number {
  const command = argv[0];
  const rest = argv.slice(1);
  switch (command) {
    case 'verify':
      return cmdVerify(rest);
    case 'init':
      return cmdInit(rest);
    case 'add-approval':
      return cmdAddApproval(rest);
    case 'sign':
      return cmdSign(rest);
    case 'sign-rules':
      return cmdSignRules(rest);
    case 'rules-hash':
      return cmdRulesHash(rest);
    case 'keygen':
      return cmdKeygen(rest);
    case 'demo-keys':
      return cmdDemoKeys(rest);
    default:
      return usageError(command === undefined ? undefined : `unknown command "${command}"`);
  }
}

try {
  process.exitCode = run(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`zgg: ${escapeControl(errorMessage(error))}\n`);
  process.exitCode = 2;
}
