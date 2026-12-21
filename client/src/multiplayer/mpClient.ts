import type { JudgedNoteEvent, PlayResults } from '../engine/rhythmEngine';
import type { SongCustomVisualFlags } from '../types/fsi';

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
  customVisuals: SongCustomVisualFlags;
  portraitDataUrl?: string;
  cardIconDataUrl?: string;
}

export type GuestLoadStage = 'idle' | 'downloading' | 'unpacking' | 'ready';

export interface RoomPlayerInfo {
  id: string;
  name: string;
  isHost: boolean;
  ready: boolean;
  prepared: boolean;
  downloadPct: number;
  loadStage: GuestLoadStage;
}

export interface RoomSnapshot {
  code: string;
  maxPlayers: number;
  inMatch: boolean;
  packageUploaded: boolean;
  allGuestsLoaded: boolean;
  songPreview: SongPreviewMeta | null;
  players: RoomPlayerInfo[];
}

export interface MatchVerdict {
  winnerId: string | null;
  reason: string;
  results: Array<{
    rank: number;
    playerId: string;
    name: string;
    result: PlayResults;
  }>;
}

export interface MpClientHandlers {
  onStatus: (connected: boolean, pingMs: number) => void;
  onRoomState: (room: RoomSnapshot) => void;
  onPackageAvailable: (code: string, sizeBytes: number, chartHash: string) => void;
  onPackagePurged: () => void;
  onPlayerLoadProgress: (playerId: string, percent: number, stage: GuestLoadStage) => void;
  onPrepareMatch: () => void;
  onMatchStart: (startAtServerMs: number) => void;
  onOpponentHit: (playerId: string, playerName: string, evt: JudgedNoteEvent) => void;
  onWaitingOpponent: () => void;
  onMatchResult: (verdict: MatchVerdict) => void;
  onOpponentLeft: (name: string) => void;
  onError: (msg: string) => void;
}

export class MpClient {
  private ws: WebSocket | null = null;
  private httpBase: string;
  private wsUrl: string;
  private handlers: MpClientHandlers;

  playerId = '';
  private serverOffsetMs = 0;
  private pingMs = 0;
  private pingTimer: number | null = null;
  private closed = false;

  constructor(customServerUrl: string, handlers: MpClientHandlers) {
    this.handlers = handlers;

    if (customServerUrl.trim()) {
      const clean = customServerUrl.trim().replace(/\/+$/, '');
      this.httpBase = clean;
      this.wsUrl = clean.replace(/^http/i, 'ws') + '/ws';
    } else {
      this.httpBase = window.location.origin;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      this.wsUrl = `${proto}//${window.location.host}/ws`;
    }
  }

