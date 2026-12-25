/**
 * The improvement report (WA-23), without network: what code can find in the conversations (errors, slow or
 * long answers, wrong language, false promises), what is sent to the AI reviewer, and the text of the report.
 * Counts are always made here, never by the AI.
 */
import { Exchange, hidePersonal } from '../../src/conversations/log';
import { Language } from '../../src/models/User';
import { detectLanguage, FALSE_PROMISES } from '../bench/grade';

/** An exchange to review. `who` groups the messages of one person; it is never shown to the AI or in the report. */
export interface Item extends Omit<Exchange, 'expireAt' | 'ms'> {
  who: string;
  /** Unknown for the terminal chat's history. */
  ms?: number;
  /** false when the source didn't record the tools. */
  toolsKnown: boolean;
}

export const SLOW_MS = 30_000;
/** The same limit as the bench: 900 characters, and half as much again before it counts as too long. */
export const LONG = 1350;

export const KINDS = {
  not_answered: 'Could not answer',
  wrong_tool: 'Wrong or missing tool',
  wrong_answer: 'Wrong or incomplete answer',
  false_promise: 'False promise',
  unhappy: 'Unhappy user, or had to repeat',
  wrong_language: 'Wrong language',
  too_long: 'Answer too long',
  slow: 'Slow answer',
  error: 'Technical error',
} as const;
export type Kind = keyof typeof KINDS;
/** What the AI looks for; code finds the rest. */
export const AI_KINDS: Kind[] = ['not_answered', 'wrong_tool', 'wrong_answer', 'false_promise', 'unhappy'];

export interface Finding {
  /** Position of the exchange in the list. */
  item: number;
  kind: Kind;
  problem: string;
  /** Short and anonymised. */
  example: string;
}

export function codeFindings(items: Item[]): Finding[] {
  const out: Finding[] = [];
  items.forEach((x, item) => {
    const add = (kind: Kind, problem: string, example = '') => out.push({ item, kind, problem, example });
    if (x.outcome === 'error') add('error', 'The user got "something went wrong"');
    if (x.outcome === 'too_big') add('error', 'The file was too big');
    if (x.outcome === 'voice_failed') add('error', 'The voice note was not understood');
    for (const e of new Set(x.errors)) add('error', hidePersonal(e).split('\n')[0].slice(0, 120));
    if (x.ms !== undefined && x.ms > SLOW_MS) add('slow', `Took more than ${SLOW_MS / 1000} s`, `${Math.round(x.ms / 1000)} s, tools: ${toolNames(x)}`);
    if (x.outcome !== 'answered') return;
    // The notices Alia adds under an answer are not part of its length.
    const answer = x.answer.split(/\n\n(?=ℹ️|🔎)/u)[0];
    if (answer.length > LONG) add('too_long', `More than ${LONG} characters`, `${answer.length} characters, tools: ${toolNames(x)}`);
    const language = answer.length > 40 ? detectLanguage(answer) : undefined;
    if (language && language !== x.language) add('wrong_language', `Answered in ${language} instead of ${x.language}`);
    const promise = FALSE_PROMISES.map((re) => answer.match(re)?.[0]).find(Boolean);
    if (promise) add('false_promise', 'Offered something Alia cannot do', `"${hidePersonal(promise)}"`);
  });
  return out;
}

export const toolNames = (x: Pick<Item, 'tools' | 'toolsKnown'>) =>
  x.toolsKnown ? [...new Set(x.tools)].join(', ') || 'none' : 'not recorded';

/** Groups of exchanges for the AI: one person's messages stay together and in order, at most `size` per group. */
export function batches(items: Item[], size = 8): number[][] {
  const byPerson = new Map<string, number[]>();
  items.forEach((x, i) => byPerson.set(x.who, [...(byPerson.get(x.who) || []), i]));
  const out: number[][] = [];
  let current: number[] = [];
  for (const list of byPerson.values()) {
    if (current.length && current.length + list.length > size) {
      out.push(current);
      current = [];
    }
    for (const i of list) {
      if (current.length === size) {
        out.push(current);
        current = [];
      }
      current.push(i);
    }
  }
  if (current.length) out.push(current);
  return out;
}

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

