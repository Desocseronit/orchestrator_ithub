
const http = require('http');

const CONTROLLER_PORT = Number(process.env.CONTROLLER_PORT || 8080);
const RECONCILE_MS    = Number(process.env.RECONCILE_MS || 2000);
const PAYLOAD_BASE    = Number(process.env.PAYLOAD_BASE || 9100); 
const TARGET_RPS      = Number(process.env.TARGET_RPS || 5);      
const AUTOSCALE       = process.env.AUTOSCALE === '1';


const nodes = new Map();       
let desiredReplicas = Number(process.env.DESIRED_REPLICAS || 2);
const actual = new Map();      


const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];

  if (req.method === 'POST' && url === '/register') return handleRegister(req, res);
  if (req.method === 'POST' && url === '/scale')    return handleScale(req, res);
  if (req.method === 'POST' && url === '/deploy')   return handleDeploy(req, res);
  if (req.method === 'GET'  && url === '/status')   return handleStatus(req, res);

  sendJson(res, 404, { error: 'not found' });
});

server.listen(CONTROLLER_PORT, '0.0.0.0', () => {
  console.log(`[controller] listening on :${CONTROLLER_PORT}, desired=${desiredReplicas}`);
  startReconcileLoop();
});


function handleRegister(req, res) {
  readJson(req, (body) => {
    const { node_id, addr } = body;
    if (!node_id || !addr) return sendJson(res, 400, { error: 'node_id and addr required' });
    const isNew = !nodes.has(node_id);
    nodes.set(node_id, { addr, lastSeen: Date.now() });
    console.log(`[controller] ${isNew ? 'new' : 're'}register ${node_id} -> ${addr}`);
    sendJson(res, 200, { ok: true });
  });
}

function handleScale(req, res) {
  readJson(req, (body) => {
    const n = Number(body.replicas);
    if (!Number.isInteger(n) || n < 0) return sendJson(res, 400, { error: 'replicas must be >= 0' });
    desiredReplicas = n;
    console.log(`[controller] scale -> ${desiredReplicas}`);
    sendJson(res, 200, { ok: true, desired: desiredReplicas });
  });
}

function handleDeploy(req, res) {
  readJson(req, (body) => {
    const n = Number(body.replicas ?? 1);
    desiredReplicas = n;
    console.log(`[controller] deploy -> ${desiredReplicas}`);
    sendJson(res, 200, { ok: true, desired: desiredReplicas });
  });
}

function handleStatus(req, res) {
  const byNode = {};
  for (const [id, r] of actual) {
    (byNode[r.node] ||= []).push({
      id,
      port: r.port,
      uptime_sec: Math.floor((Date.now() - r.startedAt) / 1000),
      status: 'running',
    });
  }
  sendJson(res, 200, {
    desired_replicas: desiredReplicas,
    nodes_count: nodes.size,
    replicas_count: actual.size,
    nodes: byNode,
    nodes_registry: Object.fromEntries([...nodes].map(([k, v]) => [k, v.addr])),
  });
}


async function reconcile() {
  
  const seen = new Map();
  const liveNodes = new Set();

  for (const [nodeId, { addr }] of nodes) {
    try {
      const r = await fetchWithTimeout(`http://${addr}/list`, 1500);
      const data = await r.json();
      liveNodes.add(nodeId);
      nodes.get(nodeId).lastSeen = Date.now();
      for (const rep of data.replicas) {
        seen.set(rep.id, { node: nodeId, port: rep.port, startedAt: Date.now() - rep.uptime_sec * 1000 });
      }
    } catch {
      
      console.log(`[controller] node ${nodeId} (${addr}) unreachable`);
    }
  }

  
  actual.clear();
  for (const [k, v] of seen) actual.set(k, v);

  
  if (AUTOSCALE && liveNodes.size > 0) {
    const avg = await avgRps();
    if (avg !== null) {
      const target = Math.max(1, Math.ceil(actual.size * (avg / TARGET_RPS)));
      if (target !== desiredReplicas) {
        console.log(`[controller] autoscale rps=${avg.toFixed(2)} target=${TARGET_RPS}: ${desiredReplicas} -> ${target}`);
        desiredReplicas = target;
      }
    }
  }

  
  const diff = desiredReplicas - actual.size;
  if (diff > 0) {
    for (let i = 0; i < diff; i++) await startOneReplica(liveNodes);
  } else if (diff < 0) {
    
    const victims = pickVictims(-diff);
    for (const id of victims) await stopReplica(id);
  }
}

