import './style.css';
import { Player } from './player';
import { buildDoc, rawFromPlainText, type BuiltDoc, type RawPage } from './text';
import * as db from './db';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const els = {
  home: $('home'),
  reader: $('reader'),
  player: $('player'),
  openBtn: $('open-btn'),
  fileInput: $<HTMLInputElement>('file-input'),
  pasteToggle: $('paste-toggle'),
  pasteBox: $('paste-box'),
  pasteText: $<HTMLTextAreaElement>('paste-text'),
  pasteGo: $('paste-go'),
  homeMsg: $('home-msg'),
  recent: $('recent'),
  recentList: $('recent-list'),
  homeBtn: $('home-btn'),
  title: $('doc-title'),
  pageSelect: $<HTMLSelectElement>('page-select'),
  optJunk: $<HTMLInputElement>('opt-junk'),
  optPron: $<HTMLInputElement>('opt-pron'),
  column: $('column'),
  backToCurrent: $('back-to-current'),
  engineStatus: $('engine-status'),
  engineText: $('engine-text'),
  engineBar: $('engine-bar'),
  engineFill: $('engine-fill'),
  engineRetry: $('engine-retry'),
  voiceSelect: $<HTMLSelectElement>('voice-select'),
  previewBtn: $<HTMLButtonElement>('preview-btn'),
  prevBtn: $('prev-btn'),
  playBtn: $('play-btn'),
  nextBtn: $('next-btn'),
  speed: $<HTMLInputElement>('speed'),
  speedVal: $('speed-val'),
  volume: $<HTMLInputElement>('volume'),
  docProgress: $('doc-progress'),
  drop: $('drop-overlay'),
  busy: $('busy'),
  busyText: $('busy-text'),
};

const player = new Player();
(window as any).player = player; // handy for debugging in the console

interface OpenDoc {
  meta: db.DocMeta;
  pages: RawPage[];
  built: BuiltDoc;
}
let doc: OpenDoc | null = null;
let dropJunk = true;

// ---------------- settings ----------------

async function loadSettings() {
  const [voice, rate, volume, pron, junk] = await Promise.all([
    db.getSetting<string>('voice'),
    db.getSetting<number>('rate'),
    db.getSetting<number>('volume'),
    db.getSetting<boolean>('pron'),
    db.getSetting<boolean>('dropJunk'),
  ]);
  if (voice) player.voice = voice;
  if (typeof rate === 'number') player.rate = rate;
  if (typeof volume === 'number') player.volume = volume;
  if (typeof pron === 'boolean') player.pron = pron;
  if (typeof junk === 'boolean') dropJunk = junk;
  els.speed.value = String(player.rate);
  els.volume.value = String(player.volume);
  els.optPron.checked = player.pron;
  els.optJunk.checked = dropJunk;
  showSpeed();
  renderVoices();
}

function showSpeed() {
  els.speedVal.textContent = player.rate.toFixed(2) + '×';
}

// ---------------- home screen ----------------

function showHome() {
  player.pause();
  doc = null;
  db.setSetting('lastDoc', null);
  els.reader.hidden = true;
  els.player.hidden = true;
  els.home.hidden = false;
  document.title = 'Study Reader';
  renderRecent();
}

async function renderRecent() {
  const docs = (await db.listDocs()).slice(0, 8);
  els.recent.hidden = docs.length === 0;
  els.recentList.replaceChildren(
    ...docs.map((d) => {
      const li = document.createElement('li');
      const pct = d.total > 1 ? Math.round((d.position / (d.total - 1)) * 100) : 0;
      li.innerHTML = `
        <div class="info">
          <div class="t"></div>
          <div class="sub"><span class="mini"><div style="width:${pct}%"></div></span><span>${pct}% · ${timeAgo(d.updatedAt)}</span></div>
        </div>
        <button class="btn small resume">Resume</button>
        <button class="icon-btn del" title="Remove from Recent" aria-label="Remove from Recent">
          <svg viewBox="0 0 24 24" width="18" height="18"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
        </button>`;
      li.querySelector('.t')!.textContent = d.title;
      li.querySelector('.resume')!.addEventListener('click', () => openStored(d.id));
      li.querySelector('.del')!.addEventListener('click', async () => {
        if (!confirm(`Remove “${d.title}” from Recent? Its saved text and position will be deleted.`)) return;
        await db.deleteDoc(d.id);
        renderRecent();
      });
      return li;
    })
  );
}

