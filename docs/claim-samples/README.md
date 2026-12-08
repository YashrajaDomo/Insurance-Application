# Sample claim documents (fictional)

Generated on 2026-12-03 by `node scripts/claim-samples/generate.mjs` for **Carol Client**
(`carol.client@insure.local`). Every issuer, person and number is fictional and every file is stamped *SAMPLE*.
Dates are relative to the generation day; **re-run the script on the day you test** so the incident date (today)
falls inside a policy bought today. Use **today** as the incident date in the claim chat.

How to test: sign in as Carol, buy and pay for a policy of the right product (admin approves it), then
*Claims → New claim*. **Step 1 is identity:** upload one of the `0-identity` files, e.g. `valid-passport.pdf` (save the name **Carol Client** and date of
birth **1990-04-15** in your profile first, so it matches; see `0-identity/README.md`). Then pick the policy and cover, and drop the files at the
**Supporting documents** step.
Afterwards sign in as `admin@insure.local` to see the AI recommendation on the claim and make the final decision.

| Folder | Policy / cover to buy | Description and amount to enter | Files to upload | What to expect |
|---|---|---|---|---|
| `0-identity` | step 1 of **every** claim | — | one valid-*.pdf/png (fail-* and retry-* to test the other outcomes) | valid: identity verified. fail: the claim continues, an admin reviews the identity. retry: the chat asks for another file (see `0-identity/README.md`) |
| `1-auto-collision` | Standard Auto, **COLLISION** | "A delivery van reversed into my parked car and damaged the rear bumper, tailgate and tail light." **$1,230** | repair-estimate.pdf, damage-photo.png, vehicle-registration.pdf, police-incident-report.pdf (optional) | All checklist items ticked; the AI reads the $1,230 total and recommends approve (admin decides) |
| `2-home-water-damage` | Home Plus, **DWELLING** | "A pipe burst in the bathroom and water came through the kitchen ceiling." **$2,416.70** | contractor-repair-estimate.pdf, ceiling-water-damage.png, emergency-plumber-receipt.pdf | Photo and estimate ticked; the quotation total is $2,416.70 (incl. 10% tax); the $240 receipt is part of it |
| `3-travel-medical` | Travel Basic, **MEDICAL** | "I slipped on a wet walkway abroad and broke my wrist; treated at a local clinic." **$1,625** | hospital-bill.pdf, medical-report.pdf, pharmacy-receipt.pdf | Bill and report ticked; total $1,575 + $50 pharmacy |
| `4-travel-baggage` | Travel Basic, **BAGGAGE** | "The airline damaged my suitcase and the laptop inside on my return flight." **$454** | airline-damage-report.pdf, replacement-receipt.pdf, damaged-suitcase.png | Receipt ticked; within the $2,000 baggage limit |
| `5-negative-cases` | add to any auto claim above | — | see below | Warnings the admin sees (the client only sees what to fix) |

Negative cases (`5-negative-cases`):

- **blurry-photo.png**: too blurred to read. The chat asks for a clearer copy.
- **estimate-wrong-name.pdf**: issued to *Dave Client*. The name check warns the admin.
- **estimate-old-date.pdf**: dated 120 days before the incident. The date check warns.
- **estimate-low-amount.pdf**: totals $135. Claim $5,000 with it as the only estimate and the amount check warns.
- **unrelated-gym-membership.pdf**: not claim evidence. It is classified as *other*, and the checklist still asks for the real documents.

All files are PDF or PNG and under 10 MiB, as the upload accepts. Theft, health and life samples aren't included: the seeded products have no theft cover
(Comprehensive uses the damage checklist) and no health or life products.
