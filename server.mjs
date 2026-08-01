import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { timingSafeEqual } from 'node:crypto';
import { LinerClient } from './lib/liner.mjs';
import { runEvaluation } from './lib/evaluator.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const PIPELINE_VERSION = 'finer-feasibility-threshold-v7';

function loadLocalEnv() {
  for (const name of ['.env.local', '.env']) {
    const file = path.join(ROOT, name);
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/i);
      if (!match || match[2] === '') continue;
      const value = match[2].replace(/^(['"])(.*)\1$/, '$2');
      if (!(match[1] in process.env)) process.env[match[1]] = value;
    }
  }
}

loadLocalEnv();
const liner = new LinerClient();
const port = Number(process.env.PORT || 4173);
const host = process.env.HOST || '127.0.0.1';
const evaluationTimeBudgetMs = Math.min(115_000, Math.max(10_000, Number(process.env.EVALUATION_TIME_BUDGET_MS) || 108_000));
const accessToken = String(process.env.DEMO_ACCESS_TOKEN || '');
const rateWindowMs = 15 * 60 * 1_000;
const rateLimit = Math.max(1, Number(process.env.DEMO_RATE_LIMIT) || 6);
const requestWindows = new Map();

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function json(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(payload));
}

function requestUrl(req) {
  return new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left || ''));
  const b = Buffer.from(String(right || ''));
  return a.length === b.length && timingSafeEqual(a, b);
}

function isAuthorized(req) {
  if (!accessToken) return true;
  const supplied = req.headers['x-demo-access'] || requestUrl(req).searchParams.get('access') || '';
  return safeEqual(supplied, accessToken);
}

function requestIp(req) {
  return String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
}

function allowEvaluation(req) {
  const now = Date.now();
  const ip = requestIp(req);
  const recent = (requestWindows.get(ip) || []).filter((stamp) => now - stamp < rateWindowMs);
  if (recent.length >= rateLimit) return false;
  recent.push(now);
  requestWindows.set(ip, recent);
  if (requestWindows.size > 2_000) {
    for (const [key, stamps] of requestWindows) {
      if (!stamps.some((stamp) => now - stamp < rateWindowMs)) requestWindows.delete(key);
    }
  }
  return true;
}

async function readJson(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string' || Buffer.isBuffer(req.body)) {
    try {
      return JSON.parse(Buffer.isBuffer(req.body) ? req.body.toString('utf8') : req.body);
    } catch {
      throw Object.assign(new Error('올바른 JSON 요청이 아닙니다.'), { status: 400 });
    }
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 16_000_000) throw Object.assign(new Error('요청이 너무 큽니다. PDF는 10MB 이하만 첨부할 수 있습니다.'), { status: 413 });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw Object.assign(new Error('올바른 JSON 요청이 아닙니다.'), { status: 400 });
  }
}

function normalizePdfFile(candidate) {
  if (!candidate) return null;
  if (typeof candidate !== 'object') throw Object.assign(new Error('올바른 PDF 첨부 정보가 아닙니다.'), { status: 400 });
  const name = path.basename(String(candidate.name || 'proposal.pdf')).slice(0, 180);
  const type = String(candidate.type || 'application/pdf').toLowerCase();
  const data = String(candidate.data || '');
  if (!name.toLowerCase().endsWith('.pdf') || type !== 'application/pdf' || !data.startsWith('data:application/pdf;base64,')) {
    throw Object.assign(new Error('PDF 파일만 첨부할 수 있습니다.'), { status: 400 });
  }
  const encoded = data.slice(data.indexOf(',') + 1);
  const size = Buffer.byteLength(encoded, 'base64');
  if (!encoded || size <= 0 || size > 10 * 1024 * 1024) {
    throw Object.assign(new Error('PDF는 10MB 이하만 첨부할 수 있습니다.'), { status: 413 });
  }
  return { name, type: 'application/pdf', size, data };
}

