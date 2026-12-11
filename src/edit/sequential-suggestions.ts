/** Integer suggestions from confirmed edits, independent of tags, forms and OSM objects. */
interface Sample { key: string; value: string }
const integer = (value?: string) => value?.trim().match(/^-?\d+$/)?.[0];
const padding = (value: string) => { const digits = value.replace(/^-/, ''); return digits.length > 1 && digits[0] === '0' ? digits.length : 0; };
export interface SequenceSuggestion { value: string; step: string }

export class SequentialSuggestions {
  private scopes = new Map<string, Sample[]>();
  /** Correcting the same object updates its sample without advancing the sequence. */
  confirm(scope: string, key: string, value: string | undefined) {
    const samples = this.scopes.get(scope) ?? [];
    const at = samples.findIndex(s => s.key === key), valid = integer(value);
    if (!valid) { if (at >= 0) samples.splice(at, 1); return; }
    if (at >= 0) samples[at] = { key, value: valid }; else samples.push({ key, value: valid });
    this.scopes.delete(scope); this.scopes.set(scope, samples.slice(-128));
    if (this.scopes.size > 64) this.scopes.delete(this.scopes.keys().next().value!);
  }
  /** read checks current data, so undone/deleted/moved objects cannot supply stale samples. */
  suggest(scope: string, target: string, read: (key: string) => string | undefined): SequenceSuggestion | undefined {
    const samples = (this.scopes.get(scope) ?? []).filter(s => s.key !== target && integer(read(s.key)) === s.value);
    const last = samples.at(-1), previous = samples.at(-2);
    if (!last) return;
    const n = BigInt(last.value), difference = previous ? n - BigInt(previous.value) : 1n;
    const step = difference === 0n ? 1n : difference;
    const next = n + step, width = Math.max(padding(last.value), previous ? padding(previous.value) : 0);
    const digits = (next < 0n ? -next : next).toString().padStart(width, '0');
    return { value: (next < 0n ? '-' : '') + digits, step: step.toString() };
  }
}

/** Compare integers numerically, including zero-padded variants, without changing the suggestion. */
export function integerConflicts(value: string, target: string, objects: Iterable<Sample>): string[] {
  const valid = integer(value);
  if (!valid) return [];
  return [...objects].filter(s => s.key !== target && integer(s.value) !== undefined && BigInt(s.value.trim()) === BigInt(valid)).map(s => s.key);
}
