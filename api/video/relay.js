// POST /api/video/relay?uploadUrl=<encoded>&size=<n>
// Body: the ENTIRE file (application/octet-stream), ≤ 4MB.
// Fallback path for browsers that can't reach Google's upload host directly
// (flaky DNS, strict networks): we forward the whole file in ONE
// upload+finalize request. Google requires 8MB granularity for *partial*
// chunks, but a single complete upload has no granularity constraint — and
// ≤4MB fits inside Vercel's ~4.5MB request-body limit.

const { allow, clientIp, RESTING } = require('../_limiter');

const MAX_RELAY = 4.4 * 1024 * 1024; // squeeze right under Vercel's ~4.5MB body cap

async function readRawBody(req) {
  if (Buffer.isBuffer(req.body)) return req.body;
  if (req.body && req.body.type === 'Buffer' && Array.isArray(req.body.data)) return Buffer.from(req.body.data);
  if (typeof req.body === 'string') return Buffer.from(req.body, 'binary');
  const chunks = [];
  for await (const c of req) chunks.push(typeof c === 'string' ? Buffer.from(c) : c);
  return Buffer.concat(chunks);
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!allow(clientIp(req), 'start')) return res.status(429).json(RESTING);

  const uploadUrl = req.query.uploadUrl;
  if (!uploadUrl) return res.status(400).json({ error: 'uploadUrl is required.' });
  if (!/^https:\/\/generativelanguage\.googleapis\.com\//.test(uploadUrl)) {
    return res.status(400).json({ error: 'Invalid upload URL.' });
  }

  let buf;
  try {
    buf = await readRawBody(req);
  } catch (e) {
    return res.status(400).json({ error: 'Could not read file body.', detail: String(e).slice(0, 200) });
  }
  if (buf.length > MAX_RELAY) {
    return res.status(413).json({ error: 'Relay path supports films up to ~4MB — larger films upload directly.' });
  }

  try {
    const gr = await fetch(uploadUrl, {
      method: 'POST',
      headers: { 'X-Goog-Upload-Offset': '0', 'X-Goog-Upload-Command': 'upload, finalize' },
      body: buf,
    });
    if (!gr.ok) {
      const detail = await gr.text();
      return res.status(502).json({ error: 'Relay upload failed.', detail: detail.slice(0, 300) });
    }
    const data = await gr.json();
    const file = data.file || data;
    res.status(200).json({ name: file.name, fileUri: file.uri });
  } catch (e) {
    res.status(500).json({ error: 'Relay failed.', detail: String(e).slice(0, 300) });
  }
};
