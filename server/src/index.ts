import { getUserFromToken, loginUser, logoutToken, registerUser } from './auth.js';
import { clearBoardForHash, getTopEntries, recordScore } from './leaderboards.js';
import {
  deleteCommunityTrack,
  getCommunityTrack,
  getTrackFilePath,
  getUploadTargetFilePath,
  listCommunityTracks,
  publishTrack,
  recordTrackDownload,
  setTrackFeatured,
  setTrackVerification,
  type CommunityTrackRecord
} from './community.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  deleteTempPackage,
  getMaxUploadBytes,
  getTempFilePath,
  getTempPackage,
  registerTempPackage
} from './relay.js';
import {
  allGuestsDownloaded,
  broadcastRoom,
  createRoom,
  evaluateMatchWinner,
  getRoom,
  joinRoom,
  leaveRoom,
  resetGuestDownloadStates,
  resetMatchFlags,
  sendJson,
  serializeRoomState,
  type GuestLoadStage,
  type PlayerResultPayload,
  type SongPreviewMeta
} from './rooms.js';

const PORT = Number(process.env.PORT || 3001);
const app = express();
app.use(cors());
app.use(express.json({ limit: '20mb' }));


// --- COMMUNITY HUB ENDPOINTS (100% Free Storage & Catalog) ---

