// POST /api/analyze
// Body: { name, fileUri, mimeType, duration, aspect, plot, focus[], genre }
//
// CineMuse's whole-film map-reduce critique:
//   1. wait for the uploaded Gemini file to become ACTIVE
//   2. MAP  — split the film into time segments; a cheap model watches each
//             segment (by offset, at low media resolution) -> timestamped notes
//   3. REDUCE — the main model turns the text notes + the filmmaker's plot &
//             intent into a structured critique: time-coded annotations,
//             scenes, story arc, craft scores, plot-doctor suggestions
//   4. delete the file from Gemini
//
// Only text flows into the expensive reduce step, so video tokens are billed
// once, cheaply, in the map stage. Returns the raw segment notes too so the
// "Ask the Muse" follow-up chat can answer questions without re-watching.

const { allow, clientIp, RESTING } = require('./_limiter');

const GEN_URL = (model) =>
  `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
const FILE_URL = (name) => `https://generativelanguage.googleapis.com/v1beta/${name}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const key = () => process.env.GEMINI_API_KEY;

const MAX_DURATION_S = 12 * 60; // 12 min demo cap

// ---- Gemini call helper (structured JSON out) ----
async function callGemini({ model, parts, schema, system, mediaResolution, temperature }) {
  const body = {
    contents: [{ role: 'user', parts }],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: schema,
      temperature: temperature ?? 0.7,
    },
  };
  if (system) body.systemInstruction = { parts: [{ text: system }] };
  if (mediaResolution) body.generationConfig.mediaResolution = mediaResolution;

  const r = await fetch(GEN_URL(model), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key() },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = j.error?.message || JSON.stringify(j).slice(0, 400);
    throw new Error(`Gemini(${model}): ${msg}`);
  }
  const text = (j.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
  if (!text) throw new Error(`Gemini(${model}) returned no content.`);
  try {
    return JSON.parse(text);
  } catch {
    const m = text.match(/\{[\s\S]*\}/);
    if (m) return JSON.parse(m[0]);
    throw new Error(`Gemini(${model}) returned non-JSON.`);
  }
}

async function waitActive(name) {
  for (let i = 0; i < 20; i++) {
    const r = await fetch(FILE_URL(name), { headers: { 'x-goog-api-key': key() } });
    const j = await r.json().catch(() => ({}));
    if (j.state === 'ACTIVE') return;
    if (j.state === 'FAILED') throw new Error('Gemini could not process this video.');
    await sleep(1500);
  }
  throw new Error('The film is still processing — please try analyzing again in a moment.');
}

function deleteFile(name) {
  if (!name) return;
  fetch(FILE_URL(name), { method: 'DELETE', headers: { 'x-goog-api-key': key() } }).catch(() => {});
}

// ---- segmentation (films can be longer than reels; cap 8 segments) ----
function makeSegments(duration) {
  const d = Math.max(1, Math.round(duration || 0));
  if (!d || d < 4) return [{ start: 0, end: d || 3 }];
  const count = Math.min(8, Math.max(1, Math.ceil(d / 20)));
  const len = Math.ceil(d / count);
  const segs = [];
  for (let s = 0; s < d; s += len) segs.push({ start: s, end: Math.min(d, s + len) });
  return segs;
}

// ---- schemas ----
const SEG_SCHEMA = {
  type: 'OBJECT',
  properties: {
    whats_happening: { type: 'STRING' },
    story_beat: { type: 'STRING' },
    pacing_timing: { type: 'STRING' },
    visual_craft: { type: 'STRING' },
    composition_color: { type: 'STRING' },
    sound_music: { type: 'STRING' },
    standout_moments: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          at_seconds: { type: 'INTEGER' },
          kind: { type: 'STRING' },
          note: { type: 'STRING' },
        },
        required: ['at_seconds', 'kind', 'note'],
      },
    },
    issues: { type: 'ARRAY', items: { type: 'STRING' } },
    strengths: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['whats_happening', 'story_beat', 'pacing_timing', 'visual_craft', 'issues', 'strengths'],
};

