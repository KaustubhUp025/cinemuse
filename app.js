/* CineMuse — open demo, no login. State lives in memory + localStorage. */

// ------------------------------------------------------------------
// state + helpers
// ------------------------------------------------------------------
let selectedFile = null;     // File
let selectedMeta = null;     // { duration, aspect }
let selectedThumb = null;    // dataURL (small cover)
let videoURL = null;         // objectURL for the session's video
let critique = null;         // the current critique JSON
let segmentNotes = null;     // raw map-stage notes (context for chat)
let plotText = '';           // her plot/intent (context for chat)
let chatHistory = [];        // [{role:'user'|'muse', text}]
let markerEls = [];          // [{el, cardEl, t}] for sync highlighting

const $ = (id) => document.getElementById(id);
const show = (el) => el && (el.hidden = false);
const hide = (el) => el && (el.hidden = true);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.max(0, Math.round(s)) % 60).padStart(2, '0')}`;

const CATS = {
  story:  { label: 'Story',  color: 'var(--c-story)'  },
  pacing: { label: 'Pacing', color: 'var(--c-pacing)' },
  visual: { label: 'Visual', color: 'var(--c-visual)' },
  color:  { label: 'Color',  color: 'var(--c-color)'  },
  sound:  { label: 'Sound',  color: 'var(--c-sound)'  },
};
const catOf = (c) => CATS[String(c || '').toLowerCase()] || CATS.story;

// severity → SVG shape (secondary encoding so color is never the only signal)
function sevShape(sev, color) {
  const s = String(sev || 'tweak').toLowerCase();
  if (s === 'praise') return `<svg viewBox="0 0 16 16"><path d="M8 1l2 5h5l-4 3.5L12.5 15 8 11.8 3.5 15 5 9.5 1 6h5z" fill="${color}"/></svg>`;
  if (s === 'fix')    return `<svg viewBox="0 0 16 16"><path d="M8 2l7 12H1z" fill="${color}"/></svg>`;
  return `<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="${color}"/></svg>`;
}

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  show(t);
  clearTimeout(t._timer);
  t._timer = setTimeout(() => hide(t), 2800);
}

// ------------------------------------------------------------------
// boot
// ------------------------------------------------------------------
document.addEventListener('DOMContentLoaded', () => {
  wireComposer();
  wireChat();
  renderHistory();
  initMotion();
  $('nav-new').addEventListener('click', () => {
    hide($('results')); hide($('working')); show($('composer'));
    setTimeout(() => $('composer').scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
  });
});

// ------------------------------------------------------------------
// motion layer: spotlight cursor, dust, scroll progress, reveals
// ------------------------------------------------------------------
let revealObserver = null;

function initMotion() {
  // cursor spotlight
  document.addEventListener('pointermove', (e) => {
    document.body.classList.add('has-mouse');
    const l = $('cursor-light');
    l.style.setProperty('--mx', `${e.clientX}px`);
    l.style.setProperty('--my', `${e.clientY}px`);
  }, { passive: true });

  // scroll progress strip
  const sp = $('scroll-progress');
  document.addEventListener('scroll', () => {
    const h = document.documentElement;
    const p = h.scrollTop / Math.max(1, h.scrollHeight - h.clientHeight);
    sp.style.width = `${p * 100}%`;
  }, { passive: true });

  // drifting dust in the projector beam
  const dust = $('dust');
  for (let i = 0; i < 14; i++) {
    const d = document.createElement('i');
    d.style.setProperty('--x', `${Math.random() * 100}%`);
    d.style.setProperty('--dur', `${10 + Math.random() * 14}s`);
    d.style.setProperty('--delay', `${-Math.random() * 20}s`);
    d.style.setProperty('--sway', `${(Math.random() - 0.5) * 90}px`);
    d.style.setProperty('--s', `${0.6 + Math.random() * 1.2}`);
    d.style.setProperty('--o', `${0.25 + Math.random() * 0.4}`);
    dust.appendChild(d);
  }

  // scroll-reveal all panels + masked headlines
  revealObserver = new IntersectionObserver((entries) => {
    for (const en of entries) if (en.isIntersecting) { en.target.classList.add('in'); revealObserver.unobserve(en.target); }
  }, { threshold: 0.12 });
  document.querySelectorAll('.panel').forEach((p) => { p.classList.add('reveal'); revealObserver.observe(p); });
  document.querySelectorAll('.mask').forEach((m) => revealObserver.observe(m));

  // custom cursor: dot snaps, ring trails with lerp; grows over interactives
  const dot = $('cursor-dot'), ring = $('cursor-ring');
  let mx = innerWidth / 2, my = innerHeight / 2, rx = mx, ry = my;
  document.addEventListener('pointermove', (e) => { mx = e.clientX; my = e.clientY; }, { passive: true });
  (function cursorLoop() {
    dot.style.left = `${mx}px`; dot.style.top = `${my}px`;
    rx += (mx - rx) * 0.16; ry += (my - ry) * 0.16;
    ring.style.left = `${rx}px`; ring.style.top = `${ry}px`;
    requestAnimationFrame(cursorLoop);
  })();
  const HOVER_SEL = 'button, a, .dropzone, .fchip, .marker, .anno-card, .scene-card, .hist-item, input, textarea, .arc-dot, video';
  document.addEventListener('pointerover', (e) => { if (e.target.closest(HOVER_SEL)) ring.classList.add('hovering'); }, { passive: true });
  document.addEventListener('pointerout', (e) => { if (e.target.closest(HOVER_SEL)) ring.classList.remove('hovering'); }, { passive: true });

  // magnetic buttons — they lean toward the cursor
  document.querySelectorAll('.magnetic').forEach((b) => {
    b.addEventListener('pointermove', (e) => {
      const r = b.getBoundingClientRect();
      const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
      b.style.transform = `translate(${dx * 0.18}px, ${dy * 0.28}px)`;
    });
    b.addEventListener('pointerleave', () => { b.style.transform = ''; });
  });

  // parallax: step numerals + footer watermark drift with scroll
  const pEls = [...document.querySelectorAll('.step-num, [data-parallax]')];
  let ticking = false;
  document.addEventListener('scroll', () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      const vh = innerHeight;
      for (const el of pEls) {
        const r = el.getBoundingClientRect();
        const p = (r.top + r.height / 2 - vh / 2) / vh; // -0.5..0.5 around center
        el.style.transform = `translateY(${p * -46}px)`;
      }
      ticking = false;
    });
  }, { passive: true });

  // hero CTA → glide down to the screening room
  const cta = $('hero-cta');
  if (cta) cta.addEventListener('click', () => $('composer').scrollIntoView({ behavior: 'smooth', block: 'start' }));

  // connectivity self-test: can this browser reach Google's upload host at all?
  fetch('https://generativelanguage.googleapis.com/v1beta/models', { method: 'GET', signal: AbortSignal.timeout(6000) })
    .catch(() => show($('net-banner'))); // any HTTP status = reachable; only network errors matter
}

function observeReveals(root) {
  if (!revealObserver) return;
  root.querySelectorAll('.panel.reveal:not(.in)').forEach((p) => revealObserver.observe(p));
}

// film-leader countdown during upload/analysis
let leaderTimer = null;
function startLeader() {
  const n = $('leader-num');
  let v = 3;
  stopLeader();
  const tick = () => {
    n.textContent = v;
    n.classList.remove('tick');
    void n.offsetWidth; // restart the punch animation
    n.classList.add('tick');
    v = v === 1 ? 3 : v - 1;
  };
  tick();
  leaderTimer = setInterval(tick, 1050);
}
function stopLeader() { if (leaderTimer) { clearInterval(leaderTimer); leaderTimer = null; } }

// count-up for the big score
function countUp(el, target, ms = 900) {
  const t0 = performance.now();
  const step = (t) => {
    const p = Math.min(1, (t - t0) / ms);
    el.textContent = Math.round(target * (1 - Math.pow(1 - p, 3)));
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// ------------------------------------------------------------------
// composer
// ------------------------------------------------------------------
function wireComposer() {
  const dz = $('dropzone');
  const input = $('file-input');

  dz.addEventListener('click', (e) => { if (e.target.id !== 'clear-file' && !e.target.closest('video')) input.click(); });
  dz.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
  input.addEventListener('change', () => input.files[0] && handleFile(input.files[0]));
  ['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => {
    e.preventDefault(); dz.classList.add('drag'); document.body.classList.add('dimmed');
  }));
  ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => {
    e.preventDefault(); dz.classList.remove('drag'); document.body.classList.remove('dimmed');
  }));
  dz.addEventListener('drop', (e) => { const f = e.dataTransfer.files[0]; if (f) handleFile(f); });
  // dim the house lights when a file is dragged anywhere over the page
  document.addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('dimmed'); });
  ['drop', 'dragleave'].forEach((ev) => document.addEventListener(ev, (e) => {
    if (ev === 'drop') e.preventDefault();
    if (!e.relatedTarget || ev === 'drop') document.body.classList.remove('dimmed');
  }));
  $('clear-file').addEventListener('click', (e) => { e.stopPropagation(); resetFile(); });

  document.querySelectorAll('.fchip').forEach((c) =>
    c.addEventListener('click', () => c.classList.toggle('active')));

  $('analyze-btn').addEventListener('click', runAnalysis);
}

function resetFile() {
  selectedFile = selectedMeta = selectedThumb = null;
  if (videoURL) { URL.revokeObjectURL(videoURL); videoURL = null; }
  $('file-input').value = '';
  const v = $('preview-video');
  if (v.src) { v.removeAttribute('src'); v.load(); }
  hide(v);
  show($('dz-empty')); hide($('dz-preview'));
  $('dropzone').classList.remove('loaded');
  $('sign-text').innerHTML = 'AWAITING&nbsp;PREMIERE';
  $('analyze-btn').disabled = true;
}

async function handleFile(file) {
  if (!file.type.startsWith('video/')) { toast('Please choose a video file 🎞️'); return; }
  if (file.size > 500 * 1024 * 1024) { toast('Demo cap is 500MB — try a compressed export.'); return; }
  selectedFile = file;
  if (videoURL) URL.revokeObjectURL(videoURL);
  videoURL = URL.createObjectURL(file);

  const v = $('preview-video');
  v.src = videoURL;
  show(v);
  hide($('dz-empty')); show($('dz-preview'));

  // the premiere moment: curtains part, the sign lights up
  const dz = $('dropzone');
  requestAnimationFrame(() => dz.classList.add('loaded'));
  $('sign-text').innerHTML = 'NOW&nbsp;SHOWING';
  // show the first frame (no autoplay — the filmmaker presses play)
  v.addEventListener('loadedmetadata', () => { try { v.currentTime = 0.1; } catch { /* fine */ } }, { once: true });
  // make sure the whole screen is in view after the file picker closes
  setTimeout(() => dz.scrollIntoView({ behavior: 'smooth', block: 'center' }), 350);

  const meta = await extractMeta(file);
  if (meta.duration > 12 * 60) { toast('Demo cap is 12 minutes — trim or export a cutdown.'); resetFile(); return; }
  selectedMeta = { duration: meta.duration, aspect: meta.aspect };
  selectedThumb = meta.thumb || null;
  $('meta-duration').textContent = meta.duration ? `⏱ ${fmt(meta.duration)}` : '⏱ —';
  $('meta-aspect').textContent = meta.aspect ? `📐 ${meta.aspect}` : '';
  $('analyze-btn').disabled = false;
}

function extractMeta(file) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.preload = 'metadata'; v.muted = true; v.playsInline = true;
    const url = URL.createObjectURL(file);
    v.src = url;
    const meta = { duration: 0, aspect: '', thumb: null };
    const done = () => { URL.revokeObjectURL(url); resolve(meta); };
    const fail = setTimeout(done, 7000);
    v.onloadedmetadata = () => {
      meta.duration = Math.round(v.duration || 0);
      if (v.videoWidth && v.videoHeight) meta.aspect = `${v.videoWidth}×${v.videoHeight}`;
      try { v.currentTime = Math.min(1.2, (v.duration || 2) / 3); } catch { /* not seekable yet */ }
    };
    v.onseeked = () => {
      try {
        const w = 320, scale = Math.min(1, w / (v.videoWidth || w));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round((v.videoWidth || w) * scale));
        c.height = Math.max(1, Math.round((v.videoHeight || w) * scale));
        c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
        meta.thumb = c.toDataURL('image/jpeg', 0.6);
      } catch { /* canvas capture is best-effort */ }
      clearTimeout(fail); done();
    };
    v.onerror = () => { clearTimeout(fail); done(); };
  });
}

// ------------------------------------------------------------------
// analysis flow: direct-to-Google upload -> map-reduce -> render
// ------------------------------------------------------------------
const WORK_MSGS = [
  'Watching your opening frames…',
  'Following the story beats…',
  'Feeling the timing of every cut…',
  'Studying your staging and color…',
  'Listening to the sound design…',
  'Comparing notes across scenes…',
  'Writing your critique with care…',
];

function setProgress(p, title, msg) {
  $('progress-bar').style.width = `${Math.round(p * 100)}%`;
  if (title) $('working-title').textContent = title;
  if (msg) $('working-msg').textContent = msg;
}

async function runAnalysis() {
  if (!selectedFile) return;
  hide($('composer-error'));
  hide($('composer')); hide($('results')); show($('working'));
  startLeader();
  setProgress(0.02, 'Rolling your film…', 'Opening the projector…');

  try {
    // 1) start upload session (server-side — keeps the Gemini key private)
    const startRes = await fetch('/api/video/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mimeType: selectedFile.type, size: selectedFile.size, displayName: selectedFile.name }),
    });
    const start = await startRes.json();
    if (!startRes.ok) throw new Error(start.error || 'Could not start upload.');

    // 2) upload the film DIRECTLY to Google (the session URL is pre-authorized
    //    and CORS-enabled — no key needed, no proxy size limits, real progress).
    //    Flaky networks/DNS get 3 attempts, then small films fall back to a
    //    same-origin relay through our server.
    const directUpload = () => new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', start.uploadUrl);
      xhr.setRequestHeader('X-Goog-Upload-Offset', '0');
      xhr.setRequestHeader('X-Goog-Upload-Command', 'upload, finalize');
      xhr.timeout = 10 * 60 * 1000;
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) {
          const p = e.loaded / e.total;
          setProgress(0.05 + 0.45 * p, null, `Uploading… ${Math.round(p * 100)}%`);
        }
      };
      xhr.onload = () => {
        try {
          const data = JSON.parse(xhr.responseText);
          const file = data.file || data;
          if (xhr.status >= 200 && xhr.status < 300 && file.uri) {
            resolve({ name: file.name, fileUri: file.uri });
          } else reject(new Error(`Upload rejected (${xhr.status}).`));
        } catch { reject(new Error('Upload finished but response was unreadable.')); }
      };
      xhr.ontimeout = () => reject(new Error('Upload timed out.'));
      xhr.onerror = () => reject(new Error('network'));
      xhr.send(selectedFile);
    });

    const RELAY_MAX = 4.4 * 1024 * 1024;
    const canRelay = selectedFile.size <= RELAY_MAX;
    // small films: one direct try, then fall back fast. big films: 3 tries.
    const attempts = canRelay ? 1 : 3;
    let finalInfo = null, lastErr = null;
    for (let attempt = 1; attempt <= attempts && !finalInfo; attempt++) {
      try {
        finalInfo = await directUpload();
      } catch (e) {
        lastErr = e;
        if (attempt < attempts) {
          setProgress(0.06, null, `Connection hiccup — retrying (${attempt + 1}/${attempts})…`);
          await new Promise((r) => setTimeout(r, 1200 * attempt));
        }
      }
    }
    if (!finalInfo && canRelay) {
      // same-origin fallback: our server forwards the whole film to Google.
      // Use a FRESH session — the failed direct attempts may have left the old
      // one mid-upload, which would reject a restart at offset 0.
      setProgress(0.1, null, 'Trying the studio back door…');
      const s2Res = await fetch('/api/video/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mimeType: selectedFile.type, size: selectedFile.size, displayName: selectedFile.name }),
      });
      const s2 = await s2Res.json();
      if (!s2Res.ok) throw new Error(s2.error || 'Could not start relay upload.');
      const rr = await fetch(`/api/video/relay?uploadUrl=${encodeURIComponent(s2.uploadUrl)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: selectedFile,
      });
      const rj = await rr.json();
      if (rr.ok && rj.fileUri) finalInfo = rj;
      else lastErr = new Error([rj.error, rj.detail].filter(Boolean).join(' — ') || 'Relay failed.');
    }
    if (!finalInfo?.fileUri) {
      throw new Error(
        lastErr && lastErr.message === 'network'
          ? 'Your network blocked the upload — office networks often stop large file uploads (DLP/proxy). Films under ~4MB go through our relay instead, or switch to a hotspot/home network.'
          : (lastErr?.message || 'Upload did not finish.')
      );
    }

    // 3) analyze
    setProgress(0.55, 'The muse is watching…', WORK_MSGS[0]);
    let mi = 0;
    const msgTimer = setInterval(() => {
      mi = (mi + 1) % WORK_MSGS.length;
      setProgress(Math.min(0.94, 0.55 + 0.06 * mi + Math.random() * 0.02), null, WORK_MSGS[mi]);
    }, 3200);

    plotText = $('plot-input').value.trim();
    const focus = [...document.querySelectorAll('.fchip.active')].map((c) => c.dataset.v);
    const aRes = await fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: finalInfo.name, fileUri: finalInfo.fileUri, mimeType: selectedFile.type,
        duration: selectedMeta?.duration || 0, aspect: selectedMeta?.aspect || null,
        plot: plotText, focus, genre: $('genre-input').value.trim(),
      }),
    });
    clearInterval(msgTimer);
    const aJson = await aRes.json();
    if (!aRes.ok) throw new Error(aJson.detail || aJson.error || 'Analysis failed.');

    setProgress(1, 'Lights up ✨', 'Here is your critique…');
    critique = aJson.critique;
    segmentNotes = aJson.segmentNotes || [];
    chatHistory = [];

    saveSession();
    renderResults(true);
    stopLeader();
    hide($('working'));
    show($('results'));
    observeReveals($('results'));
    // land the filmmaker on their results, not the top of the page
    setTimeout(() => $('results').scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
  } catch (e) {
    stopLeader();
    hide($('working')); show($('composer'));
    const err = $('composer-error');
    err.textContent = '🎬 ' + (e.message || 'Something went wrong — try again.');
    show(err);
  }
}

