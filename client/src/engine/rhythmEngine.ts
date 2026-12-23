import { MediaClock } from '../audio/mediaClock';
import type {
  ChartEvent,
  ChartNote,
  ComboBadge,
  GameplayModifiers,
  Lane,
  LetterGrade,
  StoredSong,
  UserSettings
} from '../types/fsi';
import {
  CustomVisualManager,
  type CharacterPose
} from '../visuals/customVisuals';
import {
  drawDefaultHold,
  drawDefaultNote,
  drawDefaultReceptor,
  drawNoteHitSplash
} from '../visuals/defaultArrows';
import { ForegroundParticleSystem } from '../visuals/particleSystem';

export type Judgment = 'SICK' | 'GOOD' | 'BAD' | 'MISS';

export interface JudgedNoteEvent {
  noteId: string;
  lane: Lane;
  songTimeMs: number;
  hitOffsetMs: number;
  judgment: Judgment;
  accuracy: number;
  combo: number;
  score: number;
}

export interface PlayResults {
  score: number;
  accuracy: number;
  grade: LetterGrade;
  maxCombo: number;
  comboBadge: ComboBadge;
  counts: Record<Judgment, number>;
  avgOffsetMs: number;
  completed: boolean;
}

export interface EngineCallbacks {
  onComplete: (results: PlayResults) => void;
  onPauseRequest: () => void;
  onNoteJudged?: (evt: JudgedNoteEvent) => void;
}

export interface EngineOptions {
  startFromMs?: number;
  allowSongCustomVisuals?: boolean;
  isMultiplayer?: boolean;
  opponentName?: string;
  rivals?: Array<{ id: string; name: string }>;
}

interface RuntimeNote {
  id: string;
  timeMs: number;
  lane: Lane;
  holdMs: number;
  judged: boolean;
  missed: boolean;
  missedAtMs?: number;
  holding: boolean;
  holdDone: boolean;
}

interface ActiveFlash {
  color: string;
  opacity: number;
  startTimeMs: number;
  durationMs: number;
}

interface ActiveSplash {
  lane: Lane;
  startTimeMs: number;
  durationMs: number;
}

const LANE_TO_POSE: Record<Lane, CharacterPose> = {
  0: 'left',
  1: 'down',
  2: 'up',
  3: 'right'
};

const WINDOW_SICK = 45;
const WINDOW_GOOD = 90;
const WINDOW_BAD = 135;
const WINDOW_MISS = 165;

const WEIGHTS: Record<Judgment, number> = {
  SICK: 1.0,
  GOOD: 0.75,
  BAD: 0.4,
  MISS: 0
};

const SCORES: Record<Judgment, number> = {
  SICK: 350,
  GOOD: 200,
  BAD: 100,
  MISS: 0
};

const OPPONENT_VISUAL_BUFFER_MS = 140;

export function computeLetterGrade(acc: number): LetterGrade {
  if (acc >= 100) return 'S+';
  if (acc >= 95) return 'S';
  if (acc >= 90) return 'A';
  if (acc >= 80) return 'B';
  if (acc >= 70) return 'C';
  if (acc >= 60) return 'D';
  return 'F';
}

export class RhythmEngine {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private videoEl: HTMLVideoElement;
  private clock = new MediaClock();
  private visuals = new CustomVisualManager();
  private particles = new ForegroundParticleSystem();

  private song: StoredSong;
  private settings: UserSettings;
  private modifiers: GameplayModifiers;
  private cb: EngineCallbacks;
  private opts: EngineOptions;

  private notes: RuntimeNote[] = [];
  private rawChartNotes: ChartNote[] = [];
  private events: ChartEvent[] = [];
  private nextEventIndex = 0;

  private startTimeMs: number;
  private endTimeMs: number;
  private currentBpm: number;
  private currentScrollSpeed: number = 1.8;

  private lanePressed: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  private keyToLane = new Map<string, Lane>();

  private score = 0;
  private combo = 0;
  private maxCombo = 0;
  private counts: Record<Judgment, number> = { SICK: 0, GOOD: 0, BAD: 0, MISS: 0 };
  private totalWeight = 0;
  private totalJudged = 0;
  private offsetSum = 0;
  private offsetCount = 0;

  private lastJudgment: { text: Judgment; offsetMs: number; shownAtMs: number } | null = null;
  private activeFlashes: ActiveFlash[] = [];
  private activeSplashes: ActiveSplash[] = [];
  private comboMilestoneCallout: { text: string; shownAtMs: number } | null = null;

  // Camera Beat Bump & Zoom
  private zoomActive = false;
  private zoomStrength = 1.0;
  private zoomBopOnBeat = false;
  private zoomAutoEndMs: number | null = null;

