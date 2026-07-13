// POST /api/video/start
// Starts a Gemini Files API *resumable* upload session and returns the Google
// upload URL. The browser then streams the file bytes through /api/video/chunk.
// The Gemini API key stays on the server; the returned upload URL is a
// one-time, file-scoped session URL (not a credential).
//
// CineMuse is an open demo (no login) — protected by a light per-IP rate limit.

const { allow, clientIp, RESTING } = require('../_limiter');

const MAX_BYTES = 500 * 1024 * 1024; // 500MB demo cap

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!allow(clientIp(req), 'start')) return res.status(429).json(RESTING);

  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(500).json({ error: 'Server is missing GEMINI_API_KEY.' });

  const { mimeType, size, displayName } = req.body || {};
  if (!mimeType || !size) return res.status(400).json({ error: 'mimeType and size are required.' });
  if (!/^video\//.test(mimeType)) return res.status(400).json({ error: 'Only video files are supported.' });
  if (Number(size) > MAX_BYTES) {
    return res.status(413).json({ error: 'For this demo, films up to 500MB are supported.' });
  }

  try {
    const r = await fetch('https://generativelanguage.googleapis.com/upload/v1beta/files', {
      method: 'POST',
      headers: {
        'x-goog-api-key': key,
        'X-Goog-Upload-Protocol': 'resumable',
        'X-Goog-Upload-Command': 'start',
        'X-Goog-Upload-Header-Content-Length': String(size),
        'X-Goog-Upload-Header-Content-Type': mimeType,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ file: { display_name: displayName || 'film' } }),
    });

    if (!r.ok) {
      const detail = await r.text();
      return res.status(502).json({ error: 'Could not start upload.', detail: detail.slice(0, 400) });
    }

    const uploadUrl = r.headers.get('x-goog-upload-url');
    if (!uploadUrl) return res.status(502).json({ error: 'Gemini did not return an upload URL.' });

    res.status(200).json({ uploadUrl });
  } catch (e) {
    res.status(500).json({ error: 'Upload start failed.', detail: String(e).slice(0, 300) });
  }
};