// ------------------------------------------------------------------
// results rendering
// ------------------------------------------------------------------
function seek(t) {
  const v = $('main-video');
  if (!v.src) return;
  v.currentTime = Math.max(0, t);
  v.play().catch(() => {});
}

function renderResults(hasVideo) {
  const c = critique;
  if (!c) return;
  const dur = Math.max(1, selectedMeta?.duration || c.scenes?.at(-1)?.end_s || 60);

  // hero — animate the ring fill + count the score up
  const score = Number(c.overall_score) || 0;
  const ring = $('overall-ring');
  ring.style.setProperty('--v', 0);
  let rv = 0;
  const ringStep = () => { rv = Math.min(score * 10, rv + 2.5); ring.style.setProperty('--v', rv); if (rv < score * 10) requestAnimationFrame(ringStep); };
  requestAnimationFrame(ringStep);
  countUp($('overall-score'), score);
  $('r-logline').textContent = `“${c.logline_read || ''}”`;
  $('r-impression').textContent = c.first_impression || '';

  // player
  const v = $('main-video');
  if (hasVideo && videoURL) {
    v.src = videoURL; show(v); hide($('no-video-note'));
  } else {
    v.removeAttribute('src'); v.load(); hide(v); show($('no-video-note'));
  }

  renderTimeline(c.annotations || [], dur, hasVideo);
  renderScenes(c.scenes || [], hasVideo);
  renderArc(c.story_arc || [], dur, hasVideo);
  renderCraft(c.scores || {});
  renderDoctor(c.plot_doctor || {});
  $('quick-wins').innerHTML = (c.quick_wins || []).map((w) => `<li>${esc(w)}</li>`).join('');
  $('r-encourage').textContent = c.encouragement || '';
  $('chat-log').innerHTML = `<div class="msg muse">I just watched your film — every frame of it. Ask me anything: a moment, a fix, a rewrite. 🎬</div>`;

  // playback sync
  v.ontimeupdate = () => {
    const p = v.duration ? v.currentTime / v.duration : 0;
    $('timeline-progress').style.width = `${p * 100}%`;
    let active = null;
    for (const m of markerEls) if (v.currentTime >= m.t - 0.4 && v.currentTime <= m.t + 3.2) active = m;
    markerEls.forEach((m) => {
      m.el.classList.toggle('active', m === active);
      m.cardEl.classList.toggle('active', m === active);
    });
  };
}

