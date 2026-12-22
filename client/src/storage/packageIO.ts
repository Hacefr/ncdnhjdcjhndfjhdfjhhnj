import JSZip from 'jszip';
import { hardTrimMediaBlob, shiftChartForTrim } from '../audio/mediaTrimmer';
import type {
  ChartData,
  EditorState,
  SongAssetBlobs,
  SongManifest,
  StoredSong
} from '../types/fsi';
import { generateId } from '../ui/utils';
import { computeChartHash } from './db';
import { validateYouTubeUrl } from './youtube';

export type ExportTrimMode = 'full' | 'soft_trim' | 'hard_trim';

export interface ExportPackageOptions {
  format: 'fsi' | 'fsip';
  trimMode: ExportTrimMode;
  onProgress?: (status: string) => void;
}

interface AssetIndex {
  audioFile?: string;
  videoFile?: string;
  cardIcon?: string;
  portrait?: string;
  noteSkinAtlas?: string;
  receptorSkinAtlas?: string;
  trackBarIcon?: string;
  characterSheet?: string;
  characterXml?: string;
  particleImage?: string;
  videoOffsetMs?: number;
}

function extFromBlob(blob: Blob, fallback: string): string {
  const mime = (blob.type || '').toLowerCase();
  if (mime.includes('png')) return 'png';
  if (mime.includes('jpeg') || mime.includes('jpg')) return 'jpg';
  if (mime.includes('webp')) return 'webp';
  if (mime.includes('gif')) return 'gif';
  if (mime.includes('mp4')) return 'mp4';
  if (mime.includes('webm')) return 'webm';
  if (mime.includes('mpeg') || mime.includes('mp3')) return 'mp3';
  if (mime.includes('ogg')) return 'ogg';
  if (mime.includes('wav')) return 'wav';
  return fallback;
}