export function reviewInput(items: Item[], batch: number[]): string {
  const people = [...new Set(batch.map((i) => items[i].who))];
  return JSON.stringify(
    batch.map((i) => ({
      id: i,
      person: people.indexOf(items[i].who) + 1,
      date: new Date(items[i].at).toISOString().slice(0, 10),
      language: items[i].language,
      user: cut(hidePersonal(items[i].question), 1200),
      alia: cut(hidePersonal(items[i].answer), 2000),
      tools: toolNames(items[i]),
    })),
  );
}

/** Keeps only findings about the exchanges that were sent, of a known kind, once per exchange and kind. */
export function cleanFindings(raw: any, batch: number[]): Finding[] {
  const seen = new Set<string>();
  const out: Finding[] = [];
  for (const f of Array.isArray(raw?.findings) ? raw.findings : []) {
    const key = `${f?.id}:${f?.kind}`;
    if (!batch.includes(f?.id) || !AI_KINDS.includes(f?.kind) || seen.has(key)) continue;
    seen.add(key);
    out.push({ item: f.id, kind: f.kind, problem: oneLine(f.problem, 160), example: oneLine(f.example, 160) });
  }
  return out;
}

/** One safe line for the report: no personal numbers, no links, no Markdown. */
function oneLine(text: unknown, max: number): string {
  const s = hidePersonal(String(text ?? '')).replace(/https?:\/\/\S+/g, '[link]').replace(/[\s|<>`*_#[\]]+/g, ' ').trim();
  return cut(s, max);
}

/** A group of findings with the same cause. */
export interface Problem {
  title: string;
  /** How many different exchanges show it. */
  count: number;
  kinds: Kind[];
  example: string;
}

/** Turns the AI's groups (titles + finding numbers) into counted problems, the most frequent first. */
export function countProblems(raw: any, findings: Finding[]): Problem[] {
  const used = new Set<number>();
  const out: Problem[] = [];
  const add = (title: string, numbers: number[]) => {
    const fs = numbers.map((n) => findings[n]);
    out.push({
      title,
      count: new Set(fs.map((f) => f.item)).size,
      kinds: [...new Set(fs.map((f) => f.kind))],
      example: fs.find((f) => f.example)?.example || '',
    });
  };
  for (const p of Array.isArray(raw?.problems) ? raw.problems : []) {
    const numbers = [...new Set<number>(Array.isArray(p?.findings) ? p.findings : [])].filter((n) => findings[n] && !used.has(n));
    if (!numbers.length) continue;
    numbers.forEach((n) => used.add(n));
    add(oneLine(p.title, 120), numbers);
  }
  // Whatever the AI left out is still reported, grouped by its own wording.
  const left = new Map<string, number[]>();
  findings.forEach((f, n) => !used.has(n) && left.set(f.problem, [...(left.get(f.problem) || []), n]));
  for (const [title, numbers] of left) add(title, numbers);
  return out.sort((a, b) => b.count - a.count);
}

export interface Fix {
  title: string;
  why: string;
}

export const cleanFixes = (raw: any): Fix[] =>
  (Array.isArray(raw?.fixes) ? raw.fixes : []).slice(0, 3).map((f: any) => ({ title: oneLine(f?.title, 140), why: oneLine(f?.why, 280) }));

export interface ReportData {
  source: string;
  from?: number;
  to?: number;
  items: Item[];
  /** The same period just before, when the source has it. */
  before?: Item[];
  findings: Finding[];
  problems: Problem[];
  fixes: Fix[];
  /** Exchanges the AI could not review. */
  notReviewed: number;
  warnings: string[];
}

const day = (t: number) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', day: 'numeric', month: 'short', year: 'numeric' }).format(t);
const percent = (n: number, of: number) => (of ? `${Math.round((100 * n) / of)}%` : '-');

function numbers(items: Item[]) {
  const times = items.flatMap((x) => (x.ms === undefined ? [] : [x.ms])).sort((a, b) => a - b);
  return {
    messages: items.length,
    people: new Set(items.map((x) => x.who)).size,
    failed: items.filter((x) => x.outcome !== 'answered').length,
    slow: times.filter((t) => t > SLOW_MS).length,
    timed: times.length,
    average: times.length ? times.reduce((s, t) => s + t, 0) / times.length / 1000 : undefined,
  };
}

const LANGUAGE_NAME: Record<string, string> = { [Language.FRENCH]: 'French', [Language.US]: 'English', [Language.RUSSIAN]: 'Russian' };

export function reportText(r: ReportData): string {
  const n = numbers(r.items);
  const b = r.before?.length ? numbers(r.before) : undefined;
  const was = (value: string | undefined) => (b && value !== undefined ? ` (before: ${value})` : '');
  const seconds = (x?: number) => (x === undefined ? 'not recorded' : `${x.toFixed(1)} s`);
  const tools = new Map<string, Set<number>>();
  r.items.forEach((x, i) => {
    if (x.toolsKnown) for (const t of x.tools.length ? new Set(x.tools) : ['(no tool)']) tools.set(t, (tools.get(t) || new Set()).add(i));
  });
  const withProblem = new Map<number, Finding[]>();
  r.findings.forEach((f) => withProblem.set(f.item, [...(withProblem.get(f.item) || []), f]));
  const languages = Object.entries(LANGUAGE_NAME).map(([k, name]) => `${name} ${r.items.filter((x) => x.language === k).length}`);

  const lines = [
    '# Alia: improvement report',
    '',
    `Source: ${r.source}${r.from !== undefined && r.to !== undefined ? ` · ${day(r.from)} to ${day(r.to)}` : ''}`,
    '',
    '**Private: for the two of us only. Never in GitHub or Jira.**',
    '',
    ...r.warnings.flatMap((w) => [`> ⚠ ${w}`, '']),
    ...(r.notReviewed ? [`> ⚠ The AI could not review ${r.notReviewed} of ${n.messages} messages: only the checks in code cover them.`, ''] : []),
    '## The 3 fixes that would help most',
    '',
    ...(r.fixes.length ? r.fixes.map((f, i) => `${i + 1}. **${f.title}** ${f.why}`) : ['Nothing to suggest from these messages.']),
    '',
    '## Main problems',
    '',
    ...(r.problems.length
      ? [
          '| Messages | Problem | Kind | Example |',
          '|---|---|---|---|',
          ...r.problems.slice(0, 12).map((p) => `| ${p.count} | ${p.title} | ${p.kinds.map((k) => KINDS[k]).join(', ')} | ${p.example || '-'} |`),
          ...(r.problems.length > 12 ? ['', `And ${r.problems.length - 12} smaller ones.`] : []),
        ]
      : ['None found.']),
    '',
    '## In numbers',
    '',
    `- Messages: ${n.messages}${was(b && String(b.messages))}, from ${n.people} conversation(s)`,
    `- With at least one problem: ${withProblem.size} (${percent(withProblem.size, n.messages)})`,
    `- Not answered because of an error: ${n.failed}${was(b && String(b.failed))}`,
    `- Average time: ${seconds(n.average)}${was(b && seconds(b.average))}`,
    `- Slower than ${SLOW_MS / 1000} s: ${n.timed ? `${n.slow} of ${n.timed}` : 'not recorded'}${was(b?.timed ? `${b.slow} of ${b.timed}` : undefined)}`,
    `- Languages: ${languages.join(', ')}`,
    '',
    ...(tools.size
      ? [
          '## What people asked for, by tool used',
          '',
          '| Tool | Messages | With a problem |',
          '|---|---|---|',
          ...[...tools]
            .sort((x, y) => y[1].size - x[1].size)
            .map(([t, ids]) => `| ${t} | ${ids.size} | ${[...ids].filter((i) => withProblem.has(i)).length} |`),
          '',
        ]
      : []),
    'The counts are made in code. Which messages have a problem is partly judged by an AI, which can be wrong: check before acting.',
    '',
  ];
  return lines.join('\n');
}
