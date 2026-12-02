// Sample knowledge-base content, part 1: the three policy wordings (health, life, motor).
// FICTIONAL: Northstar Assurance and every product, amount and rule below are invented for demos and tests.
// Facts shared with other documents (waiting periods, grace periods, deadlines) are kept identical everywhere.

export const COMPANY = 'Northstar Assurance (Sample)';
export const SUPPORT =
  'Support line 1-800-555-0142 (fictional) · support@northstar.example · Northstar web app';

export const healthPolicy = {
  id: 'NSA-KB-001',
  file: '01-health-insurance-policy.pdf',
  title: 'Health Insurance Policy — HealthGuard Plus',
  category: 'health',
  description:
    'Policy wording of the fictional HealthGuard Plus health plan: plans, benefits, conditions and definitions.',
  version: '2026.1',
  sections: [
    {
      heading: '1. About this policy',
      paragraphs: [
        'HealthGuard Plus is an individual and family health insurance plan issued by Northstar Assurance (Sample). It reimburses or settles directly the reasonable and customary costs of medically necessary treatment that you receive as an inpatient in a hospital, together with the pre- and post-hospitalisation expenses and day-care procedures described in this wording.',
        'This document, your policy schedule and any endorsements together form the contract. If anything in this wording differs from your policy schedule, the schedule applies. Amounts in this document are in US dollars (USD).',
      ],
    },
    {
      heading: '2. Plans and sums insured',
      paragraphs: [
        'HealthGuard Plus is offered in three plans. The sum insured is the maximum we pay for all claims in one policy year, per insured person (individual cover) or for the whole family (family floater cover).',
      ],
      table: {
        headers: ['Benefit', 'Silver', 'Gold', 'Platinum'],
        rows: [
          ['Annual sum insured', '$50,000', '$100,000', '$250,000'],
          ['Room rent limit per day', '$150 (semi-private)', '$300', 'Single private room'],
          ['ICU charges per day', 'Up to $300', 'Up to $600', 'Actual charges'],
          ['Pre-hospitalisation expenses', '30 days', '30 days', '60 days'],
          ['Post-hospitalisation expenses', '60 days', '60 days', '90 days'],
          ['Road ambulance per hospitalisation', '$250', '$250', '$500'],
          ['Maternity benefit', 'Not covered', '$3,000', '$6,000'],
          ['Annual preventive health check-up', 'Not covered', '$150', '$300'],
        ],
      },
    },
    {
      heading: '3. What is covered',
      paragraphs: [
        'Subject to the waiting periods, exclusions and limits in this policy, we cover the following when they are medically necessary and prescribed by a registered medical practitioner:',
      ],
      bullets: [
        'Inpatient hospitalisation for at least 24 consecutive hours: room, boarding and nursing charges up to the room rent limit of your plan.',
        'Intensive care unit (ICU) charges up to the ICU limit of your plan.',
        'Surgeon, anaesthetist, consultant and specialist fees.',
        'Anaesthesia, blood, oxygen, operating theatre charges, surgical appliances, medicines and drugs used during the hospital stay.',
        'Diagnostic tests (laboratory, X-ray, MRI, CT scan) performed during the hospital stay.',
        'Pre-hospitalisation expenses (consultations, tests, medicines) incurred for the same condition in the period before admission shown in the plan table.',
        'Post-hospitalisation expenses for the same condition in the period after discharge shown in the plan table.',
        'Day-care procedures that need less than 24 hours of hospitalisation because of technological advances, such as cataract surgery, chemotherapy, radiotherapy, dialysis, lithotripsy and tonsillectomy.',
        'Road ambulance to the nearest hospital able to treat the emergency, up to the plan limit.',
        'Organ donor expenses for harvesting the organ when the insured person is the recipient, up to 10% of the sum insured.',
        'Domiciliary (home) treatment for more than 3 days when the patient cannot be moved to hospital or no hospital bed is available, up to 10% of the sum insured.',
      ],
    },
    {
      heading: '4. Room rent and proportionate deduction',
      paragraphs: [
        'If you choose a room with a daily rent higher than the limit of your plan, all associated hospital charges (except medicines, consumables and implants) are paid in the same proportion as the room rent limit bears to the actual room rent.',
        'Example: under the Silver plan (limit $150 per day) you choose a room costing $200 per day. The ratio is 150 / 200 = 75%. If the associated charges are $8,000, we pay $6,000 of them; medicines and implants are paid in full subject to the sum insured.',
      ],
    },
    {
      heading: '5. Waiting periods',
      paragraphs: [
        'Waiting periods apply from the first policy start date and are reduced only by continuous renewal with us (or portability from another insurer, see the Premium, Renewal and Cancellation Guidelines).',
      ],
      table: {
        headers: ['Waiting period', 'Duration', 'Applies to'],
        rows: [
          ['Initial waiting period', '30 days', 'All illnesses. Accidents are covered from day one.'],
          [
            'Specific illnesses',
            '24 months',
            'Cataract, hernia, joint replacement, kidney stones, sinusitis, piles, varicose veins and similar listed conditions.',
          ],
          [
            'Pre-existing diseases',
            '36 months',
            'Any condition diagnosed or treated in the 48 months before the first policy start date.',
          ],
          ['Maternity', '24 months', 'Gold and Platinum plans only.'],
        ],
      },
    },
    {
      heading: '6. Co-payment and deductible',
      bullets: [
        'A 10% co-payment applies to every claim if the insured person was 61 years or older when first insured.',
        'A 20% co-payment applies to planned (non-emergency) treatment at a hospital outside the Northstar network.',
        'You may choose an optional annual deductible of $500 for a lower premium; we then pay only the amount above $500 per policy year.',
      ],
    },
    {
      heading: '7. Cashless and reimbursement claims',
      paragraphs: [
        'Cashless: at a Northstar network hospital the hospital sends a pre-authorisation request to us. For planned admissions the request must reach us at least 48 hours before admission; for emergencies within 24 hours of admission. We answer pre-authorisation requests within 6 hours of receiving complete information.',
        'Reimbursement: if you pay the hospital yourself, submit the claim in the Northstar app (Claims → New claim) with the required documents within 30 days of discharge. Post-hospitalisation bills can be submitted within 30 days after the post-hospitalisation period ends.',
        'The detailed steps are in the Health Insurance Claim Procedures document, and the list of documents in Required Documents for Insurance Claims.',
      ],
    },
    {
      heading: '8. General conditions',
      bullets: [
        'Disclosure: you must disclose all material facts, including pre-existing conditions, when you apply and at each renewal. Non-disclosure can lead to a claim being declined or the policy being cancelled.',
        'Free-look period: you may cancel a new policy within 15 days of receiving it and get a refund of the premium, minus the cost of any pre-policy medical tests and stamp duty.',
        'Renewal: the policy is renewable for life, provided the premium is paid before the end of the grace period. Renewal is never refused because of claims made.',
        'Grace period: 30 days for annual, half-yearly and quarterly payments; 15 days for monthly payments. Claims for treatment during the grace period are settled only after the overdue premium is received.',
        'Fraud: if a claim is fraudulent in any respect, all benefits for that claim are forfeited and the policy may be cancelled.',
        'Grievances: contact support first; if you are not satisfied within 15 days, ask for your complaint to be escalated to the Northstar Grievance Officer.',
      ],
    },
    {
      heading: '9. Definitions',
      bullets: [
        'Hospital: an institution with at least 10 inpatient beds, qualified nursing staff 24 hours a day, an operating theatre and daily patient records.',
        'Network hospital: a hospital that has an agreement with Northstar for cashless treatment.',
        'Pre-existing disease: any condition, ailment or injury diagnosed by a physician, or for which medical advice or treatment was received, within 48 months before the first policy start date.',
        'Policy year: the 12-month period starting on the policy start date or its anniversary.',
        'Medically necessary: treatment that is required for the medical management of the illness or injury, follows accepted medical standards and is not primarily for convenience.',
      ],
    },
    {
      heading: '10. Frequently asked questions',
      faq: [
        [
          'Is outpatient (OPD) treatment covered?',
          'No. Consultations and medicines that do not lead to a hospitalisation are not covered, except as pre- or post-hospitalisation expenses or the annual health check-up on Gold and Platinum.',
        ],
        [
          'Can I add my family later?',
          'Spouse and children can be added at renewal, or within 90 days of marriage or birth. New members serve their own waiting periods.',
        ],
        [
          'What happens if I use up the sum insured?',
          'Further claims in that policy year are not paid. The sum insured is restored in full at the next renewal.',
        ],
        [
          'Does a claim increase my premium?',
          'No. HealthGuard Plus premiums depend on age band and plan, not on the number of claims.',
        ],
      ],
    },
  ],
};

