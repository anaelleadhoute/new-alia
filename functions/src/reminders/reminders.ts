/**
 * Reminders: "remind me on the 10th to pay the arnona". Alia saves the text and the time with
 * the set_reminder tool; a scheduler (deliver.ts) sends it when it is due.
 * This file is the pure logic: limits, Israel-time conversion, and the texts.
 * A reminder is sent once, or repeats every week, month or year. The user picks the time, so
 * nothing is moved (no quiet hours, Shabbat or holidays).
 */
import { Language } from '../models/User';
import { isSensitive } from '../memory/memory';

/** How often a reminder comes back. Left out for a one-time reminder. */
export const REPEATS = ['weekly', 'monthly', 'yearly'] as const;
export type Repeat = (typeof REPEATS)[number];

export interface Reminder {
  id: string;
  userId: string;
  /** What to remind, written in the user's language, as it will be sent. */
  text: string;
  /** When to send it (ms since epoch). */
  dueAt: number;
  createdAt: number;
  /** Failed send attempts so far. */
  attempts?: number;
  /** Set for a repeating reminder. */
  repeat?: Repeat;
  /**
   * For a repeating reminder: its first date, as Israel local time "YYYY-MM-DDTHH:MM". Every next
   * date keeps its weekday or day of the month and its hour, whatever the clock changes.
   */
  anchor?: string;
}

export const MAX_PENDING = 20;
export const MAX_TEXT = 300;
export const MAX_AHEAD_MS = 366 * 24 * 60 * 60 * 1000;
/** A reminder that still can't be sent after this many tries is dropped. */
export const MAX_ATTEMPTS = 3;
/** WhatsApp lets a business write freely only this long after the user's last message. */
export const WINDOW_MS = 24 * 60 * 60 * 1000;

const TZ = 'Asia/Jerusalem';

/** The date and time on a clock in Israel at that instant. */
function israelParts(utcMs: number) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
  }).formatToParts(new Date(utcMs));
  const n = (t: string) => +parts.find((p) => p.type === t)!.value;
  return { year: n('year'), month: n('month'), day: n('day'), hour: n('hour'), minute: n('minute') };
}

/** Minutes Israel is ahead of UTC at that instant (120 in winter, 180 in summer). */
function israelOffsetMinutes(utcMs: number): number {
  const p = israelParts(utcMs);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  return Math.round((asUtc - utcMs) / 60000);
}

const pad = (n: number) => String(n).padStart(2, '0');

/** ms since epoch → "2026-12-10T09:00", Israel local time. The reverse of israelTimeToMs. */
export function israelLocal(utcMs: number): string {
  const p = israelParts(utcMs);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}

/** "2026-12-10T09:00" as Israel local time → ms since epoch. undefined when it is not a real date and time. */
export function israelTimeToMs(local: string): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec((local || '').trim());
  if (!m) return undefined;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return undefined;
  const asUtc = Date.UTC(y, mo - 1, d, h, mi);
  if (new Date(asUtc).getUTCDate() !== d) return undefined; // 31 February
  const guess = asUtc - israelOffsetMinutes(asUtc) * 60000;
  // The offset at the guess can differ from the one used (around a clock change): apply it once more.
  return asUtc - israelOffsetMinutes(guess) * 60000;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** A little more than each period, so the first guess in nextDue never jumps past the answer. */
const LONGEST: Record<Repeat, number> = { weekly: 7 * DAY_MS + 3600_000, monthly: 31 * DAY_MS, yearly: 366 * DAY_MS };

/**
 * The next time a repeating reminder is due after `after` (ms), or undefined for a one-time one.
 * Times missed while the reminder waited are skipped: the user gets one message, not a backlog.
 * Monthly on the 29th–31st goes out on the last day of shorter months, and is back on the 31st
 * when the month has one; yearly on 29 February goes out on 28 February.
 */
