# Working on winx-alia

How we change the code without stepping on each other. Short on purpose: read it once, then use the checklist at the end.

## The rule: nobody pushes to `main`

Every change goes through a branch and a pull request. Anaelle and Ruben can both merge, without waiting for an approval. This applies to everyone, including changes made with Claude.

GitHub requires a pull request, but it does not require an approval or green checks: look at the "Checks" tab before you merge, and ask the other person to read a change you are unsure about.

## Tickets live in Jira

Tickets are in the Jira project **Winx-Alia (WA)**: https://anaelle26.atlassian.net/jira/software/projects/WA/boards
Each ticket has a key like `WA-31`, and belongs to one of five epics (the phases): WA-1 Unblock, WA-2 Skills,
WA-3 Payments, WA-4 Reminders & files, WA-5 Go live. Don't open GitHub issues: the old ones were moved to Jira and closed.

Move your ticket across the board as you go: **À faire** → **En cours** → **Terminé**.

## One ticket = one branch

1. Pick a ticket on the Jira board, assign it to yourself and move it to **En cours**, so the other person knows.
2. Start from the latest `main`:

   ```bash
   git checkout main
   git pull
   git checkout -b ruben/WA-31-translate-tools
   ```

   Name the branch `<your name>/<Jira key>-<a few words>`, and start each commit message with the key
   (`WA-31: translate the banking tool`). Once Jira is linked to GitHub, the branch, commits and pull
   request then show up on the Jira ticket.
3. Work, commit often with clear messages.
4. Before opening the pull request, bring in what changed on `main` meanwhile:

   ```bash
   git pull origin main
   ```

5. Push and open a pull request with the Jira key in its title (`WA-31: translate the 5 tool descriptions`).
   When it is merged, move the Jira ticket to **Terminé**.

Keep pull requests small: one ticket, merged within a few days. A branch that lives for weeks almost always ends in conflicts.

## Avoiding conflicts

A conflict happens when two people change the same lines of the same file. To keep them rare:

- Don't work on the same files at the same time. If your ticket touches one of these, say so in a comment on the Jira ticket before you start:

  | File | What it is |
  |---|---|
  | `functions/src/mcp/prompts.ts` | Alia's main instructions |
  | `functions/src/skills/catalog.ts` | All the skills |
  | `functions/src/chat/turn.ts` | Where every feature plugs in |
  | `functions/package.json` | Scripts and libraries |

- `WORKLOG.md` is edited by everyone (newest entry at the top). A conflict there is easy: keep both entries.
- If GitHub says "This branch has conflicts", the owner of the branch runs `git pull origin main`, fixes the marked lines, and pushes again. Ask for help if unsure.

## Tests

Every push and pull request runs the checks automatically (the "Checks" tab on GitHub). A red ✗ means something is broken: fix it before merging.

To run them yourself, from `functions/`:

```bash
npm install
npx tsc --noEmit -p .
npm run test:unit
```

The unit tests need no keys and never call OpenAI, Firestore or WhatsApp. If you add a feature, add tests in `functions/scripts/unit/`.

**Quality bench.** Before merging a change to Alia's instructions, tools or model, run `npm run bench` from `functions/`
before and after the change (on `main`, then on your branch). It asks about 50 fixed questions, grades the replies and
prints a score, the time and the cost per area, then compares with the previous run. It calls OpenAI (about ₪8 per
run), so it is not part of the automatic checks. Questions are in `functions/scripts/bench/questions.ts`.

## Trying Alia

From `functions/`, `npm run chat` opens the terminal chat (see the top of `scripts/chat.ts` for its commands). It needs your own `functions/.env` with `OPENAI_API_KEY=`; see `functions/.env.example`. Each message costs a few cents.

## Never

- **Commit a key or a token.** `.env` files are ignored by Git on purpose. Send keys privately, never in a ticket, a commit or a chat.
- **Deploy without `--project`.** The default Firebase project is the live bot. Only deploy the test bot, and only this way:

  ```bash
  npx firebase-tools@14 deploy --only functions:leanbot,functions:leanReminders --project alia-test-7e33c
  ```

  Do not use `npm run deploy`: it has no `--project`.
- **Touch the live project `what-the-gpt`.** We don't have access, and `cert.json` is not to be used for it.

## Checklist before merging a pull request

- [ ] Branch from the latest `main`, named after the Jira ticket (`ruben/WA-31-…`)
- [ ] The Jira key in the pull request title and the commit messages
- [ ] Checks are green
- [ ] Tests added for new behaviour
- [ ] Changed Alia's instructions, tools or model? `npm run bench` before and after, and the scores in the pull request
- [ ] A short entry at the top of `WORKLOG.md`: what changed, what was checked, what is not done
- [ ] No keys, phone numbers or personal data in the code
