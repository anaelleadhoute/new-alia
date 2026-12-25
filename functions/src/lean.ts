/**
 * Lean test bot — a minimal WhatsApp webhook for the alia-test environment.
 *
 * It receives a WhatsApp message and sends it straight to the MCP tool assistant,
 * then replies. No Cloud Tasks queue, no billing, no onboarding, no user records.
 * Only numbers in LEAN_TEST_PHONES are answered.
 *
 * Deployed as its own function (`leanbot`) so it never affects the full bot.
 *
 * Required environment variables (set on the alia-test function):
 *   WHATSAPP_TOKEN          - access token from the Meta test app
 *   WHATSAPP_VERIFY_TOKEN   - any string you choose; must match Meta's webhook config
 *   LEAN_TEST_PHONES        - comma-separated phone numbers allowed to use the bot
 *   LEAN_LANG               - default answer language: fr | us | ru (optional, default us)
 */
import * as functions from 'firebase-functions';
import express, { Request, Response } from 'express';
import axios from 'axios';
import * as admin from 'firebase-admin';

import { Language } from './models/User';
import { answerTurn, LANGS } from './chat/turn';
import { firestoreStore } from './memory/firestore-store';
import { userId } from './memory/store';
import { deliverDue, Delivery } from './reminders/deliver';
import { keepTyping } from './chat/typing';
import { keepingIsOn } from './conversations/log';
import { Attachment, kindOf, MAX_BYTES } from './chat/attachments';

const store = firestoreStore();

if (!admin.apps.length) admin.initializeApp();
const db = admin.firestore();

/**
 * De-dup guard. Meta re-sends the same message when our reply is slow, which caused
 * duplicate answers. A slow reply triggers retries that land on DIFFERENT instances,
 * so an in-memory set isn't enough — we claim each message id in Firestore (shared across
 * all instances). Only the first claim succeeds; retries see it and skip.
 * The claim is written BEFORE the slow work so retries during processing are also skipped.
 */
const seen = new Set<string>(); // fast same-instance short-circuit

async function claimMessage(messageId: string): Promise<boolean> {
  if (seen.has(messageId)) return false;
  seen.add(messageId);
  if (seen.size > 2000) seen.delete(seen.values().next().value as string);
  try {
    await db.collection('lean_processed').doc(messageId).create({ at: Date.now() });
    return true; // we are the first to handle it
  } catch (err: any) {
    // ALREADY_EXISTS (code 6) => another instance already claimed it -> skip.
    if (err?.code === 6 || /already exists/i.test(err?.message || '')) return false;
    // Any other error (Firestore hiccup) -> fail open and process, better than silence.
    console.error('[lean] dedup claim error, processing anyway:', err?.message);
    return true;
  }
}

const app = express();
app.use(express.json());

const VERIFY_TOKEN = process.env.WHATSAPP_VERIFY_TOKEN || 'alia_test_verify';
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN || '';

const DEFAULT_LANG = LANGS[(process.env.LEAN_LANG || 'us').toLowerCase()] || Language.US;

const onlyDigits = (s: string) => (s || '').replace(/\D/g, '');

function isAllowed(phone: string): boolean {
  const allowed = (process.env.LEAN_TEST_PHONES || '')
    .split(',')
    .map((p) => onlyDigits(p))
    .filter(Boolean);
  // If no allow-list is set, answer no one (safe default).
  return allowed.length > 0 && allowed.includes(onlyDigits(phone));
}

// Name of the approved Meta template for reminders sent more than 24 hours after the user's
// last message (one body variable: the reminder text). Until it is set, those reminders wait
// and go out when the user next writes.
const REMINDER_TEMPLATE = process.env.LEAN_REMINDER_TEMPLATE || '';
const TEMPLATE_LANG: Record<string, string> = { fr: 'fr', us: 'en_US', ru: 'ru' };

