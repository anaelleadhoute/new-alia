/**
 * One user message → Alia's reply, with profile, history and memory. Shared by the
 * WhatsApp test bot (lean.ts) and the terminal chat (scripts/chat.ts): only the way the
 * message arrives and the reply leaves differs.
 */
import { getMcpAssistant } from '../mcp';
import { Language } from '../models/User';
import { hasChanges, Memory, MemoryChanges, memoryIntro, memoryPrompt, splitExpired } from '../memory/memory';
import { learnFrom } from '../memory/learn';
import { memoryTools, MemoryToolState } from '../memory/tools';
import { skillsPrompt } from '../skills/skills';
import { skillTools } from '../skills/tools';
import { SKILLS } from '../skills/catalog';
import { Reminder, remindersPrompt } from '../reminders/reminders';
import { reminderTools } from '../reminders/tools';
import { shopTools, ShopToolState } from '../shopping/shops';
import { browserPrompt, browserTools } from '../browser/tools';
import { keepNotice, makeExchange, Outcome } from '../conversations/log';
import { Attachment, historyText, refusal, transcribe } from './attachments';
import { getOrCreateProfile, Profile, recentHistory, saveTurn, userId, UserStore } from '../memory/store';

export const LANGS: Record<string, Language> = {
  fr: Language.FRENCH,
  us: Language.US,
  ru: Language.RUSSIAN,
};

/** Lets a tester switch language by starting a message with "fr:", "ru:" or "us:". */
export function parseLanguage(text: string): { language?: Language; text: string } {
  const match = text.match(/^\s*(fr|us|ru)\s*:\s*/i);
  if (match) return { language: LANGS[match[1].toLowerCase()], text: text.slice(match[0].length) };
  return { text };
}

export interface TurnInput {
  store: UserStore;
  phone: string;
  text: string;
  name?: string;
  defaultLanguage: Language;
  /** Photos, PDFs or a voice note sent with (or instead of) the text. */
  attachments?: Attachment[];
  /** Sends a short message before the reply, when Alia needs a minute (browser). */
  notify?: (message: string) => Promise<void>;
  /** Keep this exchange for the improvement report (testers only, see conversations/log.ts). */
  keepConversations?: boolean;
}

export interface Turn {
  /** The text to send to the user. */
  reply: string;
  language: Language;
  isNew: boolean;
  /** What Alia understood from a voice note, when one was sent. */
  heard?: string;
  /**
   * Saves the exchange and learns from it. Call after sending the reply (the user isn't
   * waiting any more). Never throws; resolves to the memory changes made, if any.
   */
  finish(): Promise<MemoryChanges | null>;
}

const SORRY: Record<string, Record<Language, string>> = {
  too_big: {
    [Language.FRENCH]: 'Ce fichier est trop lourd pour moi. Pouvez-vous envoyer une photo plus légère, ou seulement la page importante ?',
    [Language.US]: 'That file is too big for me. Can you send a lighter photo, or only the page that matters?',
    [Language.RUSSIAN]: 'Этот файл слишком большой. Пришлите, пожалуйста, фото поменьше или только нужную страницу.',
  },
  voice: {
    [Language.FRENCH]: "Je n'ai pas réussi à comprendre ce message vocal. Pouvez-vous le renvoyer ou l'écrire ?",
    [Language.US]: "I couldn't make out that voice note. Can you send it again or type it?",
    [Language.RUSSIAN]: 'Не удалось разобрать голосовое сообщение. Отправьте его ещё раз или напишите текстом.',
  },
};

