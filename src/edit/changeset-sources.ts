/** Changeset provenance is independent of renderers, data loaders and plugin lifecycles. */
export interface SourceRecord { kind: string; name: string }
export interface ChangesetSource extends SourceRecord { isActive(): boolean }
const legacy: Record<string, {source: string; tag: string}> = {
  imagery: {source: 'aerial imagery', tag: 'imagery_used'},
  street: {source: 'streetlevel imagery', tag: 'imagery_used'},
  custom: {source: 'custom imagery', tag: 'imagery_used'},
};
function record(kind: unknown, name: unknown): SourceRecord | undefined {
  if (typeof kind !== 'string' || typeof name !== 'string') return;
  const type = kind.trim().toLowerCase();
  if (!/^[a-z][a-z0-9_-]{0,39}$/.test(type)) return;
  const label = name.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/;/g, ',').trim();
  return label ? {kind: type, name: label.slice(0, 255)} : undefined;
}
function joined(values: Iterable<string>): string {
  let result = '';
  for (const value of new Set(values)) {
    const next = result ? `${result};${value}` : value;
    if (next.length <= 255) result = next;
  }
  return result;
}
export class ChangesetSources {
  private readonly providers = new Set<() => SourceRecord | undefined>();
  private readonly used = new Map<string, SourceRecord>();
  register(source: ChangesetSource): () => void {
    if (!source || typeof source !== 'object') return () => {};
    const valid = record(source.kind, source.name);
    if (!valid || typeof source.isActive !== 'function') return () => {};
    return this.registerProvider(() => source.isActive() ? valid : undefined);
  }
  /** Dynamic built-in sources (for example the currently selected imagery provider). */
  registerProvider(provider: () => SourceRecord | undefined): () => void {
    this.providers.add(provider);
    return () => { this.providers.delete(provider); };
  }

  /** Explicit legacy reporting; prefer register() for sources tied to layer state. */
  markUsed(kind: string, name: string): void {
    const value = record(kind, name);
    if (value) this.used.set(`${value.kind}\0${value.name}`, value);
  }
  /** Sample only when an OSM data operation commits, never on a view change or undo. */
  capture(): void {
    for (const provider of this.providers) {
      try { const value = provider(); if (value) this.markUsed(value.kind, value.name); }
      catch (error) { console.warn('Changeset source:', error); }
    }
  }
  tags(): Record<string, string> {
    const sources = new Set<string>(), names = new Map<string, Set<string>>();
    for (const value of this.used.values()) {
      const spec = Object.hasOwn(legacy, value.kind) ? legacy[value.kind] : {source: value.kind, tag: `source:${value.kind}`};
      sources.add(spec.source);
      if (!names.has(spec.tag)) names.set(spec.tag, new Set());
      names.get(spec.tag)!.add(value.name);
    }
    if (!sources.size) return {};
    return {source: joined(sources), ...Object.fromEntries([...names].map(([tag, values]) => [tag, joined(values)]))};
  }
  snapshot(): SourceRecord[] { return [...this.used.values()].map(value => ({...value})); }
  restore(values: unknown): void {
    this.clear();
    if (!Array.isArray(values)) return;
    for (const value of values) if (value && typeof value === 'object') this.markUsed(value.kind, value.name);
  }
  /** Clear accumulated provenance while keeping registrations for the next editing batch. */
  clear(): void { this.used.clear(); }
}
