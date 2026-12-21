import { FFmpeg } from '@ffmpeg/ffmpeg';
import { fetchFile, toBlobURL } from '@ffmpeg/util';
import type { ChartData, ChartEvent, ChartNote } from '../types/fsi';

let ffmpegInstance: FFmpeg | null = null;
let ffmpegLoaded = false;

async function ensureFFmpeg(onProgress?: (msg: string) => void): Promise<FFmpeg> {
  if (ffmpegInstance && ffmpegLoaded) return ffmpegInstance;

  onProgress?.('LOADING FFMPEG.WASM CORE...');
  const ffmpeg = new FFmpeg();
  const baseURL = 'https://unpkg.com/@ffmpeg/core@0.12.6/dist/esm';

  await ffmpeg.load({
    coreURL: await toBlobURL(`${baseURL}/ffmpeg-core.js`, 'text/javascript'),
    wasmURL: await toBlobURL(`${baseURL}/ffmpeg-core.wasm`, 'application/wasm')
  });

  ffmpegInstance = ffmpeg;
  ffmpegLoaded = true;
  return ffmpeg;
}

function guessExtension(blob: Blob, fallback: string): string {
  const t = (blob.type || '').toLowerCase();
  if (t.includes('mp4')) return 'mp4';
  if (t.includes('webm')) return 'webm';
  if (t.includes('mpeg') || t.includes('mp3')) return 'mp3';
  if (t.includes('ogg')) return 'ogg';
  if (t.includes('wav')) return 'wav';
  if (t.includes('aac') || t.includes('m4a')) return 'm4a';
  return fallback;
}

export async function hardTrimMediaBlob(
  blob: Blob,
  kind: 'audio' | 'video',
  startMs: number,
  endMs: number | null,
  onProgress?: (msg: string) => void
): Promise<Blob> {
  const ffmpeg = await ensureFFmpeg(onProgress);
  const ext = guessExtension(blob, kind === 'video' ? 'mp4' : 'mp3');
  const inName = `input_${kind}.${ext}`;
  const outName = `output_${kind}.${ext}`;

  const startSec = Math.max(0, startMs / 1000).toFixed(3);
  const durSec =
    endMs !== null && endMs > startMs ? ((endMs - startMs) / 1000).toFixed(3) : null;

  onProgress?.(`TRIMMING ${kind.toUpperCase()} (${startSec}s)...`);
  await ffmpeg.writeFile(inName, await fetchFile(blob));

  const copyArgs = ['-ss', startSec, '-i', inName];
  if (durSec) copyArgs.push('-t', durSec);
  copyArgs.push('-c', 'copy', '-avoid_negative_ts', 'make_zero', outName);

  let exitCode = await ffmpeg.exec(copyArgs);
  if (exitCode !== 0) {
    // Fallback to re-encode if stream copy fails on container/keyframe boundaries
    onProgress?.(`RE-ENCODING ${kind.toUpperCase()} FOR EXACT CUT...`);
    const reencodeArgs = ['-ss', startSec, '-i', inName];
    if (durSec) reencodeArgs.push('-t', durSec);
    if (kind === 'video') {
      reencodeArgs.push('-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', outName);
    } else {
      reencodeArgs.push('-c:a', 'libmp3lame', '-b:a', '192k', outName);
    }
    exitCode = await ffmpeg.exec(reencodeArgs);
  }

  if (exitCode !== 0) {
    await ffmpeg.deleteFile(inName).catch(() => {});
    throw new Error(`FFmpeg failed to trim ${kind} (code ${exitCode})`);
  }

  const outData = await ffmpeg.readFile(outName);
  await ffmpeg.deleteFile(inName).catch(() => {});
  await ffmpeg.deleteFile(outName).catch(() => {});

  const rawBytes =
    typeof outData === 'string'
      ? new TextEncoder().encode(outData)
      : new Uint8Array(outData);

  return new Blob([rawBytes], {
    type: blob.type || (kind === 'video' ? 'video/mp4' : 'audio/mpeg')
  });
}

/**
 * Shifts chart notes and events so startMs becomes 0ms, preserving any BPM change active at startMs.
 */
export function shiftChartForTrim(
  chart: ChartData,
  startMs: number,
  endMs: number | null
): ChartData {
  let activeBpm = chart.bpm;
  const sortedEvents = [...chart.events].sort((a, b) => a.timeMs - b.timeMs);

  const shiftedEvents: ChartEvent[] = [];
  for (const ev of sortedEvents) {
    if (ev.timeMs <= startMs) {
      if (ev.type === 'bpm_change') {
        activeBpm = ev.bpm;
      }
      continue;
    }
    if (endMs !== null && ev.timeMs > endMs) continue;
    shiftedEvents.push({
      ...ev,
      timeMs: Math.max(0, Math.round((ev.timeMs - startMs) * 100) / 100)
    });
  }

  const shiftedNotes: ChartNote[] = [];
  for (const n of chart.notes) {
    if (n.timeMs < startMs - 10) continue;
    if (endMs !== null && n.timeMs > endMs) continue;
    let holdMs = n.holdMs;
    if (endMs !== null && n.timeMs + holdMs > endMs) {
      holdMs = Math.max(0, endMs - n.timeMs);
    }
    shiftedNotes.push({
      ...n,
      timeMs: Math.max(0, Math.round((n.timeMs - startMs) * 100) / 100),
      holdMs: Math.round(holdMs * 10) / 10
    });
  }

  shiftedNotes.sort((a, b) => a.timeMs - b.timeMs || a.lane - b.lane);

  return {
    bpm: activeBpm,
    offsetMs: Math.round((chart.offsetMs - startMs) * 10) / 10,
    notes: shiftedNotes,
    events: shiftedEvents
  };
}
