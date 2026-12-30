import { fetchElements, fetchNodes, fetchWayRelations, onApiWait, type OsmMember, type OsmNode, type OsmRelation, type OsmWay, type VersionedNode } from './api';
import { getToken } from './auth';
import { server } from './servers';
import { tr, trn } from '../i18n';

type Tags = Record<string, string>;

/** Правка одного пути или отношения. Геометрию и версию берём с сервера в момент отправки. */
export interface TagEdit {
  key: string; // 'way/123'
  /** Теги, с которых начиналась правка. */
  before: Tags;
  /** Теги, которые надо записать. */
  after: Tags;
  /** Новое отношение, путь или узел с тегами (отрицательный id) — уходит в <create>. */
  created?: OsmRelation | OsmWay | (OsmNode & { version: number });
  /** Новый состав членов отношения и исходный (если менялся). */
  members?: OsmMember[];
  membersBefore?: OsmMember[];
  /** Сдвинутые узлы: from — координаты, с которых начиналась правка. */
  nodeMoves?: { id: number; from: [number, number]; to: [number, number] }[];
  /** Список узлов пути менялся (рассечение): before — как было у нас, after — что записать. */
  wayNodes?: { before: number[]; after: number[] };
  /** Новые узлы (отрицательные id) — уходят в <create> раньше путей. */
  newNodes?: { id: number; at: [number, number] }[];
  /** Удалить объект (путь — вместе с его узлами без тегов, которые больше никому не нужны). */
  deleted?: boolean;
  /** Новый путь — кусок разрезанного пути с этим id: встаёт рядом с ним во все отношения, где тот был. */
  splitFrom?: number;
}

export interface UploadResult {
  changeset: number;
  /** key → новая версия. */
  versions: Map<string, number>;
  /** Ключи созданных объектов: временный ('relation/-1') → настоящий. */
  newKeys: Map<string, string>;
  /** Записанные теги (могут включать параллельные чужие правки других тегов). */
  written: Map<string, Tags>;
  /** Объекты, которые кто-то изменил после загрузки данных: наши правки перенесены поверх. */
  rebased: Set<string>;
  /** Объекты, у которых записана геометрия (узлы), даже если сам путь не менялся. */
  geometrySaved: Set<string>;
  /** Удалённые объекты. */
  deleted: Set<string>;
  /** Созданные в сессии объекты, которые не понадобились (куски путей, которые никому не нужны), — не отправлены. */
  dropped: Set<string>;
}

/** Конфликт, который нельзя разрешить автоматически: кто-то изменил те же теги. */
export class ConflictError extends Error {
  /** gone — объекты, на которые ссылается правка, но которые удалены на сервере (убрать из кеша при обновлении). */
  constructor(readonly conflicts: { key: string; tags: string[]; gone?: string[] }[]) {
    super(tr('Конфликт правок: {list}', { list: conflicts.map((c) => `${c.key} (${c.tags.join(', ')})`).join('; ') }));
  }
}

/** Мультиполигоны, у которых после правок разомкнулись кольца: отправка остановлена, чтобы не испортить данные. */
export class BrokenRingsError extends Error {
  constructor(readonly broken: { key: string; nodes: number[] }[]) {
    super(tr('У мультиполигонов разомкнуты кольца — {list}. Это ошибка редактора: правки не отправлены, отмените последние шаги с этими частями.',
      { list: broken.map((b) => `${b.key}${b.nodes.length ? ` (${tr('разрыв у узлов {ids}', { ids: b.nodes.join(', ') })})` : ''}`).join('; ') }));
  }
}

export class OsmApiError extends Error {
  constructor(readonly status: number, text: string) {
    super(`OSM API ${status}: ${text}`);
  }
}

/** Пакет не ушёл (сервер отклонил или не прошла проверка перед отправкой): с ним — для отчёта об ошибке. */
export class UploadRejectedError extends Error {
  constructor(readonly cause: Error, readonly osmChange: string, readonly api: string, readonly changeset?: number) {
    super(cause.message);
  }
  get status() { return this.cause instanceof OsmApiError ? this.cause.status : undefined; }
  /** Отправка в JOSM (локальный Remote Control) — отчёт ни к чему. */
  get local() { return !!target; }
}

const GENERATOR = 'osm-simple3d-editor';

const xmlEsc = (s: string | number) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);

const tagsXml = (tags: Tags) =>
  Object.entries(tags).map(([k, v]) => `<tag k="${xmlEsc(k)}" v="${xmlEsc(v)}"/>`).join('');

