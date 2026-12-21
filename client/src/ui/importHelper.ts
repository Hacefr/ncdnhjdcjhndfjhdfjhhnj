import { saveSong } from '../storage/db';
import { parsePackageFile } from '../storage/packageIO';
import type { StoredSong } from '../types/fsi';

export interface ImportResult {
  imported: StoredSong[];
  failed: string[];
}

export async function importPackageFiles(files: FileList | File[]): Promise<ImportResult> {
  const imported: StoredSong[] = [];
  const failed: string[] = [];

  for (const file of Array.from(files)) {
    const lower = file.name.toLowerCase();
    if (!lower.endsWith('.fsi') && !lower.endsWith('.fsip')) {
      failed.push(`${file.name} (unsupported extension)`);
      continue;
    }
    try {
      const song = await parsePackageFile(file, file.name);
      await saveSong(song);
      imported.push(song);
    } catch (err) {
      failed.push(
        `${file.name} (${err instanceof Error ? err.message : 'invalid package'})`
      );
    }
  }

  return { imported, failed };
}

export function promptImportDialog(onDone: (res: ImportResult) => void): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.fsi,.fsip';
  input.multiple = true;
  input.addEventListener('change', async () => {
    if (!input.files || input.files.length === 0) return;
    const res = await importPackageFiles(input.files);
    onDone(res);
  });
  input.click();
}
