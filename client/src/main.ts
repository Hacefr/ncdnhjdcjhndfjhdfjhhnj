import { renderCommunityHubScreen } from './ui/communityHub';
import './styles/main.css';
import { listSongs } from './storage/db';
import { loadSettings } from './storage/settings';
import type { AppScreen, UserSettings } from './types/fsi';
import { openChangelogModal } from './ui/changelogModal';
import { renderEditorScreen } from './ui/editor';
import { renderFreeplayScreen } from './ui/freeplay';
import {
  importPackageFiles,
  promptImportDialog,
  type ImportResult
} from './ui/importHelper';
import { renderMultiplayerScreen } from './ui/multiplayer';
import { renderPlayScreen } from './ui/play';
import { renderSettingsScreen } from './ui/settings';
import { resolveSongVisualConsent } from './ui/visualConsentModal';
import { renderWelcomeScreen } from './ui/welcome';

const appEl = document.getElementById('app')!;
let currentSettings: UserSettings = loadSettings();
let cleanupScreen: (() => void) | null = null;
let currentScreen: AppScreen = 'welcome';
let toastTimer: number | null = null;

interface NavOptions {
  songId?: string;
  startFromMs?: number;
  returnScreen?: AppScreen;
}

function showToast(message: string): void {
  let el = document.getElementById('fsi-toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'fsi-toast';
    el.className = 'fsi-toast';
    document.body.appendChild(el);
  }
  el.textContent = message;
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el?.remove();
    toastTimer = null;
  }, 4000);
}

// Prompt for custom visuals immediately when a song is loaded/imported!
async function handleImportComplete(res: ImportResult): Promise<void> {
  if (res.imported.length > 0) {
    const first = res.imported[0];
    showToast(
      res.imported.length === 1
        ? `IMPORTED "${first.manifest.title}" (.${first.manifest.format.toUpperCase()})`
        : `IMPORTED ${res.imported.length} PACKAGES TO LIBRARY`
    );

    // Ask consent right then and there
    await resolveSongVisualConsent(first, currentSettings);

    if (res.imported.length === 1 && first.manifest.format === 'fsi') {
      void navigate('editor', { songId: first.id });
    } else {
      void navigate('freeplay');
    }
  } else if (res.failed.length > 0) {
    showToast(`IMPORT FAILED: ${res.failed[0]}`);
  }
}

function triggerImport(): void {
  promptImportDialog((res) => void handleImportComplete(res));
}

let dragDepth = 0;
let dropOverlay: HTMLDivElement | null = null;

function setDropOverlay(visible: boolean): void {
  if (visible && !dropOverlay) {
    dropOverlay = document.createElement('div');
    dropOverlay.className = 'drop-overlay';
    dropOverlay.textContent = 'DROP .FSI OR .FSIP FILES TO IMPORT';
    document.body.appendChild(dropOverlay);
  } else if (!visible && dropOverlay) {
    dropOverlay.remove();
    dropOverlay = null;
  }
}

window.addEventListener('dragenter', (e) => {
  if (!e.dataTransfer?.types.includes('Files')) return;
  dragDepth += 1;
  setDropOverlay(true);
});

window.addEventListener('dragover', (e) => {
  if (!e.dataTransfer?.types.includes('Files')) return;
  e.preventDefault();
});

window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) setDropOverlay(false);
});

window.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragDepth = 0;
  setDropOverlay(false);
  if (!e.dataTransfer?.files || e.dataTransfer.files.length === 0) return;
  if (currentScreen === 'play') return;
  const res = await importPackageFiles(e.dataTransfer.files);
  await handleImportComplete(res);
});

async function navigate(screen: AppScreen, opts: NavOptions = {}): Promise<void> {
  if (cleanupScreen) {
    cleanupScreen();
    cleanupScreen = null;
  }
  currentScreen = screen;

  if (screen === 'welcome') {
    const songs = await listSongs();
    cleanupScreen = renderWelcomeScreen(appEl, {
      songCount: songs.length,
      onNavigate: (next) => void navigate(next),
      onImport: triggerImport
    });
  } else if (screen === 'freeplay') {
    cleanupScreen = renderFreeplayScreen(appEl, {
      settings: currentSettings,
      onNavigate: (next, songId) => void navigate(next, { songId }),
      onImport: triggerImport
    });
  } else if (screen === 'settings') {
    cleanupScreen = renderSettingsScreen(appEl, {
      settings: currentSettings,
      onSettingsChanged: (next) => {
        currentSettings = next;
      },
      onNavigate: (next) => void navigate(next)
    });
  } else if (screen === 'play' && opts.songId) {
    cleanupScreen = renderPlayScreen(appEl, {
      songId: opts.songId,
      settings: currentSettings,
      startFromMs: opts.startFromMs,
      returnScreen: opts.returnScreen,
      onNavigate: (next, songId) => void navigate(next, { songId })
    });
  } else if (screen === 'editor') {
    cleanupScreen = renderEditorScreen(appEl, {
      songId: opts.songId,
      settings: currentSettings,
      onNavigate: (next, songId) => void navigate(next, { songId }),
      onPlaytest: (songId, startFromMs) =>
        void navigate('play', { songId, startFromMs, returnScreen: 'editor' })
    });
  } else if ((screen as string) === 'community') {
    cleanupScreen = renderCommunityHubScreen(appEl, {
      settings: currentSettings,
      onNavigate: (next: AppScreen, songId?: string, returnScreen?: AppScreen) => void navigate(next, { songId, returnScreen: returnScreen || "community" })
    });
  } else if (screen === 'multiplayer') {
    cleanupScreen = renderMultiplayerScreen(appEl, {
      settings: currentSettings,
      onNavigate: (next) => void navigate(next)
    });
  } else {
    void navigate('welcome');
  }
}

void navigate('welcome');

// Show Changelog popup once per version
window.setTimeout(() => {
  openChangelogModal(false);
}, 300);
