import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { Psd2LiveClient } from '../src/psd2liveClient.mjs';

async function server(t, handle) {
  const calls = [];
  const app = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const message = JSON.parse(body);
    calls.push({ message, headers: req.headers });
    handle(message, res, calls.length);
  });
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  t.after(() => { app.closeAllConnections(); app.close(); });
  return { endpoint: `http://127.0.0.1:${app.address().port}/mcp`, calls };
}

function reply(res, message, result) {
  res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'test-session' });
  res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
}

test('initialize, session headers and paginated discovery never call an editing tool', async (t) => {
  const { endpoint, calls } = await server(t, (message, res) => {
    if (message.method === 'initialize') return reply(res, message, { protocolVersion: '2025-03-26' });
    if (message.method === 'notifications/initialized') { res.writeHead(202); return res.end(); }
    reply(res, message, message.params.cursor
      ? { tools: [{ name: 'workspace_call' }, { name: 'workspace_inspect' }] }
      : { tools: [{ name: 'workspace_inspect' }], nextCursor: 'page2' });
  });
  const result = await new Psd2LiveClient({ endpoint, token: 'synthetic-token' }).inspect();
  assert.deepEqual(result.tools, ['workspace_call', 'workspace_inspect']);
  assert.equal(result.workspaceCallAvailable, true);
  assert.equal(result.rigGenerated, false);
  assert.equal(result.cubism53Verified, false);
  assert.equal(result.readOnly, true);
  assert.deepEqual(calls.map((call) => call.message.method),
    ['initialize', 'notifications/initialized', 'tools/list', 'tools/list']);
  assert.equal(calls[1].headers['mcp-session-id'], 'test-session');
  assert.equal(calls[2].headers['mcp-protocol-version'], '2025-03-26');
  assert.equal(calls[0].headers.authorization, 'Bearer synthetic-token');
  assert.ok(!JSON.stringify(result).includes('synthetic-token'));
});

test('SSE discovery accepts fragmented records and ignores notifications without waiting for stream close', async (t) => {
  const { endpoint } = await server(t, (message, res) => {
    if (message.method === 'initialize') return reply(res, message, { protocolVersion: '2025-06-18' });
    if (message.method === 'notifications/initialized') { res.writeHead(202); return res.end(); }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(': keep alive\r\n\r\nevent: message\r\ndata: {"jsonrpc":"2.0","method":"note"}\r\n\r\n');
    const data = JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'workspace_call' }] } });
    res.write(`data: ${data.slice(0, 20)}`);
    setImmediate(() => res.write(`${data.slice(20)}\r\n\r\n`));
  });
  const result = await new Psd2LiveClient({ endpoint, token: 'synthetic', timeoutMs: 2000 }).inspect();
  assert.equal(result.toolCount, 1);
});

test('remote hosts, embedded credentials and invalid tokens are rejected before connecting', () => {
  for (const endpoint of ['https://127.0.0.1/mcp', 'http://example.com/mcp',
    'http://127.0.0.1:pw@evil.example/mcp', 'http://127.0.0.1/mcp?token=secret']) {
    assert.throws(() => new Psd2LiveClient({ endpoint, token: 'synthetic' }));
  }
  assert.throws(() => new Psd2LiveClient({ token: '' }), /PSD2LIVE_MCP_TOKEN/);
  assert.throws(() => new Psd2LiveClient({ token: 'x\r\nInjected: yes' }));
});

test('HTTP error bodies containing secrets are never surfaced', async (t) => {
  const { endpoint } = await server(t, (_message, res) => { res.writeHead(401); res.end('private-secret'); });
  await assert.rejects(new Psd2LiveClient({ endpoint, token: 'synthetic' }).inspect(), (error) => {
    assert.match(error.message, /HTTP 401/);
    assert.ok(!error.message.includes('private-secret'));
    return true;
  });
});

test('redirects do not forward credentials to another endpoint', async (t) => {
  const { endpoint, calls } = await server(t, (_message, res) => {
    res.writeHead(307, { location: '/stolen' }); res.end();
  });
  await assert.rejects(new Psd2LiveClient({ endpoint, token: 'synthetic' }).inspect());
  assert.equal(calls.length, 1);
});

