// Vercel serverless function: the study agent. The Gemini key lives only in the
// GEMINI_API_KEY environment variable (Vercel → Project Settings → Environment Variables).
const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const FALLBACK = process.env.GEMINI_FALLBACK_MODEL || 'gemini-3.8-flash';
// If a model doesn't answer in time (or errors), step DOWN to lighter, faster models first;
// the bigger FALLBACK model is only the last resort. Override with GEMINI_LOWER_MODELS="a,b".
const LOWER = (process.env.GEMINI_LOWER_MODELS || 'gemini-3.1-flash-lite,gemini-2.5-flash-lite').split(',').map(s => s.trim()).filter(Boolean);
const CHAIN = [...new Set([MODEL, ...LOWER, FALLBACK])];
const MAX_BODY_CHARS = 6_000_000;           // ~4.5 MB of base64 file data
const DAILY_LIMIT = 40;                      // questions per visitor per day (best-effort, per warm instance)
const hits = new Map();

const MODES = {
  ask:      'Answer the student\'s question using the study material. If the material does not cover it, say so, then give a short general explanation clearly marked as outside the material.',
  summary:  'Summarise the study material for revision: a one-paragraph overview, then the key points as short bullets, then 3 likely exam questions.',
  quiz:     'Write a 5-question quiz from the study material (mix of MCQ and short-answer). Number them, put answers and one-line explanations in a section after the questions.',
  cards:    'Create 8 flashcards from the study material as "Q: … / A: …" pairs, most important concepts first.',
  help:     'Chat naturally about anything the user wants — general knowledge, studying, careers, coding, advice, or everyday questions — like a friendly, capable assistant. Be helpful and concise (a short paragraph or a few bullets; plain text, no heavy markdown). When the question is about FacultyConnect, its faculty, office hours, courses, announcements or resources, use the SITE DATA supplied and do not invent details that are not there. Politely decline anything harmful or unsafe.',
  explain:  'Explain the topic in simple words with a small everyday example, then a 3-step recap. Assume the student is seeing it for the first time.'
};