function renderTimeline(annos, dur, hasVideo) {
  const tl = $('anno-timeline');
  const cards = $('anno-cards');
  tl.querySelectorAll('.marker, .mspan').forEach((n) => n.remove());
  cards.innerHTML = '';
  markerEls = [];

  const sorted = [...annos].sort((a, b) => (a.time_s || 0) - (b.time_s || 0));

  let mi = 0;
  for (const a of sorted) {
    const cat = catOf(a.category);
    const t = Math.min(dur, Math.max(0, Number(a.time_s) || 0));
    const pct = (t / dur) * 100;

    // range span
    if (a.end_s && a.end_s > t) {
      const span = document.createElement('div');
      span.className = 'mspan';
      span.style.left = `${pct}%`;
      span.style.width = `${Math.min(100 - pct, ((a.end_s - t) / dur) * 100)}%`;
      span.style.background = cat.color;
      tl.appendChild(span);
    }

    // marker
    const m = document.createElement('button');
    m.className = 'marker';
    m.style.left = `${pct}%`;
    m.style.setProperty('--d', `${0.25 + mi * 0.08}s`);
    m.innerHTML = sevShape(a.severity, cat.color);
    m.title = `${fmt(t)} · ${cat.label} · ${a.severity}`;
    m.setAttribute('aria-label', m.title);
    tl.appendChild(m);

    // card
    const card = document.createElement('div');
    card.className = 'anno-card';
    card.style.setProperty('--cat', cat.color);
    card.style.setProperty('--d', `${0.15 + mi * 0.06}s`);
    mi++;
    card.innerHTML =
      `<span class="anno-time">${fmt(t)}${a.end_s ? '–' + fmt(a.end_s) : ''}</span>` +
      `<div class="anno-body"><div class="anno-note">${esc(a.note)}<span class="anno-tag">${esc(cat.label)} · ${esc(a.severity)}</span></div>` +
      (a.suggestion ? `<div class="anno-sugg"><b>Try:</b> ${esc(a.suggestion)}</div>` : '') + `</div>`;
    cards.appendChild(card);

    const jump = () => { seek(t); card.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); };
    m.addEventListener('click', jump);
    card.addEventListener('click', () => seek(t));
    markerEls.push({ el: m, cardEl: card, t });
  }

  // click empty track → proportional seek
  tl.addEventListener('click', (e) => {
    if (e.target.closest('.marker')) return;
    const r = tl.getBoundingClientRect();
    seek(((e.clientX - r.left) / r.width) * dur);
  });

  // legend: category colors + severity shapes
  $('cat-legend').innerHTML =
    Object.values(CATS).map((c) => `<span class="li"><span class="sw" style="background:${c.color}"></span>${c.label}</span>`).join('') +
    `<span class="li sev">★ praise</span><span class="li sev">● tweak</span><span class="li sev">▲ fix</span>` +
    (hasVideo ? '' : `<span class="li sev">(seek disabled — saved screening)</span>`);
}

