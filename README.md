# Daily Job Search Pipeline

A single script that runs your job search on demand or on schedule: it pulls postings from
several job boards, throws out the ones you've already seen, scores what's left
against your resume, drafts a cover letter & resume points for the strong matches, and
hands you a one page HTML report.

This drastically reduced & simplified my job-search process. 

Bring your own resume and API keys. Nothing personal ships in this repo.

---

## How it works

| Stage      | What happens |
|---|---|
| 1. Collect | Queries each enabled job board API |
| 2. Dedupe | Drops repeats within the run and anything from previous runs |
| 3. Filter | Keeps only titles matching your target list, drops exclusions |
| 4. Score | Claude scores each survivor 0–100 against your profile and constraints |
| 5. Generate | Costly, for high scorers only: cover letter, resume bullets, talking points |
| 6. Report | Builds a self-contained HTML digest, opens it, and saves a copy to Desktop |

Each stage prints what it did, so when the numbers look wrong you can see
exactly where they went wrong.

---

## Setup

### 1. Install Node.js

You need version 18 or newer.

### 2. Get the files

https://github.com/Helenabelena1/job-search-pipeline.git

No `npm install` needed. There are no dependencies.

### 3. Get an Anthropic API key(or your preferred API).

Add a few dollars of credit, and create a key. A daily run typically costs cents —
but set a spend limit in the console anyway, to be safe.

```bash
cp .env.example .env
```

Open `.env` and paste your key in.

### 4. Fill in your profile

Open 'profile.example.md' and replace the template with your real background. Plain text is ok, no formatting rules. **THE QUALITY OF WHAT YOU PUT IN YOUR PROFILE DETERMINES THE QUALITY OF YOUR RESULTS. BE THOROUGH** a vague profile produces vague scores. Save the finished version as 'profile.md'.

### 5. Configure your search

Open 'config.example.json'. The fields that matter most:

- **`targetTitles`** — substrings matched against job titles. `"security
  guard"` matches "Security Guard II". Be specific; a bare
  `"security"` will drag in every security guard posting in your area.
- **`excludeTitles`** — checked first, wins over targets. This is where you put
  the roles that pollute your results.
- **`location`** and **`dealBreakers`** — fed to the scorer. If a job isn't
  somewhere you can actually work, its score gets capped at 25.
- **`scoreThreshold`** — what makes it into the report. 60 is a good starting point.
- **`generateDocsAbove`** — what gets a drafted cover letter and resume bullets. This can become costly, so set your threshold carefully. Lower threshold = more expensive.
- **`maxJobsToScore`** — your cost ceiling. Each scored job is one API call.

Save the completed file as 'config.json'.

`config.json`, `profile.md` and `.env` are all gitignored. Fork this freely
without leaking your resume.

---

## Running it

Preview a sample report first, without spending anything:

```bash
node daily_search.mjs --demo
```

Then the real thing:

```bash
node daily_search.mjs
```

**Mac Users:** double click `Run Daily Search.command` instead. The first time,
right-click → Open to get past Gatekeeper. If it won't run, `chmod +x "Run
Daily Search.command"` in Terminal.

**Windows:** double-click `run-daily-search.bat`.

The report lands on your Desktop and opens automatically.

### Running it on a schedule

On a Mac, the least painful option is `cron`. `crontab -e`, then:

```
30 6 * * 1-5 cd /full/path/to/job-search-pipeline && /usr/local/bin/node daily_search.mjs
```

That's 6:30am on weekdays. Use `which node` to get the right path — cron
doesn't inherit your shell's PATH, which is the reason most people's first
attempt at this silently does nothing.

---

## Job sources

Four sources work with no key at all and are on by default:

| Source | Coverage |
|---|---|
| RemoteOK | Remote-first roles |
| Arbeitnow | Broad, Europe-weighted |
| Jobicy | Remote roles |
| Himalayas | Remote roles |

Two more need a free [RapidAPI](https://rapidapi.com) key. One key covers both,
but you subscribe to each API's free tier separately:

| Source | Coverage | Free tier |
|---|---|---|
| JSearch | Google for Jobs — pulls LinkedIn and Indeed | ~200/month |
| Indeed12 | Indeed direct | ~25/month |

To turn them on: add `RAPIDAPI_KEY` to `.env`, flip them to `true` in
`config.json`'s `sources` block. 

---

## Finetuning it

**Too few results.** Widen `targetTitles`, lower `scoreThreshold`, add more
`searchQueries`. Also check the Stage 3 line in the console: if Stage 1
collected 200 and Stage 3 kept 2, your title filter is the problem, not
your sources.

**Too much junk.** Tighten `excludeTitles` first — it's the cheapest fix.

**Scores feel wrong.** Scores reflect the quality of what's in `profile.md`. If everything
scores 70, your profile is probably too generic to differentiate against.
You can also reweight `scoringWeights`; they're passed straight into the
prompt.

**Same jobs every day.** `.history.json` tracks previous results & prevents them from re-appearing. To start fresh, delete that file.

**Cover letters sound generic.** Raise `generateDocsAbove` so it only drafts
for genuinely strong matches, and add more specificity to your profile.

---

## Honest limitations

- Free job boards can skew results.
- The scorer is a language model making a judgement call. I've applied to 60s and skipped 80s.
- **Never send a generated cover letter unread.** It drafts from your profile
  and it's instructed not to invent things, but you are the one signing it. Read every line.
- No test suite. This is a personal tool that I tidied up for sharing.

## A note on how this was built

I designed the pipeline, chose the scoring model and weights, and debugged it
over many iterations. I wrote a lot of it with Claude's help. Both of those
things are true and neither is interesting. What matters is whether it works
for you. If it breaks, open an issue and I'll take a look.

## License

MIT. Do what you like with it.
