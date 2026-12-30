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
  if (tag === 'level') return 'levels';
  if (tag === 'repeat_on') return 'repeat';
  if (tag === 'name' || tag.startsWith('name:')) return 'name';
  if (['building','building:use','building:part'].includes(tag)) return 'use';
  if (/^(shop|office|amenity|brand|contact:|opening_hours)/.test(tag)) return 'business';
  return 'tags';
}
interface Fact { action: 'add' | 'delete' | 'edit' | 'fix' | 'assemble' | 'members' | 'relationAdd' | 'relationDelete'; kind: Kind; detail?: Category; floors?: string; fix?: 'units' | 'door'; }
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
    for (const detail of details) add(key,{action:'edit',kind,detail,floors});
  }
  const phrase = (f: Fact, compact: boolean) => {
    const subject = kinds[f.kind];
    if (f.action === 'assemble') return tr('части собраны в отношение type=building', undefined, language);
    if (f.action === 'relationAdd') return tr('создано отношение type=building', undefined, language);
    if (f.action === 'relationDelete') return tr('удалено отношение type=building', undefined, language);
    if (f.action === 'members') return tr('изменён состав частей', undefined, language);
    if (f.action === 'fix') {
      if (f.fix === 'units') return tr('исправлены единицы измерения высоты', undefined, language);
      if (f.fix === 'door') return tr('исправлены теги внутренних дверей', undefined, language);
      return tr('исправлены ошибки тегов', undefined, language);
    }
    const at = !compact && f.floors ? ` (${f.floors})` : '';
    if (f.action === 'add') return tr('добавлены: ', undefined, language) + subject + at;
    if (f.action === 'delete') return tr('удалены: ', undefined, language) + subject + at;
    const detail = f.detail!;
    if (['building','part'].includes(f.kind)) return tr('уточнены: ', undefined, language) + categories[detail];
    if (detail === 'tags' || detail === 'business' && f.kind === 'poi' || detail === 'name' && f.kind === 'poi') return tr('уточнены: ', undefined, language) + subject + at;
    return tr('уточнены: ', undefined, language) + subject + ' — ' + categories[detail] + at;
  };
  const title = (b: Block, names: boolean) => {
    if (!b.key) return '';
    const name = names ? ctx.buildingName(b.key) : undefined;
    return tr('Правки здания', undefined, language) + (name ? ` «${name}»` : '') + ': ';
  };
  const unique = (facts: Fact[], compact: boolean) => {
    const lines: string[] = [];
    for (const action of ['assemble', 'relationAdd', 'relationDelete', 'members', 'add', 'delete', 'edit', 'fix'] as const) {
      const selected = facts.filter(f => f.action === action);
      if (!selected.length) continue;
      if (action === 'assemble' && selected.length > 1) {
        lines.push(tr('части собраны в отношения type=building', undefined, language));
      } else if (action === 'add' || action === 'delete') {
        const byFloor = new Map<string, Set<string>>();
        for (const f of selected) {
          const floor = compact ? '' : f.floors ?? '';
          if (!byFloor.has(floor)) byFloor.set(floor, new Set());
          byFloor.get(floor)!.add(kinds[f.kind]);
        }
        for (const [floor, subjects] of byFloor) lines.push((action === 'add' ? tr('добавлены: ', undefined, language) : tr('удалены: ', undefined, language))
          + [...subjects].join(', ') + (floor ? ` (${floor})` : ''));
      } else if (action === 'edit') {
        // Consolidate parameter names before sacrificing their meaning to the length limit.
        for (const kind of ['building', 'part'] as const) {
          const details = [...new Set(selected.filter(f => f.kind === kind).map(f => categories[f.detail!]))];
          if (details.length) lines.push((kind === 'part' ? tr('уточнены параметры частей: ', undefined, language) : tr('уточнены: ', undefined, language)) + details.join(', '));
        }
        lines.push(...selected.filter(f => f.kind !== 'building' && f.kind !== 'part').map(f => phrase(f,compact)));
      } else lines.push(...selected.map(f => phrase(f,compact)));
    }
    return [...new Set(lines)];
  };
  const render = (names: boolean, numbered: boolean, compact: boolean) => [...blocks.values()].map(b => {
    const facts = unique(b.facts, compact);
    return title(b,names) + (numbered && facts.length > 1 ? '\n' + facts.map((s,i)=>`${i+1}. ${s}`).join(';\n') : facts.join('; '));
  }).join('\n\n');
  for (const args of [[true,true,false],[true,false,false],[false,false,false]] as const) {
    const text = render(args[0], args[1], args[2]);
    if (text.length <= 250) return text;
  }
  // Drop names and floor detail before collapsing buildings. Keep semantic subjects.
  const all = [...blocks.values()].flatMap(b => b.facts);
  const summary = unique(all,true).join('; ');
  if (summary.length <= 250) return summary;
  // Merge actions across kinds, rather than replacing components with bare counts.
  const merged: string[] = [];
  for (const action of ['assemble','relationAdd','relationDelete','members','add','delete','edit','fix'] as const) {
    const facts = all.filter(f => f.action === action);
    if (!facts.length) continue;
    if (action === 'fix') { merged.push(tr('исправлены ошибки тегов', undefined, language)); continue; }
    if (['assemble','relationAdd','relationDelete','members'].includes(action)) { merged.push(phrase(facts[0],true)); continue; }
    const subjects = [...new Set(facts.map(f => kinds[f.kind]))];
    merged.push((action === 'add' ? tr('добавлены: ', undefined, language) : action === 'delete' ? tr('удалены: ', undefined, language) : tr('уточнены: ', undefined, language)) + subjects.join(', '));
  }
  if (merged.join('; ').length <= 250) return merged.join('; ');
  const tail = tr('; другие правки', undefined, language);
  let result = '';
  for (const line of merged) {
    if ((result + (result?'; ':'') + line + tail).length > 250) continue;
    result += (result?'; ':'') + line;
  }
  return result ? result + tail : tr('Правки объектов карты', undefined, language);
}
