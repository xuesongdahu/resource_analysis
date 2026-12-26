'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const { setTimeout: delay } = require('node:timers/promises');
const { createLifecycle } = require('./session-lifecycle.cjs');
const { createBundleAPI } = require('./bundle-api.cjs');

// Production timers are injected, not shortened globally. Network waits use generous
// deadlines; assertions of continued activity span more than the idle/grace period.
const TIMINGS = { closeGraceMs: 200, startupIdleMs: 300, heartbeatMs: 100, pollMs: 100 };
const DEADLINE_MS = 3000;
const TEST_OPTIONS = { timeout: 10000 };

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function within(promise, message, ms = DEADLINE_MS) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); }),
    ]);
  } finally { clearTimeout(timer); }
}

async function until(predicate, message, ms = DEADLINE_MS) {
  const deadline = performance.now() + ms;
  do {
    if (await predicate()) return;
    await delay(10);
  } while (performance.now() < deadline);
  assert.fail(message);
}

async function missing(filename) {
  await assert.rejects(fs.stat(filename), { code: 'ENOENT' });
}

// Synthetic header for the injected runner only. No user Bundle, Python process,
// external dependency, sibling tool, fixed port, or shared test fixture is used.
function sampleBundle() {
  const prefix = Buffer.concat([
    Buffer.from('UnityFS\0'), Buffer.from([0, 0, 0, 7]),
    Buffer.from('5.x.x\0'), Buffer.from('2021.3.16f1\0'),
  ]);
  const header = Buffer.alloc(20);
  header.writeBigUInt64BE(BigInt(prefix.length + header.length + 32));
  header.writeUInt32BE(24, 8);
  header.writeUInt32BE(24, 12);
  header.writeUInt32BE(0x40, 16);
  return Buffer.concat([prefix, header, Buffer.alloc(32)]);
}

function heldRunner() {
  const entered = deferred();
  const release = deferred();
  return {
    entered: entered.promise,
    release: () => release.resolve(),
    runner: async job => {
      entered.resolve(job);
      let abort;
      try {
        await new Promise((resolve, reject) => {
          abort = () => reject(job.signal.reason);
          job.signal.addEventListener('abort', abort, { once: true });
          release.promise.then(resolve, reject);
          if (job.signal.aborted) abort();
        });
        return { schemaVersion: 1, resources: [], types: [] };
      } finally { job.signal.removeEventListener('abort', abort); }
    },
  };
}