// --- AUTHENTICATION (Zero Bloat: Username + Password Only) ---
app.post('/api/auth/register', async (req, res) => {
  try {
    const { username, password } = req.body;
    const result = await registerUser(username, password);
    res.json({ ok: true, ...result });
  } catch (err: any) {
    res.status(400).json({ error: err.message || 'Registration failed' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    const result = await loginUser(username, password);
    res.json({ ok: true, ...result });
  } catch (err: any) {
    res.status(400).json({ error: err.message || 'Login failed' });
  }
});

app.get('/api/auth/me', (req, res) => {
  const token = req.headers.authorization?.replace(/^Bearer\s+/i, '');
  const user = getUserFromToken(token);
  if (!user) return res.status(401).json({ error: 'Not logged in' });
  res.json({ ok: true, user });
});

app.post('/api/auth/logout', (req, res) => {
  const token = req.headers.authorization?.replace(/^Bearer\s+/i, '');
  logoutToken(token);
  res.json({ ok: true });
});

// --- VERIFIED GLOBAL LEADERBOARDS ---
app.get('/api/leaderboards/:chartHash', (req, res) => {
  const entries = getTopEntries(req.params.chartHash);
  res.json({ ok: true, entries });
});

app.post('/api/leaderboards/:chartHash', (req, res) => {
  const token = req.headers.authorization?.replace(/^Bearer\s+/i, '');
  const user = getUserFromToken(token);
  if (!user) {
    return res.status(401).json({ error: 'Must be logged in to submit scores to Global Leaderboard' });
  }

  // Only allowed on Verified Community Tracks!
  const tracks = listCommunityTracks({ verifiedOnly: true });
  const isVerifiedTrack = tracks.some((t) => t.chartHash === req.params.chartHash);
  if (!isVerifiedTrack) {
    return res.status(403).json({ error: 'Global Leaderboards are only enabled for Verified tracks' });
  }

  const { score, accuracy, grade, comboBadge, maxCombo } = req.body;
  if (typeof score !== 'number' || typeof accuracy !== 'number') {
    return res.status(400).json({ error: 'Invalid score payload' });
  }

  const result = recordScore(req.params.chartHash, user, {
    score,
    accuracy,
    grade: String(grade || 'A'),
    comboBadge: String(comboBadge || 'NONE'),
    maxCombo: Number(maxCombo || 0)
  });

  res.json({ ok: true, ...result });
});

const ADMIN_PASS = 'Readofredo2951';

app.get('/api/community/tracks', (req, res) => {
  const query = typeof req.query.q === 'string' ? req.query.q : undefined;
  const verifiedOnly = req.query.verified === 'true';
  const originalsOnly = req.query.originals === 'true';
  const tracks = listCommunityTracks({ query, verifiedOnly, originalsOnly });
  res.json({ ok: true, count: tracks.length, tracks });
});

app.get('/api/community/tracks/:id', (req, res) => {
  const track = getCommunityTrack(req.params.id);
  if (!track) return res.status(404).json({ error: 'Track not found' });
  res.json({ ok: true, track });
});

// Upload/Publish .fsip package
app.post('/api/community/upload/:id', (req, res) => {
  const id = req.params.id;
  const targetPath = getUploadTargetFilePath(id);
  const writeStream = fs.createWriteStream(targetPath);
  let totalBytes = 0;

  req.on('data', (chunk: Buffer) => {
    totalBytes += chunk.length;
    if (totalBytes > 60 * 1024 * 1024) {
      writeStream.destroy();
      try { fs.unlinkSync(targetPath); } catch {}
      res.status(413).json({ error: 'Package exceeds 60MB community upload limit' });
      req.destroy();
    }
  });

  req.pipe(writeStream);

  writeStream.on('finish', () => {
    res.json({ ok: true, fileSizeBytes: totalBytes });
  });

  writeStream.on('error', () => {
    try { fs.unlinkSync(targetPath); } catch {}
    res.status(500).json({ error: 'Failed to store community package' });
  });
});

// Publish metadata to catalog
app.post('/api/community/publish', (req, res) => {
  const body = req.body as CommunityTrackRecord;
  if (!body || !body.id || !body.title || !body.chartHash) {
    return res.status(400).json({ error: 'Missing required track metadata' });
  }

  publishTrack({
    ...body,
    verified: false,
    featured: false,
    downloads: 0,
    plays: 0,
    createdAt: Date.now(),
    updatedAt: Date.now()
  });

  res.json({ ok: true, id: body.id });
});

// 1-Click download .fsip package
app.get('/api/community/download/:id', (req, res) => {
  const track = getCommunityTrack(req.params.id);
  const filePath = getTrackFilePath(req.params.id);
  if (!track || !filePath) {
    return res.status(404).json({ error: 'Track file not found' });
  }

  recordTrackDownload(track.id);
  const filename = `${track.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.fsip`;
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  fs.createReadStream(filePath).pipe(res);
});

// Admin verification toggle (Password Protected)
app.post('/api/community/admin/verify/:id', (req, res) => {
  const auth = req.headers['x-admin-key'];
  if (auth !== ADMIN_PASS) {
    return res.status(403).json({ error: 'Unauthorized: invalid admin key' });
  }

  const verified = req.body?.verified !== false;
  const result = setTrackVerification(req.params.id, verified);
  if (!result.success) {
    return res.status(400).json({ error: result.error });
  }
  res.json({ ok: true, verified });
});

// Admin feature toggle
app.post('/api/community/admin/feature/:id', (req, res) => {
  const auth = req.headers['x-admin-key'];
  if (auth !== ADMIN_PASS) {
    return res.status(403).json({ error: 'Unauthorized: invalid admin key' });
  }
  const featured = Boolean(req.body?.featured);
  const ok = setTrackFeatured(req.params.id, featured);
  res.json({ ok, featured });
});

// Admin delete
app.delete('/api/community/admin/delete/:id', (req, res) => {
  const auth = req.headers['x-admin-key'];
  if (auth !== ADMIN_PASS) {
    return res.status(403).json({ error: 'Unauthorized: invalid admin key' });
  }
  const ok = deleteCommunityTrack(req.params.id);
  res.json({ ok });
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, serverTime: Date.now() });
});

