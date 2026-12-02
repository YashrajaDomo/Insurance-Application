// Sample knowledge-base content, part 4: required claim documents; premium, renewal and cancellation. FICTIONAL.

export const requiredDocuments = {
  id: 'NSA-KB-009',
  file: '09-required-documents-for-insurance-claims.pdf',
  title: 'Required Documents for Insurance Claims',
  category: 'general',
  description: 'Checklists of documents needed for health, life and motor claims, and how to upload them.',
  version: '2026.1',
  sections: [
    {
      heading: '1. How to send documents',
      paragraphs: [
        'Upload documents to your claim in the Northstar app (open the claim, then Evidence → Add evidence). Each file can be a PDF, PNG or JPEG of up to 10 MB. Photos must be sharp and show the whole page. We may ask to see original documents. Your assigned agent can upload documents for you.',
      ],
    },
    {
      heading: '2. Documents for every claim',
      bullets: [
        'Completed and signed claim form (for claims filed in the app, the online claim replaces the form unless we ask for it).',
        'Photo ID of the claimant (passport, driving licence or national ID card).',
        'Policy number or a copy of the policy schedule.',
        'Bank account details for the payout: a cancelled cheque or a bank statement showing the account holder name.',
      ],
    },
    {
      heading: '3. Health insurance claims (HealthGuard Plus)',
      table: {
        headers: ['Document', 'Cashless', 'Reimbursement'],
        rows: [
          ['Health card / policy number and photo ID', 'Required', 'Required'],
          ['Pre-authorisation form (filled by the hospital)', 'Required', '—'],
          ['Discharge summary', 'Hospital sends', 'Required (original or certified copy)'],
          ['Itemised final hospital bill and payment receipt', 'Hospital sends', 'Required'],
          ["Doctor's prescriptions and pharmacy bills", '—', 'Required'],
          ['Investigation reports (lab, X-ray, scans)', 'Hospital sends', 'Required'],
          ['Implant invoice / sticker (if any)', 'Hospital sends', 'Required'],
          ['Police report (FIR) or medico-legal certificate', 'For accidents', 'For accidents'],
          ['Pre/post-hospitalisation bills with prescriptions', '—', 'Required for those expenses'],
        ],
      },
    },
    {
      heading: '4. Life insurance claims (LifeSecure Term)',
      table: {
        headers: ['Document', 'Natural death', 'Unnatural / accidental death'],
        rows: [
          ['Death certificate issued by the local authority', 'Required', 'Required'],
          ['Policy document or schedule', 'Required', 'Required'],
          ['Claimant (nominee) photo ID and proof of relationship', 'Required', 'Required'],
          [
            "Medical records / attending physician's statement and hospital discharge or death summary",
            'Required',
            'If treated',
          ],
          ['Police report (FIR) and final police investigation report', '—', 'Required'],
          ['Post-mortem report', '—', 'Required'],
          ['Newspaper cutting (if reported)', '—', 'If available'],
          ['Succession certificate (only if there is no valid nominee)', 'If applicable', 'If applicable'],
          [
            'Specialist diagnosis and test reports (Critical Illness rider)',
            'For CI claims',
            'For CI claims',
          ],
        ],
      },
    },
    {
      heading: '5. Motor insurance claims (Standard Auto)',
      table: {
        headers: ['Document', 'Accident damage', 'Theft', 'Third-party'],
        rows: [
          ['Copy of the driving licence of the driver at the time', 'Required', '—', 'Required'],
          ['Vehicle registration certificate (RC)', 'Required', 'Required (original)', 'Required'],
          ['Photographs of the damage and the scene', 'Required', '—', 'Required'],
          ['Repair estimate from the garage', 'Required', '—', '—'],
          ['Final repair invoice and payment receipt', 'Reimbursement only', '—', '—'],
          ['Police report (FIR)', 'If injury, hit-and-run or vandalism', 'Required', 'Required'],
          ['Non-traceable (untraced) police report after 60 days', '—', 'Required', '—'],
          ['Both original keys', '—', 'Required', '—'],
          ['Letter to the registration authority reporting the theft', '—', 'Required', '—'],
          ['Legal notice or summons received', '—', '—', 'Required'],
        ],
      },
    },
    {
      heading: '6. Document tips',
      bullets: [
        'Names and dates must match the policy records; explain any difference (for example a change of name after marriage) with supporting proof.',
        'Documents in another language need a certified English translation.',
        'Keep your originals until the claim is paid; we may ask to see them.',
        'Missing documents are the most common reason for delays: check this list before submitting.',
      ],
    },
    {
      heading: '7. Frequently asked questions',
      faq: [
        ['Which file formats can I upload?', 'PDF, PNG and JPEG files of up to 10 MB each.'],
        [
          'Do I need to send originals by post?',
          'Not normally. We accept clear scans and photos, but we may ask to see originals for high-value or investigated claims.',
        ],
        [
          'Can I add documents after submitting the claim?',
          'Yes, while the claim status is Submitted you can add evidence in the app; later, send them through your agent or support.',
        ],
      ],
    },
  ],
};