async function service(t, { timings = {}, runner, busy } = {}) {
  const sockets = new Set();
  const requests = new Set();
  const errors = [];
  const stops = [];
  const stopped = deferred();
  const closed = deferred();
  let lifecycle;
  let listened = false;
  const api = createBundleAPI({ rootDir: __dirname, runner, lifecycleStatus: () => lifecycle.status() });
  const isBusy = busy || api.isBusy;
  const server = http.createServer(async (request, response) => {
    try {
      if (lifecycle.handle(request, response)) return;
      if (await api(request, response)) return;
      response.writeHead(404);
      response.end('Not found');
    } catch (error) {
      errors.push(error);
      response.destroy(error);
    }
  });
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  server.once('close', () => { lifecycle.dispose(); closed.resolve(); });
  lifecycle = createLifecycle({
    ...TIMINGS, ...timings, isBusy,
    onStop: reason => {
      stops.push({ reason, busy: isBusy(), pages: lifecycle.status().pages });
      // Mirrors server.cjs: wait for analysis cleanup before closing the listener.
      server.close();
      server.closeIdleConnections();
      stopped.resolve(reason);
    },
  });
  t.after(async () => {
    lifecycle.dispose();
    api.cancelActive();
    for (const request of requests) request.destroy();
    if (server.listening) server.close();
    server.closeAllConnections();
    for (const socket of sockets) socket.destroy();
    if (listened) await within(closed.promise, '测试 HTTP listener 未关闭');
    await until(() => !api.isBusy(), '测试结束后分析仍占用临时文件');
    assert.deepEqual(errors, [], 'HTTP 路由不应抛出未处理异常');
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      listened = true;
      resolve();
    });
  });
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;

  function track(request) {
    requests.add(request);
    request.once('close', () => requests.delete(request));
    return request;
  }

  function call(url = '/api/status', { method = 'GET', headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
      const requestHeaders = { ...headers };
      if (body !== undefined) requestHeaders['Content-Length'] = Buffer.byteLength(body);
      const request = track(http.request({
        host: '127.0.0.1', port, path: url, method, headers: requestHeaders, agent: false,
      }, response => {
        const chunks = [];
        response.on('error', reject);
        response.on('data', chunk => chunks.push(chunk));
        response.once('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let data;
          try { data = JSON.parse(text); } catch { data = text; }
          resolve({ status: response.statusCode, headers: response.headers, data });
        });
      }));
      request.setTimeout(DEADLINE_MS, () => request.destroy(new Error(`HTTP 请求超时：${url}`)));
      request.once('error', reject);
      request.end(body);
    });
  }

  async function openPage(headers = {}) {
    const ready = deferred();
    const page = { token: null, events: [], heartbeats: 0, ended: false, closed: false };
    const request = track(http.request({
      host: '127.0.0.1', port, path: '/api/session', agent: false,
      headers: { Accept: 'text/event-stream', Origin: origin, ...headers },
    }, response => {
      page.response = response;
      response.once('end', () => { page.ended = true; });
      response.once('close', () => { page.closed = true; });
      response.on('error', error => ready.reject(error));
      if (response.statusCode !== 200) {
        response.resume();
        ready.reject(new Error(`页面连接返回 ${response.statusCode}`));
        return;
      }
      let buffer = '';
      response.setEncoding('utf8');
      response.on('data', chunk => {
        buffer += chunk;
        let end;
        while ((end = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (frame.startsWith(':')) { page.heartbeats += 1; continue; }
          const type = /^event: (.+)$/m.exec(frame)?.[1];
          const data = /^data: (.+)$/m.exec(frame)?.[1];
          if (!type || !data) continue;
          try {
            const event = { type, data: JSON.parse(data) };
            page.events.push(event);
            if (type === 'session') {
              page.token = event.data.token;
              ready.resolve(page);
            }
          } catch (error) { ready.reject(error); }
        }
      });
    }));
    request.on('error', error => ready.reject(error));
    page.disconnect = () => { page.response?.destroy(); request.destroy(); };
    request.end();
    const result = await within(ready.promise, '未收到 SSE session 事件');
    assert.match(result.token, /^[0-9a-f]{48}$/);
    assert.equal(result.events[0].data.closeGraceMs, lifecycle.status().closeGraceMs);
    assert.match(result.response.headers['content-type'], /^text\/event-stream/);
    return result;
  }

  const exit = (token, headers = {}) => call(`/api/session/exit?token=${encodeURIComponent(token)}`, {
    method: 'POST', headers: { 'X-Bundle-Analyzer': '1', Origin: origin, ...headers },
  });
  const upload = () => call('/api/analyze?name=lifecycle-test.bundle', {
    method: 'POST', body: sampleBundle(),
    headers: { 'Content-Type': 'application/octet-stream', 'X-Bundle-Analyzer': '1' },
  });
  lifecycle.start();
  return { lifecycle, api, server, port, origin, call, openPage, exit, upload, stops,
    stopped: stopped.promise, closed: closed.promise };
}

