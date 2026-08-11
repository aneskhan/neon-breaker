'use strict';
// Neon Breaker — сервер аккаунтов и рекордов (без зависимостей, только Node.js)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DIR = __dirname;
const DATA_FILE = path.join(DIR, 'data.json');

// ----- хранилище -----
let data = { users: {}, tokens: {} };
try { data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch { /* первый запуск */ }
function save() { fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2)); }

// ----- утилиты -----
const hashPassword = (password, salt) => crypto.scryptSync(password, salt, 32).toString('hex');

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1e5) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(body || '{}')); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

function authUser(req) {
  const token = (req.headers['authorization'] || '').replace(/^Bearer\s+/i, '');
  const username = data.tokens[token];
  return username && data.users[username] ? username : null;
}

const bestOf = u => u.history.reduce((m, h) => Math.max(m, h.score), 0);

function leaderboard() {
  return Object.entries(data.users)
    .map(([name, u]) => ({ username: name, best: bestOf(u), games: u.history.length }))
    .filter(e => e.games > 0)
    .sort((a, b) => b.best - a.best)
    .slice(0, 10);
}

// ----- API -----
async function handleApi(req, res, url) {
  if (req.method === 'POST' && url === '/api/register') {
    const { username, password } = await readBody(req);
    if (typeof username !== 'string' || !/^[\wа-яА-ЯёЁ-]{3,20}$/u.test(username.trim()))
      return json(res, 400, { error: 'Имя: 3–20 символов (буквы, цифры, _ -)' });
    if (typeof password !== 'string' || password.length < 4)
      return json(res, 400, { error: 'Пароль: минимум 4 символа' });
    const name = username.trim();
    const key = name.toLowerCase();
    if (Object.keys(data.users).some(u => u.toLowerCase() === key))
      return json(res, 409, { error: 'Это имя уже занято' });
    const salt = crypto.randomBytes(16).toString('hex');
    data.users[name] = { salt, hash: hashPassword(password, salt), history: [] };
    const token = crypto.randomBytes(24).toString('hex');
    data.tokens[token] = name;
    save();
    return json(res, 200, { token, username: name });
  }

  if (req.method === 'POST' && url === '/api/login') {
    const { username, password } = await readBody(req);
    const name = Object.keys(data.users).find(u => u.toLowerCase() === String(username || '').trim().toLowerCase());
    const u = name && data.users[name];
    if (!u || typeof password !== 'string')
      return json(res, 401, { error: 'Неверное имя или пароль' });
    const hash = hashPassword(password, u.salt);
    if (!crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(u.hash)))
      return json(res, 401, { error: 'Неверное имя или пароль' });
    const token = crypto.randomBytes(24).toString('hex');
    data.tokens[token] = name;
    save();
    return json(res, 200, { token, username: name });
  }

  if (req.method === 'POST' && url === '/api/logout') {
    const token = (req.headers['authorization'] || '').replace(/^Bearer\s+/i, '');
    delete data.tokens[token];
    save();
    return json(res, 200, { ok: true });
  }

  if (req.method === 'GET' && url === '/api/me') {
    const name = authUser(req);
    if (!name) return json(res, 401, { error: 'Не авторизован' });
    const u = data.users[name];
    return json(res, 200, {
      username: name,
      best: bestOf(u),
      games: u.history.length,
      history: u.history.slice(-10).reverse(),
    });
  }

  if (req.method === 'POST' && url === '/api/score') {
    const name = authUser(req);
    if (!name) return json(res, 401, { error: 'Не авторизован' });
    const { score, level } = await readBody(req);
    if (!Number.isFinite(score) || score < 0 || !Number.isFinite(level))
      return json(res, 400, { error: 'Некорректные данные' });
    const u = data.users[name];
    const prevBest = bestOf(u);
    u.history.push({ score: Math.round(score), level: Math.round(level), date: new Date().toISOString() });
    if (u.history.length > 200) u.history = u.history.slice(-200);
    save();
    return json(res, 200, { best: Math.max(prevBest, Math.round(score)), isRecord: score > prevBest });
  }

  if (req.method === 'GET' && url === '/api/leaderboard') {
    return json(res, 200, { top: leaderboard() });
  }

  json(res, 404, { error: 'Не найдено' });
}

// ----- статика -----
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.ico': 'image/x-icon' };
function serveStatic(req, res, url) {
  const file = url === '/' ? 'index.html' : url.slice(1);
  const full = path.join(DIR, path.normalize(file));
  if (!full.startsWith(DIR) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
    res.writeHead(404); return res.end('404');
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
  fs.createReadStream(full).pipe(res);
}

http.createServer(async (req, res) => {
  const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  try {
    if (url.startsWith('/api/')) await handleApi(req, res, url);
    else serveStatic(req, res, url);
  } catch (e) {
    json(res, 500, { error: 'Ошибка сервера' });
  }
}).listen(PORT, () => console.log(`Neon Breaker: http://localhost:${PORT}`));
