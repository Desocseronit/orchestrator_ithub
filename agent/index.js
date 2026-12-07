const http = require('http');
const { spawn } = require('child_process');
const path = require('path');

const NODE_ID     = process.env.NODE_ID     || 'node-1';
const AGENT_PORT  = Number(process.env.AGENT_PORT || 9090);
const CONTROLLER  = process.env.CONTROLLER  || 'http://127.0.0.1:8080';
const PAYLOAD_JS  = path.join(__dirname, '..', 'payload', 'index.js');

const replicas = new Map();

// ---------- /start ----------
function handleStart(req, res) {
  readJson(req, async (body) => {
    const { replica_id, env } = body;
    if (!replica_id) return sendJson(res, 400, { error: 'replica_id required' });

    if (replicas.has(replica_id)) {
      return sendJson(res, 200, { ok: true, note: 'already running', pid: replicas.get(replica_id).proc.pid });
    }

    const proc = spawn(process.execPath, [PAYLOAD_JS], {
      env: { ...process.env, ...(env || {}), REPLICA_ID: replica_id },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    proc.stdout.on('data', (d) => process.stdout.write(`[${replica_id}] ${d}`));
    proc.stderr.on('data', (d) => process.stderr.write(`[${replica_id}] ${d}`));

    proc.on('exit', (code, signal) => {
      console.log(`[agent ${NODE_ID}] replica ${replica_id} exited code=${code} signal=${signal}`);
      replicas.delete(replica_id);
    });

    replicas.set(replica_id, {
      proc,
      startedAt: Date.now(),
      port: env && env.PORT ? Number(env.PORT) : null,
    });

    sendJson(res, 200, { ok: true, pid: proc.pid });
  });
}

// ---------- /stop ----------
function handleStop(req, res) {
  readJson(req, (body) => {
    const { replica_id } = body;
    const r = replicas.get(replica_id);
    if (!r) return sendJson(res, 200, { ok: true, note: 'not found' });
    try { r.proc.kill('SIGTERM'); } catch (e) { /* уже мёртв */ }
    replicas.delete(replica_id);
    sendJson(res, 200, { ok: true });
  });
}

// ---------- /list ----------
function handleList(req, res) {
  const out = [];
  for (const [id, r] of replicas) {
    out.push({
      id,
      pid: r.proc.pid,
      port: r.port,
      uptime_sec: Math.floor((Date.now() - r.startedAt) / 1000),
      status: r.proc.exitCode === null ? 'running' : 'exited',
    });
  }
  sendJson(res, 200, { node_id: NODE_ID, replicas: out });
}

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (req.method === 'POST' && url === '/start') return handleStart(req, res);
  if (req.method === 'POST' && url === '/stop')  return handleStop(req, res);
  if (req.method === 'GET'  && url === '/list')  return handleList(req, res);
  sendJson(res, 404, { error: 'not found' });
});

server.listen(AGENT_PORT, () => {
  console.log(`[agent ${NODE_ID}] listening on :${AGENT_PORT}, controller=${CONTROLLER}`);
  registerWithController();
});

function readJson(req, cb) {
  let data = '';
  req.on('data', (c) => (data += c));
  req.on('end', () => {
    try { cb(data ? JSON.parse(data) : {}); }
    catch { cb({}); }
  });
}
function sendJson(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(obj));
}

async function registerWithController() {
  const addr = `${process.env.ADVERTISE_ADDR || '127.0.0.1'}:${AGENT_PORT}`;
  try {
    const r = await fetch(`${CONTROLLER}/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ node_id: NODE_ID, addr }),
    });
    console.log(`[agent ${NODE_ID}] registered on controller as ${addr}: ${r.status}`);
  } catch (e) {
    console.error(`[agent ${NODE_ID}] register failed: ${e.message}`);
    setTimeout(registerWithController, 3000);
  }
}

process.on('SIGTERM', () => {
  console.log(`[agent ${NODE_ID}] SIGTERM, stopping ${replicas.size} replicas`);
  for (const [, r] of replicas) { try { r.proc.kill('SIGTERM'); } catch {} }
  server.close(() => process.exit(0));
});
process.on('SIGINT', () => process.emit('SIGTERM'));