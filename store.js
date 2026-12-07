'use strict';
// Хранилище игроков, сессий и рекордов.
// На Vercel — Upstash Redis (переменные KV_REST_API_URL/KV_REST_API_TOKEN
// или UPSTASH_REDIS_REST_URL/UPSTASH_REDIS_REST_TOKEN).
// Локально без этих переменных — JSON-файл data/db.json.
const fs = require('fs');
const path = require('path');

const LEVELS = 6;

function redisStore(url, token) {
  url = url.replace(/\/+$/, '');
  const P = 'pk:';
  async function call(endpoint, body) {
    const r = await fetch(url + endpoint, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const j = await r.json().catch(() => ({ error: 'HTTP ' + r.status }));
    if (!r.ok || j.error) throw new Error('Redis: ' + (j.error || r.status));
    return j;
  }
  const cmd = async (...args) => (await call('', args)).result;
  const pipe = async cmds => {
    if (!cmds.length) return [];
    const res = await call('/pipeline', cmds);
    for (const x of res) if (x.error) throw new Error('Redis: ' + x.error);
    return res.map(x => x.result);
  };
  const parse = s => (s ? JSON.parse(s) : null);

  return {
    kind: 'redis',
    byId: async id => parse(await cmd('GET', P + 'u:' + id)),
    async byNick(nick) {
      const id = await cmd('GET', P + 'n:' + nick.toLowerCase());
      return id ? this.byId(id) : null;
    },
    async create(u) {
      if ((await cmd('SET', P + 'n:' + u.nickLower, u.id, 'NX')) !== 'OK') return false;
      await cmd('SET', P + 'u:' + u.id, JSON.stringify(u));
      return true;
    },
    async rename(u, oldLower) {
      const changed = oldLower !== u.nickLower;
      if (changed && (await cmd('SET', P + 'n:' + u.nickLower, u.id, 'NX')) !== 'OK') return false;
      const cmds = [['SET', P + 'u:' + u.id, JSON.stringify(u)]];
      if (changed) cmds.push(['DEL', P + 'n:' + oldLower]);
      await pipe(cmds);
      return true;
    },
    async setBest(u, level, t) {
      await pipe([['SET', P + 'u:' + u.id, JSON.stringify(u)], ['ZADD', P + 'lb:' + level, String(t), u.id]]);
    },
    async top(level) {
      const r = await cmd('ZRANGE', P + 'lb:' + level, '0', '9', 'WITHSCORES');
      const ids = [], times = [];
      for (let i = 0; i < r.length; i += 2) { ids.push(r[i]); times.push(Number(r[i + 1])); }
      const users = await pipe(ids.map(id => ['GET', P + 'u:' + id]));
      return users.map((s, i) => ({ nick: s ? JSON.parse(s).nick : '???', time: times[i] }));
    },
    async rank(level, id) {
      const r = await cmd('ZRANK', P + 'lb:' + level, id);
      return r == null ? 0 : Number(r) + 1;
    },
    newSession: (h, uid, ms) => cmd('SET', P + 's:' + h, uid, 'PX', String(ms)),
    session: h => cmd('GET', P + 's:' + h),
    endSession: h => cmd('DEL', P + 's:' + h),
  };
}

function fileStore(dir) {
  const DBF = path.join(dir, 'db.json');
  fs.mkdirSync(dir, { recursive: true });
  let db = { users: [], sessions: {} };
  try { db = JSON.parse(fs.readFileSync(DBF, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  let timer = null;
  const writeNow = () => {
    clearTimeout(timer); timer = null;
    fs.writeFileSync(DBF + '.tmp', JSON.stringify(db));
    fs.renameSync(DBF + '.tmp', DBF);
  };
  const save = () => { if (!timer) timer = setTimeout(writeNow, 200); };
  for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => { if (timer) writeNow(); process.exit(0); });
  const now = Date.now();
  for (const [k, s] of Object.entries(db.sessions)) if (s.exp < now) delete db.sessions[k];
  const copy = u => (u ? JSON.parse(JSON.stringify(u)) : null);
  const ranked = level => db.users.filter(u => u.best[level] != null).sort((a, b) => a.best[level] - b.best[level]);
  const put = u => { const i = db.users.findIndex(x => x.id === u.id); db.users[i] = copy(u); save(); };

  return {
    kind: 'file',
    byId: async id => copy(db.users.find(u => u.id === id)),
    byNick: async nick => copy(db.users.find(u => u.nickLower === nick.toLowerCase())),
    async create(u) {
      if (db.users.some(x => x.nickLower === u.nickLower)) return false;
      db.users.push(copy(u)); save(); return true;
    },
    async rename(u) {
      if (db.users.some(x => x.nickLower === u.nickLower && x.id !== u.id)) return false;
      put(u); return true;
    },
    async setBest(u) { put(u); },
    top: async level => ranked(level).slice(0, 10).map(u => ({ nick: u.nick, time: u.best[level] })),
    rank: async (level, id) => ranked(level).findIndex(u => u.id === id) + 1,
    async newSession(h, uid, ms) { db.sessions[h] = { uid, exp: Date.now() + ms }; save(); },
    async session(h) { const s = db.sessions[h]; return s && s.exp > Date.now() ? s.uid : null; },
    async endSession(h) { delete db.sessions[h]; save(); },
  };
}

let store;
function getStore() {
  if (store !== undefined) return store;
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) store = redisStore(url, token);
  else if (process.env.VERCEL) store = null; // на Vercel файл писать нельзя — нужна база
  else store = fileStore(path.join(__dirname, '..', 'data'));
  return store;
}

module.exports = { getStore, LEVELS };
