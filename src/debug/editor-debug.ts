import { tr } from '../i18n';
import { debugToolState, editorDebug, instrumentTool } from './interaction-log';

interface Hooks {
  state(): unknown;
  revision(): string;
  snapshot(): unknown;
  tools: Record<string, object>;
  canvas: HTMLElement;
  section(el: HTMLElement): void;
}
export function installEditorDebug(hooks: Hooks) {
  const recorder = editorDebug;
  let checkpointRevision: string | undefined;
  const checkpoint = (reason: string, force = false) => {
    if (!recorder.enabled) return;
    const revision = hooks.revision();
    if (!force && revision === checkpointRevision) return;
    recorder.record('checkpoint', () => {
      const scene = hooks.snapshot(); checkpointRevision = revision;
      return { reason, revision, scene };
    });
  };
  const state = () => ({ editor: hooks.state(), tools: Object.fromEntries(Object.entries(hooks.tools).map(([k, t]) => [k, debugToolState(t)])) });
  const el = document.createElement('div'); el.className = 'editor-debug'; el.dataset.debugLog = '';
  const label = document.createElement('label'), toggle = document.createElement('input'); label.className = 'toggle'; toggle.type = 'checkbox'; toggle.checked = recorder.enabled;
  label.append(toggle, tr('Запись действий (отладка)'));
  const download = document.createElement('button'); download.type = 'button'; download.textContent = tr('Скачать журнал');
  const clear = document.createElement('button'); clear.type = 'button'; clear.textContent = tr('Очистить журнал');
  const status = document.createElement('small');
  const sync = () => { status.textContent = tr('Событий: {n}', { n: recorder.count }) + (recorder.persistenceError ? ` · ${recorder.persistenceError}` : ''); };
  recorder.onUpdate = sync;
  toggle.addEventListener('change', () => { recorder.enable(toggle.checked); if (toggle.checked) checkpoint('recording-enabled', true); sync(); });
  download.addEventListener('click', () => { checkpoint('export'); recorder.download(); sync(); });
  clear.addEventListener('click', () => { recorder.clear(); checkpoint('cleared', true); sync(); });
  const note = document.createElement('small'); note.textContent = tr('Журнал хранится в этой вкладке и содержит геометрию и правки.');
  el.append(label, download, clear);
  const josm = document.getElementById('open-in-josm');
  if (josm && !josm.hidden) {
    const row = document.createElement('div'); row.className = 'editor-debug-row';
    row.append(josm); el.append(row);
  }
  el.append(status, note); hooks.section(el); sync();
  const interaction = (type: string, data: unknown, after = false) => {
    if (!recorder.enabled) return;
    if (['input.pointerdown', 'input.click', 'input.keydown'].includes(type)) checkpoint(type);
    if (['input.pointerdown', 'input.pointerup', 'input.click', 'input.keydown', 'input.keyup'].includes(type)) {
      recorder.detailed++; queueMicrotask(() => { recorder.detailed--; });
    }
    recorder.record(type, () => ({ input: data, state: state() }));
    if (after) queueMicrotask(() => { recorder.record(`${type}.after`, state); sync(); });
  };
  for (const [name, tool] of Object.entries(hooks.tools)) instrumentTool(recorder, name, tool, method => {
    if (method === 'begin' || method === 'start' || method === 'commit' || method === 'apply' || method === 'click') checkpoint(`${name}.${method}`);
    return hooks.state();
  });
  const targetOf = (event: Event) => event.target instanceof Element ? event.target : undefined;
  const describe = (target: Element | undefined) => target && ({ tag: target.tagName, id: target.id, classes: target.className,
    tool: target.closest('[data-tool]')?.getAttribute('data-tool'), action: target.closest('button, label, [role="button"]')?.getAttribute('title')
      ?? target.closest('button')?.textContent?.trim().slice(0, 180), data: { ...((target as HTMLElement).dataset ?? {}) } });
  for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'click', 'dblclick', 'contextmenu'] as const) document.addEventListener(type, event => {
    const target = targetOf(event);
    if (target?.closest('[data-debug-log]')) return;
    const rect = hooks.canvas.getBoundingClientRect();
    interaction(`input.${type}`, { target: describe(target), pointer: 'pointerType' in event ? event.pointerType : undefined, button: event.button, buttons: event.buttons,
      screen: [event.clientX - rect.left, event.clientY - rect.top], client: [event.clientX, event.clientY],
      shift: event.shiftKey, ctrl: event.ctrlKey, alt: event.altKey, meta: event.metaKey, onCanvas: !!target && hooks.canvas.contains(target) }, true);
  }, true);
  let lastPointer = 0;
  hooks.canvas.addEventListener('pointermove', event => {
    if (!recorder.enabled || performance.now() - lastPointer < 150) return;
    lastPointer = performance.now();
    const rect = hooks.canvas.getBoundingClientRect();
    // Existing move handlers have run before the microtask: record their chosen snap, not a second query.
    queueMicrotask(() => interaction('input.pointermove', { screen: [event.clientX - rect.left, event.clientY - rect.top], buttons: event.buttons }));
  }, true);
  for (const type of ['keydown', 'keyup'] as const) document.addEventListener(type, event => {
    if (targetOf(event)?.closest('input,select,textarea,[contenteditable],[data-debug-log]')) return;
    interaction(`input.${type}`, { key: event.key, code: event.code, repeat: event.repeat,
      shift: event.shiftKey, ctrl: event.ctrlKey, alt: event.altKey, meta: event.metaKey }, true);
  }, true);
  for (const type of ['change', 'input'] as const) document.addEventListener(type, event => {
    const target = targetOf(event);
    if (target?.closest('[data-debug-log]')) return;
    // Text is captured only when it becomes an object edit. Do not collect credentials or unrelated drafts.
    const value = target instanceof HTMLInputElement && ['checkbox', 'radio', 'range', 'number'].includes(target.type)
      ? { value: target.value, checked: target.checked } : target instanceof HTMLSelectElement ? { value: target.value } : undefined;
    interaction(`ui.${type}`, { target: describe(target), value }, type === 'change');
  }, true);
  for (const type of ['paste', 'copy', 'cut', 'drop'] as const) document.addEventListener(type, event => interaction(`input.${type}`, { target: describe(targetOf(event)) }, true), true);
  let lastWheel = 0;
  hooks.canvas.addEventListener('wheel', event => {
    if (performance.now() - lastWheel < 150) return; lastWheel = performance.now();
    interaction('input.wheel', { dx: event.deltaX, dy: event.deltaY, mode: event.deltaMode, ctrl: event.ctrlKey });
  }, { passive: true });
  window.addEventListener('error', event => recorder.record('exception', { message: event.message, error: event.error, filename: event.filename, line: event.lineno }));
  window.addEventListener('unhandledrejection', event => recorder.record('unhandled-rejection', { error: event.reason }));
  window.addEventListener('pagehide', () => { recorder.record('pagehide', state); recorder.flush(); });
  // Read-only access for diagnosis; never restores a log into the live editing session.
  Object.assign(window, { osmEditorDebug: { get: () => recorder.snapshot(), download: () => recorder.download(),
    start: () => { recorder.enable(true); toggle.checked = true; checkpoint('console-start'); sync(); },
    stop: () => { recorder.enable(false); toggle.checked = false; sync(); }, clear: () => { recorder.clear(); checkpoint('console-clear', true); sync(); } } });
  if (recorder.enabled) checkpoint('page-loaded');
}
