/**
 * Local backend for the terminal chat: everything in one JSON file on this Mac,
 * so memories survive between chat sessions without touching Firestore.
 * Without a path it keeps everything in memory only (used by the tests).
 */
import * as fs from 'fs';
import { randomUUID } from 'crypto';
import { Memory } from './memory';
import { Profile, UserStore } from './store';
import { Reminder } from '../reminders/reminders';
import { StoredExchange } from '../conversations/log';

interface Data {
  nextId: number;
  users: Record<string, { profile?: Profile; memories: Memory[] }>;
  reminders?: Reminder[];
  conversations?: StoredExchange[];
}

export function fileStore(path?: string): UserStore {
  let data: Data = { nextId: 1, users: {} };
  if (path && fs.existsSync(path)) data = JSON.parse(fs.readFileSync(path, 'utf8'));
  const reminders = () => (data.reminders ??= []);
  const save = () => {
    if (path) fs.writeFileSync(path, JSON.stringify(data, null, 2));
  };
  const user = (id: string) => (data.users[id] ??= { memories: [] });

  return {
    async getProfile(id) {
      return data.users[id]?.profile ?? null;
    },

    async setProfile(id, fields) {
      const u = user(id);
      u.profile = { ...(u.profile as Profile), ...fields };
      save();
    },

    async listMemories(id) {
      return [...(data.users[id]?.memories ?? [])];
    },

    async applyMemoryChanges(id, changes) {
      const u = user(id);
      const now = Date.now();
      for (const r of changes.remove) u.memories = u.memories.filter((m) => m.id !== r);
      for (const c of changes.update) {
        u.memories = u.memories.map((m) => (m.id === c.id ? { ...m, text: c.text, updatedAt: now } : m));
      }
      for (const a of changes.add) {
        u.memories.push({ id: `m${data.nextId++}`, text: a.text, kind: a.kind, createdAt: now, updatedAt: now });
      }
      save();
    },

    async deleteMemories(id, ids) {
      const u = user(id);
      const before = u.memories.length;
      u.memories = u.memories.filter((m) => !ids.includes(m.id));
      save();
      return before - u.memories.length;
    },

    async deleteAllMemories(id) {
      const u = user(id);
      const n = u.memories.length;
      u.memories = [];
      if (u.profile) {
        u.profile.history = [];
        u.profile.skills = [];
        const { logId } = u.profile;
        if (logId) data.conversations = (data.conversations || []).filter((e) => e.logId !== logId);
        delete u.profile.logId;
        u.profile.clearedAt = Date.now();
      }
      data.reminders = reminders().filter((r) => r.userId !== id);
      save();
      return n;
    },

    async addReminder(id, { text, dueAt, repeat, anchor }) {
      const r: Reminder = {
        id: `r${data.nextId++}`,
        userId: id,
        text,
        dueAt,
        createdAt: Date.now(),
        ...(repeat ? { repeat, anchor } : {}),
      };
      reminders().push(r);
      save();
      return r;
    },

    async listReminders(id) {
      return reminders().filter((r) => r.userId === id).sort((a, b) => a.dueAt - b.dueAt);
    },

    async cancelReminder(id, reminderId) {
      const before = reminders().length;
      data.reminders = reminders().filter((r) => !(r.userId === id && r.id === reminderId));
      save();
      return reminders().length < before;
    },

    async dueReminders(now, limit = 50) {
      return reminders().filter((r) => r.dueAt <= now).sort((a, b) => a.dueAt - b.dueAt).slice(0, limit);
    },

    async claimReminder(reminderId) {
      const r = reminders().find((x) => x.id === reminderId);
      if (!r) return null;
      data.reminders = reminders().filter((x) => x.id !== reminderId);
      save();
      return r;
    },

    async restoreReminder(reminder) {
      reminders().push(reminder);
      save();
    },

    async keepExchange(id, exchange) {
      const profile = data.users[id]?.profile;
      if (!profile || (profile.clearedAt || 0) >= exchange.at) return;
      profile.logId ??= randomUUID();
      (data.conversations ??= []).push({ ...exchange, logId: profile.logId });
      save();
    },

    async listExchanges(from, to) {
      return (data.conversations || []).filter((e) => e.at >= from && e.at < to).sort((a, b) => a.at - b.at);
    },

    async deleteOldExchanges(now = Date.now()) {
      const before = data.conversations?.length || 0;
      if (!before) return 0;
      data.conversations = data.conversations!.filter((e) => e.expireAt > now);
      save();
      return before - data.conversations.length;
    },
  };
}
