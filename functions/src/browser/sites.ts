/**
 * The sites Alia's browser may open, and what it may never do there. Nothing else can be opened.
 *
 * Before adding a site: read its robots.txt and its terms of use, and open it in a plain Chrome.
 * Checked on 25 Dec 2026 and left out: nadlan.gov.il and netanya.muni.il (their terms forbid bots);
 * rail.co.il, israelpost.co.il and jerusalem.muni.il (they block robots, and we don't work around it);
 * Super-Pharm (its terms forbid programs that copy its content).
 *
 * Pure, so it can be unit-tested: scripts/unit/browser.test.ts.
 */
import { isSensitive } from '../memory/memory';

export interface Site {
  id: string;
  name: string;
  /** What to use it for, read by Alia when she chooses a site. */
  use: string;
  /** Exact origin: subdomains are not included. */
  origin: string;
  start: string;
  /** Paths its robots.txt closes to programs. */
  closed: string[];
}

export const SITES: Site[] = [
  {
    id: 'bus',
    name: 'bus.co.il',
    use: 'bus timetables and routes in Israel: by line number, or between two places at a date and time',
    origin: 'https://www.bus.co.il',
    start: 'https://www.bus.co.il/',
    closed: ['/xml/', '/json/', '/api/'],
  },
  {
    id: 'bituach_leumi',
    name: 'Bituach Leumi',
    use: 'Bituach Leumi (National Insurance): branches, opening hours, and pages that need choosing or clicking',
    origin: 'https://www.btl.gov.il',
    start: 'https://www.btl.gov.il/',
    closed: ['/_layouts/', '/_vti_bin/', '/_catalogs/'],
  },
  {
    id: 'gov',
    name: 'gov.il',
    use: 'government services and offices (Misrad HaPnim, Misrad HaRishui, Misrad HaKlita...): offices, opening hours, service pages',
    origin: 'https://www.gov.il',
    start: 'https://www.gov.il/he',
    closed: [],
  },
  {
    id: 'haifa',
    name: 'Haifa municipality',
    use: 'the city of Haifa: municipal services, departments, opening hours',
    origin: 'https://www.haifa.muni.il',
    start: 'https://www.haifa.muni.il/',
    closed: [],
  },
];

/** Whether the browser may show this address, for the site this visit is about. */
export function mayOpen(site: Site, address: string): boolean {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return false;
  }
  if (url.origin !== site.origin || url.username || url.password) return false;
  const path = url.pathname.toLowerCase().replace(/\/{2,}/g, '/');
  return !site.closed.some((p) => path.startsWith(p));
}

/** Advertising: slow, and some of it covers the page or takes over the clicks. */
const ADS = /(^|\.)(doubleclick\.net|googlesyndication\.com|adtrafficquality\.google|googleadservices\.com|taboola\.com|outbrain\.com)$/;

/** Whether a page may load this file (script, data...). Never an internal address, nor a bare IP. */
export function mayLoad(site: Site, address: string): boolean {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return false;
  }
  if (url.protocol === 'data:' || url.protocol === 'blob:') return true;
  if (url.origin === site.origin) return true;
  const host = url.hostname.toLowerCase();
  return url.protocol === 'https:' && /\.[a-z]{2,}$/.test(host) && !/\.(internal|local|localhost|lan)$/.test(host) && !ADS.test(host);
}

/** Buttons that send, book, pay, log in or delete something, in Hebrew, English, French and Russian. */
const ACTS =
  /(שלח|שליחה|הגש|הגשת|תשלום|לתשלום|שלם|רכישה|קנה|הזמנ[הת]|הזמן (תור|עכשיו|כרטיס)|קבע תור|קביעת תור|התחבר|כניסה|הרשמה|הירשם|מחק|אישור והמשך)|\b(send|submit|pay|buy|order|book|reserve|log ?in|sign ?(in|up)|register|delete|envoyer|payer|acheter|commander|réserver|connexion|connecter|inscrire|supprimer)\b|(отправить|оплатить|купить|заказать|забронировать|войти|регистрация|удалить)/i;

export function isActButton(label: string): boolean {
  return ACTS.test(label);
}

/** Text that never goes into a website: ID, card or phone numbers, passwords, e-mail addresses. */
export function isPrivateText(text: string): boolean {
  // Dates are full of digits (2026-12-27): don't take one for an ID number.
  const withoutDates = text.replace(/\b\d{4}-\d{1,2}-\d{1,2}\b|\b\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}\b|\b\d{1,2}:\d{2}\b/g, 'date');
  return isSensitive(withoutDates) || /\S@\S+\.\S/.test(text);
}
