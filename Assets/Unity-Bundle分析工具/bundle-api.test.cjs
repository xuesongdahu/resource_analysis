'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { createBundleAPI } = require('./bundle-api.cjs');

function sampleBundle({ flags = 0x40, revision = '2021.3.16f1' } = {}) {
  const prefix = Buffer.concat([
    Buffer.from('UnityFS\0'), Buffer.from([0, 0, 0, 7]),
    Buffer.from('5.x.x\0'), Buffer.from(`${revision}\0`),
  ]);
  const metadata = Buffer.alloc(20);
  metadata.writeBigUInt64BE(BigInt(prefix.length + 20 + 32));
  metadata.writeUInt32BE(24, 8);
  metadata.writeUInt32BE(24, 12);
  metadata.writeUInt32BE(flags, 16);
  return Buffer.concat([prefix, metadata, Buffer.alloc(32)]);
}

function report() {
  return { schemaVersion: 1, name: 'ignored', source: 'private path', types: [], resources: [], warnings: [] };
}

async function service(t, options = {}) {
  const handle = createBundleAPI({ rootDir: __dirname, ...options });
  const server = http.createServer(async (request, response) => {
    try {
      if (!(await handle(request, response))) { response.writeHead(404); response.end('static'); }
    } catch (error) { response.writeHead(500); response.end(String(error)); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  async function call(url = '/api/status', { method = 'GET', headers = {}, body, chunked = false } = {}) {
    return new Promise((resolve, reject) => {
      const requestHeaders = { ...headers };
      if (body !== undefined && !chunked && requestHeaders['Content-Length'] === undefined) requestHeaders['Content-Length'] = Buffer.byteLength(body);
      const request = http.request({ host: '127.0.0.1', port, path: url, method, headers: requestHeaders }, response => {
        const chunks = [];
        response.on('data', chunk => chunks.push(chunk));
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let data;
          try { data = JSON.parse(text); } catch { data = text; }
          resolve({ status: response.statusCode, headers: response.headers, data });
        });
      });
      request.on('error', reject);
      if (body !== undefined) request.write(body);
      request.end();
    });
  }
  const upload = (body = sampleBundle(), options = {}) => call('/api/analyze?name=sample.bundle', {
    method: 'POST', body, ...options,
    headers: { 'Content-Type': 'application/octet-stream', 'X-Bundle-Analyzer': '1', ...options.headers },
  });
  return { handle, server, call, upload, port, origin };
}

// Opt-in smoke test: runs the actual cached Python parser, without an external Bundle.
if (process.env.BUNDLE_API_REAL_PYTHON === '1') {
  test('real Python runner parses an ordinary synthetic UnityFS archive', async t => {
    const prefix = Buffer.concat([Buffer.from('UnityFS\0'), Buffer.from([0, 0, 0, 7]), Buffer.from('5.x.x\0'), Buffer.from('2021.3.16f1\0')]);
    const headerLength = prefix.length + 20;
    const alignedLength = (headerLength + 15) & ~15;
    const metadata = Buffer.alloc(24); // hash, zero block count, zero directory count
    const header = Buffer.alloc(20);
    header.writeBigUInt64BE(BigInt(alignedLength + metadata.length));
    header.writeUInt32BE(metadata.length, 8);
    header.writeUInt32BE(metadata.length, 12);
    header.writeUInt32BE(0x40, 16);
    const body = Buffer.concat([prefix, header, Buffer.alloc(alignedLength - headerLength), metadata]);
    const app = await service(t);
    const response = await app.upload(body);
    assert.equal(response.status, 200, JSON.stringify(response.data));
    assert.equal(response.data.schemaVersion, 1);
    assert.equal(response.data.unityVersion, '2021.3.16f1');
    assert.equal(response.data.objectCount, 0);
    assert.equal(response.data.overheadBytes, 0);
    assert.deepEqual(response.data.resources, []);
  });
}

async function absent(filename) {
  await assert.rejects(fs.stat(filename), { code: 'ENOENT' });
}

test('non-API requests are left to the static server', async t => {
  const app = await service(t);
  const response = await app.call('/index.html');
  assert.equal(response.status, 404);
  assert.equal(response.data, 'static');
  assert.equal(await app.handle({ url: '/assets/bundle' }, {}), false);
});

test('status allows ordinary local GET and publishes safe headers', async t => {
  const app = await service(t, { maxBytes: 1024 });
  const response = await app.call();
  assert.equal(response.status, 200);
  assert.equal(response.data.available, true);
  assert.equal(response.data.service, 'unity-bundle-analyzer');
  assert.equal(response.data.startupProtocol, 2);
  assert.match(response.data.instanceKey, /^[0-9a-f]{64}$/);
  assert.equal(JSON.stringify(response.data).includes(__dirname), false);
  assert.equal(response.data.maxBytes, 1024);
  assert.equal(response.data.busy, false);
  assert.match(response.headers['content-type'], /application\/json/);
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.match(response.headers['content-security-policy'], /default-src 'none'/);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.equal(response.headers['access-control-allow-origin'], undefined);
  assert.equal((await app.call('/api/status', { headers: { Origin: app.origin } })).status, 200);
});

test('rejects foreign hosts, origins, ports and missing POST markers', async t => {
  const app = await service(t);
  for (const host of ['evil.example', 'localhost.evil.example', '127.0.0.2', 'user@localhost', '[::1]']) {
    assert.equal((await app.call('/api/status', { headers: { Host: host } })).status, 403);
  }
  for (const origin of ['https://evil.example', 'null', 'http://localhost:1', `${app.origin}/`, `${app.origin}.evil.example`]) {
    assert.equal((await app.call('/api/status', { headers: { Origin: origin } })).status, 403);
  }
  assert.equal((await app.upload(sampleBundle(), { headers: { 'X-Bundle-Analyzer': '' } })).status, 403);
  assert.equal((await app.upload(sampleBundle(), { headers: { Origin: app.origin, 'X-Bundle-Analyzer': '' } })).status, 403);
  assert.equal((await app.upload(sampleBundle(), { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
});

test('rejects wrong content types, API paths and methods', async t => {
  const app = await service(t);
  assert.equal((await app.upload(sampleBundle(), { headers: { 'Content-Type': 'multipart/form-data' } })).status, 415);
  assert.equal((await app.call('/api/unknown')).status, 404);
  assert.equal((await app.call('/api/analyze')).status, 405);
});

test('rejects empty, oversized declared and chunked bodies without running Python', async t => {
  let called = false;
  const app = await service(t, { maxBytes: 128, runner: async () => { called = true; return report(); } });
  assert.equal((await app.upload(Buffer.alloc(0))).status, 400);
  assert.equal((await app.upload(Buffer.alloc(129))).status, 413);
  assert.equal((await app.upload(Buffer.alloc(129), { chunked: true })).status, 413);
  assert.equal((await app.upload(Buffer.alloc(0), { chunked: true })).status, 400);
  assert.equal(called, false);
  assert.equal((await app.call()).data.busy, false);
});

test('rejects non-UnityFS, truncated headers, unsupported flags and incorrect sizes', async t => {
  let called = false;
  const app = await service(t, { runner: async () => { called = true; return report(); } });
  for (const body of [Buffer.from('hello'), Buffer.from('UnityFS\0'), sampleBundle({ flags: 0x400 }), sampleBundle({ flags: 0x200, revision: '2019.4.0f1' }), sampleBundle({ flags: 0x45 }), sampleBundle().subarray(0, 40)]) {
    const response = await app.upload(body);
    assert.equal(response.status, 422);
    assert.equal(typeof response.data.error, 'string');
  }
  assert.equal(called, false);
});

test('uses a fixed isolated file path, treats upload name only as data and cleans success', async t => {
  let workDir;
  const name = '../../私人目录/" & evil.bundle';
  const app = await service(t, { runner: async job => {
    workDir = job.workDir;
    assert.equal(path.basename(job.inputPath), 'bundle.bin');
    assert.equal(path.dirname(job.inputPath), workDir);
    assert.equal(job.name, name);
    assert.deepEqual(await fs.readFile(job.inputPath), sampleBundle());
    assert.equal(job.signal.aborted, false);
    await fs.writeFile(job.outputPath, JSON.stringify(report()));
  } });
  const response = await app.call(`/api/analyze?name=${encodeURIComponent(name)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Bundle-Analyzer': '1' }, body: sampleBundle(),
  });
  assert.equal(response.status, 200);
  assert.equal(response.data.name, name);
  assert.equal(response.data.source, name);
  await absent(workDir);
});

test('busy is exclusive and returns 409 while preserving the active job', async t => {
  let release;
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  let calls = 0;
  const app = await service(t, { runner: async () => { calls++; entered(); await held; return report(); } });
  const active = app.upload();
  await started;
  assert.equal((await app.call()).data.busy, true);
  assert.equal((await app.upload()).status, 409);
  release();
  assert.equal((await active).status, 200);
  assert.equal((await app.call()).data.busy, false);
  assert.equal(calls, 1);
});

test('runner failures are sanitized, cleaned and release busy state', async t => {
  let workDir;
  let fail = true;
  const app = await service(t, { runner: async job => {
    workDir = job.workDir;
    if (fail) throw new Error('C:\\private\\secret.py token=SECRET');
    return report();
  } });
  const response = await app.upload();
  assert.equal(response.status, 500);
  assert.equal(typeof response.data.error, 'string');
  assert.doesNotMatch(JSON.stringify(response.data), /private|SECRET|secret\.py/);
  await absent(workDir);
  assert.equal((await app.call()).data.busy, false);
  fail = false;
  assert.equal((await app.upload()).status, 200);
});

test('invalid runner output is rejected and its temporary directory is removed', async t => {
  let workDir;
  const app = await service(t, { runner: async job => { workDir = job.workDir; return { schemaVersion: 2 }; } });
  assert.equal((await app.upload()).status, 500);
  await absent(workDir);
});

test('client disconnect aborts the runner and cleanup waits for it to settle', async t => {
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  let finished;
  const exited = new Promise(resolve => { finished = resolve; });
  let workDir;
  let observedAbort = false;
  const app = await service(t, { runner: async job => {
    workDir = job.workDir;
    entered();
    await new Promise(resolve => job.signal.addEventListener('abort', resolve, { once: true }));
    observedAbort = true;
    assert.equal((await fs.stat(job.inputPath)).isFile(), true);
    await delay(30); // Simulate a process taking time to exit after cancellation.
    assert.equal((await fs.stat(job.inputPath)).isFile(), true);
    finished();
    return report();
  } });
  const request = http.request({ host: '127.0.0.1', port: app.port, path: '/api/analyze', method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Bundle-Analyzer': '1' } });
  request.on('error', () => {});
  request.end(sampleBundle());
  await started;
  request.destroy();
  await exited;
  for (let attempt = 0; attempt < 100 && (await app.call()).data.busy; attempt++) await delay(10);
  assert.equal(observedAbort, true);
  assert.equal((await app.call()).data.busy, false);
  await absent(workDir);
});
