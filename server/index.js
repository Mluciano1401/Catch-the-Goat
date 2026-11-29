import express from 'express';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { RoomManager } from './rooms.js';
import { limitConnections } from './limits.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(express.static(path.join(__dirname, '..', 'client')));
app.use('/vendor/three', express.static(path.join(__dirname, '..', 'node_modules', 'three', 'build')));
app.use('/shared', express.static(path.join(__dirname, '..', 'shared')));
app.get('/health', (_req, res) => res.json({ ok: true }));

const server = http.createServer(app);
// Los mensajes del juego son pequeños: 16 KB sobra y evita paquetes enormes
const io = new Server(server, { maxHttpBufferSize: 16 * 1024 });
limitConnections(io);
const rooms = new RoomManager(io);

// Métricas básicas en JSON. Con METRICS_TOKEN definido, hay que pasar ?token=…
app.get('/metrics', (req, res) => {
  const token = process.env.METRICS_TOKEN;
  if (token && req.query.token !== token) return res.status(403).json({ error: 'token inválido' });
  res.json(rooms.metricsSnapshot());
});

// Al apagar (Render y otros envían SIGTERM) se guarda el ranking antes de salir
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => { rooms.ranking.save(); process.exit(0); });
}

const PORT = Number(process.env.PORT || 3000);
server.listen(PORT, () => {
  console.log(`\n  Atrapa al Objetivo corriendo en:`);
  console.log(`    Local:  http://localhost:${PORT}`);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list || []) {
      if (ni.family === 'IPv4' && !ni.internal) console.log(`    Red:    http://${ni.address}:${PORT}   (compártelo con tus amigos en la misma red)`);
    }
  }
  console.log('');
});