export function nextDue(reminder: Pick<Reminder, 'repeat' | 'anchor'>, after: number): number | undefined {
  const { repeat, anchor } = reminder;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(anchor || '');
  if (!repeat || !REPEATS.includes(repeat) || !m) return undefined;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  const daysIn = (year: number, month0: number) => new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate();
  const at = (k: number): number | undefined => {
    let date: Date;
    if (repeat === 'weekly') {
      date = new Date(Date.UTC(y, mo - 1, d + 7 * k));
    } else {
      const months = mo - 1 + (repeat === 'monthly' ? k : 12 * k);
      const year = y + Math.floor(months / 12);
      const month0 = months % 12;
      date = new Date(Date.UTC(year, month0, Math.min(d, daysIn(year, month0))));
    }
    return israelTimeToMs(`${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}T${pad(h)}:${pad(mi)}`);
  };
  const first = at(0);
  if (first === undefined) return undefined;
  // Start just before `after` instead of counting from the first date, then step forward.
  let k = Math.max(1, Math.floor((after - first) / LONGEST[repeat]));
  for (let i = 0; i < 100; i++, k++) {
    const due = at(k);
    if (due !== undefined && due > after) return due;
  }
  return undefined;
}

/** How a repeat is said in Alia's instructions and tool answers. */
export const EVERY: Record<Repeat, string> = { weekly: 'every week', monthly: 'every month', yearly: 'every year' };

const LOCALES: Record<Language, string> = {
  [Language.FRENCH]: 'fr-FR',
  [Language.US]: 'en-GB',
  [Language.RUSSIAN]: 'ru-RU',
};

/** "Thursday 10 December at 09:00", in Israel time and the user's language. */
export function formatDue(dueAt: number, language: Language = Language.US): string {
  return new Intl.DateTimeFormat(LOCALES[language] || 'en-GB', {
    timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date(dueAt));
}

/** Why a reminder can't be saved, as a message for Alia; undefined when it is fine. */
export function refusal(
  text: string,
  dueAt: number | undefined,
  pending: number,
  now = Date.now(),
  repeat?: string,
): string | undefined {
  if (!text.trim()) return 'Not saved: the reminder needs a text.';
  if (repeat && !REPEATS.includes(repeat as Repeat)) {
    return 'Not saved: a reminder can repeat weekly, monthly or yearly only. Leave repeat out for a one-time reminder.';
  }
  if (isSensitive(text)) {
    return 'Not saved: the text contains an ID, card or account number, or a password. Write it without that.';
  }
  if (dueAt === undefined) return 'Not saved: the time must be YYYY-MM-DDTHH:MM in Israel time. Ask the user when they want it.';
  if (dueAt <= now + 60 * 1000) return 'Not saved: that time is already past. Ask the user for a time in the future.';
  if (dueAt > now + MAX_AHEAD_MS) return 'Not saved: reminders can be set up to one year ahead.';
  if (pending >= MAX_PENDING) return `Not saved: this user already has ${MAX_PENDING} reminders waiting. One must be cancelled first.`;
  return undefined;
}

/** The message sent when a reminder is due. */
export function reminderMessage(text: string, language: Language): string {
  if (language === Language.FRENCH) return `⏰ Rappel : ${text}`;
  if (language === Language.RUSSIAN) return `⏰ Напоминание: ${text}`;
  return `⏰ Reminder: ${text}`;
}

/** Added to Alia's instructions: this user's waiting reminders and how to handle them. */
export function remindersPrompt(reminders: Reminder[]): string {
  const list = reminders.length
    ? [...reminders]
        .sort((a, b) => a.dueAt - b.dueAt)
        .map((r) => `- [${r.id}] ${formatDue(r.dueAt, Language.US)}${r.repeat ? `, then ${EVERY[r.repeat]}` : ''}: ${r.text}`)
        .join('\n')
    : '(none)';
  return `Reminders waiting for this user (Israel time):
${list}

How to use reminders:
- You can remind the user of something at a date and time: call set_reminder. Work out the date from today's date above. If they gave a day but no time, use 09:00 and say so; if you can't tell the day, ask.
- Write the reminder text in the user's language, as a short message they will understand weeks later ("Payer l'arnona de Netanya avant le 15"), with no ID, card or account number.
- A reminder can repeat every week, every month or every year: pass repeat to set_reminder with the first date and time ("le 10 de chaque mois" → the next 10th at 09:00, monthly). A monthly reminder on the 29th, 30th or 31st goes out on the last day of shorter months.
- After saving, confirm in one line with the day, date and time, and how often it repeats.
- When a deadline comes up (a bill, a fine, an appointment, a step of a procedure), offer once to set a reminder for it.
- To change one, cancel it with cancel_reminder and set a new one. Cancelling a repeating reminder stops all the next ones. If the user asks what is planned, list the reminders above without the ids, saying which ones repeat.
- Reminders cannot repeat every day, every two weeks or on other patterns, and you cannot watch a website or tell the user when something changes.`;
}