export async function answerTurn({ store, phone, text: raw, name, defaultLanguage, attachments = [], notify, keepConversations }: TurnInput): Promise<Turn> {
  const startedAt = Date.now();
  const parsed = parseLanguage(raw);
  const id = userId(phone);

  // A voice note becomes the message text; photos and PDFs go to the model with it.
  const voice = attachments.find((a) => a.kind === 'audio');
  const files = attachments.filter((a) => a.kind !== 'audio');
  const problem = attachments.map(refusal).find(Boolean) ? 'too_big' : undefined;
  let heard: string | undefined;
  let voiceFailed = false;
  if (voice && !problem) {
    try {
      heard = await transcribe(voice);
    } catch (err: any) {
      console.error('[turn] transcription failed:', err?.message || err);
    }
    voiceFailed = !heard;
  }
  const said = [parsed.text.trim(), heard].filter(Boolean).join('\n');
  // What the model reads as the message, and what is kept in the history instead of the files.
  const text = said || (files.length ? '(The user sent this with no message.)' : '');
  const kept = historyText(said, files);

  // If storage fails, answer anyway without memory: a reply without memory beats no reply.
  let profile: Profile | null = null;
  let isNew = false;
  let memories: Memory[] = [];
  let expired: Memory[] = [];
  let reminders: Reminder[] = [];
  try {
    const r = await getOrCreateProfile(store, id, phone.replace(/\D/g, ''), parsed.language || defaultLanguage, name);
    profile = r.profile;
    isNew = r.isNew;
    ({ current: memories, expired } = splitExpired(await store.listMemories(id)));
    reminders = await store.listReminders(id);
  } catch (err: any) {
    console.error('[turn] profile/memory load failed, answering without memory:', err?.message || err);
  }
  const language = parsed.language || profile?.language || defaultLanguage;

  // Test conversations: a tester is told first, and only what they write after that is kept.
  const told = !!profile?.keepNoticeAt;
  const toolsUsed: string[] = [];
  const errors: string[] = [];
  const keep = async (outcome: Outcome, answer: string, ms: number) => {
    if (!keepConversations || !profile || !told) return;
    try {
      const exchange = { at: startedAt, language, question: kept, answer, tools: toolsUsed, ms, outcome, errors };
      await store.keepExchange(id, makeExchange(exchange, name || profile.name));
    } catch (err: any) {
      console.error('[turn] keeping the exchange failed:', err?.message || err);
    }
  };

  if (problem || voiceFailed) {
    const reply = SORRY[problem ? 'too_big' : 'voice'][language] || SORRY[problem ? 'too_big' : 'voice'][Language.US];
    const ms = Date.now() - startedAt;
    return {
      reply,
      language,
      isNew,
      finish: async () => {
        await keep(problem ? 'too_big' : 'voice_failed', reply, ms);
        return null;
      },
    };
  }

  const toolState: MemoryToolState = { forgot: false, clearedAll: false };
  const shopState: ShopToolState = { links: [] };
  let answer: string;
  let answered = false;
  try {
    answer = await getMcpAssistant(language).processRequest(
      text,
      language,
      recentHistory(profile?.history),
      profile
        ? {
            extraInstructions: [memoryPrompt(memories), skillsPrompt(SKILLS, profile.skills), remindersPrompt(reminders), browserPrompt()].filter(Boolean).join('\n\n'),
            extraTools: [
              ...memoryTools(store, id, toolState),
              ...skillTools(store, id, SKILLS),
              ...reminderTools(store, id, language),
              ...shopTools(shopState),
              ...browserTools(language, notify),
            ],
            attachments: files,
            onTool: (tool) => toolsUsed.push(tool),
            onToolError: (tool, message) => errors.push(`${tool}: ${message}`),
          }
        : { attachments: files },
    );
    answered = true;
  } catch (err: any) {
    console.error('[turn] assistant failed:', err?.message || err);
    errors.push(`assistant: ${err?.message || err}`);
    answer =
      language === Language.FRENCH
        ? 'Désolé, une erreur est survenue. Réessayez.'
        : 'Sorry, something went wrong. Please try again.';
  }

  const ms = Date.now() - startedAt;
  const tellNow = !!keepConversations && !!profile && !told && answered;

  const finish = async (): Promise<MemoryChanges | null> => {
    await keep(answered ? 'answered' : 'error', answer, ms);
    if (!profile || !answered) return null;
    // finish() runs once the reply was sent, so the tester has received the notice.
    if (tellNow) {
      await store
        .setProfile(id, { keepNoticeAt: Date.now() })
        .catch((err) => console.error('[turn] saving the notice date failed:', err?.message || err));
    }
    try {
      await saveTurn(
        store,
        id,
        toolState.clearedAll ? { ...profile, history: [] } : profile,
        kept,
        answer,
        { language, ...(name ? { name } : {}) },
      );
      if (expired.length) await store.deleteMemories(id, expired.map((m) => m.id));
      if (toolState.forgot) return null;
      const changes = await learnFrom(memories, kept, answer);
      if (!hasChanges(changes)) return null;
      await store.applyMemoryChanges(id, changes);
      return changes;
    } catch (err: any) {
      console.error('[turn] saving the turn / memory failed:', err?.message || err);
      return null;
    }
  };

  return {
    reply: [answer, ...(answered ? shopState.links : []), isNew && answered && memoryIntro(language), tellNow && keepNotice(language)].filter(Boolean).join('\n\n'),
    language,
    isNew,
    heard,
    finish,
  };
}
