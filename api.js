'use strict';
// Обработчик API. Работает и как функция Vercel (api/index.js), и внутри server.js.
const crypto = require('crypto');
const { promisify } = require('util');
const { getStore, LEVELS } = require('./store');
const scrypt = promisify(crypto.scrypt);

const SESSION_MS = 30 * 24 * 3600 * 1000;
const NICK_RE = /^[A-Za-z0-9_\-А-Яа-яЁё]{3,16}$/u;
const SECURE = process.env.COOKIE_SECURE === '1' || !!process.env.VERCEL;

const sha = t => crypto.createHash('sha256').update(t).digest('hex');
const openOf = best => { let o = 1; while (o < LEVELS && best[o] != null) o++; return o; };
const publicUser = u => ({ nick: u.nick, best: u.best, open: openOf(u.best) });
const fail = (code, msg) => Object.assign(new Error(msg), { status: code });

async function hashPass(pw, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: (await scrypt(pw, salt, 64)).toString('hex') };
}
async function checkPass(u, pw) {
  const { hash } = await hashPass(pw, u.salt);
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(u.hash, 'hex'));
}
function send(res, code, obj, headers = {}) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(obj));
}
function cookies(req) {
  const out = {};
  for (const p of (req.headers.cookie || '').split(';')) {
    const i = p.indexOf('=');
    if (i > 0) { try { out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); } catch {} }
  }
  return out;
}
const sessionCookie = (token, sec) => `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${sec}${SECURE ? '; Secure' : ''}`;

async function readJson(req) {
  if (!(req.headers['content-type'] || '').startsWith('application/json')) throw fail(415, 'Нужен JSON');
  // На Vercel тело уже прочитано и лежит в req.body
  let vb;
  if (process.env.VERCEL) { try { vb = req.body; } catch { throw fail(400, 'Неверный JSON'); } }
  if (vb !== undefined) {
    const b = vb;
    if (b && typeof b === 'object' && !Buffer.isBuffer(b)) return b;
    try { return JSON.parse(String(b || '{}')); } catch { throw fail(400, 'Неверный JSON'); }
  }
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > 10000) { reject(fail(413, 'Слишком большой запрос')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(fail(400, 'Неверный JSON')); } });
    req.on('error', reject);
  });
}
// 20 попыток входа/регистрации за 10 минут с одного IP (в пределах одного экземпляра)
const hits = new Map();
function limited(req) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '?').split(',')[0].trim();
  const now = Date.now(), h = hits.get(ip);
  if (!h || h.reset < now) { hits.set(ip, { n: 1, reset: now + 600000 }); return false; }
  return ++h.n > 20;
}
const checkNick = nick => (typeof nick !== 'string' || !NICK_RE.test(nick) ? 'Ник: 3–16 символов, буквы, цифры, _ или -' : null);

async function startSession(db, u) {
  const token = crypto.randomBytes(32).toString('hex');
  await db.newSession(sha(token), u.id, SESSION_MS);
  return sessionCookie(token, SESSION_MS / 1000);
}
async function currentUser(db, req) {
  const t = cookies(req).sid; if (!t) return null;
  const uid = await db.session(sha(t));
  return uid ? db.byId(uid) : null;
}

async function route(req, res, pathname, query) {
  const db = getStore();
  if (!db) return send(res, 503, { error: 'База не подключена: добавь Upstash Redis в настройках Vercel' });
  const r = req.method + ' ' + pathname;
  const me = await currentUser(db, req);

  if (r === 'GET /api/me') return send(res, 200, { user: me ? publicUser(me) : null });

  if (r === 'GET /api/leaderboard') {
    const level = Number(query.get('level'));
    if (!Number.isInteger(level) || level < 1 || level > LEVELS) return send(res, 400, { error: 'Неверная трасса' });
    const top = await db.top(level);
    const rank = me && me.best[level] != null ? await db.rank(level, me.id) : 0;
    return send(res, 200, { top, me: rank ? { rank, time: me.best[level] } : null });
  }

  if (req.method !== 'POST') return send(res, 404, { error: 'Не найдено' });
  const body = await readJson(req);

  if (r === 'POST /api/register') {
    if (limited(req)) return send(res, 429, { error: 'Слишком много попыток, подожди немного' });
    const { nick, password } = body;
    const bad = checkNick(nick); if (bad) return send(res, 400, { error: bad });
    if (typeof password !== 'string' || password.length < 6 || password.length > 128) return send(res, 400, { error: 'Пароль: от 6 до 128 символов' });
    const { salt, hash } = await hashPass(password);
    const u = { id: crypto.randomUUID(), nick, nickLower: nick.toLowerCase(), salt, hash, created: Date.now(), best: {} };
    if (!(await db.create(u))) return send(res, 409, { error: 'Такой ник уже занят' });
    return send(res, 201, { user: publicUser(u) }, { 'Set-Cookie': await startSession(db, u) });
  }

  if (r === 'POST /api/login') {
    if (limited(req)) return send(res, 429, { error: 'Слишком много попыток, подожди немного' });
    const { nick, password } = body;
    const u = typeof nick === 'string' && nick.length <= 16 ? await db.byNick(nick) : null;
    if (!u || typeof password !== 'string' || !(await checkPass(u, password))) return send(res, 401, { error: 'Неверный ник или пароль' });
    return send(res, 200, { user: publicUser(u) }, { 'Set-Cookie': await startSession(db, u) });
  }

  if (r === 'POST /api/logout') {
    const t = cookies(req).sid; if (t) await db.endSession(sha(t));
    return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0) });
  }

  if (!me) return send(res, 401, { error: 'Нужно войти' });

  if (r === 'POST /api/nick') {
    const { nick } = body;
    const bad = checkNick(nick); if (bad) return send(res, 400, { error: bad });
    const oldLower = me.nickLower;
    me.nick = nick; me.nickLower = nick.toLowerCase();
    if (!(await db.rename(me, oldLower))) return send(res, 409, { error: 'Такой ник уже занят' });
    return send(res, 200, { user: publicUser(me) });
  }

  if (r === 'POST /api/score') {
    const level = Number(body.level), time = Number(body.time);
    if (!Number.isInteger(level) || level < 1 || level > LEVELS) return send(res, 400, { error: 'Неверная трасса' });
    if (level > openOf(me.best)) return send(res, 403, { error: 'Эта трасса ещё закрыта' });
    if (!Number.isFinite(time) || time < 3 || time > 3600) return send(res, 400, { error: 'Неверное время' });
    const t = Math.round(time * 100) / 100, prev = me.best[level];
    const record = prev == null || t < prev;
    if (record) { me.best[level] = t; await db.setBest(me, level, t); }
    return send(res, 200, { record, prev: prev ?? null, ...publicUser(me) });
  }

  return send(res, 404, { error: 'Не найдено' });
}

async function handle(req, res) {
  try {
    const url = new URL(req.url, 'http://localhost');
    let pathname = url.pathname.replace(/\/+$/, '');
    // vercel.json переписывает /api/что-то → /api/index?path=что-то
    if (pathname === '/api/index' || pathname === '/api') pathname = '/api/' + (url.searchParams.get('path') || '');
    await route(req, res, pathname, url.searchParams);
  } catch (e) {
    if (e.status) return send(res, e.status, { error: e.message });
    console.error(e);
    if (!res.headersSent) send(res, 500, { error: 'Ошибка сервера' });
  }
}

module.exports = { handle };
