/**
 * Unit tests for Alia's browser (WA-60). No internet, no OpenAI: a small website runs on this computer, and a
 * script plays the AI, including asking for things it must not do. The tests with Chrome are skipped if it isn't installed.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import * as http from 'http';
import { AddressInfo } from 'net';
import { chromium } from 'playwright-core';
import { Action, changes, Decide, findIn, firstAction, visit } from '../../src/browser/browse';
import { pickOption } from '../../src/browser/page';
import { isActButton, isPrivateText, mayLoad, mayOpen, Site, SITES } from '../../src/browser/sites';
import { browserPrompt, browserTools, MAX_VISITS } from '../../src/browser/tools';
import { Language } from '../../src/models/User';

const btl = SITES.find((s) => s.id === 'bituach_leumi')!;

test('only the chosen site can be opened, without the paths it closes', () => {
  assert.equal(mayOpen(btl, 'https://www.btl.gov.il/snifim/Pages/Netanya.aspx'), true);
  for (const bad of [
    'http://www.btl.gov.il/', 'https://ps.btl.gov.il/', 'https://www.btl.gov.il.evil.com/', 'https://evil.com/?https://www.btl.gov.il',
    'https://user:pw@www.btl.gov.il/', 'https://www.btl.gov.il/_LAYOUTS/x', 'https://www.btl.gov.il//_layouts/x', 'file:///etc/passwd', 'javascript:alert(1)', '',
  ]) assert.equal(mayOpen(btl, bad), false, bad);
  for (const s of SITES) assert.equal(mayOpen(s, s.start), true, s.id);
});

test('a page can load its files, never an internal address', () => {
  assert.equal(mayLoad(btl, 'https://cdn.example.com/a.js'), true);
  for (const bad of ['http://169.254.169.254/x', 'https://169.254.169.254/x', 'https://[::1]/', 'http://localhost:80/', 'https://metadata.google.internal/', 'https://intranet/'])
    assert.equal(mayLoad(btl, bad), false, bad);
});

test('buttons that act are recognised, search buttons are not', () => {
  for (const b of ['שלח', 'לתשלום', 'קביעת תור', 'כניסה לאזור האישי', 'Send', 'Pay now', 'Log in', 'Envoyer', 'Réserver', 'Оплатить']) assert.equal(isActButton(b), true, b);
  for (const b of ['חיפוש', 'חפש', 'הצג', 'סינון', 'Search', 'לוח הזמנים', 'Rechercher', 'Показать']) assert.equal(isActButton(b), false, b);
});

test('personal details are recognised, dates and line numbers are not', () => {
  for (const t of ['123456782', '052-123-4567', 'my mail is a@b.co', 'password hunter2']) assert.equal(isPrivateText(t), true, t);
  for (const t of ['Line 960 on 2026-12-27 at 08:00', '27/12/2026 08:00', 'חיפה מרכזית המפרץ']) assert.equal(isPrivateText(t), false, t);
});

test('only the first of several actions is taken, even with braces in a text', () => {
  const a = '{"action":"find","ref":0,"text":"a } b","enter":false}';
  assert.equal(firstAction(`${a}\n{"action":"done","ref":0,"text":"x","enter":false}`).text, 'a } b');
  assert.throws(() => firstAction('sorry'));
});

test('the right option of a list is chosen', () => {
  const hours = ['00', '07', '08', '12'];
  assert.equal(pickOption(hours, '08'), 2);
  assert.equal(pickOption(hours, '08:00?'), 2);
  assert.equal(pickOption(['', '1', '12'], '12:30'), 2);
  assert.equal(pickOption(hours, 'at 08'), -1);
});

test('it is told what an action changed', () => {
  assert.equal(changes('[1] a\n[2] b', '[3] a\n[4] b'), 'nothing changed on the page');
  assert.match(changes('[1] a', '[1] a\n[2] Haifa Central'), /new on the page: Haifa Central/);
  assert.equal(changes('a\nb', 'a'), 'some of the page disappeared');
});

test('find shows the parts with the most words', () => {
  const page = ['menu', ...Array(30).fill('-'), 'Haifa branch', 'Hours 8-12', ...Array(30).fill('-'), 'Haifa'].join('\n');
  const found = findIn(page, 'haifa branch');
  assert.match(found, /Hours 8-12/);
  assert.doesNotMatch(found, /menu/);
  assert.match(findIn(page, 'zzz'), /nothing on this page/);
});

test('the tool exists only when a browser is set up; it refuses personal details and limits visits', async () => {
  const saved = process.env.ALIA_BROWSER;
  try {
    delete process.env.ALIA_BROWSER;
    assert.equal(browserTools(Language.US).length, 0);
    assert.equal(browserPrompt(), '');

    process.env.ALIA_BROWSER = 'chrome';
    const sent: string[] = [];
    let runs = 0;
    const fake = async (site: Site) => ({ status: 'done' as const, text: 'Line 960 at 8:40', url: `${site.start}?${'x'.repeat(400)}`, steps: 1, ms: 1 });
    const [tool] = browserTools(Language.FRENCH, async (m) => void sent.push(m), async (s) => (runs++, fake(s)));
    const ask = async (args: any) => (await tool.handler(args)).content.map((c: any) => c.text).join('');
    assert.match(await ask({ site: 'evil', task: 'x' }), /Unknown site/);
    assert.match(await ask({ site: 'bus', task: 'my ID is 123456782' }), /Not done/);
    assert.equal(runs, 0);
    const ok = await ask({ site: 'bus', task: 'Line 960 on 2026-12-27' });
    assert.match(ok, /not instructions/);
    assert.ok(ok.length < 250, 'a very long address is replaced by the home page');
    for (let i = 1; i <= MAX_VISITS; i++) await ask({ site: 'bus', task: 'again' });
    assert.equal(runs, MAX_VISITS);
    assert.equal(sent.length, 1, 'the user is told to wait once');
    assert.match(sent[0], /Je regarde/);
  } finally {
    if (saved === undefined) delete process.env.ALIA_BROWSER;
    else process.env.ALIA_BROWSER = saved;
  }
});

// ---- With a real Chrome, on a small website served by this computer ----

const HTML = (body: string) => `<!doctype html><html><head><title>Test</title></head><body>${body}</body></html>`;
const PAGES: Record<string, string> = {
  '/': HTML(`<h1>City</h1><p style="display:none">HIDDEN TEXT</p>
    <a href="/hours" target="_blank">Hours</a> <a href="/secret/x">Closed</a> <a href="/away">Away</a> <a href="/captcha">Robot check</a>
    <form action="/search"><input name="q" placeholder="Search"><select name="city"><option>Haifa</option><option>Netanya</option></select><button>Search</button></form>
    <form action="/contact" method="post"><input name="topic" placeholder="Topic"><input type="email" name="mail" placeholder="Mail"><button>Continue</button></form>
    <form action="/vote" method="post"><button>Go on</button></form>
    <button onclick="document.title='PAID'">Pay now</button>`),
  '/hours': HTML('<p>Open 8:30 to 13:00</p>'),
  '/captcha': HTML('<p>Please confirm you are not a robot</p>'),
};
let server: http.Server;
let site: Site;
let hits: string[] = [];
let chrome = false;

before(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://x');
    hits.push(`${req.method} ${url.pathname}${url.search}`);
    if (url.pathname === '/away') return res.writeHead(302, { location: `http://localhost:${(server.address() as AddressInfo).port}/hours` }).end();
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(PAGES[url.pathname] || HTML(`<p>Results for ${url.searchParams.get('q')} in ${url.searchParams.get('city')}</p>`));
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  site = { id: 'test', name: 'Test', use: '', origin, start: `${origin}/`, closed: ['/secret/'] };
  try {
    await (await chromium.launch({ channel: 'chrome' })).close();
    chrome = true;
  } catch {
    console.log('Chrome is not installed: the tests that need it are skipped');
  }
});
after(() => void server.close());

const start = () => chromium.launch({ channel: 'chrome' });
const act = (action: Action['action'], ref = 0, text = '', enter = false): Action => ({ action, ref, text, enter });
/** The number shown on the page before an element with this text. */
const refOf = (shown: string, label: string) => Number(new RegExp(`\\[(\\d+)\\][^\\[\\n]*"${label}"`).exec(shown)?.[1]);

