import { MediaClock } from '../audio/mediaClock';
import { deleteSong, listScores, listSongs } from '../storage/db';
import { getSongVisualConsent, loadModifiers, saveModifiers } from '../storage/settings';
import type {
  AppScreen,
  GameplayModifiers,
  SongScoreRecord,
  StoredSong,
  UserSettings
} from '../types/fsi';
import { escapeHtml, formatDuration } from './utils';

export interface FreeplayCallbacks {
  settings: UserSettings;
  onNavigate: (screen: AppScreen, songId?: string) => void;
  onImport: () => void;
}

const RATE_STEPS = [0.75, 0.9, 1.0, 1.1, 1.25, 1.5];

export function renderFreeplayScreen(
  container: HTMLElement,
  cb: FreeplayCallbacks
): () => void {
  let songs: StoredSong[] = [];
  let scores: Record<string, SongScoreRecord> = {};
  let modifiers: GameplayModifiers = loadModifiers();
  let activeCategory = 'ALL';
  let selectedIndex = 0;
  const objectUrls: string[] = [];

  const previewClock = new MediaClock();
  let previewTimer: number | null = null;
  let currentPreviewSongId: string | null = null;

  function revokeUrls() {
    while (objectUrls.length > 0) {
      const u = objectUrls.pop();
      if (u) URL.revokeObjectURL(u);
    }
  }

  function getFilteredSongs(): StoredSong[] {
    if (activeCategory === 'ALL') return songs;
    if (activeCategory === 'PROJECTS (.FSI)') {
      return songs.filter((s) => s.manifest.format === 'fsi');
    }
    if (activeCategory === 'PLAYABLE (.FSIP)') {
      return songs.filter((s) => s.manifest.format === 'fsip');
    }
    return songs.filter((s) => (s.manifest.category || 'UNCATEGORIZED').toUpperCase() === activeCategory);
  }

  function getCategories(): string[] {
    const base = ['ALL', 'PROJECTS (.FSI)', 'PLAYABLE (.FSIP)'];
    const custom = new Set<string>();
    for (const s of songs) {
      if (s.manifest.category) custom.add(s.manifest.category.toUpperCase());
    }
    return [...base, ...Array.from(custom)];
  }

  
  function stopAllPreviewAudio() {
    if (previewTimer !== null) {
      window.clearTimeout(previewTimer);
      previewTimer = null;
    }
    currentPreviewSongId = null;
    try {
      previewClock.pause();
      previewClock.dispose();
    } catch {}
  }

  function triggerSongPreviewAudio(song: StoredSong | null) {
    if (previewTimer !== null) {
      window.clearTimeout(previewTimer);
      previewTimer = null;
    }
    if (!song || song.id === currentPreviewSongId) return;

    previewClock.pause();
    currentPreviewSongId = song.id;

    if (!song.audioBlob && !song.videoBlob) return;

    previewTimer = window.setTimeout(async () => {
      try {
        await previewClock.load({
          audioBlob: song.audioBlob,
          videoBlob: song.videoBlob,
          playbackRate: 1.0
        });
        const startMs = song.manifest.previewStartMs || song.manifest.trimStartMs || 0;
        await previewClock.play(startMs);
      } catch {
        // ignore preview playback errors
      }
    }, 280);
  }

  function render() {
    revokeUrls();
    const filtered = getFilteredSongs();
    if (selectedIndex >= filtered.length) {
      selectedIndex = Math.max(0, filtered.length - 1);
    }
    const selected = filtered[selectedIndex] ?? null;
    const scoreRec = selected ? scores[selected.id] : undefined;

    triggerSongPreviewAudio(selected);

    const categoriesHtml = getCategories()
      .map(
        (cat) => `
          <button class="tab-btn ${cat === activeCategory ? 'active' : ''}" data-cat="${escapeHtml(cat)}">
            ${escapeHtml(cat)}
          </button>
        `
      )
      .join('');

    const topStatsHtml = selected
      ? `
        <div class="mono">
          <div><span class="stat-label">SCORE:</span>${scoreRec ? scoreRec.bestScore.toLocaleString() : '0'}</div>
          <div><span class="stat-label">ACCURACY:</span>${scoreRec ? `${scoreRec.bestAccuracy.toFixed(2)}%` : '--'}</div>
        </div>
      `
      : `<div class="mono"><span class="stat-label">NO TRACK SELECTED</span></div>`;

    let bodyHtml = '';

    if (songs.length === 0) {
      bodyHtml = `
        <div class="empty-library">
          <h2>Library Empty</h2>
          <p>
            FSI ships with no default tracks. Create a new chart from your own MP3 or MP4 file
            in the editor, or import an existing .fsi / .fsip file.
          </p>
          <div class="showcase-actions">
            <button class="primary" id="btn-empty-editor">Create New Chart</button>
            <button id="btn-empty-import">Import .FSI / .FSIP</button>
            <button id="btn-empty-multiplayer">Join PvP Lobby</button>
          </div>
        </div>
      `;
    } else if (filtered.length === 0) {
      bodyHtml = `
        <div class="empty-library">
          <h2>No Tracks In This Tab</h2>
          <p>Switch to ALL or create a new track in the editor.</p>
        </div>
      `;
    } else {
      const listHtml = filtered
        .map((song, idx) => {
          const rec = scores[song.id];
          const grade = rec ? rec.bestGrade : '-';
          const badgeHtml =
            rec?.comboBadge === 'PFC'
              ? '<span class="badge-pfc">PFC</span>'
              : rec?.comboBadge === 'FC'
                ? '<span class="badge-fc">FC</span>'
                : '';

          const allowCardIcon =
            !cb.settings.safeStreamerMode &&
            (cb.settings.enableCustomPortraits ||
              getSongVisualConsent(song.manifest.chartHash) === 'allow');

          let iconHtml = `<span>${escapeHtml(song.manifest.format.toUpperCase())}</span>`;
          if (allowCardIcon && song.assets.cardIcon) {
            const url = URL.createObjectURL(song.assets.cardIcon);
            objectUrls.push(url);
            iconHtml = `<img src="${url}" alt="" />`;
          }

          return `
            <div class="song-card ${idx === selectedIndex ? 'selected' : ''}" data-idx="${idx}">
              <div class="song-card-icon">${iconHtml}</div>
              <div>
                <div class="song-card-title">${escapeHtml(song.manifest.title)}</div>
                <div class="song-card-sub">${escapeHtml(song.manifest.artist || 'Unknown Artist')} / ${escapeHtml(song.manifest.charter || 'Unknown Charter')}</div>
              </div>
              <div style="display:flex;flex-direction:column;align-items:flex-end;gap:2px">
                <div class="song-card-grade mono">${escapeHtml(grade)}</div>
                ${badgeHtml}
              </div>
            </div>
          `;
        })
        .join('');

      let portraitHtml = '';
      if (selected) {
        const allowPortrait =
          !cb.settings.safeStreamerMode &&
          (cb.settings.enableCustomPortraits ||
            getSongVisualConsent(selected.manifest.chartHash) === 'allow');

        if (allowPortrait && selected.assets.portrait) {
          const pUrl = URL.createObjectURL(selected.assets.portrait);
          objectUrls.push(pUrl);
          portraitHtml = `<img class="showcase-portrait" src="${pUrl}" alt="" />`;
        }
      }

      const showcaseHtml = selected
        ? `
          <div class="song-showcase">
            ${portraitHtml}
            <div class="showcase-info">
              <div class="showcase-category mono">${escapeHtml(selected.manifest.format.toUpperCase())} / ${escapeHtml(selected.manifest.difficulty || 'STANDARD')}</div>
              <div class="showcase-title">${escapeHtml(selected.manifest.title)}</div>
              <div class="showcase-meta">
                <div>ARTIST: ${escapeHtml(selected.manifest.artist || 'Unknown')}</div>
                <div>CHARTER: ${escapeHtml(selected.manifest.charter || 'Unknown')}</div>
                <div class="mono">BPM: ${selected.chart.bpm} | NOTES: ${selected.chart.notes.length} | LENGTH: ${formatDuration(selected.manifest.durationMs)}</div>
                ${scoreRec?.maxCombo ? `<div class="mono" style="color:#ffea00">BEST COMBO: ${scoreRec.maxCombo}</div>` : ''}
              </div>
              <div class="showcase-tags">
                ${selected.audioBlob ? '<span class="tag">AUDIO</span>' : ''}
                ${selected.videoBlob ? '<span class="tag">VIDEO</span>' : ''}
                ${selected.manifest.customVisuals.hasPortrait ? '<span class="tag">PORTRAIT</span>' : ''}
                ${selected.manifest.customVisuals.hasNoteSkin ? '<span class="tag">NOTE SKIN</span>' : ''}
                ${selected.manifest.customVisuals.hasCharacter ? '<span class="tag">CHARACTER</span>' : ''}
                ${selected.manifest.customVisuals.hasTrackBar ? '<span class="tag">TRACK BAR</span>' : ''}
                ${selected.manifest.customVisuals.hasParticles ? '<span class="tag">PARTICLES</span>' : ''}
              </div>

              <div class="mod-strip">
                <span class="mono" style="font-size:11px;color:var(--text-dim);margin-right:4px">MODS:</span>
                <button class="mod-chip ${modifiers.rate !== 1 ? 'active' : ''}" id="mod-rate">RATE ${modifiers.rate.toFixed(2)}X</button>
                <button class="mod-chip ${modifiers.mirror ? 'active' : ''}" id="mod-mirror">MIRROR</button>
                <button class="mod-chip ${modifiers.hidden ? 'active' : ''}" id="mod-hidden">HIDDEN</button>
                <button class="mod-chip ${modifiers.autoplay ? 'active' : ''}" id="mod-auto">AUTOPLAY</button>
              </div>
            </div>

            <div class="showcase-actions">
              <button class="primary" id="btn-play-song">Play Track</button>
              <button id="btn-edit-song">Open In Editor</button>
              ${
                selected.manifest.youtubeUrl
                  ? `<a href="${escapeHtml(selected.manifest.youtubeUrl)}" target="_blank" rel="noopener noreferrer"><button type="button">Original Song (YouTube)</button></a>`
                  : ''
              }
              <button class="danger" id="btn-delete-song">Delete</button>
            </div>
          </div>
        `
        : '';

      bodyHtml = `
        <div class="song-list-pane">${listHtml}</div>
        ${showcaseHtml}
      `;
    }

    container.innerHTML = `
      <div class="freeplay-screen">
        <div class="freeplay-topbar">
          <button id="btn-back">Back</button>
          <div class="tab-strip">${categoriesHtml}</div>
          <div class="top-stats">${topStatsHtml}</div>
        </div>

        <div class="freeplay-body">
          ${bodyHtml}
        </div>

        <div class="freeplay-bottombar">
          <div class="key-hints">
            <span><span class="key-cap">UP/DOWN</span>Select</span>
            <span><span class="key-cap">ENTER</span>Play</span>
            <span><span class="key-cap">E</span>Editor</span>
            <span><span class="key-cap">TAB</span>Settings</span>
            <span><span class="key-cap">ESC</span>Back</span>
          </div>
          <div style="display:flex;align-items:center;gap:12px">
            <button class="editor-btn-sm" id="btn-fp-import">Import .FSI / .FSIP</button>
            <div class="mono">LOCAL LIBRARY: ${songs.length}</div>
          </div>
        </div>
      </div>
    `;

    container.querySelector("#btn-back")?.addEventListener("click", () => {
      stopAllPreviewAudio();
      cb.onNavigate("welcome");
    });
    container.querySelector("#btn-empty-editor")?.addEventListener("click", () => {
      stopAllPreviewAudio();
      cb.onNavigate("editor");
    });
    container.querySelector('#btn-empty-import')?.addEventListener('click', () => cb.onImport());
    container.querySelector('#btn-fp-import')?.addEventListener('click', () => cb.onImport());
    container.querySelector("#btn-empty-multiplayer")?.addEventListener("click", () => {
      stopAllPreviewAudio();
      cb.onNavigate("multiplayer");
    });

    container.querySelectorAll<HTMLButtonElement>('[data-cat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeCategory = btn.dataset.cat ?? 'ALL';
        selectedIndex = 0;
        render();
      });
    });

    container.querySelectorAll<HTMLDivElement>('.song-card').forEach((card) => {
      card.addEventListener('click', () => {
        selectedIndex = Number(card.dataset.idx ?? 0);
        render();
      });
    });

    if (selected) {
      container.querySelector('#mod-rate')?.addEventListener('click', () => {
        const curIdx = RATE_STEPS.findIndex((r) => Math.abs(r - modifiers.rate) < 0.01);
        modifiers.rate = RATE_STEPS[(curIdx + 1) % RATE_STEPS.length];
        saveModifiers(modifiers);
        render();
      });
      container.querySelector('#mod-mirror')?.addEventListener('click', () => {
        modifiers.mirror = !modifiers.mirror;
        saveModifiers(modifiers);
        render();
      });
      container.querySelector('#mod-hidden')?.addEventListener('click', () => {
        modifiers.hidden = !modifiers.hidden;
        saveModifiers(modifiers);
        render();
      });
      container.querySelector('#mod-auto')?.addEventListener('click', () => {
        modifiers.autoplay = !modifiers.autoplay;
        saveModifiers(modifiers);
        render();
      });

      container.querySelector("#btn-play-song")?.addEventListener("click", () => {
        stopAllPreviewAudio();
        cb.onNavigate("play", selected.id);
      });
      container.querySelector("#btn-edit-song")?.addEventListener("click", () => {
        stopAllPreviewAudio();
        cb.onNavigate("editor", selected.id);
      });
      container.querySelector('#btn-delete-song')?.addEventListener('click', async () => {
        previewClock.pause();
        await deleteSong(selected.id);
        await loadData();
      });
    }
  }

  async function loadData() {
    [songs, scores] = await Promise.all([listSongs(), listScores()]);
    render();
  }

  const onKeyDown = (e: KeyboardEvent) => {
    const filtered = getFilteredSongs();
    if (e.key === "Escape") {
      e.preventDefault();
      stopAllPreviewAudio();
      cb.onNavigate("welcome");
    } else if (e.key === "Tab") {
      e.preventDefault();
      stopAllPreviewAudio();
      cb.onNavigate("settings");
    } else if (e.key === 'ArrowDown' && filtered.length > 0) {
      e.preventDefault();
      selectedIndex = (selectedIndex + 1) % filtered.length;
      render();
    } else if (e.key === 'ArrowUp' && filtered.length > 0) {
      e.preventDefault();
      selectedIndex = (selectedIndex - 1 + filtered.length) % filtered.length;
      render();
    } else if (e.key === "Enter" && filtered[selectedIndex]) {
      e.preventDefault();
      stopAllPreviewAudio();
      cb.onNavigate("play", filtered[selectedIndex].id);
    } else if ((e.key === "e" || e.key === "E") && filtered[selectedIndex]) {
      e.preventDefault();
      stopAllPreviewAudio();
      cb.onNavigate("editor", filtered[selectedIndex].id);
    }
  };

  window.addEventListener('keydown', onKeyDown);
  void loadData();

  return () => {
    stopAllPreviewAudio();
    window.removeEventListener("keydown", onKeyDown);
    revokeUrls();
  };
}
