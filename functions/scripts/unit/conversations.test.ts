/** Unit tests for the kept test conversations and the improvement report (no network). */
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { Exchange, hidePersonal, KEEP_MS, keepNotice, makeExchange } from '../../src/conversations/log';
import { fileStore } from '../../src/memory/file-store';
import { userId, UserStore } from '../../src/memory/store';
import { memoryTools } from '../../src/memory/tools';
import { AssistantService } from '../../src/mcp/assistant.service';
import { OpenAIService } from '../../src/services/openai.service';
import { answerTurn } from '../../src/chat/turn';
import { Language } from '../../src/models/User';
import { batches, cleanFindings, codeFindings, countProblems, Finding, Item, reportText, reviewInput } from '../report/analyze';

process.env.OPENAI_API_KEY = 'not-a-key'; // the assistant needs one to start; the client below never calls OpenAI
mock.method(OpenAIService.prototype, 'getClient', () => ({ responses: { create: async () => ({ output_text: '{}' }) } }) as any);
const PHONE = '972500000001';
const ID = userId(PHONE);
const exchange = (at: number, extra: Partial<Exchange> = {}): Exchange => ({
  ...makeExchange({ at, language: Language.US, question: 'q', answer: 'a', tools: [], ms: 1000, outcome: 'answered', errors: [] }),
  ...extra,
});
const withProfile = async (store: UserStore, id = ID) =>
  store.setProfile(id, { phone: id.replace(/\D/g, ''), language: Language.US, createdAt: 1, lastUserMessageAt: 1, history: [] });
const all = (store: UserStore) => store.listExchanges(0, Number.MAX_SAFE_INTEGER);

/** One message through the real answerTurn, with a scripted assistant. */
async function say(store: UserStore, text: string, keepConversations: boolean, assistant: (options: any) => Promise<string> | string = () => 'Here you go.') {
  const m = mock.method(AssistantService.prototype, 'processRequest', async (_t: any, _l: any, _h: any, options: any) => assistant(options));
  const quiet = mock.method(console, 'error', () => undefined);
  try {
    const turn = await answerTurn({ store, phone: PHONE, text, name: 'Rivka Example', defaultLanguage: Language.US, keepConversations });
    await turn.finish();
    return turn.reply;
  } finally {
    m.mock.restore();
    quiet.mock.restore();
  }
}

test('personal details are hidden, dates and prices stay', () => {
  assert.equal(hidePersonal('My ID is 123456782, call +972 50-123-4567, +972 (50) 1234567 or (050) 123.4567'), 'My ID is [number], call [number], +972 [number] or [number]');
  assert.equal(hidePersonal('IL62 0108 0000 0009 9999 999, a.b+c@mail.co.il'), '[number], [e-mail]');
  assert.equal(hidePersonal('mot de passe: hunter2, cvv 123'), 'mot de passe: [hidden], cvv [hidden]');
  assert.equal(hidePersonal('Bonjour Rivka, Ривка', 'Rivka Example'), 'Bonjour [name], Ривка');
  const fine = 'Pay 1 240 NIS before 15/01/2027 or 15-01-2027 (2026-12-25), school year 2027-2028, at 14:30. I forgot my password.';
  assert.equal(hidePersonal(fine), fine);
});

test('nothing is kept when it is off, and nothing before the tester was told', async () => {
  const store = fileStore();
  assert.doesNotMatch(await say(store, 'first', false), /🔎/);
  assert.equal((await store.getProfile(ID))!.keepNoticeAt, undefined);

  assert.ok((await say(store, 'second', true)).includes(keepNotice(Language.US)));
  assert.equal((await all(store)).length, 0, 'the message that brought the notice is not kept');

  assert.doesNotMatch(await say(store, 'third', true), /🔎/, 'told once');
  assert.deepEqual((await all(store)).map((e) => e.question), ['third']);

  await say(store, 'fourth', false);
  assert.equal((await all(store)).length, 1, 'off again: no more');
});

test('the notice is not counted as given when the reply could not be sent', async () => {
  const store = fileStore();
  const m = mock.method(AssistantService.prototype, 'processRequest', async () => 'Hi');
  await answerTurn({ store, phone: PHONE, text: 'hello', defaultLanguage: Language.US, keepConversations: true }); // no finish()
  m.mock.restore();
  assert.equal((await store.getProfile(ID))!.keepNoticeAt, undefined);
});

test('a kept exchange has tools and errors, but no name, number or user id', async () => {
  const store = fileStore();
  await say(store, 'hello', true);
  await say(store, 'I am Rivka, my number is 050-000-0001', true, (o) => {
    o.onTool('contactFinder', '{"secret":"argument"}');
    o.onToolError('contactFinder', 'site down');
    return 'Hello Rivka!';
  });
  await say(store, 'again', true, () => {
    throw new Error('model down');
  });
  const [a, b] = await all(store);
  assert.deepEqual([a.question, a.answer, a.tools, a.errors, a.outcome], ['I am [name], my number is [number]', 'Hello [name]!', ['contactFinder'], ['contactFinder: site down'], 'answered']);
  assert.deepEqual([b.outcome, b.errors], ['error', ['assistant: model down']]);
  assert.equal(a.expireAt - a.at, KEEP_MS);
  assert.equal(a.logId, b.logId);
  assert.doesNotMatch(JSON.stringify([a, b]), /Rivka|972500000001|0000001|argument/);
});

