import { appendEntry, canonicalJson, parseStrictJson } from './core.ts';
import type { Decision, JournalEntry } from './core.ts';
import { DEMO_DECISION, DEMO_RULES } from './demo-fixtures.ts';

export const STORAGE_KEY = 'zgg:v1';
export const EMPTY_SNAPSHOT_TOKEN = 'EMPTY';

export interface StoredData {
  journal: JournalEntry[];
  decisions: Decision[];
}

export type LoadResult =
  | { ok: true; data: StoredData; fresh: boolean }
  | { ok: false; error: string };

export interface StorageSnapshot {
  token: string;
  load: LoadResult;
}

export function createInitialDemoData(): StoredData {
  const journal = appendEntry([], 'rules-fixed', { rules: DEMO_RULES }, new Date().toISOString());
  return {
    journal,
    decisions: [DEMO_DECISION],
  };
}

export function computeSnapshotToken(data: StoredData): string {
  return `CANON:${canonicalJson({ journal: data.journal, decisions: data.decisions })}`;
}

export function readStorageSnapshot(): StorageSnapshot {
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(STORAGE_KEY);
  } catch (err) {
    return {
      token: 'ERROR',
      load: {
        ok: false,
        error: `Cannot access localStorage: ${err instanceof Error ? err.message : String(err)}`,
      },
    };
  }

  if (raw === null) {
    return {
      token: EMPTY_SNAPSHOT_TOKEN,
      load: { ok: true, data: createInitialDemoData(), fresh: true },
    };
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
        token: `CORRUPT:${raw}`,
        load: {
          ok: false,
          error: 'Stored zgg:v1 payload is corrupt (expected { journal, decisions } arrays).',
        },
      };
    }
    const obj = parsed as { journal: JournalEntry[]; decisions: Decision[] };
    const data: StoredData = { journal: obj.journal, decisions: obj.decisions };
    let token: string;
    try {
      token = computeSnapshotToken(data);
    } catch (err) {
      return {
        token: `CORRUPT:${raw}`,
        load: {
          ok: false,
          error: `Stored zgg:v1 contains non-canonicalizable data: ${err instanceof Error ? err.message : String(err)}`,
        },
      };
    }
    return {
      token,
      load: { ok: true, data, fresh: false },
    };
  } catch (err) {
    return {
      token: `CORRUPT:${raw}`,
      load: {
        ok: false,
        error: `Stored zgg:v1 JSON is corrupt: ${err instanceof Error ? err.message : String(err)}`,
      },
    };
  }
}

export function saveStoredData(data: StoredData): { ok: true; token: string } | { ok: false; error: string } {
  try {
    const token = computeSnapshotToken(data);
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ journal: data.journal, decisions: data.decisions })
    );
    return { ok: true, token };
  } catch (err) {
    return {
      ok: false,
      error: `Failed to write localStorage (${STORAGE_KEY}): ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export function isStrictExtension(local: StoredData, imported: StoredData): boolean {
  if (imported.journal.length <= local.journal.length) return false;
  try {
    for (let i = 0; i < local.journal.length; i++) {
      if (canonicalJson(imported.journal[i]) !== canonicalJson(local.journal[i])) {
        return false;
      }
    }
    const importedDecisions = new Set(imported.decisions.map((d) => canonicalJson(d)));
    for (const d of local.decisions) {
      if (!importedDecisions.has(canonicalJson(d))) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}
