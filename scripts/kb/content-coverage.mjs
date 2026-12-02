// Sample knowledge-base content, part 2: coverage-and-exclusions guides (health, life). FICTIONAL.

export const healthCoverage = {
  id: 'NSA-KB-004',
  file: '04-health-insurance-coverage-and-exclusions.pdf',
  title: 'Health Insurance Coverage and Exclusions',
  category: 'health',
  description: 'Plain-language guide to what HealthGuard Plus covers and excludes, with worked examples.',
  version: '2026.1',
  sections: [
    {
      heading: '1. Purpose of this guide',
      paragraphs: [
        'This guide explains in plain language what the HealthGuard Plus health plan of Northstar Assurance (Sample) covers and what it does not. It complements the Health Insurance Policy wording, which is the legal document. Where they differ, the policy wording and your schedule apply.',
      ],
    },
    {
      heading: '2. Covered at a glance',
      table: {
        headers: ['Area', 'Covered?', 'Notes'],
        rows: [
          [
            'Hospital room and nursing',
            'Yes',
            'Up to the room rent limit of your plan (Silver $150, Gold $300, Platinum single private room).',
          ],
          ['ICU', 'Yes', 'Silver $300/day, Gold $600/day, Platinum actual charges.'],
          ['Surgery and doctor fees', 'Yes', 'Surgeon, anaesthetist and consultant fees during the stay.'],
          [
            'Day-care procedures',
            'Yes',
            'Treatment under 24 hours such as cataract, dialysis, chemotherapy.',
          ],
          ['Pre/post hospitalisation', 'Yes', '30/60 days (Silver, Gold), 60/90 days (Platinum).'],
          ['Ambulance', 'Yes', '$250 per hospitalisation ($500 on Platinum).'],
          ['Maternity', 'Gold, Platinum', 'After a 24-month waiting period; $3,000 / $6,000.'],
          [
            'Mental illness inpatient care',
            'Yes',
            'Same limits as any other illness when treated in a hospital.',
          ],
          [
            'Modern treatments',
            'Yes, capped',
            'Robotic surgery, immunotherapy and stem-cell therapy up to 25% of the sum insured.',
          ],
          [
            'Outpatient (OPD) consultations',
            'No',
            'Unless part of pre/post hospitalisation for a covered stay.',
          ],
        ],
      },
    },
    {
      heading: '3. Worked examples of covered claims',
      bullets: [
        'Appendicitis surgery: admitted through the emergency room, 3-day stay, Gold plan. Room, surgery, medicines and tests are covered. Follow-up consultations within 60 days of discharge are also covered.',
        'Cataract surgery as day-care: covered after the 24-month specific-illness waiting period, even though the stay is under 24 hours.',
        'Road accident in the first week of the policy: covered, because the 30-day initial waiting period does not apply to accidents.',
        'Dengue fever with 4-day admission in month 3: covered; the 30-day initial waiting period is over and dengue is not a pre-existing disease.',
      ],
    },
    {
      heading: '4. Permanent exclusions',
      paragraphs: ['HealthGuard Plus never pays for the following, whatever the plan:'],
      bullets: [
        'Cosmetic or aesthetic treatment and plastic surgery, unless needed to reconstruct after an accident, burn or cancer.',
        'Self-inflicted injury, attempted suicide, and treatment for alcohol or drug abuse.',
        'Injury from participation in hazardous sports (such as motor racing, parachuting, mountaineering above 5,000 metres) or from a criminal act.',
        'Experimental, unproven or investigational treatment.',
        'Dental treatment, spectacles, contact lenses and hearing aids, unless dental treatment is needed because of an accident and requires hospitalisation.',
        'Infertility treatment, sterility treatment and surrogacy.',
        'Weight-loss (bariatric) surgery, except when the body mass index is 40 or more and other methods have failed, after the 24-month waiting period.',
        'Hospitalisation primarily for diagnostic tests with no active treatment.',
        'Rest cures, rehabilitation and convalescence not following a covered hospitalisation.',
        'War, nuclear or chemical contamination, and treatment outside the United States and Canada.',
        'Non-medical items such as toiletries, admission kits, diet charges, attendant charges and registration fees.',
      ],
    },
    {
      heading: '5. Time-bound exclusions (waiting periods)',
      table: {
        headers: ['Waiting period', 'Duration', 'Example'],
        rows: [
          [
            'Initial waiting period',
            '30 days from first start date',
            'Typhoid in week 2: not covered. Fracture from a fall in week 2: covered (accident).',
          ],
          ['Specific illnesses', '24 months', 'Knee replacement in year 1: not covered; in year 3: covered.'],
          [
            'Pre-existing diseases',
            '36 months',
            'Diabetes diagnosed before purchase: complications covered from year 4.',
          ],
          [
            'Maternity',
            '24 months',
            'Delivery in month 20: not covered; in month 26: covered (Gold, Platinum).',
          ],
        ],
      },
    },
    {
      heading: '6. Partly-paid items',
      bullets: [
        'Proportionate deduction when the room chosen is above the room rent limit (see the policy wording, section 4).',
        '10% co-payment if first insured at age 61 or older; 20% for planned treatment outside the network.',
        'Consumables (gloves, masks, syringes) are paid only on Platinum.',
      ],
    },
    {
      heading: '7. Frequently asked questions',
      faq: [
        [
          'Is COVID-19 or other pandemic illness covered?',
          'Yes, inpatient treatment for a pandemic illness is covered like any other illness, after the 30-day initial waiting period.',
        ],
        [
          'Are Ayurveda or homeopathy treatments covered?',
          'Inpatient AYUSH treatment in a government-recognised hospital is covered up to 20% of the sum insured.',
        ],
        [
          'Is a newborn covered?',
          'On Gold and Platinum with maternity cover, a newborn is covered from day 1 up to the maternity limit until the next renewal, when the baby must be added to the policy.',
        ],
        [
          'Are home nursing costs covered after discharge?',
          'Only as post-hospitalisation expenses for up to 14 days when prescribed by the treating doctor.',
        ],
      ],
    },
  ],
};

