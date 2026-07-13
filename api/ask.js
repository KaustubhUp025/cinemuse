// POST /api/ask
// Body: { question, plot, segmentNotes, critiqueSummary, history[] }
// "Ask the Muse" — follow-up Q&A about the analyzed film. Uses the stored
// per-segment observations + critique summary as context, so it answers
// grounded questions WITHOUT re-watching the video (zero video tokens).

const { allow, clientIp, RESTING } = require('./_limiter');

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!allow(clientIp(req), 'ask')) return res.status(429).json(RESTING);

  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(500).json({ error: 'Server is missing GEMINI_API_KEY.' });

  const { question, plot, segmentNotes, critiqueSummary, history } = req.body || {};
  if (!question || !String(question).trim()) return res.status(400).json({ error: 'A question is required.' });

  const model = process.env.GEMINI_MODEL || 'gemini-flash-latest';

  const system =
    "You are 'CineMuse', a warm, sharp film mentor chatting with a filmmaker about the short film " +
    'you just analyzed for them. Answer their question concretely, referencing specific moments ' +
    '(with M:SS timestamps) from the observations when relevant. If they ask for rewrites, pitch ' +
    'ideas that honor their stated intent. If something isn\'t covered by the observations, say so ' +
    'honestly instead of inventing. Keep answers under 180 words, plain text (no markdown headers), ' +
    'encouraging but substantive.';

  const contextText =
    `THE FILM'S PLOT/INTENT:\n${(plot || '(not provided)').slice(0, 2000)}\n\n` +
    `CRITIQUE SUMMARY:\n${(critiqueSummary || '').slice(0, 2500)}\n\n` +
    `PER-SEGMENT OBSERVATIONS FROM WATCHING THE FILM:\n${JSON.stringify(segmentNotes || []).slice(0, 14000)}`;

  // short rolling chat history (client sends last few turns)
  const turns = Array.isArray(history) ? history.slice(-6) : [];
  const contents = [
    { role: 'user', parts: [{ text: contextText }] },
    { role: 'model', parts: [{ text: 'Understood — I have the film fresh in my mind. What would you like to explore?' }] },
    ...turns.map((t) => ({ role: t.role === 'muse' ? 'model' : 'user', parts: [{ text: String(t.text || '').slice(0, 1200) }] })),
    { role: 'user', parts: [{ text: String(question).slice(0, 1200) }] },
  ];

  try {
    // NOTE: on current flash models, "thinking" tokens count against
    // maxOutputTokens — a small cap truncates answers mid-sentence. Give a
    // generous cap and turn thinking off for snappy chat; if the model
    // rejects thinkingConfig, retry once without it.
    const call = (extraCfg) =>
      fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          contents,
          systemInstruction: { parts: [{ text: system }] },
          generationConfig: { temperature: 0.8, maxOutputTokens: 2048, ...extraCfg },
        }),
      });
    let r = await call({ thinkingConfig: { thinkingBudget: 0 } });
    if (!r.ok) r = await call({});
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const msg = j.error?.message || JSON.stringify(j).slice(0, 300);
      return res.status(502).json({ error: 'The muse got distracted.', detail: msg });
    }
    const text = (j.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();
    if (!text) return res.status(502).json({ error: 'The muse had no answer — try rephrasing?' });
    res.status(200).json({ answer: text });
  } catch (e) {
    res.status(500).json({ error: 'Ask failed.', detail: String(e).slice(0, 300) });
  }
};
