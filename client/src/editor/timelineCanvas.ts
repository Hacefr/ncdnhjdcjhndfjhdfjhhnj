import type { ChartData, ChartEvent, ChartNote, EditorState, Lane } from '../types/fsi';
import {
  drawDefaultHold,
  drawDefaultNote,
  drawDefaultReceptor
} from '../visuals/defaultArrows';

export interface TimelineCallbacks {
  getChart: () => ChartData;
  getEditorState: () => EditorState;
  getTimeMs: () => number;
  getDurationMs: () => number;
  getSelectedNoteIds: () => Set<string>;
  getSelectedEventId: () => string | null;
  getRecordingLanes: () => [boolean, boolean, boolean, boolean];
  isRecording: () => boolean;
  onSeek: (timeMs: number) => void;
  onAddNote: (lane: Lane, timeMs: number) => void;
  onSelectNote: (noteId: string | null, additive: boolean) => void;
  onDeleteNote: (noteId: string) => void;
  onUpdateHold: (noteId: string, holdMs: number) => void;
  onSelectEvent: (eventId: string | null) => void;
}

interface LayoutMetrics {
  w: number;
  h: number;
  playheadY: number;
  laneWidth: number;
  eventsWidth: number;
  gridLeft: number;
  gridWidth: number;
  pxPerMs: number;
}

const LANE_HEADERS = ['L', 'D', 'U', 'R'];

export class TimelineCanvas {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private cb: TimelineCallbacks;

  private waveformPeaks: Float32Array | null = null;
  private waveformDurationMs = 0;

  private draggingHoldNoteId: string | null = null;
  private marqueeBox: { startX: number; startY: number; currentX: number; currentY: number } | null = null;
  private rafId: number | null = null;
  private destroyed = false;

  constructor(canvas: HTMLCanvasElement, cb: TimelineCallbacks) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.cb = cb;

    this.handleResize();
    window.addEventListener('resize', this.handleResize);
    this.canvas.addEventListener('wheel', this.handleWheel, { passive: false });
    this.canvas.addEventListener('mousedown', this.handleMouseDown);
    window.addEventListener('mousemove', this.handleMouseMove);
    window.addEventListener('mouseup', this.handleMouseUp);
    this.canvas.addEventListener('contextmenu', this.handleContextMenu);