/** osmChange: новые элементы — в <create>, изменённые — в <modify>. */
export function buildOsmChange(edits: { element: OsmWay | OsmRelation | (OsmNode & { version: number }); tags: Tags; created?: boolean; deleted?: boolean }[], changeset: number): string {
  const xml = ({ element: e, tags, created }: (typeof edits)[number]) => {
    const attrs = `id="${e.id}"${created ? '' : ` version="${e.version}"`} changeset="${changeset}"`;
    if (e.type === 'node') return `<node ${attrs} lat="${e.lat.toFixed(7)}" lon="${e.lon.toFixed(7)}">${tagsXml(tags)}</node>`;
    if (e.type === 'way') {
      return `<way ${attrs}>${e.nodes.map((n) => `<nd ref="${n}"/>`).join('')}${tagsXml(tags)}</way>`;
    }
    const members = e.members.map((m) => `<member type="${m.type}" ref="${m.ref}" role="${xmlEsc(m.role)}"/>`).join('');
    return `<relation ${attrs}>${members}${tagsXml(tags)}</relation>`;
  };
  // Новые: узлы, затем пути, затем отношения — на них ссылаются следующие
  const rank = { node: 0, way: 1, relation: 2 } as const;
  const created = edits.filter((e) => e.created).sort((x, y) => rank[x.element.type] - rank[y.element.type]);
  // Новые отношения в новых (здание −1 с частью-мультиполигоном −57): сервер читает <create> по порядку —
  // вложенное отношение раньше того, кто на него ссылается
  const rels = new Map(created.filter((e) => e.element.type === 'relation').map((e) => [e.element.id, e]));
  const ordered: typeof created = [], seen = new Set<number>();
  const visit = (e: (typeof created)[number]) => {
    if (seen.has(e.element.id)) return;
    seen.add(e.element.id);
    if (e.element.type === 'relation') for (const m of e.element.members) { const r = m.type === 'relation' ? rels.get(m.ref) : undefined; if (r) visit(r); }
    ordered.push(e);
  };
  for (const e of created) if (e.element.type !== 'relation') ordered.push(e);
  for (const e of rels.values()) visit(e);
  const create = ordered.map(xml).join('');
  const modify = edits.filter((e) => !e.created && !e.deleted).map(xml).join('');
  // Удаление: сначала отношения, затем пути, затем узлы. if-unused — то, что ещё кем-то используется
  // (узел в чужом пути, путь в чужом отношении), сервер молча оставляет, а не отклоняет весь пакет
  const del = edits.filter((e) => e.deleted).sort((x, y) => rank[y.element.type] - rank[x.element.type])
    .map(({ element: e }) => `<${e.type} id="${e.id}" version="${e.version}" changeset="${changeset}"/>`).join('');
  return `<osmChange version="0.6" generator="${GENERATOR}">${create ? `<create>${create}</create>` : ''}${
    modify ? `<modify>${modify}</modify>` : ''}${del ? `<delete if-unused="true">${del}</delete>` : ''}</osmChange>`;
}

/** Куда идёт отправка: API сервера или (target) локальный API плагина JOSM — ему вход не нужен. */
let target: string | undefined;
const api = () => target ?? server().api;

