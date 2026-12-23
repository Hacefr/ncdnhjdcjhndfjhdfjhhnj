export interface MediaClockOptions {
  audioBlob?: Blob;
  videoBlob?: Blob;
  videoElement?: HTMLVideoElement | null;
  videoOffsetMs?: number;
  playbackRate?: number;
}

export class MediaClock {
  private ctx: AudioContext | null = null;
  private audioBuffer: AudioBuffer | null = null;
  private sourceNode: AudioBufferSourceNode | null = null;
  private videoEl: HTMLVideoElement | null = null;
  private internalVideoEl: HTMLVideoElement | null = null;
  private videoUrl: string | null = null;
  private videoOffsetMs = 0;
  private playbackRate = 1.0;

  private isPlaying = false;
  private startCtxTime = 0;
  private startSongTimeMs = 0;
  private pausedSongTimeMs = 0;
  private durationMs = 0;
  private useVideoAsMaster = false;

  async load(opts: MediaClockOptions): Promise<number> {
    this.dispose();
    this.videoEl = opts.videoElement ?? null;
    this.videoOffsetMs = opts.videoOffsetMs ?? 0;
    this.playbackRate = opts.playbackRate ?? 1.0;

    if (!this.ctx || this.ctx.state === 'closed') {
      this.ctx = new AudioContext();
    }

    if (this.videoEl && opts.videoBlob) {
      this.videoUrl = URL.createObjectURL(opts.videoBlob);
      this.videoEl.src = this.videoUrl;
      this.videoEl.preload = 'auto';
      this.videoEl.playsInline = true;
      this.videoEl.muted = true; // ALWAYS muted - Web Audio handles the sound!
      await new Promise<void>((resolve) => {
        if (!this.videoEl) return resolve();
        const done = () => {
          this.videoEl?.removeEventListener('loadedmetadata', done);
          this.videoEl?.removeEventListener('error', done);
          resolve();
        };
        this.videoEl.addEventListener('loadedmetadata', done);
        this.videoEl.addEventListener('error', done);
        this.videoEl.load();
      });
      if (Number.isFinite(this.videoEl.duration) && this.videoEl.duration > 0) {
        this.durationMs = Math.max(this.durationMs, this.videoEl.duration * 1000);
      }
    }

    const audioSourceBlob = opts.audioBlob ?? opts.videoBlob;
    if (audioSourceBlob) {
      try {
        const arr = await audioSourceBlob.arrayBuffer();
        this.audioBuffer = await this.ctx.decodeAudioData(arr.slice(0));
        this.durationMs = Math.max(this.durationMs, this.audioBuffer.duration * 1000);
        this.useVideoAsMaster = false;
      } catch {
        // Fallback: only if browser absolutely cannot decode audio from MP4 bytes, let a single muted video drive it
        this.audioBuffer = null;
        if (this.videoEl && opts.videoBlob) {
          this.useVideoAsMaster = true;
          this.videoEl.muted = false;
        }
      }
    }

    return this.durationMs;
  }

  setPlaybackRate(rate: number): void {
    const current = this.getTimeMs();
    this.playbackRate = Math.max(0.25, Math.min(3.0, rate));
    if (this.isPlaying) {
      this.pause();
      void this.play(current);
    } else if (this.videoEl) {
      this.videoEl.playbackRate = this.playbackRate;
    }
  }

  setVideoOffset(ms: number): void {
    this.videoOffsetMs = ms;
    if (!this.isPlaying) {
      this.syncVideo(this.pausedSongTimeMs, true);
    }
  }

  getDurationMs(): number {
    return this.durationMs;
  }

  getPlaying(): boolean {
    return this.isPlaying;
  }

  getAudioBuffer(): AudioBuffer | null {
    return this.audioBuffer;
  }

  getTimeMs(): number {
    if (!this.isPlaying) {
      return this.pausedSongTimeMs;
    }
    if (this.useVideoAsMaster && this.videoEl) {
      return this.videoEl.currentTime * 1000 - this.videoOffsetMs;
    }
    if (!this.ctx || this.ctx.state === 'closed') return this.pausedSongTimeMs;
    const elapsedSec = (this.ctx.currentTime - this.startCtxTime) * this.playbackRate;
    return this.startSongTimeMs + elapsedSec * 1000;
  }

  async play(fromMs?: number): Promise<void> {
    if (!this.ctx || this.ctx.state === 'closed') {
      this.ctx = new AudioContext();
    }
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }

    // Stop any previously playing node to prevent double audio!
    this.stopAudioNode();

    const targetMs = fromMs !== undefined ? fromMs : this.pausedSongTimeMs;
    this.startSongTimeMs = targetMs;
    this.pausedSongTimeMs = targetMs;
    this.startCtxTime = this.ctx.currentTime;
    this.isPlaying = true;

    if (this.useVideoAsMaster && this.videoEl) {
      this.videoEl.playbackRate = this.playbackRate;
      const vSec = Math.max(0, (targetMs + this.videoOffsetMs) / 1000);
      this.videoEl.currentTime = vSec;
      await this.videoEl.play().catch(() => {});
      return;
    }

    if (this.audioBuffer) {
      const node = this.ctx.createBufferSource();
      node.buffer = this.audioBuffer;
      node.playbackRate.value = this.playbackRate;
      node.connect(this.ctx.destination);

      if (targetMs >= 0) {
        const offsetSec = targetMs / 1000;
        if (offsetSec < this.audioBuffer.duration) {
          node.start(this.startCtxTime, offsetSec);
        }
      } else {
        const delaySec = Math.abs(targetMs) / 1000 / this.playbackRate;
        node.start(this.startCtxTime + delaySec, 0);
      }
      this.sourceNode = node;
    }

    if (this.videoEl) {
      this.videoEl.muted = true; // Keeps video silent so only Web Audio plays
      this.videoEl.playbackRate = this.playbackRate;
      this.syncVideo(targetMs, true);
      if (targetMs + this.videoOffsetMs >= 0) {
        void this.videoEl.play().catch(() => {});
      }
    }
  }

  pause(): void {
    if (!this.isPlaying) return;
    this.pausedSongTimeMs = this.getTimeMs();
    this.isPlaying = false;
    this.stopAudioNode();
    if (this.videoEl) {
      this.videoEl.pause();
    }
  }

  seek(songTimeMs: number): void {
    const wasPlaying = this.isPlaying;
    this.pause();
    this.pausedSongTimeMs = songTimeMs;
    this.syncVideo(songTimeMs, true);
    if (wasPlaying) {
      void this.play(songTimeMs);
    }
  }

  syncVideo(songTimeMs?: number, force = false): void {
    if (!this.videoEl || this.useVideoAsMaster) return;
    const t = songTimeMs !== undefined ? songTimeMs : this.getTimeMs();
    const expectedSec = (t + this.videoOffsetMs) / 1000;

    if (expectedSec < 0) {
      if (!this.videoEl.paused) this.videoEl.pause();
      if (this.videoEl.currentTime !== 0) this.videoEl.currentTime = 0;
      return;
    }

    if (Number.isFinite(this.videoEl.duration) && expectedSec >= this.videoEl.duration) {
      if (!this.videoEl.paused) this.videoEl.pause();
      return;
    }

    if (this.isPlaying && this.videoEl.paused) {
      this.videoEl.playbackRate = this.playbackRate;
      this.videoEl.currentTime = expectedSec;
      void this.videoEl.play().catch(() => {});
      return;
    }

    const drift = Math.abs(this.videoEl.currentTime - expectedSec);
    if (force || drift > 0.085) {
      this.videoEl.currentTime = expectedSec;
    }
  }

  playHitsound(): void {
    if (!this.ctx || this.ctx.state === 'closed') {
      this.ctx = new AudioContext();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(1100, now);
    osc.frequency.exponentialRampToValueAtTime(320, now + 0.032);
    gain.gain.setValueAtTime(0.18, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.035);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.038);
  }

  private stopAudioNode(): void {
    if (this.sourceNode) {
      try {
        this.sourceNode.stop();
        this.sourceNode.disconnect();
      } catch {}
      this.sourceNode = null;
    }
  }

  dispose(): void {
    this.isPlaying = false;
    this.stopAudioNode();
    this.audioBuffer = null;
    this.durationMs = 0;
    this.pausedSongTimeMs = 0;

    if (this.videoUrl) {
      URL.revokeObjectURL(this.videoUrl);
      this.videoUrl = null;
    }

    if (this.videoEl) {
      try {
        this.videoEl.pause();
        this.videoEl.muted = true;
        this.videoEl.removeAttribute('src');
        this.videoEl.load();
      } catch {}
    }

    if (this.ctx && this.ctx.state !== 'closed') {
      try {
        void this.ctx.close();
      } catch {}
      this.ctx = null;
    }
  }
}
