import type { Lane, SongAssetBlobs, UserSettings } from '../types/fsi';
import {
  drawDefaultHold,
  drawDefaultNote,
  drawDefaultReceptor
} from './defaultArrows';

export type CharacterPose = 'idle' | 'left' | 'down' | 'up' | 'right' | 'miss';

interface SpriteFrame {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LoadedCharacter {
  img: HTMLImageElement;
  mode: 'sparrow' | 'strip';
  animations: Record<CharacterPose, SpriteFrame[]>;
}

export interface VisualRuntimeConfig {
  allowNoteSkin: boolean;
  allowTrackBar: boolean;
  allowYourCharacter: boolean;
  allowOpponentCharacter: boolean;
}

export interface TrackBarRenderState {
  playerAcc: number;
  opponentAcc?: number; // undefined = singleplayer, number = 1v1 accuracy tug-of-war
  isMultiplayer: boolean;
  beatPhase: number; // 0..1 within current beat
  playerName: string;
  opponentName?: string;
  score: number;
  misses: number;
}

function loadImageFromBlob(blob: Blob): Promise<{ img: HTMLImageElement; url: string }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => resolve({ img, url });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Failed to load image blob'));
    };
    img.src = url;
  });
}

function parseSparrowXml(xmlText: string): Record<CharacterPose, SpriteFrame[]> {
  const anims: Record<CharacterPose, SpriteFrame[]> = {
    idle: [],
    left: [],
    down: [],
    up: [],
    right: [],
    miss: []
  };

  try {
    const doc = new DOMParser().parseFromString(xmlText, 'text/xml');
    const nodes = Array.from(doc.querySelectorAll('SubTexture'));
    for (const node of nodes) {
      const name = (node.getAttribute('name') || '').toLowerCase();
      const frame: SpriteFrame = {
        x: Number(node.getAttribute('x') || 0),
        y: Number(node.getAttribute('y') || 0),
        w: Number(node.getAttribute('width') || 0),
        h: Number(node.getAttribute('height') || 0)
      };
      if (frame.w <= 0 || frame.h <= 0) continue;

      if (name.includes('miss')) {
        anims.miss.push(frame);
      } else if (name.includes('left')) {
        anims.left.push(frame);
      } else if (name.includes('down')) {
        anims.down.push(frame);
      } else if (name.includes('up')) {
        anims.up.push(frame);
      } else if (name.includes('right')) {
        anims.right.push(frame);
      } else if (name.includes('idle') || name.includes('dance')) {
        anims.idle.push(frame);
      }
    }
  } catch {
    // ignore malformed XML
  }

  return anims;
}

function buildStripCharacter(img: HTMLImageElement): LoadedCharacter {
  // Simple horizontal strip: 5 frames [IDLE, LEFT, DOWN, UP, RIGHT] or 6 frames [+ MISS]
  const cols = img.width >= img.height * 5.2 ? 6 : img.width >= img.height * 4.2 ? 5 : 1;
  const fw = Math.floor(img.width / cols);
  const fh = img.height;
  const frameAt = (idx: number): SpriteFrame => ({
    x: Math.min(cols - 1, idx) * fw,
    y: 0,
    w: fw,
    h: fh
  });

  return {
    img,
    mode: 'strip',
    animations: {
      idle: [frameAt(0)],
      left: [frameAt(cols > 1 ? 1 : 0)],
      down: [frameAt(cols > 2 ? 2 : 0)],
      up: [frameAt(cols > 3 ? 3 : 0)],
      right: [frameAt(cols > 4 ? 4 : 0)],
      miss: [frameAt(cols > 5 ? 5 : 0)]
    }
  };
}

export class CustomVisualManager {
  private urls: string[] = [];
  private noteSkinImg: HTMLImageElement | null = null;
  private receptorSkinImg: HTMLImageElement | null = null;
  private trackBarIconImg: HTMLImageElement | null = null;
  private playerCharacter: LoadedCharacter | null = null;

  private pose: CharacterPose = 'idle';
  private poseUntilMs = 0;

