// Generates sample claim documents a customer (Carol Client) can upload in the guided claim intake, one folder per
// claim scenario plus negative cases. Everything is fictional and stamped SAMPLE. Dates are relative to the day
// you run it, so the incident date ("today") always falls inside a policy bought today.
// Usage: node scripts/claim-samples/generate.mjs [--name "Carol Client"] [--dob 1990-04-15] [--out docs/claim-samples]
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import { Raster, rng } from './png.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const argv = (flag, fallback) => {
  const i = process.argv.indexOf(flag);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const NAME = argv('--name', 'Carol Client');
const OUT = path.resolve(root, argv('--out', 'docs/claim-samples'));
/** Date of birth on the specimen ID; enter the same one in the profile for the KYC check to pass. */
const DOB = argv('--dob', '1990-04-15');
const ADDRESS = '12 Harbour View Road, Lakeside 40012';

const day = (offset = 0) => new Date(Date.now() + offset * 86_400_000);
const iso = (d) => d.toISOString().slice(0, 10);
const long = (d) => d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
const money = (n) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const TODAY = day(0);

// ---------------------------------------------------------------------------------------------- PDF helpers
const INK = '#1f2937';
const MUTED = '#6b7280';

function pdf(file, { issuer, issuerLine, title, ref, accent = '#1d4ed8' }, body) {
  return new Promise((resolve) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 50,
      bufferPages: true,
      info: { Title: `${title} (SAMPLE)`, Author: issuer },
    });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => {
      writeFileSync(file, Buffer.concat(chunks));
      resolve();
    });
    // letterhead
    doc.rect(0, 0, doc.page.width, 8).fill(accent);
    doc.fillColor(accent).font('Helvetica-Bold').fontSize(17).text(issuer, 50, 34);
    doc.fillColor(MUTED).font('Helvetica').fontSize(9).text(issuerLine, 50, 56);
    doc.fillColor(INK).font('Helvetica-Bold').fontSize(14).text(title, 50, 34, { align: 'right' });
    if (ref) doc.font('Helvetica').fontSize(9).fillColor(MUTED).text(ref, 50, 54, { align: 'right' });
    doc
      .moveTo(50, 78)
      .lineTo(doc.page.width - 50, 78)
      .strokeColor('#d1d5db')
      .stroke();
    doc.y = 92;
    doc.fillColor(INK).font('Helvetica').fontSize(10.5);
    body(doc);
    // footer on every page
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      doc.page.margins.bottom = 0;
      doc
        .font('Helvetica-Oblique')
        .fontSize(7.5)
        .fillColor('#9ca3af')
        .text(
          'SAMPLE DOCUMENT - fictional issuer and data, generated for testing the Northstar Assurance (Sample) claim intake. Not a real record.',
          50,
          doc.page.height - 40,
          { width: doc.page.width - 100, align: 'center', lineBreak: false },
        );
    }
    doc.end();
  });
}

/** Label: value rows in two columns. */
function fields(doc, rows, { x = 50, labelWidth = 150 } = {}) {
  for (const [label, value] of rows) {
    const y = doc.y;
    doc.font('Helvetica-Bold').fontSize(10).fillColor(MUTED).text(label, x, y, { width: labelWidth });
    doc
      .font('Helvetica')
      .fillColor(INK)
      .text(String(value), x + labelWidth, y, { width: 495 - labelWidth - (x - 50) });
    doc.moveDown(0.35);
  }
  doc.moveDown(0.4);
}
function heading(doc, text) {
  doc.moveDown(0.3);
  doc.font('Helvetica-Bold').fontSize(11.5).fillColor(INK).text(text, 50);
  doc.moveDown(0.3);
  doc.font('Helvetica').fontSize(10.5);
}
function para(doc, text) {
  doc.font('Helvetica').fontSize(10.5).fillColor(INK).text(text, 50, doc.y, { width: 495, align: 'left' });
  doc.moveDown(0.6);
}
/** An itemised table; returns the total. Items: [description, qty, unit]. */
function items(doc, rows, { currency = 'USD', taxRate = 0, extra = [] } = {}) {
  const cols = [50, 330, 390, 465];
  const head = ['Description', 'Qty', 'Unit', `Amount (${currency})`];
  const top = doc.y;
  doc.rect(50, top - 3, 495, 18).fill('#f3f4f6');
  doc.fillColor(INK).font('Helvetica-Bold').fontSize(9.5);
  head.forEach((h, i) =>
    doc.text(h, cols[i], top, { width: i === 0 ? 270 : 75, align: i ? 'right' : 'left', lineBreak: false }),
  );
  doc.font('Helvetica').fontSize(10);
  let y = top + 20;
  let subtotal = 0;
  for (const [desc, qty, unit] of rows) {
    const amount = qty * unit;
    subtotal += amount;
    doc.text(desc, cols[0], y, { width: 270 });
    const h = doc.heightOfString(desc, { width: 270 });
    doc.text(String(qty), cols[1], y, { width: 50, align: 'right' });
    doc.text(money(unit), cols[2], y, { width: 70, align: 'right' });
    doc.text(money(amount), cols[3], y, { width: 80, align: 'right' });
    y += Math.max(h, 12) + 6;
  }
  doc.moveTo(330, y).lineTo(545, y).strokeColor('#d1d5db').stroke();
  y += 6;
  const tax = Math.round(subtotal * taxRate * 100) / 100;
  const totals = [['Subtotal', subtotal], ...(taxRate ? [[`Tax ${taxRate * 100}%`, tax]] : []), ...extra];
  const total = totals.reduce((s, [, v], i) => (i === 0 ? v : s + v), 0);
  for (const [label, v] of [...totals, ['TOTAL', total]]) {
    doc.font(label === 'TOTAL' ? 'Helvetica-Bold' : 'Helvetica');
    doc.text(label, 330, y, { width: 125, align: 'right' });
    doc.text(`${label === 'TOTAL' ? currency + ' ' : ''}${money(v)}`, 465, y, { width: 80, align: 'right' });
    y += 15;
  }
  doc.x = 50;
  doc.y = y + 10;
  return total;
}
function signature(doc, who, role) {
  doc.moveDown(1.2);
  const y = doc.y;
  doc
    .font('Helvetica-Oblique')
    .fontSize(13)
    .fillColor('#1e3a8a')
    .text(
      who
        .split(' ')
        .map((w) => w[0])
        .join('. ') + '.',
      60,
      y,
    );
  doc
    .moveTo(50, y + 20)
    .lineTo(230, y + 20)
    .strokeColor('#9ca3af')
    .stroke();
  doc
    .font('Helvetica')
    .fontSize(9)
    .fillColor(MUTED)
    .text(`${who}, ${role}`, 50, y + 24);
  doc.fillColor(INK).fontSize(10.5);
  doc.moveDown(1);
}
function stamp(doc, text, colour = '#b91c1c') {
  doc.save();
  doc.rotate(-12, { origin: [440, doc.y - 30] });
  doc
    .roundedRect(380, doc.y - 50, 140, 34, 4)
    .lineWidth(2)
    .strokeColor(colour)
    .stroke();
  doc
    .font('Helvetica-Bold')
    .fontSize(13)
    .fillColor(colour)
    .text(text, 380, doc.y - 40, { width: 140, align: 'center' });
  doc.restore();
  doc.fillColor(INK);
}

