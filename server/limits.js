// Límites contra abuso: frecuencia de eventos por conexión y conexiones simultáneas por IP.

// [eventos por segundo, ráfaga máxima]. El cliente envía `input` como mucho ~20 veces por segundo.
const RATES = { input: [40, 60], action: [20, 30], 'net:ping': [2, 5], default: [4, 12] };
// Si una conexión supera esta cantidad de eventos descartados seguidos, se corta
const MAX_DROPPED = 300;

export const MAX_CONN_PER_IP = Number(process.env.MAX_CONN_PER_IP || 10);

// Detrás de un proxy (Render, Railway, Fly…) la IP real llega en X-Forwarded-For
export function clientIp(socket) {
  if (process.env.TRUST_PROXY) {
    const fwd = socket.handshake.headers['x-forwarded-for'];
    if (fwd) return String(fwd).split(',')[0].trim();
  }
  return socket.handshake.address;
}

export function limitConnections(io) {
  const count = new Map();
  io.use((socket, next) => {
    const ip = clientIp(socket);
    const n = count.get(ip) || 0;
    if (n >= MAX_CONN_PER_IP) return next(new Error('Demasiadas conexiones desde tu red.'));
    count.set(ip, n + 1);
    socket.once('disconnect', () => {
      const left = (count.get(ip) || 1) - 1;
      if (left > 0) count.set(ip, left); else count.delete(ip);
    });
    next();
  });
}

// Cubeta de fichas por tipo de evento: lo que excede el límite se descarta en silencio
export function rateLimit(socket) {
  const buckets = new Map();
  let dropped = 0;
  socket.use(([event], next) => {
    const [rate, burst] = RATES[event] || RATES.default;
    const key = RATES[event] ? event : 'default';
    const now = Date.now();
    const b = buckets.get(key) || { tokens: burst, at: now };
    b.tokens = Math.min(burst, b.tokens + ((now - b.at) / 1000) * rate);
    b.at = now;
    buckets.set(key, b);
    if (b.tokens >= 1) { b.tokens -= 1; dropped = 0; return next(); }
    if (++dropped > MAX_DROPPED) socket.disconnect(true);
  });
}
