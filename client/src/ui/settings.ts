import { resetSettings, saveSettings } from '../storage/settings';
import type { AppScreen, NoteColorMode, UserSettings } from '../types/fsi';
import { escapeHtml, formatKeyCode } from './utils';

export interface SettingsCallbacks {
  settings: UserSettings;
  onSettingsChanged: (next: UserSettings) => void;
  onNavigate: (screen: AppScreen) => void;
}

const LANE_LABELS = ['LEFT', 'DOWN', 'UP', 'RIGHT'];

const KEYBIND_PRESETS: Record<string, [string, string, string, string]> = {
  DFJK: ['KeyD', 'KeyF', 'KeyJ', 'KeyK'],
  WASD: ['KeyA', 'KeyS', 'KeyW', 'KeyD'],
  'ZX,.': ['KeyZ', 'KeyX', 'Comma', 'Period'],
  ARROWS: ['ArrowLeft', 'ArrowDown', 'ArrowUp', 'ArrowRight']
};

export function renderSettingsScreen(
  container: HTMLElement,
  cb: SettingsCallbacks
): () => void {
  let settings: UserSettings = {
    ...cb.settings,
    keybinds: [...cb.settings.keybinds] as [string, string, string, string],
    secondaryKeybinds: [...cb.settings.secondaryKeybinds] as [string, string, string, string]
  };
  let listening: { bank: 'primary' | 'secondary'; lane: number } | null = null;

  function commit() {
    saveSettings(settings);
    cb.onSettingsChanged(settings);
  }

  function render() {
    const renderBank = (bank: 'primary' | 'secondary', codes: [string, string, string, string]) =>
      codes
        .map((code, idx) => {
          const active = listening?.bank === bank && listening?.lane === idx;
          return `
            <button
              class="keybind-btn ${active ? 'listening' : ''}"
              data-bank="${bank}"
              data-bind="${idx}"
              title="Click to rebind ${LANE_LABELS[idx]}"
            >
              ${active ? 'PRESS...' : `${LANE_LABELS[idx]}: ${escapeHtml(code ? formatKeyCode(code) : 'NONE')}`}
            </button>
          `;
        })
        .join('');

    const presetBtns = Object.keys(KEYBIND_PRESETS)
      .map((name) => `<button class="editor-btn-sm" data-preset="${escapeHtml(name)}">${escapeHtml(name)}</button>`)
      .join('');

    container.innerHTML = `
      <div class="settings-screen">
        <div class="topbar">
          <button id="btn-back">Back</button>
          <div class="topbar-title">Settings</div>
          <button class="danger" id="btn-reset">Reset Defaults</button>
        </div>

        <div class="settings-scroll">
          <div class="settings-container">
            <div class="settings-section">
              <h3>Arrow Colors And Visuals</h3>
              <div class="setting-row">
                <div>
                  <div class="setting-label">Arrow Color Mode</div>
                  <div class="setting-sub">Yellow is the new signature default for singleplayer!</div>
                </div>
                <div class="setting-control">
                  <select id="set-note-color-mode">
                    <option value="single_custom" ${settings.noteColorMode === 'single_custom' ? 'selected' : ''}>CUSTOM COLOR (YELLOW DEFAULT)</option>
                    <option value="lane_colors" ${settings.noteColorMode === 'lane_colors' ? 'selected' : ''}>LANE COLORS (PURPLE/CYAN/GREEN/RED)</option>
                    <option value="monochrome" ${settings.noteColorMode === 'monochrome' ? 'selected' : ''}>CLASSIC MONOCHROME (WHITE)</option>
                  </select>
                </div>
              </div>

              <div class="setting-row">
                <div>
                  <div class="setting-label">Arrow Custom Color</div>
                  <div class="setting-sub">Used when Arrow Color Mode is set to Custom Color.</div>
                </div>
                <div class="setting-control">
                  <input id="set-note-custom-color" type="color" value="${escapeHtml(settings.noteCustomColor || '#ffea00')}" />
                </div>
              </div>

              <div class="setting-row">
                <div>
                  <div class="setting-label">Disable Particle FX</div>
                  <div class="setting-sub">Toggles off foreground bursts and floating particles for performance.</div>
                </div>
                <input id="set-no-particles" type="checkbox" ${settings.disableParticles ? 'checked' : ''} />
              </div>
            </div>

            <div class="settings-section">
              <h3>Keybinds And Controls</h3>
              <div class="setting-row">
                <div>
                  <div class="setting-label">Primary 4-Key Binds</div>
                  <div class="setting-sub">Click a lane and press any key (ESC cancels, BACKSPACE clears).</div>
                </div>
                <div class="keybind-group">${renderBank('primary', settings.keybinds)}</div>
              </div>

              <div class="setting-row">
                <div>
                  <div class="setting-label">Secondary 4-Key Binds</div>
                  <div class="setting-sub">Optional alternate keys active at the same time as primary binds.</div>
                </div>
                <div class="keybind-group">${renderBank('secondary', settings.secondaryKeybinds)}</div>
              </div>

              <div class="setting-row">
                <div>
                  <div class="setting-label">Quick Presets (Sets Primary)</div>
                </div>
                <div class="keybind-group">${presetBtns}</div>
              </div>

              <div class="setting-row">
                <div>
                  <div class="setting-label">Scroll Direction</div>
                </div>
                <div class="setting-control">
                  <select id="set-scroll-dir">
                    <option value="upscroll" ${settings.scrollDirection === 'upscroll' ? 'selected' : ''}>UPSCROLL</option>
                    <option value="downscroll" ${settings.scrollDirection === 'downscroll' ? 'selected' : ''}>DOWNSCROLL</option>
                  </select>
                </div>
              </div>

              <div class="setting-row">
                <div>
                  <div class="setting-label">Scroll Speed</div>
                  <div class="setting-sub mono">${settings.scrollSpeed.toFixed(1)}x</div>
                </div>
                <div class="setting-control">
                  <input id="set-scroll-speed" type="range" min="0.6" max="4.0" step="0.1" value="${settings.scrollSpeed}" />
                </div>
              </div>

              <div class="setting-row">
                <div>
                  <div class="setting-label">Background Video Dim</div>
                  <div class="setting-sub mono">${Math.round(settings.backgroundDim * 100)}% (default background is pure black)</div>
                </div>
                <div class="setting-control">
                  <input id="set-bg-dim" type="range" min="0" max="1" step="0.05" value="${settings.backgroundDim}" />
                </div>
              </div>

              <div class="setting-row">
                <div>
                  <div class="setting-label">Audio Offset (ms)</div>
                  <div class="setting-sub">Adjust if your headphones or speakers have latency.</div>
                </div>
                <div class="setting-control">
                  <input id="set-audio-offset" type="number" step="5" min="-300" max="300" value="${settings.audioOffsetMs}" style="width:90px" />
                </div>
              </div>

              <div class="setting-row">
                <div>
                  <div class="setting-label">Hitsounds</div>
                </div>
                <input id="set-hitsounds" type="checkbox" ${settings.hitsoundsEnabled ? 'checked' : ''} />
              </div>

              <div class="setting-row">
                <div>
                  <div class="setting-label">Disable Screen Flash Events</div>
                  <div class="setting-sub">Blocks timeline screen flash events during gameplay.</div>
                </div>
                <input id="set-no-flash" type="checkbox" ${settings.disableScreenFlashes ? 'checked' : ''} />
              </div>
            </div>

            <div class="settings-section">
              <h3>Safety And Custom Visuals (Disabled By Default)</h3>
              <p class="settings-note">
                Custom portraits, track bars, character sprite sheets, and song skins are disabled by default
                to preserve FSI's clean look and protect against untrusted images.
              </p>

              <div class="setting-row">
                <div>
                  <div class="setting-label">Safe / Streamer Mode</div>
                  <div class="setting-sub">Overrides and blocks all external custom portraits, icons, characters, and skins.</div>
                </div>
                <input id="set-safe-mode" type="checkbox" ${settings.safeStreamerMode ? 'checked' : ''} />
              </div>

              <div class="setting-row">
                <div>
                  <div class="setting-label">Enable Custom Portraits</div>
                </div>
                <input id="set-custom-portraits" type="checkbox" ${settings.enableCustomPortraits ? 'checked' : ''} />
              </div>

              <div class="setting-row">
                <div>
                  <div class="setting-label">Enable Song Custom Note And Receptor Skins</div>
                </div>
                <input id="set-custom-skins" type="checkbox" ${settings.enableSongCustomSkins ? 'checked' : ''} />
              </div>

              <div class="setting-row">
                <div>
                  <div class="setting-label">Enable Custom Track Bar</div>
                </div>
                <input id="set-custom-bar" type="checkbox" ${settings.enableCustomTrackBar ? 'checked' : ''} />
              </div>

              <div class="setting-row">
                <div>
                  <div class="setting-label">Enable Custom Character Sprite Sheets</div>
                </div>
                <input id="set-custom-chars" type="checkbox" ${settings.enableCustomCharacters ? 'checked' : ''} />
              </div>

              <div class="setting-row">
                <div>
                  <div class="setting-label">Show Your Character</div>
                </div>
                <input id="set-show-your-char" type="checkbox" ${settings.showYourCharacter ? 'checked' : ''} />
              </div>

              <div class="setting-row">
                <div>
                  <div class="setting-label">Show Opponent Character (Multiplayer)</div>
                </div>
                <input id="set-show-opp-char" type="checkbox" ${settings.showOpponentCharacter ? 'checked' : ''} />
              </div>

              <div class="setting-row">
                <div>
                  <div class="setting-label">Allow Opponent Custom Icons And Characters (Multiplayer)</div>
                  <div class="setting-sub">When off, opponents always use default placeholder icons.</div>
                </div>
                <input id="set-allow-opp-custom" type="checkbox" ${settings.allowOpponentCustomVisuals ? 'checked' : ''} />
              </div>
            </div>

            <div class="settings-section">
              <h3>Track Bar Sub-Settings</h3>
              <div class="setting-row">
                <div class="setting-label">Bar Position</div>
                <select id="set-bar-pos">
                  <option value="bottom" ${settings.trackBarPosition === 'bottom' ? 'selected' : ''}>BOTTOM</option>
                  <option value="top" ${settings.trackBarPosition === 'top' ? 'selected' : ''}>TOP</option>
                </select>
              </div>
              <div class="setting-row">
                <div class="setting-label">Icon Beat Bounce</div>
                <input id="set-bar-bounce" type="checkbox" ${settings.trackBarBeatBounce ? 'checked' : ''} />
              </div>
              <div class="setting-row">
                <div>
                  <div class="setting-label">Bar Opacity</div>
                  <div class="setting-sub mono">${Math.round(settings.trackBarOpacity * 100)}%</div>
                </div>
                <input id="set-bar-opacity" type="range" min="0.2" max="1" step="0.05" value="${settings.trackBarOpacity}" />
              </div>
              <div class="setting-row">
                <div class="setting-label">Show Stats Text On Bar</div>
                <input id="set-bar-stats" type="checkbox" ${settings.trackBarShowStats ? 'checked' : ''} />
              </div>
              <div class="setting-row">
                <div class="setting-label">Your Bar Color / Opponent Bar Color</div>
                <div class="setting-control">
                  <input id="set-bar-p-color" type="color" value="${escapeHtml(settings.trackBarPlayerColor)}" />
                  <input id="set-bar-o-color" type="color" value="${escapeHtml(settings.trackBarOpponentColor)}" />
                </div>
              </div>
            </div>

            <div class="settings-section">
              <h3>Multiplayer (2-4 Players)</h3>
              <div class="setting-row">
                <div class="setting-label">Player Name</div>
                <input id="set-player-name" type="text" maxlength="20" value="${escapeHtml(settings.playerName)}" style="width:180px" />
              </div>
              <div class="setting-row">
                <div class="setting-label">Opponent Mini-Lane Position</div>
                <select id="set-opp-lane-pos">
                  <option value="left" ${settings.opponentLanePosition === 'left' ? 'selected' : ''}>LEFT</option>
                  <option value="right" ${settings.opponentLanePosition === 'right' ? 'selected' : ''}>RIGHT</option>
                  <option value="off" ${settings.opponentLanePosition === 'off' ? 'selected' : ''}>OFF (DISABLED)</option>
                </select>
              </div>
              <div class="setting-row">
                <div>
                  <div class="setting-label">Opponent Mini-Lane Opacity</div>
                  <div class="setting-sub mono">${Math.round(settings.opponentLaneOpacity * 100)}%</div>
                </div>
                <input id="set-opp-opacity" type="range" min="0.1" max="1" step="0.05" value="${settings.opponentLaneOpacity}" />
              </div>
              <div class="setting-row">
                <div>
                  <div class="setting-label">Dedicated Server URL</div>
                  <div class="setting-sub">Leave blank for default local/Codespace server.</div>
                </div>
                <input id="set-server-url" type="url" placeholder="http://localhost:3001" value="${escapeHtml(settings.serverUrl)}" style="width:240px" />
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    container.querySelector('#btn-back')?.addEventListener('click', () => cb.onNavigate('welcome'));
    container.querySelector('#btn-reset')?.addEventListener('click', () => {
      settings = resetSettings();
      cb.onSettingsChanged(settings);
      render();
    });

    container.querySelectorAll<HTMLButtonElement>('[data-bind]').forEach((btn) => {
      btn.addEventListener('click', () => {
        listening = {
          bank: (btn.dataset.bank as 'primary' | 'secondary') || 'primary',
          lane: Number(btn.dataset.bind)
        };
        render();
      });
    });

    container.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const name = btn.dataset.preset ?? '';
        const preset = KEYBIND_PRESETS[name];
        if (preset) {
          settings.keybinds = [...preset] as [string, string, string, string];
          commit();
          render();
        }
      });
    });

    const bindCheckbox = (id: string, key: keyof UserSettings) => {
      const el = container.querySelector<HTMLInputElement>(id);
      el?.addEventListener('change', () => {
        (settings as unknown as Record<string, unknown>)[key] = el.checked;
        commit();
      });
    };

    const bindRange = (id: string, key: keyof UserSettings) => {
      const el = container.querySelector<HTMLInputElement>(id);
      el?.addEventListener('input', () => {
        (settings as unknown as Record<string, unknown>)[key] = Number(el.value);
        commit();
        render();
      });
    };

    container.querySelector<HTMLSelectElement>('#set-note-color-mode')?.addEventListener('change', (e) => {
      settings.noteColorMode = (e.target as HTMLSelectElement).value as NoteColorMode;
      commit();
    });

    container.querySelector<HTMLInputElement>('#set-note-custom-color')?.addEventListener('change', (e) => {
      settings.noteCustomColor = (e.target as HTMLInputElement).value;
      commit();
    });

    bindCheckbox('#set-no-particles', 'disableParticles');

    container.querySelector<HTMLSelectElement>('#set-scroll-dir')?.addEventListener('change', (e) => {
      settings.scrollDirection = (e.target as HTMLSelectElement).value as 'upscroll' | 'downscroll';
      commit();
    });
    bindRange('#set-scroll-speed', 'scrollSpeed');
    bindRange('#set-bg-dim', 'backgroundDim');

    container.querySelector<HTMLInputElement>('#set-audio-offset')?.addEventListener('change', (e) => {
      settings.audioOffsetMs = Number((e.target as HTMLInputElement).value) || 0;
      commit();
    });

    bindCheckbox('#set-hitsounds', 'hitsoundsEnabled');
    bindCheckbox('#set-no-flash', 'disableScreenFlashes');
    bindCheckbox('#set-safe-mode', 'safeStreamerMode');
    bindCheckbox('#set-custom-portraits', 'enableCustomPortraits');
    bindCheckbox('#set-custom-skins', 'enableSongCustomSkins');
    bindCheckbox('#set-custom-bar', 'enableCustomTrackBar');
    bindCheckbox('#set-custom-chars', 'enableCustomCharacters');
    bindCheckbox('#set-show-your-char', 'showYourCharacter');
    bindCheckbox('#set-show-opp-char', 'showOpponentCharacter');
    bindCheckbox('#set-allow-opp-custom', 'allowOpponentCustomVisuals');

    container.querySelector<HTMLSelectElement>('#set-bar-pos')?.addEventListener('change', (e) => {
      settings.trackBarPosition = (e.target as HTMLSelectElement).value as 'bottom' | 'top';
      commit();
    });
    bindCheckbox('#set-bar-bounce', 'trackBarBeatBounce');
    bindRange('#set-bar-opacity', 'trackBarOpacity');
    bindCheckbox('#set-bar-stats', 'trackBarShowStats');

    container.querySelector<HTMLInputElement>('#set-bar-p-color')?.addEventListener('change', (e) => {
      settings.trackBarPlayerColor = (e.target as HTMLInputElement).value;
      commit();
    });
    container.querySelector<HTMLInputElement>('#set-bar-o-color')?.addEventListener('change', (e) => {
      settings.trackBarOpponentColor = (e.target as HTMLInputElement).value;
      commit();
    });

    container.querySelector<HTMLInputElement>('#set-player-name')?.addEventListener('change', (e) => {
      settings.playerName = (e.target as HTMLInputElement).value.trim() || 'Player';
      commit();
    });
    container.querySelector<HTMLSelectElement>('#set-opp-lane-pos')?.addEventListener('change', (e) => {
      settings.opponentLanePosition = (e.target as HTMLSelectElement).value as 'left' | 'right' | 'off';
      commit();
    });
    bindRange('#set-opp-opacity', 'opponentLaneOpacity');
    container.querySelector<HTMLInputElement>('#set-server-url')?.addEventListener('change', (e) => {
      settings.serverUrl = (e.target as HTMLInputElement).value.trim();
      commit();
    });
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (listening !== null) {
      e.preventDefault();
      if (e.key === 'Escape') {
        listening = null;
        render();
        return;
      }
      const val = e.key === 'Backspace' ? '' : e.code;
      if (listening.bank === 'primary') {
        settings.keybinds[listening.lane] = val;
      } else {
        settings.secondaryKeybinds[listening.lane] = val;
      }
      commit();
      listening = null;
      render();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      cb.onNavigate('welcome');
    }
  };

  window.addEventListener('keydown', onKeyDown);
  render();

  return () => window.removeEventListener('keydown', onKeyDown);
}
