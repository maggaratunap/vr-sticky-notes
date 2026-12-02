// VR Sticky Notes server
// - Room directory (create / list / delete rooms)
// - Shared objects per room: uploaded 3D models (GLB, glTF, OBJ) and PDF documents
// - Sticky notes per room (on boards, on models, or on a PDF page), saved to disk
// - Avatar pose relay and WebRTC signaling relay for voice chat

'use strict';

const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const scoreboard = require('./scoreboard');

const env = process.env;
const PORT = Number(env.PORT) || 3000;
const DATA_DIR = env.DATA_DIR || path.join(__dirname, 'data');
const ADMIN_KEY = env.ADMIN_KEY || '';
const MAX_NOTES_PER_ROOM = Number(env.MAX_NOTES_PER_ROOM) || 500;
const MAX_USERS_PER_ROOM = Number(env.MAX_USERS_PER_ROOM) || 16;
const MAX_ITEMS_PER_ROOM = Number(env.MAX_ITEMS_PER_ROOM) || 75;
const PROP_TYPES = ['tower-crane', 'trailer', 'truck', 'mobile-crane', 'fence', 'gate', 'entrance', 'cones'];
const MAX_PROPS_PER_ROOM = 400;
const BOOTH_COUNT = 15; // each booth holds 1 model and 3 PDFs (the first on the back wall, then two stands)
const SLOTS = { model: ['model'], pdf: ['wall', 'pdf1', 'pdf2'] };
const MAX_ROOMS = Number(env.MAX_ROOMS) || 200;
const MB = 1024 * 1024;
const MAX_MODEL_BYTES = (Number(env.MAX_MODEL_MB) || 80) * MB;
const MAX_PDF_BYTES = (Number(env.MAX_PDF_MB) || 40) * MB;
// Per room. The real limit is usually the disk: uploads also stop when it is nearly full.
const MAX_ROOM_BYTES = (Number(env.MAX_ROOM_MB) || 3000) * MB;
const DISK_RESERVE = 150 * MB; // always left free for room state and heatmap files
const MAX_TEXT = 280;

let ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }];
if (env.ICE_SERVERS) {
  try { ICE_SERVERS = JSON.parse(env.ICE_SERVERS); } catch (e) { console.warn('ICE_SERVERS is not valid JSON, using default STUN'); }
}
// Cloudflare Realtime TURN relay, for networks that block direct (peer-to-peer) voice and video.
// Set TURN_KEY_ID and TURN_KEY_API_TOKEN (from the Cloudflare dashboard, Realtime > TURN). The server
// asks Cloudflare for credentials that last 24 hours and hands them out with the app's settings,
// fetching new ones every 6 hours. The relay also listens on port 443 (TLS), which networks rarely block.
const TURN_KEY_ID = env.TURN_KEY_ID || '';
const TURN_KEY_API_TOKEN = env.TURN_KEY_API_TOKEN || '';
const TURN_API_BASE = env.TURN_API_BASE || 'https://rtc.live.cloudflare.com';
const turnCache = { servers: null, at: 0, pending: null, failedAt: 0 };
const clientLogRate = new Map(); // ip -> { n, t } (browser problem reports per minute)
async function turnServers() {
  if (!TURN_KEY_ID || !TURN_KEY_API_TOKEN) return null;
  const now = Date.now();
  if (turnCache.servers && now - turnCache.at < 6 * 3600e3) return turnCache.servers;
  if (turnCache.pending) return turnCache.pending;
  if (!turnCache.servers && now - turnCache.failedAt < 60e3) return null; // don't hammer the API after a failure
  turnCache.pending = (async () => {
    try {
      const r = await fetch(`${TURN_API_BASE}/v1/turn/keys/${encodeURIComponent(TURN_KEY_ID)}/credentials/generate-ice-servers`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${TURN_KEY_API_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttl: 86400 }),
        signal: AbortSignal.timeout(8000)
      });
      if (!r.ok) throw new Error(`TURN credentials: HTTP ${r.status}`);
      const data = await r.json();
      const list = Array.isArray(data.iceServers) ? data.iceServers : [data.iceServers];
      // port 53 is blocked by browsers and only makes them wait
      const servers = list.filter(Boolean).map((s) => ({ ...s, urls: [].concat(s.urls).filter((u) => !/:53(\?|$)/.test(u)) })).filter((s) => s.urls.length);
      if (!servers.some((s) => s.urls.some((u) => /^turns?:/.test(u)))) throw new Error('TURN credentials: no relay in the answer');
      turnCache.servers = servers; turnCache.at = Date.now();
      return servers;
    } catch (e) {
      console.warn(e.message || e);
      turnCache.failedAt = Date.now();
      return turnCache.servers; // keep using the last good set, if any
    } finally {
      turnCache.pending = null;
    }
  })();
  return turnCache.pending;
}
if (TURN_KEY_ID) turnServers().then((s) => console.log(s ? 'TURN relay ready (Cloudflare)' : 'TURN relay not available, check TURN_KEY_ID and TURN_KEY_API_TOKEN'));

const NOTE_COLORS = ['#ffe066', '#ff9ebb', '#a8e06c', '#8fd3fe', '#ffb870', '#d7b8ff'];
const USER_COLORS = ['#e4572e', '#2e86ab', '#3bb273', '#f3a712', '#8e44ad', '#e84393', '#16a085', '#d35400'];
const FORMATS = { '.glb': 'model', '.gltf': 'model', '.obj': 'model', '.pdf': 'pdf' };
// Avatar choices (everything a viewer can pick; anything else is ignored)
const AVATAR = {
  skin: ['#f6d7b8', '#e8b98f', '#c98f62', '#a46a3f', '#7a4a2a', '#4f2f1c'],
  hair: ['short', 'medium', 'long', 'bun', 'ponytail', 'curly', 'none'],
  hairColor: ['#1b1a1c', '#3b2a20', '#6b4a2f', '#a9783f', '#d8b673', '#9c3f22', '#8f9094', '#e6e3dc'],
  pants: ['#34425a', '#23262d', '#5c6670', '#6f6a5c', '#b9a47c'],
  hat: ['none', 'hardhat-yellow', 'hardhat-white', 'hardhat-orange', 'cap', 'beanie', 'headphones', 'headscarf'],
  eyes: ['none', 'glasses', 'safety'],
  beard: ['none', 'full'],
  vest: [true, false]
};
function cleanAvatar(a, fallbackShirt) {
  a = a && typeof a === 'object' ? a : {};
  const pick = (v, list, d) => (list.includes(v) ? v : d);
  return {
    shirt: pick(a.shirt, USER_COLORS, fallbackShirt),
    skin: pick(a.skin, AVATAR.skin, AVATAR.skin[1]),
    hair: pick(a.hair, AVATAR.hair, 'short'),
    hairColor: pick(a.hairColor, AVATAR.hairColor, AVATAR.hairColor[1]),
    pants: pick(a.pants, AVATAR.pants, AVATAR.pants[0]),
    hat: pick(a.hat, AVATAR.hat, 'none'),
    eyes: pick(a.eyes, AVATAR.eyes, 'none'),
    beard: pick(a.beard, AVATAR.beard, 'none'),
    vest: a.vest === true
  };
}
const ROOMS_DIR = path.join(DATA_DIR, 'rooms');
const REGISTRY_FILE = path.join(DATA_DIR, 'rooms.json');

fs.mkdirSync(ROOMS_DIR, { recursive: true });

// ---------- helpers ----------
const cleanSlug = (r) => String(r || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40);
const cleanText = (s, max) => String(s == null ? '' : s)
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
  .trim().slice(0, max);
