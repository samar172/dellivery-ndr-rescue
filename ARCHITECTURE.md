# Architecture

```mermaid
flowchart LR
  TMS[(TMS sandbox)]
  subgraph App[One Node.js process]
    P[Poller and webhook] --> C[Conversation service]
    E[Test hooks] --> C
    W[Customer web chat] <--> C
    C --> U{Rules sure?}
    U -- yes --> D[Decision engine]
    U -- no --> M[Mask PII] --> L[LLM reads] --> D
    D --> R[Fixed reply texts]
    D --> O[Outbox]
    S[Sweeper: one reminder, then desk] --> C
    K[Ops console] <--> C
    K --> O
    DB[(SQLite)]
  end
  P -- backwards page sweep --> TMS
  O -- same key on every retry --> TMS
  C --- DB
  O --- DB
```

## One message, step by step

1. **Lock.** Messages of one conversation are handled one at a time.
2. **Understand** ([understand.ts](src/agent/understand.ts)). Rules find the intent, day, slot, address, yes or no, and STOP in four languages. If they are unsure, the masked text goes to the LLM, which fills in the same fields ([llm.ts](src/agent/llm.ts)). If the LLM fails, the rules result stands.
3. **Decide** ([engine.ts](src/agent/engine.ts)). The engine builds a proposal, checks it (Sunday, 3-day window, slot already over, pincode) and reads it back. **Nothing is written before the customer says yes.** Only STOP takes effect at once.
4. **Write** ([outbox.ts](src/services/outbox.ts)). The decision is saved, then sent to the TMS.
5. **Reply** ([replies.ts](src/agent/replies.ts)) from fixed texts. "Done" is only said after the TMS has confirmed.

## Never booking twice

The TMS can apply a write and then lose the response. From our side that looks the same as a failure.

- **Save first.** A row in `writes` exists before the first request. Its id is the `Idempotency-Key`.
- **Same key on every retry**: in the client, in the background worker and after a restart. The TMS then replays the first result.
- **One key per decision.** The TMS ignores a changed body for a known key. With one key per shipment, a customer's second change would be lost without an error.
- **Repeats are not new decisions.** A second "yes", a double click, or the desk and the agent choosing the same slot are recognised before anything is sent.
- **A newer decision replaces an unsent older one,** so an old retry cannot overwrite it.

If the TMS stays down, the customer is told that the change is noted and will be confirmed. The worker finishes it later and sends the confirmation.

## Reading the feed

The TMS lists open NDRs, oldest first, 50 per page. New ones appear on the last page, and each one that closes moves the later rows up. A sweep from page 1 would skip rows. We sweep from the last page to the first, so rows only move to pages we have not read yet. The last page is read every minute and all pages every 30 minutes. The webhook only makes this faster, because it sometimes drops events.

Each TMS key has a sliding-window limiter at 28 requests a minute. Polling may use at most 14, so a waiting customer is never stuck behind a sweep.

## Data model

| Table | Holds |
|---|---|
| `tenants` | One row per TMS key, encrypted with AES-256-GCM |
| `shipments` | Local copy of the NDR, opt-out flag |
| `conversations` | Language, status, outcome, bot or human, open proposal, LLM usage |
| `messages` | Chat history. Customer messages also record who read them (rules or LLM) and the exact masked text |
| `events` | The timeline of each shipment: agent, customer, desk and TMS |
| `writes` | The outbox |
| `opt_outs` | Hash of the customer who said STOP, blocks future NDRs too |
| `brands`, `pincodes` | Settings per brand, one-day cache of serviceability |

## Safety

- **PII.** Address text is read by our own parser and never sent to the LLM. Other text is masked: names, phones, emails, UPI ids, pincodes and any long number. Log lines go through the same masking. An address in an unusual format, without a number, comma or typical word, could still pass. The masking lowers this risk but does not remove it.
- **No promises.** No reply text mentions refunds, discounts or anything free, and a test checks this. The one short sentence the LLM may write (to a question or off-topic remark) is dropped if it contains money, links, numbers or a promise. Messages typed by the desk are checked too.
- **STOP** is decided by rules, blocks locally first, and is then written to the TMS. It works during a human takeover.
- **Prompt injection.** The LLM can only fill in fields. It has no tools and cannot write to the TMS.

## Trade-offs

| Choice | Why | What it costs |
|---|---|---|
| Rules first, LLM second | Free, instant, testable, no personal data leaves | More code, and new wording may need the LLM |
| Fixed reply texts | The agent cannot promise anything | Sounds less natural than generated text |
| SQLite and one process | Simple to run, and locks are plain code | One server only. For more, use Postgres with row locks and a job queue |
| Always confirm before writing | A wrong booking costs a courier a trip | One more message per customer |
| Polling in the console, not websockets | Nothing to reconnect | Up to 5 seconds of delay |
| Only failures from the last 24 hours | Older ones are usually already being returned | The desk keeps the backlog |

## Next steps

1. WhatsApp Business API as a second channel, with approved templates in four languages.
2. "Delivered" events from the TMS, to measure real rescues.
3. A weekly review of messages the rules did not understand, added to the eval set.
4. A voice call for customers who do not answer the reminder.