function timeAgo(t: number) {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const d = Math.floor(s / 86400);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

function homeMessage(text: string | null) {
  els.homeMsg.hidden = !text;
  els.homeMsg.textContent = text || '';
}

// ---------------- opening documents ----------------

async function openFile(file: File) {
  if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') {
    homeMessage('That file isn’t a PDF. Please choose a .pdf file.');
    return;
  }
  homeMessage(null);
  busy('Opening PDF…');
  try {
    const { extractPdf } = await import('./pdf');
    const data = await file.arrayBuffer();
    const pages = await extractPdf(data, (n, total) => busy(`Reading page ${n} of ${total}…`));
    const chars = pages.reduce((n, p) => n + p.lines.reduce((m, l) => m + l.t.replace(/\s/g, '').length, 0), 0);
    if (chars < Math.max(40, pages.length * 25)) {
      busy(null);
      showHome();
      homeMessage(
        `“${file.name}” doesn’t contain any selectable text — it looks like a scanned PDF (pictures of pages). ` +
          'It needs OCR (text recognition) first. On a Mac you can open it in Preview, or run it through a free OCR tool, then open the new PDF here.'
      );
      return;
    }
    await openPages(file.name.replace(/\.pdf$/i, ''), pages);
  } catch (err: any) {
    console.error(err);
    showHome();
    homeMessage(err?.name === 'PasswordException' ? 'This PDF is password-protected. Please remove the password and try again.' : `Couldn’t read that PDF: ${err?.message || err}`);
  } finally {
    busy(null);
  }
}

async function openPages(title: string, pages: RawPage[]) {
  const fingerprint = pages
    .map((p) => p.lines.map((l) => l.t).join('\n'))
    .join('\f')
    .slice(0, 50000);
  const id = await db.hashText(pages.length + '\n' + fingerprint);
  const existing = await db.getMeta(id);
  const built = buildDoc(pages, { dropJunk });
  if (!built.sentences.length) {
    homeMessage('No readable text was found in that document.');
    return;
  }
  // Re-opening the same file after an app update can change the extracted text (and so its id).
  // Replace the older copy with the same name instead of adding a duplicate, and keep the place.
  const older = existing ? undefined : (await db.listDocs()).find((d) => d.title === title);
  if (older) await db.deleteDoc(older.id);
  const position = Math.min((existing ?? older)?.position ?? 0, built.sentences.length - 1);
  const meta: db.DocMeta = { id, title, updatedAt: Date.now(), position, total: built.sentences.length };
  await db.saveDoc(meta, { id, pages });
  showReader({ meta, pages, built });
}

async function openStored(id: string) {
  const [meta, body] = await Promise.all([db.getMeta(id), db.getBody(id)]);
  if (!meta || !body) {
    homeMessage('That document could not be found. It may have been removed.');
    renderRecent();
    return;
  }
  meta.updatedAt = Date.now();
  db.saveMeta(meta);
  showReader({ meta, pages: body.pages, built: buildDoc(body.pages, { dropJunk }) });
}

function showReader(d: OpenDoc) {
  doc = d;
  homeMessage(null);
  els.home.hidden = true;
  els.reader.hidden = false;
  els.player.hidden = false;
  els.title.textContent = d.meta.title;
  document.title = `${d.meta.title} — Study Reader`;
  db.setSetting('lastDoc', d.meta.id);
  renderColumn(d.built);
  follow = true;
  els.backToCurrent.hidden = true;
  player.ensureEngine();
  player.load(d.built.sentences, d.built.paragraphs, Math.min(d.meta.position, d.built.sentences.length - 1));
  requestAnimationFrame(() => scrollToCurrent(false));
}

