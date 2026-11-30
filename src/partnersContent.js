// Copy and SEO data for the public Partners page (src/Partners.js). Claims must
// stay honest: no testimonials, earnings promises, partner counts or ratings.
// The commission rate shown as the headline is the program default; a
// signed-in partner's own dashboard shows the rate from their partner row.
import { ORG_ID, SITE_URL, WEBSITE_ID } from './siteProfile';
import { TIERS } from './services/pricingTiers';

const rand = (t) => `R${t.amountCents / 100}`;

export const PARTNERS_PATH = '/partners';
export const PARTNERS_URL = `${SITE_URL}${PARTNERS_PATH}`;
export const COMMISSION_PERCENT = 15;
export const PARTNERS_TITLE = 'Wedding Photographer Referral Program South Africa | Valere';
export const PARTNERS_DESCRIPTION = `Earn commission referring couples to Valere. A free referral program for South African wedding photographers, planners and venues: ${COMMISSION_PERCENT}% per paid event.`;
export const PARTNERS_H1 = 'Wedding photographer referral program in South Africa';
export const PARTNERS_INTRO = `Recommend Valere guest photo sharing to the couples you work with and earn commission. When a couple books a paid event through your link, you earn ${COMMISSION_PERCENT}% of the sale, paid monthly by EFT. It is free to join and open to wedding photographers, planners and venues.`;
export const PARTNERS_KEYWORDS = 'wedding photographer referral program South Africa, earn commission referring couples, wedding vendor partner program, photographer commission South Africa, Valere partners';

export const PARTNER_STEPS = [
  { title: 'Apply', text: 'Sign in or create a free account and tell us your name or business name. We look at each application by hand.' },
  { title: 'Share your link or QR code', text: 'Once you are approved you get a personal link and QR code. Put them in your welcome email, your client guide or on a printed card.' },
  { title: `Earn ${COMMISSION_PERCENT}% of each paid event`, text: `When a couple opens your link and then books a paid Valere event, you earn ${COMMISSION_PERCENT}% of that sale. Free events do not earn commission.` },
];

export const PARTNER_AUDIENCE = [
  { title: 'Wedding photographers', text: 'Your couples ask what to do about guest photos. Give them an answer that sits alongside your own work rather than competing with it.' },
  { title: 'Wedding planners and coordinators', text: 'Add a guest photo QR code to your checklist for couples and earn when they use it.' },
  { title: 'Venues', text: 'Offer hosts a simple way to collect guest photos on the day, with nothing for you to run.' },
];

// Plain-text lines for the "what couples get" section (facts from the landing
// page and pricingTiers.js; the plan list itself is derived from pricingTiers).
export const COUPLE_BENEFITS = [
  'Guests scan the QR code or open the event link in their phone browser and upload straight from the camera or camera roll. There is no app to install and no account to create.',
  'The organizer gets one shared gallery where every photo appears as it is uploaded, and can download all of them as a single ZIP.',
  'The gallery stays available for at least 30 days after the event ends.',
  'Guest photos sit alongside the professional ones. They add candid moments and angles a photographer cannot cover while shooting the formal shots.',
];

export const PAYOUT_TEXT = [
  'Commission is paid monthly by EFT to your bank account, for events that have been paid for.',
  'Your partner dashboard shows the couples you referred, the commission owed and what has been paid, in rand.',
];

export const PARTNER_POINTS = [
  'No cost to join and nothing to buy.',
  'Couples pay the normal price. There is no client discount.',
  'No cap on how many referrals you can earn from.',
];

export const FAQ_ITEMS = [
  { q: 'How much do partners earn?', a: `Partners earn ${COMMISSION_PERCENT}% of the price of each paid event booked by a couple they referred. Free events do not earn commission. Your dashboard shows the rate on your own account.` },
  { q: 'Do couples need to download an app?', a: 'No. Guests scan the QR code or open the event link in their phone browser and upload straight away, with no app and no account. The couple creates their event on the Valere website.' },
  { q: 'Does Valere replace my photos?', a: 'No. It collects the photos guests take on their own phones, in one shared gallery. That sits alongside your professional work: guests catch candid moments and angles you cannot cover while shooting the formal shots. Your photographs stay yours to deliver as you agree with your couple.' },
  { q: 'What does Valere cost couples?', a: `Their first event is free for up to ${TIERS.free.guestCap} guests (${TIERS.free.photosPerGuest} photos each). Bigger events are a one-time price by guest count, from ${rand(TIERS.starter)} to ${rand(TIERS.unlimited)}, with no subscription. Couples referred by you pay the same price as everyone else.` },
  { q: 'Can I show Valere at a wedding fair or put it in my client guide?', a: 'Yes. Your personal link and QR code are made for this: put them in your welcome email, your client guide or on a printed card, including one you hand out at a wedding fair. Describe it accurately: the first event is free, guests need no app, and you earn commission if a couple books a paid event.' },
  { q: 'How and when am I paid?', a: 'Commission is paid monthly by EFT to your bank account, for the events that have been paid for.' },
  { q: 'How does attribution work?', a: 'Your link carries your personal code. When someone opens it, their browser remembers the code for 30 days. If they create an event in that time, the event is linked to you. Once an event is linked it stays linked. If someone clears their browser data or creates their event on a different device, the link may not be recorded.' },
  { q: 'What if I am approved after a couple has already paid?', a: 'Commission is recorded when an event is paid, and only if you are already approved at that moment. Events paid before your approval do not earn commission afterwards.' },
  { q: 'Is there a limit on how much I can earn?', a: 'No. There is no cap on the number of referrals or on total commission.' },
  { q: 'Do my couples get a discount?', a: 'No. They pay the same price as everyone else, shown on the Valere pricing section.' },
  { q: 'Who can apply?', a: 'Wedding photographers, planners, coordinators and venues, or anyone else who works with couples and events. Each application is approved by hand.' },
  { q: 'Does it cost anything to join?', a: 'No. Creating an account and applying is free.' },
];

export const PARTNERS_JSON_LD = {
  '@context': 'https://schema.org',
  '@type': 'WebPage',
  '@id': `${PARTNERS_URL}#page`,
  url: PARTNERS_URL,
  name: PARTNERS_TITLE,
  description: PARTNERS_DESCRIPTION,
  inLanguage: 'en-ZA',
  about: { '@id': ORG_ID },
  isPartOf: { '@id': WEBSITE_ID },
  publisher: { '@id': ORG_ID },
};

export const FAQ_JSON_LD = {
  '@context': 'https://schema.org',
  '@type': 'FAQPage',
  mainEntity: FAQ_ITEMS.map((item) => ({
    '@type': 'Question',
    name: item.q,
    acceptedAnswer: { '@type': 'Answer', text: item.a },
  })),
};

export const BREADCRUMB_JSON_LD = {
  '@context': 'https://schema.org',
  '@type': 'BreadcrumbList',
  itemListElement: [
    { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE_URL}/` },
    { '@type': 'ListItem', position: 2, name: 'Partners', item: PARTNERS_URL },
  ],
};

export const PARTNERS_OG_IMAGE = {
  url: `${SITE_URL}/og-icon.png`,
  width: 1200,
  height: 1200,
  alt: 'Valere wedding photo sharing logo',
};

