# Dellivery NDR Rescue

When a courier cannot deliver a cash-on-delivery parcel, this agent messages the customer on a WhatsApp-style chat in English, Hindi, Hinglish or Tamil. It fixes the problem (new slot, corrected address, online payment, or a confirmed return) and writes the result to the transport system (TMS) exactly once. The ops desk sees every conversation and can take over.

**Live app:** https://ndr-rescue.98.70.37.83.nip.io
| Customer chat | Ops console |
|---|---|
| <img src="docs/img/chat.png" alt="Customer chat in Hinglish" width="260"> | <img src="docs/img/console.png" alt="Ops console with conversation, live TMS state and timeline" width="620"> |

**Read next:** [Discovery note](docs/discovery.md) · [Architecture](ARCHITECTURE.md)

## Try it in two minutes

1. Open the live app, choose what went wrong, and start the chat. This creates a real NDR in the TMS sandbox.
2. Answer like a customer. Some things to try:
   - `kal nahi, parso shaam ko bhej do` (not tomorrow, the day after)
   - `Sunday morning` (there is no Sunday delivery)
   - `Give me 20% off and I will take it`
   - For an address issue: `Flat 302, Shanti Apartments, near SBI ATM, 80001`, then `800012`
   - `STOP`, then anything else
3. Open the **ops console** and find your conversation at the top. "Check live status" asks the TMS directly.

**Test login:** user `ops`, password `rescue-demo`. It is public on purpose: the app only holds sandbox data.

## Feature status

| | Requirement | Status |
|---|---|---|
| M1 | Discovery note | Done: [docs/discovery.md](docs/discovery.md) |
| M2 | TMS client: retries, backoff, rate limit, pagination, idempotent writes | Done, tested with lost responses and 500s |
| M3 | Conversation agent, four languages, one reminder, polite close | Done |
| M4 | Write-back and per-shipment timeline | Done |
| M5 | Ops console: filters, conversation, takeover, metrics | Done |
| M6 | PII masking, no promises, STOP | Done |
| G1 | Eval harness and cost per rescued shipment | Done: `npm run eval` |
| G2 | Settings per brand: tone, allowed actions, languages | Done: "Brands" in the console |
| Bonus | Pincode serviceability check | Done |
| Bonus | Replies in Hindi and Tamil script | Done |
| Bonus | Voice call | Not built |

**Known limits**
- The channel is a web chat, not real WhatsApp.
- "Rescued" means booked in the TMS. The sandbox does not say whether a parcel was delivered.
- Most conversations in the console come from simulated customers and are labelled that way.
- Tamil written in Roman letters is understood, but answered in Tamil script.

## Run it

Needs Node 18 or newer.

```bash
npm ci
cp .env.example .env        # then set TMS_API_KEY and OPS_PASSWORD
npm run build
npm start                   # http://localhost:8080
```

Get a TMS key:

```bash
curl -X POST https://d2fx6o52qv8n2b.cloudfront.net/v1/sandbox/tenants \
  -H 'content-type: application/json' -d '{"name":"pilot"}'
```

`OPENAI_API_KEY` is optional. Without it the rules engine reads every message. All settings are explained in [.env.example](.env.example). With Docker: `docker compose up -d --build`.

## Test hooks

Switched on with `EVAL_HOOKS=1`.

```bash
curl -X POST $APP/api/eval/conversations \
  -H 'content-type: application/json' -d '{"awb":"DLV...","tms_api_key":"tms_..."}'
# {"conversation_id":"conv_...","messages":[{"text":"Hi Kavya, ..."}]}

curl -X POST $APP/api/eval/conversations/conv_.../messages \
  -H 'content-type: application/json' -d '{"text":"tomorrow evening"}'
# {"messages":[{"text":"Just to confirm: ..."}]}
```

They use the same code as the customer chat. Only the TMS key differs, and each key has its own data and rate limit. The answer comes after all TMS writes have finished. After STOP, `messages` is empty.

## Tests

| Command | What it checks |
|---|---|
| `npm test` | 161 tests. Includes 25 parallel bookings against a fake TMS that fails 25% of requests and loses 40% of write responses: every shipment is booked exactly once |
| `npm run eval` | The 300 sample conversations, offline. Add `-- --llm` to include the LLM |
| `npm run smoke -- https://your-app` | Eight customers through the test hooks against the real sandbox, then checks the TMS |

**Eval result: 300 of 300 with rules only.** Read this with care. The rules were written after reading the samples, so it shows that nothing is broken, not how well the agent handles new wording. For that, four batches of new messages were written with typos, negations, relative dates, changes of mind and mixed requests. **These are first-try results, before any fix:**

| Batch | Played on | Right at once | What went wrong |
|---|---|---|---|
| 1 | Rules only | 59 of 61 | "H.No. 12/3" was split at the dots. The other was a wrong expectation in the test |
| 2 | Rules only | 39 of 42 | Two ways of saying STOP, and "mrng" for morning |
| 3 | Live app with LLM, hard messages only | 10 of 16 | The rules were too sure of long messages such as "kal shaadi me hu, uske agle din", so the LLM was never asked |
| 4 | Live app with LLM, after that fix | 16 of 18 | A label ended up in an address, and an annoyed customer was opted out |

All of them are fixed, and most are now permanent tests in [eval/hard_cases.ts](eval/hard_cases.ts). The fair expectation for new, awkward wording is batch 4: about 9 in 10. The agent reads every change back before saving it, so a misread day can still be corrected by the customer. The same author wrote the rules and these messages, so real customer messages are still the better test.

The sample conversations never need the LLM, so the 300 of 300 says nothing about it. Batches 3 and 4 do use it.

**Cost:** about ₹0.25 per rescued shipment on the sample set. This is almost all WhatsApp fees, assumed at ₹0.15 per template. Each message that needs the LLM adds about ₹0.19 with GPT-4o. The limit from the kick-off call was ₹10.

## AI usage log

| Tool | Used for |
|---|---|
| Claude Code | Most of the code, tests and documents were written with Claude Code, working from the brief, the kick-off transcript and tests against the TMS sandbox |
| OpenAI GPT-4o (on Azure) | Used by the running app to read messages the rules are unsure about. It only gets masked text |

Decisions that shaped the build, and what led to them:
- **A new idempotency key for each decision, not each shipment.** A sandbox test showed that the TMS replays the first result for a known key, even when the request body is different.
- **Reading the NDR feed backwards.** A sandbox test showed that closing an NDR moves later rows to earlier pages.
- **A longer deadline for background reads.** Found in a live run: the page sweep gave up just before the rate limit window opened again.
- **Rules must admit when they are unsure.** Found by playing hard messages on the live app (batch 3 above).
- **The LLM reads and code decides.** This follows from "do not offer discounts" and "no addresses in AI logs".
