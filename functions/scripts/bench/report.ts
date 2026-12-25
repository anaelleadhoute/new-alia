/**
 * Turns the graded runs into the report: score, time and cost per area, the worst and most expensive
 * questions, what changed between repeats, and the difference with an earlier saved run.
 * Pure functions (no network), so they are unit-tested.
 */
import { Area } from './questions';
import { Check } from './grade';

/** One question answered once, graded. Saved as is in the results file. */
export interface Attempt {
  id: string;
  area: Area;
  run: number;
  reply: string;
  /** Seconds until the last reply was ready (the memory update after it not counted). */
  seconds: number;
  /** Tools used for the last reply. */
  tools: string[];
  checks: Check[];
  score: number;
  problem?: string;
  /** Cost of the whole conversation, in shekels, and the number of replies in it. */
  ils: number;
  replies: number;
  /** Shekels by kind of call: answer, memory, transcription, web search. */
  ilsByKind: Record<string, number>;
  errors: string[];
}

export interface Saved {
  date: string;
  model: string;
  runs: number;
  usdToIls: number;
  pricesReadOn: string;
  graderModel: string;
  graderIls: number;
  attempts: Attempt[];
}

export interface QuestionSummary {
  id: string;
  area: Area;
  score: number;
  minScore: number;
  maxScore: number;
  seconds: number;
  /** Average cost of one reply, in shekels. */
  ilsPerReply: number;
  /** Different sets of tools across repeats, when they differ. */
  toolSets: string[];
  notes: string[];
}

const avg = (xs: number[]) =>
  xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0;

export function summarizeQuestions(attempts: Attempt[]): QuestionSummary[] {
  const byId = new Map<string, Attempt[]>();
  for (const a of attempts) byId.set(a.id, [...(byId.get(a.id) || []), a]);
  return [...byId.values()].map((as) => {
    const scores = as.map((a) => a.score);
    const sets = [
      ...new Set(as.map((a) => [...new Set(a.tools)].sort().join(', ') || '-')),
    ];
    const notes = [
      ...new Set(
        as.flatMap((a) => [
          ...a.checks
            .filter((c) => c.score < 1 && c.note)
            .map((c) => `${c.name}: ${c.note}`),
          ...a.checks.filter((c) => c.score < 1 && !c.note).map((c) => c.name),
          ...(a.problem ? [a.problem] : []),
        ]),
      ),
    ];
    return {
      id: as[0].id,
      area: as[0].area,
      score: Math.round(avg(scores)),
      minScore: Math.min(...scores),
      maxScore: Math.max(...scores),
      seconds: avg(as.map((a) => a.seconds)),
      ilsPerReply: avg(as.map((a) => a.ils / Math.max(1, a.replies))),
      toolSets: sets.length > 1 ? sets : [],
      notes,
    };
  });
}

export interface AreaSummary {
  area: string;
  questions: number;
  score: number;
  seconds: number;
  ilsPerReply: number;
}

export function summarizeAreas(questions: QuestionSummary[]): AreaSummary[] {
  const areas = [...new Set(questions.map((q) => q.area))];
  const row = (area: string, qs: QuestionSummary[]): AreaSummary => ({
    area,
    questions: qs.length,
    score: Math.round(avg(qs.map((q) => q.score))),
    seconds: avg(qs.map((q) => q.seconds)),
    ilsPerReply: avg(qs.map((q) => q.ilsPerReply)),
  });
  return [
    ...areas.map((a) =>
      row(
        a,
        questions.filter((q) => q.area === a),
      ),
    ),
    row('TOTAL', questions),
  ];
}

export interface Difference {
  area: string;
  before: number;
  after: number;
}

/** Areas and questions whose score moved by at least `threshold` points since an earlier run. */
export function compareRuns(
  before: Saved,
  after: Saved,
  threshold = 15,
): { areas: Difference[]; questions: Difference[] } {
  const qb = new Map(
    summarizeQuestions(before.attempts).map((q) => [q.id, q.score]),
  );
  const qa = summarizeQuestions(after.attempts);
  const shared = qa.filter((q) => qb.has(q.id));
  const ab = new Map(
    summarizeAreas(
      summarizeQuestions(before.attempts).filter((q) =>
        shared.some((s) => s.id === q.id),
      ),
    ).map((a) => [a.area, a.score]),
  );
  return {
    areas: summarizeAreas(shared).map((a) => ({
      area: a.area,
      before: ab.get(a.area) ?? NaN,
      after: a.score,
    })),
    questions: shared
      .map((q) => ({ area: q.id, before: qb.get(q.id)!, after: q.score }))
      .filter((d) => Math.abs(d.after - d.before) >= threshold)
      .sort((x, y) => x.after - x.before - (y.after - y.before)),
  };
}

export const ils = (n: number) => `₪${n.toFixed(n < 0.1 ? 3 : 2)}`;
