let key, id;
const show = v => { if (typeof v === 'string') return v; try { return JSON.stringify(v, null, 2) ?? String(v); } catch { return String(v); } };
const log = (...a) => postMessage({ text: a.map(show).join(' ') });
console.log = console.info = console.warn = console.error = log;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function api(path, options = {}) {
  const r = await fetch(path, { ...options, headers: { 'x-access-key': key } });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error);
  return d;
}
async function request(url, { method = 'GET', headers = {}, body } = {}) {
  if (body && typeof body !== 'string') { body = JSON.stringify(body); headers = { 'content-type': 'application/json', ...headers }; }
  const r = await api('/api/http', { method: 'POST', body: JSON.stringify({ url, method, headers, body }) });
  r.json = () => JSON.parse(r.body);
  return r;
}
const httpApi = { request, get: (u, o) => request(u, o), post: (u, body, o) => request(u, { ...o, method: 'POST', body }) };

onmessage = async ({ data }) => {
  ({ key, id } = data);
  const inbox = { url: location.origin + '/hook/' + id, receive: () => api('/api/inbox/' + id) };
  // Runs fn every ms (1s minimum) until it returns true
  const poll = async (fn, ms = 3000) => { while (await fn() !== true) await sleep(Math.max(ms, 1000)); };
  try {
    await inbox.receive(); // opens the inbox
    const run = Object.getPrototypeOf(async () => {}).constructor;
    await new run('http', 'inbox', 'poll', 'sleep', data.code)(httpApi, inbox, poll, sleep);
    postMessage({ text: 'Finished.', done: true });
  } catch (err) { postMessage({ text: 'Error: ' + err.message, error: true, done: true }); }
};
