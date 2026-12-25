/**
 * Counts what one answer costs: every OpenAI call made while answering (each step of the tool loop,
 * the memory update, a voice transcription) and every tool Alia runs. It wraps the shared OpenAI client
 * methods of every OpenAI client (the bot makes a new client for each use) for the bench only, so no
 * production code changes. Each question runs inside its own `metered()`,
 * so questions answered at the same time are counted apart.
 */
import { AsyncLocalStorage } from 'async_hooks';
import { Responses } from 'openai/resources/responses/responses';
import { Transcriptions } from 'openai/resources/audio/transcriptions';
import { McpServer } from '../../src/mcp';
import { priceOf, WEB_SEARCH_PER_CALL } from './prices';

export type CallKind = 'answer' | 'memory' | 'transcription';

export interface Call {
  kind: CallKind;
  model: string;
  /** Input tokens, cached ones included. */
  input: number;
  cached: number;
  /** Output tokens, reasoning included. */
  output: number;
  reasoning: number;
  webSearches: number;
}

export interface Meter {
  calls: Call[];
  /** Tools Alia ran, in order; web searches show as "web_search". */
  tools: string[];
  /** What each of Alia's own tools returned (cut to 1,500 characters), for the grader to check live values. */
  toolResults: { name: string; text: string }[];
  /** Errors logged while answering (a failed tool, a failed memory update…). */
  errors: string[];
}

const current = new AsyncLocalStorage<Meter>();

/** Runs `fn` and returns what it cost. */
export async function metered<T>(
  fn: () => Promise<T>,
): Promise<{ result: T; meter: Meter }> {
  const meter: Meter = { calls: [], tools: [], toolResults: [], errors: [] };
  const result = await current.run(meter, fn);
  return { result, meter };
}

/** One call's cost in US dollars; undefined when the model has no price in prices.ts. */
export function callCost(call: Call): number | undefined {
  const price = priceOf(call.model);
  if (!price) return undefined;
  const fresh = Math.max(0, call.input - call.cached);
  return (
    (fresh * price.input +
      call.cached * price.cached +
      call.output * price.output) /
      1e6 +
    call.webSearches * WEB_SEARCH_PER_CALL
  );
}

/** Total of the calls in US dollars, and the models that have no price (their calls count as 0). */
export function meterCost(calls: Call[]): { usd: number; unpriced: string[] } {
  let usd = 0;
  const unpriced = new Set<string>();
  for (const c of calls) {
    const cost = callCost(c);
    if (cost === undefined) unpriced.add(c.model);
    else usd += cost;
  }
  return { usd, unpriced: [...unpriced] };
}

/** A Responses API reply → one Call. */
export function responseCall(kind: CallKind, response: any): Call {
  const u = response?.usage || {};
  return {
    kind,
    model: String(response?.model || '?'),
    input: u.input_tokens || 0,
    cached: u.input_tokens_details?.cached_tokens || 0,
    output: u.output_tokens || 0,
    reasoning: u.output_tokens_details?.reasoning_tokens || 0,
    webSearches: (response?.output || []).filter(
      (o: any) => o?.type === 'web_search_call',
    ).length,
  };
}

let installed = false;

/**
 * Starts counting. Call once, before any question. Also routes console output: lines logged while a
 * question is answered are dropped (the [mcp] tool lines), and errors are kept on that question.
 */
export function installMeter(): void {
  if (installed) return;
  installed = true;
  const responses: any = Responses.prototype;
  const create = responses.create;
  responses.create = async function (this: any, args: any, ...rest: any[]) {
    const response = await create.call(this, args, ...rest);
    const kind: CallKind =
      args?.text?.format?.name === 'memory_changes' ? 'memory' : 'answer';
    current.getStore()?.calls.push(responseCall(kind, response));
    if (kind === 'answer') {
      (response?.output || [])
        .filter((o: any) => o?.type === 'web_search_call')
        .forEach(() => current.getStore()?.tools.push('web_search'));
    }
    return response;
  };

  const transcriptions: any = Transcriptions.prototype;
  const transcribe = transcriptions.create;
  transcriptions.create = async function (
    this: any,
    args: any,
    ...rest: any[]
  ) {
    const result = await transcribe.call(this, args, ...rest);
    const u = result?.usage || {};
    current.getStore()?.calls.push({
      kind: 'transcription',
      model: String(args?.model || '?'),
      input: u.input_tokens || 0,
      cached: 0,
      output: u.output_tokens || 0,
      reasoning: 0,
      webSearches: 0,
    });
    return result;
  };

  const callTool = McpServer.prototype.callTool;
  McpServer.prototype.callTool = async function (name: string, args: any) {
    const meter = current.getStore();
    meter?.tools.push(name);
    const result = await callTool.call(this, name, args);
    const text = ((result?.content || []) as any[])
      .filter((c) => c?.type === 'text')
      .map((c) => c.text)
      .join('\n');
    meter?.toolResults.push({ name, text: text.slice(0, 1500) });
    return result;
  };

  const log = console.log.bind(console);
  const error = console.error.bind(console);
  console.log = (...args: any[]) => {
    if (!current.getStore()) log(...args);
  };
  console.error = (...args: any[]) => {
    const meter = current.getStore();
    if (meter)
      meter.errors.push(
        args
          .map((a) => (a instanceof Error ? a.message : String(a)))
          .join(' ')
          .slice(0, 300),
      );
    else error(...args);
  };
}
