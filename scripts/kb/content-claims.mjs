// Sample knowledge-base content, part 3: claim procedures (health, life, motor). FICTIONAL.
// Steps mirror the Northstar app's real claim workflow: submitted -> under_review -> approved/rejected -> paid.

const APP_STATUSES = {
  heading: 'Claim statuses in the Northstar app',
  table: {
    headers: ['Status', 'Meaning'],
    rows: [
      ['Submitted', 'We received your claim. You can still add evidence and edit details.'],
      ['Under review', 'An assessor is assigned and is reviewing the claim and documents.'],
      ['Approved', 'The claim is accepted; the approved amount is shown and the payout is being sent.'],
      ['Rejected', 'The claim is declined; the decision note explains why.'],
      ['Paid', 'The payout has been sent to your bank account.'],
    ],
  },
};

export const healthClaims = {
  id: 'NSA-KB-006',
  file: '06-health-insurance-claim-procedures.pdf',
  title: 'Health Insurance Claim Procedures',
  category: 'health',
  description: 'How to make cashless and reimbursement claims under HealthGuard Plus, with timelines.',
  version: '2026.1',
  sections: [
    {
      heading: '1. Two ways to claim',
      paragraphs: [
        'Under the HealthGuard Plus plan of Northstar Assurance (Sample) you can claim in two ways. With a cashless claim, the Northstar network hospital bills us directly and you pay only items that are not covered. With a reimbursement claim, you pay the hospital first and then claim the money back from us.',
      ],
    },
    {
      heading: '2. Cashless claim at a network hospital',
      numbered: [
        "Check that the hospital is in the Northstar network (support line or the hospital's insurance desk).",
        'Show your Northstar health card or policy number and a photo ID at the hospital insurance desk.',
        'The hospital sends us the pre-authorisation request: at least 48 hours before a planned admission, or within 24 hours of an emergency admission.',
        'We approve, query or decline the request within 6 hours of receiving complete information. If the treatment changes, the hospital sends an enhancement request.',
        'At discharge the hospital sends the final bill; we approve the final amount within 3 hours. You pay any non-covered items, co-payment and deductible directly to the hospital.',
        'Keep copies of the discharge summary and bills for post-hospitalisation claims.',
      ],
    },
    {
      heading: '3. Reimbursement claim',
      numbered: [
        'Tell us about the hospitalisation within 48 hours of an emergency admission, or 7 days before a planned one (support line or Northstar app).',
        'After discharge, open the Northstar app, go to Claims → New claim, choose your health policy and coverage, enter the incident (admission) date, the amount claimed and a short description.',
        'Upload the required documents as claim evidence (PDF, PNG or JPEG, up to 10 MB each). The full list is in Required Documents for Insurance Claims.',
        'Submit the claim within 30 days of discharge. Post-hospitalisation bills can be submitted as a separate claim within 30 days after the post-hospitalisation period ends.',
        'An assessor reviews the claim (status Under review). We may ask for more information; reply within 15 days.',
        'We decide within 15 working days of receiving all documents. Approved amounts are paid to your bank account within 7 working days of approval.',
      ],
    },
    { ...APP_STATUSES, heading: '4. ' + APP_STATUSES.heading },
    {
      heading: '5. Timelines at a glance',
      table: {
        headers: ['Step', 'Deadline'],
        rows: [
          ['Pre-authorisation request (planned)', 'At least 48 hours before admission'],
          ['Pre-authorisation request (emergency)', 'Within 24 hours of admission'],
          ['Our answer to pre-authorisation', 'Within 6 hours of complete information'],
          ['Reimbursement claim submission', 'Within 30 days of discharge'],
          ['Our decision', 'Within 15 working days of complete documents'],
          ['Payment after approval', 'Within 7 working days'],
        ],
      },
    },
    {
      heading: '6. Common reasons for delay or rejection',
      bullets: [
        'Missing discharge summary or itemised final bill.',
        'Treatment during a waiting period, or for an excluded condition.',
        'Hospitalisation only for tests with no active treatment.',
        'Claim submitted after 30 days without a valid reason for the delay.',
        'Non-disclosure of a pre-existing disease.',
      ],
    },
    {
      heading: '7. Frequently asked questions',
      faq: [
        [
          'Can I convert a rejected cashless request into a reimbursement claim?',
          'Yes. A declined pre-authorisation is not a final claim decision; you may pay the hospital and submit a reimbursement claim with full documents.',
        ],
        [
          'Can my agent submit the claim for me?',
          'Yes. Your assigned agent can file the claim and upload evidence on your behalf in the Northstar app.',
        ],
        [
          'What if I disagree with the decision?',
          'Contact support within 30 days of the decision to request a review; include any additional medical evidence.',
        ],
      ],
    },
  ],
};

