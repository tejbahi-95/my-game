const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Server } = require('socket.io');
const app = express();
const server = http.createServer(app);
const io = new Server(server);

// find map.glb (inside public, or in the main folder)
const mapPath = [
  path.join(__dirname, 'public', 'map.glb'),
  path.join(__dirname, 'map.glb')
].find((p) => fs.existsSync(p));
const USE_MAP = !!mapPath;
if (mapPath) app.get('/map.glb', (req, res) => res.sendFile(mapPath));

app.use(express.static('public'));

const MAP = 300;;
const players = {};
let wallId = 0;
const built = [];
const boxes = USE_MAP ? [] : [
  { x: 20, z: 20, w: 12, d: 12, h: 8 },
  { x: -30, z: 10, w: 10, d: 16, h: 8 },
  { x: 0, z: -40, w: 16, d: 8, h: 8 },
  { x: 40, z: -30, w: 8, d: 8, h: 8 },
  { x: -40, z: -40, w: 12, d: 12, h: 8 },
  { x: -15, z: 40, w: 6, d: 6, h: 5 }
];
boxes.forEach((b, i) => (b.id = -(i + 1)));
let storm = MAP;;
let stormHold = 0;

const pub1 = (p) => ({ id: p.id, name: p.name, x: p.x, y: p.y, z: p.z, ry: p.ry, hp: p.hp, dead: p.dead });
const pubAll = () => Object.values(players).map(pub1);

function inBox(x, z, m) {
  return boxes.some((b) => Math.abs(x - b.x) < b.w / 2 + m && Math.abs(z - b.z) < b.d / 2 + m);
}
function spawn() {
  for (let i = 0; i < 50; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = Math.random() * Math.min(storm * 0.8, MAP);
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (!inBox(x, z, 2)) return { x, z };
  }
  return { x: 0, z: 0 };
}
function sendBoard() {
  io.emit('board', Object.values(players).sort((a, b) => b.kills - a.kills).slice(0, 5).map((p) => ({ name: p.name, kills: p.kills })));
}
function rayBox(o, d, b) {
  const mn = [b.x - b.w / 2, 0, b.z - b.d / 2];
  const mx = [b.x + b.w / 2, b.h, b.z + b.d / 2];
  const oo = [o.x, o.y, o.z], dd = [d.x, d.y, d.z];
  let tmin = 0, tmax = 1e9;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(dd[i]) < 1e-8) {
      if (oo[i] < mn[i] || oo[i] > mx[i]) return null;
    } else {
      let t1 = (mn[i] - oo[i]) / dd[i], t2 = (mx[i] - oo[i]) / dd[i];
      if (t1 > t2) { const t = t1; t1 = t2; t2 = t; }
      tmin = Math.max(tmin, t1);
      tmax = Math.min(tmax, t2);
      if (tmin > tmax) return null;
    }
  }
  return tmin;
}
function raySphere(o, d, c, r) {
  const ox = o.x - c.x, oy = o.y - c.y, oz = o.z - c.z;
  const b = ox * d.x + oy * d.y + oz * d.z;
  const cc = ox * ox + oy * oy + oz * oz - r * r;
  const disc = b * b - cc;
  if (disc < 0) return null;
  const t = -b - Math.sqrt(disc);
  return t >= 0 ? t : null;
}
function damage(v, amt, killer) {
  if (v.dead) return;
  v.hp -= amt;
  io.emit('hp', { id: v.id, hp: Math.max(0, v.hp) });
  if (v.hp <= 0) {
    v.dead = true;
    v.hp = 0;
    if (killer && killer !== v) killer.kills++;
    io.emit('dead', { id: v.id, by: killer ? killer.name : 'the storm' });
    sendBoard();
    setTimeout(() => {
      if (!players[v.id]) return;
      const s = spawn();
      v.x = s.x; v.z = s.z; v.y = 0; v.hp = 100; v.dead = false;
      io.emit('respawn', { id: v.id, x: v.x, z: v.z });
      io.emit('hp', { id: v.id, hp: 100 });
    }, 3000);
  }
}

