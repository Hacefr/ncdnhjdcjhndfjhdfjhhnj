import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface CommunityTrackRecord {
  id: string;
  title: string;
  artist: string;
  charter: string;
  difficulty: string;
  bpm: number;
  noteCount: number;
  durationMs: number;
  chartHash: string;
  youtubeUrl: string;
  isOriginalSong: boolean;
  ownerId?: string;
  ownerName?: string;
  version: number;
  verified: boolean;
  featured: boolean;
  downloads: number;
  plays: number;
  fileSizeBytes: number;
  storagePath: string; // local persistent path or github asset url
  customVisuals: {
    hasPortrait: boolean;
    hasCardIcon: boolean;
    hasNoteSkin: boolean;
    hasTrackBar: boolean;
    hasCharacter: boolean;
    hasFlashes: boolean;
    hasParticles: boolean;
  };
  portraitDataUrl?: string;
  cardIconDataUrl?: string;
  previewAudioBase64?: string; // 15-second lightweight audio preview
  createdAt: number;
  updatedAt: number;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '../../data');
const COMMUNITY_DIR = path.join(DATA_DIR, 'community-packages');
const CATALOG_FILE = path.join(DATA_DIR, 'community-catalog.json');

fs.mkdirSync(COMMUNITY_DIR, { recursive: true });

let catalog: CommunityTrackRecord[] = [];

function loadCatalog(): void {
  try {
    if (fs.existsSync(CATALOG_FILE)) {
      const raw = fs.readFileSync(CATALOG_FILE, 'utf8');
      catalog = JSON.parse(raw) as CommunityTrackRecord[];
    } else {
      catalog = [];
      saveCatalog();
    }
  } catch {
    catalog = [];
  }
}

function saveCatalog(): void {
  try {
    fs.writeFileSync(CATALOG_FILE, JSON.stringify(catalog, null, 2), 'utf8');
  } catch (err) {
    console.error('[COMMUNITY] Failed to save catalog:', err);
  }
}

loadCatalog();

export function listCommunityTracks(filter?: {
  query?: string;
  verifiedOnly?: boolean;
  originalsOnly?: boolean;
}): CommunityTrackRecord[] {
  let list = [...catalog];
  if (filter?.verifiedOnly) {
    list = list.filter((t) => t.verified);
  }
  if (filter?.originalsOnly) {
    list = list.filter((t) => t.isOriginalSong);
  }
  if (filter?.query && filter.query.trim()) {
    const q = filter.query.toLowerCase().trim();
    list = list.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q) ||
        t.charter.toLowerCase().includes(q)
    );
  }
  // Featured first, then Verified, then newest
  return list.sort((a, b) => {
    if (a.featured !== b.featured) return a.featured ? -1 : 1;
    if (a.verified !== b.verified) return a.verified ? -1 : 1;
    return b.createdAt - a.createdAt;
  });
}

export function getCommunityTrack(id: string): CommunityTrackRecord | undefined {
  return catalog.find((t) => t.id === id);
}

export function getTrackFilePath(id: string): string | null {
  const t = getCommunityTrack(id);
  if (!t) return null;
  const p = path.join(COMMUNITY_DIR, `${id}.fsip`);
  return fs.existsSync(p) ? p : null;
}

export function getUploadTargetFilePath(id: string): string {
  return path.join(COMMUNITY_DIR, `${id}.fsip`);
}

export function recordTrackDownload(id: string): void {
  const t = getCommunityTrack(id);
  if (t) {
    t.downloads = (t.downloads || 0) + 1;
    saveCatalog();
  }
}

export function publishTrack(record: CommunityTrackRecord): void {
  // Match by Title + Charter OR matching chartHash to support v2/v3 updates
  const existingIdx = catalog.findIndex(
    (t) => t.id === record.id || (t.title.toLowerCase() === record.title.toLowerCase() && t.charter.toLowerCase() === record.charter.toLowerCase())
  );

  if (existingIdx !== -1) {
    const prev = catalog[existingIdx];
    // Block unauthorized overwrite if owned by someone else
    if (prev.ownerId && record.ownerId && prev.ownerId !== record.ownerId) {
      throw new Error("This track is owned by another creator");
    }

    const nextVer = (prev.version || 1) + 1;
    catalog[existingIdx] = {
      ...record,
      id: prev.id,
      version: nextVer,
      ownerId: prev.ownerId || record.ownerId,
      ownerName: prev.ownerName || record.ownerName,
      verified: prev.verified,
      featured: prev.featured,
      downloads: prev.downloads,
      plays: prev.plays,
      createdAt: prev.createdAt,
      updatedAt: Date.now()
    };
  } else {
    catalog.unshift({
      ...record,
      version: 1
    });
  }
  saveCatalog();
}

/**
 * Verification Rule:
 * MUST have either a valid YouTube link OR be marked as an original song!
 */
export function setTrackVerification(id: string, verified: boolean): { success: boolean; error?: string } {
  const t = getCommunityTrack(id);
  if (!t) return { success: false, error: 'Track not found' };

  if (verified) {
    const hasYt = Boolean(t.youtubeUrl && t.youtubeUrl.trim());
    const isOrig = Boolean(t.isOriginalSong);
    if (!hasYt && !isOrig) {
      return {
        success: false,
        error: 'Cannot verify: track must have a YouTube link or be marked as an original song'
      };
    }
  }

  t.verified = verified;
  t.updatedAt = Date.now();
  saveCatalog();
  return { success: true };
}

export function setTrackFeatured(id: string, featured: boolean): boolean {
  const t = getCommunityTrack(id);
  if (!t) return false;
  t.featured = featured;
  t.updatedAt = Date.now();
  saveCatalog();
  return true;
}

export function deleteCommunityTrack(id: string): boolean {
  const idx = catalog.findIndex((t) => t.id === id);
  if (idx === -1) return false;
  catalog.splice(idx, 1);
  saveCatalog();
  const filePath = path.join(COMMUNITY_DIR, `${id}.fsip`);
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {}
  return true;
}
