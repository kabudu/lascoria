const video = document.querySelector('video');
const canvas = document.querySelector('canvas');
const context = canvas.getContext('2d', { alpha: false });
const FRAME_LIMIT = 96 * 1024;
let active;

function stop(link) {
  link?.controller.abort();
  link?.stream?.getTracks().forEach((track) => track.stop());
  if (active === link) {
    video.pause();
    video.srcObject = null;
    canvas.width = canvas.height = 0;
    active = undefined;
  }
}

async function exchange(link, message) {
  const response = await fetch(`http://127.0.0.1:${link.port}/v1/exchange`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${link.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...message, client: link.client }),
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.any([link.controller.signal, AbortSignal.timeout(2000)]),
  });
  if (!response.ok) throw new Error('Pairing was refused. Check the code and local preview tab.');
  return response.json();
}

function tab(link, focus = false) {
  return chrome.runtime.sendMessage({ kind: 'tab', tabId: link.tabId, origin: link.origin, focus });
}

function thumbnail() {
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return undefined;
  const scale = Math.min(1, 480 / video.videoWidth, 270 / video.videoHeight);
  const width = Math.max(1, Math.round(video.videoWidth * scale));
  const height = Math.max(1, Math.round(video.videoHeight * scale));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  context.drawImage(video, 0, 0, width, height);
  const jpeg = canvas.toDataURL('image/jpeg', 0.55).slice('data:image/jpeg;base64,'.length);
  return jpeg.length <= FRAME_LIMIT ? jpeg : undefined;
}

async function tick(link) {
  if (active !== link) return;
  try {
    if (!(await tab(link))?.ok) throw new Error('The linked tab changed.');
    const frame = thumbnail();
    if (frame && !(await tab(link))?.ok) throw new Error('The linked tab changed.');
    const { focus } = await exchange(link, { kind: 'update', frame, receipt: link.receipt });
    link.receipt = undefined;
    if (focus && active === link) {
      const reply = await tab(link, true).catch(() => ({ ok: false }));
      link.receipt = { id: focus, focused: reply?.ok === true };
      await exchange(link, { kind: 'update', receipt: link.receipt });
      link.receipt = undefined;
    }
    if (active === link) setTimeout(() => void tick(link), 800);
  } catch {
    stop(link);
  }
}

async function start({ tabId, origin, port, token, streamId }) {
  stop(active);
  const link = {
    tabId,
    origin,
    port,
    token,
    client: crypto.randomUUID(),
    controller: new AbortController(),
  };
  active = link;
  try {
    if (!(await tab(link))?.ok) throw new Error('Select the local preview tab and try again.');
    link.stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: streamId,
          maxFrameRate: 3,
        },
      },
    });
    if (active !== link) throw new Error('Tab sharing was replaced.');
    await exchange(link, { kind: 'pair', origin });
    video.srcObject = link.stream;
    void video.play().catch(() => stop(link));
    link.stream.getVideoTracks()[0]?.addEventListener('ended', () => stop(link), { once: true });
    void tick(link);
  } catch (error) {
    stop(link);
    throw error;
  }
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.tab || message.target !== 'preview') return false;
  void start(message).then(
    () => reply({ ok: true }),
    (error) => reply({ ok: false, error: error.message }),
  );
  return true;
});
