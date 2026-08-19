#!/usr/bin/env node
/**
 * Daily Job Search Pipeline
 * ------------------------------------------------------------
 * Stage 1  Collect    - pull postings from multiple job board APIs
 * Stage 2  Dedupe     - drop repeats and anything seen on a previous run
 * Stage 3  Filter     - strict title matching against your target roles
 * Stage 4  Score      - Claude scores each job against your profile
 * Stage 5  Generate   - tailored cover letter + resume bullets for top matches
 * Stage 6  Report     - self-contained HTML digest, opened in your browser
 *
 * Everything personal lives in config.json, profile.md and .env.
 * This file should not need editing.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { exec } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const HISTORY_FILE = path.join(ROOT, '.history.json');

/* ------------------------------------------------------------------ */
/* Setup                                                               */
/* ------------------------------------------------------------------ */

function loadEnv() {
  const envPath = path.join(ROOT, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (!process.env[key]) process.env[key] = value;
  }
}

function die(message) {
  console.error(`\n  ${message}\n`);
  process.exit(1);
}

loadEnv();

if (!fs.existsSync(path.join(ROOT, 'config.json'))) {
  die('No config.json found. Copy config.example.json to config.json and fill it in.');
}

const CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const PROFILE_PATH = path.join(ROOT, CONFIG.profileFile || 'profile.md');

if (!fs.existsSync(PROFILE_PATH)) {
  die(`No ${CONFIG.profileFile || 'profile.md'} found. Copy profile.example.md and paste in your resume.`);
}

const PROFILE = fs.readFileSync(PROFILE_PATH, 'utf8');
const MODEL = CONFIG.model || 'claude-sonnet-5';
const SOURCES = CONFIG.sources || {};

const log = (msg) => console.log(msg);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------ */
/* Stage 1 — Collect                                                   */
/* ------------------------------------------------------------------ */

const UA = 'Mozilla/5.0 (compatible; job-pipeline-kit/1.0)';

