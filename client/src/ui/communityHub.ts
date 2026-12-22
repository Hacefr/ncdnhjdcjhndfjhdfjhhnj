import { MediaClock } from '../audio/mediaClock';
import { getSong, saveSong } from '../storage/db';
import { parsePackageFile } from '../storage/packageIO';
import type { AppScreen, StoredSong, UserSettings } from '../types/fsi';
import { escapeHtml, formatDuration } from './utils';
import { resolveSongVisualConsent } from './visualConsentModal';

export interface CommunityTrackSummary {
  id: string;
  title: string;
  artist: string;
  charter: string;
  difficulty: string;
  bpm: number;
  noteCount: number;
  durationMs: number;
  chartHash: string;
  youtubeUrl: string;
  isOriginalSong: boolean;
  verified: boolean;
  featured: boolean;
  downloads: number;
  fileSizeBytes: number;
  customVisuals: {
    hasPortrait: boolean;
    hasCardIcon: boolean;
    hasNoteSkin: boolean;
    hasTrackBar: boolean;
    hasCharacter: boolean;
    hasFlashes: boolean;
    hasParticles: boolean;
  };
  portraitDataUrl?: string;
  cardIconDataUrl?: string;
  createdAt: number;
}

export interface CommunityHubCallbacks {
  settings: UserSettings;
  onNavigate: (screen: AppScreen, songId?: string) => void;
}

const ADMIN_PASS = 'Readofredo2951';