async function sendReminder({ reminder, profile, message, insideWindow }: Delivery) {
  if (!profile.waPhoneNumberId) throw new Error('no WhatsApp number on the profile');
  if (insideWindow) return sendWhatsApp(profile.waPhoneNumberId, profile.phone, message);
  await axios.post(
    `https://graph.facebook.com/v21.0/${profile.waPhoneNumberId}/messages`,
    {
      messaging_product: 'whatsapp',
      to: profile.phone,
      type: 'template',
      template: {
        name: REMINDER_TEMPLATE,
        language: { code: TEMPLATE_LANG[profile.language] || 'en_US' },
        components: [{ type: 'body', parameters: [{ type: 'text', text: reminder.text }] }],
      },
    },
    { headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}` } },
  );
}

const sendDueReminders = () => deliverDue(store, sendReminder, { outsideWindow: !!REMINDER_TEMPLATE });

/**
 * Downloads a file the user sent. Meta gives a short-lived link for the media id; both calls
 * need the token. A file over the limit comes back as one extra byte, so the reply logic
 * answers "too big" instead of this throwing.
 */
async function downloadMedia(mediaId: string, maxBytes: number): Promise<Buffer> {
  const headers = { Authorization: `Bearer ${WHATSAPP_TOKEN}` };
  const meta = await axios.get(`https://graph.facebook.com/v21.0/${mediaId}`, { headers, timeout: 10000 });
  if (meta.data?.file_size > maxBytes) return Buffer.alloc(maxBytes + 1);
  const file = await axios.get(meta.data.url, { headers, responseType: 'arraybuffer', timeout: 20000, maxContentLength: maxBytes + 1 });
  return Buffer.from(file.data);
}

async function sendWhatsApp(phoneNumberId: string, to: string, body: string) {
  try {
    await axios.post(
      `https://graph.facebook.com/v21.0/${phoneNumberId}/messages`,
      {
        messaging_product: 'whatsapp',
        to,
        type: 'text',
        text: { body },
      },
      { headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}` } },
    );
  } catch (err: any) {
    // Surface the actual WhatsApp API error instead of a huge axios dump.
    console.error('[lean] sendWhatsApp failed:', JSON.stringify(err.response?.data || err.message));
    throw err;
  }
}

/** Marks the user's message as read and shows the three dots. Short timeout: the answer may be waiting for it. */
function showTyping(phoneNumberId: string, messageId: string) {
  return axios.post(
    `https://graph.facebook.com/v21.0/${phoneNumberId}/messages`,
    { messaging_product: 'whatsapp', status: 'read', message_id: messageId, typing_indicator: { type: 'text' } },
    { headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}` }, timeout: 3000 },
  );
}

// Minimal privacy policy page, so the app has a valid Privacy Policy URL for Meta.
app.get('/privacy', (_req: Request, res: Response) => {
  res.status(200).type('html').send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Alia — Privacy Policy</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="font-family:system-ui,Arial,sans-serif;max-width:720px;margin:40px auto;padding:0 16px;line-height:1.6;color:#222">
<h1>Alia — Privacy Policy</h1>
<p>Last updated: 2026.</p>
<p>Alia is a WhatsApp assistant that helps new immigrants in Israel with everyday questions.
This is a testing environment.</p>
<h2>What we process</h2>
<p>When you message the assistant, the text of your message is processed to generate a reply.
Messages are sent to our AI provider (OpenAI) to produce that reply.</p>
<p>To help you without asking the same questions again, the assistant keeps your recent conversation
(for 24 hours) and short notes about you that you shared, such as your city or your children's school grade.
It never keeps ID, passport, card or bank numbers. Ask "what do you remember about me?" to see these notes,
"forget …" to remove one, or "delete everything" to erase them all.</p>
<h2>During the test: conversations kept to improve the assistant</h2>
<p>This service is open to invited testers only. After the assistant has told you so in the chat, we also keep the text of
your messages and of its replies, with the date, language, tools used, response time and errors, to find out what to improve.</p>
<ul>
<li>We do not store your name or phone number with these messages, and we hide e-mail addresses and long numbers (such as phone, ID
or card numbers). Other details you write, such as your city or a health question, remain in the text.</li>
<li>Photos, PDFs and voice recordings are not kept. The text of a voice note is.</li>
<li>They are deleted automatically after 30 days, or at once if you write "delete everything". "Forget …" removes a note about you,
not these messages.</li>
<li>Only the two people who develop the assistant read them. OpenAI also processes them to prepare a weekly report, in which
examples are short and anonymised.</li>
</ul>
<h2>What we do not do</h2>
<p>We do not sell your data. We do not use it for advertising.</p>
<h2>Contact</h2>
<p>For any request about your data, contact the operator of this service.</p>
</body></html>`);
});

// Meta webhook verification (GET).
app.get('/webhook', (req: Request, res: Response) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  if (mode === 'subscribe' && token === VERIFY_TOKEN) {
    console.log('[lean] WEBHOOK_VERIFIED');
    res.status(200).send(challenge);
  } else {
    res.status(403).send('Forbidden');
  }
});