const CRITIQUE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    logline_read: { type: 'STRING' },
    first_impression: { type: 'STRING' },
    overall_score: { type: 'INTEGER' },
    scores: {
      type: 'OBJECT',
      properties: {
        story: { type: 'INTEGER' },
        pacing: { type: 'INTEGER' },
        visual_craft: { type: 'INTEGER' },
        composition_color: { type: 'INTEGER' },
        sound: { type: 'INTEGER' },
      },
      required: ['story', 'pacing', 'visual_craft', 'composition_color', 'sound'],
    },
    annotations: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          time_s: { type: 'INTEGER' },
          end_s: { type: 'INTEGER' },
          category: { type: 'STRING' },   // story | pacing | visual | color | sound
          severity: { type: 'STRING' },   // praise | tweak | fix
          note: { type: 'STRING' },
          suggestion: { type: 'STRING' },
        },
        required: ['time_s', 'category', 'severity', 'note'],
      },
    },
    scenes: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          start_s: { type: 'INTEGER' },
          end_s: { type: 'INTEGER' },
          title: { type: 'STRING' },
          summary: { type: 'STRING' },
          works: { type: 'STRING' },
          improve: { type: 'STRING' },
        },
        required: ['start_s', 'end_s', 'title', 'summary'],
      },
    },
    story_arc: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          beat: { type: 'STRING' },
          time_s: { type: 'INTEGER' },
          intensity: { type: 'INTEGER' },
          note: { type: 'STRING' },
        },
        required: ['beat', 'time_s', 'intensity'],
      },
    },
    plot_doctor: {
      type: 'OBJECT',
      properties: {
        stakes: { type: 'STRING' },
        alternative_directions: { type: 'ARRAY', items: { type: 'STRING' } },
        ending_ideas: { type: 'ARRAY', items: { type: 'STRING' } },
        what_to_cut: { type: 'STRING' },
      },
      required: ['stakes', 'alternative_directions', 'ending_ideas'],
    },
    quick_wins: { type: 'ARRAY', items: { type: 'STRING' } },
    encouragement: { type: 'STRING' },
  },
  required: [
    'logline_read', 'first_impression', 'overall_score', 'scores', 'annotations',
    'scenes', 'story_arc', 'plot_doctor', 'quick_wins', 'encouragement',
  ],
};