io.on('connection', (socket) => {
  const name = String(socket.handshake.query.name || 'Player').slice(0, 12);
  const s = spawn();
  const p = { id: socket.id, name, x: s.x, y: 0, z: s.z, ry: 0, hp: 100, dead: false, kills: 0, lastShot: 0, lastBuild: 0 };
  players[socket.id] = p;
  socket.emit('init', { id: socket.id, players: pubAll(), boxes, storm, map: MAP });
  socket.broadcast.emit('join', pub1(p));
  sendBoard();

  socket.on('move', (d) => {
    if (p.dead || !d) return;
    const x = +d.x, y = +d.y, z = +d.z, ry = +d.ry;
    if (![x, y, z, ry].every(Number.isFinite)) return;
    p.x = Math.max(-MAP, Math.min(MAP, x));
    p.y = Math.max(0, Math.min(400, y));;
    p.z = Math.max(-MAP, Math.min(MAP, z));
    p.ry = ry;
    socket.broadcast.emit('move', { id: p.id, x: p.x, y: p.y, z: p.z, ry: p.ry });
  });

  socket.on('shoot', (d) => {
    const now = Date.now();
    if (p.dead || !d || now - p.lastShot < 200) return;
    let dx = +d.dx, dy = +d.dy, dz = +d.dz;
    const len = Math.hypot(dx, dy, dz);
    if (!len || !Number.isFinite(len)) return;
    p.lastShot = now;
    dx /= len; dy /= len; dz /= len;
    const o = { x: p.x, y: p.y + 1.6, z: p.z };
    const dir = { x: dx, y: dy, z: dz };
    let bestT = 100;
    for (const b of boxes) {
      const t = rayBox(o, dir, b);
      if (t !== null && t < bestT) bestT = t;
    }
    let best = null, dmg = 0;
    for (const q of Object.values(players)) {
      if (q === p || q.dead) continue;
      const parts = [[0.5, 0.6, 20], [1.2, 0.6, 20], [1.9, 0.4, 40]];
      for (const [h, r, dm] of parts) {
        const t = raySphere(o, dir, { x: q.x, y: q.y + h, z: q.z }, r);
        if (t !== null && t < bestT) { bestT = t; best = q; dmg = dm; }
      }
    }
    io.emit('shot', { ox: o.x, oy: o.y, oz: o.z, ex: o.x + dx * bestT, ey: o.y + dy * bestT, ez: o.z + dz * bestT });
    if (best) damage(best, dmg, p);
  });

  socket.on('build', (d) => {
    const now = Date.now();
    if (p.dead || !d || now - p.lastBuild < 300) return;
    const x = Math.round(+d.x / 4) * 4, z = Math.round(+d.z / 4) * 4;
    if (!Number.isFinite(x) || !Number.isFinite(z) || Math.abs(x) > MAP || Math.abs(z) > MAP) return;
    if (Math.hypot(x - p.x, z - p.z) > 10) return;
    p.lastBuild = now;
    const b = d.rot ? { x, z, w: 0.5, d: 4, h: 3 } : { x, z, w: 4, d: 0.5, h: 3 };
    b.id = ++wallId;
    if (built.length >= 100) {
      const old = built.shift();
      boxes.splice(boxes.indexOf(old), 1);
      io.emit('unbox', old.id);
    }
    built.push(b);
    boxes.push(b);
    io.emit('box', b);
  });

  socket.on('disconnect', () => {
    delete players[socket.id];
    io.emit('leave', socket.id);
    sendBoard();
  });
});

setInterval(() => {
  if (storm > 20) { storm -= MAP / 200; stormHold = 0; }
  else { stormHold++; if (stormHold > 20) { storm = 100; stormHold = 0; } }
  io.emit('storm', storm);
  for (const p of Object.values(players)) {
    if (!p.dead && Math.hypot(p.x, p.z) > storm) damage(p, 3, null);
  }
}, 1000);

server.listen(process.env.PORT || 3000, '0.0.0.0', () => console.log('running'));
