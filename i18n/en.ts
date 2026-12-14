// English is the source of truth for the string keys: the other languages are
// typed `Record<StringKey, string>`, so a missing key fails `pnpm typecheck`.
//
// {name} placeholders are filled in by the translator (see index.ts). The
// translator always provides {drink} (the drink topic, e.g. "coffee"), {Drink}
// (capitalised) and {role} (e.g. "Barista"); other placeholders, like
// {message} and {number}, are filled in by the page's own script.
export const en = {
  "drink.barista": "coffee",
  "drink.smoothie": "smoothie",
  "drink.cocktail": "drinks",
  "role.barista": "Barista",
  "role.smoothie": "Smoothie Bartender",
  "role.cocktail": "Mixologist",
  "menu.andMore": "and more",

  "greeting.event": "Welcome to {event}! I'm Olivia. I can answer your Twilio questions or help with a {drink} question. What's on your mind?",
  "greeting.plain": "Hi, I'm Olivia. I can answer your Twilio questions or help with a {drink} question. What's on your mind?",

  "lang.label": "Language",

  "header.brand": "Olivia — AI {role}",
  "header.connecting": "Connecting…",
  "header.complete": "✓ Call complete",

  "start.meet": "Meet Olivia",
  "start.role": "Your AI {role} — powered by Twilio",
  "start.drinkCard.title": "Ask a {drink} question",
  "start.drinkCard.desc": "Curious about ingredients or how something is made? Olivia knows it all.",
  "start.twilioCard.title": "Ask something about Twilio",
  "start.twilioCard.desc": "Curious about Twilio products, APIs, or pricing? Olivia can help.",
  "start.orderCard.title": "Place a {drink} order",
  "start.optional": "Optional",
  "start.phonePlaceholder": "Enter your phone number (optional)",
  "start.startBtn": "Tap to Start",
  "start.starting": "Starting call…",
  "start.ringing": "Ringing…",
  "start.error": "Error: {message}",
  "start.callFailed": "Sorry, the call couldn't connect. Please let a staff member know.",
  "start.tryAgain": "Try again",
  "start.attract.title1": "Pick up to talk",
  "start.attract.title2": "to our AI",
  "start.attract.sub": "Chat with Olivia — ask about Guinness pint prices across the UK, or ask a {drink} question.",
  "start.attract.dismiss": "Dismiss",

  "call.title": "Live Call",
  "call.task.drink": "{Drink} question",
  "call.task.twilio": "Twilio question",
  "call.task.order": "{Drink} order",
  "call.back": "← Back to conversation",
  "call.knownFacts": "Known Facts",
  "call.pastVisits": "Past Visits",
  "call.listening": "Listening for conversation…",
  "call.viBtn": "Voice Intelligence ✨",
  "call.live": "Live",
  "call.ended": "Call ended",
  "call.bookend": "📞 Call Ended",
  "call.you": "You",
  "call.orderPlaced": "Order Placed",
  "call.orderNumber": "Order #{number}",
  "call.questionAnswered": "Question Answered",
  "call.twilioAnswered": "Twilio Question Answered",
  "call.traitInferred": "Trait Inferred",
  "call.nothingYet": "Nothing yet",

  "summary.title": "Call Summary",
  "summary.sentimentLabel": "Conversation Sentiment",
  "summary.analysing": "Analysing…",
  "summary.positive": "Positive",
  "summary.neutral": "Neutral",
  "summary.negative": "Negative",
  "summary.summaryLabel": "Conversation Summary",
  "summary.generating": "Generating summary…",
  "summary.newConversation": "Start a new conversation",
  "summary.stillThere": "Still there?",
  "summary.returning": "Returning to start in…",
  "summary.keepReading": "Keep reading",
  "summary.goToStart": "Go to start",
} as const satisfies Record<string, string>;

export type StringKey = keyof typeof en;