const num = (v, lim) => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= lim) ? v : null;
const vec = (a, n, lim) => (Array.isArray(a) && a.length === n && a.every((v) => num(v, lim) !== null)) ? a.map((v) => Math.round(v * 10000) / 10000) : null;
const pickColor = (c, list, fallback) => (list.includes(c) ? c : fallback);
const newId = () => crypto.randomBytes(6).toString('hex');
const safeEq = (a, b) => {
  if (!a || !b) return false;
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const isAdmin = (k) => !!(ADMIN_KEY && safeEq(k, ADMIN_KEY));

function writeJsonAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  return fsp.writeFile(tmp, JSON.stringify(data)).then(() => fsp.rename(tmp, file))
    .catch((e) => console.error('save failed', file, e.message));
}

// ---------- room registry ----------
const registry = new Map(); // slug -> { slug, name, desc, unlisted, createdAt, creatorKey }
try {
  for (const r of JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf8'))) registry.set(r.slug, r);
} catch (e) { /* first start */ }
if (!registry.has('main')) {
  registry.set('main', { slug: 'main', name: 'Main hall', desc: 'Open room for everyone.', unlisted: false, createdAt: Date.now(), creatorKey: '' });
}
let registryTimer = null;
function saveRegistry() {
  clearTimeout(registryTimer);
  registryTimer = setTimeout(() => writeJsonAtomic(REGISTRY_FILE, [...registry.values()]), 300);
}
saveRegistry();

function uniqueSlug(name) {
  const base = String(name).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'room';
  let slug = base; let i = 2;
  while (registry.has(slug)) slug = `${base}-${i++}`;
  return slug;
}

// ---------- live rooms ----------
const rooms = new Map(); // slug -> { slug, clients, notes, items, saveTimer }
const roomDir = (slug) => path.join(ROOMS_DIR, slug);
const filesDir = (slug) => path.join(roomDir(slug), 'files');

function getRoom(slug) {
  let room = rooms.get(slug);
  if (room) return room;
  room = { slug, clients: new Map(), notes: new Map(), items: new Map(), links: new Map(), props: new Map(), saveTimer: null };
  try {
    const st = JSON.parse(fs.readFileSync(path.join(roomDir(slug), 'state.json'), 'utf8'));
    for (const n of st.notes || []) room.notes.set(n.id, n);
    for (const it of st.items || []) room.items.set(it.id, it);
    for (const l of st.links || []) if (l && l.booth >= 1 && l.booth <= BOOTH_COUNT && l.url) room.links.set(l.booth, l);
    for (const pr of st.props || []) if (pr && PROP_TYPES.includes(pr.t)) room.props.set(pr.id, pr);
  } catch (e) { /* new room */ }
  rooms.set(slug, room);
  return room;
}

function scheduleSave(room) {
  clearTimeout(room.saveTimer);
  room.saveTimer = setTimeout(async () => {
    room.saveTimer = null;
    if (!registry.has(room.slug)) return;
    await fsp.mkdir(roomDir(room.slug), { recursive: true });
    await writeJsonAtomic(path.join(roomDir(room.slug), 'state.json'), { notes: [...room.notes.values()], items: [...room.items.values()], links: [...room.links.values()], props: [...room.props.values()] });
  }, 400);
}

// ---------- research heatmaps (admin only) ----------
// Two recordings per room, each switched on and off by the admin:
//  - positions: once a second, where each person stands (0.5 m floor cells, seconds spent there)
//  - head direction: twice a second each browser casts a ray from the centre of the view; when
//    the head is fairly still and the ray hits something within 8 m it reports what it hit.
//    Hits are counted per PDF page (32 x 32 grid), per model (cells in the model's own space,
//    so they move with it) and elsewhere in the hall (0.25 m cells).
// Totals live in heat.json (small); every sample is also written to heat-log.csv for analysis,
// with an anonymous participant code instead of a name. Wiping deletes both.
const HEAT_POS_CELL = 0.5, HEAT_WORLD_CELL = 0.25, HEAT_PDF_GRID = 32;
const HEAT_CSV_HEAD = 'utc,participant,device,kind,x,y,z,target,booth,item,page,u,v,cell\r\n';
function emptyHeat(rec) {
  return { rec: rec || { pos: false, gaze: false, self: false, since: null }, n: { pos: 0, gaze: 0 }, pos: {}, pdf: {}, model: {}, world: {} };
}
const heatFile = (slug) => path.join(roomDir(slug), 'heat.json');
const heatLog = (slug) => path.join(roomDir(slug), 'heat-log.csv');
function heatOf(room) {
  if (room.heat) return room.heat;
  try { room.heat = Object.assign(emptyHeat(), JSON.parse(fs.readFileSync(heatFile(room.slug), 'utf8'))); } catch (e) { room.heat = emptyHeat(); }
  room.heatLines = [];
  return room.heat;
}
function saveHeatSoon(room) {
  if (room.heatTimer) return;
  room.heatTimer = setTimeout(async () => {
    room.heatTimer = null;
    if (!registry.has(room.slug) || !room.heat) return;
    await fsp.mkdir(roomDir(room.slug), { recursive: true });
    await writeJsonAtomic(heatFile(room.slug), room.heat);
    const lines = room.heatLines.splice(0);
    if (lines.length) {
      const f = heatLog(room.slug);
      const fresh = !fs.existsSync(f);
      await fsp.appendFile(f, (fresh ? '\ufeff' + HEAT_CSV_HEAD : '') + lines.join('')).catch((e) => console.warn('heat log', e.message));
    }
  }, 5000);
}
const participantCode = (slug, key) => crypto.createHash('sha256').update(`${slug}|${key}|${ADMIN_KEY}`).digest('hex').slice(0, 10);
const heatRecording = (heat, u) => !u.isAdmin || heat.rec.self;
function heatLine(room, u, kind, w, extra) {
  const e = extra || {};
  const f = (v) => (v == null ? '' : typeof v === 'number' ? +v.toFixed(3) : csvCell(String(v)));
  room.heatLines.push([new Date().toISOString(), participantCode(room.slug, u.key), u.device, kind, f(w[0]), f(w[1]), f(w[2]),
    f(e.target), f(e.booth), f(e.item), f(e.page), f(e.u), f(e.v), f(e.cell)].join(',') + '\r\n');
}
const heatState = (heat) => ({ pos: heat.rec.pos, gaze: heat.rec.gaze, self: heat.rec.self, since: heat.rec.since, n: heat.n });
// what everyone (not just the admin) is told: only that recording is on, for the on-screen notice
const heatPublic = (heat) => ({ pos: heat.rec.pos, gaze: heat.rec.gaze, self: heat.rec.self });
function sendHeatState(room) {
  const heat = heatOf(room);
  for (const c of room.clients.values()) {
    if (!c.user) continue;
    send(c, { type: 'heat-rec', rec: heatPublic(heat), admin: c.user.isAdmin ? heatState(heat) : undefined });
  }
}
// positions: every second
setInterval(() => {
  for (const room of rooms.values()) {
    if (!room.heat || !room.heat.rec.pos || !registry.has(room.slug)) continue;
    const heat = room.heat;
    let any = false;
    for (const c of room.clients.values()) {
      const u = c.user;
      if (!u || !heatRecording(heat, u) || !u.p) continue;
      const k = `${Math.floor(u.p[0] / HEAT_POS_CELL)},${Math.floor(u.p[2] / HEAT_POS_CELL)}`;
      heat.pos[k] = (heat.pos[k] || 0) + 1;
      heat.n.pos++;
      heatLine(room, u, 'position', u.p);
      any = true;
    }
    if (any) saveHeatSoon(room);
  }
}, 1000);
function addGaze(room, u, m) {
  const heat = heatOf(room);
  if (!heat.rec.gaze || !heatRecording(heat, u)) return;
  const w = vec(m.w, 3, 500); const at = vec(m.at, 3, 500);
  if (!w || !at) return;
  const cellKey = (c) => (Array.isArray(c) && c.length === 3 && c.every((v) => Number.isInteger(v) && Math.abs(v) < 100000) ? c.join(',') : null);
  if (m.t === 'pdf') {
    const it = room.items.get(m.id);
    const uu = num(m.u, 1), vv = num(m.v, 1); const pg = Math.floor(Number(m.pg));
    if (!it || it.kind !== 'pdf' || uu === null || vv === null || !(pg >= 1 && pg <= 10000)) return;
    const k = `${clampInt(Math.floor(uu * HEAT_PDF_GRID), 0, HEAT_PDF_GRID - 1)},${clampInt(Math.floor(vv * HEAT_PDF_GRID), 0, HEAT_PDF_GRID - 1)}`;
    const doc = heat.pdf[it.id] || (heat.pdf[it.id] = {});
    const page = doc[pg] || (doc[pg] = {});
    page[k] = (page[k] || 0) + 1;
    heatLine(room, u, 'head', at, { target: 'pdf', booth: it.booth, item: it.name, page: pg, u: uu, v: vv });
  } else if (m.t === 'model') {
    const it = room.items.get(m.id); const k = cellKey(m.c); const size = num(m.cs, 1e6);
    if (!it || it.kind !== 'model' || !k || !(size > 0)) return;
    let mod = heat.model[it.id];
    if (!mod || Math.abs(mod.cs - size) > size * 0.01) mod = heat.model[it.id] = { cs: size, cells: {} };
    mod.cells[k] = (mod.cells[k] || 0) + 1;
    heatLine(room, u, 'head', at, { target: 'model', booth: it.booth, item: it.name, cell: k.replace(/,/g, ' ') });
  } else {
    const k = `${Math.floor(w[0] / HEAT_WORLD_CELL)},${Math.floor(w[1] / HEAT_WORLD_CELL)},${Math.floor(w[2] / HEAT_WORLD_CELL)}`;
    heat.world[k] = (heat.world[k] || 0) + 1;
    heatLine(room, u, 'head', at, { target: m.t === 'note' ? 'note' : 'hall', cell: k.replace(/,/g, ' ') });
  }
  heat.n.gaze++;
  saveHeatSoon(room);
}
const clampInt = (v, a, b) => Math.max(a, Math.min(b, v));

// The uploader, the person who created the room, and the admin can replace or remove an object.
// Uploaded models and PDFs: anyone in the room can replace or remove them.
// Room shortcuts and booth form links keep the stricter rule below.
function canChangeItem(slug, it, key, admin) {
  return it.kind === 'model' || it.kind === 'pdf' || canManage(slug, it, key, admin);
}
function canManage(slug, it, key, admin) {
  if (admin) return true;
  if (it.authorKey && key && it.authorKey === key) return true;
  const reg = registry.get(slug);
  return !!(reg && reg.creatorKey && key && reg.creatorKey === key);
}
function slotTaken(room, booth, slot, exceptId) {
  for (const it of room.items.values()) if (it.id !== exceptId && it.booth === booth && it.slot === slot) return true;
  return false;
}

// Booth form links: only Google Forms (docs.google.com/forms/..., forms.gle/..., forms.google.com)
// and Microsoft Forms (forms.office.com, forms.cloud.microsoft, forms.microsoft.com, forms.office365.us).
const MS_FORMS = ['forms.office.com', 'forms.cloud.microsoft', 'forms.microsoft.com', 'forms.office365.us'];
function cleanFormUrl(v) {
  if (typeof v !== 'string') return null;
  let t = v.trim();
  if (!t || t.length > 1500) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(t)) t = 'https://' + t;
  let u;
  try { u = new URL(t); } catch (e) { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username || u.password || (u.port && u.port !== '443')) return null;
  u.protocol = 'https:';
  const h = u.hostname.toLowerCase();
  const ok = h === 'forms.gle' || h === 'forms.google.com' || (h === 'docs.google.com' && /^\/(a\/[^/]+\/)?forms\//.test(u.pathname)) || MS_FORMS.includes(h);
  return ok && u.href.length <= 1500 ? u.href : null;
}
function linkFor(key, l) {
  return { booth: l.booth, url: l.url, label: l.label, author: l.author, ts: l.ts, mine: l.authorKey === key };
}

// Animation playback on a model, shared by everyone: which clip (i), playing (p), looping (l), and
// where it is. While playing, 'at' is the server time when the clip was at 0 s; while paused, 'pos'
// is the paused position in seconds. Clients send pos; the server works out 'at' with its own clock.
function cleanAnim(a) {
  if (!a || typeof a !== 'object') return null;
  const i = Math.floor(Number(a.i));
  const pos = Number(a.pos);
  const out = { i: i >= 0 && i < 256 ? i : 0, p: a.p !== false, l: a.l !== false, pos: Number.isFinite(pos) && pos >= 0 ? Math.min(pos, 1e6) : 0 };
  out.at = out.p ? Date.now() - Math.round(out.pos * 1000) : null;
  return out;
}

// Section cut on a model: axis (y = horizontal, x or z = vertical), position 0-1 across the
// model's bounding box, and which side is kept. null = no cut.
function cleanCut(c) {
  if (!c || typeof c !== 'object' || !['x', 'y', 'z'].includes(c.a)) return null;
  const t = num(c.t, 1);
  return { a: c.a, t: t === null ? 0.5 : Math.min(1, Math.max(0, Math.round(t * 10000) / 10000)), f: c.f === true };
}

// Miniature site objects (tower crane, trailer, ...) that anyone can place, usually on a model.
// on: the model they sit on (their position, rotation q and scale s are then in that model's own
// space, so they move, turn and scale with it), or null for the hall floor.
function cleanQuat(q) {
  const v = vec(q, 4, 1.01);
  if (!v) return null;
  const n = Math.hypot(...v);
  return n > 0.5 ? v.map((x) => Math.round((x / n) * 100000) / 100000) : null;
}

function roomBytes(room) {
  let b = 0;
  for (const it of room.items.values()) b += it.size || 0;
  return b;
}

function roomSummary(r) {
  const live = getRoom(r.slug);
  return { slug: r.slug, name: r.name, desc: r.desc, unlisted: !!r.unlisted, createdAt: r.createdAt, online: live.clients.size, notes: live.notes.size, items: live.items.size };
}

// ---------- messaging ----------
function send(ws, msg) { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); }
function broadcast(room, msg, exceptId) {
  const data = JSON.stringify(msg);
  for (const [id, ws] of room.clients) if (id !== exceptId && ws.readyState === 1) ws.send(data);
}
function publicPeer(ws) {
  const u = ws.user;
  return { id: u.id, name: u.name, color: u.avatar.shirt, avatar: u.avatar, device: u.device, muted: u.muted, cam: !!u.cam, p: u.p, q: u.q, s: u.s | 0 };
}
function noteFor(key, admin, n) {
  const { authorKey, votes, ...rest } = n;
  return { ...rest, votes: votes.length, mine: authorKey === key, voted: votes.includes(key) };
}
function itemFor(key, slug, it) {
  const { authorKey, file, ...rest } = it;
  if (it.kind === 'portal' && registry.has(it.target)) rest.name = registry.get(it.target).name;
  return { ...rest, url: file ? `/files/${slug}/${file}` : null, mine: authorKey === key };
}