export const lifePolicy = {
  id: 'NSA-KB-002',
  file: '02-life-insurance-policy.pdf',
  title: 'Life Insurance Policy — LifeSecure Term',
  category: 'life',
  description:
    'Policy wording of the fictional LifeSecure Term plan: eligibility, death benefit, riders, premiums and conditions.',
  version: '2026.1',
  sections: [
    {
      heading: '1. About this policy',
      paragraphs: [
        'LifeSecure Term is a pure term life insurance plan from Northstar Assurance (Sample). If the life insured dies during the policy term while the policy is in force, we pay the sum assured to the nominee(s). There is no maturity or survival benefit: if the life insured survives the policy term, the policy ends without any payout.',
        'This wording, the policy schedule, the proposal form and any endorsements form the contract. Amounts are in US dollars (USD).',
      ],
    },
    {
      heading: '2. Eligibility',
      table: {
        headers: ['Parameter', 'Minimum', 'Maximum'],
        rows: [
          ['Entry age (last birthday)', '18 years', '65 years'],
          ['Age at end of policy term', '—', '80 years'],
          ['Policy term', '10 years', '40 years'],
          ['Sum assured', '$50,000', '$2,000,000 (higher amounts need special underwriting)'],
          ['Premium payment term', 'Single premium, 5, 10 years, or regular (equal to the policy term)', ''],
        ],
      },
    },
    {
      heading: '3. Death benefit',
      paragraphs: [
        'On the death of the life insured during the policy term, we pay the death benefit to the nominee(s) as a lump sum. The death benefit is the sum assured shown in the policy schedule, plus any rider benefits that apply.',
        'Optional income payout: at purchase you may choose to have 50% of the sum assured paid as a lump sum and the remaining 50% as equal monthly instalments over 10 years.',
      ],
    },
    {
      heading: '4. Optional riders',
      bullets: [
        'Accidental Death Benefit rider: an additional sum (up to $500,000, not more than the base sum assured) if death is caused solely by an accident and occurs within 180 days of the accident.',
        'Critical Illness rider: a lump sum on first diagnosis of one of 12 listed critical illnesses (including cancer of specified severity, heart attack, stroke with permanent symptoms, kidney failure requiring dialysis, major organ transplant and coronary artery bypass surgery), after a 90-day waiting period and if the life insured survives 30 days after diagnosis.',
        'Waiver of Premium rider: if the life insured suffers total and permanent disability due to an accident, all future premiums are waived and cover continues.',
      ],
    },
    {
      heading: '5. Premiums',
      paragraphs: [
        'Premiums depend on age, sum assured, policy term, smoking status, health and the riders chosen. Premiums are guaranteed for the whole premium payment term. Premiums can be paid annually, half-yearly, quarterly or monthly; see the Premium Payment, Renewal and Cancellation Guidelines for payment methods.',
        'Grace period: 30 days for annual, half-yearly and quarterly payments and 15 days for monthly payments. Cover continues during the grace period; if the life insured dies in the grace period, the unpaid premium is deducted from the death benefit.',
        'Lapse and revival: if the premium is not paid by the end of the grace period the policy lapses and no benefit is payable. A lapsed policy can be revived within 2 years of the first unpaid premium by paying all arrears with interest and providing satisfactory evidence of health.',
      ],
    },
    {
      heading: '6. Exclusions (summary)',
      paragraphs: [
        'The full list is in the Life Insurance Coverage and Exclusions document. In summary, no death benefit is paid if death results from:',
      ],
      bullets: [
        'Suicide within 12 months of the policy start date or revival date. In that case we refund 80% of the premiums paid (or the surrender value, if higher).',
        'Participation in a criminal act or riot.',
        'War, invasion or acts of foreign enemies, whether war is declared or not.',
        'Aviation other than as a fare-paying passenger on a licensed commercial airline.',
      ],
    },
    {
      heading: '7. Disclosure and contestability',
      paragraphs: [
        'You must answer every question in the proposal form truthfully and completely. Within the first 2 years of the policy (the contestability period) we may decline a claim or cancel the policy if a material fact was misstated or not disclosed. After 2 years the policy cannot be questioned on the grounds of misstatement, except for proven fraud.',
      ],
    },
    {
      heading: '8. Nomination and assignment',
      bullets: [
        'You must name at least one nominee who receives the death benefit. You can change nominees at any time during the policy term by sending a written request or using the Northstar app.',
        "If a nominee is a minor, you must also appoint an appointee who receives the benefit on the minor's behalf.",
        'The policy may be assigned (for example to a lender) by a written endorsement; the assignee then receives the benefit.',
      ],
    },
    {
      heading: '9. Free-look period and surrender',
      bullets: [
        'You may return a new policy within 15 days of receiving it for a refund of premiums paid, minus the cost of medical examinations, stamp duty and the risk premium for the days covered.',
        'Regular-premium term policies have no surrender value. Single-premium and limited-pay (5 or 10 year) policies acquire a surrender value after 2 full years of premiums.',
      ],
    },
    {
      heading: '10. Frequently asked questions',
      faq: [
        [
          'Is there a medical examination?',
          'Applicants above 45 years, or applying for a sum assured above $500,000, need a medical examination arranged and paid for by Northstar.',
        ],
        [
          'Do smokers pay more?',
          'Yes. Smoker rates apply to anyone who used tobacco or nicotine products in the 12 months before applying.',
        ],
        [
          'Can I increase the sum assured later?',
          'Yes, at marriage or the birth of a child, by up to 50% of the original sum assured, without new medical evidence, within 6 months of the event.',
        ],
        [
          'How long does a death claim take?',
          'We decide within 30 days of receiving all required documents; if an investigation is needed, within 90 days. See the Life Insurance Claim Procedures.',
        ],
      ],
    },
  ],
};

