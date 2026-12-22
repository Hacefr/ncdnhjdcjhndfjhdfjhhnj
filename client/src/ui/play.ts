import { submitGlobalScore } from '../storage/auth';
import { RhythmEngine, type PlayResults } from '../engine/rhythmEngine';
import { getSong, saveScore } from '../storage/db';
import { loadModifiers } from '../storage/settings';
import type { AppScreen, GameplayModifiers, StoredSong, UserSettings } from '../types/fsi';
import { escapeHtml } from './utils';
import { resolveSongVisualConsent } from './visualConsentModal';

export interface PlayCallbacks {
  songId: string;
  settings: UserSettings;
  startFromMs?: number;
  returnScreen?: AppScreen;
  onNavigate: (screen: AppScreen, songId?: string) => void;
}

export function renderPlayScreen(
  container: HTMLElement,
  cb: PlayCallbacks
): () => void {
  let engine: RhythmEngine | null = null;
  let currentSong: StoredSong | null = null;
  let modifiers: GameplayModifiers = loadModifiers();
  let allowCustomVisuals = false;
  let paused = false;
  let destroyed = false;
  let globalRankMsg = "";

  const returnTo: AppScreen = cb.returnScreen ?? 'freeplay';

  container.innerHTML = `
    <div class="play-screen">
      <video class="play-video" id="play-video" playsinline></video>
      <canvas class="play-canvas" id="play-canvas"></canvas>
      <div class="play-overlay" id="play-overlay" style="display:none"></div>
    </div>
  `;

  const videoEl = container.querySelector<HTMLVideoElement>('#play-video')!;
  const canvasEl = container.querySelector<HTMLCanvasElement>('#play-canvas')!;
  const overlayEl = container.querySelector<HTMLDivElement>('#play-overlay')!;

  function showPauseModal() {
    paused = true;
    engine?.pause();
    overlayEl.style.display = 'flex';
    overlayEl.innerHTML = `
      <div class="play-modal">
        <h2>Paused</h2>
        <div class="mono" style="font-size:12px;color:var(--text-dim)">
          ${currentSong ? escapeHtml(currentSong.manifest.title.toUpperCase()) : ''}
        </div>
        <div class="modal-actions">
          <button class="primary" id="btn-resume">Resume</button>
          <button id="btn-restart">Restart</button>
          <button id="btn-exit">${returnTo === 'editor' ? 'Back To Editor' : 'Exit'}</button>
        </div>
      </div>
    `;

    overlayEl.querySelector('#btn-resume')?.addEventListener('click', () => {
      paused = false;
      overlayEl.style.display = 'none';
      engine?.resume();
    });
    overlayEl.querySelector('#btn-restart')?.addEventListener('click', () => {
      paused = false;
      overlayEl.style.display = 'none';
      void startRun();
    });
    overlayEl.querySelector('#btn-exit')?.addEventListener('click', () => {
      cb.onNavigate(returnTo, returnTo === 'editor' ? cb.songId : undefined);
    });
  }

  function showResultsModal(res: PlayResults) {
    overlayEl.style.display = 'flex';
    const ytUrl = currentSong?.manifest.youtubeUrl ?? '';
    overlayEl.innerHTML = `
      <div class="play-modal">
        <h2>Track Complete</h2>
        <div class="results-grid">
          <div class="result-cell">
            <div class="result-cell-label">Grade</div>
            <div class="result-cell-value mono">${escapeHtml(res.grade)}</div>
          </div>
          <div class="result-cell">
            <div class="result-cell-label">Accuracy</div>
            <div class="result-cell-value mono">${res.accuracy.toFixed(2)}%</div>
          </div>
          <div class="result-cell">
            <div class="result-cell-label">Score</div>
            <div class="result-cell-value mono">${res.score.toLocaleString()}</div>
          </div>
          <div class="result-cell">
            <div class="result-cell-label">Max Combo</div>
            <div class="result-cell-value mono">${res.maxCombo}</div>
          </div>
        </div>

        <div class="judge-breakdown mono">
          <div class="result-cell"><div class="result-cell-label">SICK</div><div>${res.counts.SICK}</div></div>
          <div class="result-cell"><div class="result-cell-label">GOOD</div><div>${res.counts.GOOD}</div></div>
          <div class="result-cell"><div class="result-cell-label">BAD</div><div>${res.counts.BAD}</div></div>
          <div class="result-cell"><div class="result-cell-label">MISS</div><div>${res.counts.MISS}</div></div>
        </div>

        <div class="mono" style="font-size:12px;color:var(--text-dim)">
          AVG OFFSET: ${res.avgOffsetMs >= 0 ? '+' : ''}${res.avgOffsetMs.toFixed(1)}ms
          <div id="play-global-rank" style="color:#ffea00;margin-top:3px">${escapeHtml(globalRankMsg)}</div>
          ${modifiers.autoplay ? ' | AUTOPLAY (SCORE NOT SAVED)' : ''}
        </div>

        <div class="modal-actions">
          <button class="primary" id="btn-retry">Retry</button>
          ${
            ytUrl
              ? `<a href="${escapeHtml(ytUrl)}" target="_blank" rel="noopener noreferrer" style="flex:1"><button type="button" style="width:100%">Original Song (YouTube)</button></a>`
              : ''
          }
          <button id="btn-done">${returnTo === 'editor' ? 'Back To Editor' : returnTo === 'community' ? 'Back To Community Hub' : 'Song Library'}</button>
        </div>
      </div>
    `;

    overlayEl.querySelector('#btn-retry')?.addEventListener('click', () => {
      overlayEl.style.display = 'none';
      void startRun();
    });
    overlayEl.querySelector('#btn-done')?.addEventListener('click', () => {
      cb.onNavigate(returnTo, returnTo === 'editor' ? cb.songId : undefined);
    });
  }

  async function startRun() {
    if (engine) {
      engine.destroy();
      engine = null;
    }
    if (!currentSong || destroyed) return;

    modifiers = loadModifiers();
    engine = new RhythmEngine(
      canvasEl,
      videoEl,
      currentSong,
      cb.settings,
      modifiers,
      {
        onPauseRequest: () => {
          if (paused) {
            paused = false;
            overlayEl.style.display = 'none';
            engine?.resume();
          } else {
            showPauseModal();
          }
        },
        onComplete: (res) => {
          if (currentSong && !modifiers.autoplay && cb.startFromMs === undefined) {
            void saveScore({
              songId: currentSong.id,
              chartHash: currentSong.manifest.chartHash,
              bestScore: res.score,
              bestAccuracy: res.accuracy,
              bestGrade: res.grade,
              maxCombo: res.maxCombo,
              comboBadge: res.comboBadge,
              playCount: 1,
              updatedAt: Date.now()
            });
          }
          if (currentSong && !modifiers.autoplay) {
            submitGlobalScore(currentSong.manifest.chartHash, {
              score: res.score,
              accuracy: res.accuracy,
              grade: res.grade,
              comboBadge: res.comboBadge,
              maxCombo: res.maxCombo
            }).then((sub) => {
              const el = container.querySelector<HTMLElement>("#play-global-rank");
              if (sub.rank) {
                globalRankMsg = `GLOBAL LEADERBOARD: #${sub.rank} ${sub.isNewBest ? "(NEW BEST!)" : ""}`;
                if (el) el.textContent = globalRankMsg;
              } else if (sub.error === "Not logged in") {
                globalRankMsg = "SIGN IN VIA COMMUNITY HUB TO POST SCORES TO GLOBAL LEADERBOARD";
                if (el) {
                  el.style.color = "#aaaaaa";
                  el.textContent = globalRankMsg;
                }
              }
            });
          }
          showResultsModal(res);
        }
      },
      {
        startFromMs: cb.startFromMs,
        allowSongCustomVisuals: allowCustomVisuals
      }
    );

    await engine.start();
  }

  void (async () => {
    const song = await getSong(cb.songId);
    if (!song || destroyed) {
      if (!destroyed) cb.onNavigate(returnTo);
      return;
    }
    currentSong = song;
    allowCustomVisuals = await resolveSongVisualConsent(song, cb.settings);
    if (destroyed) return;
    await startRun();
  })();

  return () => {
    destroyed = true;
    engine?.destroy();
    engine = null;
  };
}
