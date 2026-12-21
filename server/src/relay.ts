import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface TempPackageEntry {
  roomCode: string;
  filePath: string;
  sizeBytes: number;
  chartHash: string;
  uploadedAt: number;
}

const RELAY_DIR = path.join(os.tmpdir(), 'fsi-ephemeral-relay');
const MAX_UPLOAD_BYTES = 150 * 1024 * 1024; // 150 MB cap
const TTL_MS = 5 * 60 * 1000; // 5 min safety cleanup

fs.mkdirSync(RELAY_DIR, { recursive: true });

const packages = new Map<string, TempPackageEntry>();

export function getMaxUploadBytes(): number {
  return MAX_UPLOAD_BYTES;
}

export function getTempPackage(roomCode: string): TempPackageEntry | undefined {
  return packages.get(roomCode.toUpperCase());
}

export function getTempFilePath(roomCode: string): string {
  const safe = roomCode.replace(/[^A-Z0-9]/gi, '').toUpperCase();
  return path.join(RELAY_DIR, `${safe}-${Date.now()}.fsip`);
}

export async function registerTempPackage(entry: TempPackageEntry): Promise<void> {
  const code = entry.roomCode.toUpperCase();
  const prev = packages.get(code);
  if (prev && prev.filePath !== entry.filePath) {
    await deleteTempFile(prev.filePath);
  }
  packages.set(code, entry);
}

export async function deleteTempPackage(roomCode: string): Promise<void> {
  const code = roomCode.toUpperCase();
  const entry = packages.get(code);
  if (!entry) return;
  packages.delete(code);
  await deleteTempFile(entry.filePath);
}

async function deleteTempFile(filePath: string): Promise<void> {
  try {
    await fs.promises.unlink(filePath);
  } catch {
    // already deleted
  }
}

// Sweep any orphaned temporary files periodically
setInterval(() => {
  const now = Date.now();
  for (const [code, entry] of packages.entries()) {
    if (now - entry.uploadedAt > TTL_MS) {
      void deleteTempPackage(code);
    }
  }
}, 60_000).unref();