async function call(method: string, path: string, body?: string, accept = 'text/plain'): Promise<string> {
  const token = target ? undefined : getToken();
  if (!token && !target) throw new Error(tr('Нужно войти в {server}.', { server: server().short }));
  const res = await fetch(`${api()}${path}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'text/xml; charset=utf-8', Accept: accept },
    body,
  });
  const text = await res.text();
  if (!res.ok) throw new OsmApiError(res.status, text || res.statusText);
  return text;
}

/**
 * Применяет нашу правку поверх свежей версии с сервера.
 * Можно, если параллельно не трогали те же теги (геометрию и прочие теги берём с сервера).
 */
function rebase(edit: TagEdit, fresh: { tags?: Tags }): { tags: Tags } | { conflict: string[] } {

  const serverTags = fresh.tags ?? {};
  const touched = [...new Set([...Object.keys(edit.before), ...Object.keys(edit.after)])]
    .filter((t) => edit.before[t] !== edit.after[t]);
  const conflict = touched.filter((t) => serverTags[t] !== edit.before[t] && serverTags[t] !== edit.after[t]);
  if (conflict.length) return { conflict };
  const tags = { ...serverTags };
  for (const t of touched) {
    if (edit.after[t] === undefined) delete tags[t];
    else tags[t] = edit.after[t];
  }
  return { tags };
}

/** Новые версии и id из diffResult (ключи — по старым id). */
function parseDiffResult(xml: string): Pick<UploadResult, 'versions' | 'newKeys'> {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const versions = new Map<string, number>();
  const newKeys = new Map<string, string>();
  for (const el of Array.from(doc.documentElement.children)) {
    const id = el.getAttribute('old_id'), v = el.getAttribute('new_version'), nid = el.getAttribute('new_id');
    if (!id || !v) continue;
    versions.set(`${el.tagName}/${id}`, Number(v));
    if (nid && nid !== id) newKeys.set(`${el.tagName}/${id}`, `${el.tagName}/${nid}`);
  }
  return { versions, newKeys };
}

/**
 * Загрузка правок одним changeset. Сначала читаем текущие версии с сервера и переносим правки на них:
 * данные для показа (кеш тайлов) и могут отставать. Если те же теги успел изменить
 * кто-то ещё — ConflictError, ничего не отправляется.
 */
export async function uploadEdits(edits: TagEdit[], comment: string, onStatus: (s: string) => void = () => {}, to?: string,
  /** Доп. теги changeset (источники: imagery_used, source, source:<kind>). */
  extraTags: Record<string, string> = {}): Promise<UploadResult> {
  target = to;
  onApiWait((seconds) => onStatus(tr('Лимит скачивания OSM API исчерпан — ждём {seconds} с и повторяем…', { seconds })));
  try {
    return await uploadInner(edits, comment, onStatus, extraTags);
  } finally {
    onApiWait(undefined);
    target = undefined;
  }
}

async function uploadInner(edits: TagEdit[], comment: string, onStatus: (s: string) => void, extraTags: Record<string, string>): Promise<UploadResult> {
  onStatus(tr('Получаем текущие версии объектов…'));
  const fresh = await fetchElements(edits.filter((e) => !e.created).map((e) => e.key), api());
  const conflicts: { key: string; tags: string[] }[] = [];
  const payload: Parameters<typeof buildOsmChange>[0] = [];
  const written = new Map<string, Tags>();
  const rebased = new Set<string>();
  const geometrySaved = new Set<string>();
  // Узлы: двигаем, только если на сервере они там же, где были у нас (иначе — конфликт)
  const moves = edits.flatMap((e) => (e.nodeMoves ?? []).map((m) => ({ ...m, key: e.key })));
  const nodes = moves.length ? await fetchNodes([...new Set(moves.map((m) => m.id))], api()) : new Map();
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-7;
  const movedIds = new Set<number>();
  const failedIds = new Set<number>();
  for (const m of moves) {
    // Один узел может быть сдвинут в нескольких объектах (путь и его мультиполигон, перемещали вместе):
    // отправляется один раз, а сохранённой геометрия считается у всех — иначе у второго объекта остаётся
    // старое «было», и следующая отправка видит конфликт «узел уже сдвинут» (своим же changeset)
    if (movedIds.has(m.id)) { if (!failedIds.has(m.id)) geometrySaved.add(m.key); continue; }
    movedIds.add(m.id);
    failedIds.add(m.id);
    const n = nodes.get(m.id);
    if (!n) { conflicts.push({ key: m.key, tags: [tr('узел {id} удалён на сервере', { id: m.id })] }); continue; }
    if (!near(n.lon, m.from[0]) || !near(n.lat, m.from[1])) { conflicts.push({ key: m.key, tags: [tr('узел {id} уже сдвинут', { id: m.id })] }); continue; }
    payload.push({ element: { ...n, lon: m.to[0], lat: m.to[1] }, tags: n.tags ?? {} });
    failedIds.delete(m.id);
    geometrySaved.add(m.key);
  }
  // Новые узлы — первыми в <create>: на них ссылаются пути того же changeset
  const created = new Set<number>();
  for (const e of edits) {
    for (const n of e.newNodes ?? []) {
      if (created.has(n.id)) continue;
      created.add(n.id);
      payload.push({ element: { type: 'node', id: n.id, version: 0, lon: n.at[0], lat: n.at[1] }, tags: {}, created: true });
    }
  }
  // Удалённый у нас серверный путь, который ещё нужен чужому отношению (его нет в данных редактора: пешеходная зона
  // вокруг здания, relation/4167975), не удаляем, а записываем с узлами из сессии (кусок, оставшийся после разрезания):
  // иначе кольцо того отношения разомкнётся (внешний контур мультиполигона с barrier=wall, way/144413328). Чужое — не среди наших правок или наша правка оставляет путь в составе
  const editMembers = new Map(edits.filter((e) => e.members && !e.deleted).map((e) => [e.key, e.members!] as const));
  const deletedServerWays = edits.filter((e) => e.deleted && /^way\/\d+$/.test(e.key) && fresh.get(e.key)?.type === 'way');
  if (deletedServerWays.length) onStatus(tr('Проверяем отношения удаляемых путей…'));
  const parentsOfDeleted = await Promise.all(deletedServerWays.map((e) => fetchWayRelations(Number(e.key.split('/')[1]), api())));
  deletedServerWays.forEach((e, i) => {
    const id = Number(e.key.split('/')[1]);
    const needed = parentsOfDeleted[i].some((r) => {
      const mine = editMembers.get(`relation/${r.id}`);
      if (edits.some((x) => x.deleted && x.key === `relation/${r.id}`)) return false;
      return !mine || mine.some((m) => m.type === 'way' && m.ref === id);
    });
    if (!needed) return;
    const w = fresh.get(e.key) as OsmWay;
    // Путь остаётся только геометрией чужого отношения: его собственные теги (ограда, стена) снимаем —
    // иначе «удалённый» объект оставался бы на карте, а правка — в стеке
    e.deleted = false;
    e.after = {};
    e.before = { ...(w.tags ?? {}) };
    e.wayNodes ??= { before: w.nodes, after: w.nodes };
  });
  // Узлы удаляемых путей: без тегов и не нужные нашим же новым и изменённым путям
  const deletedWays = edits.filter((e) => e.deleted && e.key.startsWith('way/')).map((e) => fresh.get(e.key)).filter((w): w is OsmWay => w?.type === 'way');
  // Удаляемый мультиполигон — вместе с его путями без тегов (занятые в других отношениях сервер оставит: if-unused).
  // Пути, которые наши же отношения берут себе (объединение частей: кольцо оставшейся из путей удалённых), — не трогаем:
  // в пакете они значились бы удалёнными, и кольца оставшейся вышли бы разомкнутыми
  const editKeys = new Set(edits.map((e) => e.key));
  const kept = new Set(edits.filter((e) => !e.deleted).flatMap((e) => e.members ?? (e.created?.type === 'relation' ? e.created.members : []))
    .filter((m) => m.type === 'way').map((m) => `way/${m.ref}`));
  const memberKeys = [...new Set(edits.filter((e) => e.deleted && e.key.startsWith('relation/')).map((e) => fresh.get(e.key))
    .flatMap((r) => r?.type === 'relation' && r.tags?.type === 'multipolygon' ? r.members.filter((m) => m.type === 'way').map((m) => `way/${m.ref}`) : [])
    .filter((k) => !editKeys.has(k) && !kept.has(k)))];
  const memberWays = memberKeys.length ? [...(await fetchElements(memberKeys, api())).values()]
    .filter((w): w is OsmWay => w.type === 'way' && !Object.keys(w.tags ?? {}).length) : [];
  deletedWays.push(...memberWays);
  const keepNodes = new Set(edits.filter((e) => !e.deleted).flatMap((e) => e.wayNodes?.after ?? []));
  const dropIds = [...new Set(deletedWays.flatMap((w) => w.nodes))].filter((id) => !keepNodes.has(id));
  const dropNodes = dropIds.length ? await fetchNodes(dropIds, api()) : new Map();
  const deleted = new Set<string>();
  for (const edit of edits) {
    if (edit.deleted) {
      const f = fresh.get(edit.key);
      if (!f) continue; // уже удалён на сервере
      const r = rebase({ ...edit, after: edit.before }, f);
      if ('conflict' in r || !sameTags(f.tags ?? {}, edit.before)) { conflicts.push({ key: edit.key, tags: [tr('объект изменён на сервере после загрузки')] }); continue; }
      payload.push({ element: f, tags: {}, deleted: true });
      deleted.add(edit.key);
      continue;
    }
    if (edit.created?.type === 'node') {
      // Узел с тегами (дверь, вход, POI): если он уже создан как вершина нового узла пути — теги туда же
      const n = edit.created;
      const same = payload.find((p) => p.created && p.element.type === 'node' && p.element.id === n.id);
      if (same) same.tags = edit.after; else payload.push({ element: n, tags: edit.after, created: true });
      created.add(n.id);
      written.set(edit.key, edit.after);
      continue;
    }
    if (edit.created) {
      const element = edit.created.type === 'way'
        ? { ...edit.created, nodes: edit.wayNodes?.after ?? edit.created.nodes }
        : { ...edit.created, members: edit.members ?? edit.created.members };
      payload.push({ element, tags: edit.after, created: true });
      written.set(edit.key, edit.after);
      continue;
    }
    const f = fresh.get(edit.key);
    if (!f) { conflicts.push({ key: edit.key, tags: [tr('объект удалён на сервере')] }); continue; }
    const r = rebase(edit, f);
    if ('conflict' in r) { conflicts.push({ key: edit.key, tags: r.conflict }); continue; }
    // Список узлов пути: на сервере он должен быть таким, с какого начиналась правка
    let element: OsmWay | OsmRelation | VersionedNode = f;
    if (edit.wayNodes && f.type === 'way') {
      const same = f.nodes.length === edit.wayNodes.before.length && f.nodes.every((id, i) => id === edit.wayNodes!.before[i]);
      if (!same) { conflicts.push({ key: edit.key, tags: [tr('список узлов изменён на сервере')] }); continue; }
      element = { ...f, nodes: edit.wayNodes.after };
    }
    // Сдвинуты только узлы — сам путь не трогаем
    if (sameTags(r.tags, f.tags ?? {}) && !edit.members && !edit.wayNodes) continue;
    if (edit.members && f.type === 'relation') element = { ...f, members: mergeMembers(f.members, edit.membersBefore ?? [], edit.members) };
    // Узел уже в пакете (сдвинут — дверь перетащили) — теги туда же, иначе вторая копия вернула бы его на место
    const moved = f.type === 'node' ? payload.find((p) => p.element.type === 'node' && p.element.id === f.id && !p.created && !p.deleted) : undefined;
    if (moved) moved.tags = r.tags;
    else payload.push({ element, tags: r.tags });
    written.set(edit.key, r.tags);
    if (!sameTags(r.tags, edit.after)) rebased.add(edit.key);
  }
  for (const w of memberWays) payload.push({ element: w, tags: {}, deleted: true });
  // Узел уже в пакете (сдвинут) — второй копии не будет: удаление с той же версией сервер отверг бы (409)
  for (const n of dropNodes.values()) if (!Object.keys(n.tags ?? {}).length && !movedIds.has(n.id)) payload.push({ element: n, tags: {}, deleted: true });
  if (conflicts.length) throw new ConflictError(conflicts);
  const dropped = await settleTopology(edits, payload, fresh, onStatus);
  keepForeignMembers(payload, editKeys);
  dropDanglingMembers(payload);
  keepUsedNodes(payload);
  // Объекты, на которые ссылаются наши пути и отношения, но которых нет в пакете (члены отношений, узлы путей):
  // удалённые на сервере после загрузки (в другом редакторе) — конфликт, а не 412 «… requires the ways/nodes …
  // not visible» (issue #88)
  const inPayload = new Set(payload.map((p) => `${p.element.type}/${p.element.id}`));
  const refsOf = (p: Payload[number]): string[] => p.deleted ? []
    : p.element.type === 'relation' ? p.element.members.filter((m) => m.ref > 0).map((m) => `${m.type}/${m.ref}`)
    : p.element.type === 'way' ? p.element.nodes.filter((n) => n > 0).map((n) => `node/${n}`) : [];
  const outside = [...new Set(payload.flatMap(refsOf))].filter((k) => !inPayload.has(k));
  if (outside.length) {
    const alive = await fetchElements(outside, api());
    const gone = new Set(outside.filter((k) => !alive.has(k)));
    // Ссылка — на нашу правку (её можно откатить), удалённый объект — в тексте
    const found: { key: string; tags: string[]; gone?: string[] }[] = [];
    for (const p of payload) {
      const dead = [...new Set(refsOf(p).filter((k) => gone.has(k)))];
      if (!dead.length) continue;
      const { type, id } = p.element;
      const key = edits.find((e) => e.created?.type === type && e.created.id === id)?.key ?? `${type}/${id}`;
      found.push({ key, tags: [tr('{members} удалён на сервере после загрузки (другим редактором): откатите эту правку, перезагрузите здание и повторите', { members: dead.slice(0, 3).join(', ') + (dead.length > 3 ? ' …' : '') })], gone: dead });
    }
    if (found.length) throw new ConflictError(found);
  }
  const broken = await brokenRings(payload, fresh);
  if (broken.length) throw new BrokenRingsError(broken);

  // Нечего отправлять (всё уже на сервере или правки свелись к нулю) — пустой changeset не открываем
  if (!payload.length) throw new Error(tr('Нет изменений относительно сервера — changeset не создан.'));
  // Объект дважды в пакете — сервер отвечает 500 («Could not update all current ways»): оставляем первую запись
  const once = new Set<string>();
  for (let i = 0; i < payload.length; i++) {
    const k = `${payload[i].element.type}/${payload[i].element.id}`;
    if (once.has(k)) { console.warn(`[upload] ${k} дважды в пакете — второй раз не отправляем`); payload.splice(i--, 1); } else once.add(k);
  }
  // Узел дважды подряд в пути (дверь, вставленная в стену трижды, issue #89) — сервер отклонит, а смысл тот же: один раз
  for (const p of payload) {
    if (p.deleted || p.element.type !== 'way') continue;
    const nodes = p.element.nodes.filter((n, i, a) => !i || n !== a[i - 1]);
    if (nodes.length !== p.element.nodes.length) {
      console.warn(`[upload] way/${p.element.id}: повторы узлов подряд убраны`);
      p.element = { ...p.element, nodes };
    }
  }
  // Пакет, который сервер точно отклонит, — до открытия changeset (иначе остался бы пустой)
  // В JOSM отрицательные id — объекты его слоя (новые, но уже существующие): плагин находит их сам
  const problems = payloadProblems(payload, !!target);
  if (dryRun) throw new DryRun(buildOsmChange(payload, 0), problems, payload.length);
  if (problems.length) throw new UploadRejectedError(new Error(tr('Пакет не прошёл проверку перед отправкой (changeset не создан): {list}', { list: problems.slice(0, 5).join('; ') })), buildOsmChange(payload, 0), api());
  onStatus(tr('Открываем changeset…'));
  const changesetXml = `<osm><changeset>${tagsXml({
    comment,
    created_by: GENERATOR,
    hashtags: '#simple3d',
    ...extraTags,
  })}</changeset></osm>`;
  const changeset = (await reusableChangeset(changesetXml)) ?? Number(await call('PUT', '/changeset/create', changesetXml));
  let uploaded = false;
  try {
    onStatus(trn(payload.length, 'Загружаем {n} объект в changeset {changeset}…|Загружаем {n} объекта в changeset {changeset}…|Загружаем {n} объектов в changeset {changeset}…', { changeset }));
    const osmChange = buildOsmChange(payload, changeset);
    let answer: string;
    try { answer = await call('POST', `/changeset/${changeset}/upload`, osmChange, 'application/xml'); } catch (err) {
      throw err instanceof OsmApiError ? new UploadRejectedError(err, osmChange, api(), changeset) : err;
    }
    const diff = parseDiffResult(answer);
    uploaded = true;
    return { changeset, ...diff, written, rebased, geometrySaved, deleted, dropped };
  } finally {
    // Сервер отклонил пакет — changeset пуст: не закрываем, следующая попытка загрузит в него же (иначе на
    // каждую попытку оставался пустой changeset). Брошенный закроется сервером сам через час.
    if (uploaded) { setFailedChangeset(undefined); try { await call('PUT', `/changeset/${changeset}/close`); } catch { /* закроется сам через час */ } }
    else setFailedChangeset({ id: changeset, api: api(), at: Date.now() });
  }
}

/** Открытый пустой changeset, оставшийся от отклонённой загрузки (того же сервера). */
/**
 * Чейнджсет, загрузку в который сервер отклонил: открыт и пуст — следующая попытка загружает в него. Хранится и
 * в localStorage: после перезагрузки страницы (или с другой вкладки) повтор не открывает ещё один пустой.
 */
type FailedChangeset = { id: number; api: string; at: number };
const FAILED_KEY = 'osm3d.failedChangeset';
/** Сервер закрывает пустой чейнджсет через час бездействия — старше этого не пробуем. */
const FAILED_MAX_AGE_MS = 55 * 60 * 1000;
let failedChangeset: FailedChangeset | undefined;
function getFailedChangeset(): FailedChangeset | undefined {
  if (failedChangeset) return failedChangeset;
  try { const v = JSON.parse(localStorage.getItem(FAILED_KEY) ?? 'null') as FailedChangeset | null; return v ?? undefined; } catch { return undefined; }
}
function setFailedChangeset(v: FailedChangeset | undefined) {
  failedChangeset = v;
  try { if (v) localStorage.setItem(FAILED_KEY, JSON.stringify(v)); else localStorage.removeItem(FAILED_KEY); } catch { /* только в памяти */ }
}

/** Пустой changeset прошлой неудачной попытки, если он ещё открыт: теги обновляем, загружаем в него. */
async function reusableChangeset(xml: string): Promise<number | undefined> {
  const was = getFailedChangeset();
  setFailedChangeset(undefined);
  if (!was || was.api !== api() || Date.now() - (was.at ?? 0) > FAILED_MAX_AGE_MS) return;
  try {
    const info = await call('GET', `/changeset/${was.id}`);
    if (!/open="true"/.test(info) || !/changes_count="0"/.test(info)) return;
    await call('PUT', `/changeset/${was.id}`, xml);
    return was.id;
  } catch { return; }
}

type Payload = Parameters<typeof buildOsmChange>[0];

/**
 * Что сервер в пакете точно отклонит: путь или отношение ссылается на удаляемый пакетом или нигде не созданный
 * (отрицательный id; negativeExist — отправка в слой JOSM, где такие объекты есть) объект, путь короче двух узлов или с одним узлом дважды подряд, объект дважды в пакете.
 */
export function payloadProblems(payload: Payload, negativeExist = false): string[] {
  const out: string[] = [];
  const key = (p: Payload[number]) => `${p.element.type}/${p.element.id}`;
  const seen = new Set<string>(), deleted = new Set<string>(), created = new Set<string>();
  for (const p of payload) {
    const k = key(p);
    if (seen.has(k)) out.push(`${k}: дважды в пакете`);
    seen.add(k);
    if (p.deleted) deleted.add(k);
    if (p.created) created.add(k);
  }
  const ref = (owner: string, k: string) => {
    if (deleted.has(k)) out.push(`${owner} ссылается на удаляемый ${k}`);
    else if (!negativeExist && Number(k.split('/')[1]) < 0 && !created.has(k)) out.push(`${owner} ссылается на несозданный ${k}`);
  };
  for (const p of payload) {
    if (p.deleted) continue;
    const k = key(p), e = p.element;
    if (e.type === 'way') {
      if (e.nodes.length < 2) out.push(`${k}: меньше двух узлов`);
      e.nodes.forEach((n, i) => { if (i && n === e.nodes[i - 1]) out.push(`${k}: node/${n} дважды подряд`); ref(k, `node/${n}`); });
    } else if (e.type === 'relation') for (const m of e.members) ref(k, `${m.type}/${m.ref}`);
  }
  return [...new Set(out)];
}

/** Пробная отправка: пакет собран и проверен, changeset не открывался, на сервер ничего не ушло. */
export class DryRun {
  constructor(readonly osmChange: string, readonly problems: string[], readonly count: number) {}
}
let dryRun = false;

/**
 * Пробная отправка (разработка): всё как у uploadEdits — свежие версии с сервера, перенос правок, узлы, кольца, —
 * но без открытия changeset и без загрузки. Возвращает пакет osmChange и его проблемы.
 */
export async function dryRunUpload(edits: TagEdit[]): Promise<DryRun> {
  dryRun = true;
  try {
    await uploadInner(edits, 'dry run', () => {}, {});
    throw new Error('dry run: uploadInner не остановился');
  } catch (err) {
    if (err instanceof DryRun) return err;
    throw err;
  } finally { dryRun = false; }
}

/**
 * Путь, который мы удаляем (ушёл с колец наших зданий), но который в составе чужого отношения из пакета
 * (площадь, куда вписаны куски разрезанного соседнего пути): if-unused его всё равно оставил бы, а
 * dropDanglingMembers выкинул бы его из этого отношения — кольцо разомкнулось бы. Удаление снимаем.
 * То же для отношений из правок, если путь не удалён явно, а попал в пакет вслед за своим мультиполигоном: общий
 * путь двух мультиполигонов нужен оставшемуся.
 */
function keepForeignMembers(payload: Payload, editKeys: Set<string>) {
  const used = new Set<number>(), edited = new Set<number>();
  for (const p of payload) {
    if (p.element.type !== 'relation' || p.deleted || p.created) continue;
    const set = editKeys.has(`relation/${p.element.id}`) ? edited : used;
    for (const m of p.element.members) if (m.type === 'way') set.add(m.ref);
  }
  for (let i = payload.length - 1; i >= 0; i--) {
    const p = payload[i];
    if (!p.deleted || p.element.type !== 'way') continue;
    if (used.has(p.element.id) || (edited.has(p.element.id) && !editKeys.has(`way/${p.element.id}`))) payload.splice(i, 1);
  }
}

/**
 * Участники отношений, которых в пакете не будет: новые (id < 0), не создаваемые в нём, и удаляемые в нём же.
 * Сервер отклонил бы весь пакет («Placeholder … not found», «still used by»), а такой участник — след правки
 * в сессии (удалённая новая часть осталась в составе здания): убираем его из состава.
 */
function dropDanglingMembers(payload: Payload) {
  const id = (type: string, ref: number) => `${type}/${ref}`;
  const created = new Set(payload.filter((p) => p.created && !p.deleted).map((p) => id(p.element.type, p.element.id)));
  const deleted = new Set(payload.filter((p) => p.deleted).map((p) => id(p.element.type, p.element.id)));
  for (const p of payload) {
    if (p.element.type !== 'relation' || p.deleted) continue;
    const rel = p.element;
    const keep = rel.members.filter((m) => (m.ref < 0 ? created.has(id(m.type, m.ref)) : !deleted.has(id(m.type, m.ref))));
    if (keep.length === rel.members.length) continue;
    console.warn('[upload] из состава убраны отсутствующие участники', id('relation', rel.id),
      rel.members.filter((m) => !keep.includes(m)).map((m) => id(m.type, m.ref)));
    p.element = { ...rel, members: keep };
  }
}

/**
 * Узлы разрыва колец мультиполигона: у замкнутых колец каждой роли (outer/inner) любой конец незамкнутого пути
 * встречается чётное число раз. undefined — нет данных какого-то пути (удалён, не загружен).
 */
export function ringGaps(members: OsmMember[], nodesOf: (ref: number) => number[] | undefined): number[] | undefined {
  const gaps: number[] = [];
  for (const inner of [false, true]) {
    const ends = new Map<number, number>();
    for (const m of members) {
      if (m.type !== 'way' || (m.role === 'inner') !== inner) continue;
      const nodes = nodesOf(m.ref);
      if (!nodes?.length) return;
      if (nodes[0] === nodes[nodes.length - 1]) continue;
      for (const id of [nodes[0], nodes[nodes.length - 1]]) ends.set(id, (ends.get(id) ?? 0) + 1);
    }
    for (const [id, n] of ends) if (n % 2) gaps.push(id);
  }
  return gaps;
}

/**
 * Мультиполигоны пакета, кольца которых после правок разомкнуты, а до них (на сервере) были замкнуты или которых
 * не было: созданные и с изменённым составом или путями. Уже сломанные до нас данные отправку не останавливают.
 */
async function brokenRings(payload: Payload, fresh: Map<string, OsmWay | OsmRelation | VersionedNode>): Promise<{ key: string; nodes: number[] }[]> {
  const ways = new Map<number, number[] | null>();
  for (const p of payload) if (p.element.type === 'way') ways.set(p.element.id, p.deleted ? null : p.element.nodes);
  const rels = payload.filter((p) => p.element.type === 'relation' && !p.deleted && (p.tags.type ?? p.element.tags?.type) === 'multipolygon')
    .map((p) => ({ rel: p.element as OsmRelation, created: !!p.created, before: fresh.get(`relation/${p.element.id}`) as OsmRelation | undefined }))
    .filter(({ rel, created, before }) => created || !before
      || JSON.stringify(before.members) !== JSON.stringify(rel.members)
      || rel.members.some((m) => m.type === 'way' && ways.has(m.ref)));
  // Мультиполигоны вне пакета, чьи пути мы перекроили (путь стены — член контура здания, changeset 191935052):
  // их состав не менялся, но кольцо могло разорваться
  const inPayload = new Set(payload.filter((p) => p.element.type === 'relation').map((p) => p.element.id));
  for (const p of payload) {
    if (p.element.type !== 'way' || p.created || p.element.id < 0) continue;
    const was = fresh.get(`way/${p.element.id}`);
    if (!p.deleted && was?.type === 'way' && JSON.stringify(was.nodes) === JSON.stringify(p.element.nodes)) continue;
    for (const r of await fetchWayRelations(p.element.id, api())) {
      if (inPayload.has(r.id) || r.tags?.type !== 'multipolygon') continue;
      inPayload.add(r.id);
      rels.push({ rel: r, created: false, before: r });
    }
  }
  if (!rels.length) return [];
  // Пути с сервера: не входящие в пакет (для «после») и все прежние (для «до»)
  const need = new Set<string>();
  for (const { rel, before } of rels) {
    // Удалённый пакетом путь, который ещё в отношении, останется (удаление if-unused) — нужны его узлы с сервера
    for (const m of rel.members) if (m.type === 'way' && m.ref > 0 && !ways.get(m.ref)) need.add(`way/${m.ref}`);
    for (const m of before?.members ?? []) if (m.type === 'way' && m.ref > 0) need.add(`way/${m.ref}`);
  }
  const server = need.size ? await fetchElements([...need], api()) : new Map();
  // Отправка в JOSM: его слой отдаёт только скачанное — неполные члены отношений (пути, которых в слое нет) берём
  // с сервера OSM: мы их не меняли
  const lacking = [...need].filter((k) => !server.has(k));
  if (target && lacking.length) {
    try { for (const [k, e] of await fetchElements(lacking)) server.set(k, e); } catch { /* без сети — не проверим */ }
  }
  const serverNodes = (ref: number) => { const w = server.get(`way/${ref}`); return w?.type === 'way' ? w.nodes : undefined; };
  const out: { key: string; nodes: number[] }[] = [];
  for (const { rel, before } of rels) {
    const after = ringGaps(rel.members, (ref) => ways.get(ref) ?? serverNodes(ref));
    if (after && !after.length) continue;
    // Было сломано и до нас — или прежние пути неизвестны (нет на сервере, не отдал JOSM): судить не по чему
    if (before && ringGaps(before.members, serverNodes)?.length !== 0) continue;
    out.push({ key: `relation/${rel.id}`, nodes: after ?? [] });
  }
  return out;
}

/**
 * Топология после разрезания путей (правка контуров без нахлёстов):
 * 1. куски разрезанного пути — во все отношения исходного на сервере, которых нет среди наших правок;
 * 2. куски, которые не вошли ни в одно отношение, не создаём;
 * 3. пути, убранные из наших отношений, и узлы ненужных кусков — удалить, если без тегов и больше
 *    никому не нужны (if-unused: занятые сервер оставит);
 * 4. новые узлы, на которые не ссылается ни один путь, не создаём.
 */
async function settleTopology(edits: TagEdit[], payload: Payload, fresh: Map<string, OsmWay | OsmRelation | VersionedNode>, onStatus: (s: string) => void): Promise<Set<string>> {
  const dropped = new Set<string>();
  const editKeys = new Set(edits.map((e) => e.key));
  // Кусок нового пути (разрезали уже разрезанное, splitFrom < 0) — ведём по цепочке до серверного пути:
  // в его отношения идут все куски цепочки; запрашивать отношения нового пути у сервера нельзя (id < 0 — 404)
  const parentOf = new Map<number, number>();
  for (const e of edits) if (e.created?.type === 'way' && e.splitFrom !== undefined) parentOf.set(e.created.id, e.splitFrom);
  const rootOf = (id: number): number | undefined => {
    for (let i = 0; id < 0 && i < 100; i++) { const up = parentOf.get(id); if (up === undefined) return undefined; id = up; }
    return id > 0 ? id : undefined;
  };
  const splits = new Map<number, number[]>();
  for (const e of edits) {
    const root = e.created?.type === 'way' && e.splitFrom !== undefined ? rootOf(e.splitFrom) : undefined;
    if (root !== undefined) splits.set(root, [...(splits.get(root) ?? []), e.created!.id]);
  }
  if (splits.size) onStatus(tr('Проверяем отношения разрезанных путей…'));
  const patched = new Map<number, OsmRelation>();
  for (const [orig, ids] of splits) {
    for (const r of await fetchWayRelations(orig, api())) {
      if (editKeys.has(`relation/${r.id}`)) continue; // наша правка состава уже их содержит
      const base = patched.get(r.id) ?? r;
      patched.set(r.id, { ...base, members: base.members.flatMap((m) => (m.type === 'way' && m.ref === orig
        ? [m, ...ids.map((ref) => ({ type: 'way' as const, ref, role: m.role }))] : [m])) });
    }
  }
  for (const r of patched.values()) payload.push({ element: r, tags: r.tags ?? {} });

  const wayRefs = new Set<number>();
  for (const p of payload) if (p.element.type === 'relation' && !p.deleted) for (const m of p.element.members) if (m.type === 'way') wayRefs.add(m.ref);
  const dropNodes = new Set<number>();
  for (let i = payload.length - 1; i >= 0; i--) {
    const p = payload[i];
    if (!p.created || p.element.type !== 'way') continue;
    const e = edits.find((x) => x.created?.id === p.element.id && x.created.type === 'way');
    if (!e || wayRefs.has(p.element.id)) continue;
    // Новый путь без тегов, не вошедший ни в одно отношение, никому не нужен: прежние пути-члены пересобранного
    // контура этажа, кольца отменённых генераций (changeset 191932235). Кусок разрезанного серверного пути — тоже
    const bare = !Object.keys(p.tags ?? {}).length;
    if (!bare && (e.splitFrom === undefined || rootOf(e.splitFrom) === undefined)) continue;
    payload.splice(i, 1);
    dropped.add(e.key);
    for (const n of p.element.nodes) if (n > 0) dropNodes.add(n);
  }

  // Пути, убранные из наших отношений
  const removed = new Set<string>();
  for (const e of edits) {
    if (!e.members || !e.membersBefore || e.created || e.deleted) continue;
    const now = new Set(e.members.filter((m) => m.type === 'way').map((m) => m.ref));
    for (const m of e.membersBefore) if (m.type === 'way' && m.ref > 0 && !now.has(m.ref) && !wayRefs.has(m.ref) && !editKeys.has(`way/${m.ref}`)) removed.add(`way/${m.ref}`);
  }
  const removedWays = removed.size ? [...(await fetchElements([...removed], api())).values()]
    .filter((w): w is OsmWay => w.type === 'way' && !Object.keys(w.tags ?? {}).length) : [];
  for (const w of removedWays) {
    // Уже в пакете (путь удалённого мультиполигона, убранный и из другого нашего отношения) — второй раз не кладём
    if (payload.some((p) => p.element.type === 'way' && p.element.id === w.id)) continue;
    payload.push({ element: w, tags: {}, deleted: true });
    for (const n of w.nodes) dropNodes.add(n);
  }

  // Узлы, убранные из наших путей (удалённые вершины контура), — кандидаты на удаление, как и узлы убранных путей
  for (const e of edits) {
    if (!e.wayNodes || e.created || e.deleted) continue;
    const now = new Set(e.wayNodes.after);
    for (const n of e.wayNodes.before) if (n > 0 && !now.has(n)) dropNodes.add(n);
  }
  // Узлы: новые без ссылок и без тегов не создаём (новый узел с тегами — отдельный объект: дерево, точка),
  // старые без ссылок и тегов — удаляем (if-unused)
  const used = new Set<number>();
  for (const p of payload) if (p.element.type === 'way' && !p.deleted) for (const n of p.element.nodes) used.add(n);
  for (let i = payload.length - 1; i >= 0; i--) {
    const p = payload[i];
    const t = p.tags ?? {};
    // Вершины (дверь, вход, ворота) без пути смысла не имеют — как и узел без тегов
    const vertex = !Object.keys(t).length || !!(t.entrance || t.door || t.indoor === 'door' || t.barrier);
    if (p.created && p.element.type === 'node' && !used.has(p.element.id) && vertex) payload.splice(i, 1);
  }
  // И удалённые, и изменённые (сдвинутые) узлы: вторая копия узла в пакете — 409 «Version mismatch»
  const already = new Set(payload.filter((p) => !p.created && p.element.type === 'node').map((p) => p.element.id));
  const ids = [...dropNodes].filter((n) => !used.has(n) && !already.has(n));
  if (ids.length) for (const n of (await fetchNodes(ids, api())).values()) if (!Object.keys(n.tags ?? {}).length) payload.push({ element: n, tags: {}, deleted: true });
  return dropped;
}

/**
 * Узел, который в пакете остаётся в каком-то пути, не удаляем: общий узел удалённого пути с соседним, у которого
 * правились только теги (его список узлов в правках не значится), — сервер отверг бы пакет (issues #86, #87).
 */
function keepUsedNodes(payload: Payload) {
  const used = new Set<number>();
  for (const p of payload) if (p.element.type === 'way' && !p.deleted) for (const n of p.element.nodes) used.add(n);
  for (let i = payload.length - 1; i >= 0; i--) {
    const p = payload[i];
    if (p.deleted && p.element.type === 'node' && used.has(p.element.id)) payload.splice(i, 1);
  }
}

/**
 * Переносит нашу правку состава (что добавили и что убрали) на актуальный список членов с сервера:
 * параллельные чужие изменения состава и члены-точки, которых мы не показываем, сохраняются.
 */
function mergeMembers(server: OsmMember[], before: OsmMember[], after: OsmMember[]): OsmMember[] {
  const id = (m: OsmMember) => `${m.type}/${m.ref}/${m.role}`;
  const was = new Set(before.map(id)), now = new Set(after.map(id));
  const removed = before.filter((m) => !now.has(id(m)));
  // Роль '?' (из старого кеша) — совпадение только по type/ref
  const isRemoved = (m: OsmMember) => removed.some((r) => r.type === m.type && r.ref === m.ref && (r.role === '?' || r.role === m.role));
  const kept = server.filter((m) => !isRemoved(m));
  const have = new Set(kept.map(id));
  return [...kept, ...after.filter((m) => !was.has(id(m)) && !have.has(id(m)))];
}

function sameTags(a: Tags, b: Tags): boolean {
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => a[k] === b[k]);
}