async function getJSON(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: { 'User-Agent': UA, ...(options.headers || {}) },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function normalize(raw) {
  return {
    title: (raw.title || '').trim(),
    company: (raw.company || 'Unknown').trim(),
    location: (raw.location || '').trim(),
    url: raw.url || '',
    description: (raw.description || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 6000),
    source: raw.source,
    posted: raw.posted || '',
  };
}

const collectors = {
  async remoteok() {
    const data = await getJSON('https://remoteok.com/api');
    return data.slice(1).map((j) => normalize({
      title: j.position, company: j.company, location: j.location || 'Remote',
      url: j.url, description: j.description, source: 'RemoteOK', posted: j.date,
    }));
  },

  async arbeitnow() {
    const data = await getJSON('https://www.arbeitnow.com/api/job-board-api');
    return (data.data || []).map((j) => normalize({
      title: j.title, company: j.company_name, location: j.location,
      url: j.url, description: j.description, source: 'Arbeitnow',
    }));
  },

  async jobicy() {
    const data = await getJSON('https://jobicy.com/api/v2/remote-jobs?count=50');
    return (data.jobs || []).map((j) => normalize({
      title: j.jobTitle, company: j.companyName, location: j.jobGeo,
      url: j.url, description: j.jobExcerpt, source: 'Jobicy', posted: j.pubDate,
    }));
  },

  async himalayas() {
    const data = await getJSON('https://himalayas.app/jobs/api?limit=50');
    return (data.jobs || []).map((j) => normalize({
      title: j.title, company: j.companyName, location: (j.locationRestrictions || []).join(', ') || 'Remote',
      url: j.applicationLink || j.guid, description: j.description, source: 'Himalayas',
    }));
  },

  // --- RapidAPI sources (optional, need RAPIDAPI_KEY) ---

  async jsearch() {
    const key = process.env.RAPIDAPI_KEY;
    if (!key) throw new Error('RAPIDAPI_KEY not set');
    const out = [];
    for (const query of CONFIG.searchQueries || []) {
      const url = `https://jsearch.p.rapidapi.com/search?query=${encodeURIComponent(query)}&page=1&num_pages=1`;
      const data = await getJSON(url, {
        headers: { 'x-rapidapi-key': key, 'x-rapidapi-host': 'jsearch.p.rapidapi.com' },
      });
      for (const j of data.data || []) {
        out.push(normalize({
          title: j.job_title, company: j.employer_name,
          location: [j.job_city, j.job_state].filter(Boolean).join(', ') || (j.job_is_remote ? 'Remote' : ''),
          url: j.job_apply_link, description: j.job_description,
          source: 'JSearch', posted: j.job_posted_at_datetime_utc,
        }));
      }
      await sleep(1200); // stay inside free-tier rate limits
    }
    return out;
  },

  async indeed12() {
    const key = process.env.RAPIDAPI_KEY;
    if (!key) throw new Error('RAPIDAPI_KEY not set');
    const out = [];
    const loc = CONFIG.location?.city || '';
    for (const query of (CONFIG.searchQueries || []).slice(0, 2)) { // low free-tier quota
      const url = `https://indeed12.p.rapidapi.com/jobs/search?query=${encodeURIComponent(query)}&location=${encodeURIComponent(loc)}`;
      const data = await getJSON(url, {
        headers: { 'x-rapidapi-key': key, 'x-rapidapi-host': 'indeed12.p.rapidapi.com' },
      });
      for (const j of data.hits || []) {
        out.push(normalize({
          title: j.title, company: j.company_name, location: j.location,
          url: j.link || `https://www.indeed.com/viewjob?jk=${j.id}`,
          description: j.description || j.title, source: 'Indeed',
        }));
      }
      await sleep(1500);
    }
    return out;
  },
};

async function collect() {
  log('\nStage 1  Collecting postings');
  const all = [];
  for (const [name, enabled] of Object.entries(SOURCES)) {
    if (!enabled || !collectors[name]) continue;
    try {
      const jobs = await collectors[name]();
      all.push(...jobs);
      log(`         ${name}: ${jobs.length}`);
    } catch (err) {
      log(`         ${name}: skipped (${err.message})`);
    }
  }
  log(`         total: ${all.length}`);
  return all;
}

/* ------------------------------------------------------------------ */
/* Stage 2 — Dedupe                                                    */
/* ------------------------------------------------------------------ */

function loadHistory() {
  try { return new Set(JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8')).seen || []); }
  catch { return new Set(); }
}

function saveHistory(seen) {
  fs.writeFileSync(HISTORY_FILE, JSON.stringify({ seen: [...seen].slice(-3000) }, null, 2));
}

const fingerprint = (j) =>
  `${j.company.toLowerCase().replace(/[^a-z0-9]/g, '')}::${j.title.toLowerCase().replace(/[^a-z0-9]/g, '')}`;

function dedupe(jobs, history) {
  log('\nStage 2  Removing duplicates and previously seen roles');
  const seenThisRun = new Set();
  const out = [];
  for (const job of jobs) {
    if (!job.title || !job.url) continue;
    const fp = fingerprint(job);
    if (seenThisRun.has(fp) || history.has(fp)) continue;
    seenThisRun.add(fp);
    job.fingerprint = fp;
    out.push(job);
  }
  log(`         ${out.length} new`);
  return out;
}

/* ------------------------------------------------------------------ */
/* Stage 3 — Filter                                                    */
/* ------------------------------------------------------------------ */

function filterByTitle(jobs) {
  log('\nStage 3  Filtering against target titles');
  const targets = (CONFIG.targetTitles || []).map((t) => t.toLowerCase());
  const excludes = (CONFIG.excludeTitles || []).map((t) => t.toLowerCase());
  const out = jobs.filter((job) => {
    const title = job.title.toLowerCase();
    if (excludes.some((x) => title.includes(x))) return false;
    return targets.some((t) => title.includes(t));
  });
  log(`         ${out.length} relevant`);
  return out;
}

/* ------------------------------------------------------------------ */
/* Claude API helper                                                   */
/* ------------------------------------------------------------------ */

async function askClaude(prompt, maxTokens = 1500) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: maxTokens,
      messages: [{ role: 'user', content: prompt }],
    }),
  });
  if (!res.ok) throw new Error(`Claude API ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  return data.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
}

function parseJSON(text) {
  const cleaned = text.replace(/```json|```/g, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('No JSON in response');
  return JSON.parse(cleaned.slice(start, end + 1));
}

/* ------------------------------------------------------------------ */
/* Stage 4 — Score                                                     */
/* ------------------------------------------------------------------ */

function scoringPrompt(job) {
  const w = CONFIG.scoringWeights || {};
  return `You are screening a job posting for a specific candidate. Be honest and calibrated: most jobs are not a strong match.

CANDIDATE PROFILE
${PROFILE}

CANDIDATE CONSTRAINTS
Base location: ${CONFIG.location?.city || 'not specified'}${CONFIG.location?.state ? ', ' + CONFIG.location.state : ''}
Open to remote: ${CONFIG.location?.remoteOk ? 'yes' : 'no'}
Must have: ${(CONFIG.mustHaves || []).join('; ') || 'none specified'}
Deal breakers: ${(CONFIG.dealBreakers || []).join('; ') || 'none specified'}

JOB POSTING
Title: ${job.title}
Company: ${job.company}
Location: ${job.location}
Description: ${job.description}

Score 0-100 using these weights:
- Skills overlap (${w.skillsMatch ?? 30}%)
- Title and function fit (${w.titleMatch ?? 25}%)
- Seniority fit (${w.seniority ?? 20}%)
- Location eligibility (${w.locationFit ?? 15}%) — if the candidate is not eligible to work at this location, cap the total score at 25
- Industry and mission fit (${w.industryFit ?? 10}%)

Respond with JSON only, no preamble or markdown:
{
  "score": 0-100,
  "verdict": "one sentence on why this score",
  "locationEligible": true/false,
  "strengths": ["two or three specific overlaps with the candidate's background"],
  "gaps": ["one or two honest gaps"],
  "redFlags": ["anything concerning in the posting, or empty array"]
}`;
}

async function scoreJobs(jobs) {
  log('\nStage 4  Scoring against your profile');
  const capped = jobs.slice(0, CONFIG.maxJobsToScore || 40);
  if (capped.length < jobs.length) {
    log(`         capping at ${capped.length} of ${jobs.length} to control API cost`);
  }
  const scored = [];
  for (let i = 0; i < capped.length; i++) {
    const job = capped[i];
    try {
      const result = parseJSON(await askClaude(scoringPrompt(job), 900));
      scored.push({ ...job, ...result });
      process.stdout.write(`\r         scored ${i + 1}/${capped.length}`);
    } catch (err) {
      log(`\n         skipped "${job.title}" (${err.message})`);
    }
  }
  const threshold = CONFIG.scoreThreshold ?? 60;
  const passing = scored.filter((j) => j.score >= threshold).sort((a, b) => b.score - a.score);
  log(`\n         ${passing.length} scored ${threshold} or above`);
  return { scored, passing };
}

/* ------------------------------------------------------------------ */
/* Stage 5 — Generate                                                  */
/* ------------------------------------------------------------------ */

async function generateDocs(jobs) {
  const cutoff = CONFIG.generateDocsAbove ?? 75;
  const targets = jobs.filter((j) => j.score >= cutoff);
  log(`\nStage 5  Drafting materials for ${targets.length} top matches`);

  for (let i = 0; i < targets.length; i++) {
    const job = targets[i];
    const prompt = `Write application materials for this candidate and role. Use only facts present in the profile — never invent experience, titles, dates or metrics.

CANDIDATE PROFILE
${PROFILE}

ROLE
${job.title} at ${job.company}
${job.description.slice(0, 3000)}

Respond with JSON only, no preamble or markdown:
{
  "coverLetter": "3 short paragraphs, plain text, no placeholders like [Company]. Specific, not generic. Under 220 words.",
  "resumeBullets": ["three rewritten bullets from the candidate's real experience, angled toward this posting"],
  "talkingPoints": ["two things to raise in a first-round conversation"]
}`;
    try {
      const result = parseJSON(await askClaude(prompt, 1600));
      Object.assign(job, result);
      process.stdout.write(`\r         drafted ${i + 1}/${targets.length}`);
    } catch (err) {
      log(`\n         draft failed for "${job.title}" (${err.message})`);
    }
  }
  if (targets.length) log('');
  return jobs;
}

/* ------------------------------------------------------------------ */
/* Stage 6 — Report                                                    */
/* ------------------------------------------------------------------ */

const esc = (s = '') =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function buildReport(passing, stats) {
  const date = new Date().toLocaleDateString(undefined, {
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric',
  });

  const cards = passing.map((j) => {
    const band = j.score >= 80 ? '#0f766e' : j.score >= 65 ? '#b45309' : '#57534e';
    const list = (arr, label) => !arr?.length ? '' :
      `<div class="block"><span class="label">${label}</span><ul>${arr.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>`;

    return `<article class="card">
      <div class="top">
        <div>
          <h2>${esc(j.title)}</h2>
          <p class="meta">${esc(j.company)} &middot; ${esc(j.location || 'Location not listed')} &middot; ${esc(j.source)}</p>
        </div>
        <div class="score" style="background:${band}">${j.score}</div>
      </div>
      <p class="verdict">${esc(j.verdict)}</p>
      ${list(j.strengths, 'Strengths')}
      ${list(j.gaps, 'Gaps')}
      ${list(j.redFlags, 'Red flags')}
      ${list(j.resumeBullets, 'Suggested resume bullets')}
      ${list(j.talkingPoints, 'Talking points')}
      ${j.coverLetter ? `<div class="block"><span class="label">Draft cover letter</span><pre>${esc(j.coverLetter)}</pre></div>` : ''}
      <a class="apply" href="${esc(j.url)}" target="_blank" rel="noopener">Open posting &rarr;</a>
    </article>`;
  }).join('');

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Job Digest — ${esc(date)}</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin:0; padding:32px 20px 64px; background:#faf9f7; color:#1c1917;
         font:16px/1.6 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif; }
  .wrap { max-width:780px; margin:0 auto; }
  header { border-bottom:2px solid #1c1917; padding-bottom:16px; margin-bottom:28px; }
  h1 { margin:0 0 4px; font-size:26px; letter-spacing:-.02em; }
  .sub { color:#57534e; font-size:14px; }
  .card { background:#fff; border:1px solid #e7e5e4; border-radius:10px; padding:20px; margin-bottom:18px; }
  .top { display:flex; justify-content:space-between; gap:16px; align-items:flex-start; }
  h2 { margin:0; font-size:18px; letter-spacing:-.01em; }
  .meta { margin:4px 0 0; color:#57534e; font-size:13px; }
  .score { color:#fff; font-weight:700; font-size:17px; min-width:52px; height:52px;
           border-radius:8px; display:flex; align-items:center; justify-content:center; flex:none; }
  .verdict { margin:14px 0 4px; }
  .block { margin-top:14px; }
  .label { display:block; font-size:11px; font-weight:700; text-transform:uppercase;
           letter-spacing:.08em; color:#78716c; margin-bottom:6px; }
  ul { margin:0; padding-left:20px; }
  li { margin-bottom:4px; }
  pre { white-space:pre-wrap; font:inherit; background:#faf9f7; border:1px solid #e7e5e4;
        border-radius:6px; padding:14px; margin:0; }
  .apply { display:inline-block; margin-top:16px; background:#1c1917; color:#fff;
           text-decoration:none; padding:9px 16px; border-radius:6px; font-size:14px; font-weight:600; }
  .empty { background:#fff; border:1px dashed #d6d3d1; border-radius:10px; padding:32px; text-align:center; color:#57534e; }
</style></head>
<body><div class="wrap">
<header>
  <h1>Job Digest</h1>
  <p class="sub">${esc(date)} &middot; ${stats.collected} collected &middot; ${stats.relevant} relevant &middot; ${stats.scored} scored &middot; ${passing.length} above threshold</p>
</header>
${passing.length ? cards : '<div class="empty">No matches above your threshold today. The pipeline ran clean — try widening targetTitles or lowering scoreThreshold in config.json.</div>'}
</div></body></html>`;
}

function writeReport(html) {
  const desktop = path.join(os.homedir(), 'Desktop');
  const dir = fs.existsSync(desktop) ? desktop : path.join(ROOT, 'reports');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `job-digest-${new Date().toISOString().slice(0, 10)}.html`);
  fs.writeFileSync(file, html);
  return file;
}

