import type { TagChange } from './session';
import { tr, lang, type Lang } from '../i18n';

/** Название для комментария: перевод отношения или контура, затем обычное name. */
export function commentBuildingName(tags: Record<string, string>, outline?: Record<string, string>, language = lang): string | undefined {
  return [tags[`name:${language}`], outline?.[`name:${language}`], tags.name, outline?.name]
    .map((name) => name?.trim()).find((name) => !!name);
}

/** Context comes from live building membership, including unchanged parent objects. */
export interface CommentContext {
  groupOf(key: string): string | undefined;
  isGroup(key: string): boolean;
  buildingName(key: string): string | undefined;
  fixedTags?(key: string): string[];
  floorNumbering?: 'ground' | 'first';
  language?: 'ru' | 'en';
}

type Kind = keyof ReturnType<typeof kindNames>;
function kindNames(language: Lang) { return {
  building: tr('здания', undefined, language), part: tr('части здания', undefined, language),
  entrance: tr('входы', undefined, language), window: tr('окна', undefined, language), door: tr('двери', undefined, language),
  wall: tr('стены', undefined, language), room: tr('помещения', undefined, language), corridor: tr('коридоры', undefined, language),
  column: tr('колонны', undefined, language), stairs: tr('лестницы', undefined, language), elevator: tr('лифты', undefined, language),
  escalator: tr('эскалаторы', undefined, language), tree: tr('деревья', undefined, language), forest: tr('леса и ряды деревьев', undefined, language),
  barrier: tr('ограждения', undefined, language), passage: tr('проезды', undefined, language), railway: tr('железнодорожные пути', undefined, language),
  road: tr('дороги', undefined, language), poi: tr('сведения об организациях', undefined, language),
  indoor: tr('элементы плана этажа', undefined, language), other: tr('объекты', undefined, language),
} as const; }
const yes = (v?: string) => !!v && v !== 'no';
function kindOfTags(t: Record<string, string>): Kind | undefined {
  if (yes(t['building:part'])) return 'part';
  if (yes(t.building) || t.type === 'building') return 'building';
  if (yes(t.entrance)) return 'entrance';
  if (yes(t.window)) return 'window';
  if (yes(t.door) || t.indoor === 'door') return 'door';
  if ((t.highway === 'steps' || t.stairs === 'yes') && yes(t.conveying)) return 'escalator';
  if (t.highway === 'elevator' || yes(t.elevator)) return 'elevator';
  if (t.indoor === 'stairs' || t.highway === 'steps' || t.stairs === 'yes' || t.room === 'stairs' || t.room === 'steps') return 'stairs';
  if (['wall', 'room', 'corridor', 'column'].includes(t.indoor)) return t.indoor as Kind;
  if (t.room) return 'room';
  if (t.natural === 'tree') return 'tree';
  if (t.natural === 'wood' || t.natural === 'tree_row' || t.landuse === 'forest') return 'forest';
  if (t.barrier) return 'barrier';
  if (t.railway) return 'railway';
  if (t.tunnel === 'building_passage') return 'passage';
  if (t.highway) return 'road';
  if (t.shop || t.office || t.amenity) return 'poi';
  if (t.indoor) return 'indoor';
}
function component(c: TagChange): Kind {
  return (c.deleted ? kindOfTags(c.before) : kindOfTags(c.after) ?? kindOfTags(c.before)) ?? 'other';
}
export function isIndoorChange(c: TagChange): boolean {
  return ['door', 'wall', 'room', 'corridor', 'column', 'stairs', 'elevator', 'escalator', 'indoor'].includes(component(c));
}
function categoryNames(language: Lang) { return {
  height: tr('высота', undefined, language), floors: tr('этажность', undefined, language),
  roofShape: tr('форма крыш', undefined, language), roofHeight: tr('высота крыш', undefined, language),
  roofFloors: tr('этажность крыш', undefined, language), roofDirection: tr('направление крыш', undefined, language),
  roofOrientation: tr('ориентация крыш', undefined, language), roofPitch: tr('наклон крыш', undefined, language),
  name: tr('названия', undefined, language), use: tr('назначение', undefined, language),
  roofColour: tr('цвет крыш', undefined, language), roofMaterial: tr('материал крыш', undefined, language),
  facadeColour: tr('цвет фасадов', undefined, language), facadeMaterial: tr('материал фасадов', undefined, language),
  roof: tr('параметры крыш', undefined, language), levels: tr('этажи размещения', undefined, language),
  repeat: tr('повторение на этажах', undefined, language), business: tr('сведения об организациях', undefined, language),
  tags: tr('теги', undefined, language), geometry: tr('геометрия', undefined, language),
  covered: tr('защищённость от осадков', undefined, language), tunnel: tr('тип тоннелей', undefined, language),
  passage: tr('проезд через здание', undefined, language), facade: tr('отделка фасадов', undefined, language),
} as const; }
type Category = keyof ReturnType<typeof categoryNames>;
function category(tag: string): Category {
  if (tag === 'height' || tag === 'min_height' || tag === 'building:eaves:height') return 'height';
  if (['building:levels', 'building:min_level'].includes(tag)) return 'floors';
  if (tag === 'roof:shape') return 'roofShape';
  if (tag === 'roof:height') return 'roofHeight';
  if (tag === 'roof:angle') return 'roofPitch';
  if (tag === 'roof:levels') return 'roofFloors';
  if (tag === 'roof:direction') return 'roofDirection';
  if (tag === 'roof:orientation') return 'roofOrientation';
  if (tag === 'roof:colour') return 'roofColour';
  if (tag === 'roof:material') return 'roofMaterial';
  if (tag === 'building:colour') return 'facadeColour';
  if (['building:material', 'building:facade:material'].includes(tag)) return 'facadeMaterial';
  if (tag.startsWith('roof:')) return 'roof';
  if (tag === 'covered') return 'covered';
  if (tag === 'tunnel') return 'tunnel';
  if (tag === 'level') return 'levels';
  if (tag === 'repeat_on') return 'repeat';
  if (tag === 'name' || tag.startsWith('name:')) return 'name';
  if (['building','building:use','building:part'].includes(tag)) return 'use';
  if (/^(shop|office|amenity|brand|contact:|opening_hours)/.test(tag)) return 'business';
  return 'tags';
}
interface Fact { action: 'add' | 'delete' | 'edit' | 'fix' | 'assemble' | 'members' | 'relationAdd' | 'relationDelete'; kind: Kind; detail?: Category; floors?: string; fix?: 'units' | 'door'; passage?: boolean; }
interface Block { key?: string; facts: Fact[]; }

