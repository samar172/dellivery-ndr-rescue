# Discovery note: NDR rescue pilot

Sources: the client brief (Ritu Malhotra), the kick-off call (Ritu, Karan from the TMS team, Fatima from the NDR desk), 2,000 NDR events, 300 sample conversations, and tests against the TMS sandbox.

## The problem

About 18% of cash-on-delivery orders fail on the first attempt. Forty people call those customers from a spreadsheet and reach about 35% of them, usually after the courier has already marked the parcel for return. Each return costs the brand ₹150 to ₹200, and brands are leaving over it.

**The main problem is time and reach, not persuasion.** In the 2,000 events, only 13% are refusals. The other 87% are a missed courier, a bad address, a wish for another day, or no cash at home. A short chat can fix all of these.

| Failure reason | Share | What fixes it |
|---|---|---|
| Not reachable | 38% | A new day and slot |
| Address issue | 23% | House number, landmark, correct pincode |
| Asked for later | 14% | A day and slot |
| Refused or "not ordered" | 13% | Confirm the return quickly, do not argue |
| Cash not ready | 12% | Online payment, or a new day |

## Users

- **Customers.** They write in English, Hinglish, Hindi script or Tamil. In 31% of events the TMS has no language, so the agent has to guess and then follow the customer.
- **NDR desk (Fatima, 40 people).** They should only handle what a chat cannot, and must be able to take over any conversation.
- **Ops head (Ritu).** She wants to see every conversation, the rescue rate and the cost per rescued parcel.
- **Couriers.** They see only what is in the TMS. A double booking gets them penalised.

## Today and with the pilot

| Today | Pilot |
|---|---|
| Failure appears in a spreadsheet | Agent reads the TMS feed every minute |
| Someone calls, usually after the parcel is marked for return | Customer gets a chat message within minutes, in their language |
| 65% are never reached | One reminder, then the desk gets the case |
| Result typed in by hand | Confirmed result is written to the TMS once, with a timeline |

## Success metrics

| Metric | Now | Goal (4 weeks) | How we measure it |
|---|---|---|---|
| RTO rate, pilot brands | 31% | below 24% | Returns ÷ shipped COD orders, against brands not in the pilot |
| Re-attempt success | not known | above 70% | Delivered ÷ re-attempts booked by the agent |
| Median time to resolve | not known | under 2 hours | First message to TMS update |
| First message after failure | not known | under 30 minutes | Failure time to first message |
| Cost per rescued parcel | not known | under ₹10 | Messages + LLM ÷ parcels rescued |

**Limits that must stay at zero:** double bookings, messages after STOP, promises about money.

**Week 1 of a real rollout:** I would measure wrong reschedules (a sample of 50 a day, read by the desk), the reply rate by language, the share handed to the desk, and re-attempts that were booked but not delivered. The last one matters most: a booked slot is only a rescue if the parcel arrives.

## Scope

**In:** the five failure reasons, four languages, new slot, address correction with a pincode check, switch to prepaid, return, STOP, one reminder, TMS write-back, timeline, console with takeover, rules per brand.

**Out, and why**
- *Real WhatsApp.* Template approval and business verification take longer than five days. The web chat has the same message flow, so only the channel changes.
- *Voice calls.* Text has to work first. Customers who do not answer go to the desk, who call today anyway.
- *Failures older than 24 hours.* These are usually already marked for return. The desk keeps them.
- *Refund and price questions.* No one may promise money, so the agent declines and moves on.

## Risks

| Risk | What we do |
|---|---|
| The TMS loses the answer to a successful write, and a retry books twice | Each decision is saved first and has its own idempotency key, which every retry reuses |
| A wrong reschedule annoys the customer and the courier | Nothing is written until the customer confirms the exact day and slot |
| Personal data reaches the LLM | Addresses are read on our server only. Names, phones and pincodes are masked. The console shows what was sent |
| The agent offers a discount | All commitments are fixed texts. The desk's own messages are checked too |
| STOP is missed | Fixed rules in four languages decide it, not the LLM. It also works while a person has taken over |
| The LLM is slow or down | The rules engine carries on alone |

## Open questions for Dellivery

1. When exactly does a courier mark a parcel for return? That sets the real deadline for reaching a customer.
2. After an address fix with no day chosen, may we book the next free slot? For now we ask, then pass it to the desk.
3. Can the TMS send us "delivered"? Without it we can count bookings, not deliveries.
4. Is STOP for one brand or for all of Dellivery? We treat it as all brands.
