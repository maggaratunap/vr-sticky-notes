// Group rankings from a Microsoft Forms (or Google Forms) results export: .xlsx or .csv.
//
// Two survey layouts are understood:
//  - "long": each response names the group it is about (a question such as "Which group are you
//    evaluating?"), and the rating questions in that response are its scores;
//  - "wide": each rating question is about one group ("Rate Group 1", "Group 2 - Presentation").
// A response's score is the sum of its rating questions. A group's total is the sum over all
// responses about it; its average is that total divided by the number of those responses.
// Ratings are numbers; agree/disagree and poor/excellent answers count 1-5.
// Who answered (ID, times, email, name) is never kept, and neither are free-text answers.
'use strict';

const DROP = /^(id|start time|completion time|email|name|last modified time|quiz feedback|feedback\b.*|posted time|grade posted to learners)$/i;
const LIKERT = new Map([
  ['strongly disagree', 1], ['disagree', 2], ['neutral', 3], ['neither agree nor disagree', 3], ['agree', 4], ['strongly agree', 5],
  ['very poor', 1], ['poor', 2], ['fair', 3], ['average', 3], ['good', 4], ['very good', 4], ['excellent', 5],
  ['very dissatisfied', 1], ['dissatisfied', 2], ['satisfied', 4], ['very satisfied', 5]
]);
const MAX_ROWS = 5000, MAX_COLS = 120, MAX_GROUPS = 60;

function scoreOf(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean' || v instanceof Date) return null;
  const s = String(v).trim().toLowerCase();
  if (LIKERT.has(s)) return LIKERT.get(s);
  const m = s.match(/^(-?\d+(?:\.\d+)?)(?:\s*(?:\/\s*\d+|stars?|points?|pts?))?$/);
  return m ? Number(m[1]) : null;
}
const text = (v) => (v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v)).replace(/\s+/g, ' ').trim();