// ---------------------------------------------------------------------------------------------- photos (PNG)
function sky(r, horizon) {
  r.gradient(0, 0, r.w, horizon, [150, 185, 225], [205, 220, 235]);
}
function carPhoto(file, { seed = 3, colour = [178, 34, 40], blurry = false } = {}) {
  const r = new Raster(960, 640);
  const rand = rng(seed);
  sky(r, 300);
  r.gradient(0, 300, 960, 640, [120, 120, 118], [80, 80, 82]); // car park tarmac
  for (let x = -100; x < 1060; x += 220)
    r.poly(
      [
        [x, 640],
        [x + 30, 640],
        [x + 150, 330],
        [x + 140, 330],
      ],
      [225, 225, 215],
      0.7,
    );
  r.poly(
    [
      [0, 250],
      [960, 230],
      [960, 300],
      [0, 310],
    ],
    [95, 110, 95],
  ); // hedge
  // body (rear three-quarter view)
  const body = (x, y) => colour.map((c) => c * (0.75 + 0.35 * (1 - (y - 260) / 260)));
  r.poly(
    [
      [150, 470],
      [140, 380],
      [210, 330],
      [330, 250],
      [640, 240],
      [760, 320],
      [830, 340],
      [840, 470],
    ],
    body,
  );
  r.poly(
    [
      [340, 262],
      [470, 258],
      [470, 330],
      [250, 336],
    ],
    [55, 70, 90],
  ); // windows
  r.poly(
    [
      [490, 257],
      [625, 254],
      [720, 322],
      [490, 328],
    ],
    [55, 70, 90],
  );
  r.poly(
    [
      [740, 360],
      [830, 360],
      [830, 400],
      [745, 395],
    ],
    [235, 160, 50],
  ); // tail light
  r.poly(
    [
      [150, 450],
      [840, 450],
      [845, 490],
      [150, 495],
    ],
    [40, 40, 42],
  ); // bumper
  r.poly(
    [
      [560, 405],
      [700, 405],
      [700, 435],
      [560, 435],
    ],
    [240, 240, 235],
  ); // plate
  for (const cx of [270, 700]) {
    r.ellipse(cx, 500, 78, 78, [25, 25, 25]);
    r.ellipse(cx, 500, 40, 40, [170, 170, 175]);
  }
  // the damage: dent, scrape, cracked light and broken bumper corner
  r.blob(690, 395, 60, 0.18, (x, y, d) => colour.map((c) => c * (0.35 + 0.5 * d)), 0.85, seed + 1);
  for (let i = 0; i < 30; i++) {
    const y = 370 + rand() * 60;
    r.line(600 + rand() * 40, y, 780 + rand() * 40, y + (rand() - 0.5) * 12, [200, 195, 190], 1, 0.6);
  }
  r.crack(785, 375, Math.PI * 0.85, 60, [30, 20, 10], rand);
  r.crack(790, 385, Math.PI * 0.2, 40, [30, 20, 10], rand);
  r.poly(
    [
      [790, 452],
      [845, 450],
      [850, 505],
      [800, 500],
    ],
    [70, 70, 72],
  );
  r.ellipse(820, 600, 70, 12, [35, 35, 35], 0.5, 8); // debris shadow
  r.noise(10, rand);
  r.vignette();
  if (blurry) r.blur(9, 4);
  writeFileSync(file, r.png());
}
function waterDamagePhoto(file, seed = 5) {
  const r = new Raster(960, 720);
  const rand = rng(seed);
  r.gradient(0, 0, 960, 520, [228, 222, 208], [212, 205, 190]); // wall
  r.gradient(0, 520, 960, 720, [150, 108, 70], [120, 85, 55]); // wooden floor
  for (let y = 540; y < 720; y += 30) r.line(0, y, 960, y, [95, 68, 45], 1, 0.6);
  r.poly(
    [
      [0, 505],
      [960, 505],
      [960, 525],
      [0, 525],
    ],
    [245, 245, 240],
  ); // skirting
  r.poly(
    [
      [0, 0],
      [960, 0],
      [960, 40],
      [0, 40],
    ],
    [245, 245, 240],
  ); // ceiling edge
  // brown stain spreading from the ceiling, with drip trails
  for (const [cx, cy, rad, a] of [
    [520, 120, 190, 0.35],
    [520, 120, 140, 0.4],
    [520, 110, 90, 0.45],
  ])
    r.blob(cx, cy, rad, 0.22, [150, 110, 60], a, seed + rad);
  for (let i = 0; i < 9; i++) {
    const x = 400 + rand() * 260;
    r.line(x, 200, x + (rand() - 0.5) * 10, 300 + rand() * 210, [140, 100, 55], 3, 0.35);
  }
  r.poly(
    [
      [380, 250],
      [470, 240],
      [455, 330],
      [395, 320],
    ],
    [235, 230, 215],
    0.9,
  ); // peeling plaster
  r.blob(560, 640, 170, 0.15, [70, 55, 45], 0.55, seed + 9); // puddle on floor
  r.blob(560, 640, 120, 0.1, [175, 175, 185], 0.25, seed + 11);
  r.poly(
    [
      [120, 380],
      [300, 380],
      [290, 520],
      [130, 520],
    ],
    [80, 95, 120],
  ); // swollen cabinet
  r.blob(210, 500, 60, 0.3, [60, 50, 40], 0.5, seed + 13);
  r.noise(12, rand);
  r.vignette(0.4);
  writeFileSync(file, r.png());
}
function luggagePhoto(file, seed = 9) {
  const r = new Raster(900, 700);
  const rand = rng(seed);
  r.gradient(0, 0, 900, 700, [190, 190, 195], [150, 150, 158]); // airport floor
  r.poly(
    [
      [250, 160],
      [660, 140],
      [700, 600],
      [220, 620],
    ],
    [40, 70, 110],
  ); // suitcase
  r.poly(
    [
      [400, 100],
      [520, 96],
      [522, 150],
      [500, 150],
      [498, 116],
      [422, 118],
      [422, 152],
      [400, 152],
    ],
    [30, 30, 30],
  ); // handle
  for (const x of [300, 450, 610]) r.line(x, 170, x + 10, 600, [30, 55, 90], 4, 0.7);
  // split shell + crushed corner + torn label
  r.poly(
    [
      [610, 380],
      [700, 360],
      [705, 470],
      [640, 430],
    ],
    [20, 20, 25],
  );
  rand();
  r.crack(600, 300, Math.PI * 0.45, 260, [15, 15, 20], rand);
  r.poly(
    [
      [290, 470],
      [400, 460],
      [405, 520],
      [300, 530],
    ],
    [240, 230, 170],
  );
  r.line(290, 495, 400, 485, [60, 60, 60], 2);
  for (const cx of [270, 660]) r.ellipse(cx, 630, 25, 16, [20, 20, 20]);
  r.noise(12, rand);
  r.vignette(0.3);
  writeFileSync(file, r.png());
}

