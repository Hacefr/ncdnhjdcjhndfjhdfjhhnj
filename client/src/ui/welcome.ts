import type { AppScreen } from '../types/fsi';

export interface WelcomeCallbacks {
  songCount: number;
  onNavigate: (screen: AppScreen) => void;
  onImport: () => void;
}

export function renderWelcomeScreen(
  container: HTMLElement,
  cb: WelcomeCallbacks
): () => void {
  container.innerHTML = `
    <div class="welcome-screen">
      <div class="welcome-header">
        <div class="brand-mark">FSI</div>
        <div class="brand-meta mono">LIBRARY: ${cb.songCount} ${cb.songCount === 1 ? 'TRACK' : 'TRACKS'}</div>
      </div>

      <div class="welcome-center">
        <h1 class="welcome-title">Finally Some Instrumentals</h1>
        <p class="welcome-subtitle">
          1-player rhythm track editor and player. No bundled songs. Load your own MP3 or MP4 files,
          chart live with StartPos, export .fsi or .fsip packages, or play 1v1 accuracy matches.
        </p>

        <div class="welcome-actions">
          <button class="primary" data-go="freeplay">
            <span>Song Library</span>
            <span class="mono">[ENTER]</span>
          </button>
          <button data-go="community">
            <span>Community Hub</span>
            <span class="mono">[H]</span>
          </button>
          <button data-go="editor">
            <span>Track Editor</span>
            <span class="mono">[E]</span>
          </button>
          <button id="btn-welcome-import">
            <span>Import .FSI / .FSIP</span>
            <span class="mono">[I]</span>
          </button>
          <button data-go="multiplayer">
            <span>PvP Multiplayer (2-4P)</span>
            <span class="mono">[M]</span>
          </button>
          <button data-go="settings" style="grid-column: 1 / -1">
            <span>Settings</span>
            <span class="mono">[TAB]</span>
          </button>
        </div>
      </div>

      <div class="welcome-footer mono">
        <span>DRAG AND DROP .FSI OR .FSIP FILES ANYWHERE</span>
        <span>DEFAULT VISUALS: MINIMAL / SAFE</span>
      </div>
    </div>
  `;

  container.querySelectorAll<HTMLButtonElement>('[data-go]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.go as AppScreen;
      cb.onNavigate(target);
    });
  });

  container.querySelector('#btn-welcome-import')?.addEventListener('click', () => cb.onImport());

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      cb.onNavigate('freeplay');
    } else if (e.key === 'e' || e.key === 'E') {
      e.preventDefault();
      cb.onNavigate('editor');
    } else if (e.key === 'i' || e.key === 'I') {
      e.preventDefault();
      cb.onImport();
    } else if (e.key === 'h' || e.key === 'H') {
      e.preventDefault();
      cb.onNavigate('community' as any);
    } else if (e.key === 'm' || e.key === 'M') {
      e.preventDefault();
      cb.onNavigate('multiplayer');
    } else if (e.key === 'Tab') {
      e.preventDefault();
      cb.onNavigate('settings');
    }
  };

  window.addEventListener('keydown', onKeyDown);
  return () => window.removeEventListener('keydown', onKeyDown);
}
