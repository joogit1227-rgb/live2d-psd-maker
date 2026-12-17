const previewOrigin = 'http://127.0.0.1:4191';
const editorOrigins = new Set(['http://127.0.0.1:4190', 'http://localhost:4190', 'http://[::1]:4190']);
const lifetime = 8000;
const ready = 'character-rig/original-ready';
const send = 'character-rig/original';
const tokenPattern = /^[0-9a-f-]{36}$/;

export function openAiPreview(file, report) {
  if (!editorOrigins.has(location.origin)) return;
  const url = new URL('/editor.html?parts=ai', previewOrigin);
  if (!file) {
    window.open(url, '_blank', 'noopener,noreferrer');
    return;
  }
  const token = crypto.randomUUID();
  url.hash = new URLSearchParams({ original: token, from: location.origin }).toString();
  const popup = window.open(url, '_blank');
  if (!popup) {
    report('AI画面を開けませんでした。このページのポップアップを許可してください。');
    return;
  }
  const listener = new AbortController();
  const timeout = setTimeout(() => {
    listener.abort();
    if (!popup.closed) report('AI画面に原画を渡せませんでした。「AIでパーツ素材を作成する」を押し直してください。');
  }, lifetime);
  window.addEventListener('message', event => {
    if (event.origin !== previewOrigin || event.source !== popup ||
        event.data?.type !== ready || event.data?.token !== token) return;
    clearTimeout(timeout);
    listener.abort();
    popup.postMessage({ type: send, token, file }, previewOrigin);
  }, { signal: listener.signal });
}

export function receiveAiPreviewOriginal() {
  const params = new URLSearchParams(location.hash.slice(1));
  const token = params.get('original'), origin = params.get('from');
  const previousTab = window.opener;
  if (location.origin !== previewOrigin || !tokenPattern.test(token ?? '') || !editorOrigins.has(origin)) return null;
  history.replaceState(history.state, '', location.pathname + location.search);
  if (!previousTab) return Promise.resolve(null);
  return new Promise(resolve => {
    const listener = new AbortController();
    const finish = file => {
      clearTimeout(timeout);
      listener.abort();
      window.opener = null;
      resolve(file);
    };
    const timeout = setTimeout(() => finish(null), lifetime);
    window.addEventListener('message', event => {
      if (event.origin !== origin || event.source !== previousTab ||
          event.data?.type !== send || event.data?.token !== token) return;
      finish(event.data.file instanceof File ? event.data.file : null);
    }, { signal: listener.signal });
    previousTab.postMessage({ type: ready, token }, origin);
  });
}