const fmt = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!allow(clientIp(req), 'analyze')) return res.status(429).json(RESTING);
  if (!key()) return res.status(500).json({ error: 'Server is missing GEMINI_API_KEY.' });

  const { name, fileUri, mimeType, duration, aspect, plot, focus, genre } = req.body || {};
  if (!fileUri || !mimeType) return res.status(400).json({ error: 'fileUri and mimeType are required.' });
  if (Number(duration) > MAX_DURATION_S) {
    deleteFile(name);
    return res.status(413).json({ error: 'For this demo, films up to 12 minutes are supported.' });
  }

  const mapModel = process.env.GEMINI_MAP_MODEL || 'gemini-flash-lite-latest';
  const mainModel = process.env.GEMINI_MODEL || 'gemini-flash-latest';

  try {
    if (name) await waitActive(name);

    const segments = makeSegments(Number(duration) || 0);

    // ---- MAP: watch each segment (cheap model, low resolution, by offset) ----
    const mapSystem =
      'You are a seasoned short-film editor and animation supervisor reviewing ONE segment of an ' +
      'independent short film (often animated — but treat live action equally well). Watch the ' +
      'given time range closely: story beat, pacing/timing (including animation principles like ' +
      'timing, anticipation, follow-through, staging when relevant), visual craft, composition & ' +
      'color, and sound. Report concrete, timestamped observations (at_seconds must be ABSOLUTE ' +
      'seconds from the start of the whole film). "kind" for standout_moments is one of: ' +
      'praise, tweak, fix. Be specific and honest but constructive. Return only the requested JSON.';

    const mapResults = await Promise.all(
      segments.map(async (seg) => {
        const parts = [
          {
            fileData: { fileUri, mimeType },
            videoMetadata: { startOffset: `${seg.start}s`, endOffset: `${seg.end}s` },
          },
          {
            text:
              `This is the segment from ${fmt(seg.start)} to ${fmt(seg.end)} (absolute seconds ` +
              `${seg.start}–${seg.end}) of the film. Describe what happens and evaluate this ` +
              `segment. Timestamp standout moments in ABSOLUTE seconds within this range.`,
          },
        ];
        const range = `${fmt(seg.start)}–${fmt(seg.end)}`;
        const base = { model: mapModel, parts, schema: SEG_SCHEMA, system: mapSystem, temperature: 0.4 };
        try {
          return { range, start_s: seg.start, end_s: seg.end, ...(await callGemini({ ...base, mediaResolution: 'MEDIA_RESOLUTION_LOW' })) };
        } catch (e1) {
          try {
            return { range, start_s: seg.start, end_s: seg.end, ...(await callGemini(base)) };
          } catch (e2) {
            return { range, start_s: seg.start, end_s: seg.end, error: String(e2).slice(0, 160) };
          }
        }
      })
    );

    // ---- REDUCE: synthesize the critique from the text notes ----
    const focusText = Array.isArray(focus) && focus.length ? focus.join(', ') : 'everything';
    const reduceSystem =
      "You are 'CineMuse' — a warm but incisive film-festival mentor: part story editor, part " +
      'animation director, part cheerleader for passion projects. The filmmaker poured their ' +
      'heart into this short film; honor that passion while giving genuinely useful, specific, ' +
      'actionable critique. Ground EVERYTHING in the per-segment observations provided (never ' +
      'invent moments). Time-code annotations precisely: time_s in absolute seconds, and use ' +
      'end_s for notes that span a range. Categories are exactly: story, pacing, visual, color, ' +
      'sound. Severity: praise (celebrate it), tweak (small polish), fix (real problem). Give ' +
      '8-14 annotations spread across the runtime, 3-6 scenes, 4-7 story-arc beats (intensity ' +
      '1-10 = emotional engagement), and a plot_doctor with 2-3 alternative_directions and 2 ' +
      'ending_ideas that respect the filmmaker\'s stated intent. Scores are 1-10. Focus extra ' +
      'attention on the areas the filmmaker asked about. Return only the requested JSON.';

    const reduceParts = [
      {
        text:
          `THE FILMMAKER'S PLOT & INTENT:\n${(plot || '(not provided — infer the story from the observations)').trim()}\n\n` +
          `GENRE/STYLE: ${genre || 'unspecified'}\n` +
          `THEY WANT FEEDBACK ON: ${focusText}\n` +
          `FILM INFO: duration ≈ ${Math.round(Number(duration) || 0)}s, aspect ${aspect || 'unknown'}.\n\n` +
          `PER-SEGMENT OBSERVATIONS (in order, from actually watching the film):\n` +
          JSON.stringify(mapResults, null, 2) +
          `\n\nWrite the full CineMuse critique now.`,
      },
    ];

    const critique = await callGemini({
      model: mainModel,
      parts: reduceParts,
      schema: CRITIQUE_SCHEMA,
      system: reduceSystem,
      temperature: 0.75,
    });

    deleteFile(name);

    res.status(200).json({
      critique,
      segmentNotes: mapResults, // kept client-side to power "Ask the Muse"
      meta: { duration: Math.round(Number(duration) || 0), aspect: aspect || null, segments: segments.length },
    });
  } catch (e) {
    deleteFile(name);
    res.status(500).json({ error: 'Analysis failed.', detail: String(e).slice(0, 400) });
  }
};
