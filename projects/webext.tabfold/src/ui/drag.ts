import type {DragDrop, DragRow} from './app.contract.d.ts';

// HTML drag has no Exact web event binding for nested lists. Keep the native
// transfer inside this document and deliver only the two row identities.
export function dragObserve() {
  const events = new AbortController();
  const {signal} = events;
  let armed: HTMLElement | null = null;
  let over: HTMLElement | null = null;
  let source: DragRow | null = null;
  let sequence = 0;

  function row(target: EventTarget | null, groupOnly = false) {
    if (!(target instanceof Element)) return null;
    const group = target.closest<HTMLElement>('[data-group]');
    if (group?.dataset.movable !== 'yes') return null;
    return groupOnly ? group : target.closest<HTMLElement>('[data-tab]') ?? group;
  }
  function identity(el: HTMLElement): DragRow {
    return {groupId:el.closest<HTMLElement>('[data-group]')!.dataset.group!, tabId:el.dataset.tab ?? null};
  }
  function highlight(next: HTMLElement | null) {
    if (over === next) return;
    over?.classList.remove('over');
    over = next;
    over?.classList.add('over');
  }
  function release() {
    highlight(null);
    armed?.removeAttribute('draggable');
    armed = null;
    source = null;
  }

  return new ReadableStream<DragDrop>({
    start(controller) {
      const root = document.getElementById('groups')!;
      root.addEventListener('pointerdown',event => {
        release();
        if (event.button !== 0) return;
        armed = row(event.target);
        if (armed) armed.draggable = true;
      },{signal});
      document.addEventListener('pointerup',release,{signal});
      root.addEventListener('dragstart',event => {
        if (!armed || !event.dataTransfer || event.target !== armed) return;
        source = identity(armed);
        event.dataTransfer.setData('text/plain','Tabfold');
        event.dataTransfer.effectAllowed = 'move';
      },{signal});
      function enter(event: DragEvent) {
        if (!source) return;
        highlight(row(event.target,source.tabId === null));
        if (over) event.preventDefault();
      }
      root.addEventListener('dragenter',enter,{signal});
      root.addEventListener('dragover',enter,{signal});
      root.addEventListener('dragleave',event => {
        if (!(event.relatedTarget instanceof Node && over?.contains(event.relatedTarget))) highlight(null);
      },{signal});
      root.addEventListener('drop',event => {
        if (!source) return;
        event.preventDefault();
        const el = row(event.target,source.tabId === null);
        if (el) controller.enqueue({sequence:++sequence,source,target:identity(el)});
        release();
      },{signal});
      root.addEventListener('dragend',release,{signal});
    },
    cancel() {
      events.abort();
      release();
    }
  });
}
