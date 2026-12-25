/**
 * Firestore backend for the WhatsApp bot: users/{id} holds the profile,
 * users/{id}/memories/{memoryId} the memories.
 */
import * as admin from 'firebase-admin';
import { Memory, MemoryChanges } from './memory';
import { Profile, UserStore } from './store';
import { Reminder } from '../reminders/reminders';

export function firestoreStore(): UserStore {
  if (!admin.apps.length) admin.initializeApp();
  const db = admin.firestore();
  const userDoc = (id: string) => db.collection('users').doc(id);
  const memoriesCol = (id: string) => userDoc(id).collection('memories');
  // Waiting reminders of all users in one collection, so the scheduler finds the due ones with one query.
  const remindersCol = db.collection('reminders');
  const toReminder = (d: FirebaseFirestore.DocumentSnapshot) => ({ ...(d.data() as Omit<Reminder, 'id'>), id: d.id });

  const listMemories = async (id: string): Promise<Memory[]> => {
    const snap = await memoriesCol(id).orderBy('createdAt').get();
    return snap.docs.map((d) => ({ ...(d.data() as Omit<Memory, 'id'>), id: d.id }));
  };

  return {
    async getProfile(id) {
      const snap = await userDoc(id).get();
      return snap.exists ? (snap.data() as Profile) : null;
    },

    async setProfile(id, fields) {
      await userDoc(id).set(fields, { merge: true });
    },

    listMemories,

    async applyMemoryChanges(id, changes: MemoryChanges) {
      const batch = db.batch();
      const now = Date.now();
      for (const a of changes.add) {
        batch.set(memoriesCol(id).doc(), { text: a.text, kind: a.kind, createdAt: now, updatedAt: now });
      }
      for (const u of changes.update) {
        batch.update(memoriesCol(id).doc(u.id), { text: u.text, updatedAt: now });
      }
      for (const r of changes.remove) {
        batch.delete(memoriesCol(id).doc(r));
      }
      await batch.commit();
    },

    async deleteMemories(id, ids) {
      const existing = new Set((await listMemories(id)).map((m) => m.id));
      const found = ids.filter((m) => existing.has(m));
      if (!found.length) return 0;
      const batch = db.batch();
      found.forEach((m) => batch.delete(memoriesCol(id).doc(m)));
      await batch.commit();
      return found.length;
    },

    async deleteAllMemories(id) {
      const snap = await memoriesCol(id).get();
      const batch = db.batch();
      snap.docs.forEach((d) => batch.delete(d.ref));
      batch.set(userDoc(id), { history: [], skills: [] }, { merge: true });
      (await remindersCol.where('userId', '==', id).get()).docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
      return snap.size;
    },

    async addReminder(id, { text, dueAt, repeat, anchor }) {
      // Firestore refuses undefined fields: a one-time reminder has no repeat or anchor at all.
      const data = { userId: id, text, dueAt, createdAt: Date.now(), ...(repeat ? { repeat, anchor } : {}) };
      const ref = await remindersCol.add(data);
      return { ...data, id: ref.id };
    },

    async listReminders(id) {
      const snap = await remindersCol.where('userId', '==', id).get();
      return snap.docs.map(toReminder).sort((a, b) => a.dueAt - b.dueAt);
    },

    async cancelReminder(id, reminderId) {
      if (!reminderId) return false;
      const ref = remindersCol.doc(reminderId);
      const snap = await ref.get();
      if (!snap.exists || snap.data()?.userId !== id) return false;
      await ref.delete();
      return true;
    },

    async dueReminders(now, limit = 50) {
      const snap = await remindersCol.where('dueAt', '<=', now).orderBy('dueAt').limit(limit).get();
      return snap.docs.map(toReminder);
    },

    async claimReminder(reminderId) {
      const ref = remindersCol.doc(reminderId);
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return null;
        tx.delete(ref);
        return toReminder(snap);
      });
    },

    async restoreReminder({ id, ...data }) {
      await remindersCol.doc(id).set(data);
    },
  };
}
