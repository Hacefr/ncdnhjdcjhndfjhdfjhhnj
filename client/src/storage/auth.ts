const TOKEN_KEY = 'fsi_auth_token_v1';
const USER_KEY = 'fsi_auth_user_v1';

export interface AuthUser {
  id: string;
  username: string;
}

export function getSavedToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function getSavedUser(): AuthUser | null {
  try {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveAuthSession(token: string, user: AuthUser): void {
  try {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(USER_KEY, JSON.stringify(user));
  } catch {}
}

export function clearAuthSession(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
  } catch {}
}

export async function submitGlobalScore(
  chartHash: string,
  scoreData: {
    score: number;
    accuracy: number;
    grade: string;
    comboBadge: string;
    maxCombo: number;
  }
): Promise<{ rank?: number; isNewBest?: boolean; error?: string }> {
  const token = getSavedToken();
  if (!token) return { error: 'Not logged in' };

  try {
    const res = await fetch(`/api/leaderboards/${encodeURIComponent(chartHash)}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify(scoreData)
    });
    const data = await res.json();
    if (!res.ok) return { error: data.error || 'Submission failed' };
    return { rank: data.rank, isNewBest: data.isNewBest };
  } catch {
    return { error: 'Network error submitting score' };
  }
}