export const lifeCoverage = {
  id: 'NSA-KB-005',
  file: '05-life-insurance-coverage-and-exclusions.pdf',
  title: 'Life Insurance Coverage and Exclusions',
  category: 'life',
  description: 'What LifeSecure Term and its riders pay for, the exclusions, and examples.',
  version: '2026.1',
  sections: [
    {
      heading: '1. Purpose of this guide',
      paragraphs: [
        'This guide explains what the LifeSecure Term life insurance plan of Northstar Assurance (Sample) and its optional riders cover, and the circumstances in which no benefit is paid. The Life Insurance Policy wording and your policy schedule are the legal documents and prevail over this guide.',
      ],
    },
    {
      heading: '2. What is covered',
      table: {
        headers: ['Benefit', 'Paid when', 'Amount'],
        rows: [
          [
            'Death benefit',
            'Death of the life insured from any cause not excluded, during the policy term, with the policy in force',
            'Sum assured (lump sum, or 50% lump sum + 50% over 10 years)',
          ],
          [
            'Terminal illness benefit',
            'Diagnosis of a terminal illness with life expectancy under 12 months, certified by two specialists',
            '50% of the sum assured paid early (max $500,000); the rest on death',
          ],
          [
            'Accidental Death Benefit rider',
            'Death caused solely by an accident within 180 days of the accident',
            'Additional rider sum assured, up to $500,000',
          ],
          [
            'Critical Illness rider',
            'First diagnosis of one of 12 listed illnesses after 90 days, surviving 30 days',
            'Rider sum assured as a lump sum; the rider then ends',
          ],
          [
            'Waiver of Premium rider',
            'Total and permanent disability due to an accident',
            'All future premiums waived; cover continues',
          ],
        ],
      },
    },
    {
      heading: '3. Death from any cause',
      paragraphs: [
        'LifeSecure Term covers death from illness, accident or natural causes anywhere in the world, including death caused by a pandemic illness, subject only to the exclusions in section 4 and to the disclosure conditions. There is no waiting period for the base death benefit (other than for suicide).',
      ],
    },
    {
      heading: '4. Exclusions for the death benefit',
      bullets: [
        'Suicide: if the life insured dies by suicide within 12 months of the policy start date or of the latest revival date, we pay 80% of the premiums paid (or the surrender value if higher) instead of the sum assured.',
        'Misrepresentation or non-disclosure of a material fact within the first 2 years (contestability period): the claim may be declined and premiums refunded, except where fraud is proven.',
        'Death while committing a criminal act or taking part in a riot.',
        'War, invasion, hostilities, civil war or rebellion, and active service in any armed forces.',
        'Aviation other than as a fare-paying passenger on a licensed commercial airline.',
        'Nuclear, biological or chemical contamination caused by an act of terrorism.',
      ],
    },
    {
      heading: '5. Additional exclusions for the riders',
      bullets: [
        'Accidental Death Benefit: death from self-inflicted injury, intoxication by alcohol or drugs not prescribed by a doctor, hazardous sports or pursuits (racing, diving deeper than 30 metres, mountaineering, parachuting), or from an illness.',
        'Critical Illness: any listed illness diagnosed within the first 90 days, any illness that was pre-existing, HIV/AIDS-related illnesses and congenital conditions.',
        'Waiver of Premium: disability caused by self-inflicted injury, intoxication, hazardous sports, war or criminal acts.',
      ],
    },
    {
      heading: '6. Examples',
      bullets: [
        'Death from a heart attack in year 4 of a $500,000 policy: the nominee receives $500,000.',
        'Death in a car accident in year 2 with a $250,000 Accidental Death Benefit rider: the nominee receives the base sum assured plus $250,000.',
        'Death by suicide in month 8: the nominee receives 80% of the premiums paid, not the sum assured.',
        'Policy lapsed for non-payment and not revived: no benefit is payable.',
        'Death of a private pilot flying his own aircraft: excluded (aviation exclusion).',
      ],
    },
    {
      heading: '7. Frequently asked questions',
      faq: [
        [
          'Is death abroad covered?',
          'Yes. The death benefit applies worldwide. Documents issued abroad must be attested by the relevant consulate.',
        ],
        ['Is death from COVID-19 or another pandemic covered?', 'Yes, like any other illness.'],
        [
          'What if the nominee dies before the life insured?',
          'The benefit is paid to the legal heirs of the policyholder unless a new nominee was registered.',
        ],
        [
          'Does LifeSecure Term pay anything if I survive the term?',
          'No. It is a pure protection plan with no maturity benefit.',
        ],
      ],
    },
  ],
};
