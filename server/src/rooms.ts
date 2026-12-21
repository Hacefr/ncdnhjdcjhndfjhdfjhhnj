import type { WebSocket } from 'ws';
import { deleteTempPackage } from './relay.js';

export const MAX_ROOM_PLAYERS = 4;

export interface SongPreviewMeta {
  title: string;
  artist: string;
  charter: string;
  difficulty: string;
  bpm: number;
  noteCount: number;
  durationMs: number;
  chartHash: string;
  youtubeUrl: string;
  customVisuals: {
    hasPortrait: boolean;
    hasCardIcon: boolean;
    hasNoteSkin: boolean;
    hasTrackBar: boolean;
    hasCharacter: boolean;
    hasFlashes: boolean;
  };
  portraitDataUrl?: string;
  cardIconDataUrl?: string;
}

export interface PlayerResultPayload {
  score: number;
  accuracy: number;
  grade: string;
  maxCombo: number;
  counts: { SICK: number; GOOD: number; BAD: number; MISS: number };
  avgOffsetMs: number;
}

export type GuestLoadStage = 'idle' | 'downloading' | 'unpacking' | 'ready';

export interface RoomPlayer {
  id: string;
  name: string;
  ws: WebSocket;
  isHost: boolean;
  ready: boolean;
  prepared: boolean;
  finished: boolean;
  downloadedPackage: boolean;
  downloadPct: number;
  loadStage: GuestLoadStage;
  result?: PlayerResultPayload;
}

export interface RoomState {
  code: string;
  players: RoomPlayer[];
  songPreview: SongPreviewMeta | null;
  packageUploaded: boolean;
  inMatch: boolean;
}

const rooms = new Map<string, RoomState>();
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateRoomCode(): string {
  for (let attempt = 0; attempt < 20; attempt++) {
    let code = '';
    for (let i = 0; i < 5; i++) {
      code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    }
    if (!rooms.has(code)) return code;
  }
  return `R${Date.now().toString(36).slice(-4).toUpperCase()}`;
}

