# DriveVolt OCPP 1.6-J Test Server (Render-ready)

A self-contained OCPP 1.6-J **Central System** test server (WebSocket + JSON).
It validates real charger connectivity with Chinese-manufactured hardware and
streams every message live to the DriveVolt dashboard.

- Charger endpoint : `wss://<your-app>.onrender.com/ocpp/<chargePointId>` (subprotocol `ocpp1.6`)
- Dashboard live feed : Socket.io (auto)
- Remote commands : `POST /api/commands`
- Health check : `GET /health`
- Status page : `GET /` (auto-refresh)

## Why a separate host?
Raw WebSocket upgrades are terminated correctly by Render, Railway, Fly.io, AWS,
etc. This server is 100% standalone (Express + ws + Socket.io), no database needed.

---

## Deploy to Render (free tier) — 5 minutes

### Step 1 — Put this folder in a GitHub repo
1. Create a free GitHub account (if you don't have one) at https://github.com
2. Create a new **empty** repository, e.g. `drivevolt-ocpp`.
3. Upload the contents of THIS folder (server.js, package.json, render.yaml,
   README.md, .gitignore). Do NOT upload `node_modules`.
   - Easiest way: on the new repo page click **"uploading an existing file"**
     and drag these files in, then **Commit**.

### Step 2 — Create the Render service
1. Sign up for a free account at https://render.com (you can "Sign in with GitHub").
2. Click **New +  ->  Web Service**.
3. Connect your GitHub and select the `drivevolt-ocpp` repo.
4. Render auto-detects `render.yaml`. Confirm:
   - Runtime: **Node**
   - Build command: `npm install`
   - Start command: `npm start`
   - Instance type: **Free**
5. Click **Create Web Service**. Wait ~2 minutes for the first build.
6. Your public URL appears at the top, e.g. `https://drivevolt-ocpp.onrender.com`.

### Step 3 — Connect the dashboard
1. Open the DriveVolt dashboard.
2. Click **Connection Details** (top-right).
3. Paste your Render URL (`https://drivevolt-ocpp.onrender.com`) into
   **OCPP Server (Render) URL** and click **Save**.
4. The dashboard reloads and connects live to your Render server.

### Step 4 — Give Mr. Han the endpoint
```
wss://drivevolt-ocpp.onrender.com/ocpp/<chargePointId>
```
- Subprotocol: `ocpp1.6`
- Charge Point ID: any string he chooses (e.g. `DV-CP-001`)
- Auth: none (open for testing)

When his charger connects, you'll see the BootNotification, Heartbeats and
StatusNotifications stream into the dashboard in real time.

---

## Free tier note
Render free web services sleep after ~15 min of no traffic and take ~50s to wake.
While a charger is connected and sending Heartbeats the service stays awake, which
is fine for a live test. For 24/7 production use, upgrade to a paid instance
(from ~$7/mo) or a VPS.

## Run locally (optional)
```
npm install
npm start
# -> http://localhost:10000  (charger: ws://localhost:10000/ocpp/<id>)
```