function sendSse(res, event, data) {
  if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export async function handleEvaluate(req, res) {
  if (!isAuthorized(req)) return json(res, 401, { error: '유효한 발표용 데모 링크로 접속해 주세요.', code: 'INVALID_DEMO_ACCESS' });
  if (!allowEvaluation(req)) {
    res.setHeader('Retry-After', String(Math.ceil(rateWindowMs / 1_000)));
    return json(res, 429, { error: '한 기기에서 15분 동안 실행할 수 있는 데모 횟수를 초과했습니다.', code: 'DEMO_RATE_LIMIT' });
  }
  let body;
  try {
    body = await readJson(req);
  } catch (error) {
    return json(res, error.status || 400, { error: error.message });
  }
  let file;
  try {
    file = normalizePdfFile(body.file);
  } catch (error) {
    return json(res, error.status || 400, { error: error.message });
  }
  const ideaText = String(body.idea || '').replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  const idea = ideaText || (file ? '첨부한 연구제안서 전체의 연구 가치와 실행 가능성을 심사해 주세요.' : '');
  const mode = body.mode === 'live' ? 'live' : 'demo';
  if ((!file && idea.length < 10) || idea.length > 2_000) {
    return json(res, 400, { error: '연구 아이디어 또는 간략 제안서를 10~2,000자로 입력하세요.' });
  }
  if (file && mode !== 'live') {
    return json(res, 400, { error: 'PDF 제안서 심사는 OpenAI 파일 입력을 사용하는 LIVE 모드에서만 가능합니다.' });
  }
  if (mode === 'live' && (!liner.configured || !process.env.OPENAI_API_KEY)) {
    return json(res, 503, { error: '라이브 심사에는 OPENAI_API_KEY와 LINER_API_KEY가 모두 필요합니다.', code: 'MISSING_API_KEY' });
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();
  sendSse(res, 'ready', { startedAt: new Date().toISOString(), mode, file: file ? { name: file.name, size: file.size } : null });
  try {
    const result = await runEvaluation({ idea, mode, liner, file, timeBudgetMs: evaluationTimeBudgetMs, emit: (trace) => sendSse(res, 'trace', trace) });
    sendSse(res, 'result', result);
    sendSse(res, 'done', { ok: true });
  } catch (error) {
    sendSse(res, 'failure', {
      error: error.message || '심사 중 오류가 발생했습니다.',
      code: error.code || 'EVALUATION_FAILED',
      status: error.status || 500,
    });
  } finally {
    res.end();
  }
}

export function handleStatus(req, res) {
  if (!isAuthorized(req)) return json(res, 401, { error: '유효한 발표용 데모 링크로 접속해 주세요.', code: 'INVALID_DEMO_ACCESS' });
  return json(res, 200, {
    linerConfigured: liner.configured,
    openaiConfigured: Boolean(process.env.OPENAI_API_KEY),
    openaiModel: process.env.OPENAI_MODEL || 'gpt-5.6-terra',
    defaultMode: liner.configured && Boolean(process.env.OPENAI_API_KEY) ? 'live' : 'demo',
    maxResponseSeconds: 120,
    targetResponseSeconds: 110,
    accessProtected: Boolean(accessToken),
    pipelineVersion: PIPELINE_VERSION,
    pipeline: {
      openai: '연구초안 게이트·FINER 판정',
      liner: 'FINER 전용 Scholar 4개·Web 2개 근거 검색',
    },
  });
}

async function serveStatic(urlPath, res) {
  const decoded = decodeURIComponent(urlPath === '/' ? '/index.html' : urlPath);
  const filePath = path.resolve(PUBLIC_DIR, `.${decoded}`);
  if (!filePath.startsWith(`${PUBLIC_DIR}${path.sep}`)) return json(res, 403, { error: 'Forbidden' });
  try {
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error('not a file');
    const content = await readFile(filePath);
    res.writeHead(200, {
      'Content-Type': mime[path.extname(filePath)] || 'application/octet-stream',
      'Cache-Control': 'no-store, max-age=0',
    });
    res.end(content);
  } catch {
    if (!path.extname(decoded)) return serveStatic('/index.html', res);
    json(res, 404, { error: 'Not found' });
  }
}

export async function requestHandler(req, res) {
  const url = requestUrl(req);
  if (req.method === 'GET' && url.pathname === '/api/version') {
    return json(res, 200, { app: 'REFEREE-0', pipelineVersion: PIPELINE_VERSION });
  }
  if (req.method === 'GET' && url.pathname === '/api/status') {
    return handleStatus(req, res);
  }
  if (req.method === 'POST' && url.pathname === '/api/evaluate') return handleEvaluate(req, res);
  if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(url.pathname, res);
  json(res, 405, { error: 'Method not allowed' });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const server = createServer(requestHandler);
  server.listen(port, host, () => {
    const displayHost = host === '0.0.0.0' ? '127.0.0.1' : host;
    console.log(`REFEREE-0 running at http://${displayHost}:${port}`);
    console.log(`Pipeline: ${PIPELINE_VERSION}`);
    console.log(`LINER: ${liner.configured ? 'live' : 'demo mode (LINER_API_KEY missing)'}`);
    console.log(`Response budget: ${Math.round(evaluationTimeBudgetMs / 1_000)}s (hard cap 120s)`);
  });
}
