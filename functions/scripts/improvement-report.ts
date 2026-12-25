/**
 * Improvement report (WA-23): reads Alia's conversations and writes what goes wrong, how often, and the 3 fixes
 * that would help most. The report is a private file in functions/reports/ (git-ignored): never in GitHub or Jira.
 * Calls OpenAI (a few cents to about a shekel).
 *
 * Run from functions/:
 *   npm run report                       the testers' WhatsApp conversations of the last 7 days
 *   npm run report -- --days 14          another period (at most 30 days are kept)
 *   npm run report -- --from chat        your own terminal chat (functions/.local-chat.json)
 *   npm run report -- --from bench       the last bench run (or --file bench-results/<file>.json)
 *
 * The first one reads the test bot's database, so it needs access to the project alia-test-7e33c and, once:
 *   gcloud auth application-default login
 */
import * as fs from 'fs';
import * as path from 'path';

for (const line of fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8').split('\n')) {
  const idx = line.indexOf('=');
  if (idx > 0 && !line.trim().startsWith('#')) {
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim().replace(/^['"]|['"]$/g, '');
    if (key && !process.env[key]) process.env[key] = value;
  }
}

import * as admin from 'firebase-admin';
import { StoredExchange } from '../src/conversations/log';
import { firestoreStore } from '../src/memory/firestore-store';
import { fileStore } from '../src/memory/file-store';
import { CASES } from './bench/questions';
import { Saved } from './bench/report';
import { codeFindings, Item, reportText } from './report/analyze';
import { plan, review } from './report/review';

/** Written here on purpose: the default Firebase project is the live bot, which this must never read. */
const TEST_PROJECT = 'alia-test-7e33c';
const DAY = 24 * 60 * 60 * 1000;
const ROOT = path.join(__dirname, '..');
const CHAT_FILE = path.join(ROOT, '.local-chat.json');
const BENCH_DIR = path.join(ROOT, 'bench-results');

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};

interface Source {
  label: string;
  items: Item[];
  before?: Item[];
  from?: number;
  to?: number;
}

const fromStored = ({ logId, ...e }: StoredExchange): Item => ({ ...e, who: logId, toolsKnown: true });

async function botSource(days: number): Promise<Source> {
  admin.initializeApp({ projectId: TEST_PROJECT, credential: admin.credential.applicationDefault() });
  const to = Date.now();
  const from = to - days * DAY;
  const all = (await firestoreStore().listExchanges(from - days * DAY, to)).filter((e) => e.expireAt > to).map(fromStored);
  // Compare only when the whole period before is still kept (30 days).
  const before = days * 2 <= 30 ? all.filter((e) => e.at < from) : undefined;
  return { label: 'WhatsApp test bot', items: all.filter((e) => e.at >= from), before, from, to };
}

async function chatSource(): Promise<Source> {
  if (!fs.existsSync(CHAT_FILE)) throw new Error('No terminal chat yet: talk to Alia with "npm run chat" first.');
  const to = Date.now() + 1;
  const kept = (await fileStore(CHAT_FILE).listExchanges(0, to)).filter((e) => e.expireAt > to).map(fromStored);
  if (kept.length) return { label: 'terminal chat', items: kept };
  // Without ALIA_KEEP_CONVERSATIONS, only the recent history is there: no tools, times or errors.
  const items: Item[] = [];
  const users = JSON.parse(fs.readFileSync(CHAT_FILE, 'utf8')).users || {};
  for (const [who, u] of Object.entries<any>(users)) {
    const history = u.profile?.history || [];
    history.forEach((m: any, i: number) => {
      const answer = history[i + 1];
      if (m.role !== 'user' || answer?.role !== 'assistant') return;
      items.push({
        who, at: m.time || 0, language: u.profile.language, question: String(m.content), answer: String(answer.content),
        tools: [], toolsKnown: false, outcome: 'answered', errors: [],
      });
    });
  }
  return { label: 'terminal chat (history only: tools, times and errors were not recorded)', items };
}

function benchSource(file?: string): Source {
  const files = fs.existsSync(BENCH_DIR) ? fs.readdirSync(BENCH_DIR).filter((f) => f.endsWith('.json')).sort() : [];
  const chosen = file ? path.resolve(file) : files.length ? path.join(BENCH_DIR, files[files.length - 1]) : undefined;
  if (!chosen) throw new Error('No bench run yet: "npm run bench" first.');
  const saved: Saved = JSON.parse(fs.readFileSync(chosen, 'utf8'));
  const items = saved.attempts.flatMap((a): Item[] => {
    const c = CASES.find((x) => x.id === a.id);
    if (!c) return [];
    return [
      {
        who: `${a.id}#${a.run}`, at: Date.parse(saved.date), language: c.language, answer: a.reply,
        question: `${c.pdf ? '[PDF document] ' : ''}${c.turns.join('\n(next message) ')}`,
        tools: a.tools, toolsKnown: true, ms: a.seconds * 1000, outcome: 'answered', errors: a.errors,
      },
    ];
  });
  return { label: `bench run ${path.basename(chosen)} (made-up questions)`, items };
}

async function main() {
  const where = arg('from') || 'bot';
  const days = Number(arg('days') || 7);
  if (!['bot', 'chat', 'bench'].includes(where)) throw new Error('--from must be bot, chat or bench');
  if (!(days >= 1 && days <= 30)) throw new Error('--days must be between 1 and 30');
  let source: Source;
  try {
    source = where === 'bot' ? await botSource(days) : where === 'chat' ? await chatSource() : benchSource(arg('file'));
  } catch (err: any) {
    if (where !== 'bot') throw err;
    throw new Error(`Can't read the test bot's conversations (${err?.message || err}).\nYou need access to ${TEST_PROJECT}, then once: gcloud auth application-default login`);
  }
  if (!source.items.length) {
    console.log(`No conversation to read (${source.label}). They are only kept when ALIA_KEEP_CONVERSATIONS=on, after each tester was told.`);
    return;
  }

  console.log(`Reading ${source.items.length} messages: ${source.label}…`);
  const reviewed = await review(source.items);
  const findings = [...codeFindings(source.items), ...reviewed.findings];
  const { problems, fixes, error } = await plan(findings);
  const warnings = [
    reviewed.error && `AI review: ${reviewed.error}`,
    error && `The AI could not group the problems or suggest fixes: ${error}`,
  ].filter(Boolean) as string[];

  const report = reportText({ ...source, source: source.label, findings, problems, fixes, notReviewed: reviewed.notReviewed, warnings });
  const dir = path.join(ROOT, 'reports');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}-${where}.md`);
  fs.writeFileSync(file, report, { mode: 0o600 });
  console.log(`\n${report}\nSaved: ${path.relative(process.cwd(), file)} (private)`);
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e?.message || e);
    process.exit(1);
  });
