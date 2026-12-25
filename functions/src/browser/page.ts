/**
 * What the browser can do on a page: read it, click, type, choose from a list. Each thing that can
 * be clicked or filled gets a number, shown in the page text as [12], and is used by that number.
 *
 * Reading and searching only. A click or a typed text that would send, book, pay or log in is refused
 * here, whatever the AI asked for.
 */
import type { Browser, BrowserContext, Page, Request } from 'playwright-core';
import { isActButton, isPrivateText, mayLoad, mayOpen, Site } from './sites';

/** Most characters of a page shown to the AI at once. */
export const VIEW_CHARS = 9000;

const BLOCKED_TITLE = /captcha|access denied|attention required|just a moment|הגישה נחסמה|are you (a )?human|not a robot/i;

export class Refused extends Error {}

/** Is this request opening a page, and not a frame inside it? A brand new tab has no frame yet: it counts as a page. */
export function isMainPage(request: Request): boolean {
  if (!request.isNavigationRequest()) return false;
  try {
    return !request.frame().parentFrame();
  } catch {
    return true;
  }
}

/** The option meant by the AI: the same text, or the one its text starts with ("08:00" in a list of hours is "08", not "00"). */
export function pickOption(labels: string[], wanted: string): number {
  const text = wanted.trim();
  const exact = labels.indexOf(text);
  if (exact >= 0) return exact;
  const starts = labels.filter((l) => l && text.startsWith(l)).sort((a, b) => b.length - a.length)[0];
  return starts ? labels.indexOf(starts) : -1;
}