  // 1v1 & 2-4P Rivals
  private opponentAcc = 100;
  private opponentCombo = 0;
  private opponentHits = new Map<string, JudgedNoteEvent>();
  private opponentPopped = new Set<string>();
  private opponentLaneFlashUntil: [number, number, number, number] = [0, 0, 0, 0];
  private rivals = new Map<string, { id: string; name: string; accuracy: number; combo: number; score: number }>();
  private trackedRivalId: string | null = null;
  private trackedRivalName = 'OPPONENT';

  private showTrackBar = false;
  private showYourCharacter = false;

  private rafId: number | null = null;
  private lastLoopTime = performance.now();
  private paused = false;
  private finished = false;
  private destroyed = false;

  constructor(
    canvas: HTMLCanvasElement,
    videoEl: HTMLVideoElement,
    song: StoredSong,
    settings: UserSettings,
    modifiers: GameplayModifiers,
    cb: EngineCallbacks,
    opts: EngineOptions = {}
  ) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.videoEl = videoEl;
    this.song = song;
    this.settings = settings;
    this.modifiers = modifiers;
    this.cb = cb;
    this.opts = opts;

    this.startTimeMs = opts.startFromMs ?? song.manifest.trimStartMs ?? 0;
    this.endTimeMs = song.manifest.trimEndMs ?? song.manifest.durationMs;
    this.currentBpm = song.chart.bpm || 120;
    this.currentScrollSpeed = song.chart.scrollSpeed || 1.8;

    const safe = settings.safeStreamerMode;
    const songConsent = Boolean(opts.allowSongCustomVisuals) && !safe;

    this.showTrackBar =
      !safe &&
      (settings.enableCustomTrackBar ||
        (songConsent && song.manifest.customVisuals.hasTrackBar));

    this.showYourCharacter =
      !safe &&
      ((settings.enableCustomCharacters && settings.showYourCharacter) ||
        (songConsent && settings.showYourCharacter && song.manifest.customVisuals.hasCharacter));

    if (opts.rivals) {
      for (const r of opts.rivals) {
        this.rivals.set(r.id, { id: r.id, name: r.name, accuracy: 100, combo: 0, score: 0 });
      }
      if (opts.rivals.length > 0) {
        this.trackedRivalId = opts.rivals[0].id;
        this.trackedRivalName = opts.rivals[0].name;
      }
    } else if (opts.opponentName) {
      this.trackedRivalName = opts.opponentName;
    }