function limited(ip){
  const day = new Date().toISOString().slice(0, 10), k = ip + day;
  const n = (hits.get(k) || 0) + 1; hits.set(k, n);
  if (hits.size > 5000) hits.clear();
  return n > DAILY_LIMIT;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST.' });
  const key = process.env.GEMINI_API_KEY;
  if (!key) return res.status(503).json({ error: 'not_configured' });
  const ip = String(req.headers['x-forwarded-for'] || 'anon').split(',')[0].trim();
  if (limited(ip)) return res.status(429).json({ error: 'You have reached today\'s study-agent limit. Try again tomorrow.' });

  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = null; } }
  if (!b || JSON.stringify(b).length > MAX_BODY_CHARS) return res.status(400).json({ error: 'Request too large or invalid.' });

  const mode = MODES[b.mode] ? b.mode : 'ask';
  const history = Array.isArray(b.history) ? b.history.slice(-8) : [];
  const question = String(b.question || '').slice(0, 2000);
  const sourceText = String(b.text || '').slice(0, 60000);
  const files = (Array.isArray(b.files) ? b.files : []).slice(0, 3)
    .filter(f => f && typeof f.data === 'string' && /^(application\/pdf|image\/(png|jpe?g|webp|gif))$/.test(f.mime));

  const system = mode === 'help' ? ('You are the AI helpdesk assistant inside FacultyConnect, the Thapar Institute faculty directory. ' + MODES.help) : 'You are FacultyConnect\'s study agent for engineering students at Thapar Institute. ' +
    'Teach clearly and honestly. Base answers on the supplied study material, cite the section or page when you can, ' +
    'and never invent facts about the material. Keep answers focused; use short headings and bullets; use plain text math. ' + MODES[mode];

  const parts = [];
  files.forEach(f => parts.push({ inlineData: { mimeType: f.mime, data: f.data } }));
  if (sourceText) parts.push({ text: (mode === 'help' ? 'SITE DATA:\n' : 'STUDY MATERIAL (' + (b.title || 'pasted text') + '):\n') + sourceText });
  if (!files.length && !sourceText) parts.push({ text: '(No study material attached — answer from general knowledge and say so.)' });
  parts.push({ text: 'Student request: ' + (question || 'Go ahead.') });

  const contents = history.filter(h => h && (h.role === 'user' || h.role === 'model') && h.text)
    .map(h => ({ role: h.role, parts: [{ text: String(h.text).slice(0, 4000) }] }));
  contents.push({ role: 'user', parts });

  const fast = mode === 'help';     // helpdesk chat: keep thinking minimal so replies start quickly
  const body = (thinking) => JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents,
    generationConfig: Object.assign({ temperature: 0.4, maxOutputTokens: fast ? 900 : 1800 }, thinking ? { thinkingConfig: { thinkingLevel: 'MINIMAL' } } : {}) });
  const url = (m, stream) => 'https://generativelanguage.googleapis.com/v1beta/models/' + m + (stream ? ':streamGenerateContent?alt=sse' : ':generateContent');
  const post = (m, stream, thinking, signal) => fetch(url(m, stream), { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, body: body(thinking), signal });

  /* ---------- streaming (helpdesk chat): words appear as soon as the model writes them ---------- */
  if (b.stream === true) {
    const open = async (m, firstMs) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), firstMs);       // no first words in time: give up on this model
      try {
        let r = await post(m, true, fast, ctrl.signal);
        if (r.status === 400 && fast) r = await post(m, true, false, ctrl.signal);   // model without thinking levels
        if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error((j.error && j.error.message) || ('HTTP ' + r.status)); }
        const it = sseText(r.body);
        const first = await it.next();
        clearTimeout(timer);
        const cap = setTimeout(() => ctrl.abort(), 50000);
        return { first, it, done: () => clearTimeout(cap) };
      } catch (e) { clearTimeout(timer); throw e; }
    };
    let s = null;
    for (let i = 0; i < CHAIN.length && !s; i++) {             // no first words within a few seconds: next, lighter model
      try { s = await open(CHAIN[i], i === CHAIN.length - 1 ? 15000 : 5000); } catch (e) { s = null; }
    }
    if (!s) return res.status(502).json({ error: 'Could not reach the AI service.' });
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    let wrote = false;
    try {
      if (!s.first.done && s.first.value) { res.write(s.first.value); wrote = true; }
      for (let n = await s.it.next(); !n.done; n = await s.it.next()) { if (n.value) { res.write(n.value); wrote = true; } }
    } catch (e) { /* stream cut off: keep what was sent */ }
    s.done();
    if (!wrote) res.write('I could not produce an answer for that — try rephrasing.');
    return res.end();
  }

  try {
    let r = null;
    const budget = [15000, 11000, 9000, 18000];                 // stays inside Vercel's 60 s limit
    for (let i = 0; i < CHAIN.length; i++) {                   // not responding or erroring: next, lighter model
      const ms = budget[Math.min(i, budget.length - 1)];
      try {
        r = await post(CHAIN[i], false, fast, AbortSignal.timeout(ms));
        if (r.status === 400 && fast) r = await post(CHAIN[i], false, false, AbortSignal.timeout(ms));
      } catch (e) { r = null; }
      if (r && r.ok) break;
    }
    if (!r) return res.status(502).json({ error: 'The AI service is not responding right now — try again in a moment.' });
    const j = await r.json();
    if (!r.ok) return res.status(502).json({ error: (j.error && j.error.message) || 'The AI service returned an error.' });
    const text = (((j.candidates || [])[0] || {}).content || {}).parts;
    const answer = (text || []).filter(p => !p.thought).map(p => p.text || '').join('').trim();
    return res.status(200).json({ answer: answer || 'I could not produce an answer for that — try rephrasing.' });
  } catch (e) {
    return res.status(502).json({ error: 'Could not reach the AI service.' });
  }
};

/* Reads Gemini's server-sent events and yields just the answer text. */
async function* sseText(stream) {
  const reader = stream.getReader(), dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      let j; try { j = JSON.parse(line.slice(5)); } catch (e) { continue; }
      const parts = (((j.candidates || [])[0] || {}).content || {}).parts || [];
      const t = parts.filter(p => !p.thought).map(p => p.text || '').join('');
      if (t) yield t;
    }
  }
}
