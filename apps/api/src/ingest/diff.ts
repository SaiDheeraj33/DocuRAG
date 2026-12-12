import type { VersionChanges } from '@docurag/shared';
import { normalizeForMatch } from '../rag/citations';

/**
 * What changed between two versions of a document, by section.
 *
 * Users upload new versions of documents other people wrote, and the first
 * question is "what is different?". This compares the passages of the version
 * being replaced with the new one: sections added, sections removed, and in
 * sections present in both, the sentences and table rows that are new.
 *
 * Only the NEW wording is kept. The old version is purged when the new one
 * goes live, and its text must not survive in a "before" column. Removed
 * sections are named, and changed sections say how many old sentences went,
 * but no old sentence is stored.
 */

interface Part {
  sectionPath: string;
  content: string;
}

const MAX_SECTIONS = 20;
const MAX_CHANGED = 15;
const MAX_LINES = 3;
const MAX_LINE_CHARS = 240;

/** Section numbers change when a section is inserted above; the name is what identifies it. */
const sectionKey = (path: string) =>
  normalizeForMatch(path)
    .split(' › ')
    .map((p) => p.replace(/^(?:\d+(?:\.\d+)*\.?|[ivx]+\.|[a-z]\)|section \d+[.:]?)\s+/, ''))
    .join(' › ');

const fingerprint = (s: string) => normalizeForMatch(s).replace(/[^\p{L}\p{N}]+/gu, '');

/** Sentences of prose and rows of tables: the unit a reader would call "a change". */
function units(content: string): string[] {
  return content
    .split('\n')
    .filter((line) => !/^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*$/.test(line)) // table rule lines
    .flatMap((line) => line.split(/(?<=[.!?])\s+(?=[\p{Lu}\d"“(])/u))
    .map((u) => u.trim())
    .filter((u) => fingerprint(u).length >= 8);
}

interface Section {
  name: string;
  units: string[];
}

function bySection(parts: Part[]): Map<string, Section> {
  const out = new Map<string, Section>();
  for (const p of parts) {
    const key = sectionKey(p.sectionPath);
    const section = out.get(key) ?? { name: p.sectionPath || 'Opening text', units: [] };
    section.units.push(...units(p.content));
    out.set(key, section);
  }
  return out;
}

const clip = (s: string) => (s.length > MAX_LINE_CHARS ? `${s.slice(0, MAX_LINE_CHARS - 1)}…` : s);

export function diffVersions(previous: Part[], next: Part[], fromVersion: number): VersionChanges {
  const before = bySection(previous);
  const after = bySection(next);
  // Text that moved to another section is not a change in wording.
  const oldUnits = new Set([...before.values()].flatMap((s) => s.units.map(fingerprint)));
  const newUnits = new Set([...after.values()].flatMap((s) => s.units.map(fingerprint)));

  const added: string[] = [];
  const changed: VersionChanges['changed'] = [];
  let unchanged = 0;
  for (const [key, section] of after) {
    const old = before.get(key);
    if (!old) {
      added.push(section.name);
      continue;
    }
    const fresh = [...new Set(section.units.filter((u) => !oldUnits.has(fingerprint(u))))];
    const gone = new Set(old.units.map(fingerprint).filter((f) => !newUnits.has(f))).size;
    if (fresh.length === 0 && gone === 0) unchanged += 1;
    else
      changed.push({
        section: section.name,
        newText: fresh.slice(0, MAX_LINES).map(clip),
        newCount: fresh.length,
        removedCount: gone,
      });
  }
  const removed = [...before.entries()].filter(([k]) => !after.has(k)).map(([, s]) => s.name);

  const allNew = [...after.values()].flatMap((s) => s.units);
  const unseen = allNew.filter((u) => !oldUnits.has(fingerprint(u))).length;

  return {
    fromVersion,
    added: added.slice(0, MAX_SECTIONS),
    removed: removed.slice(0, MAX_SECTIONS),
    changed: changed.slice(0, MAX_CHANGED),
    unchanged,
    newShare: allNew.length === 0 ? 0 : Number((unseen / allNew.length).toFixed(2)),
    truncated:
      added.length > MAX_SECTIONS || removed.length > MAX_SECTIONS || changed.length > MAX_CHANGED,
  };
}