  async load(assets: SongAssetBlobs, cfg: VisualRuntimeConfig): Promise<void> {
    this.dispose();

    if (cfg.allowNoteSkin) {
      if (assets.noteSkinAtlas) {
        try {
          const loaded = await loadImageFromBlob(assets.noteSkinAtlas);
          this.urls.push(loaded.url);
          this.noteSkinImg = loaded.img;
        } catch {
          // fallback to default white arrows
        }
      }
      if (assets.receptorSkinAtlas) {
        try {
          const loaded = await loadImageFromBlob(assets.receptorSkinAtlas);
          this.urls.push(loaded.url);
          this.receptorSkinImg = loaded.img;
        } catch {
          // fallback to default receptors
        }
      }
    }

    if (cfg.allowTrackBar && assets.trackBarIcon) {
      try {
        const loaded = await loadImageFromBlob(assets.trackBarIcon);
        this.urls.push(loaded.url);
        this.trackBarIconImg = loaded.img;
      } catch {
        // fallback to default placeholder icon
      }
    }

    if (cfg.allowYourCharacter && assets.characterSheet) {
      try {
        const loaded = await loadImageFromBlob(assets.characterSheet);
        this.urls.push(loaded.url);
        if (assets.characterXml) {
          const anims = parseSparrowXml(assets.characterXml);
          if (anims.idle.length > 0 || anims.left.length > 0) {
            this.playerCharacter = { img: loaded.img, mode: 'sparrow', animations: anims };
          } else {
            this.playerCharacter = buildStripCharacter(loaded.img);
          }
        } else {
          this.playerCharacter = buildStripCharacter(loaded.img);
        }
      } catch {
        // ignore broken character sheet
      }
    }
  }

  triggerPose(pose: CharacterPose, nowMs: number, holdDurationMs = 340): void {
    this.pose = pose;
    this.poseUntilMs = nowMs + holdDurationMs;
  }

  drawReceptor(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    size: number,
    lane: Lane,
    pressed: boolean,
    alpha = 1
  ): void {
    if (!this.receptorSkinImg) {
      drawDefaultReceptor(ctx, x, y, size, lane, pressed, alpha);
      return;
    }

    const img = this.receptorSkinImg;
    const fw = img.width / 4;
    const hasTwoRows = img.height >= fw * 1.6;
    const fh = hasTwoRows ? img.height / 2 : img.height;
    const sy = hasTwoRows && pressed ? fh : 0;
    const scale = pressed && !hasTwoRows ? 0.92 : 1;
    const drawSize = size * scale;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.drawImage(
      img,
      lane * fw,
      sy,
      fw,
      fh,
      x - drawSize / 2,
      y - drawSize / 2,
      drawSize,
      drawSize
    );
    ctx.restore();
  }

  drawNote(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    size: number,
    lane: Lane,
    alpha = 1
  ): void {
    if (!this.noteSkinImg) {
      drawDefaultNote(ctx, x, y, size, lane, alpha);
      return;
    }

    const img = this.noteSkinImg;
    const fw = img.width / 4;
    const fh = img.height;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.drawImage(img, lane * fw, 0, fw, fh, x - size / 2, y - size / 2, size, size);
    ctx.restore();
  }

  drawHold(
    ctx: CanvasRenderingContext2D,
    x: number,
    headY: number,
    tailY: number,
    size: number,
    alpha = 1
  ): void {
    drawDefaultHold(ctx, x, headY, tailY, size, alpha);
  }

  drawCharacter(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    nowMs: number,
    beatPhase: number
  ): void {
    if (!this.playerCharacter) return;
    const activePose: CharacterPose = nowMs <= this.poseUntilMs ? this.pose : 'idle';
    let frames = this.playerCharacter.animations[activePose];
    if (!frames || frames.length === 0) {
      frames = this.playerCharacter.animations.idle;
    }
    if (!frames || frames.length === 0) return;

    const fps = 12;
    const idx = Math.floor((nowMs / 1000) * fps) % frames.length;
    const f = frames[idx];

    const maxH = Math.min(340, h * 0.44);
    const ratio = f.w / Math.max(1, f.h);
    const drawH = maxH;
    const drawW = drawH * ratio;

    // Subtle beat bop on idle
    const bop = activePose === 'idle' ? Math.max(0, 1 - beatPhase * 3) * 6 : 0;
    const x = w - drawW - 28;
    const y = h - drawH - 20 + bop;

    ctx.save();
    ctx.drawImage(this.playerCharacter.img, f.x, f.y, f.w, f.h, x, y, drawW, drawH);
    ctx.restore();
  }

