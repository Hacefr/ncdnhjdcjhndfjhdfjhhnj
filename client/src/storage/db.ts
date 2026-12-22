import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { SongScoreRecord, StoredSong } from '../types/fsi';

interface FsiDbSchema extends DBSchema {
  songs: {
    key: string;
    value: StoredSong;
    indexes: { 'by-updated': number };
  };
  scores: {
    key: string;
    value: SongScoreRecord;
  };
}

let dbPromise: Promise<IDBPDatabase<FsiDbSchema>> | null = null;

function getDb(): Promise<IDBPDatabase<FsiDbSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<FsiDbSchema>('fsi-library-v1', 1, {
      upgrade(db) {
        const songStore = db.createObjectStore('songs', { keyPath: 'id' });
        songStore.createIndex('by-updated', 'manifest.updatedAt');
        db.createObjectStore('scores', { keyPath: 'songId' });
      }
    });
  }
  return dbPromise;
}

export async function listSongs(): Promise<StoredSong[]> {
  const db = await getDb();
  const songs = await db.getAll('songs');
  return songs.sort((a, b) => b.manifest.updatedAt - a.manifest.updatedAt);
}

export async function getSong(id: string): Promise<StoredSong | undefined> {
  const db = await getDb();
  return db.get('songs', id);
}

export async function saveSong(song: StoredSong): Promise<void> {
  const db = await getDb();
  await db.put('songs', song);
}

export async function deleteSong(id: string): Promise<void> {
  const db = await getDb();
  await db.delete('songs', id);
}

export async function getScore(songId: string): Promise<SongScoreRecord | undefined> {
  const db = await getDb();
  return db.get('scores', songId);
}

export async function listScores(): Promise<Record<string, SongScoreRecord>> {
  const db = await getDb();
  const all = await db.getAll('scores');
  const map: Record<string, SongScoreRecord> = {};
  for (const rec of all) {
    map[rec.songId] = rec;
  }
  return map;
}

export async function saveScore(record: SongScoreRecord): Promise<void> {
  const db = await getDb();
  const existing = await db.get('scores', record.songId);
  if (existing && existing.chartHash === record.chartHash) {
    const merged: SongScoreRecord = {
      ...existing,
      bestScore: Math.max(existing.bestScore, record.bestScore),
      bestAccuracy: Math.max(existing.bestAccuracy, record.bestAccuracy),
      bestGrade:
        record.bestAccuracy >= existing.bestAccuracy ? record.bestGrade : existing.bestGrade,
      maxCombo: Math.max(existing.maxCombo, record.maxCombo),
      comboBadge: record.comboBadge === 'PFC' ? 'PFC' : existing.comboBadge === 'PFC' ? 'PFC' : record.comboBadge === 'FC' ? 'FC' : existing.comboBadge || 'NONE',
      playCount: existing.playCount + 1,
      updatedAt: Date.now()
    };
    await db.put('scores', merged);
  } else {
    await db.put('scores', record);
  }
}

export async function computeChartHash(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
