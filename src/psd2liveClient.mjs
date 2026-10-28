// PSD2Live は別プロセスで利用し、GPL の実装コードは組み込まない。
// 認証情報を保存せず、接続確認と明示された編集操作を同じ通信経路で行う。
export class Psd2LiveClient {
  constructor({ endpoint = 'http://127.0.0.1:23871/mcp', token, timeoutMs = 10000 } = {}) {
    const url = new URL(endpoint);
    if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname)
      || url.username || url.password || url.search || url.hash) {
      throw new Error('接続先はこのPCのループバックHTTPアドレスで指定してください。');
    }
    if (!token || /[\r\n]/.test(token)) throw new Error('PSD2LIVE_MCP_TOKEN に接続用トークンを設定してください。');
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) throw new Error('接続の待ち時間が不正です。');
    this.endpoint = url.href;
    this.token = token;
    this.timeoutMs = timeoutMs;
    this.nextId = 1;
  }

  async request(method, params, { notification = false } = {}) {
    const id = notification ? undefined : this.nextId++;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await fetch(this.endpoint, {
        method: 'POST', redirect: 'error', signal: controller.signal,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
          Authorization: `Bearer ${this.token}`,
          ...(this.session ? { 'Mcp-Session-Id': this.session } : {}),
          ...(this.protocol ? { 'MCP-Protocol-Version': this.protocol } : {}) },
        body: JSON.stringify({ jsonrpc: '2.0', ...(notification ? {} : { id }), method, params }),
      });
      if (!response.ok) throw new Error(`PSD2Liveへの接続に失敗しました（HTTP ${response.status}）。`);
      const session = response.headers.get('mcp-session-id');
      if (session) this.session = session;
      if (notification) {
        await response.body?.cancel();
        return;
      }
      const streaming = response.headers.get('content-type')?.includes('text/event-stream');
      const reader = response.body?.getReader();
      if (!reader) throw new Error('PSD2Liveから応答がありません。');
      const decoder = new TextDecoder();
      let text = '', bytes = 0;
      try {
        while (true) {
          const chunk = await reader.read();
          bytes += chunk.value?.length || 0;
          if (bytes > 4 * 1024 * 1024) throw new Error('PSD2Liveの応答が上限を超えました。');
          text += decoder.decode(chunk.value, { stream: !chunk.done });
          if (streaming) {
            text = text.replace(/\r\n/g, '\n');
            let end;
            while ((end = text.indexOf('\n\n')) >= 0) {
              const event = text.slice(0, end);
              text = text.slice(end + 2);
              const data = event.split('\n').filter((line) => line.startsWith('data:'))
                .map((line) => line.slice(5).replace(/^ /, '')).join('\n');
              if (!data) continue;
              const message = JSON.parse(data);
              if (message.id === id) return this.result(message, id);
            }
          }
          if (chunk.done) break;
        }
        if (streaming) throw new Error('PSD2Liveの応答が完了前に切れました。');
        return this.result(JSON.parse(text), id);
      } finally {
        await reader.cancel().catch(() => {});
      }
    } catch (error) {
      // 接続先が返した本文や fetch の例外には認証情報が含まれ得るため表示しない。
      if (error instanceof SyntaxError) throw new Error('PSD2Liveの応答を読み取れませんでした。');
      if (controller.signal.aborted) throw new Error('PSD2Liveへの接続が時間切れになりました。');
      if (error instanceof TypeError) throw new Error('PSD2Liveに接続できません。起動状態と接続先を確認してください。');
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  result(message, id) {
    if (message.jsonrpc !== '2.0' || message.id !== id) throw new Error('PSD2Liveの応答IDが一致しません。');
    if (message.error) throw new Error('PSD2Liveが操作を受け付けませんでした。');
    if (!Object.hasOwn(message, 'result')) throw new Error('PSD2Liveの応答に結果がありません。');
    return message.result;
  }

  async initialize() {
    if (this.initialized) return;
    const initialized = await this.request('initialize', { protocolVersion: '2025-03-26',
      capabilities: {}, clientInfo: { name: 'live2d4psd', version: '0.1.0' } });
    if (!['2024-11-05', '2025-03-26', '2025-06-18'].includes(initialized.protocolVersion)) {
      throw new Error('PSD2Liveの通信規格に未対応です。');
    }
    this.protocol = initialized.protocolVersion;
    this.serverInfo = initialized.serverInfo || null;
    await this.request('notifications/initialized', {}, { notification: true });
    this.initialized = true;
  }

  async listTools() {
    await this.initialize();
    const tools = new Map(), cursors = new Set();
    let cursor;
    for (let page = 0; page < 32; page++) {
      const result = await this.request('tools/list', cursor ? { cursor } : {});
      if (!Array.isArray(result.tools) || result.tools.some((tool) => typeof tool.name !== 'string')) {
        throw new Error('PSD2Liveの操作一覧の形式が不正です。');
      }
      for (const tool of result.tools) tools.set(tool.name, tool);
      cursor = result.nextCursor;
      if (!cursor) return [...tools.values()];
      if (cursors.has(cursor)) throw new Error('PSD2Liveの操作一覧のページが繰り返されています。');
      cursors.add(cursor);
    }
    throw new Error('PSD2Liveの操作一覧のページ数が上限を超えました。');
  }

  async callTool(name, args = {}, { includeContent = false } = {}) {
    await this.initialize();
    const result = await this.request('tools/call', { name, arguments: args });
    let value = result.structuredContent;
    if (!value) {
      const item = result.content?.find((entry) => entry.type === 'text');
      try { value = JSON.parse(item?.text || 'null'); } catch { /* 本文はエラーへ含めない。 */ }
    }
    if (result.isError || value?.ok !== true) {
      const code = /^[a-z_]{1,64}$/.test(value?.error?.code || '') ? value.error.code : 'invalid_response';
      const error = new Error(`PSD2Liveの操作 ${name} に失敗しました（${code}）。`);
      error.code = code;
      const field = value?.error?.field;
      if (typeof field === 'string' && /^[a-zA-Z0-9_.[\]-]{1,128}$/.test(field)) {
        error.field = field;
        error.message += ` 項目：${field}`;
      }
      throw error;
    }
    return includeContent ? { data: value.data, content: result.content || [] } : value.data;
  }

  async operationSchema(id) {
    return this.callTool('workspace_get_operation', { request: { id } });
  }

  async operation(id, request, { waitMs } = {}) {
    return this.callTool('workspace_call', { operation: id, request, ...(waitMs === undefined ? {} : { wait_ms: waitMs }) });
  }

  async waitForJob(job, { maxPolls = 20, onProgress } = {}) {
    let current = job;
    for (let poll = 0; current?.terminal === false && poll < maxPolls; poll++) {
      onProgress?.({ status: current.status, progress: current.progress });
      current = await this.callTool('job', { op: 'wait', request: { id: current.id, timeout_ms: 30000 } });
    }
    if (current?.terminal !== true || current.status !== 'completed') {
      const code = /^[a-z_]{1,64}$/.test(current?.error?.code || '') ? current.error.code : 'job_incomplete';
      const error = new Error(`PSD2Liveの処理が完了していません（${code}）。`);
      error.code = code;
      if (Number.isInteger(current?.error?.edit_index)) {
        error.editIndex = current.error.edit_index;
        error.message += ` 編集位置：${error.editIndex}`;
      }
      if (/^[a-z_]{1,64}$/.test(current?.error?.edit_operation || '')) {
        error.editOperation = current.error.edit_operation;
        error.message += ` 操作：${error.editOperation}`;
      }
      throw error;
    }
    return current.result;
  }

  async workspace(request = { scope: 'project' }) {
    return this.callTool('workspace_inspect', { request });
  }

  async workspaceItems(scope) {
    const items = [];
    let state;
    for (let offset = 0; offset < 8192; offset += 64) {
      const page = await this.workspace({ scope, offset, limit: 64 });
      if (state && state !== page.state) throw new Error('一覧取得中にモデルが更新されました。');
      state = page.state;
      if (!Array.isArray(page.items)) throw new Error('PSD2Liveの一覧応答が不正です。');
      items.push(...page.items);
      if (page.items.length < 64 || (Number.isInteger(page.total) && items.length >= page.total)) return { state, items };
    }
    throw new Error('PSD2Liveの一覧件数が上限を超えました。');
  }

  async inspect() {
    await this.initialize();
    const names = new Set((await this.listTools()).map((tool) => tool.name));
    return { connected: true, protocolVersion: this.protocol,
      tools: [...names].sort(), toolCount: names.size,
      workspaceCallAvailable: names.has('workspace_call'), readOnly: true,
      rigGenerated: false, cubism53Verified: false };
  }
}

export async function inspectPsd2Live({ endpoint = process.env.PSD2LIVE_MCP_ENDPOINT,
  token = process.env.PSD2LIVE_MCP_TOKEN, timeoutMs } = {}) {
  return new Psd2LiveClient({ endpoint, token, timeoutMs }).inspect();
}