// "Rate Group 3", "Team B - delivery", "Booth 12" -> "Group 3", "Team B", "Booth 12"
function groupInHeader(h) {
  const m = String(h).match(/\b(group|team|booth)\s*#?\s*(\d{1,3}|[A-Z])\b/i);
  return m ? `${m[1][0].toUpperCase()}${m[1].slice(1).toLowerCase()} ${m[2].toUpperCase()}` : null;
}
function groupName(v, word) {
  const t = text(v);
  if (!t) return null;
  if (/^\d{1,3}$/.test(t)) return `${word} ${Number(t)}`;
  const inside = groupInHeader(t);
  if (inside && inside.length >= t.length - 2) return inside;
  return t.slice(0, 40);
}

// ---- reading the file ----
function parseCsv(str) {
  str = str.replace(/^﻿/, '');
  const first = str.split(/\r?\n/, 1)[0] || '';
  const sep = (first.match(/\t/g) || []).length > (first.match(/,/g) || []).length ? '\t' : (first.match(/;/g) || []).length > (first.match(/,/g) || []).length ? ';' : ',';
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < str.length; i++) {
    const c = str[i];
    if (q) {
      if (c === '"') { if (str[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && str[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
      if (rows.length > MAX_ROWS + 1) break;
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x !== ''));
}
async function readTable(buf, ext) {
  let rows;
  if (ext === '.csv' || ext === '.tsv' || ext === '.txt') rows = parseCsv(buf.toString('utf8'));
  else {
    const { default: readXlsx } = await import('read-excel-file/node');
    const sheets = await readXlsx(buf);
    const first = Array.isArray(sheets) && sheets[0] && sheets[0].data ? sheets[0].data : sheets;
    rows = first;
  }
  if (!Array.isArray(rows) || rows.length < 2) throw new Error('The file has no responses in it.');
  const head = rows[0].slice(0, MAX_COLS).map((h, i) => text(h) || `Question ${i + 1}`);
  return { head, body: rows.slice(1, MAX_ROWS + 1).map((r) => head.map((_, i) => r[i])) };
}

// ---- what to keep, and a first guess at how to score it ----
async function load(buf, ext) {
  const { head, body } = await readTable(buf, ext);
  const n = body.length;
  const cols = [];
  head.forEach((h, i) => {
    if (DROP.test(h.replace(/\s*\d+$/, '').trim())) return;
    const vals = body.map((r) => r[i]).filter((v) => text(v) !== '');
    if (!vals.length) return;
    const nums = vals.filter((v) => scoreOf(v) !== null).length;
    const distinct = new Set(vals.map((v) => text(v).toLowerCase())).size;
    const isScore = nums >= Math.max(1, vals.length * 0.8);
    const isChoice = !isScore && distinct <= MAX_GROUPS && vals.every((v) => text(v).length <= 60);
    if (!isScore && !isChoice) return; // free text (comments) is not kept
    if (!isScore && /name|e-?mail|student id|net ?id|your id|m number|bear ?pass/i.test(h) && !/group|team|booth|project/i.test(h)) return; // who answered
    cols.push({ i, h, kind: isScore ? 'score' : 'choice', values: body.map((r) => (isScore ? scoreOf(r[i]) : text(r[i]) || null)) });
  });
  if (!cols.some((c) => c.kind === 'score')) throw new Error('No rating questions found: the file needs at least one question answered with numbers (or agree / disagree).');
  const table = { heads: cols.map((c) => c.h), kinds: cols.map((c) => c.kind), rows: Array.from({ length: n }, (_, r) => cols.map((c) => c.values[r])) };
  return { table, config: guess(table) };
}
function guess(t) {
  const score = t.kinds.map((k, j) => (k === 'score' ? j : -1)).filter((j) => j >= 0);
  const wide = score.filter((j) => groupInHeader(t.heads[j]));
  if (new Set(wide.map((j) => groupInHeader(t.heads[j]))).size >= 2) return { layout: 'wide', group: null, scores: wide };
  const choice = t.kinds.map((k, j) => (k === 'choice' ? j : -1)).filter((j) => j >= 0);
  const named = choice.find((j) => /group|team|booth|presenter|project|evaluat|rating for|which/i.test(t.heads[j]));
  const gnum = score.find((j) => /group|team|booth/i.test(t.heads[j])); // "Group number" answered with a number
  const group = named !== undefined ? named : gnum !== undefined ? gnum : choice[0] !== undefined ? choice[0] : null;
  return { layout: 'long', group, scores: score.filter((j) => j !== group && !/^total points$/i.test(t.heads[j])) };
}

// ---- the ranking ----
function rank(t, cfg) {
  const groups = new Map();
  const add = (name, v) => {
    const k = name.toLowerCase();
    if (!groups.has(k)) { if (groups.size >= MAX_GROUPS) return null; groups.set(k, { group: name, total: 0, n: 0 }); }
    const g = groups.get(k); g.total += v; return g;
  };
  let responses = 0;
  if (cfg.layout === 'wide') {
    for (const row of t.rows) {
      const per = new Map();
      for (const j of cfg.scores) {
        const v = row[j], name = groupInHeader(t.heads[j]) || t.heads[j];
        if (typeof v !== 'number') continue;
        per.set(name, (per.get(name) || 0) + v);
      }
      if (per.size) responses++;
      for (const [name, v] of per) { const g = add(name, v); if (g) g.n++; }
    }
  } else if (cfg.group !== null && cfg.group !== undefined && t.heads[cfg.group] !== undefined) {
    const word = (t.heads[cfg.group].match(/group|team|booth/i) || ['Group'])[0];
    const Word = word[0].toUpperCase() + word.slice(1).toLowerCase();
    for (const row of t.rows) {
      const name = groupName(row[cfg.group], Word);
      if (!name) continue;
      let sum = 0, any = false;
      for (const j of cfg.scores) if (typeof row[j] === 'number') { sum += row[j]; any = true; }
      if (!any) continue;
      responses++;
      const g = add(name, sum); if (g) g.n++;
    }
  }
  const metric = cfg.metric === 'avg' ? 'avg' : 'total';
  const list = [...groups.values()].map((g) => ({ ...g, total: +g.total.toFixed(2), avg: g.n ? +(g.total / g.n).toFixed(2) : 0 }));
  list.sort((a, b) => b[metric] - a[metric] || b.n - a.n || a.group.localeCompare(b.group, undefined, { numeric: true }));
  let place = 0;
  list.forEach((g, i) => { if (i === 0 || g[metric] !== list[i - 1][metric]) place = i + 1; g.rank = place; });
  return { rows: list, responses };
}

function cleanConfig(t, cur, m) {
  const c = { ...cur };
  const okCol = (j) => Number.isInteger(j) && j >= 0 && j < t.heads.length;
  if (m.layout === 'long' || m.layout === 'wide') c.layout = m.layout;
  if (m.group === null || okCol(m.group)) c.group = m.group;
  if (Array.isArray(m.scores)) c.scores = [...new Set(m.scores.filter((j) => okCol(j) && t.kinds[j] === 'score'))].slice(0, MAX_COLS);
  if (m.metric === 'total' || m.metric === 'avg') c.metric = m.metric;
  if (typeof m.title === 'string') c.title = m.title.replace(/\s+/g, ' ').trim().slice(0, 60);
  if (typeof m.show === 'boolean') c.show = m.show;
  if (m.pos === null) c.pos = null;
  else if (Array.isArray(m.pos) && m.pos.length === 3 && m.pos.every((v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 400)) c.pos = m.pos.map((v) => Math.round(v * 1000) / 1000);
  return c;
}

module.exports = { load, rank, cleanConfig, scoreOf, groupInHeader, parseCsv };
