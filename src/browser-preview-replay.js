// Evaluated in the preview's isolated world. Results contain positions and
// outcomes only. The browser never supplies selectors, commands, or page text.
export async function replayButtons({ page, steps, expected, expiresAtMillis }) {
  const deadline = Math.min(expiresAtMillis, Date.now() + 18_000);
  const viable = () => location.href === page && Date.now() < deadline && document.body;
  const visible = (element) =>
    element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
    element.getClientRects().length > 0;
  const normalizedText = (element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let text = '';
    for (let count = 0, node; (node = walker.nextNode()); count++) {
      if (count >= 128 || node.length > 320 || text.length + node.length > 320) return '';
      text += node.data;
    }
    return text.trim().replace(/\s+/g, ' ');
  };
  function scan(buttonLabel) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
    let button;
    let targetVisible = false;
    for (let count = 0, element; (element = walker.nextNode()); count++) {
      if (count >= 2048) return null;
      if (['SCRIPT', 'STYLE', 'TEMPLATE'].includes(element.tagName)) continue;
      if (element.tagName === 'BUTTON' && buttonLabel && visible(element)) {
        if (normalizedText(element) === buttonLabel) {
          if (button || element.disabled || element.form || element.type === 'reset') return null;
          button = element;
        }
      }
      if (!element.childElementCount && visible(element) && normalizedText(element) === expected) {
        targetVisible = true;
      }
    }
    return { button, targetVisible };
  }
  const delay = () => new Promise((resolve) => setTimeout(resolve, 100));
  const blocked = (completed, reason) => ({ outcome: 'blocked', completed, reason });
  if (!viable()) return blocked(0, 'previewChanged');
  if (!Array.isArray(steps) || steps.length === 0 || steps.length > 8 || !expected) {
    return blocked(0, 'invalidCheck');
  }
  const before = scan();
  if (!before) return blocked(0, 'pageTooComplex');
  if (before.targetVisible) return blocked(0, 'resultAlreadyVisible');
  let completed = 0;
  for (const label of steps) {
    let clicked = false;
    for (let attempt = 0; attempt <= 12 && viable(); attempt++) {
      const state = scan(label);
      if (!state) return blocked(completed, 'buttonUnavailable');
      if (state.button) {
        if (!viable()) break;
        state.button.click();
        clicked = true;
        break;
      }
      await delay();
    }
    if (!clicked) return blocked(completed, viable() ? 'buttonUnavailable' : 'previewChanged');
    completed++;
  }
  for (let attempt = 0; attempt <= 18 && viable(); attempt++) {
    const after = scan();
    if (!after) return blocked(completed, 'pageTooComplex');
    if (after.targetVisible) return { outcome: 'passed', completed };
    await delay();
  }
  return viable() ? { outcome: 'failed', completed } : blocked(completed, 'previewChanged');
}
