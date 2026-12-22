import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface LeaderboardEntry {
  userId: string;
  username: string;
  score: number;
  accuracy: number;
  grade: string;
  comboBadge: string;
  maxCombo: number;
  updatedAt: number;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '../../data');
const LEADERBOARD_FILE = path.join(DATA_DIR, 'leaderboards.json');

// map: trackChartHash -> array of sorted entries
let boards: Record<string, LeaderboardEntry[]> = {};

function loadBoards(): void {
  try {
    if (fs.existsSync(LEADERBOARD_FILE)) {
      boards = JSON.parse(fs.readFileSync(LEADERBOARD_FILE, 'utf8'));
    } else {
      boards = {};
      saveBoards();
    }
  } catch {
    boards = {};
  }
}

function saveBoards(): void {
  try {
    fs.writeFileSync(LEADERBOARD_FILE, JSON.stringify(boards, null, 2), 'utf8');
  } catch (err) {
    console.error('[LEADERBOARD] Failed to save leaderboards:', err);
  }
}

loadBoards();

export function getTopEntries(chartHash: string, limit = 10): LeaderboardEntry[] {
  const list = boards[chartHash] || [];
  return list.slice(0, limit);
}

export function recordScore(
  chartHash: string,
  user: { id: string; username: string },
  submission: {
    score: number;
    accuracy: number;
    grade: string;
    comboBadge: string;
    maxCombo: number;
  }
): { rank: number; isNewBest: boolean } {
  if (!boards[chartHash]) {
    boards[chartHash] = [];
  }

  const list = boards[chartHash];
  const existingIdx = list.findIndex((e) => e.userId === user.id);

  let isNewBest = false;
  const newEntry: LeaderboardEntry = {
    userId: user.id,
    username: user.username,
    score: submission.score,
    accuracy: Math.round(submission.accuracy * 100) / 100,
    grade: submission.grade,
    comboBadge: submission.comboBadge || 'NONE',
    maxCombo: submission.maxCombo,
    updatedAt: Date.now()
  };

  if (existingIdx !== -1) {
    const prev = list[existingIdx];
    if (submission.accuracy > prev.accuracy || (submission.accuracy === prev.accuracy && submission.score > prev.score)) {
      list[existingIdx] = newEntry;
      isNewBest = true;
    }
  } else {
    list.push(newEntry);
    isNewBest = true;
  }

  // Rank by Accuracy first, then Score, then newest
  list.sort((a, b) => {
    if (b.accuracy !== a.accuracy) return b.accuracy - a.accuracy;
    return b.score - a.score;
  });

  saveBoards();

  const rank = list.findIndex((e) => e.userId === user.id) + 1;
  return { rank, isNewBest };
}

export function clearBoardForHash(chartHash: string): void {
  if (boards[chartHash]) {
    delete boards[chartHash];
    saveBoards();
  }
}