    this.loop();
  }

  setAudioBuffer(buffer: AudioBuffer | null): void {
    if (!buffer) {
      this.waveformPeaks = null;
      this.waveformDurationMs = 0;
      return;
    }
    this.waveformDurationMs = buffer.duration * 1000;
    const bins = Math.min(8000, Math.max(400, Math.floor(buffer.duration * 40)));
    const channel = buffer.getChannelData(0);
    const step = Math.max(1, Math.floor(channel.length / bins));
    const peaks = new Float32Array(bins);
    for (let i = 0; i < bins; i++) {
      let max = 0;
      const start = i * step;
      const end = Math.min(channel.length, start + step);
      for (let j = start; j < end; j += Math.max(1, Math.floor(step / 32))) {
        const v = Math.abs(channel[j]);
        if (v > max) max = v;
      }
      peaks[i] = max;
    }
    this.waveformPeaks = peaks;
  }

  getPxPerMs(): number {
    const zoom = this.cb.getEditorState().zoom || 1;
    return 0.28 * zoom;
  }

  private getMetrics(): LayoutMetrics {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    const laneWidth = Math.min(72, Math.max(48, Math.floor((w - 140) / 5)));
    const eventsWidth = Math.max(54, Math.floor(laneWidth * 0.9));
    const gridWidth = laneWidth * 4 + eventsWidth;
    const gridLeft = Math.floor((w - gridWidth) / 2);
    const playheadY = Math.floor(h * 0.22);
    const pxPerMs = this.getPxPerMs();
    return { w, h, playheadY, laneWidth, eventsWidth, gridLeft, gridWidth, pxPerMs };
  }

  private timeToY(timeMs: number, nowMs: number, m: LayoutMetrics): number {
    return m.playheadY + (timeMs - nowMs) * m.pxPerMs;
  }

  private yToTime(y: number, nowMs: number, m: LayoutMetrics): number {
    return nowMs + (y - m.playheadY) / m.pxPerMs;
  }

  snapTimeMs(rawMs: number): number {
    const chart = this.cb.getChart();
    const state = this.cb.getEditorState();
    const clamped = Math.max(0, rawMs);
    if (state.snapDivision === 0) {
      return Math.round(clamped * 10) / 10;
    }
    const bpm = chart.bpm > 0 ? chart.bpm : 120;
    const beatMs = 60000 / bpm;
    const stepMs = (beatMs * 4) / state.snapDivision;
    const rel = clamped - chart.offsetMs;
    const snapped = Math.round(rel / stepMs) * stepMs + chart.offsetMs;
    return Math.max(0, Math.round(snapped * 10) / 10);
  }

  private handleResize = (): void => {
    const dpr = window.devicePixelRatio || 1;
    const rect = this.canvas.getBoundingClientRect();
    this.canvas.width = Math.max(1, Math.floor(rect.width * dpr));
    this.canvas.height = Math.max(1, Math.floor(rect.height * dpr));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };

  private handleWheel = (e: WheelEvent): void => {
    e.preventDefault();
    const m = this.getMetrics();
    const nowMs = this.cb.getTimeMs();
    const deltaMs = (e.deltaY / m.pxPerMs) * 0.8;
    const maxMs = Math.max(this.cb.getDurationMs(), nowMs + 5000);
    const next = Math.max(0, Math.min(maxMs, nowMs + deltaMs));
    this.cb.onSeek(next);
  };

  private hitTestNote(
    x: number,
    y: number,
    nowMs: number,
    m: LayoutMetrics
  ): { note: ChartNote; part: 'head' | 'tail' } | null {
    const chart = this.cb.getChart();
    for (let i = chart.notes.length - 1; i >= 0; i--) {
      const note = chart.notes[i];
      const cx = m.gridLeft + note.lane * m.laneWidth + m.laneWidth / 2;
      if (Math.abs(x - cx) > m.laneWidth * 0.45) continue;

      const headY = this.timeToY(note.timeMs, nowMs, m);
      const tailY = this.timeToY(note.timeMs + note.holdMs, nowMs, m);

      if (note.holdMs > 0 && Math.abs(y - tailY) <= 12) {
        return { note, part: 'tail' };
      }
      if (Math.abs(y - headY) <= m.laneWidth * 0.38) {
        return { note, part: 'head' };
      }
    }
    return null;
  }

  private hitTestEvent(
    x: number,
    y: number,
    nowMs: number,
    m: LayoutMetrics
  ): ChartEvent | null {
    const evLeft = m.gridLeft + m.laneWidth * 4;
    if (x < evLeft || x > evLeft + m.eventsWidth) return null;
    const chart = this.cb.getChart();
    for (let i = chart.events.length - 1; i >= 0; i--) {
      const ev = chart.events[i];
      const ey = this.timeToY(ev.timeMs, nowMs, m);
      if (Math.abs(y - ey) <= 12) return ev;
    }
    return null;
  }

  private getCanvasCoords(e: MouseEvent): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  private handleMouseDown = (e: MouseEvent): void => {
    const { x, y } = this.getCanvasCoords(e);
    const m = this.getMetrics();
    const nowMs = this.cb.getTimeMs();
    const relX = x - m.gridLeft;

    if (e.button === 2) {
      const hit = this.hitTestNote(x, y, nowMs, m);
      if (hit) {
        this.cb.onDeleteNote(hit.note.id);
      }
      return;
    }

    if (e.button !== 0) return;

    const hitEv = this.hitTestEvent(x, y, nowMs, m);
    if (hitEv) {
      this.cb.onSelectNote(null, false);
      this.cb.onSelectEvent(hitEv.id);
      return;
    }

    const hit = this.hitTestNote(x, y, nowMs, m);
    if (hit) {
      this.cb.onSelectEvent(null);
      this.cb.onSelectNote(hit.note.id, e.shiftKey);
      if (hit.part === 'tail' || e.altKey) {
        this.draggingHoldNoteId = hit.note.id;
      }
      return;
    }

    // Shift drag or clicking outside lanes starts Marquee Box Selection
    if (e.shiftKey || relX < 0 || relX >= m.laneWidth * 4) {
      this.marqueeBox = { startX: x, startY: y, currentX: x, currentY: y };
      return;
    }

    // Inside lanes click -> add note at snapped time
    if (relX >= 0 && relX < m.laneWidth * 4) {
      const lane = Math.floor(relX / m.laneWidth) as Lane;
      const timeMs = this.snapTimeMs(this.yToTime(y, nowMs, m));
      this.cb.onSelectEvent(null);
      this.cb.onAddNote(lane, timeMs);
      return;
    }

    this.cb.onSelectNote(null, false);
    this.cb.onSelectEvent(null);
  };

  private handleMouseMove = (e: MouseEvent): void => {
    const { x, y } = this.getCanvasCoords(e);
    const m = this.getMetrics();
    const nowMs = this.cb.getTimeMs();

    if (this.marqueeBox) {
      this.marqueeBox.currentX = x;
      this.marqueeBox.currentY = y;
      const minX = Math.min(this.marqueeBox.startX, this.marqueeBox.currentX);
      const maxX = Math.max(this.marqueeBox.startX, this.marqueeBox.currentX);
      const minY = Math.min(this.marqueeBox.startY, this.marqueeBox.currentY);
      const maxY = Math.max(this.marqueeBox.startY, this.marqueeBox.currentY);

      const chart = this.cb.getChart();
      for (const n of chart.notes) {
        const cx = m.gridLeft + n.lane * m.laneWidth + m.laneWidth / 2;
        const cy = this.timeToY(n.timeMs, nowMs, m);
        if (cx >= minX && cx <= maxX && cy >= minY && cy <= maxY) {
          this.cb.onSelectNote(n.id, true);
        }
      }
      return;
    }

    if (!this.draggingHoldNoteId) return;
    const chart = this.cb.getChart();
    const note = chart.notes.find((n) => n.id === this.draggingHoldNoteId);
    if (!note) return;

    const targetMs = this.snapTimeMs(this.yToTime(y, nowMs, m));
    const newHold = Math.max(0, Math.round((targetMs - note.timeMs) * 10) / 10);
    this.cb.onUpdateHold(note.id, newHold);
  };

  private handleMouseUp = (): void => {
    this.draggingHoldNoteId = null;
    this.marqueeBox = null;
  };

  private handleContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  private loop = (): void => {
    if (this.destroyed) return;
    this.rafId = requestAnimationFrame(this.loop);
    this.render();
  };

  private render(): void {
    const m = this.getMetrics();
    const ctx = this.ctx;
    const chart = this.cb.getChart();
    const state = this.cb.getEditorState();
    const nowMs = this.cb.getTimeMs();
    const selectedNotes = this.cb.getSelectedNoteIds();
    const selectedEventId = this.cb.getSelectedEventId();
    const recLanes = this.cb.getRecordingLanes();

    ctx.clearRect(0, 0, m.w, m.h);

    ctx.fillStyle = 'rgba(0, 0, 0, 0.72)';
    ctx.fillRect(m.gridLeft, 0, m.gridWidth, m.h);

    if (this.waveformPeaks && this.waveformDurationMs > 0) {
      const centerX = m.gridLeft + m.laneWidth * 2;
      const halfSpan = m.laneWidth * 1.9;
      const peaks = this.waveformPeaks;
      ctx.fillStyle = '#1f1f1f';
      for (let py = 0; py < m.h; py += 2) {
        const t = this.yToTime(py, nowMs, m);
        if (t < 0 || t > this.waveformDurationMs) continue;
        const idx = Math.floor((t / this.waveformDurationMs) * (peaks.length - 1));
        const amp = peaks[idx] ?? 0;
        const barW = amp * halfSpan * 2;
        if (barW > 1) {
          ctx.fillRect(centerX - barW / 2, py, barW, 2);
        }
      }
    }

    const bpm = chart.bpm > 0 ? chart.bpm : 120;
    const beatMs = 60000 / bpm;
    const subDiv = state.snapDivision > 4 ? state.snapDivision / 4 : 1;
    const stepMs = beatMs / subDiv;

    const minVisibleMs = Math.max(0, this.yToTime(0, nowMs, m) - beatMs);
    const maxVisibleMs = this.yToTime(m.h, nowMs, m) + beatMs;
    const firstStepIdx = Math.floor((minVisibleMs - chart.offsetMs) / stepMs);
    const lastStepIdx = Math.ceil((maxVisibleMs - chart.offsetMs) / stepMs);

    for (let i = firstStepIdx; i <= lastStepIdx; i++) {
      const t = chart.offsetMs + i * stepMs;
      if (t < 0) continue;
      const y = Math.round(this.timeToY(t, nowMs, m)) + 0.5;
      if (y < 0 || y > m.h) continue;

      const isMeasure = i % (subDiv * 4) === 0;
      const isBeat = i % subDiv === 0;

      ctx.beginPath();
      ctx.moveTo(m.gridLeft, y);
      ctx.lineTo(m.gridLeft + m.gridWidth, y);
      ctx.lineWidth = 1;
      ctx.strokeStyle = isMeasure ? '#5a5a5a' : isBeat ? '#2e2e2e' : '#181818';
      ctx.stroke();

      if (isMeasure) {
        const measureNum = Math.floor(i / (subDiv * 4)) + 1;
        ctx.fillStyle = '#666666';
        ctx.font = '600 10px "JetBrains Mono", monospace';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillText(`M${measureNum}`, m.gridLeft - 8, y);
      }
    }

    ctx.strokeStyle = '#2c2c2c';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const lx = m.gridLeft + i * m.laneWidth + 0.5;
      ctx.beginPath();
      ctx.moveTo(lx, 0);
      ctx.lineTo(lx, m.h);
      ctx.stroke();
    }
    const rightEdge = m.gridLeft + m.gridWidth + 0.5;
    ctx.beginPath();
    ctx.moveTo(rightEdge, 0);
    ctx.lineTo(rightEdge, m.h);
    ctx.stroke();

    const spY = this.timeToY(state.startPosMs, nowMs, m);
    if (spY >= -20 && spY <= m.h + 20) {
      ctx.save();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(m.gridLeft - 48, spY);
      ctx.lineTo(m.gridLeft + m.gridWidth + 10, spY);
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(m.gridLeft - 68, spY - 8, 64, 16);
      ctx.fillStyle = '#000000';
      ctx.font = '700 10px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('STARTPOS', m.gridLeft - 36, spY);
      ctx.restore();
    }

    if (state.endPosMs !== null) {
      const epY = this.timeToY(state.endPosMs, nowMs, m);
      if (epY >= -20 && epY <= m.h + 20) {
        ctx.save();
        ctx.setLineDash([6, 4]);
        ctx.strokeStyle = '#aaaaaa';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(m.gridLeft - 48, epY);
        ctx.lineTo(m.gridLeft + m.gridWidth + 10, epY);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#222222';
        ctx.strokeStyle = '#aaaaaa';
        ctx.lineWidth = 1;
        ctx.fillRect(m.gridLeft - 62, epY - 8, 56, 16);
        ctx.strokeRect(m.gridLeft - 62, epY - 8, 56, 16);
        ctx.fillStyle = '#ffffff';
        ctx.font = '700 10px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('ENDPOS', m.gridLeft - 34, epY);
        ctx.restore();
      }
    }

    ctx.strokeStyle = this.cb.isRecording() ? '#d93838' : '#ffffff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(m.gridLeft, m.playheadY);
    ctx.lineTo(m.gridLeft + m.gridWidth, m.playheadY);
    ctx.stroke();

    const noteSize = m.laneWidth * 0.78;
    for (let i = 0; i < 4; i++) {
      const cx = m.gridLeft + i * m.laneWidth + m.laneWidth / 2;
      drawDefaultReceptor(ctx, cx, m.playheadY, noteSize, i as Lane, recLanes[i], 0.9, 'single_custom', '#ffea00');
    }

    for (const note of chart.notes) {
      if (note.holdMs <= 0) continue;
      const headY = this.timeToY(note.timeMs, nowMs, m);
      const tailY = this.timeToY(note.timeMs + note.holdMs, nowMs, m);
      if (Math.max(headY, tailY) < -40 || Math.min(headY, tailY) > m.h + 40) continue;
      const cx = m.gridLeft + note.lane * m.laneWidth + m.laneWidth / 2;
      drawDefaultHold(ctx, cx, headY, tailY, noteSize, note.lane, 1, 'single_custom', '#ffea00');

      const isSel = selectedNotes.has(note.id);
      ctx.fillStyle = isSel ? '#ffffff' : '#999999';
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 1;
      ctx.fillRect(cx - 10, tailY - 4, 20, 8);
      ctx.strokeRect(cx - 10, tailY - 4, 20, 8);
    }

    for (const note of chart.notes) {
      const y = this.timeToY(note.timeMs, nowMs, m);
      if (y < -noteSize || y > m.h + noteSize) continue;
      const cx = m.gridLeft + note.lane * m.laneWidth + m.laneWidth / 2;
      drawDefaultNote(ctx, cx, y, noteSize, note.lane, 1, 'single_custom', '#ffea00');

      if (selectedNotes.has(note.id)) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.strokeRect(cx - noteSize * 0.52, y - noteSize * 0.52, noteSize * 1.04, noteSize * 1.04);
      }
    }

    const evLeft = m.gridLeft + m.laneWidth * 4;
    for (const ev of chart.events) {
      const ey = this.timeToY(ev.timeMs, nowMs, m);
      if (ey < -20 || ey > m.h + 20) continue;
      const isSel = ev.id === selectedEventId;
      ctx.fillStyle = isSel ? '#ffffff' : '#181818';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = isSel ? 2 : 1;
      ctx.fillRect(evLeft + 4, ey - 9, m.eventsWidth - 8, 18);
      ctx.strokeRect(evLeft + 4, ey - 9, m.eventsWidth - 8, 18);

      ctx.fillStyle = isSel ? '#000000' : '#ffffff';
      ctx.font = '700 9px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      let label = 'EVT';
      if (ev.type === 'speed_change') label = `SPD ${ev.speed.toFixed(1)}X`;
      else if (ev.type === 'bpm_change') label = `BPM ${ev.bpm}`;
      else if (ev.type === 'screen_flash') label = 'FLASH';
      else if (ev.type === 'particle_effect') label = 'PART';
      else if (ev.type === 'camera_zoom') label = ev.isEnd ? 'END' : 'ZOOM';

      ctx.fillText(label, evLeft + m.eventsWidth / 2, ey);
    }

    ctx.fillStyle = '#0d0d0d';
    ctx.fillRect(m.gridLeft, 0, m.gridWidth, 24);
    ctx.strokeStyle = '#2e2e2e';
    ctx.beginPath();
    ctx.moveTo(m.gridLeft, 24.5);
    ctx.lineTo(m.gridLeft + m.gridWidth, 24.5);
    ctx.stroke();

    ctx.fillStyle = '#9a9a9a';
    ctx.font = '700 11px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < 4; i++) {
      ctx.fillText(LANE_HEADERS[i], m.gridLeft + i * m.laneWidth + m.laneWidth / 2, 12);
    }
    ctx.fillText('EVT', evLeft + m.eventsWidth / 2, 12);

    if (this.marqueeBox) {
      const minX = Math.min(this.marqueeBox.startX, this.marqueeBox.currentX);
      const maxX = Math.max(this.marqueeBox.startX, this.marqueeBox.currentX);
      const minY = Math.min(this.marqueeBox.startY, this.marqueeBox.currentY);
      const maxY = Math.max(this.marqueeBox.startY, this.marqueeBox.currentY);
      ctx.fillStyle = 'rgba(255, 234, 0, 0.15)';
      ctx.fillRect(minX, minY, maxX - minX, maxY - minY);
      ctx.strokeStyle = '#ffea00';
      ctx.lineWidth = 1;
      ctx.strokeRect(minX, minY, maxX - minX, maxY - minY);
    }
  }

  destroy(): void {
    this.destroyed = true;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.handleResize);
    this.canvas.removeEventListener('wheel', this.handleWheel);
    this.canvas.removeEventListener('mousedown', this.handleMouseDown);
    window.removeEventListener('mousemove', this.handleMouseMove);
    window.removeEventListener('mouseup', this.handleMouseUp);
    this.canvas.removeEventListener('contextmenu', this.handleContextMenu);
  }
}