/** A fresh, empty browser window that can only show `site`. */
export async function openWindow(browser: Browser, site: Site): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    locale: 'he-IL',
    timezoneId: 'Asia/Jerusalem',
    acceptDownloads: false,
    serviceWorkers: 'block', // their requests would not go through the rules below
  });
  await context.route('**/*', async (route) => {
    const request = route.request();
    // A page that opens by sending data (POST) is a form being sent.
    const ok = isMainPage(request) ? request.method() === 'GET' && mayOpen(site, request.url()) : mayLoad(site, request.url());
    const wanted = ok && !['image', 'media', 'font'].includes(request.resourceType());
    // An error thrown here would stop the whole bot: when the window is already closed, there is nothing to do.
    await (wanted ? route.continue() : route.abort()).catch(() => undefined);
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  watchRequests(page);
  page.on('dialog', (d) => void d.dismiss().catch(() => undefined));
  // Links that open a new tab: stay in the same one.
  page.on('popup', async (popup) => {
    const url = popup.url();
    await popup.close().catch(() => undefined);
    if (mayOpen(site, url)) await page.goto(url, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
  });
  return { context, page };
}

/** Data requests still running, per page: many sites fill the page after the address has changed. */
const running = new WeakMap<Page, Set<Request>>();

function watchRequests(page: Page): void {
  const set = new Set<Request>();
  running.set(page, set);
  page.on('request', (r) => void (['document', 'script', 'xhr', 'fetch'].includes(r.resourceType()) && set.add(r)));
  page.on('requestfinished', (r) => void set.delete(r));
  page.on('requestfailed', (r) => void set.delete(r));
}

/** Waits until nothing is loading and the text stops changing, `maxMs` at most. */
export async function settle(page: Page, maxMs = 6000): Promise<void> {
  const until = Date.now() + maxMs;
  await page.waitForLoadState('domcontentloaded', { timeout: maxMs }).catch(() => undefined);
  let last = -1;
  let calm = 0;
  while (Date.now() < until) {
    await page.waitForTimeout(250);
    const size = await page.evaluate(() => document.body?.innerText.length ?? 0).catch(() => -1);
    calm = size > 0 && size === last && !running.get(page)?.size ? calm + 1 : 0;
    if (calm >= 2) return;
    last = size;
  }
}

/**
 * The page as text, with a number before everything that can be used. Runs inside the page, so it is
 * written as a string: the build tools must not touch it.
 */
const READ_PAGE = `(() => {
  document.querySelectorAll('[data-alia]').forEach((e) => e.removeAttribute('data-alia'));
  const out = []; let n = 0; let line = '';
  const flush = () => { const t = line.replace(/\\s+/g, ' ').trim(); if (t) out.push(t); line = ''; };
  const clean = (s) => (s || '').replace(/\\s+/g, ' ').trim().slice(0, 120);
  const labelOf = (e) => clean(e.getAttribute('aria-label')) || clean(e.labels && e.labels[0] && e.labels[0].innerText)
    || clean(e.getAttribute('placeholder')) || clean(e.getAttribute('title')) || clean(e.getAttribute('name'));
  const visible = (e) => { const s = getComputedStyle(e); if (s.display === 'none' || s.visibility === 'hidden' || +s.opacity === 0) return false;
    return s.display === 'contents' || e.getClientRects().length > 0; };
  const walk = (node) => {
    if (node.nodeType === 3) { line += node.textContent; return; }
    if (node.nodeType !== 1) return;
    const e = node, tag = e.tagName;
    if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG|IFRAME|HEAD)$/i.test(tag) || e.getAttribute('aria-hidden') === 'true' || !visible(e)) return;
    const role = e.getAttribute('role');
    if (tag === 'SELECT') {
      e.setAttribute('data-alia', ++n);
      const opts = [...e.options].slice(0, 60).map((o) => clean(o.text)).join(' | ');
      flush(); out.push('[' + n + '] list "' + labelOf(e) + '" chosen: "' + clean(e.selectedOptions[0] && e.selectedOptions[0].text) + '" options: ' + opts); return;
    }
    if ((tag === 'INPUT' && !/^(hidden|submit|button|image|reset)$/.test(e.type)) || tag === 'TEXTAREA') {
      e.setAttribute('data-alia', ++n); flush();
      const box = e.type === 'checkbox' || e.type === 'radio';
      out.push('[' + n + '] ' + (box ? e.type + (e.checked ? ' (on)' : ' (off)') : 'field') + ' "' + labelOf(e) + '"' + (box ? '' : ' value: "' + (e.type === 'password' ? '' : clean(e.value)) + '"')); return;
    }
    const button = tag === 'BUTTON' || tag === 'INPUT' || tag === 'SUMMARY' || /^(button|tab|option|menuitem)$/.test(role || '');
    if (button || (tag === 'A' && e.hasAttribute('href'))) {
      const label = clean(e.innerText) || clean(e.value) || labelOf(e);
      if (label) { e.setAttribute('data-alia', ++n); line += ' [' + n + '] ' + (button ? 'button' : 'link') + ' "' + label + '" '; }
      if (button) flush(); return;
    }
    const block = !/^inline/.test(getComputedStyle(e).display) && tag !== 'TD' && tag !== 'TH';
    if (block) flush();
    if (/^H[1-4]$/.test(tag)) line += '## ';
    for (const c of e.childNodes) walk(c);
    if (tag === 'TD' || tag === 'TH') line += ' | ';
    if (block || tag === 'BR') flush();
  };
  walk(document.body); flush();
  for (let i = out.length - 1; i >= 0; i--) { out[i] = out[i].replace(/(\\|\\s*)+$/, '').replace(/^(\\|\\s*)+/, '').replace(/(\\|\\s*){2,}/g, '| ').trim(); if (!out[i]) out.splice(i, 1); }
  return out.join('\\n');
})()`;

export interface View {
  url: string;
  title: string;
  text: string;
  /** The site refused us or asks for a human check: stop there, never try to get around it. */
  blocked: boolean;
}

export async function readView(page: Page, site: Site, status?: number): Promise<View> {
  const url = page.url();
  // Redirects are not seen by the rules above, so the address is checked again before reading.
  if (!mayOpen(site, url)) throw new Refused(`The site led to another address (${new URL(url).hostname || url}), which can't be opened.`);
  const title = await page.title();
  const text = String(await page.evaluate(READ_PAGE));
  const blocked = status === 401 || status === 403 || status === 429 || BLOCKED_TITLE.test(title) || (text.length < 600 && BLOCKED_TITLE.test(text));
  return { url, title, text, blocked };
}

const locate = async (page: Page, ref: number) => {
  const el = page.locator(`[data-alia="${Math.trunc(ref)}"]`);
  if ((await el.count()) !== 1) throw new Refused(`There is no [${ref}] on this page.`);
  return el;
};

/** Facts about an element, read from the page itself and not from what the AI says about it. */
const facts = (e: any) => {
  const form = e.form || e.closest('form');
  const type = (e.getAttribute('type') || '').toLowerCase();
  return {
    tag: e.tagName as string,
    type,
    label: [e.innerText, e.value, e.getAttribute('aria-label'), e.getAttribute('title')].filter((s: unknown) => typeof s === 'string').join(' ').slice(0, 300),
    name: [e.getAttribute('name'), e.id, e.getAttribute('autocomplete'), e.getAttribute('placeholder'), e.getAttribute('aria-label'), e.labels?.[0]?.innerText].filter(Boolean).join(' '),
    /** A form that asks for personal details: contact, login, request. A search form has none of these. */
    personalForm: !!form?.querySelector('textarea, input[type=password], input[type=email], input[type=tel], input[type=file]'),
    submits: !!form && (type === 'submit' || type === 'image' || (e.tagName === 'BUTTON' && !type)),
  };
};

const PERSONAL_FIELD =
  /password|passwd|e-?mail|phone|mobile|\btel\b|credit|card|cvv|\bcc-|passport|teudat|tehudat|id.?number|first.?name|last.?name|full.?name|סיסמה|סיסמא|דוא.?ל|אימייל|טלפון|נייד|תעודת זהות|ת\.ז|מספר זהות|שם פרטי|שם משפחה|שם מלא|כרטיס אשראי/i;

export async function click(page: Page, ref: number): Promise<void> {
  const el = await locate(page, ref);
  const f = await el.evaluate(facts);
  if (f.submits && f.personalForm) throw new Refused('That would send a form with personal details. Not allowed.');
  if (f.tag !== 'A' && isActButton(f.label)) throw new Refused('That button sends, books, pays or logs in. Not allowed.');
  await el.evaluate((e) => e.closest('a')?.removeAttribute('target')); // stay in this tab
  await el.click();
}

export async function type(page: Page, ref: number, text: string, enter: boolean): Promise<void> {
  if (isPrivateText(text)) throw new Refused('Personal details are never typed into a website.');
  const el = await locate(page, ref);
  const f = await el.evaluate(facts);
  if (['password', 'email', 'tel', 'file'].includes(f.type) || f.tag === 'TEXTAREA' || PERSONAL_FIELD.test(f.name)) {
    throw new Refused('That field asks for personal details. Not allowed.');
  }
  if (enter && f.personalForm) throw new Refused('That would send a form with personal details. Not allowed.');
  const wanted = text.slice(0, 100);
  // Like a person: click in the field, then key by key. Suggestion lists need it, and some sites (bus.co.il)
  // erase what is typed too fast, so check that it is still there.
  for (let attempt = 1; ; attempt++) {
    await el.click();
    await page.waitForTimeout(300);
    await el.fill('');
    await el.pressSequentially(wanted, { delay: 90 });
    if (enter) return el.press('Enter');
    await settle(page, 2500);
    if ((await el.inputValue().catch(() => wanted)).trim()) return;
    if (attempt === 2) throw new Refused('The site erased the text.');
  }
}

export async function choose(page: Page, ref: number, option: string): Promise<void> {
  const el = await locate(page, ref);
  const labels: string[] = await el.evaluate((e: any) => [...(e.options || [])].map((o: any) => o.text.replace(/\s+/g, ' ').trim()));
  const index = pickOption(labels, option);
  if (index < 0) throw new Refused(`"${option.slice(0, 40)}" is not one of the options.`);
  await el.selectOption({ index });
}