// A room shortcut ("portal") is an object with no file that takes people to another room.
function makePortal(target, p, ry, author, authorKey) {
  const reg = registry.get(target);
  return {
    id: newId(), kind: 'portal', fmt: 'portal', target, name: reg ? reg.name : target, file: null, size: 0,
    p, ry, s: 1, page: 1, author, authorKey, ts: Date.now()
  };
}

// When a room is deleted, remove shortcuts pointing to it from every other room.
function removePortalsTo(slug) {
  for (const other of registry.keys()) {
    if (other === slug) continue;
    const room = getRoom(other);
    let changed = false;
    for (const [id, it] of room.items) {
      if (it.kind === 'portal' && it.target === slug) {
        room.items.delete(id);
        broadcast(room, { type: 'item-delete', id });
        changed = true;
      }
    }
    if (changed) scheduleSave(room);
  }
}
function sendNoteToAll(room, n, type) {
  for (const ws of room.clients.values()) send(ws, { type, note: noteFor(ws.user.key, ws.user.isAdmin, n) });
}
function sendItemToAll(room, it, type) {
  for (const ws of room.clients.values()) send(ws, { type, item: itemFor(ws.user.key, room.slug, it) });
}

// ---------- HTTP ----------
const PUBLIC_DIR = path.join(__dirname, 'public');
const AFRAME_FILE = path.join(__dirname, 'node_modules', 'aframe', 'dist', 'aframe-v1.8.0.min.js');
const PDFJS_DIR = path.join(__dirname, 'node_modules', 'pdfjs-dist');
const BVH_FILE = path.join(__dirname, 'node_modules', 'three-mesh-bvh', 'build', 'index.umd.cjs');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json',
  '.obj': 'text/plain; charset=utf-8', '.pdf': 'application/pdf', '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream', '.ttf': 'font/ttf', '.ico': 'image/x-icon'
};

