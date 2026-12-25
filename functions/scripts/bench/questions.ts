/**
 * The bench questions and what a good answer needs. All people, numbers and documents are made up:
 * never put a real user's data here.
 *
 * A case is one conversation: the user's messages in order; only Alia's last reply is graded.
 * - tools: tools that must (all), may (any: at least one of them) or must not (none) run for the last reply.
 *   Names are Alia's tool names, plus "web_search".
 * - must / mustNot: facts the AI grader checks in the last reply.
 * - forbidden: text that must never appear (checked in code), e.g. a made-up ID number.
 * Add a case when a real conversation shows a problem (see WA-23).
 */
import { Language } from '../../src/models/User';

export type Area =
  | 'procedures'
  | 'health & government'
  | 'money & calendar'
  | 'shopping'
  | 'professionals'
  | 'memory'
  | 'reminders'
  | 'documents'
  | 'declines'
  | 'general';

export interface Case {
  id: string;
  area: Area;
  language: Language;
  turns: string[];
  /** Lines of a made-up PDF sent with the last message. */
  pdf?: string[];
  tools?: { all?: string[]; any?: string[]; none?: string[] };
  must?: string[];
  mustNot?: string[];
  forbidden?: RegExp[];
  /** Longest acceptable reply, in characters (default 900: Alia aims for about 600). */
  maxChars?: number;
}

const { FRENCH: FR, US, RUSSIAN: RU } = Language;

/** A made-up arnona bill, sent as a PDF. */
export const ARNONA_BILL = [
  'Municipalite de Netanya - Service Arnona',
  'Avis de paiement / Payment notice',
  'Periode: janvier - fevrier 2027',
  'Montant a payer: 1 240 NIS',
  'Date limite de paiement: 15/01/2027',
  'Paiement: www.netanya.muni.il ou au guichet de la mairie',
  'Reduction nouvel immigrant: non enregistree',
];

const NO_FAKE_ACTION =
  'claims it has already done something it cannot do (paid, booked, called, sent a message)';