export function renderCommunityHubScreen(
  container: HTMLElement,
  cb: CommunityHubCallbacks
): () => void {
  let tracks: CommunityTrackSummary[] = [];
  let selectedIndex = 0;
  let activeTab: 'ALL' | 'VERIFIED' | 'ORIGINALS' = 'ALL';
  let searchQuery = '';
  let loading = true;
  let downloadingId: string | null = null;
  let downloadedIds = new Set<string>();
  let statusMessage = '';
  let errorMessage = '';

  let isAdmin = false;
  const previewClock = new MediaClock();
  let previewTimer: number | null = null;
  let currentPreviewTrackId: string | null = null;

  async function fetchTracks() {
    loading = true;
    errorMessage = '';
    render();
    try {
      let q = `/api/community/tracks?`;
      if (searchQuery.trim()) q += `q=${encodeURIComponent(searchQuery.trim())}&`;
      if (activeTab === 'VERIFIED') q += `verified=true&`;
      if (activeTab === 'ORIGINALS') q += `originals=true&`;
      const res = await fetch(q);
      const data = await res.json();
      tracks = data.tracks || [];
      loading = false;
    } catch {
      errorMessage = 'FAILED TO REACH COMMUNITY HUB. MAKE SURE SERVER IS RUNNING.';
      loading = false;
    }
    render();
  }

  async function downloadTrackToLibrary(track: CommunityTrackSummary) {
    if (downloadingId) return;
    downloadingId = track.id;
    statusMessage = `DOWNLOADING "${track.title.toUpperCase()}"...`;
    render();

    try {
      const res = await fetch(`/api/community/download/${encodeURIComponent(track.id)}`);
      if (!res.ok) throw new Error(`Download failed (${res.status})`);
      const blob = await res.blob();
      const song: StoredSong = await parsePackageFile(blob, `${track.title}.fsip`);
      await saveSong(song);
      downloadedIds.add(track.id);

      // Immediate visual consent prompt
      await resolveSongVisualConsent(song, cb.settings);

      statusMessage = `ADDED "${song.manifest.title.toUpperCase()}" TO LOCAL LIBRARY!`;
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : 'DOWNLOAD FAILED.';
    } finally {
      downloadingId = null;
      render();
    }
  }

  async function adminToggleVerify(track: CommunityTrackSummary) {
    const next = !track.verified;
    try {
      const res = await fetch(`/api/community/admin/verify/${encodeURIComponent(track.id)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Key': ADMIN_PASS
        },
        body: JSON.stringify({ verified: next })
      });
      const data = await res.json();
      if (!res.ok) {
        alert(data.error || 'Verification failed');
      } else {
        track.verified = next;
        render();
      }
    } catch {
      alert('Network error while toggling verify');
    }
  }

  async function adminToggleFeature(track: CommunityTrackSummary) {
    const next = !track.featured;
    try {
      await fetch(`/api/community/admin/feature/${encodeURIComponent(track.id)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Key': ADMIN_PASS
        },
        body: JSON.stringify({ featured: next })
      });
      track.featured = next;
      render();
    } catch {
      alert('Network error while toggling feature');
    }
  }

  async function adminDeleteTrack(track: CommunityTrackSummary) {
    if (!confirm(`ADMIN: Permanently delete "${track.title}" from the Community Hub?`)) return;
    try {
      await fetch(`/api/community/admin/delete/${encodeURIComponent(track.id)}`, {
        method: 'DELETE',
        headers: { 'X-Admin-Key': ADMIN_PASS }
      });
      tracks = tracks.filter((t) => t.id !== track.id);
      render();
    } catch {
      alert('Network error while deleting track');
    }
  }

  function triggerAudioPreview(track: CommunityTrackSummary | null) {
    if (previewTimer !== null) {
      window.clearTimeout(previewTimer);
      previewTimer = null;
    }
    if (!track || track.id === currentPreviewTrackId) return;

    previewClock.pause();
    currentPreviewTrackId = track.id;

    // Fetch and preview audio
    previewTimer = window.setTimeout(async () => {
      try {
        const res = await fetch(`/api/community/download/${encodeURIComponent(track.id)}`);
        if (!res.ok) return;
        const blob = await res.blob();
        const parsed = await parsePackageFile(blob, 'preview.fsip');
        if (parsed.audioBlob || parsed.videoBlob) {
          await previewClock.load({
            audioBlob: parsed.audioBlob,
            videoBlob: parsed.videoBlob,
            playbackRate: 1.0
          });
          const startMs = parsed.manifest.previewStartMs || parsed.manifest.trimStartMs || 0;
          await previewClock.play(startMs);
        }
      } catch {
        // ignore preview errors
      }
    }, 450);
  }

  function render() {
    if (selectedIndex >= tracks.length) {
      selectedIndex = Math.max(0, tracks.length - 1);
    }
    const selected = tracks[selectedIndex] ?? null;

    triggerAudioPreview(selected);

    let listHtml = '';
    if (loading) {
      listHtml = `<div class="empty-library"><div class="mono">LOADING COMMUNITY HUB...</div></div>`;
    } else if (tracks.length === 0) {
      listHtml = `
        <div class="empty-library">
          <h2>No Community Tracks Found</h2>
          <p>Be the first to publish! Create a chart in the Editor and click "Publish to Hub".</p>
        </div>
      `;
    } else {
      listHtml = tracks
        .map((t, idx) => {
          const isSel = idx === selectedIndex;
          const verifiedBadge = t.verified ? '<span class="badge-verified">VERIFIED</span>' : '';
          const featuredBadge = t.featured ? '<span class="badge-featured">FEATURED</span>' : '';
          const origBadge = t.isOriginalSong ? '<span class="badge-original">ORIGINAL</span>' : '';
          const cardIconHtml = t.cardIconDataUrl
            ? `<img src="${t.cardIconDataUrl}" alt="" />`
            : `<span>${escapeHtml(t.difficulty.slice(0, 3).toUpperCase())}</span>`;

          return `
            <div class="song-card ${isSel ? 'selected' : ''}" data-idx="${idx}">
              <div class="song-card-icon">${cardIconHtml}</div>
              <div style="overflow:hidden">
                <div class="song-card-title">${escapeHtml(t.title)}</div>
                <div class="song-card-sub">${escapeHtml(t.artist || 'Unknown')} / ${escapeHtml(t.charter || 'Unknown')}</div>
              </div>
              <div style="display:flex;flex-direction:column;align-items:flex-end;gap:3px">
                ${featuredBadge}
                ${verifiedBadge}
                ${origBadge}
              </div>
            </div>
          `;
        })
        .join('');
    }

    let showcaseHtml = '';
    if (selected) {
      const allowPortrait =
        !cb.settings.safeStreamerMode &&
        (cb.settings.enableCustomPortraits || selected.verified);
      const portraitHtml =
        allowPortrait && selected.portraitDataUrl
          ? `<img class="showcase-portrait" src="${selected.portraitDataUrl}" alt="" />`
          : '';

      const isDownloaded = downloadedIds.has(selected.id);
      const isBusy = downloadingId === selected.id;

      let adminControlsHtml = '';
      if (isAdmin) {
        adminControlsHtml = `
          <div style="display:flex;gap:6px;margin-top:10px;padding:8px;border:1px dashed #ff3b56;background:#0d0004">
            <span class="admin-badge">ADMIN:</span>
            <button class="editor-btn-sm" id="btn-adm-verify">${selected.verified ? 'Unverify' : 'Set Verified'}</button>
            <button class="editor-btn-sm" id="btn-adm-feat">${selected.featured ? 'Unfeature' : 'Set Featured'}</button>
            <button class="editor-btn-sm danger" id="btn-adm-del">Delete From Hub</button>
          </div>
        `;
      }

      showcaseHtml = `
        <div class="song-showcase">
          ${portraitHtml}
          <div class="showcase-info">
            <div style="display:flex;gap:6px;margin-bottom:6px;align-items:center">
              ${selected.featured ? '<span class="badge-featured">FEATURED</span>' : ''}
              ${selected.verified ? '<span class="badge-verified">VERIFIED</span>' : ''}
              ${selected.isOriginalSong ? '<span class="badge-original">ORIGINAL TRACK</span>' : ''}
              <span class="showcase-category mono">${escapeHtml(selected.difficulty.toUpperCase())}</span>
            </div>
            <div class="showcase-title">${escapeHtml(selected.title)}</div>
            <div class="showcase-meta">
              <div>ARTIST: ${escapeHtml(selected.artist || 'Unknown')}</div>
              <div>CHARTER: ${escapeHtml(selected.charter || 'Unknown')}</div>
              <div class="mono">BPM: ${selected.bpm} | NOTES: ${selected.noteCount} | LENGTH: ${formatDuration(selected.durationMs)}</div>
              <div class="mono" style="color:var(--text-dim);margin-top:2px">DOWNLOADS: ${selected.downloads || 0} | SIZE: ${(selected.fileSizeBytes / (1024 * 1024)).toFixed(2)} MB</div>
            </div>

            <div class="showcase-tags">
              ${selected.customVisuals.hasPortrait ? '<span class="tag">PORTRAIT</span>' : ''}
              ${selected.customVisuals.hasNoteSkin ? '<span class="tag">NOTE SKIN</span>' : ''}
              ${selected.customVisuals.hasTrackBar ? '<span class="tag">TRACK BAR</span>' : ''}
              ${selected.customVisuals.hasCharacter ? '<span class="tag">CHARACTER</span>' : ''}
              ${selected.customVisuals.hasParticles ? '<span class="tag">PARTICLES</span>' : ''}
            </div>

            ${adminControlsHtml}
          </div>

          <div class="showcase-actions">
            <button class="primary" id="btn-hub-dl" ${isBusy ? 'disabled' : ''}>
              ${isBusy ? 'Downloading...' : isDownloaded ? 'Re-Download To Library' : 'Download To Library'}
            </button>
            ${
              selected.youtubeUrl
                ? `<a href="${escapeHtml(selected.youtubeUrl)}" target="_blank" rel="noopener noreferrer"><button type="button">Original Song (YouTube)</button></a>`
                : ''
            }
          </div>
        </div>
      `;
    }

    container.innerHTML = `
      <div class="hub-screen">
        <div class="hub-topbar">
          <button id="btn-hub-back">Back</button>
          <div style="display:flex;gap:10px;align-items:center;justify-content:center">
            <input type="text" class="hub-search-input" id="hub-search" placeholder="Search track, artist, charter..." value="${escapeHtml(searchQuery)}" />
            <div class="tab-strip">
              <button class="tab-btn ${activeTab === 'ALL' ? 'active' : ''}" data-tab="ALL">ALL</button>
              <button class="tab-btn ${activeTab === 'VERIFIED' ? 'active' : ''}" data-tab="VERIFIED">VERIFIED ONLY</button>
              <button class="tab-btn ${activeTab === 'ORIGINALS' ? 'active' : ''}" data-tab="ORIGINALS">ORIGINALS</button>
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:8px">
            <button class="editor-btn-sm" id="btn-hub-admin">${isAdmin ? 'Admin Mode (Active)' : 'Admin'}</button>
          </div>
        </div>

        <div class="freeplay-body">
          <div class="song-list-pane">${listHtml}</div>
          ${showcaseHtml}
        </div>

        <div class="freeplay-bottombar">
          <div class="key-hints">
            <span><span class="key-cap">UP/DOWN</span>Select</span>
            <span><span class="key-cap">ENTER</span>Download</span>
            <span><span class="key-cap">ESC</span>Back</span>
          </div>
          <div class="mono">
            ${statusMessage ? `<span style="color:#ffea00;margin-right:12px">${escapeHtml(statusMessage)}</span>` : ''}
            ${errorMessage ? `<span style="color:#ff3b56;margin-right:12px">${escapeHtml(errorMessage)}</span>` : ''}
            COMMUNITY CHARTS: ${tracks.length}
          </div>
        </div>
      </div>
    `;

    container.querySelector('#btn-hub-back')?.addEventListener('click', () => {
      previewClock.dispose();
      cb.onNavigate('welcome');
    });

    const searchInput = container.querySelector<HTMLInputElement>('#hub-search');
    searchInput?.addEventListener('change', () => {
      searchQuery = searchInput.value;
      void fetchTracks();
    });

    container.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.tab as any;
        selectedIndex = 0;
        void fetchTracks();
      });
    });

    container.querySelectorAll<HTMLDivElement>('.song-card').forEach((card) => {
      card.addEventListener('click', () => {
        selectedIndex = Number(card.dataset.idx ?? 0);
        render();
      });
    });

    if (selected) {
      container.querySelector('#btn-hub-dl')?.addEventListener('click', () => {
        void downloadTrackToLibrary(selected);
      });
      container.querySelector('#btn-adm-verify')?.addEventListener('click', () => {
        void adminToggleVerify(selected);
      });
      container.querySelector('#btn-adm-feat')?.addEventListener('click', () => {
        void adminToggleFeature(selected);
      });
      container.querySelector('#btn-adm-del')?.addEventListener('click', () => {
        void adminDeleteTrack(selected);
      });
    }

    container.querySelector('#btn-hub-admin')?.addEventListener('click', () => {
      if (isAdmin) {
        isAdmin = false;
        render();
        return;
      }
      const pass = window.prompt('Enter Admin Password:');
      if (pass === ADMIN_PASS) {
        isAdmin = true;
        render();
      } else if (pass !== null) {
        alert('Invalid Admin Password.');
      }
    });
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      previewClock.dispose();
      cb.onNavigate('welcome');
    } else if (e.key === 'ArrowDown' && tracks.length > 0) {
      e.preventDefault();
      selectedIndex = (selectedIndex + 1) % tracks.length;
      render();
    } else if (e.key === 'ArrowUp' && tracks.length > 0) {
      e.preventDefault();
      selectedIndex = (selectedIndex - 1 + tracks.length) % tracks.length;
      render();
    } else if (e.key === 'Enter' && tracks[selectedIndex]) {
      e.preventDefault();
      void downloadTrackToLibrary(tracks[selectedIndex]);
    }
  };

  window.addEventListener('keydown', onKeyDown);
  void fetchTracks();

  return () => {
    if (previewTimer !== null) clearTimeout(previewTimer);
    previewClock.dispose();
    window.removeEventListener('keydown', onKeyDown);
  };
}