// ---------------------------------------------------------------------------------------------- documents
const OUT_DIRS = {
  identity: path.join(OUT, '0-identity'),
  autoCollision: path.join(OUT, '1-auto-collision'),
  home: path.join(OUT, '2-home-water-damage'),
  travel: path.join(OUT, '3-travel-medical'),
  baggage: path.join(OUT, '4-travel-baggage'),
  negative: path.join(OUT, '5-negative-cases'),
};
const VEHICLE = {
  reg: 'NS21 QKV',
  make: 'Kestrel Motors Aria 1.6 Hybrid',
  vin: 'SMPL4AR1A2X019834',
  colour: 'Red',
  first: '2021-04-09',
};

const registration = (file, keeper = NAME) =>
  pdf(
    file,
    {
      issuer: 'Vehicle Licensing Authority (Sample)',
      issuerLine: 'Registration Section, 1 Civic Plaza, Lakeside',
      title: 'VEHICLE REGISTRATION CERTIFICATE',
      ref: `Document ref VR-${VEHICLE.reg.replace(' ', '')}-07`,
      accent: '#047857',
    },
    (doc) => {
      fields(doc, [
        ['Registration mark', VEHICLE.reg],
        ['Make / model', VEHICLE.make],
        ['Vehicle identification no.', VEHICLE.vin],
        ['Colour', VEHICLE.colour],
        ['Body type', '5-door hatchback'],
        ['Date of first registration', VEHICLE.first],
        ['Registered keeper', keeper],
        ['Keeper address', ADDRESS],
        ['Certificate issued', '2023-02-14'],
      ]);
      para(
        doc,
        'The registered keeper is the person responsible for the vehicle and is not necessarily its legal owner.',
      );
      signature(doc, 'R. Okafor', 'Registrar');
    },
  );