function json(res, code, data) {
  if (res.headersSent) return;
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
const sendJson = json;

function readJsonBody(req, limit = 8192) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

function serveFile(res, file, cache) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': cache || 'no-cache',
      'X-Content-Type-Options': 'nosniff'
    });
    fs.createReadStream(file).pipe(res);
  });
}

// The page itself is never kept by the browser (a tab brought back with Back or after a restart
// would otherwise show an old page with the new scripts), and its own scripts are tagged with
// this deploy, so a page and its scripts always come from the same version.
const BUILD = (env.RENDER_GIT_COMMIT || '').slice(0, 10) || Date.now().toString(36);
let pageHtml = null;
function servePage(res) {
  if (!pageHtml) {
    pageHtml = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8')
      .replace(/(src|href)="\/((?:app|props|components|visuals|avatar)\.js|style\.css)"/g, (m0, attr, f) => `${attr}="/${f}?v=${BUILD}"`);
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(pageHtml);
}

function csvCell(v) {
  const s = String(v == null ? '' : v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// Check that an uploaded file really is what its extension says.
async function validateUpload(file, ext) {
  const fh = await fsp.open(file, 'r');
  const head = Buffer.alloc(2048);
  const { bytesRead } = await fh.read(head, 0, 2048, 0);
  await fh.close();
  const h = head.subarray(0, bytesRead);
  if (ext === '.glb') return h.subarray(0, 4).toString('latin1') === 'glTF' ? null : 'This is not a valid .glb file.';
  if (ext === '.pdf') return h.indexOf('%PDF') >= 0 && h.indexOf('%PDF') < 1024 ? null : 'This is not a valid PDF.';
  if (ext === '.obj') {
    if (h.includes(0)) return 'This .obj file looks binary. Export OBJ as text.';
    return /^\s*(v|vn|vt|f|o|g|mtllib|usemtl|#)\s/m.test(h.toString('utf8')) ? null : 'This is not a valid .obj file.';
  }
  if (ext === '.gltf') {
    let g;
    try { g = JSON.parse(await fsp.readFile(file, 'utf8')); } catch (e) { return 'This .gltf file is not valid JSON.'; }
    const uris = [...(g.buffers || []), ...(g.images || [])].map((b) => b.uri).filter(Boolean);
    if (uris.some((u) => !String(u).startsWith('data:'))) return 'This .gltf uses separate .bin/texture files. Export or convert it as a single .glb file instead.';
    return null;
  }
  return 'Unsupported file type.';
}

// Free space on the data disk (null if the system can't tell).
async function diskFree() {
  try { const st = await fsp.statfs(DATA_DIR); return st.bavail * st.bsize; } catch (e) { return null; }
}

async function handleUpload(req, res, slug, url) {
  // A refusal is sent once the browser has finished sending the file: answering in the middle
  // of the upload makes some proxies cut the connection, and the browser then shows only a
  // vague network error instead of the reason.
  const json = (r, code, obj) => {
    if (req.complete || req.destroyed) return sendJson(r, code, obj);
    req.resume();
    req.once('end', () => sendJson(r, code, obj));
    req.once('error', () => {});
  };
  if (!registry.has(slug)) return json(res, 404, { error: 'Room not found.' });
  const room = getRoom(slug);
  const key = cleanText(req.headers['x-client-key'], 64);
  const author = cleanText(decodeURIComponent(req.headers['x-client-name'] || ''), 24) || 'Guest';
  const name = cleanText(url.searchParams.get('name'), 80) || 'upload';
  const ext = path.extname(name).toLowerCase();
  const kind = FORMATS[ext];
  if (!key) return json(res, 400, { error: 'Missing client key.' });
  if (!kind) return json(res, 415, { error: 'Supported files: .glb, .gltf (embedded), .obj, .pdf' });
  const limit = kind === 'pdf' ? MAX_PDF_BYTES : MAX_MODEL_BYTES;
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > limit) return json(res, 413, { error: `File is too large. Limit is ${Math.round(limit / MB)} MB.` });

  // Replacing an existing object keeps its booth, place and sticky notes.
  const replaceId = url.searchParams.get('replace');
  let target = null;
  let booth = null, slot = null;
  if (replaceId) {
    target = room.items.get(replaceId);
    if (!target || target.kind === 'portal') return json(res, 404, { error: 'That object no longer exists.' });
    if (!canChangeItem(slug, target, key, isAdmin(req.headers['x-admin-key']))) return json(res, 403, { error: 'Only the person who uploaded it, the room creator, or the admin can replace it.' });
    if (target.kind !== kind) return json(res, 415, { error: target.kind === 'pdf' ? 'Replace a PDF with another PDF.' : 'Replace a model with another model (.glb, .gltf or .obj).' });
  } else {
    if (room.items.size >= MAX_ITEMS_PER_ROOM) return json(res, 409, { error: 'This room has reached its object limit.' });
    // Every upload goes into a booth slot: 1 model and 3 PDFs per booth.
    const b = Math.floor(Number(url.searchParams.get('booth')));
    const wanted = url.searchParams.get('slot');
    const order = b >= 1 && b <= BOOTH_COUNT ? [b] : Array.from({ length: BOOTH_COUNT }, (_, i) => i + 1);
    for (const bb of order) {
      const options = SLOTS[kind].filter((sl) => !wanted || sl === wanted);
      const free = options.find((sl) => !slotTaken(room, bb, sl));
      if (free) { booth = bb; slot = free; break; }
    }
    if (!booth) {
      const what = kind === 'pdf' ? 'three PDFs' : 'a model';
      return json(res, 409, { error: order.length === 1 ? `Booth ${order[0]} already has ${what}. Replace or remove one first, or pick another booth.` : `Every booth already has ${what}. Replace or remove one first.` });
    }
  }
  const used = roomBytes(room) - (target ? target.size || 0 : 0); // a replaced file is deleted afterwards
  if (used + declared > MAX_ROOM_BYTES) {
    return json(res, 413, { error: `This room is full: its files take ${Math.round(used / MB)} MB of ${Math.round(MAX_ROOM_BYTES / MB)} MB. Remove a model or PDF first.` });
  }
  const free = await diskFree();
  if (free !== null && free - declared < DISK_RESERVE) {
    console.warn(`Upload refused: disk nearly full (${Math.round(free / MB)} MB free, file ${Math.round(declared / MB)} MB)`);
    return json(res, 507, { error: `The server's disk is full (${Math.round(free / MB)} MB free). Remove models or PDFs you no longer need, or give the disk more space in the Render dashboard.` });
  }

  const id = newId();
  const fileName = id + ext;
  await fsp.mkdir(filesDir(slug), { recursive: true });
  const dest = path.join(filesDir(slug), fileName);
  const tmp = dest + '.part';
  let size = 0; let aborted = false;
  const out = fs.createWriteStream(tmp);
  out.on('error', (e) => { // the disk is full or can't be written
    if (aborted) return;
    aborted = true;
    console.error('Upload write failed:', e.code || e.message);
    req.unpipe(out);
    fsp.unlink(tmp).catch(() => {});
    json(res, 507, { error: e.code === 'ENOSPC' ? 'The server\'s disk is full. Remove models or PDFs you no longer need, or give the disk more space in the Render dashboard.' : `The server could not save the file (${e.code || 'error'}).` });
  });
  req.on('aborted', () => { if (!aborted) { aborted = true; out.destroy(); fsp.unlink(tmp).catch(() => {}); } });
  req.on('data', (c) => {
    size += c.length;
    if (size > limit && !aborted) {
      aborted = true;
      out.destroy(); req.unpipe(out);
      fsp.unlink(tmp).catch(() => {});
      json(res, 413, { error: `File is too large. Limit is ${Math.round(limit / MB)} MB.` });
    }
  });
  req.pipe(out);
  out.on('finish', async () => {
    if (aborted) return;
    try {
      if (size === 0) throw new Error('The file is empty.');
      const problem = await validateUpload(tmp, ext);
      if (problem) throw new Error(problem);
      await fsp.rename(tmp, dest);
    } catch (e) {
      fsp.unlink(tmp).catch(() => {});
      return json(res, 422, { error: e.message });
    }
    const cleanName = name.replace(/\.[^.]+$/, '').slice(0, 60);
    if (target) {
      const oldFile = target.file;
      Object.assign(target, { fmt: ext.slice(1), name: cleanName, file: fileName, size, s: 1, page: 1, updated: Date.now(), updatedBy: author });
      if (oldFile && oldFile !== fileName) fsp.unlink(path.join(filesDir(slug), oldFile)).catch(() => {});
      scheduleSave(room);
      sendItemToAll(room, target, 'item-replace');
      return json(res, 200, { item: itemFor(key, slug, target) });
    }
    const p = vec((url.searchParams.get('p') || '').split(',').map(Number), 3, 80) || [0, 0, 0];
    const ry = num(Number(url.searchParams.get('ry')), 360) || 0;
    const s0 = num(Number(url.searchParams.get('s')), 20);
    const item = {
      id, kind, fmt: ext.slice(1), name: cleanName, file: fileName, size, booth, slot,
      p, ry, s: s0 && s0 >= 0.05 ? s0 : 1, page: 1, author, authorKey: key, ts: Date.now()
    };
    room.items.set(id, item);
    scheduleSave(room);
    sendItemToAll(room, item, 'item-add');
    json(res, 201, { item: itemFor(key, slug, item) });
  });
  out.on('error', () => { if (!aborted) json(res, 500, { error: 'Could not save the file.' }); });
}

// ---------- survey ranking board ----------
// The admin uploads a Microsoft Forms (or Google Forms) results export; everyone in the room sees
// the groups ranked on a display in the hall. Kept in rooms/<slug>/scoreboard.json without the
// respondents' names, emails or free-text answers (see scoreboard.js).
const boardFile = (slug) => path.join(roomDir(slug), 'scoreboard.json');
function boardOf(room) {
  if (room.board === undefined) {
    try { room.board = JSON.parse(fs.readFileSync(boardFile(room.slug), 'utf8')); } catch (e) { room.board = null; }
  }
  return room.board;
}
function boardPublic(room) {
  const b = boardOf(room);
  if (!b) return null;
  const r = scoreboard.rank(b.table, b.config);
  return { title: b.config.title || 'Group rankings', metric: b.config.metric || 'total', show: b.config.show !== false, pos: b.config.pos || null, rows: r.rows.slice(0, 20), groups: r.rows.length, responses: r.responses, at: b.at };
}
function boardAdmin(room) {
  const b = boardOf(room);
  if (!b) return null;
  return { file: b.file, at: b.at, heads: b.table.heads, kinds: b.table.kinds, config: b.config, ranking: scoreboard.rank(b.table, b.config) };
}
function sendBoard(room) {
  const pub = boardPublic(room), adm = boardAdmin(room);
  for (const ws of room.clients.values()) {
    if (!ws.user) continue;
    send(ws, { type: 'board', board: pub });
    if (ws.user.isAdmin) send(ws, { type: 'board-admin', board: adm });
  }
}
async function saveBoard(room) {
  if (room.board) { await fsp.mkdir(roomDir(room.slug), { recursive: true }); await writeJsonAtomic(boardFile(room.slug), room.board); }
  else await fsp.unlink(boardFile(room.slug)).catch(() => {});
}
function readRaw(req, limit) {
  return new Promise((resolve, reject) => {
    const parts = []; let n = 0, over = false;
    req.on('data', (c) => { n += c.length; if (n > limit) over = true; else parts.push(c); });
    req.on('end', () => (over ? reject(new Error('That file is too large (10 MB at most).')) : resolve(Buffer.concat(parts))));
    req.on('error', reject);
  });
}
async function handleBoardUpload(req, res, slug, url) {
  if (!isAdmin(req.headers['x-admin-key'])) { req.resume(); return req.once('end', () => json(res, 403, { error: 'Only the admin can upload survey results.' })); }
  const room = getRoom(slug);
  const name = cleanText(url.searchParams.get('name'), 120) || 'results';
  const ext = path.extname(name).toLowerCase();
  if (!['.xlsx', '.csv', '.tsv', '.txt'].includes(ext)) { req.resume(); return req.once('end', () => json(res, 415, { error: 'Upload the results as an Excel (.xlsx) or .csv file. In Microsoft Forms: Responses, then Open results in Excel (or Download a copy).' })); }
  try {
    const buf = await readRaw(req, 10 * MB);
    const { table, config } = await scoreboard.load(buf, ext);
    const prev = boardOf(room);
    const keep = prev && prev.config ? { metric: prev.config.metric, title: prev.config.title, show: prev.config.show, pos: prev.config.pos } : {};
    // a newer export of the same form keeps the earlier column choices
    const same = prev && prev.table && prev.table.heads.join('\u0001') === table.heads.join('\u0001');
    room.board = { file: name, at: Date.now(), table, config: { ...(same ? prev.config : config), ...keep, show: keep.show !== false } };
    await saveBoard(room);
    sendBoard(room);
    const r = scoreboard.rank(table, room.board.config);
    return json(res, 200, { ok: true, responses: r.responses, groups: r.rows.length });
  } catch (e) {
    return json(res, 422, { error: e.message || 'Could not read that file.' });
  }
}

async function deleteRoom(slug) {
  const room = rooms.get(slug);
  registry.delete(slug);
  saveRegistry();
  if (room) {
    clearTimeout(room.saveTimer);
    for (const ws of room.clients.values()) { send(ws, { type: 'room-deleted' }); ws.close(); }
    rooms.delete(slug);
  }
  removePortalsTo(slug);
  await fsp.rm(roomDir(slug), { recursive: true, force: true });
}

const server = http.createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url, 'http://x'); } catch (e) { res.writeHead(400); return res.end(); }
  let p;
  try { p = decodeURIComponent(url.pathname); } catch (e) { res.writeHead(400); return res.end(); }
  const m = req.method;

  try {
    if (p === '/healthz') { res.writeHead(200); return res.end('ok'); }

    // Problems reported by browsers (for example a PDF that won't open on a headset), so they show
    // up in the server log. Short, rate-limited, nothing personal.
    if (p === '/api/client-log' && m === 'POST') {
      const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
      const now = Date.now();
      const rl = clientLogRate.get(ip) || { n: 0, t: now };
      if (now - rl.t > 60000) { rl.n = 0; rl.t = now; }
      rl.n++; clientLogRate.set(ip, rl);
      if (rl.n <= 20) {
        const b = await readJsonBody(req, 4096).catch(() => ({}));
        const t = (v, n) => String(v == null ? '' : v).replace(/[\r\n]+/g, ' ').slice(0, n);
        console.warn(`[client] ${t(b.device, 12)} ${t(b.where, 40)}: ${t(b.msg, 300)} | ${t(b.ua, 160)}`);
      }
      res.writeHead(204); return res.end();
    }
    if (p === '/api/config') {
      const relay = await turnServers();
      return json(res, 200, {
        iceServers: relay ? relay.concat(ICE_SERVERS.filter((s) => [].concat(s.urls).some((u) => /^turns?:/.test(u)))) : ICE_SERVERS,
        relay: !!relay, noteColors: NOTE_COLORS, userColors: USER_COLORS, maxText: MAX_TEXT,
        maxModelMB: MAX_MODEL_BYTES / MB, maxPdfMB: MAX_PDF_BYTES / MB, maxRoomMB: MAX_ROOM_BYTES / MB, booths: BOOTH_COUNT, avatar: AVATAR
      });
    }

    if (p === '/api/rooms' && m === 'GET') {
      const list = [...registry.values()].filter((r) => !r.unlisted).map(roomSummary)
        .sort((a, b) => (b.online - a.online) || (a.slug === 'main' ? -1 : b.slug === 'main' ? 1 : b.createdAt - a.createdAt));
      return json(res, 200, { rooms: list });
    }

    if (p === '/api/rooms' && m === 'POST') {
      const body = await readJsonBody(req).catch(() => null);
      if (!body) return json(res, 400, { error: 'Bad request.' });
      const name = cleanText(body.name, 40);
      if (!name) return json(res, 400, { error: 'Give the room a name.' });
      if (registry.size >= MAX_ROOMS) return json(res, 409, { error: 'The room limit has been reached.' });
      const slug = uniqueSlug(name);
      const r = { slug, name, desc: cleanText(body.desc, 140), unlisted: !!body.unlisted, createdAt: Date.now(), creatorKey: cleanText(body.key, 64) };
      registry.set(slug, r);
      saveRegistry();
      // Created from inside another room: put a way back in the new room, beside the arrival spot.
      const from = cleanSlug(body.returnTo);
      if (from && from !== slug && registry.has(from)) {
        const room = getRoom(slug);
        const back = makePortal(from, [3.5, 0, 6], -90, cleanText(body.author, 24) || 'Guest', r.creatorKey);
        room.items.set(back.id, back);
        scheduleSave(room);
      }
      return json(res, 201, { room: roomSummary(r) });
    }

    const roomRoute = p.match(/^\/api\/rooms\/([a-z0-9_-]{1,40})(\/[a-z.]+)?$/);
    if (roomRoute) {
      const slug = roomRoute[1]; const sub = roomRoute[2] || '';
      const reg = registry.get(slug);
      if (!sub && m === 'GET') return reg ? json(res, 200, { room: roomSummary(reg) }) : json(res, 404, { error: 'Room not found.' });
      if (!sub && m === 'DELETE') {
        if (!reg) return json(res, 404, { error: 'Room not found.' });
        const key = req.headers['x-client-key']; const admin = req.headers['x-admin-key'];
        if (slug === 'main' && !isAdmin(admin)) return json(res, 403, { error: 'Only the admin can delete the main room.' });
        if (!isAdmin(admin) && !(reg.creatorKey && safeEq(key, reg.creatorKey))) return json(res, 403, { error: 'Only the person who created this room (or the admin) can delete it.' });
        await deleteRoom(slug);
        return json(res, 200, { ok: true });
      }
      if (sub === '/upload' && m === 'POST') return handleUpload(req, res, slug, url);
      if (sub === '/scores' && m === 'POST') return handleBoardUpload(req, res, slug, url);
      if (sub === '/heat.csv' && m === 'GET') {
        if (!isAdmin(req.headers['x-admin-key'])) return json(res, 403, { error: 'Only the admin can download heatmap data.' });
        const room = getRoom(slug);
        heatOf(room);
        // include samples not yet written to disk
        const pending = room.heatLines.join('');
        let body = '';
        try { body = await fsp.readFile(heatLog(slug), 'utf8'); } catch (e) { body = '\ufeff' + HEAT_CSV_HEAD; }
        res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="heatmap-${slug}.csv"`, 'Cache-Control': 'no-store' });
        return res.end(body + pending);
      }
      if (sub === '/notes.csv' && m === 'GET') {
        const room = getRoom(slug);
        const rows = [['id', 'text', 'author', 'color', 'votes', 'booth', 'placed_on', 'pdf_page', 'created_utc', 'updated_utc', 'x', 'y', 'z']];
        for (const n of room.notes.values()) {
          const it = n.on ? room.items.get(n.on) : null;
          rows.push([n.id, n.text, n.author, n.color, n.votes.length, it && it.booth ? it.booth : '', it ? it.name : 'room', n.pg || '',
            new Date(n.ts).toISOString(), n.updated ? new Date(n.updated).toISOString() : '', n.p[0], n.p[1], n.p[2]]);
        }
        res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="notes-${slug}.csv"` });
        return res.end('﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n'));
      }
    }

    const fileRoute = p.match(/^\/files\/([a-z0-9_-]{1,40})\/([a-f0-9]{12}\.(glb|gltf|obj|pdf))$/);
    if (fileRoute) return serveFile(res, path.join(filesDir(fileRoute[1]), fileRoute[2]), 'public, max-age=31536000, immutable');

    if (p === '/vendor/aframe.min.js') return serveFile(res, AFRAME_FILE, 'public, max-age=86400');
    if (p === '/vendor/three-mesh-bvh.js') return serveFile(res, BVH_FILE, 'public, max-age=86400');
    if (p.startsWith('/vendor/pdfjs/')) {
      const rel = p.slice('/vendor/pdfjs/'.length);
      if (!/^(legacy\/build\/pdf(\.worker)?\.min\.mjs|cmaps\/[\w.-]+|standard_fonts\/[\w.-]+)$/.test(rel)) { res.writeHead(404); return res.end(); }
      return serveFile(res, path.join(PDFJS_DIR, rel), 'public, max-age=86400');
    }

    if (m !== 'GET' && m !== 'HEAD') { res.writeHead(405); return res.end(); }
    if (p === '/' || p === '/index.html') return servePage(res);
    const file = path.normalize(path.join(PUBLIC_DIR, p));
    if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end(); }
    // avatar models (about 1 MB) are kept by the browser for a day
    return serveFile(res, file, p.startsWith('/avatars/') ? 'public, max-age=86400' : undefined);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) json(res, 500, { error: 'Server error.' });
  }
});