  connect(): void {
    this.closed = false;
    try {
      this.ws = new WebSocket(this.wsUrl);
    } catch {
      this.handlers.onError('FAILED TO OPEN WEBSOCKET CONNECTION.');
      return;
    }

    this.ws.addEventListener('open', () => {
      this.handlers.onStatus(true, this.pingMs);
      this.sendPing();
      this.pingTimer = window.setInterval(() => this.sendPing(), 4000);
    });

    this.ws.addEventListener('close', () => {
      if (this.pingTimer !== null) {
        clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      if (!this.closed) {
        this.handlers.onStatus(false, 0);
      }
    });

    this.ws.addEventListener('error', () => {
      this.handlers.onError('CANNOT REACH DEDICATED SERVER. MAKE SURE SERVER IS RUNNING (PORT 3001).');
    });

    this.ws.addEventListener('message', (e) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(e.data));
      } catch {
        return;
      }

      const type = String(msg.type || '');
      if (type === 'welcome') {
        this.playerId = String(msg.playerId || '');
        this.sendPing();
      } else if (type === 'pong') {
        const now = Date.now();
        const sent = Number(msg.clientTime || now);
        const srv = Number(msg.serverTime || now);
        const rtt = Math.max(0, now - sent);
        this.pingMs = Math.round(rtt);
        this.serverOffsetMs = srv - (sent + rtt / 2);
        this.handlers.onStatus(true, this.pingMs);
      } else if (type === 'room_state') {
        this.handlers.onRoomState(msg as unknown as RoomSnapshot);
      } else if (type === 'package_available') {
        this.handlers.onPackageAvailable(
          String(msg.code || ''),
          Number(msg.sizeBytes || 0),
          String(msg.chartHash || '')
        );
      } else if (type === 'package_purged_from_server') {
        this.handlers.onPackagePurged();
      } else if (type === 'player_load_progress') {
        this.handlers.onPlayerLoadProgress(
          String(msg.playerId || ''),
          Number(msg.percent || 0),
          String(msg.stage || 'downloading') as GuestLoadStage
        );
      } else if (type === 'prepare_match') {
        this.handlers.onPrepareMatch();
      } else if (type === 'match_start') {
        this.handlers.onMatchStart(Number(msg.startAtServerMs || Date.now() + 2000));
      } else if (type === 'opponent_hit') {
        this.handlers.onOpponentHit(
          String(msg.playerId || ''),
          String(msg.playerName || 'RIVAL'),
          msg.event as JudgedNoteEvent
        );
      } else if (type === 'waiting_opponent_finish') {
        this.handlers.onWaitingOpponent();
      } else if (type === 'match_result') {
        this.handlers.onMatchResult(msg as unknown as MatchVerdict);
      } else if (type === 'opponent_left') {
        this.handlers.onOpponentLeft(String(msg.name || 'PLAYER'));
      } else if (type === 'error') {
        this.handlers.onError(String(msg.message || 'SERVER ERROR'));
      }
    });
  }

  getServerNowMs(): number {
    return Date.now() + this.serverOffsetMs;
  }

  private sendPing(): void {
    this.send({ type: 'ping', clientTime: Date.now() });
  }

  send(payload: unknown): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  createRoom(name: string): void {
    this.send({ type: 'create_room', name });
  }

  joinRoom(code: string, name: string): void {
    this.send({ type: 'join_room', code: code.trim().toUpperCase(), name });
  }

  setSongPreview(preview: SongPreviewMeta): void {
    this.send({ type: 'set_song_preview', preview });
  }

  sendDownloadProgress(percent: number, stage: GuestLoadStage): void {
    this.send({ type: 'download_progress', percent, stage });
  }

  setReady(ready: boolean): void {
    this.send({ type: 'set_ready', ready });
  }

  sendPrepared(): void {
    this.send({ type: 'player_prepared' });
  }

  sendNoteHit(evt: JudgedNoteEvent): void {
    this.send({ type: 'note_hit', event: evt });
  }

  sendMatchFinish(result: PlayResults): void {
    this.send({ type: 'match_finish', result });
  }

  swapHost(): void {
    this.send({ type: 'swap_host' });
  }

  uploadPackage(
    code: string,
    blob: Blob,
    chartHash: string,
    onProgress?: (pct: number) => void
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${this.httpBase}/api/rooms/${encodeURIComponent(code)}/package`);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.setRequestHeader('X-FSI-Hash', chartHash);

      xhr.upload.addEventListener('progress', (e) => {
        if (e.lengthComputable && e.total > 0) {
          const pct = Math.min(100, Math.round((e.loaded / e.total) * 100));
          onProgress?.(pct);
        }
      });

      xhr.addEventListener('load', () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          onProgress?.(100);
          resolve();
        } else {
          reject(new Error(xhr.responseText || `Upload failed (${xhr.status})`));
        }
      });

      xhr.addEventListener('error', () => reject(new Error('Network error during upload')));
      xhr.addEventListener('abort', () => reject(new Error('Upload aborted')));
      xhr.send(blob);
    });
  }

  async downloadPackage(
    code: string,
    onProgress?: (pct: number) => void
  ): Promise<Blob> {
    const q = this.playerId ? `?playerId=${encodeURIComponent(this.playerId)}` : '';
    const res = await fetch(`${this.httpBase}/api/rooms/${encodeURIComponent(code)}/package${q}`);
    if (!res.ok) {
      throw new Error(`Download failed (${res.status})`);
    }
    const total = Number(res.headers.get('Content-Length') || 0);
    if (!res.body || total <= 0) {
      const blob = await res.blob();
      onProgress?.(100);
      return blob;
    }

    const reader = res.body.getReader();
    const chunks: ArrayBuffer[] = [];
    let received = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value.slice().buffer);
        received += value.byteLength;
        onProgress?.(Math.min(100, Math.round((received / total) * 100)));
      }
    }

    return new Blob(chunks, { type: 'application/octet-stream' });
  }

  close(): void {
    this.closed = true;
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    this.ws?.close();
    this.ws = null;
  }
}