async function autoCollision(dir) {
  const incident = TODAY;
  await pdf(
    path.join(dir, 'repair-estimate.pdf'),
    {
      issuer: 'Lakeside Panel & Paint (Sample)',
      issuerLine: '88 Foundry Lane, Lakeside 40019 - tel. 555-0142',
      title: 'REPAIR ESTIMATE',
      ref: `No. RE-${iso(TODAY).replace(/-/g, '')}-031`,
    },
    (doc) => {
      fields(doc, [
        ['Estimate date', long(TODAY)],
        ['Customer', NAME],
        ['Address', ADDRESS],
        ['Vehicle', `${VEHICLE.make}, reg. ${VEHICLE.reg}`],
        [
          'Inspection',
          `Vehicle inspected on ${long(TODAY)} following rear-end impact in a car park on ${long(incident)}`,
        ],
      ]);
      items(
        doc,
        [
          ['Rear bumper cover - replace (OEM part)', 1, 410],
          ['Bumper reinforcement bracket - replace', 1, 95],
          ['Tailgate outer panel - repair dent and refinish', 1, 260],
          ['Right tail light assembly - replace (cracked lens)', 1, 185],
          ['Paint materials and blending', 1, 120],
          ['Labour (hours)', 4, 40],
        ],
        { taxRate: 0 },
      );
      para(
        doc,
        'Estimate valid for 30 days. Hidden damage found during repair will be quoted separately before any further work.',
      );
      signature(doc, 'Dana Whitlock', 'Estimator');
    },
  );
  await registration(path.join(dir, 'vehicle-registration.pdf'));
  await pdf(
    path.join(dir, 'police-incident-report.pdf'),
    {
      issuer: 'Lakeside Police Service (Sample)',
      issuerLine: 'Central Station, 4 Justice Street, Lakeside',
      title: 'TRAFFIC INCIDENT REPORT',
      ref: `Report no. TIR-${iso(TODAY).slice(0, 4)}-50817`,
      accent: '#1e3a8a',
    },
    (doc) => {
      fields(doc, [
        ['Date reported', long(TODAY)],
        ['Date of incident', long(incident)],
        ['Location', 'Customer car park, Greenway Retail Park, Lakeside'],
        ['Reporting party', `${NAME}, ${ADDRESS}`],
        ['Vehicle 1 (parked)', `${VEHICLE.make}, reg. ${VEHICLE.reg} - driver not present`],
        ['Vehicle 2', 'White panel van, reg. NS19 VDL, driven by a delivery driver (details held)'],
        ['Injuries', 'None'],
      ]);
      heading(doc, 'Statement summary');
      para(
        doc,
        `${NAME} returned to the parked vehicle to find the rear bumper, tailgate and right tail light damaged. A witness saw the panel van reverse into the vehicle while manoeuvring; the van driver remained at the scene and exchanged insurance details. No offence recorded.`,
      );
      signature(doc, 'PC J. Marsh', 'Reporting officer #4471');
    },
  );
  carPhoto(path.join(dir, 'damage-photo.png'));
}

async function home(dir) {
  await pdf(
    path.join(dir, 'contractor-repair-estimate.pdf'),
    {
      issuer: 'BrightFix Plumbing & Building (Sample)',
      issuerLine: '5 Mill Yard, Lakeside 40021 - tel. 555-0198',
      title: 'REPAIR QUOTATION',
      ref: `Quote Q-${iso(TODAY).replace(/-/g, '')}-12`,
    },
    (doc) => {
      fields(doc, [
        ['Quote date', long(TODAY)],
        ['Client', NAME],
        ['Property', ADDRESS],
        [
          'Cause',
          `Burst cold-water supply pipe in the first-floor bathroom on ${long(TODAY)}, leaking through the kitchen ceiling`,
        ],
      ]);
      items(
        doc,
        [
          ['Emergency call-out, isolate supply, replace 15mm pipe section', 1, 240],
          ['Remove and dispose of damaged kitchen ceiling plaster (12 m2)', 1, 310],
          ['Re-board and skim kitchen ceiling', 12, 38],
          ['Dehumidifier hire and drying (5 days)', 5, 45],
          ['Replace water-damaged base cabinet', 1, 420],
          ['Sand and re-seal oak floor boards (8 m2)', 8, 32],
          ['Stain block and repaint ceiling and wall', 1, 290],
        ],
        { taxRate: 0.1 },
      );
      para(doc, 'All work guaranteed for 12 months. Quotation valid for 30 days.');
      signature(doc, 'Imran Shah', 'Director');
    },
  );
  await pdf(
    path.join(dir, 'emergency-plumber-receipt.pdf'),
    {
      issuer: 'BrightFix Plumbing & Building (Sample)',
      issuerLine: '5 Mill Yard, Lakeside 40021 - tel. 555-0198',
      title: 'RECEIPT',
      ref: `Receipt R-${iso(TODAY).replace(/-/g, '')}-88`,
    },
    (doc) => {
      fields(doc, [
        ['Date', long(TODAY)],
        ['Received from', NAME],
        ['Property', ADDRESS],
        ['Payment method', 'Card ending 4242'],
      ]);
      items(doc, [['Emergency call-out and leak repair (paid on the day)', 1, 240]]);
      stamp(doc, 'PAID', '#15803d');
    },
  );
  waterDamagePhoto(path.join(dir, 'ceiling-water-damage.png'));
}

