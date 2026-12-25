/** Unit tests for reminders: Israel time, the rules, the tools and delivery (no network). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatDue,
  israelLocal,
  israelTimeToMs,
  MAX_ATTEMPTS,
  MAX_PENDING,
  nextDue,
  refusal,
  reminderMessage,
  remindersPrompt,
  WINDOW_MS,
} from '../../src/reminders/reminders';
import { reminderTools } from '../../src/reminders/tools';
import { deliverDue, Delivery } from '../../src/reminders/deliver';
import { fileStore } from '../../src/memory/file-store';
import { Language } from '../../src/models/User';

const NOW = Date.UTC(2026, 11, 1, 10, 0); // 1 Dec 2026, 12:00 in Israel
const said = (r: { content: unknown[] }) => (r.content[0] as { text: string }).text;

async function storeWith(...ids: string[]) {
  const store = fileStore();
  for (const id of ids) {
    await store.setProfile(id, { phone: id, language: Language.FRENCH, createdAt: 0, lastUserMessageAt: NOW, history: [] });
  }
  return store;
}

test('Israel time: winter is UTC+2, summer UTC+3, bad dates are refused', () => {
  assert.equal(israelTimeToMs('2026-12-10T09:00'), Date.UTC(2026, 11, 10, 7, 0));
  assert.equal(israelTimeToMs('2026-07-10T09:00'), Date.UTC(2026, 6, 10, 6, 0));
  assert.equal(israelTimeToMs('2026-12-10 21:30'), Date.UTC(2026, 11, 10, 19, 30));
  assert.equal(israelTimeToMs('2027-02-30T09:00'), undefined);
  assert.equal(israelTimeToMs('tomorrow morning'), undefined);
  assert.equal(israelTimeToMs('2026-12-10T25:00'), undefined);
  assert.equal(formatDue(Date.UTC(2026, 11, 10, 7, 0), Language.FRENCH), 'jeudi 10 décembre à 09:00');
});

test('what can be saved', () => {
  const due = NOW + 3600_000;
  assert.equal(refusal('Payer l’arnona', due, 0, NOW), undefined);
  assert.match(refusal('  ', due, 0, NOW)!, /needs a text/);
  assert.match(refusal('Payer avec la carte 4580 1234 5678 9012', due, 0, NOW)!, /card or account number/);
  assert.match(refusal('x', undefined, 0, NOW)!, /YYYY-MM-DDTHH:MM/);
  assert.match(refusal('x', NOW - 1000, 0, NOW)!, /already past/);
  assert.match(refusal('x', NOW + 400 * 24 * 3600_000, 0, NOW)!, /one year/);
  assert.match(refusal('x', due, MAX_PENDING, NOW)!, /already has/);
});

test('texts', () => {
  assert.equal(reminderMessage('Payer l’arnona', Language.FRENCH), '⏰ Rappel : Payer l’arnona');
  assert.equal(reminderMessage('Pay the arnona', Language.US), '⏰ Reminder: Pay the arnona');
  const r = { id: 'r1', userId: 'u', text: 'Payer l’arnona', dueAt: Date.UTC(2026, 11, 10, 7, 0), createdAt: NOW };
  assert.match(remindersPrompt([r]), /- \[r1\] Thursday 10 December at 09:00: Payer l’arnona/);
  assert.match(remindersPrompt([]), /\(none\)/);
});

test('the tools save and cancel for one user only', async () => {
  const store = await storeWith('u1', 'u2');
  const [set, cancel] = reminderTools(store, 'u1', Language.FRENCH);
  const when = new Date(Date.now() + 2 * 24 * 3600_000).toISOString().slice(0, 10) + 'T09:00';
  assert.match(said(await set.handler({ text: 'Payer  l’arnona\n de Netanya', when })), /^Saved \[r\d+\]: "Payer l’arnona de Netanya" on .* à 09:00/);
  assert.match(said(await set.handler({ text: 'x', when: '2020-01-01T09:00' })), /already past/);
  const mine = await store.listReminders('u1');
  assert.equal(mine.length, 1);
  assert.equal((await store.listReminders('u2')).length, 0);
  // Another user can't cancel it.
  const [, cancelOther] = reminderTools(store, 'u2', Language.FRENCH);
  assert.match(said(await cancelOther.handler({ id: mine[0].id })), /nothing was cancelled/);
  assert.equal(said(await cancel.handler({ id: mine[0].id })), 'Cancelled.');
  assert.equal((await store.listReminders('u1')).length, 0);
});

test('delivery: due ones are sent once, in the user’s language, and kept in the conversation', async () => {
  const store = await storeWith('u1');
  await store.addReminder('u1', { text: 'Payer l’arnona', dueAt: NOW - 1000 });
  await store.addReminder('u1', { text: 'Plus tard', dueAt: NOW + 3600_000 });
  const sent: Delivery[] = [];
  const send = async (d: Delivery) => void sent.push(d);
  assert.deepEqual(await deliverDue(store, send, { now: NOW }), { sent: 1, failed: 0, dropped: 0, waiting: 0 });
  assert.equal(sent[0].message, '⏰ Rappel : Payer l’arnona');
  assert.equal(sent[0].insideWindow, true);
  assert.deepEqual(await deliverDue(store, send, { now: NOW }), { sent: 0, failed: 0, dropped: 0, waiting: 0 });
  assert.equal((await store.listReminders('u1')).length, 1);
  assert.equal((await store.getProfile('u1'))!.history.at(-1)!.content, '⏰ Rappel : Payer l’arnona');
});

test('delivery: outside the 24-hour window it waits until the user writes, unless a template exists', async () => {
  const store = await storeWith('u1');
  await store.setProfile('u1', { lastUserMessageAt: NOW - WINDOW_MS - 1 });
  await store.addReminder('u1', { text: 'x', dueAt: NOW - 1000 });
  const sent: Delivery[] = [];
  const send = async (d: Delivery) => void sent.push(d);
  assert.deepEqual(await deliverDue(store, send, { now: NOW }), { sent: 0, failed: 0, dropped: 0, waiting: 1 });
  assert.equal((await store.listReminders('u1')).length, 1);
  // The user writes again → it goes out.
  await store.setProfile('u1', { lastUserMessageAt: NOW });
  assert.equal((await deliverDue(store, send, { now: NOW })).sent, 1);
  // With a template it is sent even outside the window, flagged as such.
  await store.setProfile('u1', { lastUserMessageAt: NOW - WINDOW_MS - 1 });
  await store.addReminder('u1', { text: 'y', dueAt: NOW - 1000 });
  assert.equal((await deliverDue(store, send, { now: NOW, outsideWindow: true })).sent, 1);
  assert.equal(sent[1].insideWindow, false);
});

test('delivery: a failed send is retried, then dropped', async () => {
  const store = await storeWith('u1');
  await store.addReminder('u1', { text: 'x', dueAt: NOW - 1000 });
  const fail = async () => {
    throw new Error('network');
  };
  const realError = console.error;
  console.error = () => undefined;
  try {
    for (let i = 1; i < MAX_ATTEMPTS; i++) {
      assert.deepEqual(await deliverDue(store, fail, { now: NOW }), { sent: 0, failed: 1, dropped: 0, waiting: 0 });
      assert.equal((await store.listReminders('u1'))[0].attempts, i);
    }
    assert.deepEqual(await deliverDue(store, fail, { now: NOW }), { sent: 0, failed: 0, dropped: 1, waiting: 0 });
  } finally {
    console.error = realError;
  }
  assert.equal((await store.listReminders('u1')).length, 0);
});

test('"forget everything" also removes the reminders, for that user only', async () => {
  const store = await storeWith('u1', 'u2');
  await store.addReminder('u1', { text: 'a', dueAt: NOW + 1000 });
  await store.addReminder('u2', { text: 'b', dueAt: NOW + 1000 });
  await store.deleteAllMemories('u1');
  assert.equal((await store.listReminders('u1')).length, 0);
  assert.equal((await store.listReminders('u2')).length, 1);
});

// Repeating reminders (WA-30)

const at = (local: string) => israelTimeToMs(local)!;

test('repeating: the next date keeps the day and the hour', () => {
  assert.equal(israelLocal(at('2026-12-10T09:00')), '2026-12-10T09:00');
  assert.equal(israelLocal(at('2027-07-10T21:30')), '2027-07-10T21:30');
  const monthly31 = { repeat: 'monthly' as const, anchor: '2027-01-31T09:00' };
  // Last day of a shorter month, then back on the 31st.
  assert.equal(israelLocal(nextDue(monthly31, at('2027-01-31T09:00'))!), '2027-02-28T09:00');
  assert.equal(israelLocal(nextDue(monthly31, at('2027-02-28T09:00'))!), '2027-03-31T09:00');
  // Summer time starts on 26 March 2027: still 09:00 on the clock.
  const weekly = { repeat: 'weekly' as const, anchor: '2027-03-21T09:00' };
  assert.equal(nextDue(weekly, at('2027-03-21T09:00')), Date.UTC(2027, 2, 28, 6, 0));
  assert.equal(israelLocal(nextDue({ repeat: 'yearly', anchor: '2028-02-29T09:00' }, at('2028-02-29T09:00'))!), '2029-02-28T09:00');
  // Times missed while it waited are skipped: one message, then the next one in the future.
  assert.equal(israelLocal(nextDue({ repeat: 'weekly', anchor: '2026-12-06T09:00' }, at('2026-12-30T12:00'))!), '2027-01-03T09:00');
  // Ten years on, still found.
  assert.equal(israelLocal(nextDue({ repeat: 'weekly', anchor: '2026-12-06T09:00' }, at('2036-12-01T12:00'))!), '2036-12-07T09:00');
  assert.equal(nextDue({}, NOW), undefined);
});

test('repeating: the tool saves how often, and refuses other patterns', async () => {
  const store = await storeWith('u1');
  const [set] = reminderTools(store, 'u1', Language.FRENCH);
  const when = new Date(Date.now() + 2 * 24 * 3600_000).toISOString().slice(0, 10) + 'T09:00';
  assert.match(said(await set.handler({ text: 'Payer le loyer', when, repeat: 'monthly' })), /à 09:00, then every month \(Israel time\)/);
  assert.match(said(await set.handler({ text: 'Médicament', when, repeat: 'daily' })), /weekly, monthly or yearly only/);
  const [r] = await store.listReminders('u1');
  assert.equal(r.repeat, 'monthly');
  assert.equal(r.anchor, when);
  assert.match(remindersPrompt([r]), /at 09:00, then every month: Payer le loyer/);
});

test('repeating: a monthly reminder is sent every month until it is cancelled', async () => {
  const store = await storeWith('u1');
  await store.addReminder('u1', { text: 'Payer le loyer', dueAt: at('2026-12-10T09:00'), repeat: 'monthly', anchor: '2026-12-10T09:00' });
  const sent: Delivery[] = [];
  const send = async (d: Delivery) => void sent.push(d);
  for (const [month, next] of [['2026-12-10', '2027-01-10'], ['2027-01-10', '2027-02-10'], ['2027-02-10', '2027-03-10']]) {
    const now = at(`${month}T09:01`);
    assert.equal((await deliverDue(store, send, { now, outsideWindow: true })).sent, 1);
    const waiting = await store.listReminders('u1');
    assert.equal(waiting.length, 1);
    assert.equal(israelLocal(waiting[0].dueAt), `${next}T09:00`);
    // Not sent twice in the same month.
    assert.equal((await deliverDue(store, send, { now, outsideWindow: true })).sent, 0);
  }
  assert.equal(sent.length, 3);
  assert.equal(sent[2].message, '⏰ Rappel : Payer le loyer');
  // "Stop the rent reminder" → nothing more.
  const [, cancel] = reminderTools(store, 'u1', Language.FRENCH);
  assert.equal(said(await cancel.handler({ id: (await store.listReminders('u1'))[0].id })), 'Cancelled.');
  assert.equal((await deliverDue(store, send, { now: at('2027-03-10T09:01'), outsideWindow: true })).sent, 0);
  assert.equal(sent.length, 3);
});

test('repeating: when a month fails 3 times it is lost, but the next month is still planned', async () => {
  const store = await storeWith('u1');
  await store.addReminder('u1', { text: 'x', dueAt: at('2026-12-10T09:00'), repeat: 'monthly', anchor: '2026-12-10T09:00' });
  const fail = async () => {
    throw new Error('network');
  };
  const realError = console.error;
  console.error = () => undefined;
  try {
    const now = at('2026-12-10T09:01');
    for (let i = 1; i < MAX_ATTEMPTS; i++) await deliverDue(store, fail, { now, outsideWindow: true });
    assert.deepEqual(await deliverDue(store, fail, { now, outsideWindow: true }), { sent: 0, failed: 0, dropped: 1, waiting: 0 });
  } finally {
    console.error = realError;
  }
  const [r] = await store.listReminders('u1');
  assert.equal(israelLocal(r.dueAt), '2027-01-10T09:00');
  assert.equal(r.attempts, undefined);
});

test('repeating: if saving the next date fails too, the run still sends the other reminders', async () => {
  const store = await storeWith('u1', 'u2');
  await store.addReminder('u1', { text: 'rent', dueAt: at('2026-12-10T09:00'), repeat: 'monthly', anchor: '2026-12-10T09:00' });
  await store.addReminder('u2', { text: 'other', dueAt: at('2026-12-10T09:00') });
  const sent: string[] = [];
  const send = async ({ reminder }: Delivery) => {
    if (reminder.userId === 'u1') throw new Error('network');
    sent.push(reminder.text);
  };
  const realError = console.error;
  console.error = () => undefined;
  try {
    const now = at('2026-12-10T09:01');
    for (let i = 1; i < MAX_ATTEMPTS; i++) await deliverDue(store, send, { now, outsideWindow: true });
    sent.length = 0;
    await store.addReminder('u2', { text: 'other', dueAt: at('2026-12-10T09:00') });
    store.restoreReminder = async () => {
      throw new Error('database down');
    };
    const result = await deliverDue(store, send, { now, outsideWindow: true });
    assert.equal(result.dropped, 1);
    assert.deepEqual(sent, ['other']);
  } finally {
    console.error = realError;
  }
});
