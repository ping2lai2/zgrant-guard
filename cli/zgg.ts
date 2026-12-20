// ZGrant Guard CLI (T3): verify bundles, sign decisions, key generation and demo keys.
// Runs directly on Node 22.18+ type stripping; no build step.
import { getRandomValues } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ed25519 } from '@noble/curves/ed25519.js';
import {
  bytesToHexLower,
  decisionHash,
  hexToBytes,
  ID_RE,
  isHex,
  parseStrictJson,
  signDecision,
  validateDecision,
  verifyBundle,
  verifyJournal,
} from '@zgg/core';
import type { Decision, JournalEntry } from '@zgg/core';

const USAGE = `Usage:
  zgg verify <bundle.json> [--expect-rules <64hex>]
  zgg sign <decision.json> --key <key.json>
  zgg keygen <memberId>
  zgg demo-keys`;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/g;

/** Escapes C0, DEL and C1 controls so untrusted text cannot inject terminal commands or lines. */
function escapeControl(value: string): string {
  return value.replace(CONTROL_RE, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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

  const keyText = readTextFile(keyPath);
  if (keyText === undefined) return 2;
  let keyValue: unknown;
  try {
    keyValue = parseStrictJson(keyText);
  } catch {
    // Never echo key-file contents or key names from parse errors.
    process.stderr.write('zgg sign: invalid key JSON\n');
    return 2;
  }
  if (!isPlainObject(keyValue)) {
    process.stderr.write('zgg sign: key file must be a JSON object\n');
    return 2;
  }
  const { memberId, secretKey } = keyValue;
  if (typeof memberId !== 'string' || !ID_RE.test(memberId)) {
    process.stderr.write('zgg sign: key file memberId must match [a-z0-9-]{1,32}\n');
    return 2;
  }
  if (!isHex(secretKey, 32)) {
    process.stderr.write('zgg sign: key file secretKey must be 64 lowercase hex\n');
    return 2;
  }
  const approval = signDecision(decisionHash(decision), memberId, hexToBytes(secretKey));
  process.stdout.write(`${JSON.stringify(approval, null, 2)}\n`);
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
    case 'sign':
      return cmdSign(rest);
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
