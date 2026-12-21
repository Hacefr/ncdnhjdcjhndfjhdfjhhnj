import { getSongVisualConsent, setSongVisualConsent } from '../storage/settings';
import type { StoredSong, UserSettings } from '../types/fsi';
import { escapeHtml } from './utils';

export function songHasCustomVisuals(song: StoredSong): boolean {
  const cv = song.manifest.customVisuals;
  return Boolean(
    cv.hasPortrait ||
      cv.hasCardIcon ||
      cv.hasNoteSkin ||
      cv.hasTrackBar ||
      cv.hasCharacter ||
      song.assets.portrait ||
      song.assets.noteSkinAtlas ||
      song.assets.receptorSkinAtlas ||
      song.assets.trackBarIcon ||
      song.assets.characterSheet
  );
}

/**
 * Resolves whether custom visuals should be turned on for this song.
 * Shows the warning prompt when a song bundles custom visuals and the user has not already decided.
 */
export function resolveSongVisualConsent(
  song: StoredSong,
  settings: UserSettings
): Promise<boolean> {
  if (settings.safeStreamerMode) return Promise.resolve(false);
  if (!songHasCustomVisuals(song)) return Promise.resolve(false);

  const remembered = getSongVisualConsent(song.manifest.chartHash);
  if (remembered === 'allow') return Promise.resolve(true);
  if (remembered === 'deny') return Promise.resolve(false);

  const tags: string[] = [];
  if (song.manifest.customVisuals.hasPortrait || song.assets.portrait) tags.push('PORTRAIT');
  if (song.manifest.customVisuals.hasNoteSkin || song.assets.noteSkinAtlas || song.assets.receptorSkinAtlas)
    tags.push('NOTE / RECEPTOR SKIN');
  if (song.manifest.customVisuals.hasTrackBar || song.assets.trackBarIcon) tags.push('TRACK BAR');
  if (song.manifest.customVisuals.hasCharacter || song.assets.characterSheet) tags.push('CHARACTER');
  if (song.manifest.customVisuals.hasFlashes) tags.push('SCREEN FLASHES');

  return new Promise<boolean>((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'play-overlay';
    overlay.innerHTML = `
      <div class="play-modal" style="width:480px">
        <h2>Custom Visuals Warning</h2>
        <p style="font-size:13px;line-height:1.5;color:#ffffff">
          This song uses custom visuals and skins to fit the song's aesthetic, would you like to turn them on?
        </p>
        <div class="showcase-tags" style="margin-bottom:4px">
          ${tags.map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join('')}
        </div>
        <label style="display:flex;align-items:center;gap:8px;font-size:12px;color:var(--text-dim);cursor:pointer">
          <input type="checkbox" id="consent-remember" />
          <span>Remember my choice for this song</span>
        </label>
        <div class="modal-actions">
          <button class="primary" id="btn-consent-yes">Turn On Visuals</button>
          <button id="btn-consent-no">Keep Default Look</button>
        </div>
      </div>
    `;

    const finish = (allowed: boolean) => {
      const remember =
        overlay.querySelector<HTMLInputElement>('#consent-remember')?.checked ?? false;
      if (remember) {
        setSongVisualConsent(song.manifest.chartHash, allowed ? 'allow' : 'deny');
      }
      overlay.remove();
      resolve(allowed);
    };

    overlay.querySelector('#btn-consent-yes')?.addEventListener('click', () => finish(true));
    overlay.querySelector('#btn-consent-no')?.addEventListener('click', () => finish(false));
    document.body.appendChild(overlay);
  });
}