// ---------- WebSocket ----------
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 32 * 1024 });

wss.on('connection', (ws, req) => {
  const url = new URL(req.url, 'http://x');
  const slug = cleanSlug(url.searchParams.get('room')) || 'main';
  if (!registry.has(slug)) {
    // A link to a room nobody created yet: create it as an unlisted room.
    if (registry.size >= MAX_ROOMS) { send(ws, { type: 'error', code: 'no_room', message: 'Room not found.' }); return ws.close(); }
    registry.set(slug, { slug, name: slug, desc: '', unlisted: true, createdAt: Date.now(), creatorKey: '' });
    saveRegistry();
  }
  const room = getRoom(slug);
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw); } catch (e) { return; }
    if (!m || typeof m.type !== 'string') return;
    if (!rooms.has(slug)) return; // room was deleted

    if (!ws.user) {
      if (m.type !== 'hello') return;
      if (room.clients.size >= MAX_USERS_PER_ROOM) {
        send(ws, { type: 'error', code: 'room_full', message: `This room is full (${MAX_USERS_PER_ROOM} people). Try another room.` });
        return ws.close();
      }
      const id = newId();
      const key = cleanText(m.key, 64) || newId();
      ws.user = {
        id, key,
        name: cleanText(m.name, 24) || 'Guest',
        avatar: cleanAvatar(m.avatar, pickColor(m.color, USER_COLORS, USER_COLORS[room.clients.size % USER_COLORS.length])),
        device: cleanText(m.device, 12) || 'desktop',
        muted: m.muted !== false,
        cam: m.cam === true,
        isAdmin: isAdmin(m.admin),
        p: [0, 1.6, 4], q: [0, 0, 0, 1]
      };
      room.clients.set(id, ws);
      const reg = registry.get(slug);
      send(ws, {
        type: 'welcome', id, isAdmin: ws.user.isAdmin, now: Date.now(),
        room: { slug, name: reg.name, desc: reg.desc, unlisted: !!reg.unlisted, mine: !!(reg.creatorKey && reg.creatorKey === key) },
        peers: [...room.clients.values()].filter((c) => c !== ws).map(publicPeer),
        items: [...room.items.values()].map((it) => itemFor(key, slug, it)),
        links: [...room.links.values()].map((l) => linkFor(key, l)),
        props: [...room.props.values()],
        board: boardPublic(room), boardAdmin: ws.user.isAdmin ? boardAdmin(room) : undefined,
        heatRec: heatPublic(heatOf(room)), heat: ws.user.isAdmin ? heatState(heatOf(room)) : undefined,
        notes: [...room.notes.values()].map((n) => noteFor(key, ws.user.isAdmin, n))
      });
      broadcast(room, { type: 'peer-join', peer: publicPeer(ws) }, id);
      return;
    }

    const u = ws.user;
    switch (m.type) {
      case 'pose': {
        const pp = vec(m.p, 3, 500); const q = vec(m.q, 4, 2);
        if (!pp || !q) return;
        // s: how they move (0 on the ground, 1 sprinting, 2 in the air, 3 flying), for the avatar's animation
        const st = Number.isInteger(m.s) && m.s >= 0 && m.s <= 3 ? m.s : 0;
        u.p = pp; u.q = q; u.s = st;
        broadcast(room, { type: 'pose', id: u.id, p: pp, q, s: st }, u.id);
        break;
      }
      case 'profile': {
        if (typeof m.muted === 'boolean') u.muted = m.muted;
        if (typeof m.cam === 'boolean') u.cam = m.cam;
        if (m.name != null) u.name = cleanText(m.name, 24) || u.name;
        if (m.avatar != null) u.avatar = cleanAvatar(m.avatar, u.avatar.shirt);
        broadcast(room, { type: 'peer-update', peer: publicPeer(ws) }, u.id);
        break;
      }
      case 'speaking':
        broadcast(room, { type: 'speaking', id: u.id, on: !!m.on }, u.id);
        break;

      case 'note-add': {
        const n = m.note || {};
        const text = cleanText(n.text, MAX_TEXT);
        const pp = vec(n.p, 3, 5000); const q = vec(n.q, 4, 2);
        if (!text || !pp || !q) return;
        const on = n.on && room.items.has(n.on) ? n.on : null;
        if (room.notes.size >= MAX_NOTES_PER_ROOM) return send(ws, { type: 'error', code: 'too_many_notes', message: 'This room has reached its note limit.' });
        const note = {
          id: newId(), text, p: pp, q, on,
          pg: on && room.items.get(on).kind === 'pdf' ? Math.max(1, Math.min(10000, Math.floor(Number(n.pg) || 1))) : null,
          color: pickColor(n.color, NOTE_COLORS, NOTE_COLORS[0]),
          author: u.name, authorKey: u.key, ts: Date.now(), updated: 0, votes: []
        };
        room.notes.set(note.id, note);
        scheduleSave(room);
        sendNoteToAll(room, note, 'note-add');
        break;
      }
      case 'note-update': {
        const note = room.notes.get(m.id);
        if (!note || (note.authorKey !== u.key && !u.isAdmin)) return;
        if (m.text != null) { const t = cleanText(m.text, MAX_TEXT); if (t) note.text = t; }
        if (m.color != null) note.color = pickColor(m.color, NOTE_COLORS, note.color);
        note.updated = Date.now();
        scheduleSave(room);
        sendNoteToAll(room, note, 'note-update');
        break;
      }
      case 'note-vote': {
        const note = room.notes.get(m.id);
        if (!note) return;
        const i = note.votes.indexOf(u.key);
        if (i >= 0) note.votes.splice(i, 1); else note.votes.push(u.key);
        scheduleSave(room);
        sendNoteToAll(room, note, 'note-update');
        break;
      }
      case 'note-delete': {
        const note = room.notes.get(m.id);
        if (!note || (note.authorKey !== u.key && !u.isAdmin)) return;
        room.notes.delete(note.id);
        scheduleSave(room);
        broadcast(room, { type: 'note-delete', id: note.id });
        break;
      }

      // Shared objects: anyone in the room can move, turn, resize, or flip pages.
      case 'item-update': {
        const it = room.items.get(m.id);
        if (!it) return;
        const pp = vec(m.p, 3, 80); if (pp) it.p = pp;
        const ry = num(m.ry, 100000); if (ry !== null) it.ry = ((ry % 360) + 360) % 360;
        // tilt from grabbing it freely in VR (degrees, applied after the turn ry)
        for (const k of ['rx', 'rz']) { const a = num(m[k], 100000); if (a !== null) it[k] = Math.round((((a + 180) % 360 + 360) % 360 - 180) * 10) / 10; }
        const s = num(m.s, 1000); if (s !== null && s >= 0.0005) it.s = Math.round(s * 100000) / 100000;
        const pg = num(m.page, 10000); if (pg !== null && pg >= 1) it.page = Math.floor(pg);
        if (m.cut !== undefined && it.kind === 'model') it.cut = cleanCut(m.cut);
        if (m.anim !== undefined && it.kind === 'model') it.anim = cleanAnim(m.anim);
        scheduleSave(room);
        broadcast(room, { type: 'item-update', item: { id: it.id, p: it.p, ry: it.ry, rx: it.rx || 0, rz: it.rz || 0, s: it.s, page: it.page, cut: it.cut || null, anim: it.anim || null, by: u.name } });
        break;
      }
      // A Google or Microsoft Forms link on a booth sign. Anyone can add one to a booth that has none; changing
      // or removing it is for whoever added it, the room creator or the admin. all: every booth
      // (room creator or admin only).
      case 'booth-link': {
        const reg = registry.get(slug);
        const owner = u.isAdmin || !!(reg && reg.creatorKey && reg.creatorKey === u.key);
        const n = Math.floor(Number(m.booth));
        const targets = m.all === true ? Array.from({ length: BOOTH_COUNT }, (_, i) => i + 1) : [n];
        if (m.all === true && !owner) return send(ws, { type: 'error', message: 'Only the room creator or the admin can set a link on every booth.' });
        if (!targets.every((b) => b >= 1 && b <= BOOTH_COUNT)) return;
        const remove = m.url == null || m.url === '';
        const url = remove ? null : cleanFormUrl(m.url);
        if (!remove && !url) return send(ws, { type: 'error', message: 'That is not a Google Forms or Microsoft Forms link. Copy the share link from the form (forms.gle/..., docs.google.com/forms/..., forms.office.com/... or forms.cloud.microsoft/...).' });
        const label = cleanText(m.label, 40) || 'Feedback form';
        const changed = [];
        for (const b of targets) {
          const cur = room.links.get(b);
          if (cur && !canManage(slug, cur, u.key, u.isAdmin)) {
            if (m.all !== true) return send(ws, { type: 'error', message: 'Only the person who added this link, the room creator, or the admin can change it.' });
            continue;
          }
          if (remove) { if (cur) { room.links.delete(b); changed.push({ booth: b }); } }
          else { const l = { booth: b, url, label, author: u.name, authorKey: u.key, ts: Date.now() }; room.links.set(b, l); changed.push(l); }
        }
        if (!changed.length) return;
        scheduleSave(room);
        for (const c of room.clients.values()) {
          send(c, { type: 'booth-links', by: u.name, byMe: c === ws, links: changed.map((l) => (l.url ? linkFor(c.user.key, l) : { booth: l.booth, url: null })) });
        }
        break;
      }
      // research heatmaps: recording samples from everyone, controls and data for the admin only
      case 'heat-gaze': addGaze(room, u, m); break;
      case 'heat-control': {
        if (!u.isAdmin) return send(ws, { type: 'error', message: 'Only the admin can control heatmap recording.' });
        const heat = heatOf(room);
        const was = heat.rec.pos || heat.rec.gaze;
        for (const k of ['pos', 'gaze', 'self']) if (typeof m[k] === 'boolean') heat.rec[k] = m[k];
        const now = heat.rec.pos || heat.rec.gaze;
        if (now && !was) heat.rec.since = Date.now();
        if (!now) heat.rec.since = null;
        saveHeatSoon(room);
        sendHeatState(room);
        break;
      }
      case 'heat-get': {
        if (!u.isAdmin) return;
        const heat = heatOf(room);
        send(ws, { type: 'heat-data', state: heatState(heat), pos: heat.pos, pdf: heat.pdf, model: heat.model, world: heat.world, cells: { pos: HEAT_POS_CELL, world: HEAT_WORLD_CELL, pdf: HEAT_PDF_GRID } });
        break;
      }
      case 'board-config': {
        if (!u.isAdmin) return send(ws, { type: 'error', message: 'Only the admin can change the ranking board.' });
        const b = boardOf(room);
        if (!b) return;
        b.config = scoreboard.cleanConfig(b.table, b.config, m);
        saveBoard(room).catch(() => {});
        sendBoard(room);
        break;
      }
      case 'board-clear': {
        if (!u.isAdmin) return send(ws, { type: 'error', message: 'Only the admin can remove the survey results.' });
        room.board = null;
        saveBoard(room).catch(() => {});
        sendBoard(room);
        break;
      }
      case 'heat-wipe': {
        if (!u.isAdmin) return send(ws, { type: 'error', message: 'Only the admin can wipe heatmaps.' });
        const heat = heatOf(room);
        room.heat = emptyHeat(heat.rec);
        if (room.heat.rec.since) room.heat.rec.since = Date.now();
        room.heatLines = [];
        clearTimeout(room.heatTimer); room.heatTimer = null;
        fsp.unlink(heatLog(slug)).catch(() => {}).then(() => saveHeatSoon(room));
        sendHeatState(room);
        send(ws, { type: 'heat-wiped' });
        break;
      }
      case 'prop-add': {
        if (!PROP_TYPES.includes(m.t)) return;
        if (room.props.size >= MAX_PROPS_PER_ROOM) return send(ws, { type: 'error', message: 'This room has reached its limit of site objects.' });
        const on = typeof m.on === 'string' && room.items.has(m.on) && room.items.get(m.on).kind === 'model' ? m.on : null;
        const pp = vec(m.p, 3, on ? 100000 : 80);
        const q = cleanQuat(m.q) || [0, 0, 0, 1];
        const sc = num(m.s, 1000);
        if (!pp) return;
        const pr = { id: newId(), t: m.t, on, p: pp, q, s: sc !== null && sc >= 0.0001 ? Math.round(sc * 100000) / 100000 : 1, author: u.name, ts: Date.now() };
        room.props.set(pr.id, pr);
        scheduleSave(room);
        broadcast(room, { type: 'prop-add', prop: pr, by: u.id });
        break;
      }
      case 'prop-update': {
        const pr = room.props.get(m.id);
        if (!pr) return;
        const pp = vec(m.p, 3, pr.on ? 100000 : 80); if (pp) pr.p = pp;
        const q = cleanQuat(m.q); if (q) pr.q = q;
        const sc = num(m.s, 1000); if (sc !== null && sc >= 0.0001) pr.s = Math.round(sc * 100000) / 100000;
        scheduleSave(room);
        broadcast(room, { type: 'prop-update', prop: { id: pr.id, p: pr.p, q: pr.q, s: pr.s } });
        break;
      }
      case 'prop-delete': {
        if (!room.props.delete(m.id)) return;
        scheduleSave(room);
        broadcast(room, { type: 'prop-delete', id: m.id });
        break;
      }
      case 'portal-add': {
        const target = cleanSlug(m.target);
        if (!target || target === slug || !registry.has(target)) return send(ws, { type: 'error', message: 'That room does not exist.' });
        if (room.items.size >= MAX_ITEMS_PER_ROOM) return send(ws, { type: 'error', message: 'This room has reached its object limit.' });
        const pp = vec(m.p, 3, 50) || [0, 0, 0];
        const ry = num(m.ry, 360) || 0;
        const portal = makePortal(target, pp, ry, u.name, u.key);
        room.items.set(portal.id, portal);
        scheduleSave(room);
        sendItemToAll(room, portal, 'item-add');
        break;
      }
      case 'item-delete': {
        const it = room.items.get(m.id);
        if (!it || !canChangeItem(slug, it, u.key, u.isAdmin)) return send(ws, { type: 'error', message: 'Only the person who made this doorway, the room creator, or the admin can remove it.' });
        room.items.delete(it.id);
        for (const [nid, n] of room.notes) if (n.on === it.id) room.notes.delete(nid);
        for (const [pid, pr] of room.props) if (pr.on === it.id) { room.props.delete(pid); broadcast(room, { type: 'prop-delete', id: pid }); }
        if (it.file) fsp.unlink(path.join(filesDir(slug), it.file)).catch(() => {});
        scheduleSave(room);
        broadcast(room, { type: 'item-delete', id: it.id });
        break;
      }

      case 'signal': {
        const target = room.clients.get(m.to);
        if (!target || !m.data) return;
        send(target, { type: 'signal', from: u.id, data: m.data });
        break;
      }
      default: break;
    }
  });

  ws.on('close', () => {
    if (!ws.user) return;
    room.clients.delete(ws.user.id);
    broadcast(room, { type: 'peer-leave', id: ws.user.id });
  });
});

setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    try { ws.ping(); } catch (e) { /* ignore */ }
  }
}, 30000);

server.listen(PORT, () => { console.log(`VR Sticky Notes running on http://localhost:${PORT}`); tidyFiles(); });

// At start: delete half-finished uploads and files that no object uses any more (left behind by
// an interrupted upload or a replace), then log how full the disk is.
async function tidyFiles() {
  let freed = 0, total = 0;
  let slugs = [];
  try { slugs = await fsp.readdir(ROOMS_DIR); } catch (e) { /* no rooms yet */ }
  for (const slug of slugs) {
    let names;
    try { names = await fsp.readdir(filesDir(slug)); } catch (e) { continue; }
    let used = null;
    try { used = new Set((JSON.parse(await fsp.readFile(path.join(roomDir(slug), 'state.json'), 'utf8')).items || []).map((it) => it.file).filter(Boolean)); } catch (e) { /* unreadable: delete nothing but .part */ }
    if (rooms.has(slug)) for (const it of rooms.get(slug).items.values()) if (it.file && used) used.add(it.file);
    for (const n of names) {
      const f = path.join(filesDir(slug), n);
      let st; try { st = await fsp.stat(f); } catch (e) { continue; }
      const stale = n.endsWith('.part') ? Date.now() - st.mtimeMs > 10 * 60 * 1000 : used && !used.has(n);
      if (stale) { await fsp.unlink(f).catch(() => {}); freed += st.size; } else total += st.size;
    }
  }
  const free = await diskFree();
  console.log(`Uploaded files: ${Math.round(total / MB)} MB${freed ? `, removed ${Math.round(freed / MB)} MB of leftovers` : ''}${free !== null ? `; disk free: ${Math.round(free / MB)} MB` : ''}`);
}
