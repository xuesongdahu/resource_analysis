'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { serviceIdentity } = require('./startup.cjs');

class APIError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const PYTHON_ERRORS = {
  unsupported: '仅支持普通、未加密的 UnityFS Bundle；此文件的格式或标志不受支持。',
  invalid: 'Bundle 数据损坏、截断或包含不支持的结构，无法安全解析。',
  overlap: '检测到共享或重叠的数据区间，已停止报告，避免重复计算资源大小。',
  external: '资源引用了上传 Bundle 以外的数据，已停止分析；不会读取外部文件。',
  expanded: 'Bundle 解压后数据或元数据过大，已停止分析以保护本机资源。',
  dependency: 'Python 分析依赖不可用，请安装 analysis/requirements.txt 中的依赖。',
};

function reply(response, status, value) {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; sandbox",
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
  });
  response.end(JSON.stringify(value));
}

function checkLocal(request) {
  const host = request.headers.host;
  if (typeof host !== 'string' || !/^(localhost|127\.0\.0\.1)(?::[0-9]{1,5})?$/i.test(host)) {
    throw new APIError(403, '仅允许通过 localhost 或 127.0.0.1 访问本机分析接口。');
  }
  const origin = request.headers.origin;
  if (origin !== undefined) {
    // Exact origin comparison also rejects credentials, paths, null origins and sibling ports.
    if (typeof origin !== 'string' || origin.toLowerCase() !== `http://${host.toLowerCase()}`) {
      throw new APIError(403, '仅允许本机同源网页调用分析接口。');
    }
  } else if (request.method !== 'GET' && request.headers['x-bundle-analyzer'] !== '1') {
    throw new APIError(403, '缺少本机分析请求标识 X-Bundle-Analyzer: 1。');
  }
  if (request.method === 'POST' && request.headers['x-bundle-analyzer'] !== '1') {
    throw new APIError(403, '上传请求必须包含 X-Bundle-Analyzer: 1。');
  }
  const site = request.headers['sec-fetch-site'];
  if (site && !['same-origin', 'none'].includes(site)) {
    throw new APIError(403, '拒绝跨站访问本机分析接口。');
  }
}