export const motorPolicy = {
  id: 'NSA-KB-003',
  file: '03-motor-insurance-policy.pdf',
  title: 'Motor Insurance Policy — Standard Auto',
  category: 'motor',
  description:
    'Policy wording of the fictional Standard Auto motor policy: coverages, deductibles, no-claim bonus and conditions.',
  version: '2026.1',
  sections: [
    {
      heading: '1. About this policy',
      paragraphs: [
        'Standard Auto is a private car insurance policy from Northstar Assurance (Sample). It protects you against legal liability to third parties and, if you choose them, against loss of or damage to your own vehicle. The coverages you bought are listed in your policy schedule; Third-party liability is always included.',
        'Amounts are in US dollars (USD). The policy covers a private car used for social, domestic and pleasure purposes and for commuting. Use for hire or reward (including ride-hailing and delivery) needs a separate commercial endorsement.',
      ],
    },
    {
      heading: '2. Coverages',
      table: {
        headers: ['Coverage', 'What it pays for', 'Limit', 'Deductible'],
        rows: [
          [
            'Third-party liability (always included)',
            'Bodily injury and property damage you cause to others',
            '$100,000 per accident',
            'None',
          ],
          [
            'Collision',
            'Damage to your car from collision or overturning',
            'Market value of the car',
            '$500 per claim',
          ],
          [
            'Comprehensive',
            'Theft, fire, flood, storm, vandalism, falling objects, animal strikes and glass',
            'Market value of the car',
            '$250 per claim',
          ],
          [
            'Roadside assistance',
            'Towing up to 50 miles, battery jump-start, flat tyre change, fuel delivery, lock-out help',
            '4 call-outs per year',
            'None',
          ],
        ],
      },
    },
    {
      heading: '3. Insured declared value (market value)',
      paragraphs: [
        "The market value of your car is fixed at the start of each policy year from the manufacturer's listed price less depreciation: 5% for cars up to 6 months old, 15% up to 1 year, 20% up to 2 years, 30% up to 3 years, 40% up to 4 years and 50% up to 5 years. Cars older than 5 years are valued by agreement.",
        'For a total loss or theft we pay the market value less the deductible. A vehicle is a constructive total loss when the repair cost exceeds 75% of its market value.',
      ],
    },
    {
      heading: '4. Depreciation on parts',
      paragraphs: [
        'For partial losses under Collision and Comprehensive, depreciation applies to replaced parts: 50% on rubber, nylon and plastic parts, tyres and batteries; 30% on fibreglass components; 0% on glass. Metal parts depreciate with vehicle age from 0% (under 6 months) to 40% (over 5 years).',
      ],
    },
    {
      heading: '5. No-claim bonus (NCB)',
      paragraphs: [
        'If no own-damage claim was made in the previous policy year, you get a discount on the own-damage premium at renewal. The NCB is lost after a claim, except for glass-only and roadside assistance claims.',
      ],
      table: {
        headers: ['Claim-free years', '1', '2', '3', '4', '5 or more'],
        rows: [['NCB discount', '20%', '25%', '35%', '45%', '50%']],
      },
    },
    {
      heading: '6. Main exclusions (summary)',
      paragraphs: ['In summary, we do not pay for:'],
      bullets: [
        'Loss or damage while the car is driven by a person without a valid driving licence, or under the influence of alcohol or drugs.',
        'Racing, speed testing or rallies.',
        'Use for hire or reward without a commercial endorsement.',
        'Normal wear and tear, mechanical or electrical breakdown, and consequential loss (for example loss of use).',
        'Damage to tyres unless the car is damaged at the same time.',
        'Intentional damage by you or anyone driving with your permission.',
        'Loss or damage outside the United States and Canada.',
      ],
    },
    {
      heading: '7. Your duties after an accident or loss',
      bullets: [
        'Report the claim to Northstar within 48 hours (Claims → New claim in the Northstar app, or the support line).',
        'Report theft, vandalism and any accident involving injury to the police within 24 hours and obtain the police report (FIR) number.',
        'Do not admit liability or make any offer or payment to a third party without our written consent.',
        'Do not start repairs before our surveyor has inspected the car, except emergency measures to make the car safe or prevent further damage.',
        'Forward any legal notice, summons or letter received from a third party to us immediately.',
      ],
    },
    {
      heading: '8. General conditions',
      bullets: [
        'The premium must be paid before cover starts. There is no grace period for motor policies: if a renewal is not paid by the expiry date, cover stops and the car must be inspected before a new policy is issued.',
        'You must keep the car in a roadworthy condition and allow us to inspect it.',
        'Transfer of ownership: the third-party cover transfers with the car; own-damage cover transfers only if the new owner applies within 14 days.',
        'Cancellation by you is possible at any time; refunds are described in the Premium Payment, Renewal and Cancellation Guidelines.',
      ],
    },
    {
      heading: '9. Frequently asked questions',
      faq: [
        [
          'Is a rental car covered while mine is repaired?',
          'No. Loss of use is a consequential loss and is excluded. Roadside assistance covers towing only.',
        ],
        [
          'Does a windscreen claim affect my no-claim bonus?',
          'No. Glass-only claims under Comprehensive do not reduce your NCB.',
        ],
        [
          'Who may drive my car?',
          'Anyone with a valid licence driving with your permission, subject to the exclusions. Drivers under 25 have an additional $250 deductible on Collision claims.',
        ],
        [
          'Is my car covered when parked?',
          'Yes, Comprehensive covers theft, fire, vandalism and weather damage while parked.',
        ],
      ],
    },
  ],
};
