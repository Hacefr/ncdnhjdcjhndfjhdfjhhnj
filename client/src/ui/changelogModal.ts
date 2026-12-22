const CURRENT_VERSION = 'v1.1.0';
const CHANGELOG_KEY = 'fsi_last_seen_changelog_v';

export function shouldShowChangelog(): boolean {
  try {
    const seen = localStorage.getItem(CHANGELOG_KEY);
    return seen !== CURRENT_VERSION;
  } catch {
    return false;
  }
}

export function openChangelogModal(force = false): void {
  if (!force && !shouldShowChangelog()) return;

  const existing = document.getElementById('fsi-changelog-modal');
  if (existing) existing.remove();

  const overlay = document.createElement('div');
  overlay.id = 'fsi-changelog-modal';
  overlay.className = 'play-overlay';

  overlay.innerHTML = `
    <div class="play-modal" style="width:580px;max-height:85vh;overflow-y:auto">
      <h2>FSI Update Notes (${CURRENT_VERSION})</h2>
      
      <div style="font-size:12px;line-height:1.6;display:flex;flex-direction:column;gap:12px;color:#d0d0d0">
        <div>
          <strong style="color:#ffffff">NEW: Interactive Bottom Marker Bar (From Sketch!)</strong>
          <div>Visual marker pins for StartPos, EndPos, Particles, Zoom, BPM, and Flashes right along the timeline. Click any pin to jump and edit!</div>
        </div>

        <div>
          <strong style="color:#ffffff">NEW: Fullscreen Foreground Particle FX</strong>
          <div>Trigger particle bursts from sides with spin or bottom floats that pulse with the song's BPM. Supports customizable size, count, drift speed, and custom PNG images!</div>
        </div>

        <div>
          <strong style="color:#ffffff">NEW: Camera Beat Bumping & Zoom Events</strong>
          <div>Pump up drops with camera beat zooms (1.05x to 1.35x) and explicit "End Zoom" stop markers.</div>
        </div>

        <div>
          <strong style="color:#ffffff">NEW: Yellow & Colored Arrow Modes</strong>
          <div>Choose between Classic White, Custom Yellow (Default), or Lane Colors (Purple/Cyan/Green/Red) in Settings!</div>
        </div>

        <div>
          <strong style="color:#ffffff">NEW: Note Hit Splashes & Gray Miss Fades</strong>
          <div>Clean geometric sparks on Sick/Good hits, while missed notes turn dark gray and dissolve so you can see your mistakes!</div>
        </div>

        <div>
          <strong style="color:#ffffff">NEW: Editor Box Drag Selection & Copy-Paste</strong>
          <div>Drag empty editor space to marquee-select patterns, then Ctrl+C / Ctrl+V to paste anywhere! Includes a 2-step safe "Delete All Notes" button.</div>
        </div>

        <div>
          <strong style="color:#ffffff">NEW: Freeplay Audio Preview Loop & FC / PFC Badges</strong>
          <div>Browsing songs in Freeplay loops a 15-20s instrumental preview, and 100% runs award shiny FC and PFC badges!</div>
        </div>

        <div>
          <strong style="color:#ffffff">QOL: Instant Art Consent & Unified .FSIP Editor Loading</strong>
          <div>Custom visual consent asks immediately on file import, and .fsip packages can now be opened directly in the Editor!</div>
        </div>
      </div>

      <div class="modal-actions" style="margin-top:14px">
        <button class="primary" id="btn-close-changelog" style="width:100%">Got It - Let's Play!</button>
      </div>
    </div>
  `;

  overlay.querySelector('#btn-close-changelog')?.addEventListener('click', () => {
    try {
      localStorage.setItem(CHANGELOG_KEY, CURRENT_VERSION);
    } catch {
      // ignore
    }
    overlay.remove();
  });

  document.body.appendChild(overlay);
}