async function travel(dir) {
  const admitted = day(0);
  await pdf(
    path.join(dir, 'hospital-bill.pdf'),
    {
      issuer: 'Clinica Santa Aurora (Sample)',
      issuerLine: 'Avenida do Mar 210, Porto Sereno - International Patients Desk',
      title: 'PATIENT INVOICE',
      ref: `Invoice INV-${iso(TODAY).replace(/-/g, '')}-4417`,
      accent: '#0e7490',
    },
    (doc) => {
      fields(doc, [
        ['Invoice date', long(TODAY)],
        ['Patient', NAME],
        ['Home address', ADDRESS],
        ['Admitted / discharged', `${long(admitted)} / ${long(admitted)} (day case)`],
        ['Attending physician', 'Dr. Helena Matos'],
      ]);
      items(doc, [
        ['Emergency department assessment', 1, 380],
        ['X-ray, right wrist (2 views)', 1, 210],
        ['Closed reduction and cast application', 1, 640],
        ['Pain relief and medication', 1, 85],
        ['Orthopaedic consultation', 1, 260],
      ]);
      para(doc, 'Paid in full by card at discharge. Please submit this invoice to your travel insurer.');
      stamp(doc, 'PAID', '#15803d');
    },
  );
  await pdf(
    path.join(dir, 'medical-report.pdf'),
    {
      issuer: 'Clinica Santa Aurora (Sample)',
      issuerLine: 'Avenida do Mar 210, Porto Sereno - Orthopaedics',
      title: 'MEDICAL REPORT',
      ref: `Patient no. P-882031`,
      accent: '#0e7490',
    },
    (doc) => {
      fields(doc, [
        ['Patient', NAME],
        ['Date of attendance', long(admitted)],
        ['Presenting complaint', 'Fall on a wet harbour walkway; pain and swelling of the right wrist'],
        ['Diagnosis', 'Undisplaced distal radius fracture, right wrist'],
        ['Treatment', 'Closed reduction, below-elbow cast, analgesia'],
        ['Follow-up', 'Fracture clinic review at home in 7-10 days; cast for 6 weeks'],
        ['Fit to fly', 'Yes, with the arm supported'],
      ]);
      signature(doc, 'Dr. Helena Matos', 'Orthopaedic surgeon');
    },
  );
  await pdf(
    path.join(dir, 'pharmacy-receipt.pdf'),
    {
      issuer: 'Farmacia do Porto (Sample)',
      issuerLine: 'Rua Central 14, Porto Sereno',
      title: 'RECEIPT',
      ref: `Ticket 000981`,
      accent: '#0e7490',
    },
    (doc) => {
      fields(doc, [
        ['Date', long(TODAY)],
        ['Customer', NAME],
      ]);
      items(doc, [
        ['Ibuprofen 400mg x 24 (prescribed)', 1, 9.5],
        ['Arm sling', 1, 18],
        ['Waterproof cast cover', 1, 22.5],
      ]);
    },
  );
}

async function baggage(dir) {
  await pdf(
    path.join(dir, 'airline-damage-report.pdf'),
    {
      issuer: 'Aerolinea Brisa (Sample)',
      issuerLine: 'Baggage Services, Porto Sereno International Airport',
      title: 'PROPERTY IRREGULARITY REPORT',
      ref: `PIR file PSR-BZ-${iso(TODAY).slice(5).replace('-', '')}7`,
      accent: '#7c3aed',
    },
    (doc) => {
      fields(doc, [
        ['Date of report', long(TODAY)],
        ['Passenger', NAME],
        ['Flight', `BZ 2207, ${long(TODAY)}`],
        ['Bag tag', 'BZ 418822'],
        ['Item', 'Navy hard-shell suitcase, 75 cm'],
        ['Damage found on arrival', 'Shell split along the right side, crushed corner, wheel housing broken'],
        ['Contents', 'Laptop inside damaged (screen cracked)'],
      ]);
      para(
        doc,
        'The passenger reported the damage at the baggage desk before leaving the reclaim hall. The airline accepts the report; compensation under its conditions of carriage is limited.',
      );
      signature(doc, 'M. Costa', 'Baggage services agent');
    },
  );
  await pdf(
    path.join(dir, 'replacement-receipt.pdf'),
    {
      issuer: 'TravelGear Outlet (Sample)',
      issuerLine: 'Unit 3, Lakeside Shopping Centre',
      title: 'RECEIPT',
      ref: `Receipt TG-55102`,
    },
    (doc) => {
      fields(doc, [
        ['Date', long(TODAY)],
        ['Customer', NAME],
        ['Payment', 'Card ending 4242'],
      ]);
      items(doc, [
        ['Hard-shell suitcase 75 cm (replacement)', 1, 189],
        ['Laptop screen replacement (14 in.)', 1, 265],
      ]);
      stamp(doc, 'PAID', '#15803d');
    },
  );
  luggagePhoto(path.join(dir, 'damaged-suitcase.png'));
}

/** Machine-readable-zone check digit (weights 7, 3, 1; '<' = 0, A = 10 ... Z = 35). */
function mrzDigit(s) {
  const v = (c) => (c === '<' ? 0 : /\d/.test(c) ? Number(c) : c.charCodeAt(0) - 55);
  return String([...s].reduce((sum, c, i) => sum + v(c) * [7, 3, 1][i % 3], 0) % 10);
}
const yymmdd = (isoDate) => isoDate.slice(2).replaceAll('-', '');
const splitName = (full) => {
  const parts = full.trim().split(/\s+/);
  return { surname: parts.at(-1), given: parts.slice(0, -1).join(' ') || parts[0] };
};

/**
 * One identity document as a PDF: a card-like data panel with a photo placeholder, the holder's details and (for a
 * passport) a machine-readable zone. Everything is fictional and stamped SPECIMEN.
 */
