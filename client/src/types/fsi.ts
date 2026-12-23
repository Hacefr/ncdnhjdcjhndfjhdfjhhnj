export type Lane = 0 | 1 | 2 | 3;

export interface ChartNote {
  id: string;
  timeMs: number;
  lane: Lane;
  holdMs: number;
}

export interface BpmChangeEvent {
  id: string;
  timeMs: number;
  type: 'bpm_change';
  bpm: number;
}

export interface ScreenFlashEvent {
  id: string;
  timeMs: number;
  type: 'screen_flash';
  color: string;
  opacity: number;
  durationMs: number;
}

export type ParticleKind = 'burst_sides' | 'float_bottom';

export interface ParticleEffectEvent {
  id: string;
  timeMs: number;
  type: 'particle_effect';
  kind: ParticleKind;
  durationMs: number;
  count: number;
  size: number;
  speed: number;
  spinSpeed: number;
  fadeDurationMs: number;
  color?: string;
  useCustomImage?: boolean;
}

export interface SpeedChangeEvent {
  id: string;
  timeMs: number;
  type: "speed_change";
  speed: number; // 0.6 to 4.0
}

export interface CameraZoomEvent {
  id: string;
  timeMs: number;
  type: 'camera_zoom';
  isEnd: boolean;
  strength: number; // 1.05 to 1.35
  bopOnBeat: boolean;
  durationMs?: number; // optional timeout if no explicit End event placed
}

export type ChartEvent =
  | BpmChangeEvent
  | ScreenFlashEvent
  | ParticleEffectEvent
  | CameraZoomEvent
  | SpeedChangeEvent;

export interface ChartData {
  bpm: number;
  offsetMs: number;
  scrollSpeed?: number;
  notes: ChartNote[];
  events: ChartEvent[];
}

export interface EditorState {
  startPosMs: number;
  endPosMs: number | null;
  nudgeStep: 1 | 0.5 | 0.1;
  snapDivision: 0 | 4 | 8 | 16 | 32;
  zoom: number;
  videoOffsetMs: number;
}

export interface SongCustomVisualFlags {
  hasPortrait: boolean;
  hasCardIcon: boolean;
  hasNoteSkin: boolean;
  hasTrackBar: boolean;
  hasCharacter: boolean;
  hasFlashes: boolean;
  hasParticles: boolean;
  hasCustomParticleImage: boolean;
}

export interface SongManifest {
  id: string;
  format: 'fsi' | 'fsip';
  title: string;
  artist: string;
  charter: string;
  difficulty: string;
  category: string;
  youtubeUrl: string;
  trimStartMs: number;
  trimEndMs: number | null;
  previewStartMs: number;
  durationMs: number;
  chartHash: string;
  customVisuals: SongCustomVisualFlags;
  createdAt: number;
  updatedAt: number;
}

export interface SongAssetBlobs {
  cardIcon?: Blob;
  portrait?: Blob;
  noteSkinAtlas?: Blob;
  receptorSkinAtlas?: Blob;
  trackBarIcon?: Blob;
  characterSheet?: Blob;
  characterXml?: string;
  particleImage?: Blob;
}

export interface StoredSong {
  id: string;
  manifest: SongManifest;
  chart: ChartData;
  editor?: EditorState;
  audioBlob?: Blob;
  videoBlob?: Blob;
  assets: SongAssetBlobs;
}

export type LetterGrade = 'S+' | 'S' | 'A' | 'B' | 'C' | 'D' | 'F';
export type ComboBadge = 'PFC' | 'FC' | 'NONE';

export interface SongScoreRecord {
  songId: string;
  chartHash: string;
  bestScore: number;
  bestAccuracy: number;
  bestGrade: LetterGrade;
  maxCombo: number;
  comboBadge: ComboBadge;
  playCount: number;
  updatedAt: number;
}

export interface GameplayModifiers {
  rate: number;
  mirror: boolean;
  hidden: boolean;
  noFail: boolean;
  autoplay: boolean;
}

export type NoteColorMode = 'monochrome' | 'single_custom' | 'lane_colors';

export interface UserSettings {
  keybinds: [string, string, string, string];
  secondaryKeybinds: [string, string, string, string];
  scrollDirection: 'upscroll' | 'downscroll';
  backgroundDim: number;
  audioOffsetMs: number;
  hitsoundsEnabled: boolean;
  disableScreenFlashes: boolean;
  disableParticles: boolean;
  safeStreamerMode: boolean;

  // Note color options (Default: Yellow!)
  noteColorMode: NoteColorMode;
  noteCustomColor: string; // e.g. '#ffea00' (Yellow)

  // All custom visuals OFF by default (intended look + safety)
  enableCustomPortraits: boolean;
  enableCustomTrackBar: boolean;
  enableCustomCharacters: boolean;
  enableSongCustomSkins: boolean;
  showYourCharacter: boolean;
  showOpponentCharacter: boolean;
  allowOpponentCustomVisuals: boolean;

  // Track bar sub-settings
  trackBarPosition: 'bottom' | 'top';
  trackBarBeatBounce: boolean;
  trackBarOpacity: number;
  trackBarPlayerColor: string;
  trackBarOpponentColor: string;
  trackBarShowStats: boolean;

  // 1v1 opponent mini-lane settings
  opponentLanePosition: 'left' | 'right' | 'off';
  opponentLaneOpacity: number;
  opponentLaneScale: number;

  serverUrl: string;
  playerName: string;
}

export type AppScreen =
  | 'welcome'
  | 'freeplay'
  | 'editor'
  | 'play'
  | 'multiplayer'
  | 'settings'
  | 'community';
