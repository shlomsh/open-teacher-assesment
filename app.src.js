// Exam Viewer — runs entirely in the browser (Chrome/Edge). Uses the File System
// Access API to read a teacher-chosen folder of student subfolders locally; nothing
// is uploaded. Mirrors the Node poc/ pipeline (extract + render) for the browser.

'use strict';

const $app = document.getElementById('app');
const $topbar = document.getElementById('topbar');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const PART = { a: 'א', b: 'ב', c: 'ג', d: 'ד', e: 'ה' };

// "Report a problem" links open this Google Form in a new tab. At click time the
// href gains a prefilled "technical details" field (path label, browser, window,
// last error) that the teacher sees and can edit before sending. Never put the
// hash in it: it holds a student id. Empty FEEDBACK_URL = links hidden.
const FEEDBACK_URL = 'https://docs.google.com/forms/d/e/1FAIpQLScpAI4U3_32ZMO4uOshPq0BlMlrDMLCnhAWCB0dmh0VqT0Chw/viewform';
const FEEDBACK_ENTRY = { screen: 'entry.473529581', details: 'entry.1896050969' };
const FEEDBACK_SCREENS = { '/': 'מסך הפתיחה', '/students': 'רשימת התלמידים', '/exam': 'דף תלמיד (בדיקה וציונים)' };
let lastError = '';
const noteError = (e) => { lastError = String(e?.name && e?.message ? `${e.name}: ${e.message}` : e?.message || e || ''); };
function feedbackHref() {
  // Error text can echo file or folder names: blank out quoted bits and digit runs.
  const clean = (s) => s.replace(/(["'«“]).*?["'»”]/g, '…').replace(/\d{3,}/g, '#').slice(0, 300);
  const details = [
    `מסך: ${location.pathname}`,
    `דפדפן: ${navigator.userAgent}`,
    `חלון: ${innerWidth}×${innerHeight}`,
    `גישה לתיקיות: ${'showDirectoryPicker' in window ? 'כן' : 'לא'}`,
    `מותקן כאפליקציה: ${matchMedia('(display-mode: standalone)').matches ? 'כן' : 'לא'}`,
    lastError && `שגיאה אחרונה: ${clean(lastError)}`,
  ].filter(Boolean).join('\n');
  const p = new URLSearchParams({ hl: 'he', usp: 'pp_url' });
  const screen = FEEDBACK_SCREENS[location.pathname];
  if (screen) p.set(FEEDBACK_ENTRY.screen, screen);
  p.set(FEEDBACK_ENTRY.details, details);
  return `${FEEDBACK_URL}?${p}`;
}
const reportLink = (cls = 'report-link', text = 'דיווח על תקלה') => FEEDBACK_URL
  ? `<a class="${cls}" data-report href="${FEEDBACK_URL}?hl=he" target="_blank" rel="noopener noreferrer">${text} ↗</a>` : '';
for (const t of ['pointerdown', 'click']) {
  document.addEventListener(t, (e) => {
    const a = e.target.closest?.('a[data-report]');
    if (a) a.href = feedbackHref();
  }, true);
}
addEventListener('error', (e) => noteError(e.error || e.message));
addEventListener('unhandledrejection', (e) => noteError(e.reason));

let rootHandle = null;          // chosen directory
let students = [];              // [{id, dir, html, meta}]
const modelCache = new Map();   // id -> rendered model (parsed once)

// ---------- Portable Per-Student Grading Storage ----------
let allGrades = {}; // { studentId: { key: value } }
let saveTimeouts = {};
let currentStudentId = null; // student currently on screen (for save-state feedback)

// Reflects the save lifecycle in the student header. No-ops unless that student
// is the one on screen, so a debounced save firing after navigation stays silent.
function setSaveState(studentId, state) {
  if (studentId !== currentStudentId) return;
  const el = document.getElementById('save-state');
  if (!el) return;
  if (state === 'saving') {
    el.className = 'save-state saving';
    el.innerHTML = `<span class="dot"></span>שומר…`;
  } else if (state === 'saved') {
    const t = new Date().toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' });
    el.className = 'save-state saved';
    el.innerHTML = `<span class="dot"></span>נשמר ✓ ${esc(t)}`;
  } else if (state === 'error') {
    el.className = 'save-state error';
    el.innerHTML = `<span class="dot"></span>השמירה נכשלה <button type="button" class="retry">נסה שוב</button>${reportLink('report-link inline')}`;
    el.querySelector('.retry').onclick = async () => {
      const student = students.find(s => s.id === studentId);
      if (student && !(await ensurePermission(student.dir))) return;
      saveStudentGrades(studentId);
    };
  } else {
    el.className = 'save-state';
    el.innerHTML = '';
  }
}

async function saveStudentGrades(studentId) {
  const student = students.find(s => s.id === studentId);
  if (!student) return false;
  setSaveState(studentId, 'saving');
  try {
    const fileHandle = await student.dir.getFileHandle('grades.json', { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(JSON.stringify(allGrades[studentId] || {}, null, 2));
    await writable.close();
    setSaveState(studentId, 'saved');
    return true;
  } catch (e) {
    console.error(`Failed to save grades for ${studentId}`, e);
    noteError(e);
    setSaveState(studentId, 'error');
    return false;
  }
}

function setStudentGradeData(studentId, key, val) {
  if (!allGrades[studentId]) allGrades[studentId] = {};
  if (val === null || val === '') delete allGrades[studentId][key];
  else allGrades[studentId][key] = val;

  setSaveState(studentId, 'saving'); // immediate feedback while the write is debounced
  if (saveTimeouts[studentId]) clearTimeout(saveTimeouts[studentId]);
  saveTimeouts[studentId] = setTimeout(() => saveStudentGrades(studentId), 1000);
}

function getStudentGradeData(studentId, key) {
  return allGrades[studentId]?.[key];
}

// The overall grade is the sum of the per-section grades; recompute and persist it.
function recomputeOverall(studentId) {
  let sum = 0, any = false;
  $app.querySelectorAll('.grade-input').forEach(inp => {
    if (inp.dataset.itemkey === 'overall') return;
    const v = inp.value.trim();
    if (v !== '') { sum += parseInt(v, 10) || 0; any = true; }
  });
  const overall = $app.querySelector('.grade-input[data-itemkey="overall"]');
  const val = any ? String(sum) : '';
  if (overall) overall.value = val;
  setStudentGradeData(studentId, 'grade_overall', val);
}

// Read-only per-question total: sum of its sub-section grades, shown in the
// question header. Purely derived (never persisted) — recomputed live on edit.
function recomputeQuestionTotals() {
  $app.querySelectorAll('section.q').forEach(sec => {
    const el = sec.querySelector('.q-total');
    if (!el) return;
    let sum = 0, any = false;
    sec.querySelectorAll('.grade-input').forEach(inp => {
      const v = inp.value.trim();
      if (v !== '') { sum += parseInt(v, 10) || 0; any = true; }
    });
    el.hidden = !any;
    if (any) el.querySelector('.q-total-val').textContent = String(sum);
  });
}

// Flush any debounced saves immediately (e.g. before re-scanning the folder),
// so a fast navigation never drops an unwritten edit.
async function flushPendingSaves() {
  for (const id of Object.keys(saveTimeouts)) {
    if (saveTimeouts[id]) { clearTimeout(saveTimeouts[id]); delete saveTimeouts[id]; await saveStudentGrades(id); }
  }
}

// Grading completion for the student list: 'done' once a final exam grade is set,
// 'progress' if any per-item mark exists, otherwise 'none'.
function gradingStatus(studentId) {
  const g = allGrades[studentId] || {};
  const overall = g.grade_overall;
  if (overall != null && String(overall).trim() !== '') return { state: 'done', grade: String(overall).trim() };
  const hasMarks = Object.keys(g).some(k => (k.startsWith('grade_') || k.startsWith('comment_')) && String(g[k]).trim() !== '');
  return { state: hasMarks ? 'progress' : 'none' };
}

// ---------- tiny IndexedDB (remember last folder handle) ----------
function idb(mode, fn) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('exam-viewer', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('kv');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction('kv', mode);
      const req = fn(tx.objectStore('kv'));
      tx.oncomplete = () => resolve(req && req.result);
      tx.onerror = () => reject(tx.error);
    };
  });
}
const saveHandle = (h) => idb('readwrite', (s) => s.put(h, 'dir'));
const loadHandle = () => idb('readonly', (s) => s.get('dir'));

// Recent folders: [{handle, name, openedAt}] under its own key (newest first, max 6).
const RECENT_MAX = 6;
const loadRecent = () => idb('readonly', (s) => s.get('recent')).then(v => Array.isArray(v) ? v : []);
const saveRecent = (list) => idb('readwrite', (s) => s.put(list, 'recent'));
async function addRecent(handle) {
  try {
    const list = await loadRecent();
    const rest = [];
    for (const r of list) {
      let same = false;
      try { same = await handle.isSameEntry(r.handle); } catch {}
      if (!same) rest.push(r);
    }
    await saveRecent([{ handle, name: handle.name, openedAt: Date.now() }, ...rest].slice(0, RECENT_MAX));
  } catch (e) { console.warn('recent folders not saved', e); }
}

// ---------- file system helpers ----------
async function getDir(handle, ...parts) {
  let h = handle;
  for (const p of parts) { try { h = await h.getDirectoryHandle(p); } catch { return null; } }
  return h;
}
async function getFile(handle, ...parts) {
  const name = parts.pop();
  const d = await getDir(handle, ...parts);
  if (!d) return null;
  try { return await (await d.getFileHandle(name)).getFile(); } catch { return null; }
}
async function listFiles(dir, re) {
  const names = [];
  if (!dir) return names;
  for await (const e of dir.values()) if (e.kind === 'file' && re.test(e.name)) names.push(e.name);
  return names.sort();
}
async function blobFor(dir, name) {
  const f = await (await dir.getFileHandle(name)).getFile();
  return { name, url: URL.createObjectURL(f) };
}

// ---------- parsing (ported from extract.mjs) ----------
const txt = (el) => (el ? el.textContent.replace(/ /g, ' ').replace(/\s+/g, ' ').trim() : '');

function parseItemId(rawId) {
  const id = String(rawId).replace(/^ans_/, '');
  const m = id.match(/^q0*(\d+)(?:([a-z]))?_?(\d+)?/i);
  if (!m) return { num: null, part: null, slot: null, key: id };
  return { num: m[1] ? +m[1] : null, part: m[2] || null, slot: m[3] ? +m[3] : null, key: id };
}

function quickMeta(html) {
  const t = html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/\s+/g, ' ');
  const after = (label, re) => { const i = t.indexOf(label); if (i < 0) return ''; const m = t.slice(i + label.length).match(re); return m ? m[0].trim() : ''; };
  const strip = s => s.replace(/^[:\s]+/, '');
  return { type: strip(after('סוג הבחינה', /\S[^:]*?(?=\s*מועד|\s*סמל|$)/)), code: after('סמל השאלון', /\d{4,}/), term: strip(after('מועד הבחינה', /[^:]+?\d{4}/)) };
}

function extractQuestions(doc) {
  const titleByPageId = {};
  doc.querySelectorAll('.pagetitle').forEach(t => { const p = t.getAttribute('pageid'); if (p) titleByPageId[p] = txt(t); });

  const questions = [];
  doc.querySelectorAll('.page').forEach(page => {
    const pageid = page.getAttribute('pageid');
    if (pageid === 'instructions') return;
    const items = [];
    page.querySelectorAll('[id^="ans_"]').forEach(div => {
      const a = txt(div); if (!a) return;
      items.push({ ...parseItemId(div.id), type: 'inplace', answerHtml: DOMPurify.sanitize(div.innerHTML.trim()), answerText: a });
    });
    page.querySelectorAll('select').forEach(sel => {
      const s = txt(sel.querySelector('option[selected]')); if (!s) return;
      items.push({ type: 'cloze', key: 'cloze_' + pageid, selected: s });
    });
    if (!items.length) return;

    const clone = page.cloneNode(true);
    clone.querySelectorAll('[id^="ans_"], .textarea, .BtnDiv, [type="RecordAnswer"], iframe, script, style, .asset_resize_link, .modal, img').forEach(e => e.remove());
    const promptHtml = DOMPurify.sanitize(clone.innerHTML
      .replace(/\s(width|height)\s*:\s*\d+px/gi, '')
      .replace(/(\s*<br\s*\/?>\s*){3,}/gi, '<br><br>')
      .replace(/(&nbsp;|\s)+/g, ' ').trim());

    const num = (items.find(i => i.num != null) || {}).num ?? null;
    
    questions.push({ pageid, num, title: titleByPageId[pageid] || null, promptHtml, items });
  });
  questions.sort((a, b) => (a.num ?? 999) - (b.num ?? 999));
  return questions;
}

async function stimulusFor(stdHandle, num, html) {
  const out = { images: [], galleries: [], virtualTour: false };
  if (num == null) return out;
  const myimg = await getDir(stdHandle, 'helpers', 'myimg');
  for (const n of await listFiles(myimg, new RegExp(`^Q0*${num}(-\\d+)?\\.(jpe?g|png|gif)$`, 'i')))
    out.images.push(await blobFor(myimg, n));
  const helpers = await getDir(stdHandle, 'helpers');
  if (helpers) {
    const reGal = new RegExp(`^PhotoGallery_Q0*${num}[a-z]?$`, 'i');
    const galDirs = [];
    for await (const e of helpers.values()) if (e.kind === 'directory' && reGal.test(e.name)) galDirs.push(e);
    galDirs.sort((a, b) => a.name.localeCompare(b.name));
    for (const g of galDirs) {
      const photos = await getDir(g, 'image', 'photos');
      const arr = [];
      for (const n of await listFiles(photos, /\.(jpe?g|png|gif)$/i)) arr.push(await blobFor(photos, n));
      out.galleries.push({ name: g.name, photos: arr });
    }
  }
  if (new RegExp(`VirtualTour_Q0*${num}\\b`, 'i').test(html) && !(await getDir(stdHandle, `VirtualTour_Q${num}`)))
    out.virtualTour = true;
  return out;
}

async function buildModel(student) {
  if (modelCache.has(student.id)) return modelCache.get(student.id);
  const doc = new DOMParser().parseFromString(student.html, 'text/html');
  const stdHandle = await getDir(student.dir, 'standalone_open');
  const questions = extractQuestions(doc);
  for (const q of questions) q.stimulus = await stimulusFor(stdHandle, q.num, student.html);

  try {
    const assetsJs = await getFile(stdHandle, 'answers', 'assets', 'assets.js');
    if (assetsJs) {
      const text = await assetsJs.text();
      const match = text.match(/window\.assetsData\s*=\s*(\{.*\});/s);
      if (match) {
        const assetsData = JSON.parse(match[1]);
        for (const [key, valStr] of Object.entries(assetsData)) {
          const m = key.match(/^q0*(\d+)([a-z])?_asset$/i);
          if (m) {
            const num = +m[1];
            const part = m[2] || null;
            const data = JSON.parse(valStr);
            const q = questions.find(qq => qq.num === num);
            if (q) q.items.push({ type: 'asset', part, key, data });
          }
        }
      }
    }
  } catch (e) { console.warn('Could not parse assets.js', e); }

  for (const q of questions) {
    q.items.sort((a, b) => {
      const pA = a.part || ''; const pB = b.part || '';
      if (pA !== pB) return pA.localeCompare(pB);
      return (a.slot || 0) - (b.slot || 0);
    });
    for (const it of q.items) {
      it.grade = getStudentGradeData(student.id, `grade_${it.key}`) || '';
      it.comment = getStudentGradeData(student.id, `comment_${it.key}`) || '';
    }
  }

  const answered = [...new Set(questions.map(q => q.num).filter(n => n != null))].sort((a, b) => a - b);
  const model = { id: student.id, meta: student.meta, answered, questions, examId: rootHandle.name };
  modelCache.set(student.id, model);
  return model;
}

// ---------- export logic ----------
async function exportCsv() {
  if (!rootHandle) return;
  const examId = rootHandle.name;
  let csv = '\uFEFF"Student ID","Item","Grade","Comment"\n';
  const rows = [];
  
  for (const student of students) {
    const sid = student.id;
    const stGrades = allGrades[sid] || {};
    const itemKeys = [...new Set(Object.keys(stGrades)
      .filter(k => k.startsWith('grade_') || k.startsWith('comment_'))
      .map(k => k.replace(/^(grade|comment)_/, ''))
    )].sort();
    
    for (const ik of itemKeys) {
      const g = stGrades[`grade_${ik}`] || '';
      const c = stGrades[`comment_${ik}`] || '';
      if (g !== '' || c !== '') {
        const escCsv = s => '"' + String(s).replace(/"/g, '""') + '"';
        rows.push([escCsv(sid), escCsv(ik), escCsv(g), escCsv(c)].join(','));
      }
    }
  }

  if (!rows.length) return alert('אין ציונים לייצא בתיקייה זו.');
  csv += rows.join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
  a.download = `grades_${examId}.csv`;
  a.click();
}

function buildPdfItemContent(it, q) {
  if (it.type === 'inplace') {
    return `<div class="ans-body">${it.answerHtml || esc(it.answerText)}</div>`;
  }
  if (it.type === 'cloze') {
    return `<div class="ans-body"><span class="chip">${esc(it.selected)}</span></div>`;
  }
  if (it.type === 'asset') {
    const snaps = it.data.snapshots || [];
    if (!snaps.length) return `<div class="ans-body"><span class="chip">תשובת יישומון צילום</span><div class="missing">לא צולמו תמונות ביישומון.</div></div>`;
    const html = snaps.map((s, i) => {
      const textHtml = esc(s.text || '').replace(/\n/g, '<br>');
      let imgUrl = null;
      if (q && q.stimulus && q.stimulus.galleries) {
        const filename = s.src ? s.src.split('/').pop() : null;
        if (filename) {
          const sortedGals = [...q.stimulus.galleries].sort((a, b) => {
            const aInSrc = s.src && s.src.includes(a.name) ? 1 : 0;
            const bInSrc = s.src && s.src.includes(b.name) ? 1 : 0;
            if (aInSrc !== bInSrc) return bInSrc - aInSrc;
            if (it.part && q.num != null) {
              const re = new RegExp(`^PhotoGallery_Q0*${q.num}${it.part}$`, 'i');
              const aPart = re.test(a.name) ? 1 : 0;
              const bPart = re.test(b.name) ? 1 : 0;
              if (aPart !== bPart) return bPart - aPart;
            }
            return 0;
          });
          for (const gal of sortedGals) {
            const photo = gal.photos.find(p => p.name === filename);
            if (photo) { imgUrl = photo.url; break; }
          }
        }
      }
      let imgHtml = '';
      if (imgUrl) {
        if (s.zoomRect) {
          const zr = s.zoomRect;
          const bgSize = `${100 / zr.width}% ${100 / zr.height}%`;
          const bgPosX = `${(zr.offsetX / (1 - zr.width)) * 100 || 0}%`;
          const bgPosY = `${(zr.offsetY / (1 - zr.height)) * 100 || 0}%`;
          let aspect = 1;
          if (s.width && s.height) { aspect = (zr.width * s.width) / (zr.height * s.height); }
          imgHtml = `<div class="snap-crop" style="background-image:url(${imgUrl}); background-size:${bgSize}; background-position:${bgPosX} ${bgPosY}; aspect-ratio:${aspect};"></div>`;
        } else {
          imgHtml = `<img src="${imgUrl}" class="snap-crop" alt=""/>`;
        }
      }
      return `<div class="snap-item">${imgHtml}<div class="snap-text"><div class="snap-label">תמונה ${i + 1}</div><p>${textHtml}</p></div></div>`;
    }).join('');
    return `<div class="ans-body"><div style="margin-bottom:8px"><span class="chip">תשובת יישומון צילום</span></div>${html}</div>`;
  }
  if (it.type === 'table') {
    return `<div class="table-wrap"><table>
      ${it.headers?.length ? `<thead><tr>${it.headers.map(h => `<th>${h}</th>`).join('')}</tr></thead>` : ''}
      <tbody>${it.rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody>
    </table></div>`;
  }
  return '';
}

function buildPdfQuestion(q) {
  const title = (q.title || (q.num != null ? 'שאלה ' + q.num : 'שאלה')).replace(/^[\s–—-]+/, '');
  // Per-question total: sum of the question's sub-section grades, mirroring the
  // read-only .q-total shown in the live exam page (recomputeQuestionTotals).
  let qSum = 0, qAny = false;
  q.items.forEach(it => {
    if (it.grade !== '' && it.grade != null) { qSum += parseInt(it.grade, 10) || 0; qAny = true; }
  });
  const totalHtml = qAny
    ? `<div class="pdf-q-total"><span class="pdf-q-total-val">${qSum}</span><span class="pdf-q-total-lbl">ציון לשאלה</span></div>`
    : '';
  const itemsHtml = q.items.map(it => {
    const tag = it.part ? `${PART[it.part] || it.part}${it.slot ? `(${it.slot})` : ''}` : (it.slot ?? '');
    const content = buildPdfItemContent(it, q);
    const gradeHtml = it.grade !== '' ? `<div class="pdf-grade">${esc(String(it.grade))}</div>` : '';
    const commentHtml = it.comment ? `<div class="pdf-comment">${esc(it.comment)}</div>` : '';
    const hasGrading = gradeHtml || commentHtml;
    return `<div class="pdf-item">
      ${hasGrading ? `<div class="pdf-item-grades">${gradeHtml}${commentHtml}</div>` : ''}
      <div class="pdf-item-main">${tag !== '' ? `<div class="ans-tag">${esc(String(tag))}</div>` : ''}${content}</div>
    </div>`;
  }).join('');
  return `<section class="pdf-question">
    <div class="q-head">
      <div class="q-title-row">
        <h3><span class="qbadge">${esc(String(q.num ?? '✦'))}</span><span>${esc(title)}</span></h3>
        ${totalHtml}
      </div>
      ${renderStimulus(q.stimulus)}
      ${q.promptHtml ? `<details class="prompt-wrap" open><summary>השאלה</summary><div class="prompt-body">${q.promptHtml}</div></details>` : ''}
      <div class="answers-head">תשובות התלמיד</div>
    </div>
    ${itemsHtml}
  </section>`;
}

function buildPrintDocument({ model, overall, overallComment, questionsHtml }) {
  const m = model.meta || {};
  const overallHtml = (overall || overallComment) ? `
    <div class="pdf-overall">
      <div class="overall-circle">${esc(overall) || '—'}</div>
      ${overallComment ? `<div class="overall-comment">${esc(overallComment)}</div>` : ''}
    </div>` : '';
  return `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head>
<meta charset="utf-8">
<title>תלמיד ${esc(model.id)}</title>
<link rel="stylesheet" href="${location.origin}/fonts.css">
<style>
*,*::before,*::after{box-sizing:border-box;}
html{font-size:14px;}
body{margin:0;padding:20mm 18mm;font-family:"Assistant","Segoe UI",system-ui,sans-serif;font-size:13px;line-height:1.7;color:#1E1B16;direction:rtl;}
h2,h3{font-family:"Suez One",Georgia,serif;font-weight:400;font-synthesis:none;margin:0;}
.pdf-header{background:#FFFDF8;border:1px solid #DCCDB2;border-top:0;color:#1E1B16;border-radius:12px;padding:26px 24px 20px;margin-bottom:20px;position:relative;overflow:hidden;-webkit-print-color-adjust:exact;print-color-adjust:exact;}
.pdf-header::before{content:"";position:absolute;top:0;left:0;right:0;height:6px;background:linear-gradient(90deg,#FFB000 0 12.5%,#FF6B3D 12.5% 25%,#F0457A 25% 37.5%,#7B5CF0 37.5% 50%,#2F6FEB 50% 62.5%,#14A38B 62.5% 75%,#7DBB2E 75% 87.5%,#FF9A1F 87.5% 100%);}
.pdf-header .kicker{font-size:11px;font-weight:700;letter-spacing:.12em;color:#4A4338;text-transform:uppercase;margin-bottom:6px;}
.pdf-header h2{font-size:22px;margin-bottom:8px;}
.pdf-header .meta{display:flex;gap:18px;flex-wrap:wrap;font-size:12px;color:#4A4338;}
.pdf-header .meta b{color:#1E1B16;}
.pdf-header .answered{margin-top:10px;font-size:11px;color:#4A4338;border-top:1px solid #DCCDB2;padding-top:8px;}
.pdf-overall{display:flex;gap:16px;align-items:flex-start;margin-bottom:18px;padding-bottom:14px;border-bottom:1px dashed #dbd0bc;}
.overall-circle{width:58px;height:58px;border-radius:50%;border:2px solid #195cbb;display:grid;place-items:center;font-family:"Suez One",Georgia,serif;font-synthesis:none;font-weight:400;font-size:22px;color:#195CBB;flex-shrink:0;}
.overall-comment{font-family:"Gveret Levin","Assistant",cursive;font-synthesis:none;font-size:18px;color:#195CBB;font-weight:400;padding-top:8px;line-height:1.5;}
.pdf-question{margin-bottom:24px;}
.pdf-question h3{display:flex;align-items:center;gap:10px;font-size:17px;color:#1F4E8C;margin-bottom:10px;}
.q-title-row{display:flex;align-items:center;justify-content:space-between;gap:14px;margin-bottom:10px;}
.q-title-row h3{margin-bottom:0;flex:1;min-width:0;}
.pdf-q-total{flex:0 0 auto;display:flex;align-items:center;gap:8px;}
.pdf-q-total-val{width:46px;height:46px;border-radius:50%;border:2px solid #195cbb;display:grid;place-items:center;font-family:"Suez One",Georgia,serif;font-synthesis:none;font-weight:400;font-size:18px;color:#195CBB;}
.pdf-q-total-lbl{font-size:10px;font-weight:700;color:#195cbb;letter-spacing:.08em;white-space:nowrap;text-transform:uppercase;}
.qbadge{flex:0 0 auto;width:30px;height:30px;display:grid;place-items:center;border-radius:50%;background:#F6F2EA;border:1.5px solid #9A5B0C;color:#9A5B0C;font-family:"Suez One",Georgia,serif;font-synthesis:none;font-size:13px;font-weight:400;}
.answers-head{font-size:10px;font-weight:700;color:#9A5B0C;letter-spacing:.2em;margin:8px 0 6px;border-bottom:1px solid #e7ddcc;padding-bottom:4px;text-transform:uppercase;}
.prompt-wrap{background:#F6F2EA;border:1px solid #e7ddcc;border-radius:8px;padding:8px 12px;margin-bottom:10px;font-size:12.5px;}
.prompt-wrap summary{font-size:11px;font-weight:700;color:#1F4E8C;letter-spacing:.08em;cursor:default;}
.prompt-body{margin-top:6px;overflow-wrap:break-word;}
.prompt-body table{width:100%;max-width:100%;border-collapse:collapse;font-size:12px;border:1px solid #ddd3c0;table-layout:fixed;}
.prompt-body td,.prompt-body th{border:1px solid #ddd3c0;padding:5px 8px;vertical-align:middle;background:transparent;width:auto;overflow-wrap:break-word;word-break:break-word;}
.prompt-body img{max-width:100%;height:auto;}
.prompt-body *:empty:not(img):not(input):not(br):not(td):not(th):not(hr){display:none;}
.prompt-body select{max-width:100%;width:100%;font-family:inherit;font-size:12px;border:1px solid #DCCDB2;border-radius:6px;padding:2px 6px;background:#fff;color:#1E1B16;appearance:auto;}
.pdf-item{display:flex;gap:12px;padding:8px 0;border-bottom:1px solid #e7ddcc;}
.pdf-item:last-child{border-bottom:none;}
.pdf-item-main{flex:1;display:flex;gap:10px;min-width:0;}
.pdf-item-grades{flex:0 0 80px;display:flex;flex-direction:column;gap:4px;padding-inline-end:10px;border-inline-end:1px dashed rgba(25,92,187,.3);}
.ans-tag{flex:0 0 auto;min-width:26px;height:26px;padding:0 5px;display:grid;place-items:center;background:#FFF0C9;color:#1E1B16;border:0;border-radius:6px;font-family:"Suez One",Georgia,serif;font-synthesis:none;font-weight:400;font-size:13px;align-self:flex-start;margin-top:2px;}
.ans-tag:empty{display:none;}
.ans-body{flex:1;font-size:13px;min-width:0;}
.ans-body p{margin:0 0 4px;}
.chip{background:#f3e9d6;border:1px solid #e7d4b0;border-radius:999px;padding:2px 10px;display:inline-block;font-weight:600;color:#7c5310;font-size:12px;}
.pdf-grade{font-family:"Suez One",Georgia,serif;font-synthesis:none;font-weight:400;font-size:16px;color:#195CBB;text-align:center;line-height:1.2;}
.pdf-comment{font-family:"Gveret Levin","Assistant",cursive;font-synthesis:none;font-size:15px;color:#195CBB;font-weight:400;line-height:1.4;}
.missing{font-size:12px;color:#999;font-style:italic;}
.stimulus{margin-bottom:10px;}
.thumbs{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:6px;}
.thumb{display:block;padding:4px 4px 6px;background:#F6F2EA;border:1px solid #dbd0bc;border-radius:4px;text-decoration:none;}
.thumb img{max-height:160px;max-width:220px;width:auto;height:auto;display:block;}
.snap-item{display:flex;gap:12px;margin-top:8px;align-items:flex-start;}
.snap-crop{width:120px;height:85px;border-radius:6px;border:1px solid #dbd0bc;background-repeat:no-repeat;flex-shrink:0;background-color:#F6F2EA;}
.snap-crop img{width:100%;height:100%;object-fit:cover;border-radius:6px;}
.snap-label{font-size:11px;font-weight:700;color:#9A5B0C;margin-bottom:2px;}
.snap-text{flex:1;font-size:12.5px;line-height:1.5;}
.snap-text p{margin:0;}
.table-wrap{max-width:100%;}
table{border-collapse:collapse;font-size:12px;width:auto;max-width:100%;}
th,td{border:1px solid #dbd0bc;padding:5px 10px;text-align:start;vertical-align:top;min-width:60px;}
th{background:#F6F2EA;font-weight:700;}
td:empty{background:#f9f7f3;color:#bbb;}
@page{margin:15mm 14mm;}
@media print{
  body{padding:0;}
  .pdf-header{-webkit-print-color-adjust:exact;print-color-adjust:exact;}
  .pdf-item{break-inside:avoid;}
}
</style>
</head>
<body>
<header class="pdf-header">
  <div class="kicker">תיק בחינה</div>
  <h2>תלמיד · ${esc(model.id)}</h2>
  <div class="meta">
    ${m.type ? `<span><b>סוג:</b> ${esc(m.type)}</span>` : ''}
    ${m.term ? `<span><b>מועד:</b> ${esc(m.term)}</span>` : ''}
    ${m.code ? `<span><b>סמל שאלון:</b> ${esc(m.code)}</span>` : ''}
  </div>
  <div class="answered">שאלות שנענו: ${model.answered.join(', ') || '—'}${model.answered.length > 0 ? ` (סה״כ ${model.answered.length})` : ''}</div>
</header>
${overallHtml}
${questionsHtml}
<script>if(document.readyState==='complete'){window.focus();window.print();}<\/script>
</body>
</html>`;
}

function exportStudentPdf(model) {
  const grades = allGrades[model.id] || {};
  const overall = grades.grade_overall || '';
  const overallComment = grades.comment_overall || '';
  // The model is cached and its per-item grade/comment are snapshotted at first
  // build, so they miss any edits made this session. Re-sync from the live store
  // (same source as overall above) before rendering, or the PDF drops them.
  model.questions.forEach(q => q.items.forEach(it => {
    it.grade = grades[`grade_${it.key}`] || '';
    it.comment = grades[`comment_${it.key}`] || '';
  }));
  const questionsHtml = model.questions.map(q => buildPdfQuestion(q)).join('');
  const docHtml = buildPrintDocument({ model, overall, overallComment, questionsHtml });

  const newWin = window.open('', '_blank');
  if (!newWin) {
    alert('הדפדפן חסם את פתיחת החלון. אנא אפשר חלונות קופצים לאתר זה ונסה שוב.');
    return;
  }
  newWin.document.open();
  newWin.document.write(docHtml);
  newWin.document.close();
  newWin.onload = () => { newWin.focus(); newWin.print(); };
}

// ---------- rendering (ported from build.mjs) ----------
function renderStimulus(s) {
  if (!s) return '';
  let imgs = s.images || [];
  if (imgs.length === 0) imgs = (s.galleries || []).flatMap(g => g.photos || []);
  const tiles = imgs.map(im => `<a class="thumb" href="${im.url}" target="_blank" title="${esc(im.name)}"><img loading="lazy" src="${im.url}" alt=""></a>`).join('');
  const tour = s.virtualTour ? `<div class="missing">סיור וירטואלי (VirtualTour) לא ניתן להצגה.</div>` : '';
  if (!tiles && !tour) return '';
  return `<div class="stimulus">${tiles ? `<div class="thumbs">${tiles}</div>` : ''}${tour}</div>`;
}

function renderSubGrading(it) {
  return `
    <div class="teacher-pen" title="הערכת מורה">
      <div class="pen-grade">
        <input type="text" class="grade-input" data-itemkey="${esc(it.key)}" inputmode="numeric" maxlength="3" value="${esc(it.grade)}" placeholder="ציון" />
      </div>
      <div class="pen-comment">
        <textarea class="comment-input" data-itemkey="${esc(it.key)}" placeholder="הערה...">${esc(it.comment)}</textarea>
      </div>
    </div>`;
}

function renderItem(it, q) {
  const tag = it.part ? `${PART[it.part] || it.part}${it.slot ? `(${it.slot})` : ''}` : (it.slot ?? '');
  const sPart = `<div class="ans-tag">${esc(tag)}</div>`;
  
  let content = '';
  if (it.type === 'inplace') {
    content = `<div class="ans-body">${it.answerHtml || esc(it.answerText)}</div>`;
  } else if (it.type === 'cloze') {
    content = `<div class="ans-body"><span class="chip">${esc(it.selected)}</span></div>`;
  } else if (it.type === 'asset') {
    let html = '';
    const snaps = it.data.snapshots || [];
    if (snaps.length > 0) {
      html = snaps.map((s, i) => {
        const textHtml = esc(s.text || '').replace(/\n/g, '<br>');
        let imgUrl = null;
        if (q && q.stimulus && q.stimulus.galleries) {
          const filename = s.src ? s.src.split('/').pop() : null;
          if (filename) {
            const sortedGals = [...q.stimulus.galleries].sort((a, b) => {
              const aInSrc = s.src && s.src.includes(a.name) ? 1 : 0;
              const bInSrc = s.src && s.src.includes(b.name) ? 1 : 0;
              if (aInSrc !== bInSrc) return bInSrc - aInSrc;
              if (it.part && q.num != null) {
                const re = new RegExp(`^PhotoGallery_Q0*${q.num}${it.part}$`, 'i');
                const aPart = re.test(a.name) ? 1 : 0;
                const bPart = re.test(b.name) ? 1 : 0;
                if (aPart !== bPart) return bPart - aPart;
              }
              return 0;
            });
            for (const gal of sortedGals) {
              const photo = gal.photos.find(p => p.name === filename);
              if (photo) { imgUrl = photo.url; break; }
            }
          }
        }
        let imgHtml = '';
        if (imgUrl) {
          if (s.zoomRect) {
            const zr = s.zoomRect;
            const bgSize = `${100 / zr.width}% ${100 / zr.height}%`;
            const bgPosX = `${(zr.offsetX / (1 - zr.width)) * 100 || 0}%`;
            const bgPosY = `${(zr.offsetY / (1 - zr.height)) * 100 || 0}%`;
            let aspect = 1;
            if (s.width && s.height) { aspect = (zr.width * s.width) / (zr.height * s.height); }
            imgHtml = `<div class="snap-crop" style="background-image:url(${imgUrl}); background-size:${bgSize}; background-position:${bgPosX} ${bgPosY}; aspect-ratio:${aspect};"></div>`;
          } else {
            imgHtml = `<img src="${imgUrl}" class="snap-crop" alt=""/>`;
          }
        }
        return `<div class="snap-item">
          ${imgHtml}
          <div class="snap-text">
            <div class="snap-label">תמונה ${i + 1}</div>
            <p>${textHtml}</p>
          </div>
        </div>`;
      }).join('');
    } else {
      html = '<div class="missing">לא צולמו תמונות ביישומון.</div>';
    }
    content = `<div class="ans-body"><div style="margin-bottom:12px"><span class="chip">תשובת יישומון צילום</span></div>${html}</div>`;
  } else if (it.type === 'table') {
    content = `<div class="table-wrap"><table>
      ${it.headers?.length ? `<thead><tr>${it.headers.map(h => `<th>${h}</th>`).join('')}</tr></thead>` : ''}
      <tbody>
        ${it.rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}
      </tbody>
    </table></div>`;
  } else {
    content = `<span style="color:var(--rose)">סוג שאלה לא נתמך: ${esc(it.type)}</span>`;
  }
  
  return `<div class="ans ${it.type}">${sPart}${content}</div>`;
}
const TINTS = ['var(--t1)', 'var(--t2)', 'var(--t3)', 'var(--t4)', 'var(--t5)'];
const tintFor = (i) => TINTS[i % TINTS.length];

function renderStudentPage(model) {
  const m = model.meta || {};
  const qs = model.questions.map((q, qi) => {
    const title = (q.title || (q.num != null ? 'שאלה ' + q.num : 'שאלה')).replace(/^[\s–—-]+/, '');
    const rows = q.items.map((it, i) => `
      <div class="ans-cell${i ? ' sep' : ''}" style="grid-row:${i + 2}">${renderItem(it, q)}</div>
      <div class="q-note" style="grid-row:${i + 2}">${renderSubGrading(it)}</div>`).join('');
    return `
    <section class="q" data-qnum="${esc(q.num ?? '')}" style="--tint:${tintFor(qi)}">
      <div class="q-total" hidden title="סכום ציוני השאלה" style="grid-row:${q.items.length + 2}"><span class="q-total-val"></span></div>
      <div class="q-paper" aria-hidden="true" style="grid-row: 1 / ${q.items.length + 2}"></div>
      <div class="q-head">
        <div class="q-header">
          <h3><span class="qbadge" aria-hidden="true">${esc(q.num ?? '✦')}</span><span>${esc(title)}</span></h3>
        </div>
        ${renderStimulus(q.stimulus)}
        ${q.promptHtml ? `<details class="prompt" open><summary>השאלה</summary><div class="prompt-body">${q.promptHtml}</div></details>` : ''}
        <div class="answers-head">תשובות התלמיד</div>
      </div>
      ${rows}
    </section>`;
  }).join('');

  // Answered-question chips scroll to their section. Buttons, not #anchors:
  // the hash is the router (it holds the student id).
  const qIndex = new Map(model.questions.map((q, i) => [String(q.num), i]));
  const chips = model.answered.map(n =>
    `<button type="button" class="q-chip" data-goto="${esc(n)}" style="--tint:${tintFor(qIndex.get(String(n)) ?? 0)}" aria-label="מעבר לשאלה ${esc(n)}">${esc(n)}</button>`).join('');

  return `
    <section class="student-card" aria-label="פרטי התלמיד">
      <div class="prism-stripe" aria-hidden="true"></div>
      <div class="sc-grid">
        <div class="sc-main">
          <h1>תלמיד · ${esc(model.id)}</h1>
          <div class="sc-meta">
            ${m.type ? `<span><b>סוג:</b> ${esc(m.type)}</span>` : ''}
            ${m.term ? `<span><b>מועד:</b> ${esc(m.term)}</span>` : ''}
            ${m.code ? `<span><b>סמל שאלון:</b> ${esc(m.code)}</span>` : ''}
          </div>
          <div class="answered"><span>שאלות שנענו:</span>${chips || '<span>—</span>'}</div>
          <button type="button" id="export-pdf-btn" class="btn-outline export-pdf-btn">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>
            שמירה כ-PDF
          </button>
        </div>
        <div class="sc-grade exam-grade">
          <div class="eg-grade">
            <label class="field-label" for="grade-overall">ציון סופי</label>
            <input id="grade-overall" type="text" class="grade-input exam-grade-input" data-itemkey="overall" inputmode="numeric" readonly
                   value="${esc(getStudentGradeData(model.id, 'grade_overall') || '')}" placeholder="—" />
            <small>סכום השאלות</small>
          </div>
          <div class="eg-comment">
            <label class="field-label" for="comment-overall">הערה כללית לתלמיד</label>
            <textarea id="comment-overall" class="comment-input lined" data-itemkey="overall" rows="3"
                      placeholder="הערה כללית על הבחינה…">${esc(getStudentGradeData(model.id, 'comment_overall') || '')}</textarea>
          </div>
        </div>
      </div>
    </section>
    ${qs || '<p>לא נמצאו תשובות.</p>'}`;
}

// ---------- views ----------

const PRISM = ['#FFB000', '#FF6B3D', '#F0457A', '#7B5CF0', '#2F6FEB', '#14A38B', '#7DBB2E', '#FF9A1F'];
const logoSvg = (size) => `<svg width="${size}" height="${size}" viewBox="0 0 500 500" aria-hidden="true">${
  PRISM.map((c, i) => `<rect x="232" y="10" width="36" height="120" rx="18" fill="${c}" transform="rotate(${i * 45} 250 250)"/>`).join('')
}<circle cx="250" cy="250" r="96" fill="#FFC21A"/></svg>`;
const brandHtml = (size) => `<a class="brand" href="#welcome" aria-label="Open Teacher Assessment – מסך ראשי">${logoSvg(size)}<span class="wordmark" dir="ltr">Open Teacher <span>Assessment</span></span></a>`;
const ICON = {
  folder: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  folderPlay: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M10 11l3 2-3 2z" fill="currentColor"/></svg>',
  back: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
  chevron: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>',
  chevronIn: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#5E5649" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>',
  plus: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 6v12M6 12h12"/></svg>',
  check: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
};

// Header bar for the list and student views. `start` sits after the wordmark,
// `end` at the far (visual left) edge.
function renderAppbar(start, end) {
  $topbar.innerHTML = `
    <header class="appbar"><div class="appbar-in">
      <div class="appbar-start">${brandHtml(34)}<span class="appbar-sep" aria-hidden="true"></span>${start}</div>
      <div class="appbar-end">${reportLink()}${end}</div>
    </div></header>`;
}

// "נפתחה לפני …" — hand-written Hebrew (ICU's dual forms render as "חודשיים (2)").
function relTime(ts) {
  const d = Math.max(0, Math.floor((Date.now() - ts) / 86400000));
  const unit = (n, one, two, many) => n === 1 ? `לפני ${one}` : n === 2 ? `לפני ${two}` : `לפני ${n} ${many}`;
  let t;
  if (d === 0) t = 'היום';
  else if (d === 1) t = 'אתמול';
  else if (d === 2) t = 'שלשום';
  else if (d < 7) t = `לפני ${d} ימים`;
  else if (d < 30) t = unit(Math.round(d / 7), 'שבוע', 'שבועיים', 'שבועות');
  else if (d < 365) t = unit(Math.max(1, Math.round(d / 30)), 'חודש', 'חודשיים', 'חודשים');
  else t = unit(Math.round(d / 365), 'שנה', 'שנתיים', 'שנים');
  return 'נפתחה ' + t;
}

function showWelcome(lastName, errMsg) {
  currentStudentId = null;
  $topbar.innerHTML = '';
  $app.parentElement.classList.remove('wrap--content');

  const name = rootHandle ? rootHandle.name : lastName;
  // Three states: folder open now, folder remembered but permission lapsed, first visit.
  const ctaHtml = name ? `
      <div class="split">
        <button type="button" class="split-main" id="${rootHandle ? 'resume-current' : 'resume'}">
          ${ICON.folderPlay}<span>המשך בתיקייה הנוכחית</span><span class="name" dir="auto">${esc(name)}</span>
        </button>
        <span class="split-div" aria-hidden="true"></span>
        <button type="button" class="split-toggle" id="split-toggle" aria-haspopup="menu" aria-expanded="false" aria-controls="folder-menu" aria-label="מבחן אחר ותיקיות אחרונות">${ICON.chevron}</button>
      </div>
      <div class="menu" id="folder-menu" role="menu" hidden>
        <button type="button" class="menu-item" role="menuitem" id="pick">
          <span class="tile outline" aria-hidden="true">${ICON.plus}</span>
          <span class="txt"><b>בדיקת מבחן אחר…</b><small>בחירת תיקייה חדשה מהמחשב</small></span>
        </button>
        <div id="recent-slot"></div>
      </div>`
    : `<button type="button" class="pill" id="pick">${ICON.folder}בחירת תיקייה להתחלה…</button>`;

  $app.innerHTML = `
    <div class="welcome">
      <header class="w-head">
        ${brandHtml(46)}
        <nav class="w-nav" aria-label="קישורים">
          <button type="button" data-scroll="steps">איך מתחילים?</button>
          <button type="button" data-scroll="privacy">קוד פתוח ואבטחה</button>
        </nav>
      </header>

      <main class="w-main">
        <section class="w-hero">
          <h1>קוד חזותי בעידן טכנולוגי</h1>
          <p>מערכת פשוטה ומודרנית לצפייה ובדיקת בחינות הדמייה מכל מקום. היצירות של התלמידים במרכז – הציונים וההערות לצידן.</p>
          <div class="cta-group">${ctaHtml}</div>
          ${errMsg ? `<div class="err" role="alert">${esc(errMsg)} ${reportLink('report-link inline', 'דיווח על התקלה')}</div>` : ''}
        </section>
        ${galleryWallHtml()}
        <div class="beam a" aria-hidden="true"></div>
        <div class="beam b" aria-hidden="true"></div>
      </main>

      <div class="w-band">
        <div class="w-band-in">
          <section class="w-sec" id="steps" aria-labelledby="steps-title">
            <div class="w-sec-head">
              <h2 id="steps-title">איך מתחילים?</h2>
              <a class="video-pill" href="https://youtube.com/watch?v=mhr91sxjvnQ&si=h7iWePzWc2UWaXA4" target="_blank" rel="noopener">
                <span class="play" aria-hidden="true"><svg width="12" height="12" viewBox="0 0 24 24" fill="#1E1B16"><path d="M8 5.5v13l10-6.5z"/></svg></span>
                צפייה בסרטון ההדרכה
              </a>
            </div>
            <ol class="w-list">
              <li class="w-item"><span class="dot" style="background:var(--t1)" aria-hidden="true">1</span><span class="txt"><b>פותחים ב-Chrome או Edge</b><span>בגרסה עדכנית, בלי התקנה.</span></span></li>
              <li class="w-item"><span class="dot" style="background:var(--t2)" aria-hidden="true">2</span><span class="txt"><b>בוחרים את תיקיית הכיתה</b><span>תיקייה רגילה (לא Zip), ובתוכה תיקייה לכל תלמיד לפי תעודת זהות.</span></span></li>
              <li class="w-item"><span class="dot" style="background:var(--t3)" aria-hidden="true">3</span><span class="txt"><b>בודקים, מעירים, נותנים ציון</b><span>הכול נשמר אוטומטית בתיקיית התלמיד.</span></span></li>
            </ol>
          </section>
          <section class="w-sec" id="privacy" aria-labelledby="privacy-title">
            <div class="w-sec-head"><h2 id="privacy-title">קוד פתוח ואבטחה</h2></div>
            <div class="w-item">
              <span class="dot" style="background:var(--t4)" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#0F6B4F" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6z"/><path d="M8.5 12l2.5 2.5 4.5-5"/></svg></span>
              <span class="txt"><b>אין שרת, אין ענן</b><span>כל הנתונים נקראים ישירות מהמחשב שלכם ולא עוזבים אותו לרגע.</span></span>
            </div>
            <div class="w-item">
              <span class="dot" style="background:var(--t5)" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#4B2FA8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 8l-4 4 4 4M16 8l4 4-4 4"/></svg></span>
              <span class="txt"><b>פרויקט קוד פתוח</b><a href="https://github.com/shlomsh/open-teacher-assesment" target="_blank" rel="noopener">צפייה בקוד המקור ב-GitHub ↗</a></span>
            </div>
            ${FEEDBACK_URL ? `<div class="w-item">
              <span class="dot" style="background:var(--t1)" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#7A4A00" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/><path d="M12 8v4M12 15.5v.01"/></svg></span>
              <span class="txt"><b>משהו לא עובד?</b>${reportLink('', 'דיווח על תקלה')}</span>
            </div>` : ''}
          </section>
        </div>
        <footer class="colophon"><div class="colophon-in">
          <span>נבנה בהשראתה של רקפת ממקיף גוונים<img src="rakefet.png" alt="רקפת" width="24" height="24"></span>
          <span class="sep" aria-hidden="true">·</span>
          <span dir="ltr">Built with <span role="img" aria-label="love" style="color:#F0457A">♥</span> by <a href="https://github.com/shlomsh" target="_blank" rel="noopener">Shlomi Shemesh</a></span>
        </div></footer>
      </div>
    </div>`;

  $app.querySelectorAll('[data-scroll]').forEach(b => {
    b.onclick = () => document.getElementById(b.dataset.scroll)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  const pickBtn = document.getElementById('pick'); if (pickBtn) pickBtn.onclick = () => { closeMenu(); pickFolder(); };
  const resumeBtn = document.getElementById('resume'); if (resumeBtn) resumeBtn.onclick = () => resumeFolder();
  const resumeCurBtn = document.getElementById('resume-current');
  if (resumeCurBtn) resumeCurBtn.onclick = () => { history.replaceState(null, '', location.pathname); route(); };

  const toggle = document.getElementById('split-toggle');
  const menu = document.getElementById('folder-menu');
  if (toggle && menu) {
    toggle.onclick = (e) => {
      e.stopPropagation();
      if (menu.hidden) openMenu(); else closeMenu();
    };
    fillRecent();
  }
}

function openMenu() {
  const toggle = document.getElementById('split-toggle');
  const menu = document.getElementById('folder-menu');
  if (!menu) return;
  menu.hidden = false;
  toggle.setAttribute('aria-expanded', 'true');
  menu.querySelector('.menu-item')?.focus();
}
function closeMenu(returnFocus) {
  const toggle = document.getElementById('split-toggle');
  const menu = document.getElementById('folder-menu');
  if (!menu || menu.hidden) return;
  menu.hidden = true;
  toggle.setAttribute('aria-expanded', 'false');
  if (returnFocus) toggle.focus();
}
document.addEventListener('click', (e) => {
  const menu = document.getElementById('folder-menu');
  if (menu && !menu.hidden && !menu.contains(e.target)) closeMenu();
});
document.addEventListener('keydown', (e) => {
  const menu = document.getElementById('folder-menu');
  if (!menu || menu.hidden) return;
  if (e.key === 'Escape') { closeMenu(true); return; }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const items = [...menu.querySelectorAll('.menu-item')];
    const i = items.indexOf(document.activeElement);
    const next = e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
    items[next]?.focus();
  }
});

// Fill the recent-folders section of the menu (async: needs IDB + isSameEntry).
async function fillRecent() {
  const slot = document.getElementById('recent-slot');
  if (!slot) return;
  let list = [];
  try { list = await loadRecent(); } catch {}
  let current = rootHandle;
  if (!current) { try { current = await loadHandle(); } catch {} }
  const others = [];
  for (const r of list) {
    let same = false;
    try { same = current ? await current.isSameEntry(r.handle) : false; } catch {}
    if (!same) others.push(r);
  }
  if (!document.body.contains(slot)) return;
  if (!others.length) { slot.innerHTML = ''; return; }
  slot.innerHTML = `
    <div class="menu-sep"></div>
    <div class="menu-label"><span>תיקיות אחרונות</span><button type="button" id="clear-recent">ניקוי הרשימה</button></div>
    ${others.map((r, i) => `${i ? '<div class="menu-sep soft"></div>' : ''}
      <button type="button" class="menu-item" role="menuitem" data-recent="${i}">
        <span class="tile" style="background:${TINTS[i % TINTS.length]}" aria-hidden="true">${ICON.folder}</span>
        <span class="txt"><b dir="auto">${esc(r.name)}</b><small>${esc(relTime(r.openedAt))}</small></span>
        ${ICON.chevronIn}
      </button>`).join('')}`;
  slot.querySelectorAll('[data-recent]').forEach(btn => {
    btn.onclick = () => { closeMenu(); openFolder(others[Number(btn.dataset.recent)].handle); };
  });
  document.getElementById('clear-recent').onclick = async (e) => {
    e.stopPropagation();
    // Keep only the current folder; drop the rest.
    const keep = [];
    for (const r of list) { try { if (current && await current.isSameEntry(r.handle)) keep.push(r); } catch {} }
    await saveRecent(keep).catch(() => {});
    slot.innerHTML = '';
    document.getElementById('pick')?.focus();
  };
}

// Decorative "gallery wall" of framed abstract works beside the hero.
function galleryWallHtml() {
  const art = (pos, pad, bg, inner) =>
    `<figure class="art" style="${pos};padding:${pad}px"><div style="background:${bg}">${inner}</div></figure>`;
  return `
    <section class="w-wall" aria-hidden="true">
      <div class="wall">
        ${art('top:20px;right:30px;width:250px;height:300px', 14, '#E94F37',
          '<i style="width:140px;height:140px;border-radius:50%;background:#1E1B16;top:40px;left:20px"></i><i style="width:100%;height:26px;background:#F2C14E;bottom:50px"></i><i style="width:40px;height:40px;background:#F6F2EA;top:20px;right:20px"></i>')}
        ${art('top:20px;right:300px;width:200px;height:200px', 12, '#1F4E8C',
          '<i style="width:130px;height:130px;border-radius:50%;border:10px solid #F6F2EA;top:21px;left:21px;box-sizing:border-box"></i><i style="width:60px;height:60px;border-radius:50%;background:#F28FAD;top:56px;left:56px"></i>')}
        ${art('top:240px;right:300px;width:200px;height:160px', 12, '#F2C14E',
          '<i style="width:60px;height:100px;background:#2A7F62;border-radius:0 100% 0 100%;bottom:-10px;right:20px"></i><i style="width:50px;height:80px;background:#3FA36B;border-radius:100% 0 100% 0;bottom:-6px;right:80px"></i><i style="width:40px;height:40px;border-radius:50%;background:#E94F37;top:18px;left:22px"></i>')}
        ${art('top:20px;right:520px;width:130px;height:190px', 10, '#EADFCB',
          '<i style="inset:0;background:repeating-linear-gradient(115deg,rgba(30,27,22,.55) 0 1px,transparent 1px 7px)"></i><i style="width:70px;height:90px;border-radius:50% 50% 46% 46%;border:2px solid #1E1B16;top:30px;left:20px;background:#EADFCB"></i>')}
        ${art('top:230px;right:520px;width:130px;height:130px', 10, '#F28FAD',
          '<i style="inset:14px;background:#1F4E8C;clip-path:polygon(50% 0,100% 100%,0 100%)"></i>')}
        ${art('top:340px;right:30px;width:250px;height:190px', 14, '#2A9D8F',
          '<i style="width:90px;height:90px;background:#F4845F;top:30px;right:40px;transform:rotate(18deg)"></i><i style="width:50px;height:50px;border-radius:50%;background:#F6F2EA;bottom:20px;left:30px"></i>')}
        ${art('top:420px;right:300px;width:200px;height:150px', 12, '#5B3F96',
          '<i style="width:70px;height:70px;border-radius:50%;background:#F2C14E;top:18px;left:26px"></i><i style="width:100%;height:34px;bottom:0;background:#2B1F48"></i>')}
        <div class="museum">
          <small>שאלה 2 · צילום</small>
          <span class="pen">קומפוזיציה אמיצה</span>
          <span class="pen mark">92</span>
        </div>
      </div>
    </section>`;
}

function showNav() {
  currentStudentId = null;
  $app.parentElement.classList.add('wrap--content');
  renderAppbar(
    `<span class="folder-chip">${ICON.folder}<span dir="auto">${esc(rootHandle?.name || '')}</span></span>`,
    `<a class="backlink" href="#welcome" id="home-link">${ICON.back}<span>חזרה למסך הראשי</span></a>`);

  const statuses = students.map(s => gradingStatus(s.id));
  const doneCount = statuses.filter(st => st.state === 'done').length;
  const progCount = statuses.filter(st => st.state === 'progress').length;

  // Class average — over graded students only (those with an overall grade).
  const gradedScores = statuses
    .filter(st => st.state === 'done')
    .map(st => parseFloat(st.grade))
    .filter(g => !isNaN(g));
  let avgDisplay = '—';
  if (gradedScores.length) {
    const avg = gradedScores.reduce((a, b) => a + b, 0) / gradedScores.length;
    avgDisplay = Number.isInteger(avg) ? String(avg) : avg.toFixed(1);
  }

  const m = students[0]?.meta || {};
  const termText = [m.type, m.term].filter(Boolean).join(' ');
  const metaHtml = (termText || m.code) ? `
      <div class="page-meta">
        ${termText ? `<span class="term-chip">${esc(termText)}</span>` : ''}
        ${m.code ? `<span>שאלון <strong>${esc(m.code)}</strong></span>` : ''}
      </div>` : '';

  const progressHtml = students.length ? `
    <section class="progress-card" aria-label="התקדמות הבדיקה">
      <div class="stats">
        <span class="stat"><span class="val" dir="ltr">${doneCount}<small>/${students.length}</small></span><span class="lbl">הוערכו</span></span>
        <span class="stat"><span class="val">${progCount}</span><span class="lbl">בתהליך</span></span>
        <span class="stat"><span class="val">${esc(avgDisplay)}</span><span class="lbl">ממוצע ציונים</span></span>
      </div>
      <div class="segs" role="img" aria-label="${doneCount} הוערכו, ${progCount} בתהליך, ${students.length - doneCount - progCount} טרם הוערכו">
        ${statuses.map(st => `<span class="${st.state}"></span>`).join('')}
      </div>
      <div class="legend">
        <span><i class="done"></i>הוערך</span><span><i class="progress"></i>בתהליך</span><span><i></i>טרם הוערך</span>
        <span class="note">כל משבצת היא תלמיד, לפי סדר הרשימה</span>
      </div>
    </section>` : '';

  // Row model for the list. `n` is the original 1-based position (the "#" sort).
  // `remark` is the teacher's overall per-test comment (comment_overall).
  const rows = students.map((s, i) => ({
    n: i + 1,
    id: s.id,
    state: statuses[i].state,
    grade: statuses[i].state === 'done' ? (statuses[i].grade || '') : '',
    remark: getStudentGradeData(s.id, 'comment_overall') || '',
  }));

  let sortKey = 'num';     // num | id | status | grade | remark
  let sortDir = 'asc';     // asc | desc
  let filterKey = 'all';   // all | done | progress | none

  // Status sort groups in-progress first (resume work), then untouched, then done.
  const statusOrder = { progress: 0, none: 1, done: 2 };
  const gradeNum = (r) => (r.grade !== '' ? parseInt(r.grade, 10) : -Infinity);
  const defaultDir = { num: 'asc', id: 'asc', status: 'asc', grade: 'desc', remark: 'asc' };

  function baseCmp(x, y) {
    switch (sortKey) {
      case 'id': return Number(x.id) - Number(y.id);
      case 'status': return statusOrder[x.state] - statusOrder[y.state];
      case 'grade': return gradeNum(x) - gradeNum(y);
      case 'remark':
        if (!x.remark && !y.remark) return 0;
        if (!x.remark) return 1;            // rows without a remark sink to the bottom
        if (!y.remark) return -1;
        return x.remark.localeCompare(y.remark, 'he');
      default: return x.n - y.n;
    }
  }
  function sortRows(arr) {
    return arr.slice().sort((x, y) => {
      const r = baseCmp(x, y) || (x.n - y.n);   // stable tiebreak on original order
      return sortDir === 'asc' ? r : -r;
    });
  }

  const COLS = [
    { key: 'num',    label: '#' },
    { key: 'id',     label: 'תעודת זהות' },
    { key: 'status', label: 'סטטוס' },
    { key: 'grade',  label: 'ציון' },
    { key: 'remark', label: 'הערה כללית לתלמיד', cls: 'col-remark' },
  ];
  const headCell = (c) => {
    const active = sortKey === c.key;
    const ind = active ? (sortDir === 'asc' ? '▲' : '▼') : '↕';
    return `<button type="button" class="col-head sortable${c.cls ? ' ' + c.cls : ''}${active ? ' sorted' : ''}"
      data-sort="${c.key}" aria-label="מיון לפי ${esc(c.label)}">${esc(c.label)} <span class="sort-ind" aria-hidden="true">${ind}</span></button>`;
  };

  const statusCell = (r) =>
    r.state === 'done' ? `<span class="row-status done">${ICON.check}הוערך</span>`
    : r.state === 'progress' ? `<span class="row-status progress"><span class="dot"></span>בתהליך</span>`
    : `<span class="row-status none">טרם הוערך</span>`;

  function renderList() {
    const listEl = document.getElementById('student-list');
    if (!listEl) return;
    if (!rows.length) {
      listEl.innerHTML = `<div class="list-empty">לא נמצאו תיקיות תלמידים עם <code>standalone_open</code> בתיקייה שנבחרה.</div>`;
      return;
    }
    const visible = sortRows(rows.filter(r => filterKey === 'all' || r.state === filterKey));
    listEl.innerHTML = `
      <div class="list-header list-grid">${COLS.map(headCell).join('')}</div>
      ${visible.length
        ? visible.map(r => `
        <a class="student-row list-grid" href="#${encodeURIComponent(r.id)}">
          <span class="row-num">${esc(String(r.n))}</span>
          <span class="row-id">${esc(r.id)}</span>
          ${statusCell(r)}
          <span class="row-grade${r.grade === '' ? ' is-empty' : ''}">${r.grade === '' ? '—' : esc(r.grade)}</span>
          ${r.remark
            ? `<span class="row-remark" title="${esc(r.remark)}">${esc(r.remark)}</span>`
            : `<span class="row-remark is-empty">—</span>`}
        </a>`).join('')
        : `<div class="list-empty">אין תלמידים בסטטוס זה.</div>`}`;
  }

  $app.innerHTML = `
    <div class="page-head">
      <h1 class="page-h">בחינות תלמידים</h1>
      ${metaHtml}
    </div>
    ${progressHtml}
    ${rows.length ? `
    <div class="toolbar">
      <h2>רשימת התלמידים</h2>
      <div class="filter-wrap">
        <label class="toolbar-label" for="status-filter">סינון לפי סטטוס</label>
        <select id="status-filter" class="filter-select">
          <option value="all">הכל</option>
          <option value="done">הוערכו</option>
          <option value="progress">בתהליך</option>
          <option value="none">טרם הוערכו</option>
        </select>
      </div>
    </div>` : ''}
    <div class="student-list" id="student-list"></div>`;

  renderList();

  if (rows.length) {
    const listEl = document.getElementById('student-list');
    // Header sorting (delegated, so it survives renderList rebuilding the header).
    listEl.addEventListener('click', (e) => {
      const btn = e.target.closest('.col-head.sortable');
      if (!btn || !listEl.contains(btn)) return;
      const key = btn.dataset.sort;
      if (sortKey === key) sortDir = sortDir === 'asc' ? 'desc' : 'asc';
      else { sortKey = key; sortDir = defaultDir[key]; }
      renderList();
    });
    const sel = document.getElementById('status-filter');
    if (sel) sel.onchange = () => { filterKey = sel.value; renderList(); };
  }
}

async function showStudent(id) {
  const student = students.find(s => s.id === id);
  if (!student) { location.hash = ''; return; }
  currentStudentId = id;
  $app.parentElement.classList.add('wrap--content');
  renderAppbar(
    `<a class="backlink" href="#">${ICON.back}<span>חזרה לרשימת התלמידים</span></a>`,
    `<div class="save-state" id="save-state" role="status" aria-live="polite"></div>`);
  $app.innerHTML = `<div class="spinner">טוען…</div>`;
  try {
    const model = await buildModel(student);
    $app.innerHTML = renderStudentPage(model);
    document.querySelector('.backlink').onclick = (e) => { e.preventDefault(); location.hash = ''; };
    $app.querySelectorAll('.q-chip[data-goto]').forEach(b => {
      b.onclick = () => $app.querySelector(`section.q[data-qnum="${CSS.escape(b.dataset.goto)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    const pdfBtn = document.getElementById('export-pdf-btn');
    if (pdfBtn) pdfBtn.onclick = () => exportStudentPdf(model);
    
    // Bind grading inputs (integer-only; overall is the computed sum of sections)
    $app.querySelectorAll('.grade-input').forEach(inp => {
      if (inp.dataset.itemkey === 'overall') return; // read-only, computed
      inp.oninput = (e) => {
        const itemkey = e.target.dataset.itemkey;
        const clean = e.target.value.replace(/[^\d]/g, '').slice(0, 3);
        if (clean !== e.target.value) {
          const pos = e.target.selectionStart - (e.target.value.length - clean.length);
          e.target.value = clean;
          try { e.target.setSelectionRange(pos, pos); } catch {}
        }
        setStudentGradeData(student.id, `grade_${itemkey}`, e.target.value);
        recomputeOverall(student.id);
        recomputeQuestionTotals();
      };
    });
    recomputeOverall(student.id);
    recomputeQuestionTotals();
    $app.querySelectorAll('.comment-input').forEach(inp => {
      inp.oninput = (e) => {
        const itemkey = e.target.dataset.itemkey;
        setStudentGradeData(student.id, `comment_${itemkey}`, e.target.value);
      };
    });

    window.scrollTo(0, 0);
  } catch (e) {
    noteError(e);
    $app.innerHTML = `<div class="err">שגיאה בטעינת התלמיד: ${esc(e.message)} ${reportLink('report-link inline', 'דיווח על התקלה')}</div>`;
    document.querySelector('.backlink').onclick = (ev) => { ev.preventDefault(); location.hash = ''; };
  }
}

// ---------- flow ----------
async function ensurePermission(handle) {
  const opts = { mode: 'readwrite' };
  if (await handle.queryPermission(opts) === 'granted') return true;
  return (await handle.requestPermission(opts)) === 'granted';
}

// Returns false (and shows the welcome screen with the error) if the folder can't be read.
async function scanAndShow() {
  await flushPendingSaves();
  $app.parentElement.classList.add('wrap--content');
  $app.innerHTML = `<div class="spinner">סורק תיקיות…</div>`;
  modelCache.clear();
  students = [];
  allGrades = {};
  try {
    for await (const entry of rootHandle.values()) {
      if (entry.kind !== 'directory') continue;
      const idx = await getFile(entry, 'standalone_open', 'index.html');
      if (!idx) continue;
      const html = await idx.text();
      students.push({ id: entry.name, dir: entry, html, meta: quickMeta(html) });
      
      // Load student grades
      try {
        const fh = await entry.getFileHandle('grades.json');
        const file = await fh.getFile();
        allGrades[entry.name] = JSON.parse(await file.text()) || {};
      } catch (e) {
        allGrades[entry.name] = {};
      }
    }
  } catch (e) {
    noteError(e);
    showWelcome(rootHandle?.name, `לא ניתן לקרוא את התיקייה: ${e.message}`);
    return false;
  }
  students.sort((a, b) => a.id.localeCompare(b.id, 'he', { numeric: true }));
  return true;
}

async function pickFolder() {
  if (!window.showDirectoryPicker) {
    showWelcome(null, 'הדפדפן הזה אינו תומך בבחירת תיקייה. השתמשו ב-Chrome או Edge.');
    return;
  }
  try {
    rootHandle = await window.showDirectoryPicker({ id: 'exam-data', mode: 'readwrite' });
  } catch (e) {
    if (e.name === 'AbortError') return; // user cancelled
    showWelcome(null, e.message); return;
  }
  await saveHandle(rootHandle);
  await addRecent(rootHandle);
  history.replaceState(null, '', location.pathname);
  route();
}

// Reopen a folder from the recent list (click = user gesture for requestPermission).
async function openFolder(h) {
  try {
    if (!(await ensurePermission(h))) { showWelcome(rootHandle?.name || null, 'ההרשאה לתיקייה נדחתה.'); return; }
    await flushPendingSaves();
    rootHandle = h;
    await saveHandle(h);
    await addRecent(h);
    history.replaceState(null, '', location.pathname);
    route();
  } catch (e) { showWelcome(rootHandle?.name || null, e.message); }
}

async function resumeFolder() {
  try {
    const h = await loadHandle();
    if (!h) return pickFolder();
    if (!(await ensurePermission(h))) { showWelcome(h.name, 'ההרשאה לתיקייה נדחתה.'); return; }
    rootHandle = h;
    await addRecent(h);
    history.replaceState(null, '', location.pathname);
    route();
  } catch (e) { showWelcome(null, e.message); }
}

// Sync a clean virtual pathname for analytics (landing / list / exam) without
// touching the hash router. replaceState keeps the history stack intact (back
// button unaffected); Vercel Web Analytics picks up the path change as a
// pageview. The student id stays in the hash and is never put in the path.
function trackView(path) {
  if (location.pathname !== path) {
    history.replaceState(history.state, '', path + location.hash);
  }
  // GA4 gets the path only — never the hash (student id). See analytics.js.
  if (window.gaPageView) window.gaPageView(path);
}

async function route() {
  const id = decodeURIComponent(location.hash.replace(/^#/, ''));
  if (id === 'welcome' || (!rootHandle && !id)) {
    trackView('/');
    const lastName = await loadHandle().then(h => h ? h.name : null).catch(() => null);
    showWelcome(lastName);
    return;
  }
  if (!rootHandle) return;

  if (id) {
    trackView('/exam');
    // After a refresh the folder is restored but not yet scanned: scan first,
    // or showStudent can't find the id and falls back to the list.
    if (!students.length && !(await scanAndShow())) return;
    showStudent(id);
  } else {
    trackView('/students');
    // Rescan when returning to the list, to pick up newly added student folders.
    if (!(await scanAndShow())) return;
    showNav();
  }
}

window.addEventListener('hashchange', route);

(async function init() {
  if (!window.showDirectoryPicker) { showWelcome(null, 'דרוש דפדפן Chrome או Edge (תמיכה בבחירת תיקייה מקומית).'); return; }
  let h = null;
  try { h = await loadHandle(); } catch {}
  // If we still hold permission from a previous visit (persistent grant / PWA),
  // silently restore the folder and route to the current path + hash so a
  // refresh stays on the same view. requestPermission needs a user gesture, so
  // when the grant has lapsed we fall back to the welcome screen's resume button.
  if (h) {
    try {
      if (await h.queryPermission({ mode: 'readwrite' }) === 'granted') {
        rootHandle = h;
        // On a fresh load the path says which view the visitor asked for: a bare
        // "/" (typed or refreshed) is the landing page, with the folder ready to
        // resume. Anything else (/students, /exam#id) restores that view.
        if (location.pathname === '/' && !location.hash) {
          trackView('/');
          showWelcome(h.name);
        } else {
          route();
        }
        return;
      }
    } catch {}
  }
  showWelcome(h ? h.name : null);
})();

// ---------- Lightbox ----------
document.addEventListener('click', e => {
  const thumb = e.target.closest('a.thumb');
  const snapCrop = e.target.closest('.snap-crop');
  const lightbox = e.target.closest('#lightbox');
  
  if (thumb) {
    e.preventDefault();
    showLightbox(thumb.href);
  } else if (snapCrop) {
    let imgUrl = null;
    if (snapCrop.tagName === 'IMG') {
      imgUrl = snapCrop.src;
    } else if (snapCrop.style.backgroundImage) {
      const match = snapCrop.style.backgroundImage.match(/url\("?(.+?)"?\)/);
      if (match) imgUrl = match[1];
    }
    if (imgUrl) showLightbox(imgUrl);
  } else if (lightbox) {
    hideLightbox();
  }
});

function showLightbox(url) {
  const $lightbox = document.getElementById('lightbox');
  const $img = document.getElementById('lightbox-img');
  if ($lightbox && $img) {
    $img.src = url;
    $lightbox.classList.add('active');
  }
}

function hideLightbox() {
  const $lightbox = document.getElementById('lightbox');
  const $img = document.getElementById('lightbox-img');
  if ($lightbox) {
    $lightbox.classList.remove('active');
    setTimeout(() => { if ($img) $img.src = ''; }, 250);
  }
}

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') hideLightbox();
});
