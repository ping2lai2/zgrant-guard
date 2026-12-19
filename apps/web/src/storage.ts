import { appendEntry, parseStrictJson } from './core.ts';
import type { Decision, JournalEntry } from './core.ts';
import { DEMO_DECISION, DEMO_RULES } from './demo-fixtures.ts';

export const STORAGE_KEY = 'zgg:v1';

export interface StoredData {
  journal: JournalEntry[];
  decisions: Decision[];
}

export type LoadResult =
  | { ok: true; data: StoredData; fresh: boolean }
  | { ok: false; error: string };

export function createInitialDemoData(): StoredData {
  const journal = appendEntry([], 'rules-fixed', { rules: DEMO_RULES }, new Date().toISOString());
  return {
    journal,
    decisions: [DEMO_DECISION],
  };
}

export function loadStoredData(): LoadResult {
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(STORAGE_KEY);
  } catch (err) {
    return {
      ok: false,
      error: `Cannot access localStorage: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (raw === null) {
    return { ok: true, data: createInitialDemoData(), fresh: true };
  }

  try {
    const parsed = parseStrictJson(raw);
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed) ||
      !Array.isArray((parsed as Record<string, unknown>).journal) ||
      !Array.isArray((parsed as Record<string, unknown>).decisions)
    ) {
      return {
        ok: false,
        error: 'Stored zgg:v1 payload is corrupt (expected { journal, decisions } arrays).',
      };
    }
    const obj = parsed as { journal: JournalEntry[]; decisions: Decision[] };
    return {
      ok: true,
      data: { journal: obj.journal, decisions: obj.decisions },
      fresh: false,
    };
  } catch (err) {
    return {
      ok: false,
      error: `Stored zgg:v1 JSON is corrupt: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export function saveStoredData(data: StoredData): { ok: true } | { ok: false; error: string } {
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ journal: data.journal, decisions: data.decisions })
    );
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: `Failed to write localStorage (${STORAGE_KEY}): ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export function clearStoredData(): { ok: true } | { ok: false; error: string } {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: `Failed to clear localStorage (${STORAGE_KEY}): ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
