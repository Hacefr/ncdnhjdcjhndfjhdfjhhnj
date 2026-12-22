import { getSavedToken, getSavedUser } from '../storage/auth';
import { buildPackageBlob } from '../storage/packageIO';
import { validateYouTubeUrl } from '../storage/youtube';
import type { StoredSong } from '../types/fsi';
import { escapeHtml } from './utils';

async function blobToDataUrl(blob: Blob | undefined, maxDim: number): Promise<string | undefined> {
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
      c.getContext('2d')?.drawImage(img, 0, 0, w, h);
      resolve(c.toDataURL('image/png'));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(undefined);
    };
    img.src = url;
  });
}

export function openPublishModal(song: StoredSong): void {
  const existing = document.getElementById('fsi-publish-modal');
  if (existing) existing.remove();

  let isOriginalSong = false;
  let youtubeUrl = song.manifest.youtubeUrl || '';
  let busy = false;
  let statusMsg = '';
  let errorMsg = '';

  const overlay = document.createElement('div');
  overlay.id = 'fsi-publish-modal';
  overlay.className = 'play-overlay';

  function render() {
    overlay.innerHTML = `
      <div class="play-modal" style="width:520px">
        <h2>Publish To Community Hub</h2>
        <p style="font-size:12px;color:var(--text-dim);line-height:1.5">
          Share your chart with the FSI community! Others can stream, download, and play 1v1 with your track.
        </p>

        <div class="editor-panel">
          <div class="mono" style="font-size:13px;font-weight:700">${escapeHtml(song.manifest.title.toUpperCase())}</div>
          <div class="mono" style="font-size:11px;color:var(--text-dim)">
            ARTIST: ${escapeHtml(song.manifest.artist || 'Unknown')} | CHARTER: ${escapeHtml(song.manifest.charter || 'Unknown')} | ${song.chart.notes.length} NOTES
          </div>
        </div>

        <div class="editor-field">
          <label>Original Song YouTube Link</label>
          <input type="url" id="pub-yt" placeholder="https://www.youtube.com/watch?v=..." value="${escapeHtml(youtubeUrl)}" />
          <div style="font-size:11px;color:var(--text-dim);margin-top:2px">
            Credits the music creator. Required for Verified status unless original track.
          </div>
        </div>

        <label style="display:flex;align-items:center;gap:8px;font-size:12px;color:#ffffff;cursor:pointer">
          <input type="checkbox" id="pub-orig" ${isOriginalSong ? 'checked' : ''} />
          <span>This track is an original musical creation made by me / my team</span>
        </label>

        <div class="editor-status mono" style="font-size:11px">
          VERIFIED ELIGIBILITY: ${youtubeUrl || isOriginalSong ? '<span style="color:#ffea00">ELIGIBLE FOR VERIFICATION</span>' : '<span style="color:#ff3b56">INELIGIBLE (Needs YouTube link or Original check)</span>'}
        </div>

        ${statusMsg ? `<div class="mono" style="font-size:12px;color:#ffffff">${escapeHtml(statusMsg)}</div>` : ''}
        ${errorMsg ? `<div class="editor-error mono">${escapeHtml(errorMsg)}</div>` : ''}

        <div class="modal-actions">
          <button class="primary" id="btn-do-publish" ${busy ? 'disabled' : ''}>
            ${busy ? 'Publishing...' : 'Publish Track'}
          </button>
          <button id="btn-close-publish" ${busy ? 'disabled' : ''}>Close</button>
        </div>
      </div>
    `;

    overlay.querySelector('#btn-close-publish')?.addEventListener('click', () => overlay.remove());

    const ytInput = overlay.querySelector<HTMLInputElement>('#pub-yt');
    ytInput?.addEventListener('input', () => {
      youtubeUrl = ytInput.value.trim();
      render();
    });

    const origCheck = overlay.querySelector<HTMLInputElement>('#pub-orig');
    origCheck?.addEventListener('change', () => {
      isOriginalSong = origCheck.checked;
      render();
    });

    overlay.querySelector('#btn-do-publish')?.addEventListener('click', async () => {
      busy = true;
      errorMsg = '';
      statusMsg = 'PACKING .FSIP FOR COMMUNITY HUB...';
      render();

      try {
        const validatedYt = validateYouTubeUrl(youtubeUrl);
        if (youtubeUrl && validatedYt === null) {
          throw new Error('Invalid YouTube URL: only youtube.com or youtu.be links allowed');
        }

        const pkg = await buildPackageBlob(song, {
          format: 'fsip',
          trimMode: 'soft_trim'
        });

        statusMsg = 'GENERATING PREVIEW ARTWORK...';
        render();

        const portraitDataUrl = await blobToDataUrl(song.assets.portrait, 380);
        const cardIconDataUrl = await blobToDataUrl(song.assets.cardIcon, 96);

        statusMsg = 'UPLOADING .FSIP PACKAGE...';
        render();

        // 1. Upload .fsip blob
        const upRes = await fetch(`/api/community/upload/${encodeURIComponent(song.id)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: pkg.blob
        });
        if (!upRes.ok) throw new Error(`Upload failed (${upRes.status})`);
        const upData = await upRes.json();

        statusMsg = 'PUBLISHING TO CATALOG...';
        render();

        // 2. Publish metadata
        const pubRes = await fetch(`/api/community/publish`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: getSavedToken() ? `Bearer ${getSavedToken()}` : ''
          },
          body: JSON.stringify({
            id: song.id,
            title: song.manifest.title,
            artist: song.manifest.artist,
            charter: song.manifest.charter,
            difficulty: song.manifest.difficulty,
            bpm: song.chart.bpm,
            noteCount: song.chart.notes.length,
            durationMs: song.manifest.durationMs,
            chartHash: song.manifest.chartHash,
            youtubeUrl: validatedYt || '',
            isOriginalSong,
            fileSizeBytes: upData.fileSizeBytes || pkg.blob.size,
            storagePath: `/data/community-packages/${song.id}.fsip`,
            customVisuals: song.manifest.customVisuals,
            portraitDataUrl,
            cardIconDataUrl
          })
        });

        if (!pubRes.ok) throw new Error(`Catalog publish failed (${pubRes.status})`);

        statusMsg = 'PUBLISHED SUCCESSFULLY! TRACK IS NOW LIVE IN COMMUNITY HUB.';
      } catch (err) {
        errorMsg = err instanceof Error ? err.message : 'Publish failed.';
        statusMsg = '';
      } finally {
        busy = false;
        render();
      }
    });
  }

  document.body.appendChild(overlay);
  render();
}
