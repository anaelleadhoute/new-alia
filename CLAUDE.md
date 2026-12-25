# New Alia: guide for Claude Code

Alia is a WhatsApp assistant for new immigrants (olim) in Israel. She answers in French, Russian and English, remembers
each user, reads photos, PDFs and voice notes, sets reminders and looks things up with tools.
This repo is the rebuild, called "New Alia" ("winx-alia" is its old name). It runs only as a **test bot**; the live Alia
is a separate, older deployment.

Read `CONTRIBUTING.md` before changing anything, and the top entries of `WORKLOG.md` for what was done last.
`README.md` mostly describes the older bot: when it disagrees with the code, trust the code.

## Never

- **Never touch the live project `what-the-gpt`.** It is the *default* in `.firebaserc`, so every Firebase or gcloud
  command needs `--project alia-test-7e33c`. Never run `npm run deploy`: it has no `--project`.
- **Never push to `main`.** One Jira ticket = one branch = one pull request, merged by Anaelle.
- **Never show, commit or ask for a key in the chat.** Keys go in `functions/.env` (ignored by Git), typed in by their
  owner. This repo is public: no phone numbers or personal data either.
- **Never handle bank cards.** Alia prepares the cart and gives the shop's own payment link.
- **Never get around a CAPTCHA or a site that refuses robots.**

## How a message travels

1. WhatsApp calls `leanbot` (`functions/src/lean.ts`), which only answers the numbers in `LEAN_TEST_PHONES`.
2. `answerTurn` in `functions/src/chat/turn.ts` gathers the profile, history, memory and tools. The terminal chat uses the
   same function, so what works there should work on WhatsApp.
3. OpenAI writes the answer and calls tools when needed (`functions/src/mcp/`).
4. The answer is sent, then `memory/learn.ts` decides what is worth remembering.

## Where things are (`functions/src/`)

| Folder or file | What it is |
|---|---|
| `lean.ts` | The test bot: `leanbot` (messages) and `leanReminders` (scheduled) |
| `chat/` | One message to one reply, attachments, typing dots, clean-up of the answer |
| `mcp/prompts.ts` | Alia's main instructions |
| `mcp/tools/` | Lookup tools: banking, benefits, health, transport, supermarket, restaurants… |
| `skills/catalog.ts` | Step-by-step skills |
| `memory/` | What Alia remembers about each user |
| `reminders/` | Creating and sending reminders |
| `conversations/` | Testers' messages kept 30 days for the report, off unless `ALIA_KEEP_CONVERSATIONS=on` |
| `shopping/` | Shop search and payment links |
| `browser/` | Real browser on a few public sites, off unless `ALIA_BROWSER` is set |
| `services/openai.service.ts` | AI model names, in `LLM_Model` |
| `index.ts`, most of `services/` | Mostly the older bot: check that New Alia uses a file before changing it |

## Commands (from `functions/`)

```bash
npm ci                      # install
npx tsc --noEmit -p .       # type-check
npm run test:unit           # unit tests, no keys needed
npm run chat                # talk to Alia in the terminal (real OpenAI calls, a few cents each)
npm run bench               # quality score, about ₪8: before and after a change to instructions, tools or model
npm run report              # weekly improvement report, a private file in functions/reports/: never in GitHub or Jira
```

Use Node 22, like the server and the GitHub checks. With Node 24, the PDF test in `bench.test.ts` is known to fail.

## Putting the test bot online

Only when asked, from an up-to-date `main`:

```bash
npx firebase-tools@14 deploy --only functions:leanbot,functions:leanReminders --project alia-test-7e33c
```

`functions/.env` is sent along, so a changed setting also needs a deploy. Afterwards, send a WhatsApp message to the test
number and check the logs:

```bash
gcloud logging read 'resource.labels.function_name="leanbot"' --project alia-test-7e33c --limit 30
```

## Working here

- Tickets are in Jira, project **WA**. Branch `<name>/WA-xx-few-words`; commits and PR titles start with `WA-xx: `.
- Each PR adds a short entry at the top of `WORKLOG.md`: what changed, what was checked, what is not done.
- New behaviour comes with unit tests in `functions/scripts/unit/`.
- Everything Alia says must work in French, Russian and English.
- Stay on OpenAI for Alia's answers.
- Explain things in plain language, and say clearly what was not tested.