export function sendJson(ws: WebSocket, payload: unknown): void {
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

export function broadcastRoom(room: RoomState, payload: unknown, excludeId?: string): void {
  for (const p of room.players) {
    if (excludeId && p.id === excludeId) continue;
    sendJson(p.ws, payload);
  }
}

export function allGuestsDownloaded(room: RoomState): boolean {
  const guests = room.players.filter((p) => !p.isHost);
  return guests.length > 0 && guests.every((g) => g.downloadedPackage);
}

export function allGuestsReadyLoaded(room: RoomState): boolean {
  const guests = room.players.filter((p) => !p.isHost);
  return guests.length > 0 && guests.every((g) => g.loadStage === 'ready');
}

export function serializeRoomState(room: RoomState) {
  return {
    type: 'room_state',
    code: room.code,
    maxPlayers: MAX_ROOM_PLAYERS,
    inMatch: room.inMatch,
    packageUploaded: room.packageUploaded,
    allGuestsLoaded: allGuestsReadyLoaded(room),
    songPreview: room.songPreview,
    players: room.players.map((p) => ({
      id: p.id,
      name: p.name,
      isHost: p.isHost,
      ready: p.ready,
      prepared: p.prepared,
      downloadPct: p.downloadPct,
      loadStage: p.loadStage
    }))
  };
}

export function createRoom(playerId: string, name: string, ws: WebSocket): RoomState {
  const code = generateRoomCode();
  const room: RoomState = {
    code,
    players: [
      {
        id: playerId,
        name: name.slice(0, 20) || 'Host',
        ws,
        isHost: true,
        ready: false,
        prepared: false,
        finished: false,
        downloadedPackage: true,
        downloadPct: 100,
        loadStage: 'ready'
      }
    ],
    songPreview: null,
    packageUploaded: false,
    inMatch: false
  };
  rooms.set(code, room);
  return room;
}

export function getRoom(code: string): RoomState | undefined {
  return rooms.get(code.toUpperCase());
}

export function joinRoom(
  code: string,
  playerId: string,
  name: string,
  ws: WebSocket
): { room?: RoomState; error?: string } {
  const room = rooms.get(code.toUpperCase());
  if (!room) return { error: 'ROOM NOT FOUND' };
  if (room.players.length >= MAX_ROOM_PLAYERS) {
    return { error: `ROOM IS FULL (MAX ${MAX_ROOM_PLAYERS} PLAYERS)` };
  }
  if (room.inMatch) return { error: 'MATCH ALREADY IN PROGRESS' };

  room.players.push({
    id: playerId,
    name: name.slice(0, 20) || 'Player',
    ws,
    isHost: false,
    ready: false,
    prepared: false,
    finished: false,
    downloadedPackage: false,
    downloadPct: 0,
    loadStage: 'idle'
  });
  return { room };
}

export function resetGuestDownloadStates(room: RoomState): void {
  for (const p of room.players) {
    p.ready = false;
    p.prepared = false;
    if (p.isHost) {
      p.downloadedPackage = true;
      p.downloadPct = 100;
      p.loadStage = 'ready';
    } else {
      p.downloadedPackage = false;
      p.downloadPct = 0;
      p.loadStage = 'idle';
    }
  }
}

export async function leaveRoom(code: string, playerId: string): Promise<void> {
  const room = rooms.get(code.toUpperCase());
  if (!room) return;

  const leaving = room.players.find((p) => p.id === playerId);
  room.players = room.players.filter((p) => p.id !== playerId);

  if (room.players.length === 0) {
    rooms.delete(room.code);
    await deleteTempPackage(room.code);
    return;
  }

  // Ensure a host always exists
  if (!room.players.some((p) => p.isHost)) {
    room.players[0].isHost = true;
    room.players[0].downloadedPackage = true;
    room.players[0].downloadPct = 100;
    room.players[0].loadStage = 'ready';
    room.songPreview = null;
    room.packageUploaded = false;
    await deleteTempPackage(room.code);
  }

  // If fewer than 2 players remain during a match, abort match gracefully
  if (room.inMatch && room.players.length < 2) {
    resetMatchFlags(room);
    broadcastRoom(room, { type: 'opponent_left', name: leaving?.name || 'PLAYER' });
  } else if (room.inMatch && room.players.every((p) => p.finished)) {
    const verdict = evaluateMatchWinner(room);
    resetMatchFlags(room);
    broadcastRoom(room, { type: 'match_result', ...verdict });
  }

  broadcastRoom(room, serializeRoomState(room));
}

export function resetMatchFlags(room: RoomState): void {
  room.inMatch = false;
  for (const p of room.players) {
    p.ready = false;
    p.prepared = false;
    p.finished = false;
    p.result = undefined;
  }
}

export function evaluateMatchWinner(room: RoomState): {
  winnerId: string | null;
  reason: string;
  results: Array<{
    rank: number;
    playerId: string;
    name: string;
    result: PlayerResultPayload;
  }>;
} {
  const finishedList = room.players
    .filter((p) => p.result)
    .map((p) => ({
      playerId: p.id,
      name: p.name,
      result: p.result!
    }));

  finishedList.sort((a, b) => {
    const accDiff =
      Math.round(b.result.accuracy * 1000) - Math.round(a.result.accuracy * 1000);
    if (accDiff !== 0) return accDiff;
    if (b.result.score !== a.result.score) return b.result.score - a.result.score;
    return Math.abs(a.result.avgOffsetMs) - Math.abs(b.result.avgOffsetMs);
  });

  const ranked = finishedList.map((entry, idx) => ({
    rank: idx + 1,
    ...entry
  }));

  if (ranked.length < 2) {
    return {
      winnerId: ranked[0]?.playerId ?? null,
      reason: 'ONLY FINISHER',
      results: ranked
    };
  }

  const first = ranked[0];
  const second = ranked[1];
  const accDiff =
    Math.round(first.result.accuracy * 1000) - Math.round(second.result.accuracy * 1000);

  if (accDiff !== 0) {
    return { winnerId: first.playerId, reason: 'HIGHER ACCURACY', results: ranked };
  }
  if (first.result.score !== second.result.score) {
    return {
      winnerId: first.playerId,
      reason: 'ACCURACY TIE - HIGHER SCORE',
      results: ranked
    };
  }
  if (Math.abs(Math.abs(first.result.avgOffsetMs) - Math.abs(second.result.avgOffsetMs)) > 0.1) {
    return {
      winnerId: first.playerId,
      reason: 'TIE - TIGHTER TIMING',
      results: ranked
    };
  }
  return { winnerId: null, reason: 'EXACT DRAW FOR 1ST', results: ranked };
}