// Ephemeral .fsip upload by Host
app.post('/api/rooms/:code/package', (req, res) => {
  const code = String(req.params.code || '').toUpperCase();
  const room = getRoom(code);
  if (!room) {
    res.status(404).json({ error: 'Room not found' });
    return;
  }

  const chartHash = String(req.headers['x-fsi-hash'] || '');
  const tmpPath = getTempFilePath(code);
  const writeStream = fs.createWriteStream(tmpPath);
  let totalBytes = 0;
  let aborted = false;

  req.on('data', (chunk: Buffer) => {
    totalBytes += chunk.length;
    if (totalBytes > getMaxUploadBytes()) {
      aborted = true;
      writeStream.destroy();
      fs.promises.unlink(tmpPath).catch(() => {});
      res.status(413).json({ error: 'Package exceeds 150MB limit' });
      req.destroy();
    }
  });

  req.pipe(writeStream);

  writeStream.on('finish', async () => {
    if (aborted) return;
    await registerTempPackage({
      roomCode: code,
      filePath: tmpPath,
      sizeBytes: totalBytes,
      chartHash,
      uploadedAt: Date.now()
    });
    room.packageUploaded = true;
    resetGuestDownloadStates(room);
    broadcastRoom(room, serializeRoomState(room));
    broadcastRoom(room, {
      type: 'package_available',
      code,
      sizeBytes: totalBytes,
      chartHash
    });
    res.json({ ok: true, sizeBytes: totalBytes });
  });

  writeStream.on('error', () => {
    if (aborted) return;
    fs.promises.unlink(tmpPath).catch(() => {});
    res.status(500).json({ error: 'Failed to store temporary package' });
  });
});

// Ephemeral .fsip download by Guests -> auto-deleted once ALL guests in the room finish downloading
app.get('/api/rooms/:code/package', (req, res) => {
  const code = String(req.params.code || '').toUpperCase();
  const playerId = String(req.query.playerId || '');
  const room = getRoom(code);
  const entry = getTempPackage(code);
  if (!room || !entry) {
    res.status(404).json({ error: 'Temporary package not available' });
    return;
  }

  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Length', String(entry.sizeBytes));
  res.setHeader('X-FSI-Hash', entry.chartHash);

  const readStream = fs.createReadStream(entry.filePath);
  readStream.pipe(res);

  res.on('finish', () => {
    const guest = room.players.find((p) => p.id === playerId && !p.isHost);
    if (guest) {
      guest.downloadedPackage = true;
    }
    if (allGuestsDownloaded(room)) {
      void deleteTempPackage(code);
      broadcastRoom(room, { type: 'package_purged_from_server' });
    }
    broadcastRoom(room, serializeRoomState(room));
  });

  readStream.on('error', () => {
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to read package' });
    }
  });
});