// scene thumbnails: captured client-side from the local file, sequentially
async function renderScenes(scenes, hasVideo) {
  const strip = $('scene-strip');
  strip.innerHTML = '';
  const els = scenes.map((s, i) => {
    const el = document.createElement('div');
    el.className = 'scene-card';
    el.style.setProperty('--d', `${0.1 + i * 0.12}s`);
    el.innerHTML =
      `<img class="scene-thumb" alt="" src="${selectedThumb || ''}" />` +
      `<div class="scene-body"><p class="scene-title">${esc(s.title)}</p>` +
      `<span class="scene-time">${fmt(s.start_s)} – ${fmt(s.end_s)}</span>` +
      `<p class="scene-sum">${esc(s.summary)}</p>` +
      (s.works ? `<p class="scene-note works">✦ ${esc(s.works)}</p>` : '') +
      (s.improve ? `<p class="scene-note improve">✎ ${esc(s.improve)}</p>` : '') + `</div>`;
    el.addEventListener('click', () => seek(s.start_s));
    strip.appendChild(el);
    return el;
  });

  if (!hasVideo || !videoURL || !scenes.length) return;
  // sequential captures on one hidden element
  const v = document.createElement('video');
  v.muted = true; v.playsInline = true; v.preload = 'auto';
  v.src = videoURL;
  await new Promise((r) => { v.onloadedmetadata = r; v.onerror = r; setTimeout(r, 5000); });
  for (let i = 0; i < scenes.length; i++) {
    const t = Math.min((v.duration || 1) - 0.1, (scenes[i].start_s || 0) + 0.4);
    const ok = await new Promise((r) => {
      const to = setTimeout(() => r(false), 3000);
      v.onseeked = () => { clearTimeout(to); r(true); };
      try { v.currentTime = Math.max(0, t); } catch { clearTimeout(to); r(false); }
    });
    if (!ok) continue;
    try {
      const w = 300, scale = Math.min(1, w / (v.videoWidth || w));
      const cv = document.createElement('canvas');
      cv.width = Math.round((v.videoWidth || w) * scale);
      cv.height = Math.round((v.videoHeight || 169) * scale);
      cv.getContext('2d').drawImage(v, 0, 0, cv.width, cv.height);
      els[i].querySelector('.scene-thumb').src = cv.toDataURL('image/jpeg', 0.6);
    } catch { /* keep cover thumb */ }
  }
}