export const lifeClaims = {
  id: 'NSA-KB-007',
  file: '07-life-insurance-claim-procedures.pdf',
  title: 'Life Insurance Claim Procedures',
  category: 'life',
  description: 'How nominees claim the LifeSecure Term death benefit and rider benefits, with timelines.',
  version: '2026.1',
  sections: [
    {
      heading: '1. Who can claim',
      paragraphs: [
        'The death benefit of a LifeSecure Term policy from Northstar Assurance (Sample) is paid to the nominee(s) named in the policy, to the appointee if a nominee is a minor, or to the assignee if the policy was assigned. If no valid nominee exists, the benefit is paid to the legal heirs on production of a succession certificate.',
      ],
    },
    {
      heading: '2. Death claim: step by step',
      numbered: [
        "Inform Northstar of the death as soon as possible and in any case within 90 days, through the support line, the Northstar app or the life insured's agent. Give the policy number, the name of the life insured, the date and cause of death and the claimant's contact details.",
        'We register the claim and send a claim reference and the list of documents to provide.',
        'Submit the claim form and the required documents (see Required Documents for Insurance Claims). Documents can be uploaded as claim evidence in the Northstar app (PDF, PNG or JPEG, up to 10 MB each).',
        'An assessor reviews the claim. If the death occurred within the first 2 years of the policy (contestability period) or was unnatural, we may carry out an investigation.',
        'We decide within 30 days of receiving all documents, or within 90 days if an investigation is needed. We explain any rejection in writing.',
        'Approved benefits are paid by bank transfer to the nominee within 7 working days of approval. Interest at the bank rate is added if we pay late.',
      ],
    },
    {
      heading: '3. Rider claims',
      bullets: [
        'Accidental Death Benefit: claimed together with the death claim; the police report and post-mortem report are required.',
        "Critical Illness: the life insured claims within 60 days of diagnosis, after surviving 30 days, with the specialist's diagnosis report and supporting test results.",
        'Waiver of Premium: claimed by the life insured with medical evidence of total and permanent disability; premiums are waived from the next due date after approval.',
        'Terminal illness: claimed by the life insured with certification by two specialists that life expectancy is under 12 months.',
      ],
    },
    { ...APP_STATUSES, heading: '4. ' + APP_STATUSES.heading },
    {
      heading: '5. Timelines at a glance',
      table: {
        headers: ['Step', 'Deadline'],
        rows: [
          ['Intimation of death', 'Within 90 days of death'],
          ['Decision (no investigation)', 'Within 30 days of complete documents'],
          ['Decision (with investigation)', 'Within 90 days of complete documents'],
          ['Payment after approval', 'Within 7 working days'],
        ],
      },
    },
    {
      heading: '6. Tips for a smooth claim',
      bullets: [
        'Keep the nominee details up to date and tell your nominees where the policy documents are kept.',
        'Make sure the name and date of birth on the death certificate match the policy records.',
        'Provide certified copies; we may ask to see originals.',
        'For deaths abroad, documents must be attested by the consulate.',
      ],
    },
    {
      heading: '7. Frequently asked questions',
      faq: [
        [
          'What if death is reported after 90 days?',
          'Late intimation does not by itself lead to rejection, but please explain the reason for the delay in the claim form.',
        ],
        [
          'Can the claim be paid if the policy was in the grace period?',
          'Yes. The unpaid premium is deducted from the death benefit.',
        ],
        [
          'Is the death benefit taxable?',
          'Tax treatment depends on your local law. Northstar does not give tax advice; please consult a tax adviser.',
        ],
      ],
    },
  ],
};