async function startOneReplica(liveNodes) {
  if (liveNodes.size === 0) return;

  
  const counts = [...liveNodes].map(n => [n, [...actual.values()].filter(v => v.node === n).length]);
  counts.sort((a, b) => a[1] - b[1]);
  const [targetNode] = counts[0];
  const addr = nodes.get(targetNode).addr;

  const replica_id = `payload-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const port = nextFreePort(targetNode);

  try {
    const r = await fetchWithTimeout(`http://${addr}/start`, 3000, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ replica_id, env: { PORT: String(port) } }),
    });
    const data = await r.json();
    if (data.ok) {
      actual.set(replica_id, { node: targetNode, port, startedAt: Date.now() });
      console.log(`[controller] started ${replica_id} on ${targetNode}:${port}`);
    } else {
      console.log(`[controller] start ${replica_id} failed: ${JSON.stringify(data)}`);
    }
  } catch (e) {
    console.log(`[controller] start ${replica_id} on ${targetNode} error: ${e.message}`);
  }
}

async function stopReplica(id) {
  const r = actual.get(id);
  if (!r) return;
  const addr = nodes.get(r.node)?.addr;
  if (!addr) return;
  try {
    await fetchWithTimeout(`http://${addr}/stop`, 2000, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ replica_id: id }),
    });
    actual.delete(id);
    console.log(`[controller] stopped ${id} on ${r.node}`);
  } catch (e) {
    console.log(`[controller] stop ${id} error: ${e.message}`);
  }
}

function pickVictims(n) {
  
  const byNode = {};
  for (const [id, r] of actual) (byNode[r.node] ||= []).push(id);
  const order = Object.entries(byNode).sort((a, b) => b[1].length - a[1].length);
  const victims = [];
  for (const [, ids] of order) {
    for (const id of ids) {
      if (victims.length >= n) break;
      victims.push(id);
    }
    if (victims.length >= n) break;
  }
  return victims;
}

function nextFreePort(nodeId) {
  const nodeIdx = [...nodes.keys()].indexOf(nodeId);
  const base = PAYLOAD_BASE + nodeIdx * 100 + 1;
  const used = new Set([...actual.values()].map(v => v.port));
  let p = base;
  while (used.has(p)) p++;
  return p;
}

async function avgRps() {
  const ports = [...actual.values()].map(v => v.port).filter(Boolean);
  if (ports.length === 0) return null;
  let total = 0, n = 0;
  for (const port of ports) {
    try {
      const r = await fetchWithTimeout(`http://127.0.0.1:${port}/metrics`, 800);
      const data = await r.json();
      total += Number(data.rps || 0);
      n++;
    } catch {}
  }
  return n ? total / n : null;
}

function startReconcileLoop() {
  let running = false;
  setInterval(async () => {
    if (running) return;
    running = true;
    try { await reconcile(); }
    catch (e) { console.log(`[controller] reconcile error: ${e.message}`); }
    finally { running = false; }
  }, RECONCILE_MS);
}


function readJson(req, cb) {
  let data = '';
  req.on('data', (c) => (data += c));
  req.on('end', () => { try { cb(data ? JSON.parse(data) : {}); } catch { cb({}); } });
}
function sendJson(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(obj));
}
async function fetchWithTimeout(url, ms, opts = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}