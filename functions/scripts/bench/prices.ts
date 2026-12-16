/**
 * OpenAI prices, in one place so they are easy to update. US dollars per 1 million tokens, standard tier,
 * short context, from https://developers.openai.com/api/docs/pricing (read on PRICES_READ_ON).
 * gpt-5 and gpt-5-mini are shut down by OpenAI but kept here to price old saved runs.
 */
export const PRICES_READ_ON = '2026-12-16';

export interface TokenPrice {
  input: number;
  cached: number;
  output: number;
}

export const MODEL_PRICES: Record<string, TokenPrice> = {
  'gpt-5': { input: 1.25, cached: 0.125, output: 10 },
  'gpt-5-mini': { input: 0.25, cached: 0.025, output: 2 },
  'gpt-5.1': { input: 1.25, cached: 0.125, output: 10 },
  'gpt-5.2': { input: 1.75, cached: 0.175, output: 14 },
  'gpt-5.4': { input: 2.5, cached: 0.25, output: 15 },
  'gpt-5.4-mini': { input: 0.75, cached: 0.075, output: 4.5 },
  'gpt-5.4-nano': { input: 0.2, cached: 0.02, output: 1.25 },
  'gpt-5.5': { input: 5, cached: 0.5, output: 30 },
  'gpt-5.6-luna': { input: 0.2, cached: 0.02, output: 1.2 },
  'gpt-5.6-terra': { input: 2, cached: 0.2, output: 12 },
  'gpt-5.6-sol': { input: 5, cached: 0.5, output: 30 },
  'gpt-6.1-terra': { input: 1, cached: 0.05, output: 5 },
  'gpt-6.2-sol': { input: 2, cached: 0.1, output: 10 },
  'gpt-6.3-astra': { input: 8, cached: 0.4, output: 40 },
  // Voice notes: the input is audio tokens, the output is the text heard.
  'gpt-4o-mini-transcribe': { input: 3, cached: 3, output: 5 },
};

/** The built-in web search: per call, on top of its tokens (billed at the model's rates, already in the usage). */
export const WEB_SEARCH_PER_CALL = 10 / 1000;

/** Used when the Bank of Israel rate can't be fetched (rate of 8 Dec 2026). */
export const FALLBACK_USD_TO_ILS = 3.269;

/** The price row for a model name as OpenAI reports it ("gpt-5.4-2026-03-05" → gpt-5.4). */
export function priceOf(model: string): TokenPrice | undefined {
  const name = Object.keys(MODEL_PRICES)
    .filter((k) => model === k || model.startsWith(`${k}-20`))
    .sort((a, b) => b.length - a.length)[0];
  return name ? MODEL_PRICES[name] : undefined;
}
