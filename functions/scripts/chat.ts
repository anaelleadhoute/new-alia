/**
 * Talk to Alia in the terminal, without WhatsApp. Same reply logic as the test bot
 * (memory, history, tools); users and memories are kept in functions/.local-chat.json
 * instead of Firestore. Uses the OpenAI key from functions/.env (a few cents per message).
 *
 * Run from functions/:  npm run chat            (or: npm run chat -- fr)
 *
 * Commands:  /photo <file> [message]  send a photo or a PDF (drag the file into the window)
 *            /voice <file>  send a voice note
 *            /user <name>  switch to (or create) another test user
 *            /users        list test users
 *            /memory       what Alia remembers about the current user
 *            /skills       guided procedures in progress for the current user
 *            /reminders    reminders waiting for the current user (they pop up here when due)
 *            /lang fr|us|ru  answer language for the current user
 *            /reset        delete the current user's memories and conversation
 *            /help, /quit
 */
import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';

for (const line of fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8').split('\n')) {
  const idx = line.indexOf('=');
  if (idx > 0 && !line.trim().startsWith('#')) {
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim().replace(/^['"]|['"]$/g, '');
    if (key && !process.env[key]) process.env[key] = value;
  }
}

import { answerTurn, LANGS } from '../src/chat/turn';
import { fileStore } from '../src/memory/file-store';
import { userId } from '../src/memory/store';
import { SKILLS } from '../src/skills/catalog';
import { deliverDue } from '../src/reminders/deliver';
import { Attachment, kindOf, splitPath } from '../src/chat/attachments';
import { keepingIsOn } from '../src/conversations/log';
import * as os from 'os';
import { formatDue } from '../src/reminders/reminders';
import { Language } from '../src/models/User';

const DATA_FILE = path.join(__dirname, '..', '.local-chat.json');
const store = fileStore(DATA_FILE);

const dim = (s: string) => `\x1b[2m${s}\x1b[0m`;
const bold = (s: string) => `\x1b[1m${s}\x1b[0m`;
const cyan = (s: string) => `\x1b[36m${s}\x1b[0m`;

// Each test user gets a made-up phone number derived from their name, so the same name
// always finds the same memories.
const phoneFor = (name: string) =>
  '9720000' + String([...name.toLowerCase()].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 100000, 7)).padStart(5, '0');
const usersFile = () => (fs.existsSync(DATA_FILE) ? JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')).users || {} : {});

let current = 'me';
let defaultLanguage = LANGS[(process.argv[2] || 'fr').toLowerCase()] || Language.FRENCH;

// Tool calls are printed by the assistant as "[mcp] Executing tool: …": show them dimmed,
// hide the rest of the internal logging.
const realLog = console.log;
console.log = (...args: unknown[]) => {
  const s = args.map(String).join(' ');
  const m = s.match(/^\[mcp\] Executing tool: (\S+) ?(.*)$/s);
  if (m) realLog(dim(`  ⚙ ${m[1]} ${m[2].slice(0, 120)}`));
};

async function showMemory() {
  const mems = await store.listMemories(userId(phoneFor(current)));
  if (!mems.length) return realLog(dim('  (nothing remembered yet)'));
  for (const m of mems) realLog(dim(`  [${m.id}] (${m.kind}) ${m.text}`));
}

async function command(line: string): Promise<boolean> {
  const [cmd, ...rest] = line.slice(1).trim().split(/\s+/);
  const arg = rest.join(' ');
  switch (cmd) {
    case 'quit':
    case 'exit':
      return false;
    case 'user':
      if (!arg) realLog(dim(`  current user: ${current}`));
      else {
        current = arg;
        realLog(dim(`  now chatting as "${current}"`));
      }
      break;
    case 'users': {
      const users = usersFile();
      const names = Object.values(users).map((u: any) => u.profile?.name).filter(Boolean);
      realLog(dim(names.length ? '  ' + names.join(', ') : '  (no users yet)'));
      break;
    }
    case 'memory':
      await showMemory();
      break;
    case 'skills': {
      const progress = (await store.getProfile(userId(phoneFor(current))))?.skills || [];
      if (!progress.length) realLog(dim('  (no procedure in progress)'));
      for (const p of progress) {
        const s = SKILLS.find((x) => x.id === p.id);
        realLog(dim(`  ${s?.title || p.id}: step ${p.step} of ${s?.steps.length ?? '?'}${p.note ? ` (${p.note})` : ''}`));
      }
      break;
    }
    case 'reminders': {
      const list = await store.listReminders(userId(phoneFor(current)));
      if (!list.length) realLog(dim('  (no reminder waiting)'));
      for (const r of list) realLog(dim(`  [${r.id}] ${formatDue(r.dueAt)}: ${r.text}`));
      break;
    }
    case 'lang': {
      const lang = LANGS[(arg || '').toLowerCase()];
      if (!lang) realLog(dim('  use /lang fr, /lang us or /lang ru'));
      else {
        defaultLanguage = lang;
        const id = userId(phoneFor(current));
        if (await store.getProfile(id)) await store.setProfile(id, { language: lang });
        realLog(dim(`  answers in ${arg} from now on`));
      }
      break;
    }
    case 'reset': {
      const n = await store.deleteAllMemories(userId(phoneFor(current)));
      realLog(dim(`  deleted ${n} memories and the conversation for "${current}"`));
      break;
    }
    default:
      realLog(dim('  /photo <file> [message]  /voice <file>  /user <name>  /users  /memory  /skills  /reminders  /lang fr|us|ru  /reset  /quit'));
  }
  return true;
}

async function main() {
  realLog(bold('Alia — terminal chat') + dim(`  (memories in ${path.relative(process.cwd(), DATA_FILE)})`));
  realLog(dim('  Type a message, or /help for commands. You are "me"; /user <name> to be someone else.\n'));

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  let closed = false;
  rl.on('close', () => (closed = true));
  const prompt = () => {
    if (closed) return; // input ended (e.g. piped in) while Alia was thinking
    rl.setPrompt(bold(`${current} › `));
    rl.prompt();
  };
  prompt();
  await store.deleteOldExchanges();

  // Due reminders pop up in the chat, as they would arrive on WhatsApp. Checked every 5 seconds;
  // on the real bot a scheduler does it every 5 minutes.
  const timer = setInterval(() => {
    deliverDue(
      store,
      async ({ message, profile }) => {
        realLog(`\n${cyan('Alia ›')} ${message}${profile.name && profile.name !== current ? dim(`  (to ${profile.name})`) : ''}\n`);
        prompt();
      },
      { outsideWindow: true },
    ).catch(() => undefined);
  }, 5000);
  rl.on('close', () => clearInterval(timer));

  // Lines are read one at a time; anything typed while Alia is thinking waits its turn.
  for await (const raw of rl) {
    const line = raw.trim();
    if (!line) {
      prompt();
      continue;
    }
    // /photo <file> [message], /voice <file>: send a photo, a PDF or a voice note, as on WhatsApp.
    let text = line;
    let attachments: Attachment[] = [];
    const attach = /^\/(photo|file|pdf|voice)\s+(.+)$/i.exec(line);
    if (attach) {
      const { path: typed, rest } = splitPath(attach[2]);
      const file = typed.startsWith('~') ? path.join(os.homedir(), typed.slice(1)) : path.resolve(typed);
      const kind = kindOf(undefined, file);
      if (!fs.existsSync(file) || !kind) {
        realLog(dim(!kind ? '  I can take photos (jpg, png, webp), PDFs and voice notes (ogg, mp3, m4a, wav).' : `  no file at ${file}`));
        prompt();
        continue;
      }
      attachments = [{ ...kind, data: fs.readFileSync(file), filename: path.basename(file) }];
      text = rest;
    } else if (line.startsWith('/')) {
      if (!(await command(line))) break;
      prompt();
      continue;
    }
    const started = Date.now();
    realLog(dim('  …'));
    const turn = await answerTurn({ store, phone: phoneFor(current), text, name: current, defaultLanguage, attachments,
      notify: async (m) => realLog(`\n${cyan('Alia ›')} ${m}`), keepConversations: keepingIsOn() });
    if (turn.heard) realLog(dim(`  🎤 heard: ${turn.heard}`));
    realLog(`\n${cyan('Alia ›')} ${turn.reply}\n${dim(`  (${((Date.now() - started) / 1000).toFixed(1)}s)`)}`);
    const changes = await turn.finish();
    if (changes) {
      for (const a of changes.add) realLog(dim(`  + remembered: ${a.text}`));
      for (const u of changes.update) realLog(dim(`  ~ updated [${u.id}]: ${u.text}`));
      for (const r of changes.remove) realLog(dim(`  - forgot [${r}]`));
    }
    realLog('');
    prompt();
  }
  rl.close();
}

main().catch((e) => {
  console.error(e?.message || e);
  process.exit(1);
});
