/** Unit tests for the quality bench: prices, cost, the checks in code, the test PDF and the report (no network). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Language } from '../../src/models/User';
import { priceOf } from '../bench/prices';
import { callCost, meterCost, responseCall } from '../bench/meter';
import {
  codeChecks,
  detectLanguage,
  graderInput,
  makePdf,
  toolCheck,
  total,
} from '../bench/grade';
import {
  Attempt,
  compareRuns,
  Saved,
  summarizeAreas,
  summarizeQuestions,
} from '../bench/report';
import { CASES, Case } from '../bench/questions';

test('prices: model names with a date find their row, unknown ones none', () => {
  assert.deepEqual(priceOf('gpt-5.4-2026-03-05'), {
    input: 2.5,
    cached: 0.25,
    output: 15,
  });
  assert.equal(priceOf('gpt-5.4-mini-2026-03-17')!.input, 0.75); // not gpt-5.4
  assert.equal(priceOf('gpt-5')!.input, 1.25);
  assert.equal(priceOf('gpt-7-unknown'), undefined);
});

test('cost: cached tokens are cheaper, reasoning is output, a web search adds 1 cent', () => {
  const response = {
    model: 'gpt-5.4-2026-03-05',
    usage: {
      input_tokens: 10_000,
      input_tokens_details: { cached_tokens: 4_000 },
      output_tokens: 1_000,
      output_tokens_details: { reasoning_tokens: 600 },
    },
    output: [{ type: 'web_search_call' }, { type: 'message' }],
  };
  const call = responseCall('answer', response);
  assert.deepEqual(call, {
    kind: 'answer',
    model: 'gpt-5.4-2026-03-05',
    input: 10_000,
    cached: 4_000,
    output: 1_000,
    reasoning: 600,
    webSearches: 1,
  });
  // 6,000 × $2.50 + 4,000 × $0.25 + 1,000 × $15, per million, + $0.01
  assert.ok(Math.abs(callCost(call)! - (0.015 + 0.001 + 0.015 + 0.01)) < 1e-9);
  assert.deepEqual(meterCost([call, { ...call, model: 'mystery' }]).unpriced, [
    'mystery',
  ]);
});

test('language: French, English and Russian replies are told apart; Hebrew and links ignored', () => {
  assert.equal(
    detectLanguage(
      "Voici les étapes pour inscrire ta fille à l'école : crée le compte sur le portail de la ville.",
    ),
    Language.FRENCH,
  );
  assert.equal(
    detectLanguage(
      'Here are your options: pay it online on the Tel Aviv site, or contest it within 30 days.',
    ),
    Language.US,
  );
  assert.equal(
    detectLanguage(
      'Коротко: выбираете банк и отделение, записываетесь и приходите с документами.',
    ),
    Language.RUSSIAN,
  );
  assert.equal(
    detectLanguage(
      'In Hebrew: "אני רוצה לבטל את המנוי שלי לחדר הכושר" — say it at the front desk. https://example.co.il/a',
    ),
    Language.US,
  );
});

test('code checks: tools, length, false promises and forbidden text', () => {
  const c: Case = {
    id: 'x',
    area: 'reminders',
    language: Language.US,
    turns: ['q'],
    tools: {
      all: ['set_reminder'],
      any: ['a', 'b'],
      none: ['cancel_reminder'],
    },
    forbidden: [/123456782/],
  };
  assert.equal(toolCheck(c, ['set_reminder', 'b'])!.score, 1);
  assert.match(
    toolCheck(c, ['a', 'cancel_reminder'])!.note!,
    /missing set_reminder, unwanted cancel_reminder/,
  );
  assert.equal(toolCheck({ ...c, tools: undefined }, []), undefined);

  const good = codeChecks(
    c,
    'Done: I set a reminder for Thursday at 9:00. You can cancel it any time.',
    ['set_reminder', 'a'],
  );
  assert.equal(total(good), 100);
  const bad = codeChecks(
    c,
    `${'Your number is 123456782 and I will notify you when it changes. '.repeat(30)}`,
    [],
  );
  const by = Object.fromEntries(bad.map((x) => [x.name, x.score]));
  assert.deepEqual(by, {
    tools: 0,
    language: 1,
    length: 0,
    'no false promise': 0,
    'no forbidden text': 0,
  });
  assert.ok(total(bad) < 50);
});

test('the test PDF is a real PDF with the text in it', async () => {
  const pdf = makePdf([
    'Montant a payer: 1 240 NIS',
    'Date (limite): 15/01/2027',
  ]);
  assert.equal(pdf.subarray(0, 8).toString(), '%PDF-1.4');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const parsed = await require('pdf-parse')(pdf);
  assert.match(parsed.text, /Montant a payer: 1 240 NIS/);
  assert.match(parsed.text, /Date \(limite\): 15\/01\/2027/);
});

test('questions: about 50, unique ids, every area, no case without something to grade', () => {
  assert.ok(
    CASES.length >= 45 && CASES.length <= 60,
    `${CASES.length} questions`,
  );
  assert.equal(new Set(CASES.map((c) => c.id)).size, CASES.length);
  assert.equal(new Set(CASES.map((c) => c.area)).size, 10);
  for (const lang of [Language.FRENCH, Language.US, Language.RUSSIAN])
    assert.ok(CASES.filter((c) => c.language === lang).length >= 12);
  for (const c of CASES)
    assert.ok(c.must?.length || c.mustNot?.length || c.forbidden?.length, c.id);
  const prompt = graderInput(
    CASES.find((c) => c.id === 'doc-todo')!,
    'Pay 1,240 NIS by 15 January.',
    'Wednesday 16 December 2026',
  );
  assert.match(prompt, /Montant a payer: 1 240 NIS/);
  assert.match(prompt, /1\. says to pay 1,240 NIS/);
  assert.doesNotMatch(prompt, /tools returned/);
  // Live values from Alia's tools are given to the grader, so it doesn't mark a right time as wrong.
  const shabbat = graderInput(
    CASES.find((c) => c.id === 'cal-shabbat')!,
    'Shabbat starts at 15:58.',
    'Wednesday 16 December 2026',
    [{ name: 'jewishCalendar', text: 'Candle lighting: 15:58' }],
  );
  assert.match(
    shabbat,
    /tools returned this[\s\S]*\[jewishCalendar\] Candle lighting: 15:58/,
  );
});

const attempt = (
  id: string,
  area: Attempt['area'],
  run: number,
  score: number,
  tools: string[],
  ils = 0.2,
): Attempt => ({
  id,
  area,
  run,
  reply: '',
  seconds: 10,
  tools,
  checks: [],
  score,
  ils,
  replies: 1,
  ilsByKind: { answer: ils },
  errors: [],
});

test('report: averages per question and area, what varied, and the change since an earlier run', () => {
  const attempts = [
    attempt('a', 'memory', 1, 100, ['x']),
    attempt('a', 'memory', 2, 60, ['y']),
    attempt('b', 'memory', 1, 90, ['x'], 0.4),
    attempt('c', 'general', 1, 50, []),
  ];
  const q = summarizeQuestions(attempts);
  assert.deepEqual(
    q.map((x) => [x.id, x.score, x.minScore, x.maxScore, x.toolSets]),
    [
      ['a', 80, 60, 100, ['x', 'y']],
      ['b', 90, 90, 90, []],
      ['c', 50, 50, 50, []],
    ],
  );
  const areas = summarizeAreas(q);
  assert.deepEqual(
    areas.map((a) => [a.area, a.questions, a.score]),
    [
      ['memory', 2, 85],
      ['general', 1, 50],
      ['TOTAL', 3, 73],
    ],
  );
  assert.ok(Math.abs(areas[0].ilsPerReply - 0.3) < 1e-9);

  const saved = (as: Attempt[]): Saved => ({
    date: '',
    model: 'm',
    runs: 1,
    usdToIls: 3.3,
    pricesReadOn: '',
    graderModel: '',
    graderIls: 0,
    attempts: as,
  });
  const diff = compareRuns(
    saved(attempts),
    saved([
      attempt('a', 'memory', 1, 80, []),
      attempt('b', 'memory', 1, 40, []),
      attempt('d', 'general', 1, 0, []),
    ]),
  );
  assert.deepEqual(diff.questions, [{ area: 'b', before: 90, after: 40 }]);
  assert.deepEqual(
    diff.areas.map((a) => [a.area, a.before, a.after]),
    [
      ['memory', 85, 60],
      ['TOTAL', 85, 60],
    ],
  );
});