    this.buildKeyMap();
    this.prepareChart();
  }

  private buildKeyMap(): void {
    this.keyToLane.clear();
    this.settings.secondaryKeybinds.forEach((code, idx) => {
      if (code) this.keyToLane.set(code, idx as Lane);
    });
    this.settings.keybinds.forEach((code, idx) => {
      if (code) this.keyToLane.set(code, idx as Lane);
    });
  }

  private mapLane(raw: Lane): Lane {
    if (!this.modifiers.mirror) return raw;
    return (3 - raw) as Lane;
  }

  private prepareChart(): void {
    const sorted: ChartNote[] = [...this.song.chart.notes].sort((a, b) => a.timeMs - b.timeMs);
    this.rawChartNotes = sorted.filter(
      (n) => n.timeMs >= this.startTimeMs - 10 && n.timeMs <= this.endTimeMs + 50
    );

    this.notes = this.rawChartNotes.map((n) => ({
      id: n.id,
      timeMs: n.timeMs,
      lane: this.mapLane(n.lane),
      holdMs: Math.max(0, n.holdMs || 0),
      judged: false,
      missed: false,
      holding: false,
      holdDone: false
    }));

    this.events = [...this.song.chart.events].sort((a, b) => a.timeMs - b.timeMs);
    this.nextEventIndex = 0;

    for (let i = 0; i < this.events.length; i++) {
      const ev = this.events[i];
      if (ev.timeMs <= this.startTimeMs) {
        if (ev.type === "bpm_change") {
          this.currentBpm = ev.bpm;
        } else if (ev.type === "speed_change") {
          this.currentScrollSpeed = ev.speed;
        }
        this.nextEventIndex = i + 1;
      } else {
        break;
      }
    }
  }

  receiveOpponentHit(evt: JudgedNoteEvent): void {
    this.opponentAcc = evt.accuracy;
    this.opponentCombo = evt.combo;
    this.opponentHits.set(evt.noteId, evt);
  }

  receiveRivalHit(playerId: string, playerName: string, evt: JudgedNoteEvent): void {
    this.rivals.set(playerId, {
      id: playerId,
      name: playerName,
      accuracy: evt.accuracy,
      combo: evt.combo,
      score: evt.score
    });

    let top = this.rivals.get(playerId)!;
    for (const r of this.rivals.values()) {
      if (r.accuracy > top.accuracy || (r.accuracy === top.accuracy && r.score > top.score)) {
        top = r;
      }
    }
    this.opponentAcc = top.accuracy;
    this.opponentCombo = top.combo;
    this.trackedRivalName = top.name;

    if (!this.trackedRivalId || this.rivals.size <= 1) {
      this.trackedRivalId = playerId;
    }
    if (playerId === this.trackedRivalId) {
      this.opponentHits.set(evt.noteId, evt);
    }
  }

  async prepare(): Promise<void> {
    const safe = this.settings.safeStreamerMode;
    const songConsent = Boolean(this.opts.allowSongCustomVisuals) && !safe;

    await Promise.all([
      this.visuals.load(this.song.assets, {
        allowNoteSkin: !safe && (this.settings.enableSongCustomSkins || songConsent),
        allowTrackBar: this.showTrackBar,
        allowYourCharacter: this.showYourCharacter,
        allowOpponentCharacter:
          !safe &&
          this.settings.enableCustomCharacters &&
          this.settings.showOpponentCharacter &&
          this.settings.allowOpponentCustomVisuals
      }),
      this.particles.loadCustomImage(
        !safe && songConsent ? this.song.assets.particleImage : undefined
      )
    ]);

    const videoOffset = this.song.editor?.videoOffsetMs ?? 0;
    const loadedDuration = await this.clock.load({
      audioBlob: this.song.audioBlob,
      videoBlob: this.song.videoBlob,
      videoElement: this.song.videoBlob ? this.videoEl : null,
      videoOffsetMs: videoOffset,
      playbackRate: this.modifiers.rate
    });

    if (this.destroyed) return;

    if (!this.endTimeMs || this.endTimeMs <= this.startTimeMs) {
      const lastNoteEnd = this.notes.reduce(
        (acc, n) => Math.max(acc, n.timeMs + n.holdMs + 1500),
        this.startTimeMs + 3000
      );
      this.endTimeMs = Math.max(loadedDuration, lastNoteEnd);
    }
  }

  async start(alreadyPrepared = false): Promise<void> {
    if (!alreadyPrepared) {
      await this.prepare();
    }
    if (this.destroyed) return;

    this.handleResize();
    window.addEventListener('resize', this.handleResize);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);

    const leadInMs = Math.max(800, 1200 * this.modifiers.rate);
    await this.clock.play(this.startTimeMs - leadInMs);
    this.lastLoopTime = performance.now();
    this.loop();
  }

  pause(): void {
    if (this.paused || this.finished) return;
    this.paused = true;
    this.clock.pause();
  }

  resume(): void {
    if (!this.paused || this.finished) return;
    this.paused = false;
    this.lastLoopTime = performance.now();
    void this.clock.play();
  }

  getAccuracy(): number {
    if (this.totalJudged === 0) return 100;
    return (this.totalWeight / this.totalJudged) * 100;
  }

  getComboBadge(): ComboBadge {
    if (this.counts.MISS > 0) return 'NONE';
    if (this.totalJudged > 0 && this.counts.GOOD === 0 && this.counts.BAD === 0) {
      return 'PFC';
    }
    return this.totalJudged > 0 ? 'FC' : 'NONE';
  }

  private handleResize = (): void => {
    const dpr = window.devicePixelRatio || 1;
    const rect = this.canvas.getBoundingClientRect();
    this.canvas.width = Math.max(1, Math.floor(rect.width * dpr));
    this.canvas.height = Math.max(1, Math.floor(rect.height * dpr));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };

  private getSongTimeMs(): number {
    return this.clock.getTimeMs() - this.settings.audioOffsetMs;
  }

  private handleKeyDown = (e: KeyboardEvent): void => {
    if (e.repeat) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      if (!this.finished) {
        this.cb.onPauseRequest();
      }
      return;
    }
    if (this.paused || this.finished || this.modifiers.autoplay) return;

    const lane = this.keyToLane.get(e.code);
    if (lane === undefined) return;
    e.preventDefault();

    this.lanePressed[lane] = true;
    if (this.settings.hitsoundsEnabled) {
      this.clock.playHitsound();
    }
    this.tryHitLane(lane, this.getSongTimeMs());
  };

  private handleKeyUp = (e: KeyboardEvent): void => {
    if (this.modifiers.autoplay) return;
    const lane = this.keyToLane.get(e.code);
    if (lane === undefined) return;
    this.lanePressed[lane] = false;

    if (this.paused || this.finished) return;
    const nowMs = this.getSongTimeMs();
    for (const note of this.notes) {
      if (note.lane === lane && note.holding && !note.holdDone) {
        const tailTime = note.timeMs + note.holdMs;
        const heldFraction = note.holdMs > 0 ? (nowMs - note.timeMs) / note.holdMs : 1;
        // 60% hold-note forgiveness: letting go after 60% counts as completed!
        if (heldFraction >= 0.6 || nowMs >= tailTime - 110) {
          note.holdDone = true;
          note.holding = false;
        } else {
          note.holding = false;
          note.holdDone = true;
          this.recordJudgment(note, 'MISS', nowMs - tailTime, nowMs);
        }
      }
    }
  };

  private tryHitLane(lane: Lane, nowMs: number): void {
    let best: RuntimeNote | null = null;
    let bestAbs = Infinity;

    for (const note of this.notes) {
      if (note.judged || note.missed || note.lane !== lane) continue;
      const diff = note.timeMs - nowMs;
      const abs = Math.abs(diff);
      if (abs <= WINDOW_MISS && abs < bestAbs) {
        best = note;
        bestAbs = abs;
      }
      if (diff > WINDOW_MISS) break;
    }

    if (!best) return;

    const offsetMs = nowMs - best.timeMs;
    const abs = Math.abs(offsetMs);

    let judge: Judgment = 'MISS';
    if (abs <= WINDOW_SICK) judge = 'SICK';
    else if (abs <= WINDOW_GOOD) judge = 'GOOD';
    else if (abs <= WINDOW_BAD) judge = 'BAD';
    else judge = 'MISS';

    best.judged = true;
    if (judge === 'MISS') {
      best.missed = true;
      best.missedAtMs = nowMs;
    } else {
      // Trigger receptor note splash on hit!
      this.activeSplashes.push({ lane, startTimeMs: nowMs, durationMs: 240 });
      if (best.holdMs > 0) {
        best.holding = true;
      }
    }

    this.offsetSum += offsetMs;
    this.offsetCount += 1;
    this.recordJudgment(best, judge, offsetMs, nowMs);
  }

  private recordJudgment(
    note: RuntimeNote,
    judgment: Judgment,
    offsetMs: number,
    songTimeMs: number
  ): void {
    this.counts[judgment] += 1;
    this.totalJudged += 1;
    this.totalWeight += WEIGHTS[judgment];

    if (judgment === 'MISS') {
      this.combo = 0;
      this.visuals.triggerPose('miss', songTimeMs, 360);
    } else {
      this.combo += 1;
      if (this.combo > this.maxCombo) this.maxCombo = this.combo;
      this.score += SCORES[judgment] + Math.min(this.combo, 50) * 5;
      this.visuals.triggerPose(LANE_TO_POSE[note.lane], songTimeMs, Math.max(300, note.holdMs));

      // Combo milestone callouts (50, 100, 200, 300...)
      if (this.combo > 0 && this.combo % 50 === 0) {
        this.comboMilestoneCallout = {
          text: `${this.combo} COMBO!`,
          shownAtMs: performance.now()
        };
      }
    }

    this.lastJudgment = { text: judgment, offsetMs, shownAtMs: performance.now() };

    this.cb.onNoteJudged?.({
      noteId: note.id,
      lane: note.lane,
      songTimeMs,
      hitOffsetMs: offsetMs,
      judgment,
      accuracy: this.getAccuracy(),
      combo: this.combo,
      score: this.score
    });
  }

  private updateAutoplay(nowMs: number): void {
    const activeLanes: [boolean, boolean, boolean, boolean] = [false, false, false, false];
    for (const note of this.notes) {
      if (!note.judged && !note.missed && nowMs >= note.timeMs) {
        note.judged = true;
        if (note.holdMs > 0) note.holding = true;
        if (this.settings.hitsoundsEnabled) this.clock.playHitsound();
        this.activeSplashes.push({ lane: note.lane, startTimeMs: nowMs, durationMs: 240 });
        this.recordJudgment(note, 'SICK', 0, nowMs);
      }
      if (note.judged && !note.missed) {
        const end = note.timeMs + Math.max(60, note.holdMs);
        if (nowMs >= note.timeMs && nowMs <= end) {
          activeLanes[note.lane] = true;
        }
      }
      if (note.holding && !note.holdDone && nowMs >= note.timeMs + note.holdMs) {
        note.holding = false;
        note.holdDone = true;
      }
    }
    this.lanePressed = activeLanes;
  }

  private updateGameLogic(nowMs: number, w: number, h: number): void {
    while (this.nextEventIndex < this.events.length) {
      const ev = this.events[this.nextEventIndex];
      if (ev.timeMs > nowMs) break;

      if (ev.type === "bpm_change") {
        this.currentBpm = ev.bpm;
      } else if (ev.type === "speed_change") {
        this.currentScrollSpeed = ev.speed;
      } else if (ev.type === 'screen_flash' && !this.settings.disableScreenFlashes) {
        this.activeFlashes.push({
          color: ev.color || '#ffffff',
          opacity: Math.max(0, Math.min(1, ev.opacity)),
          startTimeMs: ev.timeMs,
          durationMs: Math.max(50, ev.durationMs)
        });
      } else if (ev.type === 'particle_effect' && !this.settings.disableParticles) {
        this.particles.spawn(ev, w, h);
      } else if (ev.type === 'camera_zoom') {
        if (ev.isEnd) {
          this.zoomActive = false;
        } else {
          this.zoomActive = true;
          this.zoomStrength = ev.strength || 1.15;
          this.zoomBopOnBeat = Boolean(ev.bopOnBeat);
          this.zoomAutoEndMs = ev.durationMs ? ev.timeMs + ev.durationMs : null;
        }
      }

      this.nextEventIndex += 1;
    }

    if (this.zoomActive && this.zoomAutoEndMs !== null && nowMs >= this.zoomAutoEndMs) {
      this.zoomActive = false;
    }

    if (this.modifiers.autoplay) {
      this.updateAutoplay(nowMs);
    } else {
      for (const note of this.notes) {
        if (!note.judged && !note.missed && nowMs - note.timeMs > WINDOW_MISS) {
          note.judged = true;
          note.missed = true;
          note.missedAtMs = nowMs;
          this.recordJudgment(note, 'MISS', WINDOW_MISS, nowMs);
        }
        if (note.holding && !note.holdDone) {
          const tailTime = note.timeMs + note.holdMs;
          if (nowMs >= tailTime) {
            note.holding = false;
            note.holdDone = true;
            this.score += 100;
          }
        }
      }
    }

    if (!this.finished && nowMs >= this.endTimeMs + 600) {
      this.finishSong();
    }
  }

  private finishSong(): void {
    this.finished = true;
    this.clock.pause();
    const acc = this.getAccuracy();
    this.cb.onComplete({
      score: this.score,
      accuracy: acc,
      grade: computeLetterGrade(acc),
      maxCombo: this.maxCombo,
      comboBadge: this.getComboBadge(),
      counts: { ...this.counts },
      avgOffsetMs: this.offsetCount > 0 ? this.offsetSum / this.offsetCount : 0,
      completed: true
    });
  }

  private loop = (): void => {
    if (this.destroyed) return;
    this.rafId = requestAnimationFrame(this.loop);

    const now = performance.now();
    const dtMs = Math.min(50, now - this.lastLoopTime);
    this.lastLoopTime = now;

    const nowMs = this.getSongTimeMs();
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;

    const beatMs = 60000 / Math.max(20, this.currentBpm);
    const beatPhase = (((nowMs - this.song.chart.offsetMs) % beatMs) + beatMs) % beatMs / beatMs;

    if (!this.paused && !this.finished) {
      this.clock.syncVideo(this.clock.getTimeMs(), false);
      this.updateGameLogic(nowMs, w, h);
      this.particles.update(dtMs, w, h, beatPhase);
    }
    this.render(nowMs, beatPhase);
  };

  private render(nowMs: number, beatPhase: number): void {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    const ctx = this.ctx;

    ctx.clearRect(0, 0, w, h);

    // Camera Beat Bump / Zoom transform
    let cameraScale = 1.0;
    if (this.zoomActive) {
      const bop = this.zoomBopOnBeat ? Math.max(0, 1 - beatPhase * 3) : 1;
      cameraScale = 1.0 + (this.zoomStrength - 1.0) * bop;
    }

    ctx.save();
    if (cameraScale !== 1.0) {
      ctx.translate(w / 2, h / 2);
      ctx.scale(cameraScale, cameraScale);
      ctx.translate(-w / 2, -h / 2);
    }

    // Video / background dim
    if (!this.song.videoBlob) {
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, w, h);
    } else if (this.settings.backgroundDim > 0) {
      ctx.fillStyle = `rgba(0, 0, 0, ${this.settings.backgroundDim})`;
      ctx.fillRect(0, 0, w, h);
    }

    // Character layer
    if (this.showYourCharacter) {
      this.visuals.drawCharacter(ctx, w, h, Math.max(0, nowMs), beatPhase);
    }

    const downscroll = this.settings.scrollDirection === 'downscroll';
    const noteSize = Math.min(82, Math.max(54, Math.floor(Math.min(w * 0.14, h * 0.11))));
    const laneSpacing = noteSize * 1.14;
    const totalLaneWidth = laneSpacing * 4;
    const startX = (w - totalLaneWidth) / 2 + laneSpacing / 2;
    const receptorY = downscroll ? h - 105 : 105;

    if (this.song.videoBlob) {
      ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
      ctx.fillRect((w - totalLaneWidth) / 2 - 12, 0, totalLaneWidth + 24, h);
    }

    const pxPerMs = (0.45 * this.currentScrollSpeed) / this.modifiers.rate;
    const dir = downscroll ? -1 : 1;

    // Rivals Mini-Lane
    if (this.opts.isMultiplayer && this.settings.opponentLanePosition !== 'off') {
      this.renderOpponentMiniLane(ctx, w, h, nowMs, noteSize, pxPerMs, downscroll);
    }

    const colorMode = this.settings.noteColorMode || 'single_custom';
    const customColor = this.settings.noteCustomColor || '#ffea00';

    // Draw player receptors
    for (let i = 0; i < 4; i++) {
      const x = startX + i * laneSpacing;
      this.visuals.drawReceptor(
        ctx,
        x,
        receptorY,
        noteSize,
        i as Lane,
        this.lanePressed[i],
        1,
        colorMode,
        customColor
      );
    }

    // Draw holds
    for (const note of this.notes) {
      if (note.holdMs <= 0 || note.holdDone) continue;
      const isMiss = note.missed;
      const headTime = note.holding ? Math.max(nowMs, note.timeMs) : note.timeMs;
      const tailTime = note.timeMs + note.holdMs;
      const headY = receptorY + (headTime - nowMs) * pxPerMs * dir;
      const tailY = receptorY + (tailTime - nowMs) * pxPerMs * dir;

      if (Math.min(headY, tailY) > h + 100 || Math.max(headY, tailY) < -100) continue;

      let alpha = 1;
      if (isMiss && note.missedAtMs !== undefined) {
        alpha = Math.max(0, 1 - (nowMs - note.missedAtMs) / 280);
      } else if (this.modifiers.hidden) {
        const dist = Math.abs(headY - receptorY);
        const fadeStart = h * 0.42;
        const fadeEnd = h * 0.18;
        alpha = Math.max(0, Math.min(1, (dist - fadeEnd) / (fadeStart - fadeEnd)));
      }
      if (alpha <= 0) continue;

      const x = startX + note.lane * laneSpacing;
      this.visuals.drawHold(
        ctx,
        x,
        headY,
        tailY,
        noteSize,
        note.lane,
        alpha,
        colorMode,
        customColor,
        isMiss
      );
    }

    // Draw notes (missed notes turn gray and dissolve smoothly!)
    for (const note of this.notes) {
      if (note.judged && !note.missed) continue;
      const isMiss = note.missed;
      const y = receptorY + (note.timeMs - nowMs) * pxPerMs * dir;
      if (y < -noteSize || y > h + noteSize) continue;

      let alpha = 1;
      if (isMiss && note.missedAtMs !== undefined) {
        alpha = Math.max(0, 1 - (nowMs - note.missedAtMs) / 280);
      } else if (this.modifiers.hidden) {
        const dist = Math.abs(y - receptorY);
        const fadeStart = h * 0.42;
        const fadeEnd = h * 0.18;
        alpha = Math.max(0, Math.min(1, (dist - fadeEnd) / (fadeStart - fadeEnd)));
      }
      if (alpha <= 0) continue;

      const x = startX + note.lane * laneSpacing;
      this.visuals.drawNote(
        ctx,
        x,
        y,
        noteSize,
        note.lane,
        alpha,
        colorMode,
        customColor,
        isMiss
      );
    }

    // Note Hit Splashes on receptors
    for (let i = this.activeSplashes.length - 1; i >= 0; i--) {
      const sp = this.activeSplashes[i];
      const prog = (nowMs - sp.startTimeMs) / sp.durationMs;
      if (prog >= 1) {
        this.activeSplashes.splice(i, 1);
        continue;
      }
      const x = startX + sp.lane * laneSpacing;
      drawNoteHitSplash(ctx, x, receptorY, noteSize, sp.lane, prog, colorMode, customColor);
    }

    // Foreground Particles (Overlaying notes!)
    if (!this.settings.disableParticles) {
      this.particles.render(ctx);
    }

    ctx.restore(); // Restore camera zoom

    // Screen flash events (flat solid overlay)
    for (let i = this.activeFlashes.length - 1; i >= 0; i--) {
      const f = this.activeFlashes[i];
      const elapsed = nowMs - f.startTimeMs;
      if (elapsed >= f.durationMs) {
        this.activeFlashes.splice(i, 1);
        continue;
      }
      const progress = Math.max(0, 1 - elapsed / f.durationMs);
      ctx.save();
      ctx.globalAlpha = f.opacity * progress;
      ctx.fillStyle = f.color;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }

    // FNF-style Track Bar
    if (this.showTrackBar) {
      this.visuals.drawTrackBar(ctx, w, h, this.settings, {
        playerAcc: this.getAccuracy(),
        opponentAcc: this.opts.isMultiplayer ? this.opponentAcc : undefined,
        isMultiplayer: Boolean(this.opts.isMultiplayer),
        beatPhase,
        playerName: this.settings.playerName || 'YOU',
        opponentName: this.trackedRivalName || this.opts.opponentName || 'OPPONENT',
        score: this.score,
        misses: this.counts.MISS
      });
    }

    this.renderHud(ctx, w, h, nowMs);
  }

  private renderOpponentMiniLane(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    nowMs: number,
    baseNoteSize: number,
    pxPerMs: number,
    downscroll: boolean
  ): void {
    const scale = Math.max(0.4, Math.min(0.85, this.settings.opponentLaneScale || 0.6));
    const opacity = Math.max(0.1, Math.min(1, this.settings.opponentLaneOpacity || 0.45));
    const oppNoteSize = baseNoteSize * scale;
    const spacing = oppNoteSize * 1.12;
    const totalW = spacing * 4;
    const margin = Math.max(24, w * 0.04);
    const leftX =
      this.settings.opponentLanePosition === 'left'
        ? margin + spacing / 2
        : w - margin - totalW + spacing / 2;

    const receptorY = downscroll ? h - 105 : 105;
    const dir = downscroll ? -1 : 1;
    const oppTimeMs = nowMs - OPPONENT_VISUAL_BUFFER_MS;
    const oppPxPerMs = pxPerMs * scale;
    const perfNow = performance.now();

    for (const note of this.rawChartNotes) {
      if (this.opponentPopped.has(note.id)) continue;
      const evt = this.opponentHits.get(note.id);
      if (evt && oppTimeMs >= note.timeMs) {
        this.opponentPopped.add(note.id);
        if (evt.judgment !== 'MISS') {
          this.opponentLaneFlashUntil[note.lane] = perfNow + 95;
        }
      }
    }

    for (let i = 0; i < 4; i++) {
      const x = leftX + i * spacing;
      const pressed = perfNow < this.opponentLaneFlashUntil[i];
      drawDefaultReceptor(ctx, x, receptorY, oppNoteSize, i as Lane, pressed, opacity, 'monochrome');
    }

    for (const note of this.rawChartNotes) {
      const evt = this.opponentHits.get(note.id);
      if (evt && evt.judgment !== 'MISS' && this.opponentPopped.has(note.id)) continue;
      if (oppTimeMs - note.timeMs > 260) continue;

      const y = receptorY + (note.timeMs - oppTimeMs) * oppPxPerMs * dir;
      if (y < -oppNoteSize || y > h + oppNoteSize) continue;
      const x = leftX + note.lane * spacing;

      if (note.holdMs > 0) {
        const tailY = receptorY + (note.timeMs + note.holdMs - oppTimeMs) * oppPxPerMs * dir;
        drawDefaultHold(ctx, x, y, tailY, oppNoteSize, note.lane, opacity, 'monochrome');
      }
      drawDefaultNote(ctx, x, y, oppNoteSize, note.lane, opacity, 'monochrome');
    }

    ctx.save();
    ctx.globalAlpha = Math.min(1, opacity + 0.35);
    ctx.font = '700 11px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#000000';
    ctx.fillStyle = '#ffffff';
    const centerX = leftX + spacing * 1.5;
    const labelY = downscroll ? receptorY + oppNoteSize * 0.72 : receptorY - oppNoteSize * 0.72;
    const oppLabel = `${(this.trackedRivalName || this.opts.opponentName || 'OPP').toUpperCase()} ${this.opponentAcc.toFixed(2)}%`;
    ctx.strokeText(oppLabel, centerX, labelY);
    ctx.fillText(oppLabel, centerX, labelY);
    if (this.opponentCombo >= 3) {
      const comboY = downscroll ? labelY + 14 : labelY - 14;
      ctx.strokeText(`${this.opponentCombo}x`, centerX, comboY);
      ctx.fillText(`${this.opponentCombo}x`, centerX, comboY);
    }
    ctx.restore();
  }

  private renderHud(ctx: CanvasRenderingContext2D, w: number, h: number, nowMs: number): void {
    const progress =
      this.endTimeMs > this.startTimeMs
        ? Math.max(0, Math.min(1, (nowMs - this.startTimeMs) / (this.endTimeMs - this.startTimeMs)))
        : 0;

    ctx.fillStyle = '#222222';
    ctx.fillRect(0, 0, w, 3);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w * progress, 3);

    ctx.save();
    ctx.font = '700 13px "JetBrains Mono", monospace';
    ctx.textBaseline = 'top';
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#000000';
    ctx.fillStyle = '#ffffff';

    const leftText = `${this.song.manifest.title.toUpperCase()}  |  BPM ${Math.round(this.currentBpm)}`;
    ctx.textAlign = 'left';
    ctx.strokeText(leftText, 18, 14);
    ctx.fillText(leftText, 18, 14);

    const accStr = `${this.getAccuracy().toFixed(2)}%`;
    const badge = this.getComboBadge();
    const badgeText = badge === 'PFC' ? ' [PFC]' : badge === 'FC' ? ' [FC]' : '';
    const rightText = this.opts.isMultiplayer
      ? `YOU ${accStr}${badgeText}  |  TOP ${(this.trackedRivalName || this.opts.opponentName || 'OPP').toUpperCase()} ${this.opponentAcc.toFixed(2)}%`
      : `SCORE ${this.score}  |  ACC ${accStr}${badgeText}  |  MISS ${this.counts.MISS}`;
    ctx.textAlign = 'right';
    ctx.strokeText(rightText, w - 18, 14);
    ctx.fillText(rightText, w - 18, 14);

    // Judgment & combo display
    if (this.lastJudgment) {
      const age = performance.now() - this.lastJudgment.shownAtMs;
      if (age < 550) {
        const alpha = age < 350 ? 1 : 1 - (age - 350) / 200;
        ctx.globalAlpha = Math.max(0, alpha);
        ctx.textAlign = 'center';
        ctx.font = '800 22px "Inter", sans-serif';
        const cy = h * 0.44;
        ctx.strokeText(this.lastJudgment.text, w / 2, cy);
        ctx.fillText(this.lastJudgment.text, w / 2, cy);

        if (this.combo >= 2) {
          ctx.font = '700 15px "JetBrains Mono", monospace';
          ctx.strokeText(`${this.combo} COMBO`, w / 2, cy + 28);
          ctx.fillText(`${this.combo} COMBO`, w / 2, cy + 28);
        }
      }
    }

    // Milestone Callout (e.g. "100 COMBO!")
    if (this.comboMilestoneCallout) {
      const age = performance.now() - this.comboMilestoneCallout.shownAtMs;
      if (age < 900) {
        const alpha = age < 600 ? 1 : 1 - (age - 600) / 300;
        ctx.globalAlpha = Math.max(0, alpha);
        ctx.textAlign = 'center';
        ctx.font = '800 18px "JetBrains Mono", monospace';
        ctx.fillStyle = this.settings.noteCustomColor || '#ffea00';
        ctx.strokeText(this.comboMilestoneCallout.text, w / 2, h * 0.38);
        ctx.fillText(this.comboMilestoneCallout.text, w / 2, h * 0.38);
      }
    }

    // 3-4 Player Live Standings Board
    if (this.opts.isMultiplayer && this.rivals.size >= 2) {
      const board = [
        { name: (this.settings.playerName || 'YOU') + ' (YOU)', acc: this.getAccuracy(), score: this.score, isMe: true },
        ...Array.from(this.rivals.values()).map((r) => ({
          name: r.name,
          acc: r.accuracy,
          score: r.score,
          isMe: false
        }))
      ].sort((a, b) => b.acc - a.acc || b.score - a.score);

      const bx = 18;
      const by = 44;
      const bw = 228;
      const rowH = 22;
      const bh = board.length * rowH + 10;

      ctx.fillStyle = 'rgba(0, 0, 0, 0.72)';
      ctx.fillRect(bx, by, bw, bh);
      ctx.strokeStyle = '#444444';
      ctx.lineWidth = 1;
      ctx.strokeRect(bx, by, bw, bh);

      ctx.font = '700 11px "JetBrains Mono", monospace';
      ctx.textBaseline = 'middle';
      board.forEach((row, i) => {
        const ry = by + 5 + i * rowH + rowH / 2;
        ctx.fillStyle = row.isMe ? '#ffffff' : '#aaaaaa';
        ctx.textAlign = 'left';
        ctx.fillText(`#${i + 1} ${row.name.toUpperCase().slice(0, 14)}`, bx + 8, ry);
        ctx.textAlign = 'right';
        ctx.fillText(`${row.acc.toFixed(2)}%`, bx + bw - 8, ry);
      });
    }

    ctx.restore();
  }

  destroy(): void {
    this.destroyed = true;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.handleResize);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    this.particles.clear();
    this.particles.disposeImage();
    this.visuals.dispose();
    this.clock.dispose();
  }
}
