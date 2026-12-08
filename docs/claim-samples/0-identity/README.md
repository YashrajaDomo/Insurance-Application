# KYC sample documents (fictional)

Identity documents for **step 1 of the guided claim**. Generated on 2026-12-03 by
`node scripts/claim-samples/generate.mjs`. Every person, number and authority is fictional and every file is
stamped *SPECIMEN*.

## Before you test

Sign in as `carol.client@insure.local`, open **Profile** and save:

- Full name: **Carol Client**
- Date of birth: **1990-04-15**

The identity check compares the ID with these two details. Then go to **Claims → New claim → Start a new claim**
and drop one file at the *Verify your identity* step. You can start a new claim for each file, or remove the file
and upload another.

## What each file should do

| File | Kind | Expected result in the chat | Why |
|---|---|---|---|
| `valid-passport.pdf` | Passport (PDF, with machine-readable zone) | **Identity verified** | Name, date of birth and expiry all match |
| `valid-national-id-card.pdf` | National ID card (PDF) | **Identity verified** | Same |
| `valid-driving-licence-photo.png` | Phone photo of a driving licence (PNG) | **Identity verified** | Same, read from an image |
| `fail-expired-passport.pdf` | Passport, expired 45 days ago | **Some details did not match** ("expired") | Expiry check fails |
| `fail-wrong-name-id-card.pdf` | ID card for *Dave Client* | **Some details did not match** | Name check fails |
| `fail-wrong-date-of-birth-id-card.pdf` | ID card, born 1987-11-23 | **Some details did not match** | Date-of-birth check fails |
| `retry-blurry-licence-photo.png` | Unreadably blurred licence photo | Asks for **a sharper photo** | The reader cannot read it |
| `retry-not-an-id-electricity-bill.pdf` | Electricity bill | Asks for **a passport, licence or ID card** | Not an identity document |

A *fail* result does not stop the claim: you can carry on, and the admin sees the identity check on the claim
(Claims → the claim → AI assessment → Identity) and can review it with a reason that is written to the audit log.
If the profile has no name or date of birth, a valid ID gives **ID received / Needs manual review** instead.
Without the AI reader configured, every upload gives **ID received** and an admin checks the ID by hand.
