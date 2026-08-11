/**
 * DriveVolt OCPP 1.6-J Central System — Test Server
 * -------------------------------------------------
 * Runs on any WebSocket-capable host (Render free tier, Railway, VPS...).
 *
 *   Charger endpoint  :  wss://<host>/ocpp/<chargePointId>   (subprotocol ocpp1.6)
 *   Dashboard live    :  Socket.io (default path /socket.io)
 *   Remote commands   :  POST /api/commands  { chargePointId, action, payload }
 *   Health check      :  GET  /health
 *
 * Fully self-contained: Express + ws + Socket.io. No database required.
 */

const http = require('http');
const express = require('express');
const cors = require('cors');
const { Server: SocketIOServer } = require('socket.io');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 10000;

// ---------------------------------------------------------------------------
// In-memory store
// ---------------------------------------------------------------------------
const connections = new Map(); // chargePointId -> connection object
let messages = [];
let transactionCounter = 1;
let totalMessagesEver = 0;
let totalConnectionsEver = 0;
const startTime = new Date();
const MAX_MESSAGES = 500;

function serializeConnection(c) {
  return {
    chargePointId: c.chargePointId,
    connectedAt: c.connectedAt.toISOString(),
    status: c.status,
    vendor: c.vendor,
    model: c.model,
    serialNumber: c.serialNumber,
    firmwareVersion: c.firmwareVersion,
    chargePointSerialNumber: c.chargePointSerialNumber,
    iccid: c.iccid,
    imsi: c.imsi,
    meterType: c.meterType,
    meterSerialNumber: c.meterSerialNumber,
    ip: c.ip,
    totalMessages: c.totalMessages,
    lastHeartbeat: c.lastHeartbeat ? c.lastHeartbeat.toISOString() : null,
    connectorStatuses: c.connectorStatuses,
    currentTransactionId: c.currentTransactionId,
  };
}

function getStats() {
  return {
    connectedChargers: connections.size,
    totalMessagesReceived: totalMessagesEver,
    totalConnectionsEver,
    uptimeSeconds: Math.floor((Date.now() - startTime.getTime()) / 1000),
    startTime: startTime.toISOString(),
  };
}

function addMessage(msg) {
  const full = {
    ...msg,
    id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    timestamp: new Date(),
  };
  messages.push(full);
  totalMessagesEver++;
  if (messages.length > MAX_MESSAGES) messages = messages.slice(-MAX_MESSAGES);
  const conn = connections.get(msg.chargePointId);
  if (conn) conn.totalMessages++;
  return full;
}