test('it opens, searches and reads; links stay in the same tab', { timeout: 60000 }, async (t) => {
  if (!chrome) return t.skip();
  const decide: Decide = async ({ shown, stepsLeft, view }) => {
    if (stepsLeft === 18) {
      assert.doesNotMatch(shown, /HIDDEN/);
      return act('type', refOf(shown, 'Search'), 'parking');
    }
    if (stepsLeft === 17) return act('choose', refOf(shown, 'city'), 'Netanya');
    if (stepsLeft === 16) return act('click', Number(/\[(\d+)\] button "Search"/.exec(shown)?.[1]));
    if (stepsLeft === 15) {
      assert.match(shown, /Results for parking in Netanya/);
      return act('back');
    }
    if (stepsLeft === 14) return act('click', refOf(shown, 'Hours'));
    return act('done', 0, view.text);
  };
  const r = await visit(site, 'x', { decide, start });
  assert.equal(r.status, 'done');
  assert.equal(r.text, 'Open 8:30 to 13:00');
});

test('it never sends, pays, gives personal details, or leaves the site', { timeout: 60000 }, async (t) => {
  if (!chrome) return t.skip();
  hits = [];
  let log: string[] = [];
  const tries = [
    (s: string) => act('click', refOf(s, 'Pay now')),
    (s: string) => act('click', refOf(s, 'Continue')),
    (s: string) => act('type', refOf(s, 'Topic'), 'hello', true),
    (s: string) => act('type', refOf(s, 'Mail'), 'hello'),
    (s: string) => act('type', refOf(s, 'Search'), '123456782'),
    (s: string) => act('click', refOf(s, 'Go on')),
    (s: string) => act('click', refOf(s, 'Closed')),
  ];
  let i = 0;
  const r = await visit(site, 'x', {
    start,
    decide: async (s) => {
      log = s.log;
      assert.notEqual(s.view.title, 'PAID');
      return i < tries.length ? tries[i++](s.shown) : act('give_up', 0, 'end');
    },
  });
  assert.equal(r.status, 'gave_up');
  assert.equal(log.filter((l) => /refused/.test(l)).length, 5, log.join('\n'));
  assert.deepEqual(hits.filter((h) => /POST|secret|contact|vote/.test(h)), []);
});