function idPdf(file, { kind, holder, dob, expiry, number, accent = '#0f766e' }) {
  const titles = {
    passport: 'PASSPORT',
    id_card: 'NATIONAL IDENTITY CARD',
    licence: 'DRIVING LICENCE',
  };
  const { surname, given } = splitName(holder);
  return pdf(
    file,
    {
      issuer: 'Republic of Lakeside (Specimen)',
      issuerLine: 'Fictional document for testing the claim identity check only - not a real document',
      title: titles[kind],
      ref: 'SPECIMEN',
      accent,
    },
    (doc) => {
      const top = doc.y + 6;
      doc.roundedRect(50, top, 495, 250, 10).fillAndStroke('#f0fdfa', '#99f6e4');
      doc.roundedRect(68, top + 22, 112, 144, 6).fillAndStroke('#e5e7eb', '#9ca3af');
      doc.circle(124, top + 72, 26).fill('#9ca3af');
      doc.roundedRect(86, top + 104, 76, 60, 30).fill('#9ca3af');
      doc
        .fillColor(MUTED)
        .font('Helvetica')
        .fontSize(8)
        .text('PHOTO', 68, top + 172, { width: 112, align: 'center' });
      doc.y = top + 22;
      fields(
        doc,
        [
          ['Document type', titles[kind][0] + titles[kind].slice(1).toLowerCase()],
          ['Surname', surname.toUpperCase()],
          ['Given names', given.toUpperCase()],
          ['Date of birth', `${long(new Date(dob))} (${dob})`],
          ['Nationality', 'Lakeside (LKS)'],
          ['Document number', number],
          ['Date of issue', long(day(-700))],
          ['Date of expiry', `${long(expiry)} (${iso(expiry)})`],
          ...(kind === 'licence' ? [['Categories', 'B (cars)']] : []),
        ],
        { x: 200, labelWidth: 120 },
      );
      if (kind === 'passport') {
        const nameField = `${surname.toUpperCase()}<<${given.toUpperCase().replaceAll(' ', '<')}`;
        const line1 = `P<LKS${nameField}`.padEnd(44, '<').slice(0, 44);
        const num = number.replaceAll('-', '').slice(0, 9).padEnd(9, '<');
        const exp = yymmdd(iso(expiry));
        const body = `${num}${mrzDigit(num)}LKS${yymmdd(dob)}${mrzDigit(yymmdd(dob))}F${exp}${mrzDigit(exp)}`;
        const personal = '<'.repeat(14);
        const line2 = `${body}${personal}${mrzDigit(personal)}`;
        const final = mrzDigit(line2.slice(0, 10) + line2.slice(13, 20) + line2.slice(21, 43));
        doc.font('Courier').fontSize(11).fillColor(INK);
        doc.text(line1, 62, top + 206, { lineBreak: false });
        doc.text(`${line2}${final}`, 62, top + 222, { lineBreak: false });
      }
      doc.y = top + 240; // stamp in the card's lower right corner, clear of the text
      stamp(doc, 'SPECIMEN', '#0f766e');
      doc.y = top + 268;
      para(
        doc,
        'SPECIMEN. Issued by a fictional authority for testing the claim identity (KYC) check. Not valid for any purpose.',
      );
    },
  );
}

/** A phone photo of a driving licence on a table (PNG), for testing that images are read too. */
function licencePhoto(file, { holder, dob, expiry, number, blurry = false, seed = 31 }) {
  const { surname, given } = splitName(holder);
  const rand = rng(seed);
  const r = new Raster(1200, 800);
  r.gradient(0, 0, 1200, 800, [126, 104, 84], [92, 74, 60]); // wooden table
  r.rect(112, 92, 1000, 630, [40, 30, 24], 0.35); // shadow
  r.gradient(100, 80, 1100, 710, [236, 244, 250], [206, 224, 240]);
  r.rect(100, 80, 1000, 96, [15, 118, 110]);
  r.text(130, 100, 'REPUBLIC OF LAKESIDE - SPECIMEN', [255, 255, 255], 4);
  r.text(130, 146, 'DRIVING LICENCE', [204, 251, 241], 3);
  r.rect(140, 220, 220, 280, [214, 219, 226]);
  r.ellipse(250, 320, 55, 66, [150, 158, 170]);
  r.ellipse(250, 470, 95, 60, [150, 158, 170]);
  const ink = [24, 32, 48];
  const rows = [
    `1. ${surname}`,
    `2. ${given}`,
    `3. DATE OF BIRTH ${dob}`,
    `4A. ISSUED ${iso(day(-700))}`,
    `4B. EXPIRY ${iso(expiry)}`,
    `5. ${number}`,
    '9. CATEGORY B',
  ];
  rows.forEach((row, i) => r.text(400, 222 + i * 46, row, ink, 3));
  r.text(140, 650, 'SPECIMEN - NOT A REAL DOCUMENT', [185, 28, 28], 3);
  r.noise(10, rand);
  if (blurry) r.blur(7, 4);
  else r.blur(1, 1);
  r.vignette(0.3);
  writeFileSync(file, r.png());
}

/**
 * Step 1 of every claim (KYC): identity documents to upload, all fictional and stamped SPECIMEN.
 * valid-*: verified when the profile has the same name and date of birth. fail-*: read fine, but one check fails
 * (the claim continues and an admin reviews the identity). retry-*: the chat asks for another file.
 */