async function releasedPort(t, port) {
  const server = http.createServer((request, response) => response.end('rebound'));
  t.after(async () => {
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  assert.equal(server.address().port, port, '原 listener 关闭后应能立即绑定同一端口');
}

test('最后一个页面断连后经过宽限期停机，真实端口可以重新绑定', TEST_OPTIONS, async t => {
  const app = await service(t);
  const page = await app.openPage();
  page.disconnect();
  await until(() => app.lifecycle.status().pages === 0, '断连页面未从会话移除');
  assert.equal(app.stops.length, 0, '最后断连不应同步停机，必须保留刷新宽限期');
  assert.equal(app.server.listening, true);
  assert.equal(await within(app.stopped, '最后页面关闭后未停机'), '所有工具页面已关闭');
  await within(app.closed, '最后页面关闭后 listener 未关闭');
  assert.equal(app.stops.length, 1);
  assert.equal(app.lifecycle.status().closing, true);
  await releasedPort(t, app.port);
});

test('刷新短暂断连后重连会取消原来的退出倒计时', TEST_OPTIONS, async t => {
  const app = await service(t, { timings: { closeGraceMs: 300 } });
  const first = await app.openPage();
  first.disconnect();
  await until(() => app.lifecycle.status().pages === 0, '刷新旧连接未关闭');
  const refreshed = await app.openPage();
  assert.notEqual(refreshed.token, first.token);
  await delay(380);
  assert.equal(app.stops.length, 0, '重新打开页面应取消旧断连的退出倒计时');
  assert.equal(app.lifecycle.status().pages, 1);
  assert.equal(refreshed.closed, false);
  refreshed.disconnect();
  await within(app.closed, '重连页面最终关闭后未退出');
  assert.equal(app.stops.length, 1);
});

test('多个页面中关闭一个不会退出，也不会影响剩余页面', TEST_OPTIONS, async t => {
  const app = await service(t);
  const first = await app.openPage();
  const second = await app.openPage();
  assert.notEqual(first.token, second.token);
  first.disconnect();
  await until(() => app.lifecycle.status().pages === 1, '关闭一个页面后会话数不正确');
  await delay(380);
  assert.equal(app.stops.length, 0);
  assert.equal(second.closed, false);
  assert.ok(second.heartbeats >= 2, '剩余页面仍应收到心跳');
  second.disconnect();
  await within(app.closed, '剩余页面关闭后未退出');
});

test('显式退出只关闭 token 所属页面，最后退出会释放真实端口', TEST_OPTIONS, async t => {
  const app = await service(t);
  const first = await app.openPage();
  const second = await app.openPage();
  const response = await app.exit(first.token);
  assert.equal(response.status, 200);
  assert.deepEqual(response.data, { remainingPages: 1, waitingForAnalysis: false });
  await until(() => first.ended, '退出页面未结束 SSE');
  assert.equal(first.events.filter(event => event.type === 'detached').length, 1);
  assert.equal(app.lifecycle.status().pages, 1);
  await delay(380);
  assert.equal(second.closed, false);
  assert.equal(second.events.some(event => event.type === 'detached'), false);
  assert.equal(app.stops.length, 0);
  assert.equal((await app.exit(first.token)).status, 404, '旧 token 不能退出剩余页面');
  assert.equal(app.lifecycle.status().pages, 1);
  const last = await app.exit(second.token);
  assert.equal(last.status, 200, '退出响应应先发送完整，再关闭 listener');
  assert.deepEqual(last.data, { remainingPages: 0, waitingForAnalysis: false });
  assert.equal(await within(app.stopped, '最后显式退出未触发停机'), '最后一个页面已退出工具');
  await within(app.closed, '最后显式退出后 listener 未关闭');
  await until(() => second.ended, '最后退出页面未收到完整 SSE 结束事件');
  assert.equal(second.events.filter(event => event.type === 'detached').length, 1);
  assert.equal(app.stops.length, 1);
  await releasedPort(t, app.port);
});

test('启动后一直未打开页面会自动退出', TEST_OPTIONS, async t => {
  const app = await service(t);
  assert.equal(app.lifecycle.status().pages, 0);
  assert.equal(await within(app.stopped, '无页面启动后未自动退出'), '启动后未打开工具页面');
  await within(app.closed, '启动空闲退出未关闭 listener');
  assert.equal(app.stops.length, 1);
});

test('只读 status 请求不能延长启动空闲或最后断连倒计时', TEST_OPTIONS, async t => {
  for (const scenario of ['启动空闲', '最后页面断连']) {
    await t.test(scenario, async t => {
      const app = await service(t);
      if (scenario === '最后页面断连') {
        const page = await app.openPage();
        page.disconnect();
        await until(() => app.lifecycle.status().pages === 0, 'status 测试页面未断连');
      }
      let reads = 0;
      const deadline = performance.now() + DEADLINE_MS;
      while (!app.stops.length && performance.now() < deadline) {
        try {
          const response = await app.call();
          assert.equal(response.status, 200);
          assert.equal(response.data.lifecycle.pages, 0);
          assert.equal(response.data.lifecycle.enabled, true);
          reads += 1;
        } catch (error) {
          if (!app.stops.length || !['ECONNREFUSED', 'ECONNRESET'].includes(error.code)) throw error;
        }
        await delay(20);
      }
      assert.ok(reads >= 2, '应在退出前多次读取真实 status 接口');
      assert.equal(app.stops.length, 1, '持续轮询 status 也必须按时退出');
      await within(app.closed, 'status 轮询期间 listener 未退出');
    });
  }
});

test('分析忙时最后断连会等待，分析成功且临时目录清理后才停机', TEST_OPTIONS, async t => {
  const held = heldRunner();
  const app = await service(t, { runner: held.runner });
  const page = await app.openPage();
  const responsePromise = app.upload();
  const job = await within(held.entered, '分析 runner 未启动');
  assert.equal(app.api.isBusy(), true);
  await fs.stat(job.inputPath);
  page.disconnect();
  await until(() => app.lifecycle.status().pages === 0, '分析中关闭的页面未移除');
  await delay(380); // Cross the close deadline and at least one busy poll.
  assert.equal(app.stops.length, 0, '分析未结束时不能关闭服务');
  assert.equal(job.signal.aborted, false, '页面关闭不能取消仍在完成的分析');
  await fs.stat(job.workDir);
  held.release();
  const response = await within(responsePromise, '释放 runner 后分析请求未完成');
  assert.equal(response.status, 200);
  await missing(job.workDir);
  await within(app.closed, '分析完成后未自动停机');
  assert.equal(app.api.isBusy(), false);
  assert.deepEqual(app.stops.map(stop => stop.busy), [false]);
});

test('显式退出最后页面在分析忙时返回等待状态，完成后退出', TEST_OPTIONS, async t => {
  const held = heldRunner();
  const app = await service(t, { runner: held.runner });
  const page = await app.openPage();
  const responsePromise = app.upload();
  const job = await within(held.entered, '分析 runner 未启动');
  const response = await app.exit(page.token);
  assert.equal(response.status, 200);
  assert.deepEqual(response.data, { remainingPages: 0, waitingForAnalysis: true });
  await until(() => page.ended, '显式退出未断开当前 SSE');
  await delay(220);
  assert.equal(app.stops.length, 0);
  held.release();
  assert.equal((await within(responsePromise, '分析未完成')).status, 200);
  await within(app.closed, '显式退出等待的分析完成后未停机');
  await missing(job.workDir);
  assert.equal(app.stops[0].reason, '最后一个页面已退出工具');
});

test('同源、Host、跨站标识、POST 标识与错误 token 保护不会关闭正常页面', TEST_OPTIONS, async t => {
  const app = await service(t);
  const page = await app.openPage();
  const url = `/api/session/exit?token=${page.token}`;
  const allowed = { Origin: app.origin, 'X-Bundle-Analyzer': '1' };
  const cases = [
    { url: '/api/session', headers: { Accept: 'text/event-stream', Host: 'evil.example' }, status: 403 },
    { url: '/api/session', headers: { Accept: 'text/event-stream', Host: 'localhost.evil.example' }, status: 403 },
    { url: '/api/session', headers: { Accept: 'text/event-stream', Host: '127.0.0.2' }, status: 403 },
    { url: '/api/session', headers: { Accept: 'text/event-stream', Origin: 'http://localhost:1' }, status: 403 },
    { url: '/api/session', headers: { Accept: 'text/event-stream', Origin: `http://127.0.0.1:${app.port === 65535 ? 1 : app.port + 1}` }, status: 403 },
    { url: '/api/session', headers: { Accept: 'text/event-stream', Origin: 'null' }, status: 403 },
    { url: '/api/session', headers: { Accept: 'text/event-stream', Origin: `${app.origin}/` }, status: 403 },
    { url: '/api/session', headers: { Accept: 'text/event-stream', 'Sec-Fetch-Site': 'cross-site' }, status: 403 },
    { url: '/api/session', headers: { Accept: 'application/json' }, status: 406 },
    { url: '/api/session', method: 'POST', headers: allowed, status: 405 },
    { url, method: 'POST', headers: {}, status: 403 },
    { url, method: 'POST', headers: { Origin: app.origin }, status: 403 },
    { url, method: 'POST', headers: { ...allowed, 'X-Bundle-Analyzer': '0' }, status: 403 },
    { url, method: 'POST', headers: { ...allowed, Origin: 'https://evil.example' }, status: 403 },
    { url, method: 'POST', headers: { ...allowed, Host: 'attacker.example' }, status: 403 },
    { url, method: 'POST', headers: { ...allowed, 'Sec-Fetch-Site': 'same-site' }, status: 403 },
    { url, method: 'GET', headers: allowed, status: 405 },
    { url: '/api/session/exit', method: 'POST', headers: allowed, status: 400 },
    { url: '/api/session/exit?token=bad', method: 'POST', headers: allowed, status: 400 },
    { url: `/api/session/exit?token=${'G'.repeat(48)}`, method: 'POST', headers: allowed, status: 400 },
    { url: `/api/session/exit?token=${page.token.slice(0, 47)}`, method: 'POST', headers: allowed, status: 400 },
    { url: `/api/session/exit?token=${page.token.slice(0, -1)}${page.token.endsWith('0') ? '1' : '0'}`, method: 'POST', headers: allowed, status: 404 },
  ];
  for (const entry of cases) {
    const response = await app.call(entry.url, entry);
    assert.equal(response.status, entry.status, `${entry.method || 'GET'} ${entry.url} ${JSON.stringify(entry.headers)}`);
    assert.equal(typeof response.data.error, 'string');
    assert.equal(response.headers['access-control-allow-origin'], undefined);
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.equal(app.lifecycle.status().pages, 1, '被拒绝的请求不能添加或移除会话');
    assert.equal(page.closed, false);
    assert.equal(app.stops.length, 0);
  }
  assert.equal((await app.exit(page.token)).status, 200, '合法 token 与同源 POST 应仍可退出');
  await within(app.closed, '合法退出后 listener 未关闭');
});

test('心跳持续送达，正常页面超过空闲和宽限期仍保持连接', TEST_OPTIONS, async t => {
  const app = await service(t);
  const page = await app.openPage();
  await until(() => page.heartbeats >= 4, '正常 SSE 页面未持续收到四次心跳');
  assert.equal(page.closed, false);
  assert.equal(page.ended, false);
  assert.equal(app.lifecycle.status().pages, 1);
  assert.equal(app.stops.length, 0);
  assert.equal((await app.call()).data.lifecycle.pages, 1);
  page.disconnect();
  await within(app.closed, '心跳页面关闭后未退出');
});

test('dispose 结束已有 SSE 且阻止之后的空闲退出回调', TEST_OPTIONS, async t => {
  const app = await service(t);
  const page = await app.openPage();
  app.lifecycle.dispose();
  app.lifecycle.dispose();
  await until(() => page.ended, 'dispose 未结束页面 SSE');
  assert.equal(app.lifecycle.status().pages, 0);
  const heartbeats = page.heartbeats;
  app.lifecycle.start();
  app.lifecycle.stop();
  await delay(380);
  assert.equal(page.heartbeats, heartbeats);
  assert.equal(app.stops.length, 0, 'dispose 后 start/stop 不应重新创建退出任务');
  assert.equal(app.server.listening, true, 'dispose 仅清理生命周期，不代替外部关闭 listener');
  assert.equal((await app.call('/api/session', { headers: { Accept: 'text/event-stream' } })).status, 503);
});

test('dispose 确实清除启动 timeout 与 heartbeat interval，start/dispose 可重复调用', TEST_OPTIONS, t => {
  const realTimeout = global.setTimeout;
  const realInterval = global.setInterval;
  const realClearTimeout = global.clearTimeout;
  const realClearInterval = global.clearInterval;
  const createdTimeouts = [];
  const createdIntervals = [];
  const clearedTimeouts = [];
  const clearedIntervals = [];
  let stops = 0;
  const lifecycle = createLifecycle({ ...TIMINGS, isBusy: () => false, onStop: () => { stops += 1; } });
  const mocks = [
    t.mock.method(global, 'setTimeout', (...args) => {
      const handle = realTimeout(...args); createdTimeouts.push(handle); return handle;
    }),
    t.mock.method(global, 'setInterval', (...args) => {
      const handle = realInterval(...args); createdIntervals.push(handle); return handle;
    }),
    t.mock.method(global, 'clearTimeout', handle => { clearedTimeouts.push(handle); realClearTimeout(handle); }),
    t.mock.method(global, 'clearInterval', handle => { clearedIntervals.push(handle); realClearInterval(handle); }),
  ];
  try {
    lifecycle.start();
    lifecycle.start();
    assert.equal(createdTimeouts.length, 1);
    assert.equal(createdIntervals.length, 1);
    assert.equal(createdIntervals[0].hasRef(), false, '心跳本身不应阻止进程退出');
    lifecycle.dispose();
    lifecycle.dispose();
    lifecycle.start();
    assert.ok(clearedTimeouts.includes(createdTimeouts[0]), 'dispose 必须 clearTimeout 启动倒计时');
    assert.ok(clearedIntervals.includes(createdIntervals[0]), 'dispose 必须 clearInterval 心跳');
    assert.equal(createdTimeouts.length, 1);
    assert.equal(createdIntervals.length, 1);
    assert.equal(stops, 0);
  } finally {
    lifecycle.dispose();
    for (const mock of mocks) mock.mock.restore();
    for (const handle of createdTimeouts) realClearTimeout(handle);
    for (const handle of createdIntervals) realClearInterval(handle);
  }
});

test('cancelActive 将 AbortSignal 传给 runner，清理临时目录后结束忙状态并允许停机', TEST_OPTIONS, async t => {
  const held = heldRunner();
  const app = await service(t, { runner: held.runner });
  assert.doesNotThrow(() => app.api.cancelActive(), '没有活跃分析时取消应安全');
  const page = await app.openPage();
  const responsePromise = app.upload();
  const job = await within(held.entered, '取消测试 runner 未启动');
  assert.equal(job.signal instanceof AbortSignal, true);
  assert.equal(job.signal.aborted, false);
  await fs.stat(job.inputPath);
  app.api.cancelActive();
  app.api.cancelActive();
  app.lifecycle.stop('测试关闭服务窗口');
  assert.equal(job.signal.aborted, true);
  assert.equal(job.signal.reason.status, 499);
  const response = await within(responsePromise, '取消分析后 HTTP 响应未结束');
  assert.equal(response.status, 499);
  assert.match(response.data.error, /取消/);
  await missing(job.workDir);
  await within(app.closed, '分析取消并清理后未停机');
  await until(() => page.ended, '服务退出未结束页面 SSE');
  assert.equal(app.api.isBusy(), false);
  assert.equal(page.events.filter(event => event.type === 'detached').length, 1);
  assert.deepEqual(app.stops, [{ reason: '测试关闭服务窗口', busy: false, pages: 0 }]);
  assert.doesNotThrow(() => app.api.cancelActive());
});

// These requests model fetch(..., { keepalive: true }) after pagehide. HTTP has
// no keepalive-fetch flag: the important observable behavior is the independent
// POST and its ordering relative to the page's SSE disconnection.
function leavePage(app, token, headers = {}) {
  return app.call(`/api/session/leave?token=${encodeURIComponent(token)}`, {
    method: 'POST', headers: { 'X-Bundle-Analyzer': '1', Origin: app.origin, ...headers },
  });
}

test('/leave 保留刷新宽限期，无论通知先到还是 SSE 先断开，重连都取消退出', TEST_OPTIONS, async t => {
  for (const disconnectFirst of [false, true]) {
    await t.test(disconnectFirst ? '先关闭 SSE 再发送离页通知' : '离页通知先到达仍存活的 SSE', async t => {
      const app = await service(t, { timings: { closeGraceMs: 300 } });
      const first = await app.openPage();
      if (disconnectFirst) {
        first.disconnect();
        await until(() => app.lifecycle.status().pages === 0, '旧 SSE 断连未登记');
      }
      const response = await leavePage(app, first.token);
      assert.equal(response.status, 200);
      assert.deepEqual(response.data, { remainingPages: 0, waitingForAnalysis: false });
      if (!disconnectFirst) {
        await until(() => first.ended, '有效离页通知未结束自己所属的 SSE');
        assert.equal(first.events.filter(event => event.type === 'detached').length, 1);
      }
      await delay(80);
      assert.equal(app.stops.length, 0, '/leave 应等待宽限期，而不是按 /exit 立即退出');
      assert.equal(app.server.listening, true);
      const refreshed = await app.openPage();
      assert.notEqual(refreshed.token, first.token);
      const repeated = await leavePage(app, first.token);
      assert.equal(repeated.status, 200, '刷新后旧 token 的迟到通知应是幂等成功');
      assert.equal(repeated.data.remainingPages, 1);
      await delay(380);
      assert.equal(app.stops.length, 0, '重连必须取消原离页倒计时');
      assert.equal(app.lifecycle.status().pages, 1);
      assert.equal(refreshed.closed, false, '旧 token 的迟到通知不能关闭刷新后的页面');
      assert.equal(refreshed.events.some(event => event.type === 'detached'), false);
      refreshed.disconnect();
      const last = await leavePage(app, refreshed.token);
      assert.equal(last.status, 200);
      await within(app.closed, '刷新后的最后页面关闭并通知后未退出');
      assert.equal(app.stops.length, 1);
      assert.equal(app.stops[0].reason, '所有工具页面已关闭');
    });
  }
});

test('/leave 有效 token 只移除自己的页面，最后离页经过宽限期释放端口', TEST_OPTIONS, async t => {
  const app = await service(t, { timings: { closeGraceMs: 300 } });
  const first = await app.openPage();
  const second = await app.openPage();
  const response = await leavePage(app, first.token);
  assert.equal(response.status, 200);
  assert.deepEqual(response.data, { remainingPages: 1, waitingForAnalysis: false });
  await until(() => first.ended, '离页通知未关闭对应页面');
  await delay(380);
  assert.equal(app.lifecycle.status().pages, 1);
  assert.equal(app.stops.length, 0);
  assert.equal(second.closed, false);
  assert.ok(second.heartbeats >= 2, '其他页面仍应正常接收心跳');
  const last = await leavePage(app, second.token);
  assert.equal(last.status, 200);
  assert.deepEqual(last.data, { remainingPages: 0, waitingForAnalysis: false });
  await until(() => second.ended, '最后离页未结束 SSE');
  await delay(80);
  assert.equal(app.stops.length, 0, '最后离页也必须保留刷新宽限期');
  await within(app.closed, '最后离页宽限期结束后未关闭 listener');
  assert.deepEqual(app.stops, [{ reason: '所有工具页面已关闭', busy: false, pages: 0 }]);
  await releasedPort(t, app.port);
});

test('/leave 重复、已断连与未知 token 返回 200，但持续通知不能延长倒计时', TEST_OPTIONS, async t => {
  for (const scenario of ['未打开页面的未知 token', '有效离页后的重复 token', 'SSE 断开后的旧 token', '有效离页后的不同未知 token']) {
    await t.test(scenario, async t => {
      const app = await service(t, { timings: { closeGraceMs: 300 } });
      let oldToken;
      if (scenario !== '未打开页面的未知 token') {
        const page = await app.openPage();
        oldToken = page.token;
        if (scenario === 'SSE 断开后的旧 token') {
          page.disconnect();
          await until(() => app.lifecycle.status().pages === 0, '旧 SSE 断连未登记');
        } else {
          const first = await leavePage(app, oldToken);
          assert.equal(first.status, 200);
          await until(() => page.ended, '第一次离页未结束页面 SSE');
        }
      }
      let notifications = 0;
      // If an ignored token rearms the 300 ms timeout on each POST, repeated
      // requests throughout this larger window must fail instead of passing
      // merely because we eventually stopped sending keepalive traffic.
      const deadline = performance.now() + 1200;
      while (!app.stops.length && performance.now() < deadline) {
        const token = scenario === '未打开页面的未知 token' || scenario === '有效离页后的不同未知 token'
          ? (notifications + 1).toString(16).padStart(48, '0') : oldToken;
        try {
          const response = await leavePage(app, token);
          // A request already accepted at the deadline can observe shutdown
          // before its handler runs. Only a confirmed stop may return 503.
          if (response.status === 503 && app.stops.length) {
            assert.match(response.data.error, /退出/);
            break;
          }
          assert.equal(response.status, 200, '语法有效但已失效或未知的离页 token 应幂等成功');
          assert.deepEqual(response.data, { remainingPages: 0, waitingForAnalysis: false });
          assert.equal(app.lifecycle.status().pages, 0);
          notifications += 1;
        } catch (error) {
          if (!app.stops.length || !['ECONNREFUSED', 'ECONNRESET'].includes(error.code)) throw error;
        }
        await delay(20);
      }
      assert.ok(notifications >= 2, '退出前应收到多次重复或未知 token 通知');
      assert.equal(app.stops.length, 1, '持续发送无效会话的离页通知不能保活或重置退出倒计时');
      assert.equal(app.stops[0].reason, scenario === '未打开页面的未知 token' ? '启动后未打开工具页面' : '所有工具页面已关闭');
      await within(app.closed, '忽略重复/未知离页通知后 listener 未关闭');
    });
  }
});

test('/leave 与 /exit 共享同源、Host、POST 标识和 token 格式保护', TEST_OPTIONS, async t => {
  const app = await service(t);
  const page = await app.openPage();
  const unknown = `${page.token.slice(0, -1)}${page.token.endsWith('0') ? '1' : '0'}`;
  const allowed = { Origin: app.origin, 'X-Bundle-Analyzer': '1' };
  const differentPort = app.port === 65535 ? 1 : app.port + 1;
  const cases = [
    { headers: {}, status: 403 },
    { headers: { Origin: app.origin }, status: 403 },
    { headers: { ...allowed, 'X-Bundle-Analyzer': '0' }, status: 403 },
    { headers: { ...allowed, Origin: 'https://evil.example' }, status: 403 },
    { headers: { ...allowed, Origin: `http://127.0.0.1:${differentPort}` }, status: 403 },
    { headers: { ...allowed, Origin: 'null' }, status: 403 },
    { headers: { ...allowed, Origin: `${app.origin}/` }, status: 403 },
    { headers: { ...allowed, Host: 'evil.example' }, status: 403 },
    { headers: { ...allowed, Host: 'localhost.evil.example' }, status: 403 },
    { headers: { ...allowed, 'Sec-Fetch-Site': 'cross-site' }, status: 403 },
    { headers: { ...allowed, 'Sec-Fetch-Site': 'same-site' }, status: 403 },
    { method: 'GET', headers: allowed, status: 405 },
  ];
  // Security checks must run even when the token would otherwise be an ignored,
  // successful no-op, rather than allowing arbitrary sites to call /leave.
  for (const token of [page.token, unknown]) {
    for (const entry of cases) {
      const response = await app.call(`/api/session/leave?token=${token}`, {
        method: 'POST', ...entry,
      });
      assert.equal(response.status, entry.status, `${entry.method || 'POST'} /leave ${JSON.stringify(entry.headers)}`);
      assert.equal(typeof response.data.error, 'string');
      assert.equal(response.headers['access-control-allow-origin'], undefined);
      assert.equal(response.headers['cache-control'], 'no-store');
      assert.equal(app.lifecycle.status().pages, 1, '被拒绝的离页请求不能移除正常页面');
      assert.equal(page.closed, false);
      assert.equal(app.stops.length, 0);
    }
  }
  for (const url of ['/api/session/leave', '/api/session/leave?token=', '/api/session/leave?token=bad', `/api/session/leave?token=${'G'.repeat(48)}`]) {
    assert.equal((await app.call(url, { method: 'POST', headers: allowed })).status, 400);
    assert.equal(app.lifecycle.status().pages, 1);
  }
  const ignored = await leavePage(app, unknown);
  assert.equal(ignored.status, 200, '同源、合法标识的未知 token 应是幂等成功');
  assert.equal(ignored.data.remainingPages, 1);
  assert.equal(page.closed, false);
  const valid = await leavePage(app, page.token);
  assert.equal(valid.status, 200, '合法同源离页通知仍应可以关闭对应页面');
  assert.equal(valid.data.remainingPages, 0);
  await within(app.closed, '合法离页通知后未退出');
});
