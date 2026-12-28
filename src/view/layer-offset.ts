import { tr } from '../i18n';

export interface LayerOffset { east: number; north: number; up?: number }
export interface OffsetSettingsOptions {
  getOffset(): LayerOffset;
  onChange(offset: LayerOffset): void;
  vertical?: boolean;
}

/** Shared metre fields for imagery and other georeferenced layers. */
export function offsetFields(options: OffsetSettingsOptions) {
  const el = document.createElement('div');
  const fields: { input: HTMLInputElement; axis: keyof LayerOffset }[] = [];
  const add = (axis: keyof LayerOffset, label: string, title: string) => {
    const row = document.createElement('label'); row.className = 'basemap-shift'; row.title = title;
    const input = document.createElement('input'); input.type = 'number'; input.step = '0.1';
    input.addEventListener('change', () => {
      if (!Number.isFinite(input.valueAsNumber)) { sync(); return; }
      options.onChange({ ...options.getOffset(), [axis]: input.valueAsNumber }); sync();
    });
    row.append(label, input, tr('м')); el.append(row); fields.push({ input, axis });
  };
  add('north', tr('По широте'), tr('Сдвиг на север (минус — на юг), м'));
  add('east', tr('По долготе'), tr('Сдвиг на восток (минус — на запад), м'));
  if (options.vertical) add('up', tr('По высоте'), tr('Сдвиг вверх (минус — вниз), м'));
  const sync = () => {
    const offset = options.getOffset();
    for (const { input, axis } of fields) if (document.activeElement !== input) input.value = (offset[axis] ?? 0).toFixed(1);
  };
  const filtered = () => { const o = options.getOffset(); return [o.east, o.north, ...(options.vertical ? [o.up ?? 0] : [])].some(v => Math.abs(v) >= 0.005); };
  sync(); return { el, sync, filtered };
}

/** Standard collapsible layer settings, with an optional vertical offset. */
export function createOffsetSettings(options: OffsetSettingsOptions) {
  const fields = offsetFields(options), el = document.createElement('div'); el.className = 'basemap-imagery';
  const buttons = document.createElement('div'); buttons.className = 'basemap-shift-buttons';
  const reset = document.createElement('button'); reset.type = 'button'; reset.textContent = tr('Сбросить');
  const sync = () => { fields.sync(); reset.disabled = !fields.filtered(); };
  reset.addEventListener('click', () => { options.onChange({ east: 0, north: 0, ...(options.vertical ? { up: 0 } : {}) }); sync(); el.dispatchEvent(new Event('change', { bubbles: true })); });
  el.addEventListener('change', sync); buttons.append(reset); el.append(fields.el, buttons); sync();
  return { el, sync, filtered: fields.filtered, title: tr('Настройки смещения слоя') };
}