// story arc — single gold series, 2px line, ≥8px markers, hover tooltip, click to seek
function renderArc(arc, dur, hasVideo) {
  const wrap = $('arc-chart');
  wrap.innerHTML = '';
  if (!arc.length) { wrap.innerHTML = '<p class="muted tiny">No arc data.</p>'; return; }

  const W = 720, H = 220, PAD = { l: 34, r: 16, t: 18, b: 30 };
  const pts = arc.map((b) => ({
    x: PAD.l + ((Math.min(dur, Math.max(0, b.time_s)) / dur) * (W - PAD.l - PAD.r)),
    y: PAD.t + (1 - (Math.min(10, Math.max(1, b.intensity)) - 1) / 9) * (H - PAD.t - PAD.b),
    b,
  }));

  // smooth-ish path
  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 1; i < pts.length; i++) {
    const p0 = pts[i - 1], p1 = pts[i], mx = (p0.x + p1.x) / 2;
    d += ` C ${mx} ${p0.y}, ${mx} ${p1.y}, ${p1.x} ${p1.y}`;
  }

  const grid = [1, 4, 7, 10].map((v) => {
    const y = PAD.t + (1 - (v - 1) / 9) * (H - PAD.t - PAD.b);
    return `<line x1="${PAD.l}" y1="${y}" x2="${W - PAD.r}" y2="${y}" stroke="rgba(245,179,66,.09)" stroke-width="1"/>` +
           `<text x="${PAD.l - 8}" y="${y + 4}" text-anchor="end" font-size="10" fill="#6e6353">${v}</text>`;
  }).join('');

  const area = `${d} L ${pts.at(-1).x} ${H - PAD.b} L ${pts[0].x} ${H - PAD.b} Z`;

  wrap.innerHTML =
    `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Emotional intensity across the film">
      ${grid}
      <path d="${area}" fill="rgba(245,179,66,.08)"/>
      <path class="arc-line" d="${d}" fill="none" stroke="#f5b342" stroke-width="2"/>
      ${pts.map((p, i) =>
        `<circle class="arc-dot" data-i="${i}" style="--d:${0.5 + i * 0.14}s" cx="${p.x}" cy="${p.y}" r="6" fill="#c07c0a" stroke="#16130f" stroke-width="2"/>`
      ).join('')}
      <text x="${PAD.l}" y="${H - 8}" font-size="10" fill="#6e6353">0:00</text>
      <text x="${W - PAD.r}" y="${H - 8}" text-anchor="end" font-size="10" fill="#6e6353">${fmt(dur)}</text>
    </svg>
    <div class="arc-tip" id="arc-tip"></div>`;

  // the line draws itself when the chart scrolls into view
  const line = wrap.querySelector('.arc-line');
  try { line.style.setProperty('--len', Math.ceil(line.getTotalLength())); } catch { /* keep fallback */ }
  wrap.classList.remove('drawn');
  new IntersectionObserver((es, ob) => {
    if (es.some((e) => e.isIntersecting)) { wrap.classList.add('drawn'); ob.disconnect(); }
  }, { threshold: 0.3 }).observe(wrap);

  const tip = $('arc-tip');
  wrap.querySelectorAll('.arc-dot').forEach((dot) => {
    const p = pts[Number(dot.dataset.i)];
    dot.addEventListener('mouseenter', () => {
      tip.innerHTML = `<b>${esc(p.b.beat)} · ${fmt(p.b.time_s)}</b>${esc(p.b.note || '')}<br><span class="muted">intensity ${esc(p.b.intensity)}/10</span>`;
      const wr = wrap.getBoundingClientRect();
      const sx = wr.width / W;
      tip.style.left = `${Math.min(wr.width - 250, Math.max(0, p.x * sx - 60))}px`;
      tip.style.top = `${p.y * sx - 8}px`;
      tip.classList.add('show');
    });
    dot.addEventListener('mouseleave', () => tip.classList.remove('show'));
    if (hasVideo) dot.addEventListener('click', () => seek(p.b.time_s));
  });
}

