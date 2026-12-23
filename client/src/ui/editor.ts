import { openPublishModal } from './publishModal';
import { openExportModal } from './exportModal';
import { MediaClock } from '../audio/mediaClock';
import { TimelineCanvas } from '../editor/timelineCanvas';
import { computeChartHash, getSong, saveSong } from '../storage/db';
import { validateYouTubeUrl } from '../storage/youtube';
import type {
  AppScreen,
  ChartEvent,
  ChartNote,
  EditorState,
  Lane,
  StoredSong,
  UserSettings
} from '../types/fsi';
import { escapeHtml, formatDuration, generateId } from './utils';

export interface EditorCallbacks {
  songId?: string;
  settings: UserSettings;
  onNavigate: (screen: AppScreen, songId?: string) => void;
  onPlaytest: (songId: string, startFromMs: number) => void;
}

const ARROW_FALLBACK: Record<string, Lane> = {
  ArrowLeft: 0,
  ArrowDown: 1,
  ArrowUp: 2,
  ArrowRight: 3
};

function createBlankSong(): StoredSong {
  const now = Date.now();
  return {
    id: generateId(),
    manifest: {
      id: '',
      format: 'fsi',
      title: 'Untitled Track',
      artist: '',
      charter: '',
      difficulty: 'STANDARD',
      category: '',
      youtubeUrl: '',
      trimStartMs: 0,
      trimEndMs: null,
      previewStartMs: 0,
      durationMs: 60000,
      chartHash: '',
      customVisuals: {
        hasPortrait: false,
        hasCardIcon: false,
        hasNoteSkin: false,
        hasTrackBar: false,
        hasCharacter: false,
        hasFlashes: false,
        hasParticles: false,
        hasCustomParticleImage: false
      },
      createdAt: now,
      updatedAt: now
    },
    chart: {
      bpm: 120,
      offsetMs: 0,
      notes: [],
      events: []
    },
    editor: {
      startPosMs: 0,
      endPosMs: null,
      nudgeStep: 1,
      snapDivision: 16,
      zoom: 1.0,
      videoOffsetMs: 0
    },
    assets: {}
  };
}

