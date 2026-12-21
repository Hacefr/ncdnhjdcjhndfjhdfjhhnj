import { RhythmEngine } from '../engine/rhythmEngine';
import {
  MpClient,
  type GuestLoadStage,
  type MatchVerdict,
  type RoomSnapshot,
  type SongPreviewMeta
} from '../multiplayer/mpClient';
import { listSongs, saveSong } from '../storage/db';
import {
  buildPackageBlob,
  parsePackageFile,
  triggerBlobDownload
} from '../storage/packageIO';
import { getSongVisualConsent } from '../storage/settings';
import type { AppScreen, GameplayModifiers, StoredSong, UserSettings } from '../types/fsi';
import { escapeHtml, formatDuration } from './utils';
import { resolveSongVisualConsent } from './visualConsentModal';

export interface MultiplayerCallbacks {
  settings: UserSettings;
  onNavigate: (screen: AppScreen) => void;
}

async function blobToSmallDataUrl(blob: Blob | undefined, maxDim: number): Promise<string | undefined> {
  if (!blob) return undefined;
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height, 1));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d');
      ctx?.drawImage(img, 0, 0, w, h);
      resolve(c.toDataURL('image/png'));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(undefined);
    };
    img.src = url;
  });
}

function makeFsipFilename(title: string): string {
  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'fsi-track';
  return `${slug}.fsip`;
}

function formatGuestStage(pct: number, stage: GuestLoadStage): string {
  if (stage === 'ready') return 'LOADED (100%)';
  if (stage === 'unpacking') return 'UNPACKING... (100%)';
  if (stage === 'downloading') return `LOADING ${pct}%`;
  return 'WAITING (0%)';
}

