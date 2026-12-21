import type { Lane } from '../types/fsi';

// Lane rotation angles (radians) for a right-pointing base arrow:
// 0 = Left (PI), 1 = Down (PI/2), 2 = Up (-PI/2), 3 = Right (0)
const LANE_ANGLES: Record<Lane, number> = {
  0: Math.PI,
  1: Math.PI / 2,
  2: -Math.PI / 2,
  3: 0
};

function traceArrowPath(ctx: CanvasRenderingContext2D, r: number): void {
  // Simple, crisp geometric arrow pointing right (+X)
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
  alpha = 1
): void {
  const r = size * 0.44 * (pressed ? 0.92 : 1);
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y);
  ctx.rotate(LANE_ANGLES[lane]);

  traceArrowPath(ctx, r);
  ctx.fillStyle = pressed ? '#ffffff' : 'rgba(0, 0, 0, 0.55)';
  ctx.fill();
  ctx.lineWidth = Math.max(1.5, size * 0.035);
  ctx.strokeStyle = pressed ? '#000000' : '#ffffff';
  ctx.lineJoin = 'miter';
  ctx.stroke();

  if (!pressed) {
    // Thin outer black hairline so receptor stays readable on bright video frames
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
  alpha = 1
): void {
  const r = size * 0.44;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y);
  ctx.rotate(LANE_ANGLES[lane]);

  traceArrowPath(ctx, r);
  ctx.fillStyle = '#ffffff';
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
  alpha = 1
): void {
  const top = Math.min(headY, tailY);
  const height = Math.abs(tailY - headY);
  if (height <= 1) return;

  const width = size * 0.28;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = Math.max(1.5, size * 0.03);
  ctx.fillRect(x - width / 2, top, width, height);
  ctx.strokeRect(x - width / 2, top, width, height);
  ctx.restore();
}