function renderCraft(scores) {
  const rows = [
    ['Story & Plot', scores.story, 'var(--c-story)'],
    ['Pacing & Timing', scores.pacing, 'var(--c-pacing)'],
    ['Visual Craft', scores.visual_craft, 'var(--c-visual)'],
    ['Composition & Color', scores.composition_color, 'var(--c-color)'],
    ['Sound & Music', scores.sound, 'var(--c-sound)'],
  ];
  $('craft-scores').innerHTML = rows.map(([name, val, color]) => `
    <div class="craft" style="--cat:${color}">
      <div class="craft-top"><span class="craft-name">${name}</span><span class="craft-score">${esc(val ?? '–')}/10</span></div>
      <div class="meter"><i data-w="${(Number(val) || 0) * 10}"></i></div>
    </div>`).join('');
  requestAnimationFrame(() =>
    $('craft-scores').querySelectorAll('.meter i').forEach((i) => { i.style.width = `${i.dataset.w}%`; }));
}

function renderDoctor(dr) {
  $('plot-doctor').innerHTML =
    (dr.stakes ? `<div class="dr-stakes"><b>The stakes, as I read them:</b> ${esc(dr.stakes)}</div>` : '') +
    `<div class="dr-grid">
      <div class="dr-card"><h4>🧭 Alternative directions</h4><ul>${(dr.alternative_directions || []).map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>
      <div class="dr-card"><h4>🎭 Ending ideas</h4><ul>${(dr.ending_ideas || []).map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>
    </div>` +
    (dr.what_to_cut ? `<p class="dr-cut"><b>Consider cutting:</b> ${esc(dr.what_to_cut)}</p>` : '');
}

