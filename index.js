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

const MAP = 95;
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
let storm = 100;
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
  const name = String(socket.handshake.
