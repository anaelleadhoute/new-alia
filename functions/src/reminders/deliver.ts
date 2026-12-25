/**
 * Sends the reminders that are due. The caller says how to send (WhatsApp, or the terminal):
 * this file only decides what is due, who gets it, and what happens when sending fails.
 */
import { Language } from '../models/User';
import { Profile, UserStore } from '../memory/store';
import { MAX_ATTEMPTS, nextDue, Reminder, reminderMessage, WINDOW_MS } from './reminders';

export interface Delivery {
  reminder: Reminder;
  profile: Profile;
  /** The text to send. */
  message: string;
  /**
   * true when the user wrote in the last 24 hours, so a normal WhatsApp message is allowed.
   * false means WhatsApp only accepts an approved template.
   */
  insideWindow: boolean;
}

export type Send = (delivery: Delivery) => Promise<void>;

export interface DeliverOptions {
  now?: number;
  /**
   * Whether `send` can reach a user who has not written in the last 24 hours (on WhatsApp: an
   * approved template exists). When false, those reminders wait and go out as soon as the user
   * writes again.
   */
  outsideWindow?: boolean;
}

export async function deliverDue(
  store: UserStore,
  send: Send,
  { now = Date.now(), outsideWindow = false }: DeliverOptions = {},
): Promise<{ sent: number; failed: number; dropped: number; waiting: number }> {
  const result = { sent: 0, failed: 0, dropped: 0, waiting: 0 };
  for (const due of await store.dueReminders(now)) {
    const profile = await store.getProfile(due.userId);
    const insideWindow = !!profile && now - (profile.lastUserMessageAt || 0) < WINDOW_MS;
    if (profile && !insideWindow && !outsideWindow) {
      result.waiting++;
      continue;
    }
    // Take it out of the waiting list first, so two runs at the same time can't both send it.
    const reminder = await store.claimReminder(due.id);
    if (!reminder) continue;
    if (!profile) {
      result.dropped++;
      continue;
    }
    try {
      const message = reminderMessage(reminder.text, profile.language || Language.US);
      await send({ reminder, profile, message, insideWindow });
      // Keep it in the conversation, so "merci, c'est fait" makes sense to Alia afterwards.
      await store.setProfile(reminder.userId, {
        history: [...(profile.history || []), { role: 'assistant' as const, content: message, time: now }],
      });
      result.sent++;
      // Outside the try's retry: if only this fails, the message must not be sent a second time.
      await reschedule(store, reminder, now).catch((err) =>
        console.error(`[reminders] could not set the next date of ${reminder.id}:`, err?.message || err),
      );
    } catch (err: any) {
      const attempts = (reminder.attempts || 0) + 1;
      console.error(`[reminders] sending ${reminder.id} failed (try ${attempts}):`, err?.response?.data?.error?.message || err?.message || err);
      // Never let a storage error stop the run: the other due reminders must still go out.
      const putBack = (what: string, save: Promise<void>) =>
        save.catch((e) => console.error(`[reminders] could not ${what} ${reminder.id}, it is lost:`, e?.message || e));
      if (attempts >= MAX_ATTEMPTS) {
        // This time is lost; a repeating reminder still comes back next time.
        result.dropped++;
        await putBack('set the next date of', reschedule(store, reminder, now));
      } else {
        result.failed++;
        await putBack('put back', store.restoreReminder({ ...reminder, attempts }));
      }
    }
  }
  return result;
}

/** A repeating reminder goes back in the waiting list with its next date; a one-time one is done. */
async function reschedule(store: UserStore, reminder: Reminder, now: number): Promise<void> {
  const next = nextDue(reminder, now);
  if (next === undefined) return;
  const { attempts: _attempts, ...rest } = reminder;
  await store.restoreReminder({ ...rest, dueAt: next });
}