// Serve built FSI client in production (Heroku / single-origin deployment)
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDist = path.resolve(__dirname, '../../client/dist');
if (fs.existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/ws')) return next();
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

let nextClientSeq = 1;

interface ClientSession {
  playerId: string;
  roomCode: string | null;
}

wss.on('connection', (ws: WebSocket) => {
  const session: ClientSession = {
    playerId: `p${nextClientSeq++}-${Math.random().toString(36).slice(2, 6)}`,
    roomCode: null
  };

  sendJson(ws, { type: 'welcome', playerId: session.playerId, serverTime: Date.now() });

  ws.on('message', async (raw) => {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    const type = String(msg.type || '');

    if (type === 'ping') {
      sendJson(ws, {
        type: 'pong',
        clientTime: Number(msg.clientTime || 0),
        serverTime: Date.now()
      });
      return;
    }

    if (type === 'create_room') {
      if (session.roomCode) await leaveRoom(session.roomCode, session.playerId);
      const room = createRoom(session.playerId, String(msg.name || 'Host'), ws);
      session.roomCode = room.code;
      sendJson(ws, serializeRoomState(room));
      return;
    }

    if (type === 'join_room') {
      if (session.roomCode) await leaveRoom(session.roomCode, session.playerId);
      const code = String(msg.code || '').toUpperCase().trim();
      const { room, error } = joinRoom(code, session.playerId, String(msg.name || 'Player'), ws);
      if (error || !room) {
        sendJson(ws, { type: 'error', message: error || 'JOIN FAILED' });
        return;
      }
      session.roomCode = room.code;
      broadcastRoom(room, serializeRoomState(room));

      // If host already staged a temp package still on server, auto-start download for new guest
      if (room.packageUploaded) {
        const pkg = getTempPackage(room.code);
        if (pkg) {
          sendJson(ws, {
            type: 'package_available',
            code: room.code,
            sizeBytes: pkg.sizeBytes,
            chartHash: pkg.chartHash
          });
        }
      }
      return;
    }

    if (!session.roomCode) return;
    const room = getRoom(session.roomCode);
    if (!room) return;
    const player = room.players.find((p) => p.id === session.playerId);
    if (!player) return;

    if (type === 'set_song_preview') {
      if (!player.isHost || room.inMatch) return;
      room.songPreview = (msg.preview as SongPreviewMeta) ?? null;
      room.packageUploaded = false;
      resetGuestDownloadStates(room);
      await deleteTempPackage(room.code);
      broadcastRoom(room, serializeRoomState(room));
      return;
    }

    if (type === 'download_progress') {
      if (player.isHost || room.inMatch) return;
      const pct = Math.max(0, Math.min(100, Math.round(Number(msg.percent || 0))));
      const stage = String(msg.stage || 'downloading') as GuestLoadStage;
      player.downloadPct = pct;
      player.loadStage = stage;
      broadcastRoom(
        room,
        {
          type: 'player_load_progress',
          playerId: player.id,
          percent: pct,
          stage
        },
        player.id
      );
      if (stage === 'ready') {
        broadcastRoom(room, serializeRoomState(room));
      }
      return;
    }

    if (type === 'set_ready') {
      if (room.inMatch) return;
      player.ready = Boolean(msg.ready);
      broadcastRoom(room, serializeRoomState(room));
      if (
        room.players.length >= 2 &&
        room.songPreview &&
        room.players.every((p) => p.ready)
      ) {
        broadcastRoom(room, { type: 'prepare_match' });
      }
      return;
    }

    if (type === 'player_prepared') {
      if (room.inMatch) return;
      player.prepared = true;
      broadcastRoom(room, serializeRoomState(room));
      if (room.players.length >= 2 && room.players.every((p) => p.prepared)) {
        room.inMatch = true;
        await deleteTempPackage(room.code);
        const startAtServerMs = Date.now() + 2600;
        broadcastRoom(room, {
          type: 'match_start',
          startAtServerMs
        });
      }
      return;
    }

    if (type === 'note_hit') {
      if (!room.inMatch) return;
      broadcastRoom(
        room,
        {
          type: 'opponent_hit',
          playerId: player.id,
          playerName: player.name,
          event: msg.event
        },
        player.id
      );
      return;
    }

    if (type === 'match_finish') {
      if (!room.inMatch) return;
      player.finished = true;
      player.result = msg.result as PlayerResultPayload;
      if (room.players.every((p) => p.finished)) {
        const verdict = evaluateMatchWinner(room);
        resetMatchFlags(room);
        broadcastRoom(room, {
          type: 'match_result',
          ...verdict
        });
        broadcastRoom(room, serializeRoomState(room));
      } else {
        sendJson(ws, { type: 'waiting_opponent_finish' });
      }
      return;
    }

    if (type === 'swap_host') {
      if (!player.isHost || room.players.length < 2 || room.inMatch) return;
      const curIdx = room.players.findIndex((p) => p.isHost);
      const nextIdx = (curIdx + 1) % room.players.length;
      room.players.forEach((p, idx) => {
        p.isHost = idx === nextIdx;
      });
      room.songPreview = null;
      room.packageUploaded = false;
      resetGuestDownloadStates(room);
      await deleteTempPackage(room.code);
      broadcastRoom(room, serializeRoomState(room));
      return;
    }
  });

  ws.on('close', () => {
    if (session.roomCode) {
      void leaveRoom(session.roomCode, session.playerId);
    }
  });
});

server.listen(PORT, () => {
  console.log(`[FSI-SERVER] Listening on http://localhost:${PORT}`);
});