test('request timeout also covers reading a response stream', async (t) => {
  const { endpoint } = await server(t, (_message, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(': waiting\n\n');
  });
  await assert.rejects(new Psd2LiveClient({ endpoint, token: 'synthetic', timeoutMs: 100 }).inspect(), /時間切れ/);
});

test('repeated cursors fail instead of looping forever', async (t) => {
  const { endpoint } = await server(t, (message, res) => {
    if (message.method === 'initialize') return reply(res, message, { protocolVersion: '2025-03-26' });
    if (message.method === 'notifications/initialized') { res.writeHead(202); return res.end(); }
    reply(res, message, { tools: [], nextCursor: 'same' });
  });
  await assert.rejects(new Psd2LiveClient({ endpoint, token: 'synthetic' }).inspect(), /繰り返/);
});

test('mismatched JSON-RPC responses and unrecognized protocols are refused', async (t) => {
  const first = await server(t, (_message, res) => {
    res.end(JSON.stringify({ jsonrpc: '2.0', id: 'wrong', result: {} }));
  });
  await assert.rejects(new Psd2LiveClient({ endpoint: first.endpoint, token: 'synthetic' }).inspect(), /応答ID/);
  const second = await server(t, (message, res) => reply(res, message, { protocolVersion: 'future' }));
  await assert.rejects(new Psd2LiveClient({ endpoint: second.endpoint, token: 'synthetic' }).inspect(), /通信規格/);
});

test('editing jobs preserve operation options, wait for completion and retain image content', async (t) => {
  const { endpoint, calls } = await server(t, (message, res) => {
    if (message.method === 'initialize') return reply(res, message, { protocolVersion: '2025-03-26' });
    if (message.method === 'notifications/initialized') { res.writeHead(202); return res.end(); }
    const args = message.params;
    const data = args.name === 'job' ? { id: 'j1', terminal: true, status: 'completed', result: { changed: true } }
      : args.arguments.operation === 'view_render_model' ? { renderedWidth: 1 }
        : { id: 'j1', terminal: false, status: 'running' };
    reply(res, message, { structuredContent: { ok: true, data }, content: [{ type: 'image', mimeType: 'image/png', data: 'synthetic' }] });
  });
  const client = new Psd2LiveClient({ endpoint, token: 'synthetic' });
  const job = await client.operation('rig_generate', { state: 's1' }, { waitMs: 30000 });
  assert.deepEqual(await client.waitForJob(job), { changed: true });
  const image = await client.callTool('workspace_call', { operation: 'view_render_model', request: {} }, { includeContent: true });
  assert.equal(image.content[0].data, 'synthetic');
  assert.equal(calls[2].message.params.arguments.wait_ms, 30000);
  assert.equal(Object.hasOwn(calls[4].message.params.arguments, 'wait_ms'), false);
});

test('failed asynchronous jobs expose safe identifiers without raw engine messages', async () => {
  const client = new Psd2LiveClient({ token: 'synthetic' });
  await assert.rejects(client.waitForJob({ terminal: true, status: 'failed', error: {
    code: 'invalid_edit', message: 'private-secret', edit_index: 0, edit_operation: 'keyform_apply' } }), (error) => {
    assert.equal(error.code, 'invalid_edit');
    assert.equal(error.editOperation, 'keyform_apply');
    assert.ok(!error.message.includes('private-secret'));
    return true;
  });
});

test('workspace pagination reads beyond 64 objects and rejects a changing model', async () => {
  const client = new Psd2LiveClient({ token: 'synthetic' });
  client.workspace = async ({ offset }) => ({ state: 's1', total: 70,
    items: Array.from({ length: offset === 0 ? 64 : 6 }, (_, i) => ({ id: offset + i })) });
  assert.equal((await client.workspaceItems('objects')).items.length, 70);
  const stable = client.workspace;
  client.workspace = async (request) => ({ ...await stable(request), state: request.offset ? 's2' : 's1' });
  await assert.rejects(client.workspaceItems('objects'), /更新/);
});