function openFile(file) {
  const cmd = process.platform === 'darwin' ? 'open'
            : process.platform === 'win32' ? 'start ""'
            : 'xdg-open';
  exec(`${cmd} "${file}"`);
}

/* ------------------------------------------------------------------ */
/* Run                                                                 */
/* ------------------------------------------------------------------ */

const DEMO_JOBS = [
  {
    title: 'Security Analyst', company: 'Northwind Systems', location: 'San Francisco, CA',
    url: 'https://example.com/job/1', source: 'JSearch', score: 87,
    verdict: 'Strong overlap on audit ownership and vendor risk; slightly light on detection tooling.',
    strengths: ['Ran a SOC 2 Type II audit end to end', 'Vendor security reviews at volume'],
    gaps: ['No hands-on SIEM tuning listed'], redFlags: [],
    resumeBullets: ['Led SOC 2 Type II readiness across three business units, closing 40+ control gaps.'],
    talkingPoints: ['Ask which detection stack the team runs today.'],
    coverLetter: 'This is a demo report. With real API keys configured, a tailored cover letter appears here.',
  },
  {
    title: 'GRC Analyst', company: 'Harbor Data', location: 'Remote (US)',
    url: 'https://example.com/job/2', source: 'RemoteOK', score: 68,
    verdict: 'Good functional fit; the posting leans more policy than the candidate prefers.',
    strengths: ['Policy authoring and evidence collection'], gaps: ['Less regulated-industry exposure'],
    redFlags: ['Contract length not stated'],
  },
];