// Incoming messages (POST).
// Important: on Cloud Functions the instance is frozen once the response is sent,
// so we must finish all work (AI + reply) BEFORE returning 200.
app.post('/webhook', async (req: Request, res: Response) => {
  let stopTyping: (() => Promise<void>) | undefined;
  try {
    const value = req.body?.entry?.[0]?.changes?.[0]?.value;
    const message = value?.messages?.[0];
    const phoneNumberId = value?.metadata?.phone_number_id;
    // Diagnostic: log a compact summary of every incoming webhook.
    console.log(
      `[lean] inbound field=${req.body?.entry?.[0]?.changes?.[0]?.field} ` +
        `hasMessage=${!!message} type=${message?.type} from=${message?.from} ` +
        `hasStatuses=${!!value?.statuses} phoneNumberId=${phoneNumberId}`,
    );
    if (value?.statuses) {
      console.log('[lean] status update: ' + JSON.stringify(value.statuses));
    }
    if (!message || !phoneNumberId) return res.status(200).send('ok'); // status callbacks etc.

    const from = message.from as string;
    if (!isAllowed(from)) {
      console.log(`[lean] ignoring message from non-test number`);
      return res.status(200).send('ok');
    }

    // Skip Meta's retries of a message we're already handling / have handled.
    if (message.id && !(await claimMessage(message.id))) {
      console.log(`[lean] duplicate webhook for ${message.id}, skipping`);
      return res.status(200).send('ok');
    }

    if (message.id) stopTyping = keepTyping(() => showTyping(phoneNumberId, message.id));

    // Text, or a photo, a PDF or a voice note (with its caption as the text).
    const media = message.image || message.document || message.audio;
    const text: string = message.text?.body || media?.caption || '';
    const attachments: Attachment[] = [];
    if (media?.id) {
      const kind = kindOf(media.mime_type, media.filename);
      if (!kind) {
        await stopTyping?.();
        await sendWhatsApp(phoneNumberId, from, 'I can read photos, PDFs and voice notes. Can you send it as one of those, or type it?');
        return res.status(200).send('ok');
      }
      attachments.push({ ...kind, data: await downloadMedia(media.id, MAX_BYTES[kind.kind]), filename: media.filename });
    }
    if (!text && !attachments.length) {
      await stopTyping?.();
      await sendWhatsApp(phoneNumberId, from, 'Send me a message, a photo, a PDF or a voice note 🙂');
      return res.status(200).send('ok');
    }

    const name: string | undefined = value?.contacts?.[0]?.profile?.name;
    const turn = await answerTurn({
      store, phone: from, text, name, defaultLanguage: DEFAULT_LANG, attachments,
      notify: (m) => sendWhatsApp(phoneNumberId, from, m),
      keepConversations: keepingIsOn(),
    });
    console.log(`[lean] (${turn.language}) answered${turn.isNew ? ' a new user' : ''}`);

    await stopTyping?.();
    await sendWhatsApp(phoneNumberId, from, turn.reply);
    console.log(`[lean] replied to ${from}`);

    // Save and learn after replying, but before the 200: Cloud Functions freezes the
    // instance once we respond.
    const changes = await turn.finish();
    if (changes) {
      console.log(`[lean] memory: +${changes.add.length} ~${changes.update.length} -${changes.remove.length}`);
    }
    // Remember which number they wrote to, and send any reminder that was waiting for them to write.
    try {
      await store.setProfile(userId(from), { waPhoneNumberId: phoneNumberId });
      const r = await sendDueReminders();
      if (r.sent || r.failed || r.dropped) console.log(`[lean] reminders: ${JSON.stringify(r)}`);
    } catch (err: any) {
      console.error('[lean] reminders after reply failed:', err?.message || err);
    }
    return res.status(200).send('ok');
  } catch (e) {
    // Message only: the full axios error includes the request headers, so the WhatsApp token.
    console.error('[lean] handler error:', (e as any)?.message || e);
    await stopTyping?.();
    return res.status(200).send('ok');
  }
});

export const leanbot = functions
  // Keep one instance warm (so in-memory de-dup catches most retries) but allow a few more
  // so slow replies + Meta retries don't starve the single instance and get aborted.
  .runWith({ timeoutSeconds: 120, memory: '512MB', minInstances: 1, maxInstances: 5 })
  .https.onRequest(app);

/** Every 5 minutes: send the reminders that are due, and delete the test conversations older than 30 days. */
export const leanReminders = functions
  .runWith({ timeoutSeconds: 120, memory: '256MB' })
  .pubsub.schedule('every 5 minutes')
  .onRun(async () => {
    // Even when keeping is off: what was kept before must still go.
    try {
      const old = await store.deleteOldExchanges();
      if (old) console.log(`[lean] deleted ${old} old test exchange(s)`);
    } catch (err: any) {
      console.error('[lean] deleting old test conversations failed:', err?.message || err);
    }
    const r = await sendDueReminders();
    if (r.sent || r.failed || r.dropped || r.waiting) console.log(`[lean] reminders: ${JSON.stringify(r)}`);
    return null;
  });
