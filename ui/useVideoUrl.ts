import { useState, useEffect } from 'react';

// Desktop policy permits blob media only. Yield between chunks and free the URL on change.
export function useVideoUrl(
  asset: { mime: string; data: string } | undefined,
  onError: () => void,
) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    setUrl('');
    if (!asset || !asset.mime.startsWith('video/')) return;
    let closed = false;
    let src = '';
    const decode = async () => {
      const parts: BlobPart[] = [];
      for (let offset = 0; offset < asset.data.length; offset += 262144) {
        if (closed) return;
        const base = atob(asset.data.slice(offset, offset + 262144));
        const bytes = new Uint8Array(base.length);
        for (let i = 0; i < base.length; i++) bytes[i] = base.charCodeAt(i);
        parts.push(bytes);
        if (offset % 1048576 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
      }
      if (closed) return;
      src = URL.createObjectURL(new Blob(parts, { type: asset.mime }));
      setUrl(src);
    };
    void decode().catch(() => {
      if (!closed) onError();
    });
    return () => {
      closed = true;
      if (src) URL.revokeObjectURL(src);
    };
  }, [asset]);
  return url;
}
