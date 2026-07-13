// Lightweight in-memory rate limiter for CineMuse's open (no-login) demo.
// Per serverless instance, so it's a soft guard — enough to stop casual abuse
// of the free Gemini quota during the hackathon judging window.
//
// Usage:  const { allow, clientIp } = require('../_limiter');
//         const ok = allow(clientIp(req), 'analyze');   // false => 429

const BUCKETS = new Map(); // key: `${ip}:${kind}` -> [timestamps]

// per-IP limits per rolling hour
const LIMITS = {
  start: 8,      // upload sessions (bytes go browser→Google directly)
  analyze: 5,    // full analyses
  ask: 30,       // follow-up questions
};

// global soft cap on Gemini-hitting calls per rolling day (protects the key)
const GLOBAL_DAY_CAP = 400;
let globalCalls = []; // timestamps of analyze/ask calls

const HOUR = 3600_000;
const DAY = 24 * HOUR;

function clientIp(req) {
  const xf = req.headers['x-forwarded-for'];
  return (Array.isArray(xf) ? xf[0] : (xf || '').split(',')[0].trim()) ||
    req.socket?.remoteAddress || 'unknown';
}

function allow(ip, kind) {
  const now = Date.now();
  const key = `${ip}:${kind}`;
  const arr = (BUCKETS.get(key) || []).filter((t) => now - t < HOUR);
  const limit = LIMITS[kind] ?? 10;
  if (arr.length >= limit) return false;

  if (kind === 'analyze' || kind === 'ask') {
    globalCalls = globalCalls.filter((t) => now - t < DAY);
    if (globalCalls.length >= GLOBAL_DAY_CAP) return false;
    globalCalls.push(now);
  }

  arr.push(now);
  BUCKETS.set(key, arr);
  // opportunistic cleanup so the map can't grow unbounded
  if (BUCKETS.size > 5000) {
    for (const [k, v] of BUCKETS) {
      if (!v.some((t) => now - t < HOUR)) BUCKETS.delete(k);
    }
  }
  return true;
}

const RESTING = { error: 'The muse is resting 🌙 — demo limits reached. Please try again in a little while.' };

module.exports = { allow, clientIp, RESTING };