export function renderEditorScreen(
  container: HTMLElement,
  cb: EditorCallbacks
): () => void {
  let song: StoredSong = createBlankSong();
  song.manifest.id = song.id;

  const clock = new MediaClock();
  let timeline: TimelineCanvas | null = null;
  let rafId: number | null = null;
  let destroyed = false;
  let copiedNotesClipboard: ChartNote[] = [];
  let copiedEventClipboard: ChartEvent | null = null;
  const undoStack: string[] = [];
  const redoStack: string[] = [];

  const selectedNoteIds = new Set<string>();
  let selectedEventId: string | null = null;

  let recording = false;
  let quantizeRecord = false;
  let statusText = 'LOAD AN MP3 OR MP4 TO BEGIN.';
  let ytError = '';
  let dirty = false;
  let autoSaveTimer: number | null = null;

  const recordingLanes: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  const activeRecordedNotes: [ChartNote | null, ChartNote | null, ChartNote | null, ChartNote | null] = [
    null,
    null,
    null,
    null
  ];
  let prevPlaybackMs = 0;

  const keyToLane = new Map<string, Lane>();
  cb.settings.secondaryKeybinds.forEach((code, idx) => {
    if (code) keyToLane.set(code, idx as Lane);
  });
  cb.settings.keybinds.forEach((code, idx) => {
    if (code) keyToLane.set(code, idx as Lane);
  });
  void ARROW_FALLBACK;

  function getEditorState(): EditorState {
    if (!song.editor) {
      song.editor = {
        startPosMs: 0,
        endPosMs: null,
        nudgeStep: 1,
        snapDivision: 16,
        zoom: 1.0,
        videoOffsetMs: 0
      };
    }
    return song.editor;
  }

  container.innerHTML = `
    <div class="editor-screen">
      <div class="editor-topbar">
        <div class="editor-topbar-group">
          <button class="editor-btn-sm" id="ed-back">Back</button>
          <button class="editor-btn-sm primary" id="ed-save">Save To Library</button>
          <button class="editor-btn-sm" id="ed-export">Export .FSI / .FSIP</button>
          <button class="editor-btn-sm" id="ed-publish">Publish To Hub</button>
          <button class="editor-btn-sm" id="ed-playtest">Playtest From StartPos</button>
        </div>

        <div class="editor-topbar-group">
          <button class="editor-btn-sm" id="ed-play">Play / Pause [SPACE]</button>
          <button class="editor-btn-sm" id="ed-rec-startpos">Record From StartPos [R]</button>
          <button class="editor-btn-sm" id="ed-rec-here">Record Here</button>
        </div>

        <div class="editor-topbar-group">
          <span class="editor-status mono" id="ed-status">${escapeHtml(statusText)}</span>
        </div>
      </div>

      <div class="editor-body">
        <div class="editor-sidebar" id="ed-left-panel"></div>

        <div class="editor-stage">
          <video class="editor-video-preview" id="ed-video" muted playsinline></video>
          <canvas class="editor-canvas" id="ed-canvas"></canvas>
        </div>

        <div class="editor-sidebar right" id="ed-right-panel"></div>
      </div>

      <div class="marker-bar-container" id="ed-marker-bar">
        <div class="marker-bar-track" id="ed-marker-track">
          <div class="marker-bar-progress" id="ed-marker-prog"></div>
          <div class="marker-bar-playhead" id="ed-marker-playhead"></div>
          <div id="ed-marker-pins"></div>
        </div>
      </div>
      <div class="editor-bottombar">
        <span class="mono" style="font-size:12px;min-width:130px" id="ed-time-readout">0:00.00 / 1:00.00</span>
        <input class="editor-scrubber" id="ed-scrubber" type="range" min="0" max="60000" step="10" value="0" />
        <button class="editor-btn-sm" id="ed-go-startpos">Go StartPos</button>
        <button class="editor-btn-sm" id="ed-set-startpos">Set StartPos</button>
        <button class="editor-btn-sm" id="ed-set-endpos">Set EndPos</button>
        <button class="editor-btn-sm" id="ed-clear-endpos">Clear EndPos</button>
      </div>
    </div>
  `;

  const videoEl = container.querySelector<HTMLVideoElement>('#ed-video')!;
  const canvasEl = container.querySelector<HTMLCanvasElement>('#ed-canvas')!;
  const leftPanel = container.querySelector<HTMLDivElement>('#ed-left-panel')!;
  const rightPanel = container.querySelector<HTMLDivElement>('#ed-right-panel')!;
  const statusEl = container.querySelector<HTMLSpanElement>('#ed-status')!;
  const timeReadoutEl = container.querySelector<HTMLSpanElement>('#ed-time-readout')!;
  const scrubberEl = container.querySelector<HTMLInputElement>('#ed-scrubber')!;
  const recStartBtn = container.querySelector<HTMLButtonElement>('#ed-rec-startpos')!;
  const recHereBtn = container.querySelector<HTMLButtonElement>('#ed-rec-here')!;

  function setStatus(msg: string) {
    statusText = msg;
    statusEl.textContent = msg;
  }

  
  function pushHistoryState() {
    const snap = JSON.stringify({ notes: song.chart.notes, events: song.chart.events });
    if (undoStack.length > 0 && undoStack[undoStack.length - 1] === snap) return;
    undoStack.push(snap);
    if (undoStack.length > 50) undoStack.shift();
    redoStack.length = 0;
  }

  function applyUndo() {
    if (undoStack.length === 0) {
      setStatus("NOTHING TO UNDO.");
      return;
    }
    const current = JSON.stringify({ notes: song.chart.notes, events: song.chart.events });
    redoStack.push(current);
    const prev = undoStack.pop()!;
    const parsed = JSON.parse(prev);
    song.chart.notes = parsed.notes;
    song.chart.events = parsed.events;
    selectedNoteIds.clear();
    selectedEventId = null;
    sortChart();
    scheduleAutoSave();
    renderRightPanel();
    renderMarkerPins();
    setStatus("UNDO (CTRL+Z)");
  }

  function applyRedo() {
    if (redoStack.length === 0) {
      setStatus("NOTHING TO REDO.");
      return;
    }
    const current = JSON.stringify({ notes: song.chart.notes, events: song.chart.events });
    undoStack.push(current);
    const next = redoStack.pop()!;
    const parsed = JSON.parse(next);
    song.chart.notes = parsed.notes;
    song.chart.events = parsed.events;
    selectedNoteIds.clear();
    selectedEventId = null;
    sortChart();
    scheduleAutoSave();
    renderRightPanel();
    renderMarkerPins();
    setStatus("REDO (CTRL+Y)");
  }

  function sortChart() {
    song.chart.notes.sort((a, b) => a.timeMs - b.timeMs || a.lane - b.lane);
    song.chart.events.sort((a, b) => a.timeMs - b.timeMs);
  }

  function updateVisualFlags() {
    song.manifest.customVisuals = {
      ...song.manifest.customVisuals,
      hasPortrait: Boolean(song.assets.portrait),
      hasCardIcon: Boolean(song.assets.cardIcon),
      hasNoteSkin: Boolean(song.assets.noteSkinAtlas || song.assets.receptorSkinAtlas),
      hasTrackBar: Boolean(song.assets.trackBarIcon),
      hasCharacter: Boolean(song.assets.characterSheet),
      hasFlashes: song.chart.events.some((e) => e.type === 'screen_flash'),
      hasParticles: song.chart.events.some((e) => e.type === 'particle_effect'),
      hasCustomParticleImage: Boolean(song.assets.particleImage)
    };
  }

  async function reloadMedia() {
    const ed = getEditorState();
    const dur = await clock.load({
      audioBlob: song.audioBlob,
      videoBlob: song.videoBlob,
      videoElement: song.videoBlob ? videoEl : null,
      videoOffsetMs: ed.videoOffsetMs,
      playbackRate: 1.0
    });
    if (dur > 0) {
      song.manifest.durationMs = Math.round(dur);
    }
    scrubberEl.max = String(Math.max(1000, song.manifest.durationMs));
    timeline?.setAudioBuffer(clock.getAudioBuffer());
    clock.seek(ed.startPosMs);
    setStatus(
      `${song.audioBlob ? 'AUDIO OK' : ''}${song.audioBlob && song.videoBlob ? ' + ' : ''}${song.videoBlob ? 'VIDEO OK' : ''}`.trim() ||
        'NO MEDIA LOADED'
    );
    renderLeftPanel();
  }

  function markDirty(immediate = false) {
    dirty = true;
    const hasContent = Boolean(song.audioBlob || song.videoBlob || song.chart.notes.length > 0);
    if (!hasContent || recording) return;
    if (autoSaveTimer !== null) {
      window.clearTimeout(autoSaveTimer);
      autoSaveTimer = null;
    }
    if (immediate) {
      void saveCurrentProject(true);
    } else {
      autoSaveTimer = window.setTimeout(() => {
        autoSaveTimer = null;
        if (!destroyed && !recording && dirty) {
          void saveCurrentProject(true);
        }
      }, 2500);
    }
  }

  function scheduleAutoSave() {
    markDirty(false);
  }

  async function saveCurrentProject(isAuto = false): Promise<boolean> {
    const validatedYt = validateYouTubeUrl(song.manifest.youtubeUrl);
    if (validatedYt === null) {
      ytError = 'INVALID URL: ONLY YOUTUBE.COM OR YOUTU.BE LINKS ARE ALLOWED.';
      renderLeftPanel();
      setStatus('FIX YOUTUBE URL BEFORE SAVING.');
      return false;
    }
    ytError = '';
    song.manifest.youtubeUrl = validatedYt;

    sortChart();
    updateVisualFlags();
    const ed = getEditorState();
    song.manifest.trimStartMs = ed.startPosMs;
    song.manifest.trimEndMs = ed.endPosMs;
    song.manifest.updatedAt = Date.now();
    song.manifest.chartHash = await computeChartHash(
      JSON.stringify({
        bpm: song.chart.bpm,
        offsetMs: song.chart.offsetMs,
        notes: song.chart.notes,
        events: song.chart.events
      })
    );

    await saveSong(song);
    dirty = false;
    setStatus(`${isAuto ? "AUTO-SAVED" : "SAVED"} "${song.manifest.title.toUpperCase()}" (${song.chart.notes.length} NOTES).`);
    return true;
  }

  function stopRecording() {
    if (!recording) return;
    recording = false;
    for (let i = 0; i < 4; i++) {
      recordingLanes[i] = false;
      activeRecordedNotes[i] = null;
    }
    recStartBtn.classList.remove('recording');
    recHereBtn.classList.remove('recording');
    clock.pause();
    sortChart();
    renderRightPanel();
    setStatus(`RECORDING STOPPED. TOTAL NOTES: ${song.chart.notes.length}`);
    markDirty(true);
  }

  async function startRecording(fromStartPos: boolean) {
    if (recording) {
      stopRecording();
      return;
    }
    const ed = getEditorState();
    const startMs = fromStartPos ? ed.startPosMs : clock.getTimeMs();
    recording = true;
    (fromStartPos ? recStartBtn : recHereBtn).classList.add('recording');
    prevPlaybackMs = startMs;
    await clock.play(startMs);
    setStatus('RECORDING LIVE: TAP OR HOLD YOUR 4 KEYS. PRESS R OR SPACE TO STOP.');
  }

  function nudgeSelectedNotes(direction: -1 | 1) {
    pushHistoryState();
    scheduleAutoSave();
    if (selectedNoteIds.size === 0 || !timeline) return;
    const ed = getEditorState();
    const pxPerMs = timeline.getPxPerMs();
    const deltaMs = (ed.nudgeStep / pxPerMs) * direction;

    for (const note of song.chart.notes) {
      if (selectedNoteIds.has(note.id)) {
        note.timeMs = Math.max(0, Math.round((note.timeMs + deltaMs) * 100) / 100);
      }
    }
    sortChart();
    renderRightPanel();
    setStatus(`NUDGED ${selectedNoteIds.size} NOTE(S) BY ${direction > 0 ? '+' : '-'}${ed.nudgeStep}PX (${deltaMs >= 0 ? '+' : ''}${deltaMs.toFixed(2)}MS)`);
  }

  function adjustSelectedHold(deltaSteps: number) {
    scheduleAutoSave();
    if (selectedNoteIds.size === 0) return;
    const ed = getEditorState();
    const beatMs = 60000 / (song.chart.bpm || 120);
    const stepMs = ed.snapDivision > 0 ? (beatMs * 4) / ed.snapDivision : 50;

    for (const note of song.chart.notes) {
      if (selectedNoteIds.has(note.id)) {
        note.holdMs = Math.max(0, Math.round((note.holdMs + stepMs * deltaSteps) * 10) / 10);
      }
    }
    renderRightPanel();
  }

  function deleteSelectedNotes() {
    pushHistoryState();
    scheduleAutoSave();
    if (selectedNoteIds.size === 0) return;
    song.chart.notes = song.chart.notes.filter((n) => !selectedNoteIds.has(n.id));
    selectedNoteIds.clear();
    renderRightPanel();
    setStatus(`DELETED NOTE(S). REMAINING: ${song.chart.notes.length}`);
  }

  function renderLeftPanel() {
    const ed = getEditorState();
    leftPanel.innerHTML = `
      <div class="editor-panel">
        <div class="editor-panel-title">Media Files</div>
        <label class="file-label">
          ${song.audioBlob ? 'Replace MP3 / Audio' : 'Load MP3 / Audio'}
          <input type="file" id="in-audio" accept="audio/*" />
        </label>
        <label class="file-label">
          ${song.videoBlob ? 'Replace MP4 / Video' : 'Load MP4 / Video'}
          <input type="file" id="in-video" accept="video/mp4,video/*" />
        </label>
        <div class="editor-field">
          <label>Video Offset (ms)</label>
          <input type="number" id="in-video-offset" step="10" value="${ed.videoOffsetMs}" />
        </div>
        <div class="editor-status mono">
          AUDIO: ${song.audioBlob ? 'LOADED' : 'NONE'} | VIDEO: ${song.videoBlob ? 'LOADED' : 'NONE'}
        </div>
      </div>

      <div class="editor-panel">
        <div class="editor-panel-title">Track Metadata</div>
        <div class="editor-field">
          <label>Song Title</label>
          <input type="text" id="in-title" value="${escapeHtml(song.manifest.title)}" />
        </div>
        <div class="editor-row">
          <div class="editor-field">
            <label>Artist</label>
            <input type="text" id="in-artist" value="${escapeHtml(song.manifest.artist)}" />
          </div>
          <div class="editor-field">
            <label>Charter</label>
            <input type="text" id="in-charter" value="${escapeHtml(song.manifest.charter)}" />
          </div>
        </div>
        <div class="editor-row">
          <div class="editor-field">
            <label>Difficulty</label>
            <input type="text" id="in-diff" value="${escapeHtml(song.manifest.difficulty)}" />
          </div>
          <div class="editor-field">
            <label>Category</label>
            <input type="text" id="in-cat" placeholder="OPTIONAL" value="${escapeHtml(song.manifest.category)}" />
          </div>
        </div>
        <div class="editor-row">
          <div class="editor-field">
            <label>Base BPM</label>
            <input type="number" id="in-bpm" min="20" max="400" step="0.5" value="${song.chart.bpm}" />
          </div>
          <div class="editor-field">
            <label>Beat Offset (ms)</label>
            <input type="number" id="in-offset" step="5" value="${song.chart.offsetMs}" />
          </div>
        </div>
        <div class="editor-field">
          <label>Base Scroll Speed (Arrow Velocity)</label>
          <input type="number" id="in-base-speed" min="0.6" max="4.0" step="0.1" value="${song.chart.scrollSpeed || 1.8}" />
        </div>
        <div class="editor-field">
          <label>Original Song (YouTube Link Only)</label>
          <input type="url" id="in-yt" placeholder="https://www.youtube.com/watch?v=..." value="${escapeHtml(song.manifest.youtubeUrl)}" />
          ${ytError ? `<div class="editor-error">${escapeHtml(ytError)}</div>` : ''}
        </div>
      </div>

      <div class="editor-panel">
        <div class="editor-panel-title">Optional Artwork (Off By Default)</div>
        <label class="file-label">
          ${song.assets.cardIcon ? 'Replace Card Icon' : 'Set Card Icon (PNG/JPG)'}
          <input type="file" id="in-card-icon" accept="image/*" />
        </label>
        <label class="file-label">
          ${song.assets.portrait ? 'Replace Song Portrait' : 'Set Song Portrait (PNG/JPG)'}
          <input type="file" id="in-portrait" accept="image/*" />
        </label>
        <label class="file-label">
          ${song.assets.noteSkinAtlas ? 'Replace Note Skin (4-Frame PNG)' : 'Set Note Skin (4-Frame PNG)'}
          <input type="file" id="in-note-skin" accept="image/*" />
        </label>
        <label class="file-label">
          ${song.assets.receptorSkinAtlas ? 'Replace Receptor Skin (4-Frame PNG)' : 'Set Receptor Skin (4-Frame PNG)'}
          <input type="file" id="in-receptor-skin" accept="image/*" />
        </label>
        <label class="file-label">
          ${song.assets.trackBarIcon ? 'Replace Track Bar Icon (PNG)' : 'Set Track Bar Icon (PNG)'}
          <input type="file" id="in-bar-icon" accept="image/*" />
        </label>
        <label class="file-label">
          ${song.assets.characterSheet ? 'Replace Character Sheet (PNG)' : 'Set Character Sheet (PNG)'}
          <input type="file" id="in-char-sheet" accept="image/*" />
        </label>
        <label class="file-label">
          ${song.assets.particleImage ? 'Replace Particle Image (PNG)' : 'Set Custom Particle Image (PNG)'}
          <input type="file" id="in-particle-img" accept="image/*" />
        </label>
        <label class="file-label">
          ${song.assets.characterXml ? 'Replace Sparrow XML (.xml)' : 'Optional Sparrow XML (.xml)'}
          <input type="file" id="in-char-xml" accept=".xml,text/xml" />
        </label>
        <div class="editor-status mono">
          ICON:${song.assets.cardIcon ? 'Y' : 'N'} PORT:${song.assets.portrait ? 'Y' : 'N'} SKIN:${song.assets.noteSkinAtlas || song.assets.receptorSkinAtlas ? 'Y' : 'N'} BAR:${song.assets.trackBarIcon ? 'Y' : 'N'} CHR:${song.assets.characterSheet ? 'Y' : 'N'}
        </div>
        <button class="editor-btn-sm danger" id="btn-clear-assets">Clear Custom Assets</button>
      </div>
    `;

    leftPanel.querySelector<HTMLInputElement>('#in-audio')?.addEventListener('change', async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      song.audioBlob = file;
      if (song.manifest.title === 'Untitled Track') {
        song.manifest.title = file.name.replace(/\.[^.]+$/, '');
      }
      await reloadMedia();
    });

    leftPanel.querySelector<HTMLInputElement>('#in-video')?.addEventListener('change', async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      song.videoBlob = file;
      if (song.manifest.title === 'Untitled Track') {
        song.manifest.title = file.name.replace(/\.[^.]+$/, '');
      }
      await reloadMedia();
    });

