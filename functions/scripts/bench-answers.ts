/**
 * Quality bench: asks Alia about 50 fixed questions (scripts/bench/questions.ts) through the same code
 * as the WhatsApp bot (answerTurn, with memory, skills, reminders and shops), grades each reply
 * (checks in code + an AI grader), measures the time and what each reply costs, and saves the run so the
 * next one can be compared with it.
 * Calls OpenAI: a few dollars per full run. Run it by hand before merging a change to Alia's
 * instructions or tools, not in the automatic tests.
 *
 * Run from functions/:
 *   npm run bench                              every question, twice
 *   npm run bench -- --runs 3                  three times each
 *   npm run bench -- --only reminders,doc-     an area, or ids starting with this
 *   npm run bench -- --compare bench-results/<file>.json   compare with that run (default: the last saved)
 *   npm run bench -- --show                    print every reply
 *   ALIA_MODEL=gpt-6.1-terra npm run bench     try another model (ALIA_EFFORT=medium works too)
 * Results are saved in functions/bench-results/ (git-ignored).
 */
import * as fs from 'fs';
import * as path from 'path';

for (const line of fs
  .readFileSync(path.join(__dirname, '..', '.env'), 'utf8')
  .split('\n')) {
  const idx = line.indexOf('=');
  if (idx > 0 && !line.trim().startsWith('#')) {
    const key = line.slice(0, idx).trim();
    const value = line
      .slice(idx + 1)
      .trim()
      .replace(/^['"]|['"]$/g, '');
    if (key && !process.env[key]) process.env[key] = value;
  }
}

import { answerTurn } from '../src/chat/turn';
import { kindOf } from '../src/chat/attachments';
import { fileStore } from '../src/memory/file-store';
import { LLM_Model } from '../src/services/openai.service';
import { Case, CASES } from './bench/questions';
import {
  aiChecks,
  codeChecks,
  GRADER_MODEL,
  makePdf,
  total,
} from './bench/grade';
import {
  Call,
  installMeter,
  meterCost,
  metered,
  responseCall,
} from './bench/meter';
import {
  FALLBACK_USD_TO_ILS,
  PRICES_READ_ON,
  WEB_SEARCH_PER_CALL,
} from './bench/prices';
import {
  Attempt,
  compareRuns,
  ils,
  Saved,
  summarizeAreas,
  summarizeQuestions,
} from './bench/report';

const RESULTS_DIR = path.join(__dirname, '..', 'bench-results');

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

async function usdToIls(): Promise<{ rate: number; source: string }> {
  try {
    const res = await fetch('https://boi.org.il/PublicApi/GetExchangeRates', {
      signal: AbortSignal.timeout(8000),
    });
    const usd = ((await res.json()) as any)?.exchangeRates?.find(
      (r: any) => r.key === 'USD',
    );
    if (usd?.currentExchangeRate)
      return {
        rate: usd.currentExchangeRate / (usd.unit || 1),
        source: `Bank of Israel, ${String(usd.lastUpdate).slice(0, 10)}`,
      };
  } catch {
    // fall through
  }
  return { rate: FALLBACK_USD_TO_ILS, source: 'fallback rate in prices.ts' };
}

const today = () =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jerusalem',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date());

/** Shekels by kind of call; web searches counted apart from the tokens of the answer. */
function costByKind(calls: Call[], rate: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const c of calls) {
    const searches = c.webSearches * WEB_SEARCH_PER_CALL * rate;
    const all = meterCost([c]).usd * rate;
    out[c.kind] = (out[c.kind] || 0) + all - searches;
    if (searches) out.web_search = (out.web_search || 0) + searches;
  }
  return out;
}

async function attempt(
  c: Case,
  run: number,
  index: number,
  rate: number,
  date: string,
  grader: { usd: number },
): Promise<Attempt> {
  const store = fileStore();
  const phone = `97250000${String(index).padStart(4, '0')}`; // made up, one per question
  const calls: Call[] = [];
  const errors: string[] = [];
  let reply = '';
  let seconds = 0;
  let tools: string[] = [];
  let toolResults: { name: string; text: string }[] = [];
  for (let t = 0; t < c.turns.length; t++) {
    const last = t === c.turns.length - 1;
    const attachments =
      last && c.pdf
        ? [
            {
              ...kindOf('application/pdf')!,
              data: makePdf(c.pdf),
              filename: 'document.pdf',
            },
          ]
        : [];
    const started = Date.now();
    const { result, meter } = await metered(async () => {
      const turn = await answerTurn({
        store,
        phone,
        text: c.turns[t],
        defaultLanguage: c.language,
        attachments,
      });
      const ready = (Date.now() - started) / 1000;
      await turn.finish();
      return { reply: turn.reply, ready };
    });
    calls.push(...meter.calls);
    errors.push(...meter.errors);
    if (last) {
      reply = result.reply;
      seconds = result.ready;
      tools = meter.tools;
      toolResults = meter.toolResults;
    }
  }
  errors.push(
    ...meterCost(calls).unpriced.map(
      (m) => `unpriced model ${m}: add it to scripts/bench/prices.ts`,
    ),
  );
  const checks = codeChecks(c, reply, tools);
  const ai = await aiChecks(c, reply, date, toolResults);
  if (ai.graderCost)
    grader.usd += meterCost([responseCall('answer', ai.graderCost)]).usd;
  const all = [...ai.checks, ...checks];
  const byKind = costByKind(calls, rate);
  return {
    id: c.id,
    area: c.area,
    run,
    reply,
    seconds,
    tools,
    checks: all,
    score: total(all),
    problem: ai.problem,
    ils: Object.values(byKind).reduce((s, x) => s + x, 0),
    replies: c.turns.length,
    ilsByKind: byKind,
    errors: [...new Set(errors)],
  };
}

async function pool<T>(
  jobs: (() => Promise<T>)[],
  size: number,
  onDone: (n: number) => void,
): Promise<T[]> {
  const out: T[] = new Array(jobs.length);
  let next = 0;
  let done = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, jobs.length) }, async () => {
      while (next < jobs.length) {
        const i = next++;
        out[i] = await jobs[i]();
        onDone(++done);
      }
    }),
  );
  return out;
}