// ---------------- reading column ----------------

let spans: HTMLElement[] = [];
let activeSpan: HTMLElement | null = null;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
// Show exponents marked during extraction ("10^23") as real superscripts.
const fmt = (s: string) => esc(s).replace(/\^([-−–+]?\d{1,3})/g, '<sup>$1</sup>');

function renderColumn(b: BuiltDoc) {
  const html: string[] = [];
  let lastPage = 0;
  const pagesWithText: number[] = [];
  for (const p of b.paragraphs) {
    if (p.page !== lastPage) {
      html.push(`<div class="page-mark" id="page-${p.page}">Page ${p.page}</div>`);
      pagesWithText.push(p.page);
      lastPage = p.page;
    }
    const inner: string[] = [];
    for (let i = p.first; i <= p.last; i++) inner.push(`<span class="s" data-i="${i}">${fmt(b.sentences[i].text)}</span>`);
    html.push(p.heading ? `<h3>${inner.join(' ')}</h3>` : `<p>${inner.join(' ')}</p>`);
  }
  els.column.innerHTML = html.join('');
  spans = Array.from(els.column.querySelectorAll<HTMLElement>('.s'));
  activeSpan = null;
  els.pageSelect.replaceChildren(
    ...pagesWithText.map((n) => {
      const o = document.createElement('option');
      o.value = String(n);
      o.textContent = `Page ${n} of ${b.pageCount}`;
      return o;
    })
  );
}

els.column.addEventListener('click', (e) => {
  const s = (e.target as HTMLElement).closest<HTMLElement>('.s');
  if (!s) return;
  if (window.getSelection()?.toString()) return; // let people select text
  follow = true;
  els.backToCurrent.hidden = true;
  player.seek(+s.dataset.i!);
  if (!player.playing) player.play();
});

els.pageSelect.addEventListener('change', () => {
  follow = true;
  els.backToCurrent.hidden = true;
  player.seek(player.firstOfPage(+els.pageSelect.value));
  scrollToCurrent(false);
});

// Auto-scroll that politely stops when you scroll yourself.
let follow = true;
let programmatic = false;
let programmaticTimer = 0;

function scrollToCurrent(smooth = true) {
  if (!activeSpan) return;
  programmatic = true;
  clearTimeout(programmaticTimer);
  programmaticTimer = window.setTimeout(() => (programmatic = false), smooth ? 1200 : 120);
  activeSpan.scrollIntoView({ block: 'center', behavior: smooth ? 'smooth' : 'auto' });
}

function userScrolled() {
  if (els.reader.hidden || !follow) return;
  follow = false;
  els.backToCurrent.hidden = false;
}
window.addEventListener('wheel', userScrolled, { passive: true });
window.addEventListener('touchmove', userScrolled, { passive: true });
window.addEventListener('scroll', () => {
  if (!programmatic) userScrolled();
});
window.addEventListener('scrollend', () => {
  clearTimeout(programmaticTimer);
  programmaticTimer = window.setTimeout(() => (programmatic = false), 50);
});
els.backToCurrent.addEventListener('click', () => {
  follow = true;
  els.backToCurrent.hidden = true;
  scrollToCurrent(true);
});

function needsScroll(el: HTMLElement) {
  const r = el.getBoundingClientRect();
  const top = 70;
  const bottom = window.innerHeight - els.player.offsetHeight - 40;
  return r.top < top || r.bottom > top + (bottom - top) * 0.7;
}

player.onIndex = (i) => {
  activeSpan?.classList.remove('on');
  activeSpan = spans[i] || null;
  activeSpan?.classList.add('on');
  if (activeSpan && follow && needsScroll(activeSpan)) scrollToCurrent(true);
  const page = player.pageOf(i);
  if (els.pageSelect.value !== String(page)) els.pageSelect.value = String(page);
  const total = player.sentences.length;
  els.docProgress.style.width = total > 1 ? `${(i / (total - 1)) * 100}%` : '0';
  if (doc) {
    doc.meta.position = i;
    doc.meta.updatedAt = Date.now();
    db.saveMeta(doc.meta);
  }
};