async function receive(request, destination, maxBytes, signal) {
  return new Promise((resolve, reject) => {
    const output = fs.createWriteStream(destination, { flags: 'wx', mode: 0o600 });
    let bytes = 0;
    let failure;
    let finished = false;
    const fail = error => {
      if (failure || finished) return;
      failure = error;
      request.off('data', data);
      request.off('end', end);
      request.resume(); // Drain rather than destroy the socket, allowing a JSON error response.
      output.destroy();
    };
    const data = chunk => {
      bytes += chunk.length;
      if (bytes > maxBytes) return fail(new APIError(413, '上传文件超过允许的大小上限。'));
      if (!output.write(chunk)) request.pause();
    };
    const end = () => output.end();
    const aborted = () => fail(new APIError(499, '客户端已断开上传。'));
    const abort = () => fail(signal.reason || new APIError(499, '分析已取消。'));
    request.on('data', data);
    request.once('end', end);
    request.once('aborted', aborted);
    request.once('error', fail);
    output.on('drain', () => request.resume());
    output.once('error', error => { failure ||= error; });
    output.once('finish', () => { finished = true; });
    output.once('close', () => {
      request.off('data', data);
      request.off('end', end);
      request.off('aborted', aborted);
      request.off('error', fail);
      signal.removeEventListener('abort', abort);
      if (failure) reject(failure);
      else if (!finished) reject(new APIError(400, '上传未完整完成。'));
      else if (!bytes) reject(new APIError(400, '上传文件为空。'));
      else resolve(bytes);
    });
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}

async function validateHeader(inputPath, size) {
  const handle = await fsp.open(inputPath, 'r');
  let buffer;
  try {
    buffer = Buffer.alloc(Math.min(size, 16384));
    await handle.read(buffer, 0, buffer.length, 0);
  } finally { await handle.close(); }
  if (buffer.length < 8 || buffer.subarray(0, 8).toString('ascii') !== 'UnityFS\0') {
    throw new APIError(422, '仅支持普通、未加密的 UnityFS Bundle 文件。');
  }
  let offset = 12;
  const string = () => {
    const end = buffer.indexOf(0, offset);
    if (end < 0 || end - offset > 4096) throw new APIError(422, 'Bundle 文件头不完整或无效。');
    const value = buffer.subarray(offset, end).toString('utf8'); offset = end + 1; return value;
  };
  if (buffer.length < 12 || ![6, 7, 8].includes(buffer.readUInt32BE(8))) {
    throw new APIError(422, '此 UnityFS 格式版本不受支持。');
  }
  string();
  const revision = string();
  if (offset + 20 > buffer.length) throw new APIError(422, 'Bundle 文件头不完整。');
  const declared = buffer.readBigUInt64BE(offset);
  const flags = buffer.readUInt32BE(offset + 16);
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(revision);
  const [major, minor, patch] = match ? match.slice(1).map(Number) : [0, 0, 0];
  const padding = major > 2022 || (major === 2022 && (minor > 1 || (minor === 1 && patch >= 1))) ||
    (major === 2021 && minor === 3 && patch >= 2) || (major === 2020 && minor === 3 && patch >= 34);
  if ((flags & ~(0xff | (padding ? 0x200 : 0))) !== 0 || (flags & 63) > 3) {
    throw new APIError(422, PYTHON_ERRORS.unsupported);
  }
  if (declared !== BigInt(size)) throw new APIError(422, 'Bundle 声明大小与上传数据不符，文件可能已截断。');
}

// Runner contract: async ({inputPath, outputPath, name, workDir, rootDir, signal}).
// Resolve only after all child processes have exited; return a report or write outputPath.
async function pythonRunner({ inputPath, outputPath, name, workDir, rootDir, signal }) {
  const script = path.join(rootDir, 'analysis', 'analyze_uploaded_bundle.py');
  const executable = process.env.BUNDLE_PYTHON || 'uv';
  const args = process.env.BUNDLE_PYTHON ? [script, inputPath, name, outputPath] : [
    'run', '--python', '3.12', '--with-requirements', path.join(rootDir, 'analysis', 'requirements.txt'),
    'python', script, inputPath, name, outputPath,
  ];
  await new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd: workDir, shell: false, windowsHide: true,
      env: { ...process.env, PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1' },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    let spawnError;
    let killTask;
    child.stderr.on('data', data => { if (stderr.length < 8192) stderr += data.toString('utf8').slice(0, 8192 - stderr.length); });
    const abort = () => {
      if (!child.pid) return;
      if (process.platform === 'win32') {
        // uv launches Python as a child: terminate the complete tree before cleanup.
        killTask = new Promise(done => {
          const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { shell: false, windowsHide: true, stdio: 'ignore' });
          killer.once('error', () => { child.kill(); done(); });
          killer.once('close', done);
        });
      } else child.kill('SIGKILL');
    };
    signal.addEventListener('abort', abort, { once: true });
    child.once('error', error => { spawnError = error; });
    child.once('close', async code => {
      signal.removeEventListener('abort', abort);
      if (killTask) await killTask;
      if (signal.aborted) return reject(signal.reason);
      if (spawnError) return reject(new APIError(503, '无法启动 Python 分析环境，请安装 uv 或设置 BUNDLE_PYTHON。'));
      if (code !== 0) {
        console.error(`Python 分析进程退出（${code}）：${stderr.trim() || '无错误输出'}`);
        const match = /BUNDLE_ERROR:([a-z]+)/.exec(stderr);
        return reject(new APIError(422, PYTHON_ERRORS[match?.[1]] || 'Bundle 分析失败；文件可能损坏或包含不支持的对象结构。'));
      }
      resolve();
    });
    if (signal.aborted) abort();
  });
}

