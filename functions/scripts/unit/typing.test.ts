/** Unit tests for the three dots (no network). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keepTyping } from '../../src/chat/typing';

const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

test('the dots show at once, are renewed, and stop', async () => {
  let shown = 0;
  const stop = keepTyping(async () => void shown++, 20);
  assert.equal(shown, 1);
  await wait(130);
  assert.ok(shown >= 3, `renewed (${shown})`);
  await stop();
  const atStop = shown;
  await wait(80);
  assert.equal(shown, atStop, 'never after the answer');
});

test('stopping waits for a request on its way, and slow requests do not pile up', async () => {
  let started = 0;
  let finished = 0;
  const stop = keepTyping(async () => {
    started++;
    await wait(100);
    finished++;
  }, 10);
  await wait(50);
  await stop();
  assert.deepEqual([started, finished], [1, 1]);
});

test('an error from WhatsApp is not thrown and is not repeated', async () => {
  let tries = 0;
  const stop = keepTyping(async () => {
    tries++;
    throw new Error('refused');
  }, 10);
  await wait(60);
  await stop();
  assert.equal(tries, 1);
});
