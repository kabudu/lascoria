// The recording world sees only trusted user clicks. It returns normalized
// labels from named HTML buttons, never field values or generic event data.
export function recordButtons({ page, id, finish }) {
  const cancel = () => globalThis.lascoriaRecording?.stop();
  if (!id || location.href !== page) {
    cancel();
    return { phase: 'interrupted', steps: [] };
  }
  let recorder = globalThis.lascoriaRecording;
  if (recorder?.id !== id) {
    cancel();
    if (finish) return { phase: 'interrupted', steps: [] };
    const steps = [];
    const encoder = new TextEncoder();
    const labelFor = (button) => {
      const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
      let label = '';
      for (let count = 0, node; (node = walker.nextNode()); count++) {
        if (count >= 128 || node.length > 320 || label.length + node.length > 320) return '';
        label += node.data;
      }
      const normal = label.trim().replace(/\s+/g, ' ');
      return encoder.encode(normal).length <= 160 && !/[\x00-\x1f\x7f-\x9f]/u.test(normal)
        ? normal
        : '';
    };
    const visible = (button) =>
      button.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
      button.getClientRects().length > 0;
    let phase = 'recording';
    function stop() {
      window.removeEventListener('click', remember, true);
      clearTimeout(timer);
    }
    function interrupt() {
      phase = 'interrupted';
      steps.length = 0;
      stop();
    }
    function remember(event) {
      if (!event.isTrusted || !(event.target instanceof Element)) return;
      if (location.href !== page) return interrupt();
      const button = event.target.closest('button');
      if (!button || button.disabled || button.form || !visible(button)) return;
      if (button.type !== 'button' && button.type !== 'submit') return;
      const label = labelFor(button);
      const candidates = document.getElementsByTagName('button');
      if (!label || candidates.length > 512) return;
      let matches = 0;
      for (const candidate of candidates) {
        if (visible(candidate) && labelFor(candidate) === label && ++matches > 1) return;
      }
      steps.push(label);
      if (steps.length === 8) window.removeEventListener('click', remember, true);
    }
    const timer = setTimeout(interrupt, 60_000);
    window.addEventListener('click', remember, true);
    recorder = { id, steps, stop, phase: () => phase };
    globalThis.lascoriaRecording = recorder;
  }
  if (finish) recorder.stop();
  return {
    phase: recorder.phase() === 'interrupted' ? 'interrupted' : finish ? 'finished' : 'recording',
    steps: recorder.steps,
  };
}
