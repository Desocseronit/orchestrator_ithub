const http = require('http');

const PORT = Number(process.env.PORT || 9000);
const REPLICA_ID = process.env.REPLICA_ID || 'payload-unknown';

let requestCount = 0; 
const startedAt = Date.now();

const server = http.createServer((req, res) => {
  // health / метрика для контроллера
  if (req.url === '/metrics') {
    const uptimeSec = Math.floor((Date.now() - startedAt) / 1000);
    const body = JSON.stringify({
      id: REPLICA_ID,
      rps: requestCount,
      uptime_sec: uptimeSec,
    });
    requestCount = 0;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(body);
    return;
  }

  // health-check, чтобы агент/контроллер могли проверить живость
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, id: REPLICA_ID }));
    return;
  }

  requestCount++;
  res.writeHead(200, { 'content-type': 'text/plain' });
  res.end(`payload ${REPLICA_ID} ok\n`);
});

server.listen(PORT, () => {
  console.log(`[payload ${REPLICA_ID}] listening on :${PORT}`);
});

process.on('SIGTERM', () => {
  console.log(`[payload ${REPLICA_ID}] SIGTERM, shutting down`);
  server.close(() => process.exit(0));
});