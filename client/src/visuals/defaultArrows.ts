import type { Lane, NoteColorMode } from '../types/fsi';

const LANE_ANGLES: Record<Lane, number> = {
  0: Math.PI,
  1: Math.PI / 2,
  2: -Math.PI / 2,
  3: 0
};

// Lane Colors option: 0: Purple/Magenta, 1: Cyan, 2: Green, 3: Red
const LANE_PALETTE: Record<Lane, string> = {
  0: '#c242ff',
  1: '#00e5ff',
  2: '#12e566',
  3: '#ff3b56'
};

export function resolveArrowFillColor(
  lane: Lane,
  mode: NoteColorMode = 'single_custom',
  customColor = '#ffea00' // Default Yellow!
): string {
  if (mode === 'monochrome') return '#ffffff';
  if (mode === 'lane_colors') return LANE_PALETTE[lane];
  return customColor || '#ffea00';
}

function traceArrowPath(ctx: CanvasRenderingContext2D, r: number): void {
  ctx.beginPath();
  ctx.moveTo(r, 0);
  ctx.lineTo(r * 0.05, -r * 0.88);
  ctx.lineTo(r * 0.05, -r * 0.36);
  ctx.lineTo(-r * 0.88, -r * 0.36);
  ctx.lineTo(-r * 0.88, r * 0.36);
  ctx.lineTo(r * 0.05, r * 0.36);
  ctx.lineTo(r * 0.05, r * 0.88);
  ctx.closePath();
}

export function drawDefaultReceptor(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  lane: Lane,
  pressed: boolean,
  alpha = 1,
  colorMode: NoteColorMode = 'single_custom',
  customColor = '#ffea00'
): void {
  const r = size * 0.44 * (pressed ? 0.92 : 1);
  const fill = resolveArrowFillColor(lane, colorMode, customColor);

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y);
  ctx.rotate(LANE_ANGLES[lane]);

  traceArrowPath(ctx, r);
  ctx.fillStyle = pressed ? fill : 'rgba(0, 0, 0, 0.55)';
  ctx.fill();
  ctx.lineWidth = Math.max(1.5, size * 0.035);
  ctx.strokeStyle = pressed ? '#000000' : fill;
  ctx.lineJoin = 'miter';
  ctx.stroke();

  if (!pressed) {
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#000000';
    ctx.stroke();
  }

  ctx.restore();
}

export function drawDefaultNote(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  lane: Lane,
  alpha = 1,
  colorMode: NoteColorMode = 'single_custom',
  customColor = '#ffea00',
  isMissedFade = false
): void {
  const r = size * 0.44;
  const fillColor = isMissedFade
    ? '#444444'
    : resolveArrowFillColor(lane, colorMode, customColor);

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y);
  ctx.rotate(LANE_ANGLES[lane]);

  traceArrowPath(ctx, r);
  ctx.fillStyle = fillColor;
  ctx.fill();
  ctx.lineWidth = Math.max(1.5, size * 0.035);
  ctx.strokeStyle = '#000000';
  ctx.lineJoin = 'miter';
  ctx.stroke();

  ctx.restore();
}

export function drawDefaultHold(
  ctx: CanvasRenderingContext2D,
  x: number,
  headY: number,
  tailY: number,
  size: number,
  lane: Lane,
  alpha = 1,
  colorMode: NoteColorMode = 'single_custom',
  customColor = '#ffea00',
  isMissedFade = false
): void {
  const top = Math.min(headY, tailY);
  const height = Math.abs(tailY - headY);
  if (height <= 1) return;

  const width = size * 0.28;
  const fillColor = isMissedFade
    ? '#333333'
    : resolveArrowFillColor(lane, colorMode, customColor);

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = fillColor;
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = Math.max(1.5, size * 0.03);
  ctx.fillRect(x - width / 2, top, width, height);
  ctx.strokeRect(x - width / 2, top, width, height);
  ctx.restore();
}

export function drawNoteHitSplash(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  lane: Lane,
  progress: number, // 0 to 1
  colorMode: NoteColorMode = 'single_custom',
  customColor = '#ffea00'
): void {
  if (progress >= 1) return;
  const alpha = Math.max(0, 1 - progress);
  const expand = size * (0.45 + progress * 0.55);
  const color = resolveArrowFillColor(lane, colorMode, customColor);

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y);

  // 4-point expanding spark ring
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2 + (progress * Math.PI) / 6;
    const px = Math.cos(a) * expand;
    const py = Math.sin(a) * expand;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.stroke();

  // Outward ring particles
  ctx.fillStyle = '#ffffff';
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2 + Math.PI / 4;
    const px = Math.cos(a) * expand * 0.85;
    const py = Math.sin(a) * expand * 0.85;
    ctx.beginPath();
    ctx.arc(px, py, 2.5 * (1 - progress), 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}