// ---------------- player bar ----------------

player.onChange = () => {
  els.playBtn.classList.toggle('playing', player.playing);
  els.playBtn.classList.toggle('buffering', player.playing && player.buffering);
  els.playBtn.setAttribute('aria-label', player.playing ? 'Pause' : 'Play');
  els.playBtn.title = player.playing ? 'Pause (Space)' : 'Play (Space)';
  els.previewBtn.textContent = player.previewing ? 'Loading…' : 'Preview';
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = player.playing ? 'playing' : 'paused';
};

const MB = (n: number) => (n / 1048576).toFixed(0);

player.onEngine = () => {
  const e = player.engine;
  const st = els.engineStatus;
  st.classList.remove('warn');
  els.engineBar.classList.remove('indeterminate');
  if (e.kind === 'downloading') {
    st.hidden = false;
    els.engineBar.hidden = false;
    if (e.total > 0) {
      const pct = Math.min(100, (e.loaded / e.total) * 100);
      els.engineText.textContent =
        pct >= 99.9 ? 'Loading voice…' : `Downloading voice model — ${MB(e.loaded)} of ${MB(e.total)} MB (one time only; it’s saved for next time)`;
      els.engineFill.style.width = pct + '%';
    } else {
      els.engineText.textContent = 'Loading voice…';
      els.engineBar.classList.add('indeterminate');
    }
  } else if (e.kind === 'warming') {
    st.hidden = false;
    els.engineBar.hidden = false;
    els.engineBar.classList.add('indeterminate');
    els.engineText.textContent = 'Loading voice…';
  } else if (e.kind === 'fallback') {
    st.hidden = false;
    st.classList.add('warn');
    els.engineBar.hidden = true;
    const network = /fetch|network|load|download|connect/i.test(e.reason);
    els.engineText.textContent = network
      ? 'The natural voice couldn’t be downloaded (are you offline?). Using your browser’s built-in voice for now — it will sound more robotic.'
      : 'The natural voice can’t run in this browser, so your browser’s built-in voice is being used instead. It will sound more robotic. For the best voice, use the latest Chrome or Edge.';
    els.engineRetry.hidden = false;
    console.warn('Fallback reason:', e.reason);
  } else {
    st.hidden = true;
  }
  if (e.kind !== 'fallback') els.engineRetry.hidden = true;
  renderVoices();
};

function renderVoices() {
  const sel = els.voiceSelect;
  const list = player.voices.length ? player.voices : [{ id: player.voice || 'af_heart', name: 'Heart', language: 'en-us', gender: 'Female' }];
  const groups = new Map<string, HTMLOptGroupElement>();
  sel.replaceChildren();
  for (const v of list) {
    const lang = v.language.toLowerCase();
    const label = player.usingBrowserVoice ? 'Browser voices' : lang === 'en-gb' ? 'British English' : 'American English';
    let g = groups.get(label);
    if (!g) {
      g = document.createElement('optgroup');
      g.label = label;
      groups.set(label, g);
      sel.append(g);
    }
    const o = document.createElement('option');
    o.value = v.id;
    o.textContent = player.usingBrowserVoice ? v.name : `${v.name}${v.gender ? ` (${v.gender[0]})` : ''}${v.id === 'af_heart' ? ' ★' : ''}`;
    g.append(o);
  }
  sel.value = player.voice;
}

