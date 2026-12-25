/**
 * Test conversations kept for the improvement report (WA-23). Decided with Anaelle on 25 Dec 2026, for the
 * test bot and its testers only:
 * - kept: the text of the question and of the answer, date, language, tools, response time, errors;
 * - never kept: files, or the user's phone number or name. Entries carry a random code (`logId`) that is
 *   saved only on the user's profile, so that "delete everything" can find them;
 * - deleted after 30 days, and by "delete everything";
 * - nothing is kept for a tester before Alia has told them (keepNotice).
 *
 * Off unless the caller asks for it (TurnInput.keepConversations). This file is pure: scripts/unit/conversations.test.ts.
 */
import { Language } from '../models/User';

export const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_TEXT = 4000;
const MAX_ERROR = 200;

export type Outcome = 'answered' | 'error' | 'too_big' | 'voice_failed';

export interface Exchange {
  /** When the user's message arrived. */
  at: number;
  /** Deleted from this time on. */
  expireAt: number;
  language: Language;
  question: string;
  answer: string;
  /** Names of the tools used, never what was passed to them. */
  tools: string[];
  /** Time to prepare the answer, in milliseconds. */
  ms: number;
  outcome: Outcome;
  errors: string[];
}

/** As stored: `logId` is the random code of the user it belongs to. */
export interface StoredExchange extends Exchange {
  logId: string;
}

/** The setting that turns this on: ALIA_KEEP_CONVERSATIONS=on in functions/.env. */
export const keepingIsOn = () => process.env.ALIA_KEEP_CONVERSATIONS === 'on';

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Dates and school years look like long numbers but identify nobody: "25/12/2026", "2026-12-25", "2027-2028". */
const DATE = /^(\d{1,2}[\s.-]\d{1,2}[\s.-]\d{4}|\d{4}[\s.-]\d{1,2}[\s.-]\d{1,2}|(19|20)\d{2}\s?-\s?(19|20)\d{2})$/;

/** Hides e-mails, long numbers (phone, ID, card, bank account), passwords and the user's own name. */
export function hidePersonal(text: string, name?: string): string {
  let out = text
    .replace(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(\.[\p{L}\p{N}-]+)+/gu, '[e-mail]')
    .replace(/\bIL\d{2}[\s\d]{10,}\d/gi, '[number]')
    .replace(/\+?\(?\d(?:\)?[\s.-]{0,2}\d){6,}/g, (n) => (DATE.test(n.replace('(', '')) ? n : '[number]'))
    .replace(
      /(?<![\p{L}\p{N}])(password|mot de passe|пароль|pin code|code pin|cvv|cvc)(\s*(?:is|est|:|=)\s*|\s+(?=\d))[^\s,;]+/giu,
      '$1$2[hidden]',
    );
  for (const part of (name || '').split(/\s+/).filter((p) => p.length >= 3)) {
    out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escape(part)}(?![\\p{L}\\p{N}])`, 'giu'), '[name]');
  }
  return out;
}

export function makeExchange(e: Omit<Exchange, 'expireAt'>, name?: string): Exchange {
  return {
    ...e,
    expireAt: e.at + KEEP_MS,
    question: hidePersonal(e.question, name).slice(0, MAX_TEXT),
    answer: hidePersonal(e.answer, name).slice(0, MAX_TEXT),
    errors: e.errors.map((x) => hidePersonal(x, name).slice(0, MAX_ERROR)),
  };
}

/** Said once to each tester, under an answer. Only what they write afterwards is kept. */
export function keepNotice(language: Language): string {
  switch (language) {
    case Language.FRENCH:
      return "🔎 Pendant cette période de test, vos prochains messages et mes réponses sont gardés 30 jours, sans votre nom ni votre numéro, et lus par l'équipe (avec l'aide d'une IA) pour m'améliorer. Les photos et fichiers ne sont pas gardés. Pour tout effacer, écrivez « supprime tout ».";
    case Language.RUSSIAN:
      return '🔎 Во время тестирования ваши следующие сообщения и мои ответы хранятся 30 дней, без вашего имени и номера; их читает команда (с помощью ИИ), чтобы меня улучшить. Фото и файлы не сохраняются. Чтобы всё стереть, напишите «удали всё».';
    default:
      return '🔎 During this test, your next messages and my answers are kept for 30 days, without your name or number, and read by the team (with the help of an AI) to improve me. Photos and files are not kept. To erase everything, write "delete everything".';
  }
}
