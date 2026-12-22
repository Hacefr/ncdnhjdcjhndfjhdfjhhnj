import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface UserAccount {
  id: string;
  username: string;
  passwordHash: string;
  salt: string;
  createdAt: number;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '../../data');
const USERS_FILE = path.join(DATA_DIR, 'users.json');

fs.mkdirSync(DATA_DIR, { recursive: true });

let users: UserAccount[] = [];
// active sessions: token -> userId
const sessions = new Map<string, string>();

function loadUsers(): void {
  try {
    if (fs.existsSync(USERS_FILE)) {
      users = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
    } else {
      users = [];
      saveUsers();
    }
  } catch {
    users = [];
  }
}

function saveUsers(): void {
  try {
    fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2), 'utf8');
  } catch (err) {
    console.error('[AUTH] Failed to save users:', err);
  }
}

loadUsers();

function hashPassword(password: string, salt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey.toString('hex'));
    });
  });
}

export async function registerUser(username: string, password: string): Promise<{ token: string; user: { id: string; username: string } }> {
  const cleanUser = username.trim();
  if (cleanUser.length < 3 || cleanUser.length > 20) {
    throw new Error('Username must be 3-20 characters');
  }
  if (!/^[a-zA-Z0-9_-]+$/.test(cleanUser)) {
    throw new Error('Username can only contain letters, numbers, underscores, and dashes');
  }
  if (password.length < 5) {
    throw new Error('Password must be at least 5 characters');
  }

  const existing = users.find((u) => u.username.toLowerCase() === cleanUser.toLowerCase());
  if (existing) {
    throw new Error('Username is already taken');
  }

  const salt = crypto.randomBytes(16).toString('hex');
  const passwordHash = await hashPassword(password, salt);

  const newUser: UserAccount = {
    id: `usr_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
    username: cleanUser,
    passwordHash,
    salt,
    createdAt: Date.now()
  };

  users.push(newUser);
  saveUsers();

  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, newUser.id);

  return { token, user: { id: newUser.id, username: newUser.username } };
}

export async function loginUser(username: string, password: string): Promise<{ token: string; user: { id: string; username: string } }> {
  const cleanUser = username.trim().toLowerCase();
  const user = users.find((u) => u.username.toLowerCase() === cleanUser);
  if (!user) {
    throw new Error('Invalid username or password');
  }

  const attemptHash = await hashPassword(password, user.salt);
  if (attemptHash !== user.passwordHash) {
    throw new Error('Invalid username or password');
  }

  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, user.id);

  return { token, user: { id: user.id, username: user.username } };
}

export function getUserFromToken(token: string | undefined): { id: string; username: string } | null {
  if (!token) return null;
  const userId = sessions.get(token);
  if (!userId) return null;
  const user = users.find((u) => u.id === userId);
  return user ? { id: user.id, username: user.username } : null;
}

export function logoutToken(token: string | undefined): void {
  if (token) sessions.delete(token);
}
