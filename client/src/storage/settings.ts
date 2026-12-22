import type { GameplayModifiers, UserSettings } from '../types/fsi';

const SETTINGS_KEY = 'fsi_user_settings_v1';
const CONSENT_KEY = 'fsi_song_visual_consent_v1';
const MODIFIERS_KEY = 'fsi_gameplay_modifiers_v1';

export const DEFAULT_SETTINGS: UserSettings = {
  keybinds: ['KeyD', 'KeyF', 'KeyJ', 'KeyK'],
  secondaryKeybinds: ['ArrowLeft', 'ArrowDown', 'ArrowUp', 'ArrowRight'],
  scrollDirection: 'upscroll',
  scrollSpeed: 1.8,
  backgroundDim: 0.5,
  audioOffsetMs: 0,
  hitsoundsEnabled: true,
  disableScreenFlashes: false,
  disableParticles: false,
  safeStreamerMode: false,

  noteColorMode: 'single_custom',
  noteCustomColor: '#ffea00',

  enableCustomPortraits: false,
  enableCustomTrackBar: false,
  enableCustomCharacters: false,
  enableSongCustomSkins: false,
  showYourCharacter: false,
  showOpponentCharacter: false,
  allowOpponentCustomVisuals: false,

  trackBarPosition: 'bottom',
  trackBarBeatBounce: true,
  trackBarOpacity: 1,
  trackBarPlayerColor: '#ffffff',
  trackBarOpponentColor: '#555555',
  trackBarShowStats: true,

  opponentLanePosition: 'left',
  opponentLaneOpacity: 0.45,
  opponentLaneScale: 0.6,

  serverUrl: '',
  playerName: 'Player'
};

export const DEFAULT_MODIFIERS: GameplayModifiers = {
  rate: 1.0,
  mirror: false,
  hidden: false,
  noFail: false,
  autoplay: false
};

export function loadSettings(): UserSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<UserSettings>;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      keybinds:
        Array.isArray(parsed.keybinds) && parsed.keybinds.length === 4
          ? (parsed.keybinds as [string, string, string, string])
          : [...DEFAULT_SETTINGS.keybinds],
      secondaryKeybinds:
        Array.isArray(parsed.secondaryKeybinds) && parsed.secondaryKeybinds.length === 4
          ? (parsed.secondaryKeybinds as [string, string, string, string])
          : [...DEFAULT_SETTINGS.secondaryKeybinds]
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: UserSettings): void {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

export function resetSettings(): UserSettings {
  const fresh = {
    ...DEFAULT_SETTINGS,
    keybinds: [...DEFAULT_SETTINGS.keybinds] as [string, string, string, string],
    secondaryKeybinds: [...DEFAULT_SETTINGS.secondaryKeybinds] as [string, string, string, string]
  };
  saveSettings(fresh);
  return fresh;
}

export function loadModifiers(): GameplayModifiers {
  try {
    const raw = localStorage.getItem(MODIFIERS_KEY);
    if (!raw) return { ...DEFAULT_MODIFIERS };
    return { ...DEFAULT_MODIFIERS, ...(JSON.parse(raw) as Partial<GameplayModifiers>) };
  } catch {
    return { ...DEFAULT_MODIFIERS };
  }
}

export function saveModifiers(mods: GameplayModifiers): void {
  localStorage.setItem(MODIFIERS_KEY, JSON.stringify(mods));
}

export type VisualConsentChoice = 'allow' | 'deny' | null;

export function getSongVisualConsent(chartHash: string): VisualConsentChoice {
  try {
    const raw = localStorage.getItem(CONSENT_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, 'allow' | 'deny'>;
    return map[chartHash] ?? null;
  } catch {
    return null;
  }
}

export function setSongVisualConsent(chartHash: string, choice: 'allow' | 'deny'): void {
  try {
    const raw = localStorage.getItem(CONSENT_KEY);
    const map = raw ? (JSON.parse(raw) as Record<string, 'allow' | 'deny'>) : {};
    map[chartHash] = choice;
    localStorage.setItem(CONSENT_KEY, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
}