// ------------------------------------------------------------------
// Ask the Muse
// ------------------------------------------------------------------
function wireChat() {
  $('chat-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = $('chat-input').value.trim();
    if (!q || !critique) return;
    $('chat-input').value = '';
    const log = $('chat-log');
    log.insertAdjacentHTML('beforeend', `<div class="msg user">${esc(q)}</div>`);
    log.insertAdjacentHTML('beforeend', `<div class="msg muse thinking">the muse is thinking…</div>`);
    log.scrollTop = log.scrollHeight;
    const thinking = log.lastElementChild;
    $('chat-send').disabled = true;

    try {
      const summary =
        `Overall ${critique.overall_score}/10. Scores: ${JSON.stringify(critique.scores)}. ` +
        `${critique.first_impression || ''} Plot doctor stakes: ${critique.plot_doctor?.stakes || ''}`;
      const r = await fetch('/api/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: q, plot: plotText, segmentNotes, critiqueSummary: summary, history: chatHistory }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'The muse got distracted.');
      thinking.classList.remove('thinking');
      thinking.textContent = j.answer;
      chatHistory.push({ role: 'user', text: q }, { role: 'muse', text: j.answer });
      if (chatHistory.length > 12) chatHistory = chatHistory.slice(-12);
    } catch (err) {
      thinking.classList.remove('thinking');
      thinking.textContent = '💔 ' + err.message;
    } finally {
      $('chat-send').disabled = false;
      log.scrollTop = log.scrollHeight;
    }
  });
}

