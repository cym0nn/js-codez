const http = require('http');
const fs = require('fs');
const dns = require('dns').promises;
const net = require('net');
const path = require('path');
try { process.loadEnvFile(); } catch {}

const PORT = process.env.PORT || 3000;
const ACCESS_KEY = process.env.ACCESS_KEY;
const inbox = new Map(); // id -> messages, kept in memory

// Stop the proxy from reaching private or internal addresses
const blocked = new net.BlockList();
for (const [ip, bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.168.0.0',16],['224.0.0.0',3]])
  blocked.addSubnet(ip, bits);
for (const [ip, bits] of [['::',127],['fc00::',7],['fe80::',10],['ff00::',8]]) blocked.addSubnet(ip, bits, 'ipv6');

async function check(url) {
  const u = new URL(url);
  if (!/^https?:$/.test(u.protocol)) throw new Error('Only http and https are allowed');
  const list = await dns.lookup(u.hostname.replace(/^\[|\]$/g, ''), { all: true });
  if (list.some(a => blocked.check(a.address, a.family === 6 ? 'ipv6' : 'ipv4'))) throw new Error('Private addresses are blocked');
  return u;
}
async function read(req) {
  const chunks = []; let size = 0;
  for await (const c of req) {
    if ((size += c.length) > 100000) throw new Error('Body too large');
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString();
}
function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(data));
}
async function proxy({ url, method = 'GET', headers = {}, body }) {
  for (let hop = 0; hop < 5; hop++) {
    const u = await check(url);
    const r = await fetch(u, { method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(20000) });
    const next = r.headers.get('location');
    if (r.status >= 300 && r.status < 400 && next) {
      url = new URL(next, u).href;
      if (new URL(url).origin !== u.origin) headers = {};
      if (r.status < 307) { method = 'GET'; body = undefined; }
      continue;
    }
    const chunks = []; let size = 0;
    for await (const c of r.body || []) {
      if ((size += c.length) > 1000000) throw new Error('Response is over 1 MB');
      chunks.push(c);
    }
    return { status: r.status, headers: Object.fromEntries(r.headers), body: Buffer.concat(chunks).toString() };
  }
  throw new Error('Too many redirects');
}

const files = { '/': ['index.html', 'text/html'], '/worker.js': ['worker.js', 'text/javascript'] };

http.createServer(async (req, res) => {
  try {
    const route = req.url.split('?')[0];
    if (req.method === 'GET' && files[route]) {
      res.writeHead(200, { 'Content-Type': files[route][1] + '; charset=utf-8' });
      return fs.createReadStream(path.join(__dirname, 'public', files[route][0])).pipe(res);
    }
    // Public webhook: outside services send data here
    const hook = route.match(/^\/hook\/([a-f0-9]{32})$/);
    if (hook) {
      const list = inbox.get(hook[1]);
      if (!list) return send(res, 404, { error: 'Inbox not open' });
      list.push({ method: req.method, url: req.url, body: await read(req), time: new Date().toISOString() });
      if (list.length > 50) list.shift();
      return send(res, 200, { ok: true });
    }
    if (!ACCESS_KEY || req.headers['x-access-key'] !== ACCESS_KEY) return send(res, 401, { error: 'Wrong or missing access key' });
    if (req.method === 'POST' && route === '/api/http') return send(res, 200, await proxy(JSON.parse(await read(req))));
    const box = route.match(/^\/api\/inbox\/([a-f0-9]{32})$/);
    if (box) {
      const messages = inbox.get(box[1]) || [];
      if (inbox.size > 500) inbox.clear();
      inbox.set(box[1], []);
      return send(res, 200, messages);
    }
    send(res, 404, { error: 'Not found' });
  } catch (err) {
    send(res, 400, { error: err.message });
  }
}).listen(PORT, () => console.log('Listening on ' + PORT));
