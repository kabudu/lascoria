const offscreen = 'offscreen.html';
let starting = false;

async function link({ tabId, origin, port, token }) {
  if (starting) throw new Error('A tab is already being linked.');
  starting = true;
  try {
    const existing = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [chrome.runtime.getURL(offscreen)],
    });
    if (!existing.length) {
      await chrome.offscreen.createDocument({
        url: offscreen,
        reasons: ['USER_MEDIA'],
        justification: 'Show the tab the user links to the Lascoria Browser card.',
      });
    }
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
    const reply = await chrome.runtime.sendMessage({
      target: 'preview',
      tabId,
      origin,
      port,
      token,
      streamId,
    });
    if (!reply?.ok) throw new Error(reply?.error ?? 'Tab sharing could not start.');
  } finally {
    starting = false;
  }
}

async function tabAction({ tabId, origin, focus }) {
  const tab = await chrome.tabs.get(tabId);
  if (!tab.url || new URL(tab.url).origin !== origin || tab.pendingUrl) {
    return { ok: false };
  }
  if (focus) {
    await chrome.tabs.update(tabId, { active: true });
    const active = await chrome.tabs.get(tabId);
    if (!active.url || new URL(active.url).origin !== origin || active.pendingUrl) {
      return { ok: false };
    }
    const window = await chrome.windows.get(active.windowId);
    if (window.state === 'minimized') {
      await chrome.windows.update(active.windowId, { state: 'normal' });
    }
    const focused = await chrome.windows.update(active.windowId, { focused: true });
    return { ok: focused.focused === true };
  }
  return { ok: true };
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  const action =
    sender.url === chrome.runtime.getURL('popup.html') && message.kind === 'link'
      ? () => link(message).then(() => ({ ok: true }))
      : sender.url === chrome.runtime.getURL(offscreen) && message.kind === 'tab'
        ? () => tabAction(message)
        : null;
  if (!action) return false;
  void action().then(reply, (error) => {
    reply({ ok: false, error: error.message });
  });
  return true;
});
