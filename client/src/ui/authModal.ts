import { clearAuthSession, getSavedUser, saveAuthSession, type AuthUser } from '../storage/auth';
import { escapeHtml } from './utils';

export function openAuthModal(onAuthChange: (user: AuthUser | null) => void): void {
  const existing = document.getElementById('fsi-auth-modal');
  if (existing) existing.remove();

  const currentUser = getSavedUser();
  let mode: 'login' | 'register' = 'login';
  let busy = false;
  let errorMsg = '';
  let successMsg = '';

  const overlay = document.createElement('div');
  overlay.id = 'fsi-auth-modal';
  overlay.className = 'play-overlay';

  function render() {
    if (currentUser) {
      overlay.innerHTML = `
        <div class="play-modal" style="width:420px">
          <h2>Account Details</h2>
          <div class="mono" style="font-size:13px;line-height:1.6">
            LOGGED IN AS: <strong style="color:#ffffff">${escapeHtml(currentUser.username)}</strong>
          </div>
          <p style="font-size:12px;color:var(--text-dim);line-height:1.5">
            Your account binds your published charts so you can update them (v2/v3) and saves your High Scores on Verified tracks.
          </p>
          <div class="modal-actions">
            <button class="danger" id="btn-auth-logout">Log Out</button>
            <button id="btn-auth-close">Close</button>
          </div>
        </div>
      `;
      overlay.querySelector('#btn-auth-close')?.addEventListener('click', () => overlay.remove());
      overlay.querySelector('#btn-auth-logout')?.addEventListener('click', () => {
        clearAuthSession();
        overlay.remove();
        onAuthChange(null);
      });
      return;
    }

    overlay.innerHTML = `
      <div class="play-modal" style="width:440px">
        <h2>${mode === 'login' ? 'Sign In' : 'Create Account'}</h2>
        <p style="font-size:12px;color:var(--text-dim);line-height:1.5">
          Zero bloat: Username + Password only. No email required. Used for Track Ownership (v2 updates) and Verified Global Leaderboards.
        </p>

        <div style="display:flex;gap:6px;margin-bottom:8px">
          <button class="editor-btn-sm ${mode === 'login' ? 'active' : ''}" id="tab-login" style="flex:1">Sign In</button>
          <button class="editor-btn-sm ${mode === 'register' ? 'active' : ''}" id="tab-register" style="flex:1">Create Account</button>
        </div>

        <div class="editor-field">
          <label>Username</label>
          <input type="text" id="auth-username" maxlength="20" placeholder="3-20 characters" />
        </div>

        <div class="editor-field">
          <label>Password</label>
          <input type="password" id="auth-password" placeholder="At least 5 characters" style="padding:6px 10px;font-size:13px;background:var(--surface);border:1px solid var(--border);color:#fff" />
        </div>

        ${errorMsg ? `<div class="editor-error mono">${escapeHtml(errorMsg)}</div>` : ''}
        ${successMsg ? `<div class="mono" style="font-size:12px;color:#ffea00">${escapeHtml(successMsg)}</div>` : ''}

        <div class="modal-actions">
          <button class="primary" id="btn-auth-submit" ${busy ? 'disabled' : ''}>
            ${busy ? 'Processing...' : mode === 'login' ? 'Sign In' : 'Create Account'}
          </button>
          <button id="btn-auth-close" ${busy ? 'disabled' : ''}>Close</button>
        </div>
      </div>
    `;

    overlay.querySelector('#btn-auth-close')?.addEventListener('click', () => overlay.remove());
    overlay.querySelector('#tab-login')?.addEventListener('click', () => {
      mode = 'login';
      errorMsg = '';
      render();
    });
    overlay.querySelector('#tab-register')?.addEventListener('click', () => {
      mode = 'register';
      errorMsg = '';
      render();
    });

    overlay.querySelector('#btn-auth-submit')?.addEventListener('click', async () => {
      const u = overlay.querySelector<HTMLInputElement>('#auth-username')?.value.trim() || '';
      const p = overlay.querySelector<HTMLInputElement>('#auth-password')?.value || '';

      if (!u || !p) {
        errorMsg = 'Please enter both username and password';
        render();
        return;
      }

      busy = true;
      errorMsg = '';
      render();

      try {
        const endpoint = mode === 'login' ? '/api/auth/login' : '/api/auth/register';
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: u, password: p })
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Authentication failed');
        }

        saveAuthSession(data.token, data.user);
        overlay.remove();
        onAuthChange(data.user);
      } catch (err: any) {
        errorMsg = err.message || 'Authentication error';
        busy = false;
        render();
      }
    });
  }

  document.body.appendChild(overlay);
  render();
}