/** Semantic objects only: supporting nodes never contribute feature counts. */
export function suggestComment(changes: TagChange[], ctx: CommentContext): string {
  const language = ctx.language ?? lang;
  const kinds = kindNames(language), categories = categoryNames(language);
  const floorText = (c: TagChange) => {
    const t = c.deleted ? c.before : c.after;
    const raw = [t.level, t.repeat_on].filter(Boolean).join(';');
    if (!raw) return undefined;
    // Do not guess malformed values or truncate a set of floors.
    const values: number[] = [];
    for (const token of raw.split(';')) {
      const m = token.trim().match(/^(-?\d+(?:\.\d+)?)(?:\s*-\s*(-?\d+(?:\.\d+)?))?$/);
      if (!m) return undefined;
      const a = Number(m[1]), b = m[2] === undefined ? a : Number(m[2]);
      if (b < a || b - a > 30) return undefined;
      values.push(a, b);
      for (let n = Math.ceil(a); n <= b; n++) values.push(n);
    }
    const floors = [...new Set(values)].sort((a,b) => a-b).map(n => n >= 0 && ctx.floorNumbering === 'first' ? n + 1 : n);
    const labels: string[] = [];
    for (let i = 0; i < floors.length; i++) {
      const a = floors[i];
      if (a === 0 && ctx.floorNumbering === 'ground') { labels.push(tr('наземный', undefined, language)); continue; }
      let j = i;
      while (j + 1 < floors.length && floors[j + 1] === floors[j] + 1 && !(floors[j + 1] === 0 && ctx.floorNumbering === 'ground')) j++;
      if (j - i >= 2) { labels.push(`${a}–${floors[j]}`); i = j; }
      else labels.push(String(a));
    }
    if (labels.length > 6) return undefined;
    if (floors.length === 1) return floors[0] === 0 && ctx.floorNumbering === 'ground'
      ? tr('на наземном этаже', undefined, language) : tr('на этаже {floor}', { floor: labels[0] }, language);
    return tr('этажи: {floors}', { floors: labels.join(', ') }, language);

  };
  const blocks = new Map<string, Block>();
  const add = (key: string | undefined, fact: Fact) => {
    const id = key ?? '';
    if (!blocks.has(id)) blocks.set(id, {key, facts: []});
    blocks.get(id)!.facts.push(fact);
  };
  // Membership also provides grouping for deleted or newly attached parts.
  const parents = new Map<string, string>();
  for (const c of changes) if (ctx.isGroup(c.key) || c.before.type === 'building' || c.after.type === 'building')
    for (const m of [...c.membersBefore ?? [], ...c.members ?? []]) parents.set(`${m.type}/${m.ref}`, c.key);
  for (const c of changes) {
    const kind = component(c);
    if (kind === 'other' && !Object.keys(c.before).length && !Object.keys(c.after).length) continue;
    const group = ctx.isGroup(c.key) || c.before.type === 'building' || c.after.type === 'building';
    const recorded = c.feature.commentBuildingKey;
    const key = group ? c.key : ctx.groupOf(c.key) ?? parents.get(c.key)
      ?? (recorded ? ctx.groupOf(recorded) ?? parents.get(recorded) ?? recorded : undefined)
      ?? (kind === 'building' ? c.key : undefined);
    const floors = floorText(c);
    if (group && c.created) add(key, {action:(c.members ?? c.feature.relMembers)?.some(m => m.role === 'part') ? 'assemble' : 'relationAdd',kind});
    else if (group && c.deleted) add(key, {action:'relationDelete',kind});
    else if (c.deleted || c.created) add(key, {action:c.deleted ? 'delete':'add',kind,floors});
    else if (!kindOfTags(c.before) && kindOfTags(c.after)) {
      add(key, {action:'add',kind,floors});
      continue;
    } else if (kindOfTags(c.before) && !kindOfTags(c.after)) {
      // Removing an opening's tags removes the opening even if its supporting node remains.
      add(key, {action:'delete',kind,floors});
      continue;
    }
    if (group && !c.created && !c.deleted && c.members) {
      const id = (m: {type:string;ref:number;role:string}) => `${m.type}/${m.ref}/${m.role}`;
      if (JSON.stringify(c.members.map(id).sort()) !== JSON.stringify((c.membersBefore ?? []).map(id).sort())) add(key,{action:'members',kind});
    }
    if (c.created || c.deleted) continue;
    const details = new Set(c.diff.filter(d => !d.tag.startsWith('(')).map(d => category(d.tag)));
    const geometry = !!(c.nodeMoves?.length || c.wayNodes || (!group && c.members));
    if (geometry) details.add('geometry');
    const fixed = ctx.fixedTags?.(c.key) ?? [];
    if (fixed.length) {
      const units = fixed.every(tag => ['height','min_height','roof:height'].includes(tag)
        && /^[-+]?\d+(?:[.,]\d+)?\s*m$/.test(c.before[tag]?.trim() ?? '')
        && Number(c.before[tag].replace(',', '.').replace(/\s*m$/, '')) === Number(c.after[tag]));
      const door = fixed.every(tag => ['entrance','door','indoor'].includes(tag)) && c.after.indoor === 'door' && !c.after.entrance;
      if (units || door) {
        // Normalizing 4m → 4 changes notation, not the physical building height.
        for (const tag of fixed) {
          const detail = category(tag);
          if (!c.diff.some(d => !d.tag.startsWith('(') && !fixed.includes(d.tag) && category(d.tag) === detail)) details.delete(detail);
        }
      }
      add(key,{action:'fix',kind,fix:units ? 'units' : door ? 'door' : undefined});
    }
    for (const detail of details) add(key,{action:'edit',kind,detail,floors,passage:detail === 'tunnel' && c.after.tunnel === 'building_passage'});
  }
  interface Clause { text: string; priority: number; }
  type Detail = 'full' | 'compact' | 'brief';
  const actions = ['assemble', 'relationAdd', 'relationDelete', 'members', 'add', 'delete', 'edit', 'fix'] as const;
  const updated = tr('уточнены: ', undefined, language);
  const relationText = (action: Fact['action'], count: number) => {
    if (action === 'assemble') return count > 1
      ? tr('части собраны в отношения type=building', undefined, language)
      : tr('части собраны в отношение type=building', undefined, language);
    if (action === 'relationAdd') return count > 1
      ? tr('созданы отношения type=building', undefined, language)
      : tr('создано отношение type=building', undefined, language);
    if (action === 'relationDelete') return count > 1
      ? tr('удалены отношения type=building', undefined, language)
      : tr('удалено отношение type=building', undefined, language);
    return tr('изменён состав частей', undefined, language);
  };
  const briefCategory = (detail: Category): Category => {
    if (detail.startsWith('roof')) return 'roof';
    if (detail.startsWith('facade')) return 'facade';
    return detail;
  };
  const clauses = (facts: Fact[], detail: Detail, collective = false): Clause[] => {
    const result: Clause[] = [];
    const push = (text: string, priority: number) => result.push({ text, priority });
    for (const action of actions) {
      const selected = facts.filter(f => f.action === action);
      if (!selected.length) continue;
      if (['assemble', 'relationAdd', 'relationDelete', 'members'].includes(action)) {
        push(relationText(action, selected.length), action === 'assemble' ? 90 : 75);
      } else if (action === 'fix') {
        for (const fix of new Set(selected.map(f => f.fix))) push(fix === 'units'
          ? tr('исправлены единицы измерения высоты', undefined, language)
          : fix === 'door' ? tr('исправлены теги внутренних дверей', undefined, language)
          : tr('исправлены ошибки тегов', undefined, language), 90);
      } else if (action === 'add' || action === 'delete') {
        const byFloor = new Map<string, Set<string>>();
        for (const f of selected) {
          const floor = detail === 'full' ? f.floors ?? '' : '';
          if (!byFloor.has(floor)) byFloor.set(floor, new Set());
          byFloor.get(floor)!.add(kinds[f.kind]);
        }
        for (const [floor, subjects] of byFloor) push((action === 'add'
          ? tr('добавлены: ', undefined, language) : tr('удалены: ', undefined, language))
          + [...subjects].join(', ') + (floor ? ` (${floor})` : ''), 85);
      } else {
        // Keep 3D parameters as parameters, including in the shortest mixed summaries.
        const building = selected.filter(f => f.kind === 'building' || f.kind === 'part');
        const parameterGroups = collective ? [building] : [building.filter(f => f.kind === 'building'), building.filter(f => f.kind === 'part')];
        for (const group of parameterGroups) {
          if (!group.length) continue;
          const details = [...new Set(group.map(f => detail === 'brief' ? briefCategory(f.detail!) : f.detail!))];
          // In brief summaries, an unspecific tag edit must not crowd out actual parameters.
          const shown = detail === 'brief' && details.length > 1 ? details.filter(d => d !== 'tags') : details;
          const prefix = !collective && group[0].kind === 'part'
            ? tr('уточнены параметры частей: ', undefined, language) : updated;
          push(prefix + shown.map(d => categories[d]).join(', '), shown.some(d => !['tags', 'geometry'].includes(d)) ? 100 : 55);
        }
        // Group equal actions across component kinds and floors before dropping their meaning.
        const byDetail = new Map<string, { fact: Fact; subjects: Set<string> }>();
        for (const f of selected.filter(f => f.kind !== 'building' && f.kind !== 'part')) {
          const floor = detail === 'full' ? f.floors ?? '' : '';
          const key = JSON.stringify([f.detail, floor, f.passage]);
          if (!byDetail.has(key)) byDetail.set(key, { fact: { ...f, floors: floor }, subjects: new Set() });
          byDetail.get(key)!.subjects.add(kinds[f.kind]);
        }
        for (const { fact: f, subjects } of byDetail.values()) {
          const at = f.floors ? ` (${f.floors})` : '';
          const subject = [...subjects].join(', ');
          if (f.detail === 'tags') push(updated + subject + at, 40);
          else if (f.detail === 'geometry') push(tr('изменена геометрия: {objects}', { objects: subject }, language) + at, 80);
          else {
            const property = categories[f.detail!] + (f.passage ? ` (${categories.passage})` : '');
            // Avoid repeating 'business details — business details'.
            const simple = subjects.size === 1 && f.kind === 'poi' && ['business', 'name'].includes(f.detail!);
            push(updated + subject + (simple ? '' : ' — ' + property) + at,
              ['covered', 'tunnel'].includes(f.detail!) ? 95 : 70);
          }
        }
      }
    }
    // Equal rendered clauses can arise from different object kinds; retain the highest priority.
    const unique = new Map<string, Clause>();
    for (const c of result) if (!unique.has(c.text) || unique.get(c.text)!.priority < c.priority) unique.set(c.text, c);
    return [...unique.values()];
  };
  interface RenderBlock { keys: string[]; facts: Fact[]; }
  // Anonymous buildings are a collective group, rather than a stack of indistinguishable headings.
  const renderBlocks: RenderBlock[] = [];
  const anonymous: RenderBlock = { keys: [], facts: [] };
  for (const b of blocks.values()) {
    if (b.key && !ctx.buildingName(b.key)) { anonymous.keys.push(b.key); anonymous.facts.push(...b.facts); }
    else renderBlocks.push({ keys: b.key ? [b.key] : [], facts: b.facts });
  }
  if (anonymous.facts.length) renderBlocks.push(anonymous);
  // Identical named blocks can share a heading without changing attribution.
  const matching = new Map<string, RenderBlock>();
  for (let i = 0; i < renderBlocks.length; i++) {
    const b = renderBlocks[i];
    if (!b.keys.length) continue;
    const signature = JSON.stringify(clauses(b.facts, 'full').map(c => c.text).sort());
    const previous = matching.get(signature);
    if (previous) { previous.keys.push(...b.keys); previous.facts.push(...b.facts); renderBlocks.splice(i--, 1); }
    else matching.set(signature, b);
  }
  const namesOf = (keys: string[]) => [...new Set(keys.map(key => ctx.buildingName(key)).filter((name): name is string => !!name))];
  const quotedNames = (names: string[]) => names.map(name => `«${name}»`).join(', ');
  const title = (b: RenderBlock, short: boolean) => {
    if (!b.keys.length) return '';
    const names = namesOf(b.keys);
    const shown = names.length && names.length < b.keys.length
      ? tr('{names} и ещё {count}', { names: quotedNames(names), count: b.keys.length - names.length }, language) : quotedNames(names);
    if (short && names.length) return shown + ': ';
    return (b.keys.length > 1 ? tr('Правки зданий', undefined, language) : tr('Правки здания', undefined, language))
      + (names.length ? ' ' + shown : '') + ': ';
  };
  const renderBlock = (b: RenderBlock, detail: Detail, numbered: boolean, shortTitle: boolean) => {
    const head = title(b, shortTitle);
    const lines = clauses(b.facts, detail).map(c => c.text);
    // Never start a loose-object list with an empty heading/newline.
    return head + (head && numbered && lines.length > 1
      ? '\n' + lines.map((s, i) => `${i + 1}. ${s}`).join(';\n') : lines.join('; '));
  };
  const render = (bs: RenderBlock[], detail: Detail, numbered = false, shortTitle = false) =>
    bs.map(b => renderBlock(b, detail, numbered, shortTitle)).join('\n\n');
  const maxLength = 250;
  // Keep the full per-building attribution whenever it fits.
  for (const numbered of [true, false]) {
    const text = render(renderBlocks, 'full', numbered);
    if (text.length <= maxLength) return text;
  }
  // Compact repeated building actions collectively BEFORE discarding known building names.
  const buildings = renderBlocks.filter(b => b.keys.length);
  const loose = renderBlocks.filter(b => !b.keys.length);
  const collective: RenderBlock[] = buildings.length
    ? [{ keys: buildings.flatMap(b => b.keys), facts: buildings.flatMap(b => b.facts) }, ...loose] : loose;
  for (const detail of ['full', 'compact', 'brief'] as const) {
    for (const short of [false, true]) {
      const text = render(collective, detail, false, short);
      if (text.length <= maxLength) return text;
    }
  }
  const all = [...blocks.values()].flatMap(b => b.facts);
  const names = namesOf(buildings.flatMap(b => b.keys));
  const summary = clauses(all, 'brief', true);
  // Global summaries do not assign loose indoor/facade objects to a particular named building.
  const globalTitle = (shown: string[]) => {
    if (!shown.length) return '';
    const list = shown.length < names.length ? tr('{names} и ещё {count}', { names: quotedNames(shown), count: names.length - shown.length }, language) : quotedNames(shown);
    return tr('Правки: {names}', { names: list }, language) + '; ';
  };
  const body = summary.map(c => c.text).join('; ');
  for (let n = names.length; n >= 0; n--) {
    const text = globalTitle(names.slice(0, n)) + body;
    if (text.length <= maxLength) return text;
  }
  // Allocate space by meaning, not by which long list happens to occur first.
  // Retain a modest name budget alongside the most important actions/parameters.
  const shownNames: string[] = [];
  for (const name of names) if (globalTitle([...shownNames, name]).length <= 85) shownNames.push(name);
  const prefix = globalTitle(shownNames);
  const tail = tr('; другие правки', undefined, language);
  const selected = new Set<number>();
  let length = prefix.length;
  for (const { c, index } of summary.map((c, index) => ({ c, index })).sort((a, b) => b.c.priority - a.c.priority || a.index - b.index)) {
    const extra = c.text.length + (selected.size ? 2 : 0);
    if (length + extra + tail.length <= maxLength) { selected.add(index); length += extra; }
  }
  const kept = summary.filter((_, index) => selected.has(index)).map(c => c.text);
  if (kept.length) return prefix + kept.join('; ') + (selected.size < summary.length ? tail : '');
  // A single exceptionally long clause can still fit once names are omitted.
  const first = [...summary].sort((a, b) => b.priority - a.priority).find(c => c.text.length + tail.length <= maxLength);
  return first ? first.text + tail : tr('Правки объектов карты', undefined, language);
}
