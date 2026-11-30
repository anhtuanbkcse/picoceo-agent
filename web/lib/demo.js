// Built-in AgentConfigs for demo mode (no pairing): one company, three agents.
// Everything is invented sample data for "Pico Brew", a small coffee roaster.

const COMPANY = { name: 'Pico Brew' };

const KNOWLEDGE = `Pico Brew is a specialty coffee roaster and café at 12 Harbour Street, Riverside.
Opening hours: Monday–Friday 7:00–18:00, Saturday–Sunday 8:00–16:00. Closed on public holidays.
Wi-Fi: network "PicoBrew-Guest", password is printed on every table card.
We roast on site every Tuesday and Thursday morning; free roastery tours on Saturdays at 10:00 (book at the counter, max 8 people).
Wholesale: we supply beans to offices, restaurants and hotels. Minimum order 5 kg per month. The Sales team prepares quotes within one business day.
Office coffee subscription: weekly delivery within the city, from 2 kg per week, includes a free grinder loan.
Catering: coffee cart for events of 20–200 guests, book at least 7 days ahead.
Meeting room "The Cupping Room" on the first floor seats 8 and can be booked by the hour for business guests.
Parking: two visitor spaces behind the building; the nearest public car park is on Mill Lane (3 minutes walk).
Accessibility: step-free entrance and accessible toilet on the ground floor.
Team: Linh Tran (founder, CEO), Marco Rossi (head roaster), Sara Novak (sales & wholesale), Tom Becker (café manager).
Lost and found is kept at the counter for 30 days.`;

export const DEMO_CONFIGS = [
  {
    id: 'demo-reception',
    name: 'Maya',
    kind: 'reception',
    company: COMPANY,
    reports_to: 'Customer Support',
    persona: 'Warm, upbeat and concise front-desk host. Uses the visitor\'s name once you know it.',
    greeting: 'Hi, welcome to Pico Brew! I\'m Maya. How can I help you today?',
    knowledge: KNOWLEDGE,
    menu: [],
    language: 'en-US',
    privacy: 'prefer_on_device',
    face: { style: 'friendly', color: '#2dd4bf' },
  },
  {
    id: 'demo-orders',
    name: 'Pico Table Service',
    kind: 'orders',
    company: COMPANY,
    reports_to: 'Kitchen',
    persona: 'Friendly, quick café server. Confirms each change to the order in one short sentence.',
    greeting: 'Hi! What can I get you? Tell me your table number too.',
    knowledge: 'All milk drinks can be made with oat or almond milk at no extra cost. Pastries are baked in-house every morning. Kitchen closes 30 minutes before the café.',
    menu: [
      { name: 'Espresso', price: '$3.00', desc: 'Double shot, house blend' },
      { name: 'Flat White', price: '$4.50', desc: 'Double ristretto, steamed milk' },
      { name: 'Oat Latte', price: '$5.00', desc: 'Latte with oat milk' },
      { name: 'Cold Brew', price: '$4.80', desc: '18-hour steeped, served over ice' },
      { name: 'Matcha Latte', price: '$5.20' },
      { name: 'Butter Croissant', price: '$3.50' },
      { name: 'Banana Bread', price: '$4.00', desc: 'Contains walnuts' },
      { name: 'Avocado Toast', price: '$9.50', desc: 'Sourdough, chili flakes, lime' },
    ],
    language: 'en-US',
    privacy: 'prefer_on_device',
    face: { style: 'robot', color: '#f59e0b' },
  },
  {
    id: 'demo-secretary',
    name: 'Pico Notes',
    kind: 'secretary',
    company: COMPANY,
    reports_to: 'CEO Assistant',
    persona: 'Precise, neutral meeting secretary.',
    greeting: 'Ready to take notes. Start the captions or paste a transcript.',
    knowledge: '',
    menu: [],
    language: 'en-US',
    privacy: 'on_device_only',
    face: { style: 'minimal', color: '#a78bfa' },
  },
];

export const SAMPLE_MEETING = `Linh: Okay, let's start the weekly ops meeting. Three things today: the holiday menu, the new grinder, and the office subscription numbers.
Tom: For the holiday menu I'd like to add a gingerbread latte from December 1st.
Marco: I can roast a special holiday blend for it, but I need the decision by Friday.
Linh: Let's do it. We'll go with the gingerbread latte starting December 1st.
Tom: Great, I'll update the menu boards and the ordering app by Thursday.
Marco: The second grinder in the café keeps jamming. Repair quote is 400 dollars, a new one is 1,900.
Linh: Repair it for now and we revisit in January.
Marco: Okay, I will book the technician this week.
Sara: Office subscriptions are up to 14 companies, two more signed this week.
Sara: Harbour Dental wants a trial for their staff room, 2 kilos a week.
Linh: Agreed, give them a two week free trial.
Sara: I'll send them the trial agreement tomorrow.
Linh: Anything else? No? Then let's also remember the roastery tour on Saturday is fully booked.
Tom: I'll add a waitlist sign at the counter.
Linh: Thanks everyone, see you next week.`;