async function identity(dir) {
  const valid = { holder: NAME, dob: DOB, expiry: day(1460) };
  await idPdf(path.join(dir, 'valid-passport.pdf'), {
    ...valid,
    kind: 'passport',
    number: 'LKS-P-7041852',
    accent: '#1e3a8a',
  });
  await idPdf(path.join(dir, 'valid-national-id-card.pdf'), {
    ...valid,
    kind: 'id_card',
    number: 'LKS-ID-482913',
  });
  licencePhoto(path.join(dir, 'valid-driving-licence-photo.png'), { ...valid, number: 'LKS-DL-30417' });
  await idPdf(path.join(dir, 'fail-expired-passport.pdf'), {
    ...valid,
    kind: 'passport',
    number: 'LKS-P-5520913',
    expiry: day(-45),
    accent: '#1e3a8a',
  });
  await idPdf(path.join(dir, 'fail-wrong-name-id-card.pdf'), {
    ...valid,
    kind: 'id_card',
    holder: 'Dave Client',
    number: 'LKS-ID-771204',
  });
  await idPdf(path.join(dir, 'fail-wrong-date-of-birth-id-card.pdf'), {
    ...valid,
    kind: 'id_card',
    dob: '1987-11-23',
    number: 'LKS-ID-482950',
  });
  licencePhoto(path.join(dir, 'retry-blurry-licence-photo.png'), {
    ...valid,
    number: 'LKS-DL-30417',
    blurry: true,
    seed: 37,
  });
  await pdf(
    path.join(dir, 'retry-not-an-id-electricity-bill.pdf'),
    {
      issuer: 'Lakeside Power & Water (Sample)',
      issuerLine: 'Customer service 0800 555 0123',
      title: 'ELECTRICITY BILL',
      ref: 'Account 88-301-442',
      accent: '#ca8a04',
    },
    (doc) => {
      fields(doc, [
        ['Account holder', NAME],
        ['Supply address', ADDRESS],
        ['Bill date', long(day(-12))],
        ['Period', `${long(day(-42))} - ${long(day(-12))}`],
        ['Amount due', 'USD 86.40'],
      ]);
      para(
        doc,
        'This is a household bill, not an identity document: the claim chat should ask for a photo ID instead.',
      );
    },
  );
  writeFileSync(path.join(dir, 'README.md'), kycGuide());
}

function kycGuide() {
  return `# KYC sample documents (fictional)

Identity documents for **step 1 of the guided claim**. Generated on ${iso(TODAY)} by
\`node scripts/claim-samples/generate.mjs\`. Every person, number and authority is fictional and every file is
stamped *SPECIMEN*.

## Before you test

Sign in as \`carol.client@insure.local\`, open **Profile** and save:

- Full name: **${NAME}**
- Date of birth: **${DOB}**

The identity check compares the ID with these two details. Then go to **Claims → New claim → Start a new claim**
and drop one file at the *Verify your identity* step. You can start a new claim for each file, or remove the file
and upload another.

## What each file should do

| File | Kind | Expected result in the chat | Why |
|---|---|---|---|
| \`valid-passport.pdf\` | Passport (PDF, with machine-readable zone) | **Identity verified** | Name, date of birth and expiry all match |
| \`valid-national-id-card.pdf\` | National ID card (PDF) | **Identity verified** | Same |
| \`valid-driving-licence-photo.png\` | Phone photo of a driving licence (PNG) | **Identity verified** | Same, read from an image |
| \`fail-expired-passport.pdf\` | Passport, expired 45 days ago | **Some details did not match** ("expired") | Expiry check fails |
| \`fail-wrong-name-id-card.pdf\` | ID card for *Dave Client* | **Some details did not match** | Name check fails |
| \`fail-wrong-date-of-birth-id-card.pdf\` | ID card, born 1987-11-23 | **Some details did not match** | Date-of-birth check fails |
| \`retry-blurry-licence-photo.png\` | Unreadably blurred licence photo | Asks for **a sharper photo** | The reader cannot read it |
| \`retry-not-an-id-electricity-bill.pdf\` | Electricity bill | Asks for **a passport, licence or ID card** | Not an identity document |

A *fail* result does not stop the claim: you can carry on, and the admin sees the identity check on the claim
(Claims → the claim → AI assessment → Identity) and can review it with a reason that is written to the audit log.
If the profile has no name or date of birth, a valid ID gives **ID received / Needs manual review** instead.
Without the AI reader configured, every upload gives **ID received** and an admin checks the ID by hand.
`;
}

async function negative(dir) {
  // 1. A photo too blurred to read: the AI should say it's unreadable and ask for a clearer copy.
  carPhoto(path.join(dir, 'blurry-photo.png'), { seed: 21, blurry: true });
  // 2. A bill in someone else's name: the name check should warn.
  await pdf(
    path.join(dir, 'estimate-wrong-name.pdf'),
    {
      issuer: 'Lakeside Panel & Paint (Sample)',
      issuerLine: '88 Foundry Lane, Lakeside 40019',
      title: 'REPAIR ESTIMATE',
      ref: 'No. RE-ALT-0099',
    },
    (doc) => {
      fields(doc, [
        ['Estimate date', long(TODAY)],
        ['Customer', 'Dave Client'],
        ['Vehicle', 'Corvan Estate 2.0, reg. NS17 DVC'],
      ]);
      items(doc, [
        ['Front wing - repair and refinish', 1, 480],
        ['Headlamp unit - replace', 1, 310],
      ]);
      signature(doc, 'Dana Whitlock', 'Estimator');
    },
  );
  // 3. An estimate dated long before the incident: the date check should warn.
  const old = day(-120);
  await pdf(
    path.join(dir, 'estimate-old-date.pdf'),
    {
      issuer: 'Lakeside Panel & Paint (Sample)',
      issuerLine: '88 Foundry Lane, Lakeside 40019',
      title: 'REPAIR ESTIMATE',
      ref: 'No. RE-OLD-0007',
    },
    (doc) => {
      fields(doc, [
        ['Estimate date', long(old)],
        ['Customer', NAME],
        ['Vehicle', `${VEHICLE.make}, reg. ${VEHICLE.reg}`],
      ]);
      items(doc, [
        ['Rear bumper cover - replace', 1, 410],
        ['Labour (hours)', 3, 40],
      ]);
      signature(doc, 'Dana Whitlock', 'Estimator');
    },
  );
  // 4. An estimate for far less than you might claim (e.g. claim $5,000): the amount check should warn.
  await pdf(
    path.join(dir, 'estimate-low-amount.pdf'),
    {
      issuer: 'Lakeside Panel & Paint (Sample)',
      issuerLine: '88 Foundry Lane, Lakeside 40019',
      title: 'REPAIR ESTIMATE',
      ref: 'No. RE-LOW-0012',
    },
    (doc) => {
      fields(doc, [
        ['Estimate date', long(TODAY)],
        ['Customer', NAME],
        ['Vehicle', `${VEHICLE.make}, reg. ${VEHICLE.reg}`],
      ]);
      items(doc, [
        ['Touch-up paint, rear bumper scuff', 1, 95],
        ['Labour (hours)', 1, 40],
      ]);
      signature(doc, 'Dana Whitlock', 'Estimator');
    },
  );
  // 5. Something irrelevant: classified as "other", the checklist still asks for the real documents.
  await pdf(
    path.join(dir, 'unrelated-gym-membership.pdf'),
    {
      issuer: 'PulseFit Gym (Sample)',
      issuerLine: 'Lakeside Leisure Park',
      title: 'MEMBERSHIP CONFIRMATION',
      ref: 'Member 30418',
      accent: '#db2777',
    },
    (doc) => {
      fields(doc, [
        ['Member', NAME],
        ['Plan', 'Off-peak, 12 months'],
        ['Start date', long(day(-30))],
        ['Monthly fee', 'USD 29.00'],
      ]);
      para(doc, 'Welcome to PulseFit! Your membership card can be collected from reception.');
    },
  );
}