leftPanel.querySelector<HTMLInputElement>('#in-video-offset')?.addEventListener('change', (e) => {
      ed.videoOffsetMs = Number((e.target as HTMLInputElement).value) || 0;
      clock.setVideoOffset(ed.videoOffsetMs);
    });

    leftPanel.querySelector<HTMLInputElement>('#in-title')?.addEventListener('input', (e) => {
      song.manifest.title = (e.target as HTMLInputElement).value;
    });
    leftPanel.querySelector<HTMLInputElement>('#in-artist')?.addEventListener('input', (e) => {
      song.manifest.artist = (e.target as HTMLInputElement).value;
    });
    leftPanel.querySelector<HTMLInputElement>('#in-charter')?.addEventListener('input', (e) => {
      song.manifest.charter = (e.target as HTMLInputElement).value;
    });
    leftPanel.querySelector<HTMLInputElement>('#in-diff')?.addEventListener('input', (e) => {
      song.manifest.difficulty = (e.target as HTMLInputElement).value;
    });
    leftPanel.querySelector<HTMLInputElement>('#in-cat')?.addEventListener('input', (e) => {
      song.manifest.category = (e.target as HTMLInputElement).value;
    });
    leftPanel.querySelector<HTMLInputElement>('#in-bpm')?.addEventListener('change', (e) => {
      song.chart.bpm = Math.max(20, Number((e.target as HTMLInputElement).value) || 120);
    });
    leftPanel.querySelector<HTMLInputElement>("#in-offset")?.addEventListener("change", (e) => {
      song.chart.offsetMs = Number((e.target as HTMLInputElement).value) || 0;
    });
    leftPanel.querySelector<HTMLInputElement>("#in-base-speed")?.addEventListener("change", (e) => {
      song.chart.scrollSpeed = Math.max(0.6, Math.min(4.0, Number((e.target as HTMLInputElement).value) || 1.8));
      scheduleAutoSave();
    });
    leftPanel.querySelector<HTMLInputElement>('#in-yt')?.addEventListener('change', (e) => {
      const raw = (e.target as HTMLInputElement).value;
      const valid = validateYouTubeUrl(raw);
      if (valid === null) {
        song.manifest.youtubeUrl = raw;
        ytError = 'ONLY YOUTUBE.COM OR YOUTU.BE LINKS ARE ALLOWED.';
      } else {
        song.manifest.youtubeUrl = valid;
        ytError = '';
      }
      renderLeftPanel();
    });

    leftPanel.querySelector<HTMLInputElement>('#in-card-icon')?.addEventListener('change', (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      song.assets.cardIcon = file;
      updateVisualFlags();
      renderLeftPanel();
    });

    leftPanel.querySelector<HTMLInputElement>('#in-portrait')?.addEventListener('change', (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      song.assets.portrait = file;
      updateVisualFlags();
      renderLeftPanel();
    });

    leftPanel.querySelector<HTMLInputElement>('#in-note-skin')?.addEventListener('change', (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      song.assets.noteSkinAtlas = file;
      updateVisualFlags();
      renderLeftPanel();
    });

    leftPanel.querySelector<HTMLInputElement>('#in-receptor-skin')?.addEventListener('change', (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      song.assets.receptorSkinAtlas = file;
      updateVisualFlags();
      renderLeftPanel();
    });

    leftPanel.querySelector<HTMLInputElement>('#in-bar-icon')?.addEventListener('change', (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      song.assets.trackBarIcon = file;
      updateVisualFlags();
      renderLeftPanel();
    });

    leftPanel.querySelector<HTMLInputElement>("#in-particle-img")?.addEventListener("change", (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      song.assets.particleImage = file;
      updateVisualFlags();
      renderLeftPanel();
    });

    leftPanel.querySelector<HTMLInputElement>('#in-char-sheet')?.addEventListener('change', (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      song.assets.characterSheet = file;
      updateVisualFlags();
      renderLeftPanel();
    });

    leftPanel.querySelector<HTMLInputElement>('#in-char-xml')?.addEventListener('change', async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      song.assets.characterXml = await file.text();
      updateVisualFlags();
      renderLeftPanel();
    });

    leftPanel.querySelector('#btn-clear-assets')?.addEventListener('click', () => {
      song.assets = {};
      updateVisualFlags();
      renderLeftPanel();
      setStatus('CLEARED ALL CUSTOM ASSETS.');
    });
  }

  function renderRightPanel() {
    const ed = getEditorState();
    const selNotes = song.chart.notes.filter((n) => selectedNoteIds.has(n.id));
    const singleNote = selNotes.length === 1 ? selNotes[0] : null;
    const selEvent: ChartEvent | null = selectedEventId
      ? song.chart.events.find((ev) => ev.id === selectedEventId) ?? null
      : null;

    const eventListHtml =
      song.chart.events.length === 0
        ? '<div class="editor-status">NO EVENTS PLACED.</div>'
        : song.chart.events
            .map((ev) => {
              let label = "EVENT";
              if (ev.type === "bpm_change") label = `BPM ${ev.bpm}`;
              else if (ev.type === "screen_flash") label = `FLASH ${ev.durationMs}MS`;
              else if (ev.type === "particle_effect") label = `PARTICLES (${ev.kind === "burst_sides" ? "BURST" : "FLOAT"})`;
              else if (ev.type === "camera_zoom") label = ev.isEnd ? "END ZOOM" : `ZOOM ${ev.strength.toFixed(2)}X`;
              return `
                <div class="event-item mono ${ev.id === selectedEventId ? "selected" : ""}" data-ev="${ev.id}">
                  <span>${formatDuration(ev.timeMs)}</span>
                  <span>${label}</span>
                </div>
              `;
            })
            .join("");

    let eventEditorHtml = "";
    if (selEvent) {
      if (selEvent.type === "speed_change") {
        eventEditorHtml = `
          <div class="editor-row">
            <div class="editor-field">
              <label>Time (ms)</label>
              <input type="number" id="ev-time" step="10" value="${selEvent.timeMs}" />
            </div>
            <div class="editor-field">
              <label>New Speed (${selEvent.speed.toFixed(1)}x)</label>
              <input type="range" id="ev-speed-val" min="0.6" max="4.0" step="0.1" value="${selEvent.speed}" />
            </div>
          </div>
          <button class="editor-btn-sm danger" id="ev-delete">Delete Event</button>
        `;
      } else if (selEvent.type === "bpm_change") {
        eventEditorHtml = `
          <div class="editor-row">
            <div class="editor-field">
              <label>Time (ms)</label>
              <input type="number" id="ev-time" step="10" value="${selEvent.timeMs}" />
            </div>
            <div class="editor-field">
              <label>New BPM</label>
              <input type="number" id="ev-bpm" min="20" max="400" step="0.5" value="${selEvent.bpm}" />
            </div>
          </div>
          <button class="editor-btn-sm danger" id="ev-delete">Delete Event</button>
        `;
      } else if (selEvent.type === "screen_flash") {
        eventEditorHtml = `
          <div class="editor-row">
            <div class="editor-field">
              <label>Time (ms)</label>
              <input type="number" id="ev-time" step="10" value="${selEvent.timeMs}" />
            </div>
            <div class="editor-field">
              <label>Duration (ms)</label>
              <input type="number" id="ev-dur" min="50" max="4000" step="50" value="${selEvent.durationMs}" />
            </div>
          </div>
          <div class="editor-row">
            <div class="editor-field">
              <label>Color</label>
              <input type="color" id="ev-color" value="${escapeHtml(selEvent.color)}" />
            </div>
            <div class="editor-field">
              <label>Opacity (0-1)</label>
              <input type="number" id="ev-opacity" min="0.05" max="1" step="0.05" value="${selEvent.opacity}" />
            </div>
          </div>
          <button class="editor-btn-sm danger" id="ev-delete">Delete Event</button>
        `;
      } else if (selEvent.type === "particle_effect") {
        eventEditorHtml = `
          <div class="editor-row">
            <div class="editor-field">
              <label>Time (ms)</label>
              <input type="number" id="ev-time" step="10" value="${selEvent.timeMs}" />
            </div>
            <div class="editor-field">
              <label>Pattern</label>
              <select id="ev-p-kind">
                <option value="burst_sides" ${selEvent.kind === "burst_sides" ? "selected" : ""}>BURST FROM SIDES</option>
                <option value="float_bottom" ${selEvent.kind === "float_bottom" ? "selected" : ""}>FLOAT FROM BOTTOM (BEAT PULSE)</option>
              </select>
            </div>
          </div>
          <div class="editor-row">
            <div class="editor-field">
              <label>Count (${selEvent.count})</label>
              <input type="range" id="ev-p-count" min="8" max="96" value="${selEvent.count}" />
            </div>
            <div class="editor-field">
              <label>Size (${selEvent.size}px)</label>
              <input type="range" id="ev-p-size" min="12" max="80" value="${selEvent.size}" />
            </div>
          </div>
          <div class="editor-row">
            <div class="editor-field">
              <label>Drift Speed (${selEvent.speed.toFixed(1)})</label>
              <input type="range" id="ev-p-speed" min="1" max="8" step="0.5" value="${selEvent.speed}" />
            </div>
            <div class="editor-field">
              <label>Fade Duration (${selEvent.fadeDurationMs}ms)</label>
              <input type="range" id="ev-p-fade" min="200" max="2000" step="100" value="${selEvent.fadeDurationMs}" />
            </div>
          </div>
          <div class="editor-row">
            <div class="editor-field">
              <label>Color</label>
              <input type="color" id="ev-p-color" value="${selEvent.color || "#ffea00"}" />
            </div>
          </div>
          <button class="editor-btn-sm danger" id="ev-delete">Delete Event</button>
        `;
      } else if (selEvent.type === "camera_zoom") {
        eventEditorHtml = `
          <div class="editor-row">
            <div class="editor-field">
              <label>Time (ms)</label>
              <input type="number" id="ev-time" step="10" value="${selEvent.timeMs}" />
            </div>
            <div class="editor-field">
              <label>Action</label>
              <select id="ev-z-end">
                <option value="0" ${!selEvent.isEnd ? "selected" : ""}>START ZOOM BOP</option>
                <option value="1" ${selEvent.isEnd ? "selected" : ""}>END ZOOM (STOP)</option>
              </select>
            </div>
          </div>
          ${
            !selEvent.isEnd
              ? `
                <div class="editor-row">
                  <div class="editor-field">
                    <label>Zoom Strength (${selEvent.strength.toFixed(2)}x)</label>
                    <input type="range" id="ev-z-strength" min="1.05" max="1.35" step="0.02" value="${selEvent.strength}" />
                  </div>
                </div>
                <div class="editor-row" style="justify-content:space-between">
                  <span style="font-size:11px;color:var(--text-dim)">PULSE ON BEAT</span>
                  <input type="checkbox" id="ev-z-bop" ${selEvent.bopOnBeat ? "checked" : ""} style="flex:0" />
                </div>
              `
              : ""
          }
          <button class="editor-btn-sm danger" id="ev-delete">Delete Event</button>
        `;
      }
    }

    rightPanel.innerHTML = `
      <div class="editor-panel">
        <div class="editor-panel-title">Grid And Recording</div>
        <div class="editor-row">
          <div class="editor-field">
            <label>Beat Snap</label>
            <select id="ed-snap">
              <option value="0" ${ed.snapDivision === 0 ? "selected" : ""}>FREE (OFF)</option>
              <option value="4" ${ed.snapDivision === 4 ? "selected" : ""}>1/4 BEAT</option>
              <option value="8" ${ed.snapDivision === 8 ? "selected" : ""}>1/8 BEAT</option>
              <option value="16" ${ed.snapDivision === 16 ? "selected" : ""}>1/16 BEAT</option>
              <option value="32" ${ed.snapDivision === 32 ? "selected" : ""}>1/32 BEAT</option>
            </select>
          </div>
          <div class="editor-field">
            <label>Zoom (${ed.zoom.toFixed(1)}x)</label>
            <input type="range" id="ed-zoom" min="0.4" max="3.0" step="0.1" value="${ed.zoom}" />
          </div>
        </div>
        <div class="editor-row" style="justify-content:space-between">
          <span style="font-size:11px;color:var(--text-dim)">QUANTIZE LIVE RECORDING</span>
          <input type="checkbox" id="ed-quant-rec" ${quantizeRecord ? "checked" : ""} style="flex:0" />
        </div>
        <div class="editor-status mono">
          STARTPOS: ${formatDuration(ed.startPosMs)} | ENDPOS: ${ed.endPosMs !== null ? formatDuration(ed.endPosMs) : "FULL"}
        </div>
      </div>

      <div class="editor-panel">
        <div class="editor-panel-title">Micro-Nudge And Note Edit</div>
        <div class="editor-status mono">SELECTED: ${selNotes.length} | TOTAL NOTES: ${song.chart.notes.length}</div>
        <div class="editor-field">
          <label>Shift Step (Pixels)</label>
          <div class="editor-row">
            <button class="editor-btn-sm ${ed.nudgeStep === 1 ? "active" : ""}" data-nudge="1">1</button>
            <button class="editor-btn-sm ${ed.nudgeStep === 0.5 ? "active" : ""}" data-nudge="0.5">0.5</button>
            <button class="editor-btn-sm ${ed.nudgeStep === 0.1 ? "active" : ""}" data-nudge="0.1">0.1</button>
          </div>
        </div>
        <div class="editor-row">
          <button class="editor-btn-sm" id="btn-nudge-up" ${selNotes.length === 0 ? "disabled" : ""}>Shift - [ [ ]</button>
          <button class="editor-btn-sm" id="btn-nudge-down" ${selNotes.length === 0 ? "disabled" : ""}>Shift + [ ] ]</button>
        </div>
        <div class="editor-row">
          <button class="editor-btn-sm" id="btn-hold-dec" ${selNotes.length === 0 ? "disabled" : ""}>Hold - [Q]</button>
          <button class="editor-btn-sm" id="btn-hold-inc" ${selNotes.length === 0 ? "disabled" : ""}>Hold + [E]</button>
        </div>
        <div class="editor-row">
          <button class="editor-btn-sm" id="btn-copy-notes" ${selNotes.length === 0 ? "disabled" : ""}>Copy [Ctrl+C]</button>
          <button class="editor-btn-sm" id="btn-paste-notes" ${copiedNotesClipboard.length === 0 ? "disabled" : ""}>Paste [Ctrl+V]</button>
        </div>
        ${
          singleNote
            ? `
              <div class="editor-row">
                <div class="editor-field">
                  <label>Time (ms)</label>
                  <input type="number" id="sel-note-time" step="1" value="${singleNote.timeMs}" />
                </div>
                <div class="editor-field">
                  <label>Hold (ms)</label>
                  <input type="number" id="sel-note-hold" min="0" step="10" value="${singleNote.holdMs}" />
                </div>
              </div>
            `
            : ""
        }
        <div class="editor-row">
          <button class="editor-btn-sm danger" id="btn-del-note" ${selNotes.length === 0 ? "disabled" : ""}>Delete [DEL]</button>
          <button class="editor-btn-sm danger" id="btn-wipe-all-notes" ${song.chart.notes.length === 0 ? "disabled" : ""}>Delete All Notes</button>
        </div>
      </div>

      <div class="editor-panel">
        <div class="editor-panel-title">Timeline Events</div>
        <div class="editor-row">
          <button class="editor-btn-sm" id="btn-add-bpm">+ BPM</button>
          <button class="editor-btn-sm" id="btn-add-speed">+ Speed</button>
          <button class="editor-btn-sm" id="btn-add-flash">+ Flash</button>
          <button class="editor-btn-sm" id="btn-add-particles">+ Particles</button>
          <button class="editor-btn-sm" id="btn-add-zoom">+ Zoom Bop</button>
        </div>
        <div class="event-list">${eventListHtml}</div>
        ${eventEditorHtml}
      </div>
    `;

    rightPanel.querySelector<HTMLSelectElement>("#ed-snap")?.addEventListener("change", (e) => {
      ed.snapDivision = Number((e.target as HTMLSelectElement).value) as EditorState["snapDivision"];
      scheduleAutoSave();
    });
    rightPanel.querySelector<HTMLInputElement>("#ed-zoom")?.addEventListener("input", (e) => {
      ed.zoom = Number((e.target as HTMLInputElement).value) || 1;
      renderRightPanel();
    });
    rightPanel.querySelector<HTMLInputElement>("#ed-quant-rec")?.addEventListener("change", (e) => {
      quantizeRecord = (e.target as HTMLInputElement).checked;
    });

    rightPanel.querySelectorAll<HTMLButtonElement>("[data-nudge]").forEach((btn) => {
      btn.addEventListener("click", () => {
        ed.nudgeStep = Number(btn.dataset.nudge) as 1 | 0.5 | 0.1;
        renderRightPanel();
      });
    });

    rightPanel.querySelector("#btn-nudge-up")?.addEventListener("click", () => nudgeSelectedNotes(-1));
    rightPanel.querySelector("#btn-nudge-down")?.addEventListener("click", () => nudgeSelectedNotes(1));
    rightPanel.querySelector("#btn-hold-dec")?.addEventListener("click", () => adjustSelectedHold(-1));
    rightPanel.querySelector("#btn-hold-inc")?.addEventListener("click", () => adjustSelectedHold(1));

    rightPanel.querySelector("#btn-copy-notes")?.addEventListener("click", () => {
      const sel = song.chart.notes.filter((n) => selectedNoteIds.has(n.id));
      if (sel.length === 0) return;
      const baseTime = sel.reduce((min, n) => Math.min(min, n.timeMs), sel[0].timeMs);
      copiedNotesClipboard = sel.map((n) => ({ ...n, timeMs: n.timeMs - baseTime }));
      setStatus(`COPIED ${sel.length} NOTE(S). MOVE PLAYHEAD AND PRESS CTRL+V TO PASTE.`);
      renderRightPanel();
    });

    rightPanel.querySelector("#btn-paste-notes")?.addEventListener("click", () => {
      if (copiedNotesClipboard.length === 0) return;
      const pasteAt = Math.max(0, Math.round(clock.getTimeMs()));
      selectedNoteIds.clear();
      for (const item of copiedNotesClipboard) {
        const n: ChartNote = {
          id: generateId(),
          timeMs: Math.round((pasteAt + item.timeMs) * 10) / 10,
          lane: item.lane,
          holdMs: item.holdMs
        };
        song.chart.notes.push(n);
        selectedNoteIds.add(n.id);
      }
      sortChart();
      scheduleAutoSave();
      renderRightPanel();
      setStatus(`PASTED ${copiedNotesClipboard.length} NOTE(S) AT ${formatDuration(pasteAt)}.`);
    });

    rightPanel.querySelector("#btn-del-note")?.addEventListener("click", () => deleteSelectedNotes());

    rightPanel.querySelector("#btn-wipe-all-notes")?.addEventListener("click", () => {
      const confirmWord = window.prompt(`DANGER: Type DELETE to permanently remove all ${song.chart.notes.length} notes:`);
      if (confirmWord === "DELETE") {
        song.chart.notes = [];
        selectedNoteIds.clear();
        sortChart();
        scheduleAutoSave();
        renderRightPanel();
        setStatus("WIPED ALL NOTES FROM CHART.");
      }
    });

    if (singleNote) {
      rightPanel.querySelector<HTMLInputElement>("#sel-note-time")?.addEventListener("change", (e) => {
        singleNote.timeMs = Math.max(0, Number((e.target as HTMLInputElement).value) || 0);
        sortChart();
        scheduleAutoSave();
      });
      rightPanel.querySelector<HTMLInputElement>("#sel-note-hold")?.addEventListener("change", (e) => {
        singleNote.holdMs = Math.max(0, Number((e.target as HTMLInputElement).value) || 0);
        scheduleAutoSave();
      });
    }

    rightPanel.querySelector("#btn-add-speed")?.addEventListener("click", () => {
      pushHistoryState();
      const t = Math.max(0, Math.round(clock.getTimeMs()));
      const curSpeed = song.chart.scrollSpeed || 1.8;
      const ev: ChartEvent = {
        id: generateId(),
        timeMs: t,
        type: "speed_change",
        speed: curSpeed
      };
      song.chart.events.push(ev);
      sortChart();
      scheduleAutoSave();
      selectedEventId = ev.id;
      selectedNoteIds.clear();
      renderRightPanel();
      renderMarkerPins();
      setStatus(`ADDED SPEED CHANGE (${curSpeed.toFixed(1)}X) AT ${formatDuration(t)}.`);
    });

    rightPanel.querySelector("#btn-add-bpm")?.addEventListener("click", () => {
      const t = Math.max(0, Math.round(clock.getTimeMs()));
      const ev: ChartEvent = { id: generateId(), timeMs: t, type: "bpm_change", bpm: song.chart.bpm };
      song.chart.events.push(ev);
      sortChart();
      scheduleAutoSave();
      selectedEventId = ev.id;
      selectedNoteIds.clear();
      renderRightPanel();
      renderMarkerPins();
    });

    rightPanel.querySelector("#btn-add-flash")?.addEventListener("click", () => {
      const t = Math.max(0, Math.round(clock.getTimeMs()));
      const ev: ChartEvent = {
        id: generateId(),
        timeMs: t,
        type: "screen_flash",
        color: "#ffffff",
        opacity: 0.7,
        durationMs: 300
      };
      song.chart.events.push(ev);
      sortChart();
      updateVisualFlags();
      scheduleAutoSave();
      selectedEventId = ev.id;
      selectedNoteIds.clear();
      renderRightPanel();
      renderMarkerPins();
    });

    rightPanel.querySelector("#btn-add-particles")?.addEventListener("click", () => {
      const t = Math.max(0, Math.round(clock.getTimeMs()));
      const ev: ChartEvent = {
        id: generateId(),
        timeMs: t,
        type: "particle_effect",
        kind: "burst_sides",
        durationMs: 2400,
        count: 36,
        size: 32,
        speed: 3.2,
        spinSpeed: 2.5,
        fadeDurationMs: 900,
        color: "#ffea00"
      };
      song.chart.events.push(ev);
      sortChart();
      updateVisualFlags();
      scheduleAutoSave();
      selectedEventId = ev.id;
      selectedNoteIds.clear();
      renderRightPanel();
      renderMarkerPins();
    });

    rightPanel.querySelector("#btn-add-zoom")?.addEventListener("click", () => {
      const t = Math.max(0, Math.round(clock.getTimeMs()));
      const ev: ChartEvent = {
        id: generateId(),
        timeMs: t,
        type: "camera_zoom",
        isEnd: false,
        strength: 1.18,
        bopOnBeat: true,
        durationMs: 3500
      };
      song.chart.events.push(ev);
      sortChart();
      scheduleAutoSave();
      selectedEventId = ev.id;
      selectedNoteIds.clear();
      renderRightPanel();
      renderMarkerPins();
    });

    rightPanel.querySelectorAll<HTMLDivElement>("[data-ev]").forEach((row) => {
      row.addEventListener("click", () => {
        selectedEventId = row.dataset.ev ?? null;
        selectedNoteIds.clear();
        const found = song.chart.events.find((e) => e.id === selectedEventId);
        if (found) clock.seek(found.timeMs);
        renderRightPanel();
        renderMarkerPins();
      });
    });

    if (selEvent) {
      const activeEv = selEvent;
      rightPanel.querySelector<HTMLInputElement>("#ev-time")?.addEventListener("change", (e) => {
        activeEv.timeMs = Math.max(0, Number((e.target as HTMLInputElement).value) || 0);
        sortChart();
        scheduleAutoSave();
        renderRightPanel();
        renderMarkerPins();
      });

            if (activeEv.type === "speed_change") {
        const speedEv = activeEv;
        rightPanel.querySelector<HTMLInputElement>("#ev-speed-val")?.addEventListener("input", (e) => {
          speedEv.speed = Math.max(0.6, Math.min(4.0, Number((e.target as HTMLInputElement).value)));
          scheduleAutoSave();
          renderRightPanel();
          renderMarkerPins();
        });
        rightPanel.querySelector<HTMLInputElement>("#ev-speed-num")?.addEventListener("change", (e) => {
          speedEv.speed = Math.max(0.6, Math.min(4.0, Number((e.target as HTMLInputElement).value) || 1.8));
          scheduleAutoSave();
          renderRightPanel();
          renderMarkerPins();
        });
      } else if (activeEv.type === "bpm_change") {
        rightPanel.querySelector<HTMLInputElement>("#ev-bpm")?.addEventListener("change", (e) => {
          activeEv.bpm = Math.max(20, Number((e.target as HTMLInputElement).value) || 120);
          scheduleAutoSave();
          renderRightPanel();
        });
      } else if (activeEv.type === "screen_flash") {
        rightPanel.querySelector<HTMLInputElement>("#ev-dur")?.addEventListener("change", (e) => {
          activeEv.durationMs = Math.max(50, Number((e.target as HTMLInputElement).value) || 300);
          scheduleAutoSave();
          renderRightPanel();
        });
        rightPanel.querySelector<HTMLInputElement>("#ev-color")?.addEventListener("change", (e) => {
          activeEv.color = (e.target as HTMLInputElement).value;
          scheduleAutoSave();
        });
        rightPanel.querySelector<HTMLInputElement>("#ev-opacity")?.addEventListener("change", (e) => {
          activeEv.opacity = Math.max(0.05, Math.min(1, Number((e.target as HTMLInputElement).value) || 0.7));
          scheduleAutoSave();
        });
      } else if (activeEv.type === "particle_effect") {
        rightPanel.querySelector<HTMLSelectElement>("#ev-p-kind")?.addEventListener("change", (e) => {
          activeEv.kind = (e.target as HTMLSelectElement).value as any;
          scheduleAutoSave();
        });
        rightPanel.querySelector<HTMLInputElement>("#ev-p-count")?.addEventListener("input", (e) => {
          activeEv.count = Number((e.target as HTMLInputElement).value);
          scheduleAutoSave();
          renderRightPanel();
        });
        rightPanel.querySelector<HTMLInputElement>("#ev-p-size")?.addEventListener("input", (e) => {
          activeEv.size = Number((e.target as HTMLInputElement).value);
          scheduleAutoSave();
          renderRightPanel();
        });
        rightPanel.querySelector<HTMLInputElement>("#ev-p-speed")?.addEventListener("input", (e) => {
          activeEv.speed = Number((e.target as HTMLInputElement).value);
          scheduleAutoSave();
          renderRightPanel();
        });
        rightPanel.querySelector<HTMLInputElement>("#ev-p-fade")?.addEventListener("input", (e) => {
          activeEv.fadeDurationMs = Number((e.target as HTMLInputElement).value);
          scheduleAutoSave();
          renderRightPanel();
        });
        rightPanel.querySelector<HTMLInputElement>("#ev-p-color")?.addEventListener("change", (e) => {
          activeEv.color = (e.target as HTMLInputElement).value;
          scheduleAutoSave();
        });
      } else if (activeEv.type === "camera_zoom") {
        rightPanel.querySelector<HTMLSelectElement>("#ev-z-end")?.addEventListener("change", (e) => {
          activeEv.isEnd = (e.target as HTMLSelectElement).value === "1";
          scheduleAutoSave();
          renderRightPanel();
          renderMarkerPins();
        });
        rightPanel.querySelector<HTMLInputElement>("#ev-z-strength")?.addEventListener("input", (e) => {
          activeEv.strength = Number((e.target as HTMLInputElement).value);
          scheduleAutoSave();
          renderRightPanel();
        });
        rightPanel.querySelector<HTMLInputElement>("#ev-z-bop")?.addEventListener("change", (e) => {
          activeEv.bopOnBeat = (e.target as HTMLInputElement).checked;
          scheduleAutoSave();
        });
      }

      rightPanel.querySelector("#ev-delete")?.addEventListener("click", () => {
        song.chart.events = song.chart.events.filter((e) => e.id !== activeEv.id);
        selectedEventId = null;
        updateVisualFlags();
        scheduleAutoSave();
        renderRightPanel();
        renderMarkerPins();
      });
    }
  }

  // Mount TimelineCanvas
  timeline = new TimelineCanvas(canvasEl, {
    getChart: () => song.chart,
    getEditorState,
    getTimeMs: () => clock.getTimeMs(),
    getDurationMs: () => song.manifest.durationMs,
    getSelectedNoteIds: () => selectedNoteIds,
    getSelectedEventId: () => selectedEventId,
    getRecordingLanes: () => recordingLanes,
    isRecording: () => recording,
    onSeek: (timeMs) => {
      if (recording) stopRecording();
      clock.seek(timeMs);
      prevPlaybackMs = timeMs;
    },
    onAddNote: (lane, timeMs) => {
      pushHistoryState();
      scheduleAutoSave();
      const note: ChartNote = { id: generateId(), timeMs, lane, holdMs: 0 };
      song.chart.notes.push(note);
      sortChart();
      selectedNoteIds.clear();
      selectedNoteIds.add(note.id);
      renderRightPanel();
    },
    onSelectNote: (noteId, additive) => {
      if (!additive) selectedNoteIds.clear();
      if (noteId) {
        if (additive && selectedNoteIds.has(noteId)) selectedNoteIds.delete(noteId);
        else selectedNoteIds.add(noteId);
      }
      renderRightPanel();
    },
    onDeleteNote: (noteId) => {
      pushHistoryState();
      scheduleAutoSave();
      song.chart.notes = song.chart.notes.filter((n) => n.id !== noteId);
      selectedNoteIds.delete(noteId);
      renderRightPanel();
    },
    onUpdateHold: (noteId, holdMs) => {
      scheduleAutoSave();
      const n = song.chart.notes.find((x) => x.id === noteId);
      if (n) {
        n.holdMs = holdMs;
        renderRightPanel();
      }
    },
    onSelectEvent: (evId) => {
      selectedEventId = evId;
      renderRightPanel();
    }
  });

  // Topbar & Bottombar handlers
  container.querySelector('#ed-back')?.addEventListener('click', () => cb.onNavigate('freeplay'));
  container.querySelector('#ed-save')?.addEventListener('click', () => void saveCurrentProject());
  container.querySelector('#ed-publish')?.addEventListener('click', async () => {
    if (recording) stopRecording();
    clock.pause();
    const ok = await saveCurrentProject();
    if (ok) openPublishModal(song);
  });
  container.querySelector('#ed-export')?.addEventListener('click', async () => {
    if (recording) stopRecording();
    clock.pause();
    const ok = await saveCurrentProject();
    if (ok) openExportModal(song);
  });
  container.querySelector('#ed-playtest')?.addEventListener('click', async () => {
    if (recording) stopRecording();
    clock.pause();
    const ok = await saveCurrentProject();
    if (ok) {
      cb.onPlaytest(song.id, getEditorState().startPosMs);
    }
  });

  container.querySelector('#ed-play')?.addEventListener('click', () => {
    if (recording) {
      stopRecording();
      return;
    }
    if (clock.getPlaying()) {
      clock.pause();
    } else {
      prevPlaybackMs = clock.getTimeMs();
      void clock.play();
    }
  });

  recStartBtn.addEventListener('click', () => void startRecording(true));
  recHereBtn.addEventListener('click', () => void startRecording(false));

  scrubberEl.addEventListener('input', () => {
    if (recording) stopRecording();
    const t = Number(scrubberEl.value);
    clock.seek(t);
    prevPlaybackMs = t;
  });

  container.querySelector('#ed-go-startpos')?.addEventListener('click', () => {
    if (recording) stopRecording();
    const t = getEditorState().startPosMs;
    clock.seek(t);
    prevPlaybackMs = t;
  });

  container.querySelector('#ed-set-startpos')?.addEventListener('click', () => {
    const ed = getEditorState();
    ed.startPosMs = Math.max(0, Math.round(clock.getTimeMs()));
    renderRightPanel();
    setStatus(`STARTPOS SET TO ${formatDuration(ed.startPosMs)}`);
  });

  container.querySelector('#ed-set-endpos')?.addEventListener('click', () => {
    const ed = getEditorState();
    const t = Math.max(ed.startPosMs + 500, Math.round(clock.getTimeMs()));
    ed.endPosMs = t;
    renderRightPanel();
    setStatus(`ENDPOS SET TO ${formatDuration(t)}`);
  });

  container.querySelector('#ed-clear-endpos')?.addEventListener('click', () => {
    getEditorState().endPosMs = null;
    renderRightPanel();
    setStatus('ENDPOS CLEARED.');
  });

  // Keyboard shortcuts & Live Tap-Recording
  function isTypingInInput(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  }

  const onBeforeUnload = (e: BeforeUnloadEvent) => {
    if (dirty || recording) {
      e.preventDefault();
      e.returnValue = "";
    }
  };

  leftPanel.addEventListener("change", () => scheduleAutoSave());
  rightPanel.addEventListener("change", () => scheduleAutoSave());

  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      if (recording) stopRecording();
      void saveCurrentProject(false);
      return;
    }
    if (isTypingInInput(e.target)) return;

    if (recording) {
      if (e.code === 'Space' || e.code === 'KeyR' || e.key === 'Escape') {
        e.preventDefault();
        stopRecording();
        return;
      }
      if (e.repeat) return;
      const lane = keyToLane.get(e.code);
      if (lane !== undefined) {
        e.preventDefault();
        recordingLanes[lane] = true;
        if (cb.settings.hitsoundsEnabled) clock.playHitsound();
        const rawTime = Math.max(0, clock.getTimeMs());
        const timeMs =
          quantizeRecord && timeline ? timeline.snapTimeMs(rawTime) : Math.round(rawTime * 10) / 10;
        const note: ChartNote = { id: generateId(), timeMs, lane, holdMs: 0 };
        song.chart.notes.push(note);
        activeRecordedNotes[lane] = note;
      }
      return;
    }

    // Undo (Ctrl+Z) and Redo (Ctrl+Shift+Z or Ctrl+Y)
    if ((e.ctrlKey || e.metaKey) && e.code === "KeyZ") {
      e.preventDefault();
      if (e.shiftKey) applyRedo();
      else applyUndo();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.code === "KeyY") {
      e.preventDefault();
      applyRedo();
      return;
    }

    // Universal Copy (Ctrl+C): works for notes AND events (with all properties preserved!)
    if ((e.ctrlKey || e.metaKey) && e.code === "KeyC") {
      if (selectedEventId) {
        const ev = song.chart.events.find((x) => x.id === selectedEventId);
        if (ev) {
          e.preventDefault();
          copiedEventClipboard = JSON.parse(JSON.stringify(ev));
          copiedNotesClipboard = [];
          const label = ev.type === "screen_flash" ? `FLASH (${ev.color}, ${ev.durationMs}MS)` : ev.type.toUpperCase();
          setStatus(`COPIED EVENT: ${label}. MOVE PLAYHEAD AND PRESS CTRL+V.`);
          return;
        }
      }
      const sel = song.chart.notes.filter((n) => selectedNoteIds.has(n.id));
      if (sel.length > 0) {
        e.preventDefault();
        const baseTime = sel.reduce((min, n) => Math.min(min, n.timeMs), sel[0].timeMs);
        copiedNotesClipboard = sel.map((n) => ({ ...n, timeMs: n.timeMs - baseTime }));
        copiedEventClipboard = null;
        setStatus(`COPIED ${sel.length} NOTE(S).`);
        renderRightPanel();
      }
      return;
    }

    // Universal Paste (Ctrl+V): pastes copied notes OR copied event with exact color & properties!
    if ((e.ctrlKey || e.metaKey) && e.code === "KeyV") {
      const pasteAt = Math.max(0, Math.round(clock.getTimeMs()));
      if (copiedEventClipboard) {
        e.preventDefault();
        pushHistoryState();
        const newEv: ChartEvent = {
          ...JSON.parse(JSON.stringify(copiedEventClipboard)),
          id: generateId(),
          timeMs: pasteAt
        };
        song.chart.events.push(newEv);
        selectedEventId = newEv.id;
        selectedNoteIds.clear();
        sortChart();
        scheduleAutoSave();
        renderRightPanel();
        renderMarkerPins();
        setStatus(`PASTED ${newEv.type.toUpperCase()} EVENT AT ${formatDuration(pasteAt)}.`);
        return;
      }
      if (copiedNotesClipboard.length > 0) {
        e.preventDefault();
        pushHistoryState();
        selectedNoteIds.clear();
        for (const item of copiedNotesClipboard) {
          const n: ChartNote = {
            id: generateId(),
            timeMs: Math.round((pasteAt + item.timeMs) * 10) / 10,
            lane: item.lane,
            holdMs: item.holdMs
          };
          song.chart.notes.push(n);
          selectedNoteIds.add(n.id);
        }
        sortChart();
        scheduleAutoSave();
        renderRightPanel();
        setStatus(`PASTED ${copiedNotesClipboard.length} NOTE(S).`);
        return;
      }
      return;
    }

    if (e.code === 'Space') {
      e.preventDefault();
      if (clock.getPlaying()) clock.pause();
      else {
        prevPlaybackMs = clock.getTimeMs();
        void clock.play();
      }
    } else if (e.code === 'KeyR') {
      e.preventDefault();
      void startRecording(true);
    } else if (e.code === 'BracketLeft') {
      e.preventDefault();
      nudgeSelectedNotes(-1);
    } else if (e.code === 'BracketRight') {
      e.preventDefault();
      nudgeSelectedNotes(1);
    } else if (e.code === 'KeyQ') {
      e.preventDefault();
      adjustSelectedHold(-1);
    } else if (e.code === 'KeyE') {
      e.preventDefault();
      adjustSelectedHold(1);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      if (selectedNoteIds.size > 0) {
        e.preventDefault();
        deleteSelectedNotes();
      }
    }
  };

  const onKeyUp = (e: KeyboardEvent) => {
    if (!recording) return;
    const lane = keyToLane.get(e.code);
    if (lane === undefined) return;
    recordingLanes[lane] = false;
    const recNote = activeRecordedNotes[lane];
    if (recNote) {
      const held = clock.getTimeMs() - recNote.timeMs;
      recNote.holdMs = held >= 135 ? Math.round(held * 10) / 10 : 0;
      activeRecordedNotes[lane] = null;
    }
  };

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('beforeunload', onBeforeUnload);

  // Editor update loop (video sync, scrubber, live hold grow, playback hitsounds)
  function renderMarkerPins() {
    const pinsContainer = container.querySelector('#ed-marker-pins');
    if (!pinsContainer) return;
    const dur = Math.max(1000, song.manifest.durationMs);
    const ed = getEditorState();

    interface PinItem {
      timeMs: number;
      label: string;
      cls: string;
      evId?: string;
    }

    const items: PinItem[] = [];
    if (ed.startPosMs > 0) items.push({ timeMs: ed.startPosMs, label: "STARTPOS", cls: "startpos" });
    if (ed.endPosMs !== null) items.push({ timeMs: ed.endPosMs, label: "ENDPOS", cls: "endpos" });

    for (const ev of song.chart.events) {
      if (ev.type === "particle_effect") {
        items.push({ timeMs: ev.timeMs, label: "PARTICLES", cls: "particles", evId: ev.id });
      } else if (ev.type === "camera_zoom") {
        items.push({ timeMs: ev.timeMs, label: ev.isEnd ? "END ZOOM" : "ZOOM BOP", cls: "zoom", evId: ev.id });
      } else if (ev.type === "speed_change") {
        items.push({ timeMs: ev.timeMs, label: `SPD ${ev.speed.toFixed(1)}X`, cls: "zoom", evId: ev.id });
      } else if (ev.type === "bpm_change") {
        items.push({ timeMs: ev.timeMs, label: `BPM ${ev.bpm}`, cls: "bpm", evId: ev.id });
      } else if (ev.type === "screen_flash") {
        items.push({ timeMs: ev.timeMs, label: "FLASH", cls: "flash", evId: ev.id });
      }
    }

    pinsContainer.innerHTML = items
      .map((p) => {
        const pct = Math.max(0, Math.min(100, (p.timeMs / dur) * 100));
        const isSel = p.evId && p.evId === selectedEventId;
        return `
          <div class="marker-pin ${p.cls} ${isSel ? "selected" : ""}" style="left:${pct.toFixed(2)}%" data-pintime="${p.timeMs}" ${p.evId ? `data-pinev="${p.evId}"` : ""}>
            <div class="marker-pin-flag">${escapeHtml(p.label)}</div>
            <div class="marker-pin-line"></div>
          </div>
        `;
      })
      .join("");

    pinsContainer.querySelectorAll<HTMLDivElement>("[data-pintime]").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        const t = Number(el.dataset.pintime);
        clock.seek(t);
        prevPlaybackMs = t;
        const evId = el.dataset.pinev;
        if (evId) {
          selectedEventId = evId;
          selectedNoteIds.clear();
          renderRightPanel();
        }
      });
    });
  }

  container.querySelector("#ed-marker-track")?.addEventListener("click", (e) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const pct = Math.max(0, Math.min(1, ((e as MouseEvent).clientX - rect.left) / rect.width));
    const targetMs = pct * Math.max(1000, song.manifest.durationMs);
    clock.seek(targetMs);
    prevPlaybackMs = targetMs;
  });

  const tick = () => {
    if (destroyed) return;
    rafId = requestAnimationFrame(tick);

    const nowMs = Math.max(0, clock.getTimeMs());
    if (clock.getPlaying()) {
      clock.syncVideo(nowMs, false);

      if (recording) {
        for (let i = 0; i < 4; i++) {
          const n = activeRecordedNotes[i];
          if (n) {
            const held = nowMs - n.timeMs;
            n.holdMs = held >= 135 ? Math.round(held) : 0;
          }
        }
      } else if (cb.settings.hitsoundsEnabled) {
        for (const n of song.chart.notes) {
          if (n.timeMs > prevPlaybackMs && n.timeMs <= nowMs) {
            clock.playHitsound();
            break;
          }
        }
      }

      if (nowMs >= song.manifest.durationMs) {
        if (recording) stopRecording();
        else clock.pause();
      }
      prevPlaybackMs = nowMs;
    }

    scrubberEl.value = String(Math.round(nowMs));
    const progPct = Math.max(0, Math.min(100, (nowMs / Math.max(1000, song.manifest.durationMs)) * 100));
    const progEl = container.querySelector<HTMLDivElement>("#ed-marker-prog");
    const playheadEl = container.querySelector<HTMLDivElement>("#ed-marker-playhead");
    if (progEl) progEl.style.width = `${progPct}%`;
    if (playheadEl) playheadEl.style.left = `${progPct}%`;
    const secStr = ((nowMs % 60000) / 1000).toFixed(2).padStart(5, '0');
    const minStr = Math.floor(nowMs / 60000);
    timeReadoutEl.textContent = `${minStr}:${secStr} / ${formatDuration(song.manifest.durationMs)}`;
  };
  tick();

  // Load existing song if songId provided
  void (async () => {
    if (cb.songId) {
      const existing = await getSong(cb.songId);
      if (existing) {
        song = existing;
      }
    }
    renderLeftPanel();
    renderRightPanel();
    renderMarkerPins();
    if (song.audioBlob || song.videoBlob) {
      await reloadMedia();
    }
  })();

  return () => {
    destroyed = true;
    if (rafId !== null) cancelAnimationFrame(rafId);
    if (autoSaveTimer !== null) window.clearTimeout(autoSaveTimer);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('beforeunload', onBeforeUnload);
    timeline?.destroy();
    clock.dispose();
  };
}
