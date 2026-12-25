/**
 * Where a user's profile (language, recent conversation) and memories are kept.
 * Two backends share this interface: Firestore for the WhatsApp bot (firestore-store.ts)
 * and a local file for the terminal chat (file-store.ts).
 * Every method takes one user id: nothing here ever reads another user's data.
 */
import { Language } from '../models/User';
import { Message } from '../models/gpt';
import { Memory, MemoryChanges } from './memory';
import { SkillProgress } from '../skills/skills';
import { Reminder } from '../reminders/reminders';
import { Exchange, StoredExchange } from '../conversations/log';

/** Messages sent back to the AI as conversation history (user + assistant turns). */
export const HISTORY_MAX = 12;
/** After this long without a message, the conversation starts fresh (memories stay). */
export const HISTORY_TTL_MS = 24 * 60 * 60 * 1000;

export interface Profile {
  phone: string;
  name?: string;
  language: Language;
  createdAt: number;
  lastUserMessageAt: number;
  history: Message[];
  /** Guided procedures in progress (see skills/skills.ts). */
  skills?: SkillProgress[];
  /** The WhatsApp number (its Meta id) this user last wrote to: reminders are sent from it. */
  waPhoneNumberId?: string;
  // Test conversations (see conversations/log.ts).
  /** Random code carried by this user's kept messages. */
  logId?: string;
  /** When this tester was told that messages are kept. Nothing is kept before. */
  keepNoticeAt?: number;
  /** Last "delete everything": messages that arrived before it are never kept. */
  clearedAt?: number;
}

export interface UserStore {
  getProfile(id: string): Promise<Profile | null>;
  /** Creates the profile, or merges fields into it. */
  setProfile(id: string, fields: Partial<Profile>): Promise<void>;
  /** Oldest first. */
  listMemories(id: string): Promise<Memory[]>;
  applyMemoryChanges(id: string, changes: MemoryChanges): Promise<void>;
  /** Deletes the given memories; returns how many existed. */
  deleteMemories(id: string, ids: string[]): Promise<number>;
  /** "Delete everything": all memories, the conversation history, ongoing procedures, waiting reminders and kept test conversations. The profile itself stays. */
  deleteAllMemories(id: string): Promise<number>;

  // Reminders (see reminders/). Waiting ones only: a sent or cancelled reminder is removed.
  addReminder(id: string, reminder: Pick<Reminder, 'text' | 'dueAt' | 'repeat' | 'anchor'>): Promise<Reminder>;
  /** This user's waiting reminders, soonest first. */
  listReminders(id: string): Promise<Reminder[]>;
  cancelReminder(id: string, reminderId: string): Promise<boolean>;
  /** Every user's reminders due at or before `now`, soonest first. Used by the scheduler only. */
  dueReminders(now: number, limit?: number): Promise<Reminder[]>;
  /** Removes a reminder from the waiting list and returns it; null if another run already took it. */
  claimReminder(reminderId: string): Promise<Reminder | null>;
  /** Puts a claimed reminder back: after a failed send, or with its next date when it repeats. */
  restoreReminder(reminder: Reminder): Promise<void>;

  // Test conversations (see conversations/log.ts).
  /** Keeps one exchange, unless the user has asked to delete everything since it began. */
  keepExchange(id: string, exchange: Exchange): Promise<void>;
  /** Everyone's kept exchanges between two dates, oldest first. Used by the report only. */
  listExchanges(from: number, to: number): Promise<StoredExchange[]>;
  /** Deletes the exchanges past their date; returns how many. */
  deleteOldExchanges(now?: number): Promise<number>;
}

export function userId(phone: string): string {
  return `whatsapp:+${(phone || '').replace(/\D/g, '')}`;
}

/** The conversation still worth sending to the AI: recent enough, and at most HISTORY_MAX messages. */
export function recentHistory(history: Message[] | undefined, now = Date.now()): Message[] {
  return (history || [])
    .filter((m) => !m.time || now - m.time < HISTORY_TTL_MS)
    .slice(-HISTORY_MAX);
}

/** Returns the profile, creating it on a first message, and whether it is new. */
export async function getOrCreateProfile(
  store: UserStore,
  id: string,
  phone: string,
  language: Language,
  name?: string,
): Promise<{ profile: Profile; isNew: boolean }> {
  const existing = await store.getProfile(id);
  if (existing) return { profile: existing, isNew: false };
  const now = Date.now();
  const profile: Profile = {
    phone,
    language,
    createdAt: now,
    lastUserMessageAt: now,
    history: [],
    ...(name ? { name } : {}),
  };
  await store.setProfile(id, profile);
  return { profile, isNew: true };
}

/** Records one exchange: appends both messages and stamps the time of the user's message. */
export async function saveTurn(
  store: UserStore,
  id: string,
  profile: Profile,
  userText: string,
  answer: string,
  updates: Partial<Profile> = {},
): Promise<void> {
  const now = Date.now();
  const history = [
    ...recentHistory(profile.history, now),
    { role: 'user' as const, content: userText, time: now },
    { role: 'assistant' as const, content: answer, time: now },
  ].slice(-HISTORY_MAX);
  await store.setProfile(id, { ...updates, history, lastUserMessageAt: now });
}