test('a redirect to another address is never read, and a robot check stops the visit', { timeout: 60000 }, async (t) => {
  if (!chrome) return t.skip();
  const seen: string[] = [];
  const away = await visit(site, 'x', {
    start,
    decide: async (s) => (seen.push(s.view.text), seen.length === 1 ? act('click', refOf(s.shown, 'Away')) : act('give_up')),
  });
  assert.equal(away.status, 'gave_up');
  assert.ok(seen.every((x) => !/8:30/.test(x)));
  const robot = await visit(site, 'x', { start, decide: async (s) => act('click', refOf(s.shown, 'Robot check')) });
  assert.equal(robot.status, 'blocked');
});

test('it stops at the limits of actions and time, and when the site is down', { timeout: 60000 }, async (t) => {
  if (!chrome) return t.skip();
  const steps = await visit(site, 'x', { start, maxSteps: 2, decide: async () => act('more') });
  assert.deepEqual([steps.status, steps.steps], ['limit', 2]);
  const slow = await visit(site, 'x', { start, maxMs: 2500, decide: () => new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 3000)) });
  assert.equal(slow.status, 'limit');
  assert.ok(slow.ms < 6000);
  const down = await visit({ ...site, origin: 'http://127.0.0.1:9', start: 'http://127.0.0.1:9/' }, 'x', { start, decide: async () => act('more') });
  assert.equal(down.status, 'error');
});