export const motorClaims = {
  id: 'NSA-KB-008',
  file: '08-motor-insurance-claim-procedures.pdf',
  title: 'Motor Insurance Claim Procedures',
  category: 'motor',
  description:
    'How to claim under the Standard Auto policy for accidents, theft, glass and third-party claims.',
  version: '2026.1',
  sections: [
    {
      heading: '1. At the scene of an accident',
      numbered: [
        'Stop, switch on hazard lights and make sure everyone is safe. Call emergency services if anyone is injured.',
        'Do not admit liability or agree to pay anyone.',
        'Take photographs of the vehicles, the damage, number plates, the road and any skid marks.',
        'Exchange names, addresses, phone numbers, licence and insurance details with the other driver(s) and note witnesses.',
        'Report the accident to the police within 24 hours if anyone is injured, if the other driver leaves without exchanging details, or for theft or vandalism. Note the police report (FIR) number.',
        'If the car cannot be driven, call Roadside assistance for towing (up to 50 miles) to the nearest Northstar network garage.',
      ],
    },
    {
      heading: '2. Own-damage claim (Collision or Comprehensive)',
      numbered: [
        'Report the claim within 48 hours: in the Northstar app go to Claims → New claim, choose your Standard Auto policy and the coverage (Collision or Comprehensive), enter the incident date, the estimated amount and what happened.',
        'Upload photos of the damage, the repair estimate and the other documents listed in Required Documents for Insurance Claims (PDF, PNG or JPEG, up to 10 MB each).',
        'Take the car to a Northstar network garage for cashless repair, or to a garage of your choice for a reimbursement claim.',
        'Our surveyor inspects the car within 3 working days of the claim being reported. Do not start repairs before the survey, except to make the car safe.',
        'After the survey we approve the repair estimate. Depreciation on parts and the deductible ($500 Collision, $250 Comprehensive) are deducted.',
        'Cashless: we pay the network garage directly and you pay the deductible and depreciation. Reimbursement: submit the final repair invoice and payment receipt; we pay within 7 working days of approval.',
      ],
    },
    {
      heading: '3. Theft claim',
      numbered: [
        'Report the theft to the police within 24 hours and obtain the FIR.',
        'Report the claim to Northstar within 48 hours and upload the FIR.',
        'Inform the vehicle registration authority of the theft.',
        'If the car is not recovered within 60 days, the police issue a non-traceable (untraced) report. Submit it with both original keys, the registration certificate and the signed transfer forms.',
        'We pay the market value of the car, less the $250 Comprehensive deductible, within 7 working days of approval.',
      ],
    },
    {
      heading: '4. Glass-only claim',
      paragraphs: [
        'Windscreen and window damage is covered under Comprehensive with no effect on your no-claim bonus. Report it in the app with a photo; a network glass partner can replace the glass at home or at work, usually within 2 working days.',
      ],
    },
    {
      heading: '5. Third-party claims against you',
      paragraphs: [
        'If someone claims that you caused injury or damage, do not negotiate or pay. Forward the notice, summons or letter to Northstar immediately and file a claim under Third-party liability with the police report. We handle the defence and settlement up to the $100,000 limit.',
      ],
    },
    {
      heading: '6. Claim statuses and timelines',
      table: {
        headers: ['Step', 'Deadline'],
        rows: [
          ['Report the claim to Northstar', 'Within 48 hours'],
          ['Police report (theft, injury, hit-and-run)', 'Within 24 hours'],
          ['Surveyor inspection', 'Within 3 working days of the report'],
          ['Theft settlement', 'After the untraced report (60 days), then 7 working days after approval'],
          ['Reimbursement payment', 'Within 7 working days of approval'],
        ],
      },
    },
    { ...APP_STATUSES, heading: '7. ' + APP_STATUSES.heading },
    {
      heading: '8. Frequently asked questions',
      faq: [
        [
          'Can I claim for a minor scratch?',
          'Yes, but if the repair cost is close to the $500 Collision deductible it may not be worth losing your no-claim bonus.',
        ],
        [
          'What if the other driver was at fault?',
          "Claim under your Collision cover; we recover the cost from the other driver's insurer and, if successful, refund your deductible and restore your NCB.",
        ],
        [
          'Will my premium increase after a claim?',
          'Your no-claim bonus is reset at the next renewal, except for glass-only and roadside assistance claims.',
        ],
      ],
    },
  ],
};
