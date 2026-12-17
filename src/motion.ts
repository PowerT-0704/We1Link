// Native scrolling stays on the compositor. Only update the DOM at the start
// and end of a gesture, never route wheel deltas through React or a JS tween.
export function installMotion() {
  const root = document.documentElement;
  const thumbs = new Map<HTMLElement, number>();
  let settle: number | undefined;
  let edge = window.innerWidth - 26;

  function suspendRefraction() {
    if (root.dataset.appearance !== 'liquid' && root.dataset.appearance !== 'glass') return;
    if (settle === undefined) root.dataset.interacting = '';
    window.clearTimeout(settle);
    settle = window.setTimeout(() => {
      delete root.dataset.interacting;
      settle = undefined;
    }, 160);
  }
  function scroll(event: Event) {
    const box = event.target === document ? root : event.target;
    if (!(box instanceof HTMLElement)) return;
    suspendRefraction();
    if (!thumbs.has(box)) box.dataset.scrolling = '';
    window.clearTimeout(thumbs.get(box));
    thumbs.set(box, window.setTimeout(() => {
      delete box.dataset.scrolling;
      thumbs.delete(box);
    }, 850));
  }
  function pointer(event: PointerEvent) {
    const near = event.clientX >= edge && event.pointerType === 'mouse';
    if (near !== root.hasAttribute('data-near-edge')) root.toggleAttribute('data-near-edge', near);
  }
  function leave() {
    delete root.dataset.nearEdge;
  }
  window.addEventListener('resize', () => {
    edge = window.innerWidth - 26;
    suspendRefraction();
  });
  document.addEventListener('wheel', suspendRefraction, { passive:true, capture:true });
  document.addEventListener('scroll', scroll, { passive:true, capture:true });
  document.addEventListener('pointermove', pointer, { passive:true });
  root.addEventListener('pointerleave', leave);
  window.addEventListener('blur', leave);
}