async function runDemo() {
  log('Demo mode — sample report, no API calls made\n');
  const file = writeReport(buildReport(DEMO_JOBS, { collected: 214, relevant: 12, scored: 12 }));
  log(`Report: ${file}\n`);
  if (CONFIG.openReportWhenDone !== false) openFile(file);
}

if (process.argv.includes('--demo')) {
  await runDemo();
  process.exit(0);
}
if (!process.env.ANTHROPIC_API_KEY) {
  die('No ANTHROPIC_API_KEY found. Copy .env.example to .env and add your key.');
}

(async () => {
  const started = Date.now();
  log('Daily Job Search Pipeline');

  const history = loadHistory();
  const collected = await collect();
  const fresh = dedupe(collected, history);
  const relevant = filterByTitle(fresh);

  if (!relevant.length) {
    log('\nNothing new matched your target titles today.\n');
    return;
  }

  const { scored, passing } = await scoreJobs(relevant);
  await generateDocs(passing);

  log('\nStage 6  Building report');
  const file = writeReport(buildReport(passing, {
    collected: collected.length, relevant: relevant.length, scored: scored.length,
  }));

  // Only mark jobs as seen once they made it through scoring, so an API
  // failure never silently loses a posting.
  for (const job of scored) history.add(job.fingerprint);
  saveHistory(history);

  log(`         ${file}`);
  log(`\nDone in ${Math.round((Date.now() - started) / 1000)}s\n`);
  if (CONFIG.openReportWhenDone !== false) openFile(file);
})().catch((err) => {
  console.error(`\nPipeline failed: ${err.message}\n`);
  process.exit(1);
});