export const premiumGuidelines = {
  id: 'NSA-KB-010',
  file: '10-premium-payment-renewal-and-cancellation-guidelines.pdf',
  title: 'Premium Payment, Renewal and Cancellation Guidelines',
  category: 'general',
  description:
    'Payment methods and frequencies, grace periods, renewal, no-claim bonus, free-look, cancellation and refunds.',
  version: '2026.1',
  sections: [
    {
      heading: '1. How to pay your premium',
      bullets: [
        'Online in the Northstar app: open Billing, choose the open invoice and pay by card. Card details are handled by our payment provider; Northstar never stores card numbers.',
        'Automatic debit: set up a recurring payment so each instalment is collected on the due date.',
        'Bank transfer using the invoice number as the payment reference.',
        'Your agent can explain invoices but cannot accept cash.',
      ],
      paragraphs: [
        'An invoice is issued when a policy is approved and before each renewal or instalment. A policy becomes active only after the first premium is paid.',
      ],
    },
    {
      heading: '2. Payment frequencies',
      table: {
        headers: ['Frequency', 'Available for', 'Loading on annual premium'],
        rows: [
          ['Annual', 'Health, Life, Motor', 'None'],
          ['Half-yearly', 'Health, Life', '2%'],
          ['Quarterly', 'Health, Life', '3%'],
          ['Monthly', 'Health, Life', '5%'],
        ],
      },
      paragraphs: [
        'Motor policies (Standard Auto) are paid annually in advance. Premium amounts shown on invoices are final; quotes in the app are estimates until the policy is approved by underwriting.',
      ],
    },
    {
      heading: '3. Grace periods and lapse',
      table: {
        headers: ['Product', 'Grace period', 'During the grace period', 'If still unpaid'],
        rows: [
          [
            'Health (HealthGuard Plus)',
            '30 days (15 days for monthly)',
            'Cover continues; claims are settled only after the overdue premium is received',
            'Policy lapses; waiting periods restart on a new policy',
          ],
          [
            'Life (LifeSecure Term)',
            '30 days (15 days for monthly)',
            'Cover continues; unpaid premium is deducted from any death benefit',
            'Policy lapses; can be revived within 2 years',
          ],
          [
            'Motor (Standard Auto)',
            'No grace period',
            '—',
            'Cover stops at expiry; vehicle inspection needed before new cover',
          ],
        ],
      },
    },
    {
      heading: '4. Renewal guidelines',
      bullets: [
        'We send a renewal notice and invoice at least 30 days before the renewal date by email and in-app notification.',
        'Check your details before renewing: address, vehicle use, nominees, and any new medical conditions (health) that must be disclosed.',
        'Health: lifelong renewability; renewal is never refused because of claims. Waiting periods already served are kept when you renew without a break.',
        'Health portability: when moving from another insurer, apply at least 45 days before your current renewal date to carry over waiting periods already served.',
        'Motor: renew before the expiry date to keep your no-claim bonus (up to 50%). The NCB is kept for up to 90 days after expiry, but the car is uninsured in the meantime.',
        'Life: term policies do not need renewal; simply keep paying the premium until the end of the premium payment term.',
        'You can change plan or sum insured at renewal; an increased health sum insured has new waiting periods for the increased part.',
      ],
    },
    {
      heading: '5. Free-look period',
      paragraphs: [
        'You can cancel a new Health or Life policy within 15 days of receiving the policy documents, for any reason. We refund the premium minus stamp duty, the cost of any medical examination and (for Life) the risk premium for the days covered. Motor policies have no free-look period.',
      ],
    },
    {
      heading: '6. Cancellation by you after the free-look period',
      paragraphs: [
        'You can cancel at any time in the app (Policies → your policy → Cancel) or through your agent. Cancellation takes effect on the date we receive the request, unless you choose a later date.',
      ],
      table: {
        headers: ['Policy in force for', 'Refund of annual premium (Health and Motor)'],
        rows: [
          ['Up to 1 month', '75%'],
          ['Up to 3 months', '50%'],
          ['Up to 6 months', '25%'],
          ['More than 6 months', 'No refund'],
        ],
      },
      bullets: [
        'No refund is due if a claim was paid during the current policy year.',
        'A $25 administration fee is deducted from motor refunds.',
        'Life: regular-premium term policies have no refund after the free-look period; single and limited-pay policies receive the surrender value after 2 years.',
      ],
    },
    {
      heading: '7. Cancellation by Northstar',
      paragraphs: [
        "We may cancel a policy only for fraud, misrepresentation or non-disclosure of material facts, or non-cooperation, giving 15 days' written notice. If there was no fraud, we refund the premium for the unexpired period on a pro-rata basis.",
      ],
    },
    {
      heading: '8. Refunds',
      bullets: [
        'Refunds go to the original payment method within 7 working days of the cancellation being processed.',
        'You receive a notification when the refund is completed; it also appears on the Billing page.',
        'Refunds of premiums paid by card cannot be redirected to a different card or account.',
      ],
    },
    {
      heading: '9. Frequently asked questions',
      faq: [
        [
          'I missed my due date. Am I still covered?',
          'Health and Life policies stay in force during the grace period (30 days, or 15 days for monthly payments). Motor policies have no grace period.',
        ],
        [
          'Can I switch from monthly to annual payments?',
          'Yes, at any renewal or policy anniversary; the annual frequency has no loading.',
        ],
        [
          'Will my health premium go up at renewal?',
          'Premiums can change when you move to a new age band or when rates are revised for everyone; they never increase because of your own claims.',
        ],
        [
          'How do I get a premium certificate for tax purposes?',
          'Ask your agent or Northstar support; it is sent by email within 2 working days.',
        ],
      ],
    },
  ],
};