test('"delete everything" erases the kept messages of that user only, itself included', async () => {
  const store = fileStore();
  await say(store, 'hello', true);
  await say(store, 'my secret', true);
  const other = userId('972500000002');
  await withProfile(store, other);
  await store.keepExchange(other, exchange(5));
  const oldCode = (await store.getProfile(ID))!.logId;

  await say(store, 'yes, delete everything', true, async () => {
    await memoryTools(store, ID, { forgot: false, clearedAll: false }).find((t) => t.name === 'forget_all_memories')!.handler({ confirmed: true });
    return 'Done.';
  });
  assert.deepEqual((await all(store)).map((e) => e.at), [5]);
  // A message that was still being answered when everything was deleted is not kept either.
  await store.keepExchange(ID, exchange((await store.getProfile(ID))!.clearedAt!));
  assert.equal((await all(store)).length, 1);

  await new Promise((ok) => setTimeout(ok, 5));
  await say(store, 'new question', true);
  const kept = (await all(store)).find((e) => e.question === 'new question')!;
  assert.notEqual(kept.logId, oldCode, 'a new code after a deletion');
});

test('messages are deleted after 30 days', async () => {
  const store = fileStore();
  await withProfile(store);
  await store.keepExchange(ID, exchange(1000));
  await store.keepExchange(ID, exchange(5000));
  assert.equal(await store.deleteOldExchanges(1000 + KEEP_MS - 1), 0);
  assert.equal(await store.deleteOldExchanges(1000 + KEEP_MS), 1);
  assert.deepEqual((await all(store)).map((e) => e.at), [5000]);
});

const item = (extra: Partial<Item> = {}): Item => ({
  who: 'secret-code', at: 1, language: Language.US, question: 'How much are diapers?', answer: 'They are 40 NIS.', tools: ['superPharmPrices'],
  toolsKnown: true, ms: 5000, outcome: 'answered', errors: [], ...extra,
});

test('report: code finds errors, slow, long, wrong-language answers and false promises', () => {
  const kinds = (extra: Partial<Item>) => codeFindings([item(extra)]).map((f) => f.kind);
  assert.deepEqual(kinds({}), []);
  assert.deepEqual(kinds({ ms: 31_000 }), ['slow']);
  assert.deepEqual(kinds({ ms: undefined }), []);
  assert.deepEqual(kinds({ answer: 'the price is fine '.repeat(100) }), ['too_long']);
  assert.deepEqual(kinds({ answer: `Short.\n\nℹ️ ${'notice '.repeat(300)}` }), []);
  assert.deepEqual(kinds({ answer: "Voici le prix des couches pour vous dans les magasins de la ville." }), ['wrong_language']);
  assert.deepEqual(kinds({ answer: 'I can notify you when it changes.' }), ['false_promise']);
  assert.deepEqual(kinds({ outcome: 'error', errors: ['x: down', 'x: down'] }), ['error', 'error']);
});

test('report: one person stays together, and the AI never sees the user code', () => {
  const people = ['a', 'b', 'a', 'c', 'a'].map((who) => item({ who }));
  assert.deepEqual(batches(people, 4), [[0, 2, 4, 1], [3]]);
  assert.deepEqual(batches(Array.from({ length: 5 }, () => item()), 2), [[0, 1], [2, 3], [4]]);
  const input = reviewInput([item({ question: 'my id 123456782' })], [0]);
  assert.doesNotMatch(input, /secret-code|123456782/);
});

test('report: findings about unknown messages or kinds are dropped, counts come from code', () => {
  const raw = { findings: [
    { id: 3, kind: 'wrong_answer', problem: 'No link | given', example: 'call 050-1234567 https://x.co' },
    { id: 3, kind: 'wrong_answer', problem: 'twice', example: '' },
    { id: 9, kind: 'wrong_answer', problem: 'not sent', example: '' },
    { id: 4, kind: 'invented', problem: 'x', example: '' },
  ] };
  assert.deepEqual(cleanFindings(raw, [3, 4]), [{ item: 3, kind: 'wrong_answer', problem: 'No link given', example: 'call number link' }]);

  const f = (n: number, problem: string): Finding => ({ item: n, kind: 'wrong_answer', problem, example: '' });
  const problems = countProblems({ problems: [{ title: 'Links', findings: [0, 1, 1, 99] }, { title: 'Again', findings: [0] }] }, [f(1, 'p'), f(1, 'p'), f(2, 'left'), f(3, 'left')]);
  assert.deepEqual(problems.map((p) => [p.title, p.count]), [['left', 2], ['Links', 1]]);
});

test('report: the text has fixes, problems, numbers and the previous period, and says what was not reviewed', () => {
  const items = [item(), item({ ms: 40_000, tools: [] })];
  const findings = codeFindings(items);
  const text = reportText({
    source: 'test', items, before: [item({ ms: 10_000 })], findings, problems: countProblems({}, findings),
    fixes: [{ title: 'Add the link.', why: 'Prices come without it.' }], notReviewed: 1, warnings: [],
  });
  assert.match(text, /1\. \*\*Add the link\.\*\*/);
  assert.match(text, /\| 1 \| Took more than 30 s \| Slow answer \|/);
  assert.match(text, /Messages: 2 \(before: 1\)/);
  assert.match(text, /Average time: 22\.5 s \(before: 10\.0 s\)/);
  assert.match(text, /\| superPharmPrices \| 1 \| 0 \|/);
  assert.match(text, /could not review 1 of 2/);
  assert.doesNotMatch(text, /secret-code|diapers/);
});