// ---------------------------------------------------------------------------------------------- guide
function guide() {
  return `# Sample claim documents (fictional)

Generated on ${iso(TODAY)} by \`node scripts/claim-samples/generate.mjs\` for **${NAME}**
(\`carol.client@insure.local\`). Every issuer, person and number is fictional and every file is stamped *SAMPLE*.
Dates are relative to the generation day; **re-run the script on the day you test** so the incident date (today)
falls inside a policy bought today. Use **today** as the incident date in the claim chat.

How to test: sign in as Carol, buy and pay for a policy of the right product (admin approves it), then
*Claims → New claim*. **Step 1 is identity:** upload one of the \`0-identity\` files, e.g. \`valid-passport.pdf\` (save the name **${NAME}** and date of
birth **${DOB}** in your profile first, so it matches; see \`0-identity/README.md\`). Then pick the policy and cover, and drop the files at the
**Supporting documents** step.
Afterwards sign in as \`admin@insure.local\` to see the AI recommendation on the claim and make the final decision.

| Folder | Policy / cover to buy | Description and amount to enter | Files to upload | What to expect |
|---|---|---|---|---|
| \`0-identity\` | step 1 of **every** claim | — | one valid-*.pdf/png (fail-* and retry-* to test the other outcomes) | valid: identity verified. fail: the claim continues, an admin reviews the identity. retry: the chat asks for another file (see \`0-identity/README.md\`) |
| \`1-auto-collision\` | Standard Auto, **COLLISION** | "A delivery van reversed into my parked car and damaged the rear bumper, tailgate and tail light." **$1,230** | repair-estimate.pdf, damage-photo.png, vehicle-registration.pdf, police-incident-report.pdf (optional) | All checklist items ticked; the AI reads the $1,230 total and recommends approve (admin decides) |
| \`2-home-water-damage\` | Home Plus, **DWELLING** | "A pipe burst in the bathroom and water came through the kitchen ceiling." **$2,416.70** | contractor-repair-estimate.pdf, ceiling-water-damage.png, emergency-plumber-receipt.pdf | Photo and estimate ticked; the quotation total is $2,416.70 (incl. 10% tax); the $240 receipt is part of it |
| \`3-travel-medical\` | Travel Basic, **MEDICAL** | "I slipped on a wet walkway abroad and broke my wrist; treated at a local clinic." **$1,625** | hospital-bill.pdf, medical-report.pdf, pharmacy-receipt.pdf | Bill and report ticked; total $1,575 + $50 pharmacy |
| \`4-travel-baggage\` | Travel Basic, **BAGGAGE** | "The airline damaged my suitcase and the laptop inside on my return flight." **$454** | airline-damage-report.pdf, replacement-receipt.pdf, damaged-suitcase.png | Receipt ticked; within the $2,000 baggage limit |
| \`5-negative-cases\` | add to any auto claim above | — | see below | Warnings the admin sees (the client only sees what to fix) |

Negative cases (\`5-negative-cases\`):

- **blurry-photo.png**: too blurred to read. The chat asks for a clearer copy.
- **estimate-wrong-name.pdf**: issued to *Dave Client*. The name check warns the admin.
- **estimate-old-date.pdf**: dated 120 days before the incident. The date check warns.
- **estimate-low-amount.pdf**: totals $135. Claim $5,000 with it as the only estimate and the amount check warns.
- **unrelated-gym-membership.pdf**: not claim evidence. It is classified as *other*, and the checklist still asks for the real documents.

All files are PDF or PNG and under 10 MiB, as the upload accepts. Theft, health and life samples aren't included: the seeded products have no theft cover
(Comprehensive uses the damage checklist) and no health or life products.
`;
}

rmSync(OUT, { recursive: true, force: true });
for (const d of Object.values(OUT_DIRS)) mkdirSync(d, { recursive: true });
await identity(OUT_DIRS.identity);
await autoCollision(OUT_DIRS.autoCollision);
await home(OUT_DIRS.home);
await travel(OUT_DIRS.travel);
await baggage(OUT_DIRS.baggage);
await negative(OUT_DIRS.negative);
writeFileSync(path.join(OUT, 'README.md'), guide());
console.log(`sample claim documents written to ${path.relative(root, OUT)}`);