function createBundleAPI({ rootDir, maxBytes = 268435456, runner = pythonRunner, lifecycleStatus } = {}) {
  if (!rootDir || !Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new TypeError('rootDir and positive maxBytes required');
  rootDir = path.resolve(rootDir);
  const identity = serviceIdentity(rootDir);
  let busy = false, activeController;
  const handle = async function handle(request, response) {
    const rawPath = String(request.url || '').split('?')[0];
    if (!rawPath.startsWith('/api/')) return false;
    let workDir;
    let timer;
    let disconnected;
    let acquired = false;
    try {
      checkLocal(request);
      const url = new URL(request.url, 'http://localhost');
      if (request.method === 'GET' && url.pathname === '/api/status') {
        reply(response, 200, { ...identity, available: true, maxBytes, busy, timeoutMs: 180000, format: 'UnityFS', runtime: process.env.BUNDLE_PYTHON ? 'python' : 'uv', lifecycle: lifecycleStatus ? lifecycleStatus() : null });
        return true;
      }
      if (url.pathname !== '/api/analyze') throw new APIError(404, '分析接口不存在。');
      if (request.method !== 'POST') throw new APIError(405, '此接口仅接受 POST 上传。');
      if (String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/octet-stream') {
        throw new APIError(415, '请使用 application/octet-stream 上传原始 Bundle 文件。');
      }
      if (busy) throw new APIError(409, '已有 Bundle 正在分析，请稍后重试；原报告将保留。');
      const contentLength = request.headers['content-length'];
      if (contentLength !== undefined && (!/^\d+$/.test(contentLength) || Number(contentLength) > maxBytes)) {
        throw new APIError(413, '上传文件超过允许的大小上限。');
      }
      if (contentLength === '0') throw new APIError(400, '上传文件为空。');
      busy = acquired = true;
      const controller = activeController = new AbortController();
      timer = setTimeout(() => controller.abort(new APIError(504, '分析超过 3 分钟，已停止并清理临时文件。')), 180000);
      timer.unref();
      disconnected = () => { if (!response.writableEnded) controller.abort(new APIError(499, '客户端已断开，分析已停止。')); };
      response.once('close', disconnected);
      workDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'unity-bundle-'));
      const inputPath = path.join(workDir, 'bundle.bin');
      const outputPath = path.join(workDir, 'report.json');
      const name = (url.searchParams.get('name') || 'bundle.bin').replace(/[\x00-\x1f\x7f]/g, '').slice(0, 255) || 'bundle.bin';
      const size = await receive(request, inputPath, maxBytes, controller.signal);
      await validateHeader(inputPath, size);
      controller.signal.throwIfAborted();
      const result = await runner({ inputPath, outputPath, name, workDir, rootDir, signal: controller.signal });
      controller.signal.throwIfAborted();
      const report = result === undefined ? JSON.parse(await fsp.readFile(outputPath, 'utf8')) : result;
      if (!report || report.schemaVersion !== 1 || !Array.isArray(report.resources) || !Array.isArray(report.types)) {
        throw new Error('Invalid report');
      }
      report.name = name;
      report.source = name; // Never expose server paths to the browser.
      // Cleanup precedes success, so a subsequent upload cannot observe an unfinished job.
      await fsp.rm(workDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      workDir = undefined;
      reply(response, 200, report);
    } catch (error) {
      if (workDir) {
        await fsp.rm(workDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
        workDir = undefined;
      }
      request.resume();
      reply(response, error instanceof APIError ? error.status : 500, {
        error: error instanceof APIError ? error.message : '本机分析失败，请检查运行环境或更换普通 UnityFS Bundle 后重试。',
      });
    } finally {
      clearTimeout(timer);
      if (disconnected) response.off('close', disconnected);
      if (acquired) { busy = false; activeController = undefined; }
    }
    return true;
  };
  handle.isBusy = () => busy;
  handle.cancelActive = () => activeController?.abort(new APIError(499, '服务正在退出，分析已取消并清理临时文件。'));
  return handle;
}

module.exports = { createBundleAPI, checkLocal, reply, APIError };