export function renderMultiplayerScreen(
  container: HTMLElement,
  cb: MultiplayerCallbacks
): () => void {
  let connected = false;
  let pingMs = 0;
  let room: RoomSnapshot | null = null;
  let localSongs: StoredSong[] = [];
  let activeSong: StoredSong | null = null;
  let isDownloadedGuestSong = false;
  let downloadedGuestBlob: Blob | null = null;
  let savedGuestToLibrary = false;

  let guestSelfLoadPct = 0;
  let hostUploading = false;
  let hostUploadPct = 0;
  let hostUploadSizeMb = '0.00';

  let allowSongVisuals = false;
  let statusLine = 'CONNECTING TO DEDICATED SERVER...';
  let errorLine = '';
  let transferBusy = false;
  let joinCodeInput = '';

  let inMatchView = false;
  let engine: RhythmEngine | null = null;
  let countdownTimer: number | null = null;
  let destroyed = false;

  const client = new MpClient(cb.settings.serverUrl, {
    onStatus: (isConn, ping) => {
      connected = isConn;
      pingMs = ping;
      if (isConn && !room) {
        statusLine = 'CONNECTED. CREATE OR JOIN A 2-4 PLAYER PVP ROOM.';
        errorLine = '';
      } else if (!isConn) {
        statusLine = 'DISCONNECTED FROM SERVER.';
      }
      if (!inMatchView) renderLobby();
    },
    onRoomState: (snap) => {
      const prevHash = room?.songPreview?.chartHash;
      room = snap;

      if (prevHash && snap.songPreview?.chartHash !== prevHash && !isMeHost()) {
        activeSong = null;
        isDownloadedGuestSong = false;
        downloadedGuestBlob = null;
        savedGuestToLibrary = false;
        guestSelfLoadPct = 0;
      }
      if (!inMatchView) renderLobby();
    },
    onPackageAvailable: async (code, sizeBytes) => {
      if (isMeHost()) return;
      transferBusy = true;
      errorLine = '';
      downloadedGuestBlob = null;
      savedGuestToLibrary = false;
      guestSelfLoadPct = 0;
      statusLine = `DOWNLOADING TRACK (${(sizeBytes / (1024 * 1024)).toFixed(2)} MB)... 0%`;
      client.sendDownloadProgress(0, 'downloading');
      renderLobby();

      let lastSentAt = 0;
      try {
        const blob = await client.downloadPackage(code, (pct) => {
          guestSelfLoadPct = pct;
          statusLine = `DOWNLOADING TRACK... ${pct}%`;
          const el = container.querySelector('#mp-status-line');
          if (el) el.textContent = statusLine;
          const bar = container.querySelector<HTMLDivElement>('#mp-guest-bar');
          if (bar) bar.style.width = `${pct}%`;

          const now = performance.now();
          if (pct === 100 || now - lastSentAt >= 80) {
            lastSentAt = now;
            client.sendDownloadProgress(pct, 'downloading');
          }
        });

        client.sendDownloadProgress(100, 'unpacking');
        statusLine = 'UNPACKING .FSIP...';
        renderLobby();

        activeSong = await parsePackageFile(blob, 'match.fsip');
        downloadedGuestBlob = blob;
        isDownloadedGuestSong = true;
        guestSelfLoadPct = 100;
        client.sendDownloadProgress(100, 'ready');
        statusLine = 'TRACK LOADED. READY UP OR DOWNLOAD .FSIP TO YOUR DEVICE.';
      } catch (err) {
        errorLine = err instanceof Error ? err.message : 'FAILED TO DOWNLOAD TRACK.';
        statusLine = '';
      } finally {
        transferBusy = false;
        renderLobby();
      }
    },
    onPlayerLoadProgress: (playerId, percent, stage) => {
      if (room) {
        const p = room.players.find((x) => x.id === playerId);
        if (p) {
          p.downloadPct = percent;
          p.loadStage = stage;
        }
      }
      if (!inMatchView) {
        const fill = container.querySelector<HTMLDivElement>(`[data-pfill="${playerId}"]`);
        const txt = container.querySelector<HTMLDivElement>(`[data-ptxt="${playerId}"]`);
        if (fill && txt) {
          fill.style.width = `${percent}%`;
          txt.textContent = formatGuestStage(percent, stage);
        } else {
          renderLobby();
        }
      }
    },
    onPackagePurged: () => {
      if (isMeHost()) {
        statusLine = 'ALL GUESTS DOWNLOADED TRACK. TEMP FILE DELETED FROM SERVER.';
        if (!inMatchView) renderLobby();
      }
    },
    onPrepareMatch: () => {
      void prepareAndSignalReady();
    },
    onMatchStart: (startAtServerMs) => {
      beginSynchronizedCountdown(startAtServerMs);
    },
    onOpponentHit: (playerId, playerName, evt) => {
      engine?.receiveRivalHit(playerId, playerName, evt);
    },
    onWaitingOpponent: () => {
      showMatchOverlay(`
        <div class="play-modal">
          <h2>Track Finished</h2>
          <div class="mono" style="font-size:12px;color:var(--text-dim)">
            WAITING FOR REMAINING PLAYERS TO FINISH...
          </div>
        </div>
      `);
    },
    onMatchResult: (verdict) => {
      showVerdictOverlay(verdict);
    },
    onOpponentLeft: (name) => {
      if (inMatchView) {
        cleanupMatch();
        inMatchView = false;
      }
      statusLine = `${name.toUpperCase()} LEFT THE ROOM.`;
      renderLobby();
    },
    onError: (msg) => {
      errorLine = msg;
      if (!inMatchView) renderLobby();
    }
  });

  function isMeHost(): boolean {
    return Boolean(room?.players.find((p) => p.id === client.playerId)?.isHost);
  }

  function getMe() {
    return room?.players.find((p) => p.id === client.playerId) ?? null;
  }

  function getRivals() {
    return (room?.players ?? []).filter((p) => p.id !== client.playerId);
  }

  function downloadGuestTrackToDevice() {
    if (!downloadedGuestBlob || !activeSong) return;
    const filename = makeFsipFilename(activeSong.manifest.title);
    triggerBlobDownload(downloadedGuestBlob, filename);
    statusLine = `DOWNLOADED ${filename.toUpperCase()} TO YOUR DEVICE.`;
    if (!inMatchView) renderLobby();
  }

  async function saveGuestTrackToLibrary() {
    if (!activeSong || savedGuestToLibrary) return;
    await saveSong(activeSong);
    savedGuestToLibrary = true;
    localSongs = await listSongs();
    statusLine = `SAVED "${activeSong.manifest.title.toUpperCase()}" TO YOUR LOCAL LIBRARY.`;
    if (!inMatchView) renderLobby();
  }

  async function hostSelectSong(song: StoredSong) {
    if (!room || !isMeHost() || transferBusy) return;
    transferBusy = true;
    errorLine = '';
    activeSong = song;
    isDownloadedGuestSong = false;
    downloadedGuestBlob = null;
    statusLine = `PACKING "${song.manifest.title.toUpperCase()}" FOR LOBBY...`;
    renderLobby();

    try {
      const portraitDataUrl = await blobToSmallDataUrl(song.assets.portrait, 380);
      const cardIconDataUrl = await blobToSmallDataUrl(song.assets.cardIcon, 96);

      const preview: SongPreviewMeta = {
        title: song.manifest.title,
        artist: song.manifest.artist,
        charter: song.manifest.charter,
        difficulty: song.manifest.difficulty,
        bpm: song.chart.bpm,
        noteCount: song.chart.notes.length,
        durationMs: song.manifest.durationMs,
        chartHash: song.manifest.chartHash,
        youtubeUrl: song.manifest.youtubeUrl,
        customVisuals: song.manifest.customVisuals,
        portraitDataUrl,
        cardIconDataUrl
      };

      client.setSongPreview(preview);

      const hasTrim =
        (song.editor?.startPosMs ?? song.manifest.trimStartMs) > 0 ||
        (song.editor?.endPosMs ?? song.manifest.trimEndMs) !== null;
      const pkg = await buildPackageBlob(song, {
        format: 'fsip',
        trimMode: hasTrim ? 'soft_trim' : 'full'
      });

      hostUploading = true;
      hostUploadPct = 0;
      hostUploadSizeMb = (pkg.blob.size / (1024 * 1024)).toFixed(2);
      statusLine = `UPLOADING TEMP .FSIP (${hostUploadSizeMb} MB): 0%`;
      renderLobby();

      await client.uploadPackage(room.code, pkg.blob, pkg.manifest.chartHash, (pct) => {
        hostUploadPct = pct;
        statusLine = `UPLOADING TEMP .FSIP (${hostUploadSizeMb} MB): ${pct}%`;
        const st = container.querySelector('#mp-status-line');
        if (st) st.textContent = statusLine;
        const txt = container.querySelector('#mp-host-upload-text');
        if (txt) txt.textContent = `UPLOADING TO SERVER (${hostUploadSizeMb} MB): ${pct}%`;
        const fill = container.querySelector<HTMLDivElement>('#mp-host-upload-fill');
        if (fill) fill.style.width = `${pct}%`;
      });

      hostUploading = false;
      statusLine = 'TEMP .FSIP STAGED ON SERVER. WAITING FOR PLAYERS TO LOAD...';
    } catch (err) {
      errorLine = err instanceof Error ? err.message : 'FAILED TO STAGE TRACK.';
      statusLine = '';
    } finally {
      hostUploading = false;
      transferBusy = false;
      renderLobby();
    }
  }

  async function prepareAndSignalReady() {
    if (!activeSong || !room) return;

    allowSongVisuals = await resolveSongVisualConsent(activeSong, cb.settings);
    if (destroyed) return;

    inMatchView = true;
    container.innerHTML = `
      <div class="play-screen">
        <video class="play-video" id="mp-video" playsinline></video>
        <canvas class="play-canvas" id="mp-canvas"></canvas>
        <div class="mp-countdown-overlay" id="mp-countdown">
          <div class="mono" style="font-size:13px;color:var(--text-dim)">PRELOADING AUDIO AND VIDEO...</div>
          <div class="mp-countdown-num mono" id="mp-countdown-num">SYNC</div>
        </div>
        <div class="play-overlay" id="mp-overlay" style="display:none"></div>
      </div>
    `;

    const videoEl = container.querySelector<HTMLVideoElement>('#mp-video')!;
    const canvasEl = container.querySelector<HTMLCanvasElement>('#mp-canvas')!;

    const fairMods: GameplayModifiers = {
      rate: 1.0,
      mirror: false,
      hidden: false,
      noFail: true,
      autoplay: false
    };

    const rivals = getRivals().map((r) => ({ id: r.id, name: r.name }));
    engine = new RhythmEngine(
      canvasEl,
      videoEl,
      activeSong,
      cb.settings,
      fairMods,
      {
        onPauseRequest: () => {
          showMatchOverlay(`
            <div class="play-modal">
              <h2>Live PvP Match</h2>
              <p style="font-size:13px;color:var(--text-dim)">
                Live matches cannot be paused. Continue playing or leave the room?
              </p>
              <div class="modal-actions">
                <button class="primary" id="mp-keep-playing">Continue</button>
                <button class="danger" id="mp-forfeit">Leave Match</button>
              </div>
            </div>
          `);
          container.querySelector('#mp-keep-playing')?.addEventListener('click', () => {
            const ov = container.querySelector<HTMLDivElement>('#mp-overlay');
            if (ov) ov.style.display = 'none';
          });
          container.querySelector('#mp-forfeit')?.addEventListener('click', () => {
            cleanupMatch();
            cb.onNavigate('welcome');
          });
        },
        onNoteJudged: (evt) => {
          client.sendNoteHit(evt);
        },
        onComplete: (res) => {
          client.sendMatchFinish(res);
        }
      },
      {
        allowSongCustomVisuals: allowSongVisuals,
        isMultiplayer: true,
        opponentName: rivals[0]?.name || 'OPPONENT',
        rivals
      }
    );

    await engine.prepare();
    if (destroyed) return;

    const label = container.querySelector('#mp-countdown .mono');
    if (label) label.textContent = 'WAITING FOR OTHER PLAYERS TO FINISH LOADING...';
    client.sendPrepared();
  }

  function beginSynchronizedCountdown(startAtServerMs: number) {
    const numEl = container.querySelector<HTMLDivElement>('#mp-countdown-num');
    const wrapEl = container.querySelector<HTMLDivElement>('#mp-countdown');
    const subEl = container.querySelector<HTMLDivElement>('#mp-countdown .mono');
    if (subEl) subEl.textContent = 'SYNCHRONIZED START';

    const update = () => {
      if (destroyed || !inMatchView) return;
      const remainMs = startAtServerMs - client.getServerNowMs();
      if (remainMs <= 0) {
        if (wrapEl) wrapEl.style.display = 'none';
        void engine?.start(true);
        return;
      }
      if (numEl) {
        numEl.textContent = String(Math.ceil(remainMs / 1000));
      }
      countdownTimer = window.setTimeout(update, Math.min(50, remainMs));
    };
    update();
  }

  function showMatchOverlay(html: string) {
    const ov = container.querySelector<HTMLDivElement>('#mp-overlay');
    if (!ov) return;
    ov.style.display = 'flex';
    ov.innerHTML = html;
  }

  function showVerdictOverlay(verdict: MatchVerdict) {
    const iWon = verdict.winnerId === client.playerId;
    const isDraw = verdict.winnerId === null;
    const winnerEntry = verdict.results.find((r) => r.playerId === verdict.winnerId);
    const headline = isDraw
      ? 'EXACT DRAW'
      : iWon
        ? '1ST PLACE - YOU WIN'
        : `WINNER: ${(winnerEntry?.name || 'RIVAL').toUpperCase()}`;
    const ytUrl = activeSong?.manifest.youtubeUrl ?? '';

    const cardsHtml = verdict.results
      .map(
        (r) => `
          <div class="result-cell" style="border-color:${r.rank === 1 ? '#ffffff' : 'var(--border)'}">
            <div class="result-cell-label mono">#${r.rank} ${escapeHtml(r.name)}${r.playerId === client.playerId ? ' (YOU)' : ''}</div>
            <div class="result-cell-value mono">${r.result.accuracy.toFixed(2)}% (${escapeHtml(r.result.grade)})</div>
            <div class="mono" style="font-size:11px;color:var(--text-dim);margin-top:4px">
              SCORE ${r.result.score} | MAX COMBO ${r.result.maxCombo} | MISS ${r.result.counts.MISS}
            </div>
          </div>
        `
      )
      .join('');

    showMatchOverlay(`
      <div class="play-modal" style="width:560px">
        <h2>${escapeHtml(headline)}</h2>
        <div class="mono" style="font-size:12px;color:var(--text-dim)">
          DECIDED BY: ${escapeHtml(verdict.reason)}
        </div>
        <div class="results-grid">${cardsHtml}</div>
        <div class="modal-actions">
          <button class="primary" id="mp-back-lobby">Back To Lobby</button>
          ${
            isDownloadedGuestSong && downloadedGuestBlob
              ? `<button id="mp-verdict-dl">Download .FSIP To Device</button>`
              : ''
          }
          ${
            isDownloadedGuestSong && activeSong
              ? `<button id="mp-save-song" ${savedGuestToLibrary ? 'disabled' : ''}>${savedGuestToLibrary ? 'Saved To Library' : 'Save To Library'}</button>`
              : ''
          }
          ${
            ytUrl
              ? `<a href="${escapeHtml(ytUrl)}" target="_blank" rel="noopener noreferrer" style="flex:1"><button type="button" style="width:100%">Original Song (YouTube)</button></a>`
              : ''
          }
        </div>
      </div>
    `);

    container.querySelector('#mp-verdict-dl')?.addEventListener('click', () => {
      downloadGuestTrackToDevice();
    });

    container.querySelector('#mp-save-song')?.addEventListener('click', async (e) => {
      await saveGuestTrackToLibrary();
      const btn = e.currentTarget as HTMLButtonElement;
      btn.textContent = 'Saved To Library';
      btn.disabled = true;
    });

    container.querySelector('#mp-back-lobby')?.addEventListener('click', () => {
      cleanupMatch();
      inMatchView = false;
      statusLine = 'RETURNED TO LOBBY. READY FOR REMATCH OR SWAP HOST.';
      renderLobby();
    });
  }

  function cleanupMatch() {
    if (countdownTimer !== null) {
      clearTimeout(countdownTimer);
      countdownTimer = null;
    }
    engine?.destroy();
    engine = null;
  }

  function renderLobby() {
    if (inMatchView) return;
    const me = getMe();
    const rivals = getRivals();
    const host = isMeHost();

    let bodyHtml = '';

    if (!room) {
      bodyHtml = `
        <div class="mp-grid">
          <div class="mp-box">
            <h3>Host A PvP Room (2-4 Players)</h3>
            <p style="font-size:12px;color:var(--text-dim);line-height:1.5">
              Pick any track from your client-side library. The server temporarily relays the .fsip
              to all guests and deletes it immediately after everyone finishes loading.
            </p>
            <div class="mono" style="font-size:12px;color:var(--text-dim)">
              PLAYER NAME: ${escapeHtml(cb.settings.playerName)} | LOCAL TRACKS: ${localSongs.length}
            </div>
            <button class="primary" id="mp-create" ${!connected ? 'disabled' : ''}>Create PvP Room</button>
          </div>

          <div class="mp-box">
            <h3>Join A PvP Room (2-4 Players)</h3>
            <p style="font-size:12px;color:var(--text-dim);line-height:1.5">
              Enter the 5-character room code from the host. You do not need the song files ahead of time.
            </p>
            <div class="editor-row">
              <input type="text" id="mp-join-code" maxlength="8" placeholder="ROOM CODE" value="${escapeHtml(joinCodeInput)}" style="text-transform:uppercase;font-family:var(--font-mono)" />
              <button class="primary" id="mp-join" ${!connected ? 'disabled' : ''}>Join</button>
            </div>
          </div>
        </div>
      `;
    } else {
      const preview = room.songPreview;

      const playersHtml = room.players
        .map((p) => {
          const showLoadBar = Boolean(preview) && !p.isHost;
          return `
            <div class="mp-player-row ${p.ready ? 'ready' : ''}" style="flex-direction:column;align-items:stretch;gap:6px">
              <div style="display:flex;justify-content:space-between;align-items:center">
                <span>
                  <strong>${escapeHtml(p.name)}</strong>
                  ${p.id === client.playerId ? ' (YOU)' : ''}
                  ${p.isHost ? ' [HOST]' : ''}
                </span>
                <span class="mono" style="font-size:11px">
                  ${p.ready ? 'READY' : 'NOT READY'}
                </span>
              </div>
              ${
                showLoadBar
                  ? `
                    <div class="mp-progress-wrap">
                      <div class="mono" style="font-size:10px;color:var(--text-dim)" data-ptxt="${p.id}">
                        ${escapeHtml(formatGuestStage(p.downloadPct, p.loadStage))}
                      </div>
                      <div class="mp-progress-track" style="height:6px">
                        <div class="mp-progress-fill" data-pfill="${p.id}" style="width:${p.downloadPct}%"></div>
                      </div>
                    </div>
                  `
                  : ''
              }
            </div>
          `;
        })
        .join('');

      const allowPortraitPreview =
        preview &&
        !cb.settings.safeStreamerMode &&
        (cb.settings.enableCustomPortraits ||
          getSongVisualConsent(preview.chartHash) === 'allow');

      let progressBlockHtml = '';
      if (preview && host && hostUploading) {
        progressBlockHtml = `
          <div class="mp-progress-wrap" style="position:relative;z-index:2">
            <div class="mono" style="font-size:11px;color:#ffffff" id="mp-host-upload-text">
              UPLOADING TO SERVER (${hostUploadSizeMb} MB): ${hostUploadPct}%
            </div>
            <div class="mp-progress-track">
              <div class="mp-progress-fill" id="mp-host-upload-fill" style="width:${hostUploadPct}%"></div>
            </div>
          </div>
        `;
      } else if (preview && !host && transferBusy) {
        progressBlockHtml = `
          <div class="mp-progress-wrap" style="position:relative;z-index:2">
            <div class="mono" style="font-size:11px;color:#ffffff">
              LOADING SONG: ${guestSelfLoadPct}%
            </div>
            <div class="mp-progress-track">
              <div class="mp-progress-fill" id="mp-guest-bar" style="width:${guestSelfLoadPct}%"></div>
            </div>
          </div>
        `;
      }

      const guestKeepHtml =
        !host && isDownloadedGuestSong && activeSong && downloadedGuestBlob
          ? `
            <button class="editor-btn-sm" id="mp-lobby-dl-device">Download .FSIP To Device</button>
            <button class="editor-btn-sm" id="mp-lobby-save-lib" ${savedGuestToLibrary ? 'disabled' : ''}>
              ${savedGuestToLibrary ? 'Saved To Library' : 'Save To Library'}
            </button>
          `
          : '';

      const previewHtml = preview
        ? `
          <div class="mp-preview-card">
            ${
              allowPortraitPreview && preview.portraitDataUrl
                ? `<img class="mp-preview-portrait" src="${preview.portraitDataUrl}" alt="" />`
                : ''
            }
            <div style="position:relative;z-index:2">
              <div class="mono" style="font-size:11px;color:var(--text-dim)">${escapeHtml(preview.difficulty)} | BPM ${preview.bpm} | ${preview.noteCount} NOTES | ${formatDuration(preview.durationMs)}</div>
              <div style="font-size:22px;font-weight:800;text-transform:uppercase;margin:4px 0">${escapeHtml(preview.title)}</div>
              <div style="font-size:12px;color:var(--text-dim)">${escapeHtml(preview.artist || 'Unknown Artist')} / ${escapeHtml(preview.charter || 'Unknown Charter')}</div>
            </div>
            ${progressBlockHtml}
            <div style="position:relative;z-index:2;display:flex;gap:8px;flex-wrap:wrap;align-items:center">
              ${guestKeepHtml}
              ${
                preview.youtubeUrl
                  ? `<a href="${escapeHtml(preview.youtubeUrl)}" target="_blank" rel="noopener noreferrer"><button class="editor-btn-sm" type="button">Original Song (YouTube)</button></a>`
                  : ''
              }
              <span class="tag">${activeSong ? 'LOADED LOCALLY' : 'AWAITING TRANSFER'}</span>
            </div>
          </div>
        `
        : `<div class="mp-preview-card"><div class="mono" style="font-size:12px;color:var(--text-dim)">WAITING FOR HOST TO SELECT A TRACK FROM THEIR LIBRARY...</div></div>`;

      const hostPickerHtml = host
        ? `
          <div class="mp-box">
            <h3>Select Track From Your Library (${localSongs.length})</h3>
            ${
              localSongs.length === 0
                ? `<div class="mono" style="font-size:12px;color:var(--text-dim)">NO TRACKS IN YOUR LIBRARY YET. CREATE ONE IN THE EDITOR OR IMPORT A .FSIP FILE.</div>`
                : `<div class="mp-song-pick-list">
                    ${localSongs
                      .map(
                        (s) => `
                          <div class="mp-song-pick ${activeSong?.id === s.id ? 'active' : ''}" data-pick="${s.id}">
                            <span><strong>${escapeHtml(s.manifest.title.toUpperCase())}</strong> (${s.chart.notes.length} notes)</span>
                            <span class="mono">${formatDuration(s.manifest.durationMs)}</span>
                          </div>
                        `
                      )
                      .join('')}
                  </div>`
            }
          </div>
        `
        : `
          <div class="mp-box">
            <h3>Match View Settings</h3>
            <div class="mono" style="font-size:12px;color:var(--text-dim);line-height:1.6">
              OPPONENT MINI-LANE: ${cb.settings.opponentLanePosition.toUpperCase()} (${Math.round(cb.settings.opponentLaneOpacity * 100)}% OPACITY)<br/>
              CUSTOM TRACK BAR: ${cb.settings.enableCustomTrackBar ? 'ENABLED' : 'OFF (DEFAULT)'}<br/>
              WIN CONDITION: HIGHEST ACCURACY % (2-4 PLAYERS)
            </div>
            <button class="editor-btn-sm" id="mp-open-settings">Change In Settings</button>
          </div>
        `;

      const canReady =
        Boolean(preview) &&
        Boolean(activeSong) &&
        rivals.length >= 1 &&
        !transferBusy &&
        !hostUploading &&
        (host ? room.allGuestsLoaded : true);

      bodyHtml = `
        <div class="mp-code-banner">
          <div>
            <div class="mono" style="font-size:11px;color:var(--text-dim)">ROOM CODE (UP TO 4 PLAYERS)</div>
            <div class="mp-code-value mono">${escapeHtml(room.code)}</div>
          </div>
          <div style="display:flex;gap:8px">
            <button id="mp-copy-code">Copy Code</button>
            ${host && rivals.length >= 1 ? `<button id="mp-swap-host">Pass Host</button>` : ''}
            <button class="danger" id="mp-leave">Leave Room</button>
          </div>
        </div>

        <div class="mp-grid">
          <div class="mp-box">
            <h3>Players (${room.players.length}/${room.maxPlayers || 4})</h3>
            ${playersHtml}
            ${rivals.length === 0 ? '<div class="mono" style="font-size:11px;color:var(--text-dim)">WAITING FOR AT LEAST 1 MORE PLAYER TO JOIN...</div>' : ''}
            <button class="${me?.ready ? '' : 'primary'}" id="mp-ready" ${!canReady ? 'disabled' : ''}>
              ${me?.ready ? 'Cancel Ready' : 'Ready For Match'}
            </button>
          </div>

          <div class="mp-box">
            <h3>Selected Track Preview</h3>
            ${previewHtml}
          </div>
        </div>

        ${hostPickerHtml}
      `;
    }

    container.innerHTML = `
      <div class="mp-screen">
        <div class="topbar">
          <button id="mp-back">Back</button>
          <div class="topbar-title">PvP Multiplayer (2-4 Players)</div>
          <div class="mono" style="font-size:12px;color:${connected ? '#ffffff' : '#d93838'}">
            ${connected ? `SERVER ONLINE (${pingMs}MS)` : 'SERVER OFFLINE'}
          </div>
        </div>

        <div class="mp-body">
          <div class="mp-center">
            <div class="mono" style="font-size:12px;color:var(--text-dim)" id="mp-status-line">${escapeHtml(statusLine)}</div>
            ${errorLine ? `<div class="editor-error mono">${escapeHtml(errorLine)}</div>` : ''}
            ${bodyHtml}
          </div>
        </div>
      </div>
    `;

    container.querySelector('#mp-back')?.addEventListener('click', () => cb.onNavigate('welcome'));
    container.querySelector('#mp-create')?.addEventListener('click', () => {
      errorLine = '';
      client.createRoom(cb.settings.playerName || 'Host');
    });

    const codeInput = container.querySelector<HTMLInputElement>('#mp-join-code');
    codeInput?.addEventListener('input', () => {
      joinCodeInput = codeInput.value.toUpperCase();
    });
    container.querySelector('#mp-join')?.addEventListener('click', () => {
      const code = (codeInput?.value || '').trim().toUpperCase();
      if (!code) return;
      errorLine = '';
      client.joinRoom(code, cb.settings.playerName || 'Player');
    });

    container.querySelector('#mp-copy-code')?.addEventListener('click', () => {
      if (room) {
        void navigator.clipboard?.writeText(room.code);
        statusLine = `COPIED ROOM CODE ${room.code}.`;
        renderLobby();
      }
    });
    container.querySelector('#mp-swap-host')?.addEventListener('click', () => {
      activeSong = null;
      downloadedGuestBlob = null;
      savedGuestToLibrary = false;
      client.swapHost();
    });
    container.querySelector('#mp-leave')?.addEventListener('click', () => {
      client.close();
      cb.onNavigate('welcome');
    });
    container.querySelector('#mp-ready')?.addEventListener('click', () => {
      client.setReady(!me?.ready);
    });
    container.querySelector('#mp-open-settings')?.addEventListener('click', () => {
      client.close();
      cb.onNavigate('settings');
    });
    container.querySelector('#mp-lobby-dl-device')?.addEventListener('click', () => {
      downloadGuestTrackToDevice();
    });
    container.querySelector('#mp-lobby-save-lib')?.addEventListener('click', () => {
      void saveGuestTrackToLibrary();
    });

    container.querySelectorAll<HTMLDivElement>('[data-pick]').forEach((row) => {
      row.addEventListener('click', () => {
        const found = localSongs.find((s) => s.id === row.dataset.pick);
        if (found) void hostSelectSong(found);
      });
    });
  }

  void (async () => {
    localSongs = await listSongs();
    renderLobby();
    client.connect();
  })();

  return () => {
    destroyed = true;
    cleanupMatch();
    client.close();
  };
}
