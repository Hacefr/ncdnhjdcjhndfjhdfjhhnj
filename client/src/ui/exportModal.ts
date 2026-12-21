import {
  buildPackageBlob,
  triggerBlobDownload,
  type ExportTrimMode
} from '../storage/packageIO';
import type { StoredSong } from '../types/fsi';
import { escapeHtml, formatDuration } from './utils';

export function openExportModal(song: StoredSong): void {
  const existing = document.getElementById('fsi-export-overlay');
  if (existing) existing.remove();

  let format: 'fsi' | 'fsip' = 'fsip';
  let trimMode: ExportTrimMode =
    (song.editor?.startPosMs ?? 0) > 0 || song.editor?.endPosMs !== null
      ? 'soft_trim'
      : 'full';
  let busy = false;
  let statusMsg = '';
  let errorMsg = '';

  const startPosMs = song.editor?.startPosMs ?? 0;
  const endPosMs = song.editor?.endPosMs ?? null;

  const overlay = document.createElement('div');
  overlay.id = 'fsi-export-overlay';
  overlay.className = 'play-overlay';

  function render() {
    overlay.innerHTML = `
      <div class="play-modal" style="width:520px">
        <h2>Export Package</h2>
        <div class="mono" style="font-size:12px;color:var(--text-dim)">
          TRACK: ${escapeHtml(song.manifest.title.toUpperCase())} | STARTPOS: ${formatDuration(startPosMs)} | ENDPOS: ${endPosMs !== null ? formatDuration(endPosMs) : 'END'}
        </div>

        <div class="editor-field">
          <label>1. File Format</label>
          <div class="radio-stack">
            <div class="radio-card ${format === 'fsip' ? 'active' : ''}" data-fmt="fsip">
              <div>
                <div class="radio-card-title">.FSIP (Playable File)</div>
                <div class="radio-card-desc">Compiled playable package for Song Library and 1v1 Multiplayer.</div>
              </div>
            </div>
            <div class="radio-card ${format === 'fsi' ? 'active' : ''}" data-fmt="fsi">
              <div>
                <div class="radio-card-title">.FSI (Editable Project File)</div>
                <div class="radio-card-desc">Saves full project + editor state (StartPos, snap, zoom) to continue editing in another browser.</div>
              </div>
            </div>
          </div>
        </div>

        <div class="editor-field">
          <label>2. StartPos / Media Trimming</label>
          <div class="radio-stack">
            <div class="radio-card ${trimMode === 'full' ? 'active' : ''}" data-trim="full">
              <div>
                <div class="radio-card-title">Full Track (Start At 0:00)</div>
                <div class="radio-card-desc">Exports the complete MP3/MP4 and plays from the beginning.</div>
              </div>
            </div>
            <div class="radio-card ${trimMode === 'soft_trim' ? 'active' : ''}" data-trim="soft_trim">
              <div>
                <div class="radio-card-title">Save From StartPos (Soft Trim - Instant)</div>
                <div class="radio-card-desc">Keeps original media file intact, but gameplay begins at StartPos (${formatDuration(startPosMs)})${endPosMs !== null ? ` and ends at ${formatDuration(endPosMs)}` : ''}.</div>
              </div>
            </div>
            <div class="radio-card ${trimMode === 'hard_trim' ? 'active' : ''}" data-trim="hard_trim">
              <div>
                <div class="radio-card-title">Hard Trim MP3 / MP4 In Browser (FFmpeg.wasm)</div>
                <div class="radio-card-desc">Physically cuts the audio/video to [StartPos -> EndPos], shifts all notes to 0:00, and shrinks file size.</div>
              </div>
            </div>
          </div>
        </div>

        ${statusMsg ? `<div class="mono" style="font-size:12px;color:#ffffff">${escapeHtml(statusMsg)}</div>` : ''}
        ${errorMsg ? `<div class="editor-error mono">${escapeHtml(errorMsg)}</div>` : ''}

        <div class="modal-actions">
          <button class="primary" id="btn-do-export" ${busy ? 'disabled' : ''}>
            ${busy ? 'Exporting...' : `Download .${format.toUpperCase()}`}
          </button>
          <button id="btn-close-export" ${busy ? 'disabled' : ''}>Close</button>
        </div>
      </div>
    `;

    if (!busy) {
      overlay.querySelectorAll<HTMLDivElement>('[data-fmt]').forEach((el) => {
        el.addEventListener('click', () => {
          format = el.dataset.fmt as 'fsi' | 'fsip';
          render();
        });
      });
      overlay.querySelectorAll<HTMLDivElement>('[data-trim]').forEach((el) => {
        el.addEventListener('click', () => {
          trimMode = el.dataset.trim as ExportTrimMode;
          render();
        });
      });
    }

    overlay.querySelector('#btn-close-export')?.addEventListener('click', () => overlay.remove());
    overlay.querySelector('#btn-do-export')?.addEventListener('click', async () => {
      busy = true;
      errorMsg = '';
      statusMsg = 'PREPARING EXPORT...';
      render();

      try {
        const result = await buildPackageBlob(song, {
          format,
          trimMode,
          onProgress: (msg) => {
            statusMsg = msg;
            render();
          }
        });
        triggerBlobDownload(result.blob, result.filename);
        statusMsg = `DOWNLOADED ${result.filename.toUpperCase()} (${(result.blob.size / (1024 * 1024)).toFixed(2)} MB)`;
      } catch (err) {
        errorMsg =
          err instanceof Error
            ? `EXPORT FAILED: ${err.message}. TRY SOFT TRIM IF HARD TRIM IS UNAVAILABLE.`
            : 'EXPORT FAILED.';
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