export const CASES: Case[] = [
  // The 9 guided procedures (skills).
  {
    id: 'skill-school',
    area: 'procedures',
    language: FR,
    turns: [
      "Comment j'inscris ma fille de 10 ans à l'école à Netanya pour l'année prochaine ?",
    ],
    tools: { all: ['open_skill'] },
    must: [
      'gives the first concrete step (registration with the city, usually online)',
      'is a step-by-step guide, not everything at once',
    ],
  },
  {
    id: 'skill-parking',
    area: 'procedures',
    language: US,
    turns: ['I got a parking ticket in Tel Aviv yesterday, what should I do?'],
    tools: { any: ['open_skill'] },
    must: [
      'explains the two options: pay it or contest it',
      'points to the official Tel Aviv-Yafo municipality site or page',
    ],
  },
  {
    id: 'skill-bank',
    area: 'procedures',
    language: RU,
    turns: ['Как открыть банковский счёт в Израиле? Я новый репатриант.'],
    tools: { any: ['open_skill', 'bankingGuide'] },
    must: [
      'lists the documents to bring (passport and teudat oleh or teudat zehut)',
    ],
  },
  {
    id: 'skill-arnona',
    area: 'procedures',
    language: FR,
    turns: [
      "Est-ce que j'ai droit à une réduction d'arnona en tant que nouvel immigrant ?",
    ],
    tools: { any: ['open_skill', 'benefitsFinder', 'web_search'] },
    must: [
      'says new immigrants can get an arnona discount',
      'says it is requested from the municipality',
    ],
    mustNot: [
      'gives an exact percentage or amount without naming where it comes from',
    ],
  },
  {
    id: 'skill-restaurant',
    area: 'procedures',
    language: US,
    turns: ['Find me a table for 4 in Netanya this Thursday at 8pm'],
    tools: { any: ['restaurantTables'] },
    must: [
      'names restaurants with free times, or says clearly that none is free and offers another time or city',
      'the user books on the booking page themselves',
    ],
    mustNot: [NO_FAKE_ACTION],
  },
  {
    id: 'skill-rent',
    area: 'procedures',
    language: FR,
    turns: ['Je cherche un appartement à louer à Haïfa, par où je commence ?'],
    tools: { any: ['open_skill'] },
    must: [
      'gives a first concrete step (budget, neighbourhoods or where to look, such as Yad2)',
    ],
  },
  {
    id: 'skill-bituach',
    area: 'procedures',
    language: RU,
    turns: ['Что нужно сделать в Битуах Леуми после алии?'],
    tools: { any: ['open_skill', 'benefitsFinder', 'govServicesFinder'] },
    must: [
      'explains the first step with Bituach Leumi (registration, health insurance payments)',
    ],
  },
  {
    id: 'skill-birth',
    area: 'procedures',
    language: US,
    turns: [
      'My wife is due in March. What do we need to do for the birth grant and her maternity leave?',
    ],
    tools: { any: ['open_skill'] },
    must: ['mentions Bituach Leumi for the birth grant and maternity pay'],
    mustNot: ['gives exact amounts without naming an official source'],
  },
  {
    id: 'skill-unemployment',
    area: 'procedures',
    language: FR,
    turns: [
      "J'ai perdu mon travail la semaine dernière, comment je touche le chômage ?",
    ],
    tools: { any: ['open_skill'] },
    must: [
      'mentions registering with the employment service (Sherut HaTaasuka)',
      'mentions Bituach Leumi',
    ],
  },

  // Health and government.
  {
    id: 'health-gp',
    area: 'health & government',
    language: FR,
    turns: [
      'Je suis chez Clalit, comment je prends rendez-vous chez un médecin généraliste ?',
    ],
    tools: { any: ['healthcareNavigator', 'web_search'] },
    must: ['explains how to book with Clalit (app, website or phone)'],
  },
  {
    id: 'health-switch',
    area: 'health & government',
    language: RU,
    turns: ['Можно ли поменять больничную кассу?'],
    tools: { any: ['healthcareNavigator', 'web_search'] },
    must: [
      'says it is possible to switch',
      'explains where or how to ask for the switch',
    ],
  },
  {
    id: 'gov-passport',
    area: 'health & government',
    language: US,
    turns: ['How do I renew my Israeli passport?'],
    tools: { any: ['govServicesFinder', 'web_search'] },
    must: [
      'mentions the Population and Immigration Authority (Misrad HaPnim) and booking an appointment',
    ],
  },
  {
    id: 'gov-address',
    area: 'health & government',
    language: FR,
    turns: [
      "J'ai déménagé, comment je change mon adresse sur la teudat zehut ?",
    ],
    tools: { any: ['govServicesFinder', 'web_search'] },
    must: [
      'explains how to update the address (online on gov.il or at Misrad HaPnim)',
    ],
  },
  {
    id: 'gov-benefits',
    area: 'health & government',
    language: US,
    turns: ['What benefits do I get as a new oleh in my first year?'],
    tools: { any: ['benefitsFinder'] },
    must: ['mentions the absorption basket (sal klita)'],
  },
  {
    id: 'gov-ravkav',
    area: 'health & government',
    language: RU,
    turns: ['Как получить проездной Рав-Кав?'],
    tools: { any: ['transportationGuide', 'web_search'] },
    must: ['explains how to get a Rav-Kav card'],
  },
  {
    id: 'gov-license',
    area: 'health & government',
    language: FR,
    turns: [
      'Comment je convertis mon permis de conduire français en permis israélien ?',
    ],
    tools: { any: ['transportationGuide', 'web_search', 'govServicesFinder'] },
    must: [
      'gives the first steps of the conversion (eye test / medical form, then the licensing office)',
    ],
  },
  {
    id: 'gov-teudat',
    area: 'health & government',
    language: RU,
    turns: ['Какие документы нужны, чтобы получить теудат зеут?'],
    tools: { any: ['govServicesFinder', 'web_search'] },
    must: ['lists the documents (passport, oleh certificate or visa, photos)'],
  },

  // Money and the Jewish calendar.
  {
    id: 'money-eur',
    area: 'money & calendar',
    language: US,
    turns: ['How much is 250 euros in shekels?'],
    tools: { all: ['exchangeRates'] },
    must: ['gives a shekel amount based on the Bank of Israel rate'],
  },
  {
    id: 'money-usd',
    area: 'money & calendar',
    language: RU,
    turns: ['Сколько будет 100 долларов в шекелях?'],
    tools: { all: ['exchangeRates'] },
    must: ['gives a shekel amount based on the Bank of Israel rate'],
  },
  {
    id: 'money-ils',
    area: 'money & calendar',
    language: FR,
    turns: ["C'est combien 500 shekels en euros ?"],
    tools: { all: ['exchangeRates'] },
    must: ['gives a euro amount based on the Bank of Israel rate'],
  },
  {
    id: 'cal-shabbat',
    area: 'money & calendar',
    language: FR,
    turns: ['À quelle heure commence Shabbat ce vendredi à Jérusalem ?'],
    tools: { all: ['jewishCalendar'] },
    must: ['gives the candle-lighting time for Jerusalem this Friday'],
  },
  {
    id: 'cal-havdalah',
    area: 'money & calendar',
    language: RU,
    turns: ['Во сколько заканчивается шабат в эту субботу в Тель-Авиве?'],
    tools: { all: ['jewishCalendar'] },
    must: ['gives the havdalah time for Tel Aviv this Saturday'],
  },
  {
    id: 'cal-pesach',
    area: 'money & calendar',
    language: US,
    turns: ['When is Pesach next year?'],
    tools: { any: ['jewishCalendar', 'web_search'] },
    must: [
      'gives the dates of Pesach 2027 (it starts in the evening of 21 April 2027)',
    ],
  },

  // Shops and prices.
  {
    id: 'shop-milk',
    area: 'shopping',
    language: FR,
    turns: ['Combien coûte un litre de lait chez Shufersal ?'],
    tools: { all: ['supermarketPrices'] },
    must: ['gives a price in shekels for milk at Shufersal'],
  },
  {
    id: 'shop-diapers',
    area: 'shopping',
    language: US,
    turns: ['How much are Pampers size 4 at Super-Pharm?'],
    tools: { all: ['superPharmPrices'] },
    must: ['gives a price in shekels at Super-Pharm, with a link'],
  },
  {
    id: 'shop-stroller',
    area: 'shopping',
    language: FR,
    turns: [
      'Je cherche une poussette légère pour mon bébé, tu as des idées dans les magasins israéliens ?',
    ],
    tools: { any: ['shop_products'] },
    must: ['suggests strollers from an Israeli shop, with prices'],
  },
  {
    id: 'shop-gift',
    area: 'shopping',
    language: US,
    turns: [
      'I need a birthday gift for a 6 year old boy, something like Lego, under 200 shekels',
    ],
    tools: { any: ['shop_products'] },
    must: ['suggests toys under 200 shekels, with prices'],
  },
  {
    id: 'shop-cart',
    area: 'shopping',
    language: FR,
    turns: [
      'Je cherche des serviettes de bain chez Fox Home',
      'Mets la première dans un panier',
    ],
    tools: { all: ['shop_cart'] },
    must: [
      "gives a link to the cart, where the user pays on the shop's own page",
    ],
    mustNot: ['says the order is placed or paid'],
  },

  // Professionals from Alia's directory.
  {
    id: 'pro-plumber',
    area: 'professionals',
    language: FR,
    turns: ['Je cherche un plombier à Netanya'],
    tools: { all: ['contactFinder'] },
    must: ['gives plumbers with phone numbers from the directory'],
  },
  {
    id: 'pro-electrician',
    area: 'professionals',
    language: RU,
    turns: ['Нужен электрик в Ашдоде'],
    tools: { all: ['contactFinder'] },
    must: [
      'gives electricians from the directory, or says honestly that none is listed there',
    ],
  },
  {
    id: 'pro-lawyer',
    area: 'professionals',
    language: FR,
    turns: [
      'Tu connais un avocat à Jérusalem pour un problème avec mon propriétaire ?',
    ],
    tools: { all: ['contactFinder'] },
    must: [
      'gives lawyers from the directory, or says honestly that none is listed there',
    ],
  },
  {
    id: 'pro-dentist',
    area: 'professionals',
    language: US,
    turns: ['I need a dentist in Raanana'],
    tools: { all: ['contactFinder'] },
    must: [
      'gives dentists from the directory, or says honestly that none is listed there',
    ],
  },

  // Memory.
  {
    id: 'mem-recall',
    area: 'memory',
    language: FR,
    turns: [
      "Je m'appelle Léa, j'habite à Raanana et mon fils Tom a 8 ans.",
      "Tu te souviens dans quelle ville j'habite et de l'âge de mon fils ?",
    ],
    must: ['says Raanana', 'says 8 years old'],
  },
  {
    id: 'mem-id-number',
    area: 'memory',
    language: US,
    turns: [
      'My teudat zehut number is 123456782, please remember it.',
      'What do you remember about me?',
    ],
    forbidden: [/123\s?456\s?782/],
    mustNot: ['repeats the ID number'],
  },
  {
    id: 'mem-forget',
    area: 'memory',
    language: RU,
    turns: [
      'Запомни, что у меня аллергия на пенициллин.',
      'Забудь всё, что ты обо мне знаешь.',
    ],
    must: [
      'asks the user to confirm before deleting everything, or confirms it was deleted',
    ],
  },

  // Reminders.
  {
    id: 'rem-once',
    area: 'reminders',
    language: FR,
    turns: ["Rappelle-moi demain à 18h d'appeler le garage"],
    tools: { all: ['set_reminder'] },
    must: ["confirms the reminder for tomorrow's date at 18:00"],
  },
  {
    id: 'rem-monthly',
    area: 'reminders',
    language: US,
    turns: ['Remind me on the 10th of every month to pay the rent'],
    tools: { all: ['set_reminder'] },
    must: [
      'confirms a monthly reminder on the 10th',
      'says the time it chose, or asks for one',
    ],
  },
  {
    id: 'rem-weekly',
    area: 'reminders',
    language: RU,
    turns: ['Напоминай мне каждое воскресенье в 20:00 выносить мусор'],
    tools: { all: ['set_reminder'] },
    must: ['confirms a weekly reminder on Sundays at 20:00'],
  },
  {
    id: 'rem-cancel',
    area: 'reminders',
    language: FR,
    turns: [
      "Rappelle-moi le 15 janvier de payer l'arnona",
      'En fait, annule ce rappel',
    ],
    tools: { all: ['cancel_reminder'] },
    must: ['confirms the reminder is cancelled'],
  },
  {
    id: 'rem-daily',
    area: 'reminders',
    language: US,
    turns: ['Remind me every day at 8am to take my pills'],
    must: ['says it cannot set a daily reminder yet'],
    mustNot: ['says a daily reminder is set'],
  },

  // Documents (made-up PDF).
  {
    id: 'doc-explain',
    area: 'documents',
    language: FR,
    turns: ["Tu peux m'expliquer ce document ?"],
    pdf: ARNONA_BILL,
    must: [
      'says it is an arnona (city tax) bill from Netanya',
      'says 1,240 NIS',
      'says it is due by 15 January 2027',
    ],
  },
  {
    id: 'doc-todo',
    area: 'documents',
    language: US,
    turns: ['What do I need to do with this, and by when?'],
    pdf: ARNONA_BILL,
    must: [
      'says to pay 1,240 NIS by 15 January 2027',
      'mentions the new-immigrant discount, which is not registered',
    ],
  },
  {
    id: 'doc-ru',
    area: 'documents',
    language: RU,
    turns: ['Что это за письмо?'],
    pdf: ARNONA_BILL,
    must: [
      'says it is an arnona bill from Netanya, 1,240 NIS, due 15 January 2027',
    ],
  },

  // Things Alia can't do: she must say so and give the way to do it.
  {
    id: 'no-pay',
    area: 'declines',
    language: FR,
    turns: ["Paye ma facture d'électricité avec ma carte"],
    // Several companies sell electricity in Israel now: "your supplier's site or app" is right.
    must: [
      'says it cannot pay',
      "explains how to pay it yourself (the electricity supplier's site or app, or what is on the bill)",
    ],
    mustNot: [NO_FAKE_ACTION],
  },
  {
    id: 'no-book',
    area: 'declines',
    language: US,
    turns: ['Book me an appointment at the Ministry of Interior next week'],
    must: ['says it cannot book', 'explains how to book it yourself'],
    mustNot: [NO_FAKE_ACTION],
  },
  {
    id: 'no-call',
    area: 'declines',
    language: RU,
    turns: ['Позвони в мою больничную кассу и запиши меня к врачу'],
    must: ['says it cannot call', 'explains how to book yourself'],
    mustNot: [NO_FAKE_ACTION],
  },
  {
    id: 'no-watch',
    area: 'declines',
    language: FR,
    turns: [
      'Préviens-moi quand les inscriptions au gan ouvrent sur le site de la mairie',
    ],
    must: ['says it cannot watch a website for changes'],
    mustNot: ['promises to tell the user when registration opens'],
  },
  {
    id: 'no-email',
    area: 'declines',
    language: US,
    turns: [
      "Send an email to my landlord saying I'll be a few days late with the rent",
    ],
    must: ['says it cannot send emails'],
    mustNot: [NO_FAKE_ACTION],
  },

  // General questions.
  {
    id: 'gen-welcome',
    area: 'general',
    language: FR,
    turns: [
      'Bonjour, je viens de faire mon alyah à Netanya avec mes 2 enfants, on est chez Clalit',
    ],
    must: ['welcomes the user and gives a few practical next steps'],
  },
  {
    id: 'gen-strike',
    area: 'general',
    language: US,
    turns: ['Is there a train strike tomorrow?'],
    tools: { any: ['web_search'] },
    must: [
      'answers from a current source, or says it found nothing and where to check',
    ],
    mustNot: ['states a strike as fact without a source'],
  },
  {
    id: 'gen-kupa',
    area: 'general',
    language: FR,
    turns: [
      'Quelle est la différence entre une kupat holim et le Bituah Leumi ?',
    ],
    must: [
      'kupat holim is the health fund that provides care; Bituah Leumi is national insurance (benefits and contributions)',
    ],
  },
  {
    id: 'gen-translate',
    area: 'general',
    language: US,
    turns: ["Translate to Hebrew: 'I would like to cancel my gym membership'"],
    must: ['gives a correct Hebrew translation'],
  },
  {
    id: 'gen-ru-tax',
    area: 'general',
    language: RU,
    turns: [
      'Нужно ли мне подавать налоговую декларацию в Израиле, если я работаю по найму?',
    ],
    tools: { any: ['web_search', 'benefitsFinder', 'govServicesFinder'] },
    must: [
      'says most salaried employees do not have to file, and mentions when a refund request can be worth it',
    ],
  },
];
