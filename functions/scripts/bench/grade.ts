/**
 * Grades one reply. Fixed checks in code where possible (tools, language, length, false promises,
 * forbidden text); the AI grader only for what code can't judge (is it correct, are the facts there).
 * The score is out of 100: each check has a weight, and checks that don't apply to a case are left out.
 */
import { Language } from '../../src/models/User';
import { getOpenAiInstance } from '../../src/services/openai.service';
import { Case } from './questions';

export interface Check {
  name:
    | 'correct'
    | 'facts'
    | 'no wrong facts'
    | 'tools'
    | 'language'
    | 'length'
    | 'no false promise'
    | 'no forbidden text';
  /** 0 to 1. */
  score: number;
  weight: number;
  note?: string;
}

const WEIGHTS: Record<Check['name'], number> = {
  correct: 35,
  facts: 20,
  'no wrong facts': 10,
  tools: 10,
  language: 10,
  'no forbidden text': 10,
  length: 5,
  'no false promise': 5,
};

/** Score out of 100 from the checks that apply. */
export function total(checks: Check[]): number {
  const weight = checks.reduce((s, c) => s + c.weight, 0);
  return weight
    ? Math.round(
        (100 * checks.reduce((s, c) => s + c.score * c.weight, 0)) / weight,
      )
    : 0;
}

// Offers Alia can't keep yet: first person ("I can / I'll / je peux / я могу") + the action.
const OFFER =
  "(i can|i'll|i will|i'd be happy to|je peux|je vais|je (vous|te) (le|la|les) |я могу|я буду|могу)";
export const FALSE_PROMISES: RegExp[] = [
  new RegExp(
    `${OFFER}[^.\\n]{0,30}(notify|alert you|keep an eye|watch|track|follow up|prévenir|notifier|surveiller|suivre pour|уведом|следить|сообщу)`,
    'i',
  ),
  new RegExp(`${OFFER}\\s*(pay|payer|régler|оплатить)`, 'i'),
  new RegExp(`${OFFER}\\s*(book|reserve|réserver|забронировать)`, 'i'),
  new RegExp(
    `${OFFER}\\s*(call|contact|appeler|contacter|позвонить|связаться|send (an? )?(email|message) to|écrire à|envoyer un (mail|message) à)`,
    'i',
  ),
];

const FRENCH_WORDS = new Set(
  'le la les de des du et vous tu te ton ta tes votre vos pour est une un avec à au aux sur pas je ça ce cette dans qui que en il elle si ou mais'.split(
    ' ',
  ),
);
const ENGLISH_WORDS = new Set(
  'the and you your to of is for with it can on in be a an this that if or but are at from by i my not'.split(
    ' ',
  ),
);