  drawTrackBar(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    settings: UserSettings,
    state: TrackBarRenderState
  ): void {
    const barW = Math.min(520, w - 80);
    const barH = 16;
    const barX = (w - barW) / 2;
    const barY = settings.trackBarPosition === 'top' ? 54 : h - 42;

    // In 1v1: bar balance is driven by accuracy difference (0.5 = tied, >0.5 = player winning)
    // In Solo: bar reflects player's accuracy %
    let playerFraction = Math.max(0, Math.min(1, state.playerAcc / 100));
    if (state.isMultiplayer && state.opponentAcc !== undefined) {
      const diff = state.playerAcc - state.opponentAcc; // e.g. +2.5% pushes bar cleanly
      playerFraction = Math.max(0.05, Math.min(0.95, 0.5 + diff * 0.04));
    }

    // FNF convention: opponent fills from left, player fills from right
    const dividerX = barX + barW * (1 - playerFraction);

    ctx.save();
    ctx.globalAlpha = Math.max(0.2, Math.min(1, settings.trackBarOpacity));

    // Left (opponent / missing) side
    ctx.fillStyle = settings.trackBarOpponentColor || '#555555';
    ctx.fillRect(barX, barY, dividerX - barX, barH);

    // Right (player) side
    ctx.fillStyle = settings.trackBarPlayerColor || '#ffffff';
    ctx.fillRect(dividerX, barY, barX + barW - dividerX, barH);

    // Flat crisp border (zero glow)
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 3;
    ctx.strokeRect(barX, barY, barW, barH);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1;
    ctx.strokeRect(barX - 1, barY - 1, barW + 2, barH + 2);

    // Beat bounce scale for icons
    const bounce = settings.trackBarBeatBounce
      ? 1 + Math.max(0, 1 - state.beatPhase * 4) * 0.14
      : 1;
    const iconSize = 40 * bounce;
    const iconY = barY + barH / 2;

    // Player icon (right side of divider)
    this.drawIcon(
      ctx,
      this.trackBarIconImg,
      dividerX + iconSize * 0.52,
      iconY,
      iconSize,
      playerFraction < 0.25,
      'P1'
    );

    // Opponent placeholder icon in 1v1 (left side of divider)
    if (state.isMultiplayer) {
      this.drawIcon(
        ctx,
        null,
        dividerX - iconSize * 0.52,
        iconY,
        iconSize,
        playerFraction > 0.75,
        'P2'
      );
    }

    if (settings.trackBarShowStats) {
      ctx.font = '700 11px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#000000';
      ctx.fillStyle = '#ffffff';
      const label = state.isMultiplayer
        ? `${state.opponentName || 'OPPONENT'} ${(state.opponentAcc ?? 100).toFixed(2)}%   |   ${state.playerName} ${state.playerAcc.toFixed(2)}%`
        : `SCORE: ${state.score}  |  MISSES: ${state.misses}  |  ACC: ${state.playerAcc.toFixed(2)}%`;
      const textY = settings.trackBarPosition === 'top' ? barY + barH + 8 : barY - 20;
      ctx.strokeText(label, w / 2, textY);
      ctx.fillText(label, w / 2, textY);
    }

    ctx.restore();
  }

  private drawIcon(
    ctx: CanvasRenderingContext2D,
    img: HTMLImageElement | null,
    cx: number,
    cy: number,
    size: number,
    isLosing: boolean,
    fallbackLabel: string
  ): void {
    if (img) {
      const isTwoFrame = img.width >= img.height * 1.6;
      const fw = isTwoFrame ? img.width / 2 : img.width;
      const sx = isTwoFrame && isLosing ? fw : 0;
      ctx.drawImage(img, sx, 0, fw, img.height, cx - size / 2, cy - size / 2, size, size);
      return;
    }

    // Minimal geometric placeholder icon (pure white/black flat square)
    const half = size * 0.42;
    ctx.fillStyle = isLosing ? '#222222' : '#ffffff';
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 2;
    ctx.fillRect(cx - half, cy - half, half * 2, half * 2);
    ctx.strokeRect(cx - half, cy - half, half * 2, half * 2);

    ctx.fillStyle = isLosing ? '#ffffff' : '#000000';
    ctx.font = '800 11px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(fallbackLabel, cx, cy);
  }

  dispose(): void {
    while (this.urls.length > 0) {
      const u = this.urls.pop();
      if (u) URL.revokeObjectURL(u);
    }
    this.noteSkinImg = null;
    this.receptorSkinImg = null;
    this.trackBarIconImg = null;
    this.playerCharacter = null;
  }
}