const pad = (s: string | number, n: number) => String(s).padEnd(n);
const padL = (s: string | number, n: number) => String(s).padStart(n);

function latestSaved(except: string): string | undefined {
  if (!fs.existsSync(RESULTS_DIR)) return undefined;
  return fs
    .readdirSync(RESULTS_DIR)
    .filter((f) => f.endsWith('.json') && path.join(RESULTS_DIR, f) !== except)
    .sort()
    .pop();
}

async function main() {
  const runs = Math.max(1, Number(arg('runs') || 2));
  const only = (arg('only') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const cases = CASES.filter(
    (c) => !only.length || only.some((o) => c.area === o || c.id.startsWith(o)),
  );
  if (!cases.length)
    throw new Error(`No question matches --only ${only.join(',')}`);
  const model = process.env.ALIA_MODEL || LLM_Model.gpt_5;
  const { rate, source } = await usdToIls();
  const date = today();
  installMeter();

  console.log(
    `Bench: ${cases.length} questions × ${runs} runs · model ${model}${process.env.ALIA_EFFORT ? ` (effort ${process.env.ALIA_EFFORT})` : ''} · grader ${GRADER_MODEL}`,
  );
  console.log(
    `Prices of ${PRICES_READ_ON} · $1 = ₪${rate.toFixed(3)} (${source})\n`,
  );

  const grader = { usd: 0 };
  const jobs = cases.flatMap((c, i) =>
    Array.from(
      { length: runs },
      (_, r) => () => attempt(c, r + 1, i, rate, date, grader),
    ),
  );
  const started = Date.now();
  const attempts = await pool(jobs, Number(arg('concurrency') || 6), (n) =>
    process.stdout.write(`\r  ${n}/${jobs.length} answered and graded`),
  );
  console.log(` in ${Math.round((Date.now() - started) / 1000)}s\n`);

  const questions = summarizeQuestions(attempts);
  const areas = summarizeAreas(questions);

  if (flag('show')) {
    for (const a of attempts) {
      console.log(
        `━━ ${a.id} (run ${a.run}) · ${a.score}/100 · ${a.seconds.toFixed(1)}s · ${ils(a.ils)} · tools: ${a.tools.join(', ') || '-'}`,
      );
      console.log(
        a.reply
          .split('\n')
          .map((l) => '   │ ' + l)
          .join('\n') + '\n',
      );
    }
  }

  console.log(
    `${pad('AREA', 22)}${padL('QUESTIONS', 10)}${padL('SCORE', 8)}${padL('TIME', 9)}${padL('₪/REPLY', 10)}`,
  );
  for (const a of areas) {
    if (a.area === 'TOTAL') console.log('─'.repeat(59));
    console.log(
      `${pad(a.area, 22)}${padL(a.questions, 10)}${padL(a.score, 8)}${padL(a.seconds.toFixed(1) + 's', 9)}${padL(ils(a.ilsPerReply), 10)}`,
    );
  }

  const kinds: Record<string, number> = {};
  for (const a of attempts)
    for (const [k, v] of Object.entries(a.ilsByKind))
      kinds[k] = (kinds[k] || 0) + v;
  const replies = attempts.reduce((s, a) => s + a.replies, 0);
  console.log(
    `\nCost per reply by part: ${Object.entries(kinds)
      .map(([k, v]) => `${k} ${ils(v / replies)}`)
      .join(' · ')}` +
      ` · this run ${ils(attempts.reduce((s, a) => s + a.ils, 0))} + grader ${ils(grader.usd * rate)}`,
  );
  const unpriced = [
    ...new Set(
      attempts.flatMap((a) => a.errors.filter((e) => e.startsWith('unpriced'))),
    ),
  ];
  if (unpriced.length) console.log(`⚠ ${unpriced.join('; ')}`);

  console.log('\nLowest scores:');
  for (const q of [...questions]
    .sort((a, b) => a.score - b.score)
    .slice(0, 10)
    .filter((q) => q.score < 90)) {
    console.log(
      `  ${padL(q.score, 3)}  ${pad(q.id, 18)} ${q.notes.slice(0, 3).join(' | ').slice(0, 220)}`,
    );
  }

  console.log('\nMost expensive replies:');
  for (const q of [...questions]
    .sort((a, b) => b.ilsPerReply - a.ilsPerReply)
    .slice(0, 5)) {
    console.log(`  ${padL(ils(q.ilsPerReply), 7)}  ${q.id}`);
  }

  if (runs > 1) {
    const varied = questions.filter(
      (q) => q.maxScore - q.minScore >= 20 || q.toolSets.length,
    );
    console.log(
      `\nChanged between runs (${varied.length}):${varied.length ? '' : ' nothing'}`,
    );
    for (const q of varied) {
      const parts = [
        q.maxScore - q.minScore >= 20
          ? `score ${q.minScore}–${q.maxScore}`
          : '',
        q.toolSets.length ? `tools ${q.toolSets.join(' / ')}` : '',
      ];
      console.log(`  ${pad(q.id, 18)} ${parts.filter(Boolean).join(' · ')}`);
    }
  }

  const failed = attempts.filter((a) => a.errors.length);
  if (failed.length) {
    const counts = new Map<string, number>();
    for (const e of failed.flatMap((a) => a.errors))
      counts.set(e.slice(0, 120), (counts.get(e.slice(0, 120)) || 0) + 1);
    console.log(`\nErrors logged while answering (${failed.length} replies):`);
    for (const [e, n] of [...counts].sort((a, b) => b[1] - a[1]).slice(0, 5))
      console.log(`  ${n}× ${e}`);
  }

  const saved: Saved = {
    date: new Date().toISOString(),
    model,
    runs,
    usdToIls: rate,
    pricesReadOn: PRICES_READ_ON,
    graderModel: GRADER_MODEL,
    graderIls: grader.usd * rate,
    attempts,
  };
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const file = path.join(
    RESULTS_DIR,
    `${saved.date.slice(0, 16).replace(/[:T]/g, '-')}-${model}.json`,
  );
  const previous = arg('compare')
    ? path.resolve(arg('compare')!)
    : latestSaved(file) && path.join(RESULTS_DIR, latestSaved(file)!);
  fs.writeFileSync(file, JSON.stringify(saved, null, 2));
  console.log(`\nSaved: ${path.relative(process.cwd(), file)}`);

  if (previous && fs.existsSync(previous)) {
    const before: Saved = JSON.parse(fs.readFileSync(previous, 'utf8'));
    const diff = compareRuns(before, saved);
    console.log(
      `\nCompared with ${path.basename(previous)} (${before.model}, questions in both runs):`,
    );
    console.log(
      '  ' +
        diff.areas.map((a) => `${a.area} ${a.before}→${a.after}`).join(' · '),
    );
    for (const q of diff.questions)
      console.log(`  ${pad(q.area, 18)} ${q.before} → ${q.after}`);
    if (!diff.questions.length)
      console.log('  no question moved by 15 points or more');
  }
}

main().catch((e) => {
  console.error(e?.message || e);
  process.exit(1);
});
