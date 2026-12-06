const form = document.querySelector('form');
const code = document.querySelector('#code');
const status = document.querySelector('#status');
const button = form.querySelector('button');

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const parts = /^lascoria1-([1-9][0-9]{0,4})-([0-9a-f]{32})$/.exec(code.value.trim());
  if (!parts || Number(parts[1]) > 65535) {
    status.textContent = 'Use the pairing code shown in the Browser card.';
    return;
  }
  button.disabled = true;
  status.textContent = 'Linking this tab…';
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const url = new URL(tab.url);
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
      url.username ||
      url.password
    ) {
      throw new Error('Select the local preview tab and try again.');
    }
    const reply = await chrome.runtime.sendMessage({
      kind: 'link',
      tabId: tab.id,
      origin: url.origin,
      port: Number(parts[1]),
      token: parts[2],
    });
    if (!reply?.ok) throw new Error(reply?.error ?? 'The companion could not link this tab.');
    code.value = '';
    status.textContent = 'Linked. Open the Browser card to see the preview.';
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