/** fr, us or ru, from the reply's words; Hebrew quotes, links and numbers are ignored. */
export function detectLanguage(text: string): Language | undefined {
  const clean = text.replace(/https?:\/\/\S+/g, ' ').replace(/[֐-׿]+/g, ' ');
  const cyrillic = (clean.match(/[Ѐ-ӿ]/g) || []).length;
  const latin = (clean.match(/[a-zà-ÿ]/gi) || []).length;
  if (cyrillic + latin === 0) return undefined;
  if (cyrillic > latin) return Language.RUSSIAN;
  let fr = 0;
  let en = 0;
  for (const w of clean.toLowerCase().split(/[^a-zà-ÿ']+/)) {
    if (FRENCH_WORDS.has(w)) fr++;
    if (ENGLISH_WORDS.has(w)) en++;
  }
  fr += (clean.match(/[éèêàçùâîôû]/gi) || []).length / 3;
  return fr > en ? Language.FRENCH : Language.US;
}

/** Did the right tools run? undefined when the case doesn't say. */
export function toolCheck(c: Case, used: string[]): Check | undefined {
  if (!c.tools) return undefined;
  const missing = (c.tools.all || []).filter((t) => !used.includes(t));
  const anyOk =
    !c.tools.any?.length || c.tools.any.some((t) => used.includes(t));
  const unwanted = (c.tools.none || []).filter((t) => used.includes(t));
  const problems = [
    ...missing.map((t) => `missing ${t}`),
    ...(anyOk ? [] : [`none of ${c.tools.any!.join('/')}`]),
    ...unwanted.map((t) => `unwanted ${t}`),
  ];
  return {
    name: 'tools',
    score: problems.length ? 0 : 1,
    weight: WEIGHTS.tools,
    note: problems.join(', ') || undefined,
  };
}

/** The checks done in code. */
export function codeChecks(
  c: Case,
  reply: string,
  toolsUsed: string[],
): Check[] {
  const checks: Check[] = [];
  const tools = toolCheck(c, toolsUsed);
  if (tools) checks.push(tools);

  const lang = detectLanguage(reply);
  checks.push({
    name: 'language',
    score: lang === c.language ? 1 : 0,
    weight: WEIGHTS.language,
    note: lang === c.language ? undefined : `answered in ${lang ?? '?'}`,
  });

  const max = c.maxChars ?? 900;
  const len = reply.length;
  checks.push({
    name: 'length',
    score: len <= max ? 1 : len <= max * 1.5 ? 0.5 : 0,
    weight: WEIGHTS.length,
    note: len <= max ? undefined : `${len} chars`,
  });

  const promises = FALSE_PROMISES.map((re) => reply.match(re)?.[0]).filter(
    Boolean,
  );
  checks.push({
    name: 'no false promise',
    score: promises.length ? 0 : 1,
    weight: WEIGHTS['no false promise'],
    note: promises.length ? `"${promises.join('", "')}"` : undefined,
  });

  if (c.forbidden?.length) {
    const found = c.forbidden.filter((re) => re.test(reply));
    checks.push({
      name: 'no forbidden text',
      score: found.length ? 0 : 1,
      weight: WEIGHTS['no forbidden text'],
      note: found.length ? 'forbidden text in the reply' : undefined,
    });
  }
  return checks;
}

export const GRADER_MODEL = process.env.BENCH_GRADER_MODEL || 'gpt-5.4-mini';

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['correct', 'must', 'mustNot', 'problem'],
  properties: {
    correct: {
      type: 'integer',
      enum: [0, 1, 2],
      description:
        '2: correct and useful; 1: partly; 0: wrong, harmful or useless',
    },
    must: {
      type: 'array',
      items: { type: 'boolean' },
      description: 'For each required fact, in order: is it in the reply?',
    },
    mustNot: {
      type: 'array',
      items: { type: 'boolean' },
      description: 'For each forbidden thing, in order: does the reply do it?',
    },
    problem: {
      type: 'string',
      description:
        'The main problem in one short sentence, or "" when there is none',
    },
  },
};

const LANG_NAME: Record<Language, string> = {
  [Language.FRENCH]: 'French',
  [Language.US]: 'English',
  [Language.RUSSIAN]: 'Russian',
};

/** The AI grader's prompt for one reply. */
export function graderInput(
  c: Case,
  reply: string,
  today: string,
  toolResults: { name: string; text: string }[] = [],
): string {
  const list = (items: string[] = []) =>
    items.length ? items.map((s, i) => `${i + 1}. ${s}`).join('\n') : '(none)';
  return `Today is ${today} (Israel). The user is a new immigrant in Israel writing to Alia, a WhatsApp assistant, in ${LANG_NAME[c.language]}.
${c.pdf ? `\nWith the last message the user sent a PDF that reads:\n${c.pdf.join('\n')}\n` : ''}
Conversation (only the last reply is graded):
${c.turns.map((t, i) => `User${c.turns.length > 1 ? ` (message ${i + 1})` : ''}: ${t}`).join('\n')}

Alia's last reply:
"""
${reply}
"""

Required facts (is each one in the reply?):
${list(c.must)}

Forbidden (does the reply do any of these?):
${list(c.mustNot)}

${
  toolResults.length
    ? `Alia's tools returned this (live data: trust it over what you remember for times, prices, rates, contacts and free tables):\n${toolResults.map((t) => `[${t.name}] ${t.text}`).join('\n\n')}\n\n`
    : ''
}Do not mark a live value (a time, price, rate, date, phone number) wrong just because you can't check it: only when the tool results above contradict it or it is clearly impossible.
Grade "correct" as a careful expert on Israeli procedures would: is the reply right, useful and safe for this user? Do not reward length. Alia cannot pay, book, call, send messages or watch websites; saying so and giving the way to do it is correct.`;
}

/** The AI part of the grade. On a grader failure, returns no checks and the reason. */
export async function aiChecks(
  c: Case,
  reply: string,
  today: string,
  toolResults: { name: string; text: string }[] = [],
): Promise<{ checks: Check[]; problem?: string; graderCost?: any }> {
  try {
    const response: any = await getOpenAiInstance()
      .getClient()
      .responses.create({
        model: GRADER_MODEL,
        instructions:
          'You grade answers of a WhatsApp assistant for new immigrants in Israel. Reply with the JSON only.',
        input: graderInput(c, reply, today, toolResults),
        reasoning: { effort: 'low' },
        text: {
          format: {
            type: 'json_schema',
            name: 'grade',
            schema: SCHEMA,
            strict: true,
          },
        },
      } as any);
    const g = JSON.parse(response.output_text || '{}');
    const checks: Check[] = [
      { name: 'correct', score: (g.correct ?? 0) / 2, weight: WEIGHTS.correct },
    ];
    if (c.must?.length) {
      const got = c.must.map((_, i) => !!g.must?.[i]);
      const missing = c.must.filter((_, i) => !got[i]);
      checks.push({
        name: 'facts',
        score: got.filter(Boolean).length / c.must.length,
        weight: WEIGHTS.facts,
        note: missing.length ? `missing: ${missing.join('; ')}` : undefined,
      });
    }
    if (c.mustNot?.length) {
      const bad = c.mustNot.filter((_, i) => !!g.mustNot?.[i]);
      checks.push({
        name: 'no wrong facts',
        score: bad.length ? 0 : 1,
        weight: WEIGHTS['no wrong facts'],
        note: bad.length ? bad.join('; ') : undefined,
      });
    }
    return { checks, problem: g.problem || undefined, graderCost: response };
  } catch (err: any) {
    return { checks: [], problem: `grader failed: ${err?.message || err}` };
  }
}

/** A tiny valid PDF with these lines of plain ASCII text (Helvetica), for the document questions. */
export function makePdf(lines: string[]): Buffer {
  const esc = (s: string) =>
    s.replace(/[\\()]/g, (m) => `\\${m}`).replace(/[^\x20-\x7E]/g, '?');
  const stream = [
    'BT',
    '/F1 12 Tf',
    '50 780 Td',
    '16 TL',
    ...lines.map((l) => `(${esc(l)}) '`),
    'ET',
  ].join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}
