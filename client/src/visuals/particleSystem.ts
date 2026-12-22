import type { ParticleEffectEvent } from '../types/fsi';

interface ActiveParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  rotation: number;
  vRot: number;
  size: number;
  baseSize: number;
  life: number;
  maxLife: number;
  fadeDuration: number;
  color: string;
  pulseWithBeat: boolean;
}

export class ForegroundParticleSystem {
  private particles: ActiveParticle[] = [];
  private customImage: HTMLImageElement | null = null;
  private customImageUrl: string | null = null;

  async loadCustomImage(blob?: Blob): Promise<void> {
    this.disposeImage();
    if (!blob) return;
    this.customImageUrl = URL.createObjectURL(blob);
    const img = new Image();
    await new Promise<void>((resolve) => {
      img.onload = () => {
        this.customImage = img;
        resolve();
      };
      img.onerror = () => resolve();
      img.src = this.customImageUrl!;
    });
  }

  spawn(evt: ParticleEffectEvent, w: number, h: number): void {
    const count = Math.max(4, Math.min(120, evt.count || 24));
    const baseSize = Math.max(10, Math.min(120, evt.size || 28));
    const speed = Math.max(0.5, Math.min(10, evt.speed || 3));
    const rotSpeed = evt.spinSpeed ?? 2;
    const fadeDuration = Math.max(100, evt.fadeDurationMs || 800);
    const totalLife = Math.max(500, evt.durationMs || 1800);

    for (let i = 0; i < count; i++) {
      let x = 0;
      let y = 0;
      let vx = 0;
      let vy = 0;
      const pulseWithBeat = evt.kind === 'float_bottom';

      if (evt.kind === 'burst_sides') {
        const fromLeft = Math.random() < 0.5;
        x = fromLeft ? -20 : w + 20;
        y = Math.random() * h;
        const angle = fromLeft
          ? (Math.random() - 0.5) * 1.2
          : Math.PI + (Math.random() - 0.5) * 1.2;
        const s = speed * (0.8 + Math.random() * 0.7);
        vx = Math.cos(angle) * s * 4;
        vy = Math.sin(angle) * s * 2.5;
      } else {
        // float_bottom
        x = Math.random() * w;
        y = h + 20 + Math.random() * 40;
        vx = (Math.random() - 0.5) * speed * 1.5;
        vy = -(speed * (1.2 + Math.random() * 1.4));
      }

      this.particles.push({
        x,
        y,
        vx,
        vy,
        rotation: Math.random() * Math.PI * 2,
        vRot: (Math.random() - 0.5) * rotSpeed * 0.08,
        size: baseSize * (0.7 + Math.random() * 0.6),
        baseSize: baseSize * (0.7 + Math.random() * 0.6),
        life: totalLife * (0.8 + Math.random() * 0.4),
        maxLife: totalLife * (0.8 + Math.random() * 0.4),
        fadeDuration,
        color: evt.color || '#ffffff',
        pulseWithBeat
      });
    }
  }

  update(dtMs: number, w: number, h: number, beatPhase: number): void {
    const beatPulse = 1 + Math.max(0, 1 - beatPhase * 3) * 0.22;

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dtMs;
      if (p.life <= 0) {
        this.particles.splice(i, 1);
        continue;
      }

      p.x += p.vx;
      p.y += p.vy;
      p.rotation += p.vRot;

      if (p.pulseWithBeat) {
        p.size = p.baseSize * beatPulse;
      }
    }
  }

  render(ctx: CanvasRenderingContext2D): void {
    if (this.particles.length === 0) return;

    ctx.save();
    for (const p of this.particles) {
      const elapsed = p.maxLife - p.life;
      let alpha = 1;
      if (elapsed < 180) {
        alpha = elapsed / 180;
      } else if (p.life < p.fadeDuration) {
        alpha = Math.max(0, p.life / p.fadeDuration);
      }

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rotation);

      if (this.customImage) {
        ctx.drawImage(
          this.customImage,
          -p.size / 2,
          -p.size / 2,
          p.size,
          p.size
        );
      } else {
        // Geometric diamond/spark particle (crisp flat white/color with thin black outline)
        const r = p.size / 2;
        ctx.beginPath();
        ctx.moveTo(0, -r);
        ctx.lineTo(r * 0.7, 0);
        ctx.lineTo(0, r);
        ctx.lineTo(-r * 0.7, 0);
        ctx.closePath();

        ctx.fillStyle = p.color;
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = '#000000';
        ctx.stroke();
      }

      ctx.restore();
    }
    ctx.restore();
  }

  clear(): void {
    this.particles = [];
  }

  disposeImage(): void {
    if (this.customImageUrl) {
      URL.revokeObjectURL(this.customImageUrl);
      this.customImageUrl = null;
    }
    this.customImage = null;
  }
}
