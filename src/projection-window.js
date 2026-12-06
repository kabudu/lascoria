// The SDK remains authoritative. Keep the visible tail ordered without sorting
// the entire history on each delta. Replay and gap repair can replace the fold.
export function compareItems(a, b) {
  return (a.recordedAt ?? '').localeCompare(b.recordedAt ?? '') || a.itemId.localeCompare(b.itemId);
}

export class ProjectionWindow {
  #store;
  #items = [];

  reset() {
    this.#store = undefined;
  }

  items(store) {
    if (store !== this.#store) {
      this.#store = store;
      this.#items = store.list().sort(compareItems).slice(-100);
    }
    return this.#items;
  }

  update(store, id) {
    if (store !== this.#store) return;
    const item = store.get(id);
    if (!item) return;
    const index = this.#items.findIndex((held) => held.itemId === id);
    if (index >= 0) {
      const previous = this.#items[index];
      if (previous === item) return;
      if (compareItems(item, previous) === 0) {
        this.#items[index] = item;
        return;
      }
      // A visible revision can move backwards and expose an older item.
      this.reset();
      return;
    }
    if (this.#items.length === 100 && compareItems(item, this.#items[0]) <= 0) return;
    const next = this.#items.findIndex((held) => compareItems(item, held) < 0);
    this.#items.splice(next < 0 ? this.#items.length : next, 0, item);
    if (this.#items.length > 100) this.#items.shift();
  }
}

const PREVIEW_BYTES = 256 * 1024;
const PAGE_BYTES = 3 * 1024 * 1024;
const itemSizes = new WeakMap();
const bytes = (value) => Buffer.byteLength(JSON.stringify(value));

function compactItem(item) {
  const { itemId, turnId, recordedAt, kind, status, revision, outputRef, patchRef } = item;
  return {
    itemId,
    turnId,
    recordedAt,
    kind,
    status,
    revision,
    outputRef,
    patchRef,
    text: 'Open transcript history to inspect this large entry.',
  };
}

export function previewWindow(items, accumulated) {
  let remaining = PREVIEW_BYTES;
  const visible = [];
  let previewLimited = false;
  const provisionalText = Object.create(null);
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    let displayed = item;
    let itemBytes = itemSizes.get(item);
    if (itemBytes === undefined) {
      itemBytes = bytes(item) + 1;
      itemSizes.set(item, itemBytes);
    }
    if (itemBytes > Math.min(remaining, 12 * 1024)) {
      previewLimited = true;
      displayed = compactItem(item);
      itemBytes = bytes(displayed) + 1;
    }
    if (itemBytes > remaining) break;
    remaining -= itemBytes;
    visible.push(displayed);
    const text = item.status === 'inProgress' ? accumulated(item.itemId) : undefined;
    if (text === undefined) continue;
    // Keep recent activity visible throughout long streams.
    let length = Math.min(remaining, 2048);
    while (length > 0) {
      let suffix = text.slice(-length);
      if (suffix.length < text.length) {
        previewLimited = true;
        suffix = '…' + suffix.replace(/^[\uDC00-\uDFFF]/, '');
      }
      const size = bytes([item.itemId, suffix]) + 1;
      if (size <= remaining) {
        provisionalText[item.itemId] = suffix;
        remaining -= size;
        break;
      }
      length = Math.floor(length / 2);
    }
  }
  return { items: visible.reverse(), provisionalText, previewLimited };
}

export function transcriptPage(items, offset) {
  const page = [];
  let remaining = PAGE_BYTES;
  for (const item of items.slice(offset, offset + 100)) {
    const size = bytes(item) + 1;
    if (remaining < size) {
      if (page.length) break;
      // Keep paging possible even if one historical item cannot fit on its own.
      const { itemId, turnId, recordedAt, kind, status, revision, outputRef, patchRef } = item;
      page.push({
        itemId,
        turnId,
        recordedAt,
        kind,
        status,
        revision,
        outputRef,
        patchRef,
        text: 'This transcript entry exceeds the display limit.',
      });
      break;
    }
    remaining -= size;
    page.push(item);
  }
  const next = offset + page.length;
  return { items: page, nextOffset: next < items.length ? next : null };
}
