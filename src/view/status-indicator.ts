export const STATUS_READY_MS = 2000;
export interface StatusMessage {
  text: string;
  state?: 'loading' | 'ready' | 'idle' | 'error';
  detail?: string;
}
export interface StatusIndicator {
  set(message: StatusMessage): void;
  clear(): void;
}
/** An owned background-loader row; it never replaces tool/upload or other loader messages. */
export function createStatusIndicator(container: HTMLElement, name: string): StatusIndicator & { dispose(): void } {
  const el = document.createElement('div'), dot = document.createElement('span'), label = document.createElement('span');
  el.className = 'status-indicator plugin-status-indicator'; el.hidden = true;
  el.setAttribute('role', 'status'); el.setAttribute('aria-atomic', 'true');
  dot.className = 'dot'; dot.setAttribute('aria-hidden', 'true'); label.className = 'label';
  el.append(dot, label); container.prepend(el);
  let disposed = false, previous = '', timer: ReturnType<typeof setTimeout> | undefined;
  const clear = () => { clearTimeout(timer); timer = undefined; previous = ''; el.hidden = true; label.textContent = ''; el.title = ''; };
  return {
    set(message) {
      if (disposed) return;
      if (!message?.text?.trim()) { clear(); return; }
      const state = message.state ?? 'idle', text = `${name.slice(0,120)}: ${message.text.slice(0,4096)}`, detail = message.detail?.slice(0,8192) ?? text;
      const key = JSON.stringify([state,text,detail]);
      // A settled camera can keep reporting identical statistics: don't make a finished row reappear.
      if (key === previous) return;
      previous = key; clearTimeout(timer); timer = undefined;
      el.dataset.state = state === 'error' ? 'down' : state === 'idle' ? 'off' : state;
      label.textContent = text; el.title = detail; el.hidden = false;
      if (state === 'ready' || state === 'idle') timer = setTimeout(() => { el.hidden = true; timer = undefined; }, state === 'ready' ? STATUS_READY_MS : 6000);
    },
    clear,
    dispose() { if (disposed) return; disposed = true; clear(); el.remove(); },
  };
}
