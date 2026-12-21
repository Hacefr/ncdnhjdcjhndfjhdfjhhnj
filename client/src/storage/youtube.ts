const YT_VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;

export function extractYouTubeVideoId(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let url: URL;
  try {
    url = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }

  const host = url.hostname.replace(/^www\./, '').toLowerCase();
  let videoId: string | null = null;

  if (host === 'youtu.be') {
    videoId = url.pathname.split('/').filter(Boolean)[0] ?? null;
  } else if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
    if (url.pathname === '/watch') {
      videoId = url.searchParams.get('v');
    } else if (url.pathname.startsWith('/shorts/') || url.pathname.startsWith('/embed/')) {
      videoId = url.pathname.split('/')[2] ?? null;
    }
  } else {
    return null;
  }

  if (!videoId || !YT_VIDEO_ID_REGEX.test(videoId)) {
    return null;
  }
  return videoId;
}

/**
 * Validates and normalizes YouTube links only.
 * Returns empty string if input is empty, or null if invalid / non-YouTube.
 */
export function validateYouTubeUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const id = extractYouTubeVideoId(trimmed);
  if (!id) return null;
  return `https://www.youtube.com/watch?v=${id}`;
}