els.voiceSelect.addEventListener('change', () => {
  player.setVoice(els.voiceSelect.value);
  db.setSetting('voice', player.voice);
});
els.previewBtn.addEventListener('click', () => {
  if (player.previewing) player.stopPreview();
  else player.preview();
});
els.playBtn.addEventListener('click', () => player.toggle());
els.prevBtn.addEventListener('click', () => player.prev());
els.nextBtn.addEventListener('click', () => player.next());
els.speed.addEventListener('input', () => {
  player.setRate(+els.speed.value);
  showSpeed();
  db.setSetting('rate', player.rate);
});
els.volume.addEventListener('input', () => {
  player.setVolume(+els.volume.value);
  db.setSetting('volume', player.volume);
});
els.optPron.addEventListener('change', () => {
  player.setPronunciation(els.optPron.checked);
  db.setSetting('pron', player.pron);
});
els.optJunk.addEventListener('change', () => {
  dropJunk = els.optJunk.checked;
  db.setSetting('dropJunk', dropJunk);
  if (!doc) return;
  // Rebuild the text and keep our place by matching the current sentence.
  const curText = player.sentences[player.index]?.text;
  const frac = player.index / Math.max(1, player.sentences.length - 1);
  const built = buildDoc(doc.pages, { dropJunk });
  let idx = built.sentences.findIndex((s) => s.text === curText);
  if (idx < 0) idx = Math.round(frac * (built.sentences.length - 1));
  doc.built = built;
  doc.meta.total = built.sentences.length;
  renderColumn(built);
  player.reload(built.sentences, built.paragraphs, idx);
  scrollToCurrent(false);
});
els.homeBtn.addEventListener('click', showHome);
els.engineRetry.addEventListener('click', () => player.retryEngine());

// ---------------- keyboard ----------------

window.addEventListener('keydown', (e) => {
  if (els.reader.hidden || e.metaKey || e.ctrlKey || e.altKey) return;
  const t = e.target as HTMLElement;
  const typing = t.matches('textarea, input[type=text], input[type=number], select');
  if (typing) return;
  const onRange = t.matches('input[type=range]');
  if (e.code === 'Space') {
    e.preventDefault();
    player.toggle();
  } else if (!onRange && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    e.preventDefault();
    follow = true;
    els.backToCurrent.hidden = true;
    const fwd = e.key === 'ArrowRight';
    if (e.shiftKey) fwd ? player.nextPage() : player.prevPage();
    else fwd ? player.next() : player.prev();
  } else if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(e.key) && !onRange) {
    userScrolled();
  }
});

if ('mediaSession' in navigator) {
  navigator.mediaSession.setActionHandler('play', () => player.play());
  navigator.mediaSession.setActionHandler('pause', () => player.pause());
  navigator.mediaSession.setActionHandler('previoustrack', () => player.prev());
  navigator.mediaSession.setActionHandler('nexttrack', () => player.next());
}

// ---------------- open / drop / paste ----------------

function busy(text: string | null) {
  els.busy.hidden = !text;
  if (text) els.busyText.textContent = text;
}

els.openBtn.addEventListener('click', () => els.fileInput.click());
els.fileInput.addEventListener('change', () => {
  const f = els.fileInput.files?.[0];
  els.fileInput.value = '';
  if (f) openFile(f);
});
els.pasteToggle.addEventListener('click', () => {
  els.pasteBox.hidden = !els.pasteBox.hidden;
  if (!els.pasteBox.hidden) els.pasteText.focus();
});
els.pasteGo.addEventListener('click', () => {
  const text = els.pasteText.value.trim();
  if (!text) {
    els.pasteText.focus();
    return;
  }
  const first = text.split('\n')[0].trim();
  const title = first.length > 60 ? first.slice(0, 57) + '…' : first || 'Pasted text';
  els.pasteText.value = '';
  els.pasteBox.hidden = true;
  openPages(title, rawFromPlainText(text));
});

let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  if (!e.dataTransfer?.types.includes('Files')) return;
  dragDepth++;
  els.drop.hidden = false;
});
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) els.drop.hidden = true;
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  els.drop.hidden = true;
  const f = e.dataTransfer?.files?.[0];
  if (f) {
    player.pause();
    openFile(f);
  }
});

window.addEventListener('pagehide', () => {
  if (doc) db.saveMeta(doc.meta);
});

// ---------------- start ----------------

(async () => {
  await loadSettings();
  const last = await db.getSetting<string>('lastDoc');
  if (last && (await db.getMeta(last))) await openStored(last);
  else showHome();
})();