export async function buildPackageBlob(
  source: StoredSong,
  opts: ExportPackageOptions
): Promise<{ blob: Blob; filename: string; manifest: SongManifest }> {
  const zip = new JSZip();
  const ed = source.editor;
  const startPosMs = ed?.startPosMs ?? source.manifest.trimStartMs ?? 0;
  const endPosMs = ed?.endPosMs ?? source.manifest.trimEndMs ?? null;

  let exportChart: ChartData = {
    bpm: source.chart.bpm,
    offsetMs: source.chart.offsetMs,
    notes: source.chart.notes.map((n) => ({ ...n })),
    events: source.chart.events.map((e) => ({ ...e }))
  };

  let audioBlob = source.audioBlob;
  let videoBlob = source.videoBlob;
  let trimStartMs = 0;
  let trimEndMs: number | null = null;
  let durationMs = source.manifest.durationMs;

  if (opts.trimMode === 'soft_trim') {
    trimStartMs = startPosMs;
    trimEndMs = endPosMs;
  } else if (opts.trimMode === 'hard_trim' && (startPosMs > 0 || endPosMs !== null)) {
    const targetEnd = endPosMs ?? durationMs;
    if (audioBlob) {
      audioBlob = await hardTrimMediaBlob(
        audioBlob,
        'audio',
        startPosMs,
        endPosMs,
        opts.onProgress
      );
    }
    if (videoBlob) {
      videoBlob = await hardTrimMediaBlob(
        videoBlob,
        'video',
        startPosMs,
        endPosMs,
        opts.onProgress
      );
    }
    exportChart = shiftChartForTrim(exportChart, startPosMs, endPosMs);
    durationMs = Math.max(1000, Math.round(targetEnd - startPosMs));
    trimStartMs = 0;
    trimEndMs = null;
  }

  opts.onProgress?.(`PACKING .${opts.format.toUpperCase()} PACKAGE...`);

  const chartHash = await computeChartHash(
    JSON.stringify({
      bpm: exportChart.bpm,
      offsetMs: exportChart.offsetMs,
      notes: exportChart.notes,
      events: exportChart.events
    })
  );

  const safeYoutube = validateYouTubeUrl(source.manifest.youtubeUrl) ?? '';

  const manifest: SongManifest = {
    ...source.manifest,
    format: opts.format,
    youtubeUrl: safeYoutube,
    trimStartMs,
    trimEndMs,
    durationMs,
    chartHash,
    customVisuals: {
      hasPortrait: Boolean(source.assets.portrait),
      hasCardIcon: Boolean(source.assets.cardIcon),
      hasNoteSkin: Boolean(source.assets.noteSkinAtlas || source.assets.receptorSkinAtlas),
      hasTrackBar: Boolean(source.assets.trackBarIcon),
      hasCharacter: Boolean(source.assets.characterSheet),
      hasFlashes: exportChart.events.some((e) => e.type === 'screen_flash'),
      hasParticles: exportChart.events.some((e) => e.type === 'particle_effect'),
      hasCustomParticleImage: Boolean(source.assets.particleImage)
    },
    updatedAt: Date.now()
  };

  const assetIndex: AssetIndex = {
    videoOffsetMs: ed?.videoOffsetMs ?? 0
  };

  if (audioBlob) {
    const ext = extFromBlob(audioBlob, 'mp3');
    assetIndex.audioFile = `media/audio.${ext}`;
    zip.file(assetIndex.audioFile, audioBlob);
  }
  if (videoBlob) {
    const ext = extFromBlob(videoBlob, 'mp4');
    assetIndex.videoFile = `media/video.${ext}`;
    zip.file(assetIndex.videoFile, videoBlob);
  }

  const packAsset = (key: keyof AssetIndex, blob: Blob | undefined, baseName: string, fallbackExt: string) => {
    if (!blob) return;
    const path = `assets/${baseName}.${extFromBlob(blob, fallbackExt)}`;
    (assetIndex as Record<string, unknown>)[key] = path;
    zip.file(path, blob);
  };

  packAsset('cardIcon', source.assets.cardIcon, 'card_icon', 'png');
  packAsset('portrait', source.assets.portrait, 'portrait', 'png');
  packAsset('noteSkinAtlas', source.assets.noteSkinAtlas, 'note_skin', 'png');
  packAsset('receptorSkinAtlas', source.assets.receptorSkinAtlas, 'receptor_skin', 'png');
  packAsset('trackBarIcon', source.assets.trackBarIcon, 'trackbar_icon', 'png');
  packAsset('characterSheet', source.assets.characterSheet, 'character', 'png');
  packAsset('particleImage', source.assets.particleImage, 'particle', 'png');

  if (source.assets.characterXml) {
    assetIndex.characterXml = 'assets/character.xml';
    zip.file(assetIndex.characterXml, source.assets.characterXml);
  }

  zip.file('manifest.json', JSON.stringify(manifest, null, 2));
  zip.file('chart.json', JSON.stringify(exportChart));
  zip.file('assets.json', JSON.stringify(assetIndex, null, 2));

  if (opts.format === 'fsi' && ed) {
    const savedEd: EditorState =
      opts.trimMode === 'hard_trim'
        ? { ...ed, startPosMs: 0, endPosMs: null }
        : { ...ed };
    zip.file('editor.json', JSON.stringify(savedEd, null, 2));
  }

  const blob = await zip.generateAsync({
    type: 'blob',
    compression: 'STORE' // Avoid re-compressing MP3/MP4 for fast export
  });

  const safeSlug =
    manifest.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'fsi-track';

  return {
    blob,
    filename: `${safeSlug}.${opts.format}`,
    manifest
  };
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export async function parsePackageFile(fileOrBlob: Blob, fileNameHint = ''): Promise<StoredSong> {
  const zip = await JSZip.loadAsync(fileOrBlob);

  const manifestFile = zip.file('manifest.json');
  const chartFile = zip.file('chart.json');
  if (!manifestFile || !chartFile) {
    throw new Error('Invalid FSI package: missing manifest.json or chart.json');
  }

  const rawManifest = JSON.parse(await manifestFile.async('string')) as SongManifest;
  const chart = JSON.parse(await chartFile.async('string')) as ChartData;

  let assetIndex: AssetIndex = {};
  const assetsMetaFile = zip.file('assets.json');
  if (assetsMetaFile) {
    assetIndex = JSON.parse(await assetsMetaFile.async('string')) as AssetIndex;
  }

  let editor: EditorState | undefined;
  const editorFile = zip.file('editor.json');
  if (editorFile) {
    editor = JSON.parse(await editorFile.async('string')) as EditorState;
  } else if (assetIndex.videoOffsetMs) {
    editor = {
      startPosMs: rawManifest.trimStartMs ?? 0,
      endPosMs: rawManifest.trimEndMs ?? null,
      nudgeStep: 1,
      snapDivision: 16,
      zoom: 1,
      videoOffsetMs: assetIndex.videoOffsetMs
    };
  }

  const readBlob = async (path: string | undefined, mimeFallback: string): Promise<Blob | undefined> => {
    if (!path) return undefined;
    const entry = zip.file(path);
    if (!entry) return undefined;
    const raw = await entry.async('blob');
    return raw.type ? raw : new Blob([raw], { type: mimeFallback });
  };

  const audioBlob = await readBlob(assetIndex.audioFile, 'audio/mpeg');
  const videoBlob = await readBlob(assetIndex.videoFile, 'video/mp4');

  const assets: SongAssetBlobs = {
    cardIcon: await readBlob(assetIndex.cardIcon, 'image/png'),
    portrait: await readBlob(assetIndex.portrait, 'image/png'),
    noteSkinAtlas: await readBlob(assetIndex.noteSkinAtlas, 'image/png'),
    receptorSkinAtlas: await readBlob(assetIndex.receptorSkinAtlas, 'image/png'),
    trackBarIcon: await readBlob(assetIndex.trackBarIcon, 'image/png'),
    characterSheet: await readBlob(assetIndex.characterSheet, 'image/png'),
    particleImage: await readBlob(assetIndex.particleImage, 'image/png'),
    characterXml: assetIndex.characterXml
      ? await zip.file(assetIndex.characterXml)?.async('string')
      : undefined
  };

  const formatFromName = fileNameHint.toLowerCase().endsWith('.fsip')
    ? 'fsip'
    : fileNameHint.toLowerCase().endsWith('.fsi')
      ? 'fsi'
      : rawManifest.format || 'fsip';

  // Always re-validate YouTube URL & chartHash on import for safety
  const safeYoutube = validateYouTubeUrl(rawManifest.youtubeUrl || '') ?? '';
  const verifiedHash = await computeChartHash(
    JSON.stringify({
      bpm: chart.bpm,
      offsetMs: chart.offsetMs,
      notes: chart.notes,
      events: chart.events
    })
  );

  const id = generateId();
  const manifest: SongManifest = {
    ...rawManifest,
    id,
    format: formatFromName,
    youtubeUrl: safeYoutube,
    chartHash: verifiedHash,
    customVisuals: {
      hasPortrait: Boolean(assets.portrait),
      hasCardIcon: Boolean(assets.cardIcon),
      hasNoteSkin: Boolean(assets.noteSkinAtlas || assets.receptorSkinAtlas),
      hasTrackBar: Boolean(assets.trackBarIcon),
      hasCharacter: Boolean(assets.characterSheet),
      hasFlashes: chart.events.some((e) => e.type === 'screen_flash'),
      hasParticles: chart.events.some((e) => e.type === 'particle_effect'),
      hasCustomParticleImage: Boolean(assets.particleImage)
    },
    updatedAt: Date.now()
  };

  return {
    id,
    manifest,
    chart,
    editor,
    audioBlob,
    videoBlob,
    assets
  };
}