function serializeMessage(m) {
  return {
    id: m.id,
    chargePointId: m.chargePointId,
    direction: m.direction,
    messageType: m.messageType,
    action: m.action,
    payload: m.payload,
    uniqueId: m.uniqueId,
    timestamp: m.timestamp.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Express app (health + commands + tiny status page)
// ---------------------------------------------------------------------------
const app = express();
app.use(cors({ origin: '*' }));
app.use(express.json());

app.get('/health', (req, res) => {
  res.json({ ok: true, service: 'drivevolt-ocpp', ...getStats() });
});

app.get('/', (req, res) => {
  const stats = getStats();
  const list = Array.from(connections.values())
    .map((c) => `<li><b>${c.chargePointId}</b> — ${c.status} (${c.vendor || 'unknown vendor'} ${c.model || ''}) · ${c.totalMessages} msgs</li>`)
    .join('') || '<li style="color:#888">No chargers connected yet.</li>';
  res.send(`<!doctype html><html><head><meta charset="utf-8"><title>DriveVolt OCPP Server</title>
    <meta http-equiv="refresh" content="5">
    <style>body{background:#0b1220;color:#e5edff;font-family:system-ui,Segoe UI,Arial;margin:0;padding:40px}
    .card{max-width:760px;margin:0 auto;background:#111a2e;border:1px solid #22304d;border-radius:14px;padding:28px}
    h1{margin:0 0 4px;font-size:22px}.sub{color:#7fd1a8;font-size:13px;margin-bottom:20px}
    .grid{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin:18px 0}
    .stat{background:#0b1220;border:1px solid #22304d;border-radius:10px;padding:12px;text-align:center}
    .stat b{display:block;font-size:22px;color:#5ea0ff}.stat span{font-size:11px;color:#8aa0c6}
    code{background:#0b1220;border:1px solid #22304d;border-radius:6px;padding:2px 6px;color:#7fd1a8}
    ul{line-height:1.9}</style></head><body>
    <div class="card"><h1>&#9889; DriveVolt OCPP 1.6-J Test Server</h1>
    <div class="sub">Online &middot; WebSocket-capable &middot; ready for chargers</div>
    <div class="grid">
      <div class="stat"><b>${stats.connectedChargers}</b><span>CONNECTED</span></div>
      <div class="stat"><b>${stats.totalMessagesReceived}</b><span>MESSAGES</span></div>
      <div class="stat"><b>${stats.totalConnectionsEver}</b><span>SESSIONS</span></div>
      <div class="stat"><b>${stats.uptimeSeconds}s</b><span>UPTIME</span></div>
    </div>
    <p>Charger endpoint:<br><code>wss://${req.headers.host}/ocpp/&lt;chargePointId&gt;</code></p>
    <p>OCPP subprotocol: <code>ocpp1.6</code></p>
    <h3>Connected chargers</h3><ul>${list}</ul>
    </div></body></html>`);
});

// ---------------------------------------------------------------------------
// HTTP + Socket.io + WebSocket servers
// ---------------------------------------------------------------------------
const httpServer = http.createServer(app);

const io = new SocketIOServer(httpServer, {
  cors: { origin: '*' },
  transports: ['polling', 'websocket'],
});

io.on('connection', (socket) => {
  console.log('[Socket.io] Dashboard connected:', socket.id);
  socket.emit('ocpp:chargers', Array.from(connections.values()).map(serializeConnection));
  socket.emit('ocpp:stats', getStats());
  socket.emit('ocpp:messageHistory', messages.slice(-100).map(serializeMessage));
  socket.on('disconnect', () => console.log('[Socket.io] Dashboard disconnected:', socket.id));
});

// ---------------------------------------------------------------------------
// OCPP message handling
// ---------------------------------------------------------------------------
function handleOcppMessage(chargePointId, raw) {
  let parsed;
  try { parsed = JSON.parse(raw); } catch { console.error('[OCPP] Invalid JSON from', chargePointId); return; }
  if (!Array.isArray(parsed) || parsed.length < 3) { console.error('[OCPP] Bad format from', chargePointId); return; }

  const messageTypeId = parsed[0];
  const uniqueId = parsed[1];

  const inMsg = addMessage({
    chargePointId,
    direction: 'IN',
    messageType: messageTypeId,
    action: messageTypeId === 2 ? parsed[2] : null,
    payload: messageTypeId === 2 ? parsed[3] : parsed[2],
    uniqueId,
  });
  io.emit('ocpp:message', serializeMessage(inMsg));

  const conn = connections.get(chargePointId);
  if (!conn) return;

  if (messageTypeId === 2) {
    const action = parsed[2];
    const payload = parsed[3] || {};
    let response;

    switch (action) {
      case 'BootNotification':
        conn.vendor = payload.chargePointVendor ?? null;
        conn.model = payload.chargePointModel ?? null;
        conn.serialNumber = payload.chargePointSerialNumber ?? null;
        conn.firmwareVersion = payload.firmwareVersion ?? null;
        conn.chargePointSerialNumber = payload.chargePointSerialNumber ?? null;
        conn.iccid = payload.iccid ?? null;
        conn.imsi = payload.imsi ?? null;
        conn.meterType = payload.meterType ?? null;
        conn.meterSerialNumber = payload.meterSerialNumber ?? null;
        conn.status = 'Accepted';
        response = [3, uniqueId, { status: 'Accepted', currentTime: new Date().toISOString(), interval: 300 }];
        break;
      case 'Heartbeat':
        conn.lastHeartbeat = new Date();
        response = [3, uniqueId, { currentTime: new Date().toISOString() }];
        break;
      case 'Authorize':
        response = [3, uniqueId, { idTagInfo: { status: 'Accepted' } }];
        break;
      case 'StatusNotification': {
        const connectorId = payload.connectorId ?? 0;
        const statusVal = payload.status ?? 'Unknown';
        conn.connectorStatuses[connectorId] = statusVal;
        if (connectorId === 0) conn.status = statusVal;
        response = [3, uniqueId, {}];
        break;
      }
      case 'StartTransaction': {
        const txId = transactionCounter++;
        conn.currentTransactionId = txId;
        response = [3, uniqueId, { transactionId: txId, idTagInfo: { status: 'Accepted' } }];
        break;
      }
      case 'StopTransaction':
        conn.currentTransactionId = 0;
        response = [3, uniqueId, { idTagInfo: { status: 'Accepted' } }];
        break;
      case 'MeterValues':
        response = [3, uniqueId, {}];
        break;
      case 'DataTransfer':
        response = [3, uniqueId, { status: 'Accepted' }];
        break;
      case 'DiagnosticsStatusNotification':
      case 'FirmwareStatusNotification':
        response = [3, uniqueId, {}];
        break;
      default:
        console.log('[OCPP] Unhandled action:', action);
        response = [3, uniqueId, {}];
        break;
    }

    if (response) {
      try { conn.ws.send(JSON.stringify(response)); }
      catch (e) { console.error('[OCPP] send failed', chargePointId, e.message); }
      const outMsg = addMessage({ chargePointId, direction: 'OUT', messageType: 3, action, payload: response[2], uniqueId });
      io.emit('ocpp:message', serializeMessage(outMsg));
    }
  }

  io.emit('ocpp:chargerUpdate', serializeConnection(conn));
  io.emit('ocpp:stats', getStats());
}

function sendOcppCommand(chargePointId, action, payload) {
  const conn = connections.get(chargePointId);
  if (!conn) return { success: false, error: 'Charger not connected' };
  const uniqueId = `cmd_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  try { conn.ws.send(JSON.stringify([2, uniqueId, action, payload || {}])); }
  catch (e) { return { success: false, error: e.message || 'Send failed' }; }
  const outMsg = addMessage({ chargePointId, direction: 'OUT', messageType: 2, action, payload: payload || {}, uniqueId });
  io.emit('ocpp:message', serializeMessage(outMsg));
  io.emit('ocpp:stats', getStats());
  return { success: true, uniqueId };
}

app.post('/api/commands', (req, res) => {
  const { chargePointId, action, payload } = req.body || {};
  if (!chargePointId || !action) return res.status(400).json({ success: false, error: 'Missing chargePointId or action' });
  res.json(sendOcppCommand(chargePointId, action, payload || {}));
});

// ---------------------------------------------------------------------------
// WebSocket upgrade routing:  /ocpp/<id>  -> chargers   |  /socket.io -> dashboard
// ---------------------------------------------------------------------------
const wss = new WebSocketServer({ noServer: true });

wss.on('connection', (ws, chargePointId, ip) => {
  console.log(`[OCPP] Charger connected: ${chargePointId} from ${ip}`);
  const conn = {
    chargePointId, ws, connectedAt: new Date(), status: 'Connected',
    vendor: null, model: null, serialNumber: null, firmwareVersion: null,
    chargePointSerialNumber: null, iccid: null, imsi: null, meterType: null,
    meterSerialNumber: null, ip, totalMessages: 0, lastHeartbeat: null,
    currentTransactionId: 0, connectorStatuses: {},
  };
  connections.set(chargePointId, conn);
  totalConnectionsEver++;

  io.emit('ocpp:chargerConnected', serializeConnection(conn));
  io.emit('ocpp:stats', getStats());

  ws.on('message', (data) => {
    const raw = data ? data.toString() : '';
    console.log(`[OCPP] ${chargePointId} >>`, raw);
    handleOcppMessage(chargePointId, raw);
  });
  ws.on('close', () => {
    console.log('[OCPP] Charger disconnected:', chargePointId);
    connections.delete(chargePointId);
    io.emit('ocpp:chargerDisconnected', { chargePointId });
    io.emit('ocpp:stats', getStats());
  });
  ws.on('error', (err) => console.error('[OCPP] error', chargePointId, err.message));
});

httpServer.on('upgrade', (request, socket, head) => {
  const pathname = (request.url || '').split('?')[0];

  // Socket.io handles its own upgrades on /socket.io - never intercept those.
  if (pathname.startsWith('/socket.io')) return;

  // PERMISSIVE ROUTING: accept the charger on ANY path.
  // Real-world chargers are often configured with just a base URL and they
  // append their own identity, producing paths like:
  //   /ocpp/DV-CP-001   /ocpp16/DV-CP-001   /steve/DV-CP-001   /DV-CP-001   /
  // We therefore take the LAST non-empty path segment as the chargePointId.
  const segments = pathname.split('/').filter(Boolean).map((s) => {
    try { return decodeURIComponent(s); } catch (e) { return s; }
  });
  const ignore = new Set(['ocpp', 'ocpp16', 'ocpp1.6', 'steve', 'websocket', 'ws', 'centralsystem']);
  let chargePointId = '';
  for (let i = segments.length - 1; i >= 0; i--) {
    if (!ignore.has(segments[i].toLowerCase())) { chargePointId = segments[i]; break; }
  }
  if (!chargePointId) chargePointId = 'UNIDENTIFIED-' + Math.random().toString(36).slice(2, 7).toUpperCase();

  // Subprotocol negotiation: echo back an OCPP 1.6 protocol whenever the
  // charger offers one (some firmwares send ocpp1.6j / OCPP1.6 casing variants,
  // and strict clients abort if the server does not confirm their protocol).
  const offered = String(request.headers['sec-websocket-protocol'] || '')
    .split(',').map((p) => p.trim()).filter(Boolean);
  const match = offered.find((p) => p.toLowerCase().replace(/[^a-z0-9.]/g, '').startsWith('ocpp1.6'));
  if (match) {
    request.headers['sec-websocket-protocol'] = match;
  } else if (offered.length) {
    // Charger offered something else entirely - accept its first choice rather
    // than failing the handshake.
    request.headers['sec-websocket-protocol'] = offered[0];
  } else {
    delete request.headers['sec-websocket-protocol'];
  }

  console.log(`[OCPP] Upgrade request path="${pathname}" id="${chargePointId}" offered="${offered.join(',') || 'none'}"`);

  wss.handleUpgrade(request, socket, head, (ws) => {
    const ip = (request.headers['x-forwarded-for'] || '').split(',')[0].trim() || request.socket.remoteAddress || 'unknown';
    wss.emit('connection', ws, chargePointId, ip);
  });
});

httpServer.listen(PORT, () => {
  console.log(`DriveVolt OCPP test server listening on :${PORT}`);
  console.log(`Charger endpoint: wss://<host>/ocpp/<chargePointId>  (subprotocol ocpp1.6)`);
});