// ------------------------------------------------------------------
// localStorage sessions ("My screening room")
// ------------------------------------------------------------------
const LS_KEY = 'cinemuse_sessions_v1';

function loadSessions() {
  try { return JSON.parse(localStorage.getItem(LS_KEY)) || []; } catch { return []; }
}

function saveSession() {
  try {
    const sessions = loadSessions();
    sessions.unshift({
      id: Date.now(),
      ts: new Date().toISOString(),
      title: (plotText || critique.logline_read || 'Untitled film').slice(0, 70),
      critique, segmentNotes,
      meta: selectedMeta, thumb: selectedThumb, plot: plotText,
    });
    // keep localStorage under control
    while (sessions.length > 6) sessions.pop();
    localStorage.setItem(LS_KEY, JSON.stringify(sessions));
  } catch { /* quota exceeded — drop oldest and retry once */
    try {
      const sessions = loadSessions().slice(0, 2);
      localStorage.setItem(LS_KEY, JSON.stringify(sessions));
    } catch { /* give up quietly */ }
  }
  renderHistory();
}

function renderHistory() {
  const sessions = loadSessions();
  const panel = $('history-panel');
  if (!sessions.length) { hide(panel); return; }
  show(panel);
  const list = $('history-list');
  list.innerHTML = '';
  for (const s of sessions) {
    const el = document.createElement('div');
    el.className = 'hist-item';
    const date = new Date(s.ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    el.innerHTML =
      `<img class="hist-thumb" alt="" src="${s.thumb || ''}"/>` +
      `<div class="hist-meta"><div class="hist-title">${esc(s.title)}</div><div class="hist-date">${esc(date)}</div></div>` +
      `<div class="hist-score">${esc(s.critique?.overall_score ?? '–')}</div>`;
    el.addEventListener('click', () => {
      critique = s.critique;
      segmentNotes = s.segmentNotes || [];
      plotText = s.plot || '';
      selectedMeta = s.meta || null;
      selectedThumb = s.thumb || null;
      chatHistory = [];
      const sameVideo = false; // saved screenings have no video bytes
      hide($('composer')); hide($('working'));
      renderResults(sameVideo);
      show($('results'));
      observeReveals($('results'));
      setTimeout(() => $('results').scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
    });
    list.appendChild(el);
  }
}
