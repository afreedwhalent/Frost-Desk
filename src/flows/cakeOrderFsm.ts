import { say, type Content } from "../whatsapp/types.js";
const states = [
  "IDLE",
  "AWAITING_OCCASION",
  "AWAITING_FLAVOR",
  "AWAITING_WEIGHT",
  "AWAITING_EGGLESS",
  "AWAITING_DATE",
  "AWAITING_INSCRIPTION",
  "AWAITING_PHOTO",
  "AWAITING_CONFIRMATION",
] as const;
export type State = (typeof states)[number];
export type Cake = {
  occasion: string;
  flavor: string;
  weight: number;
  eggless: boolean;
  date: string;
  slot: string;
  occasionDate: string;
  inscription?: string;
  fulfillment?: string;
  discount?: number;
  offer?: string;
  price: number;
  advance: number;
};
export type Draft = Partial<Cake>;
type Step = {
  state: State;
  draft: Draft;
  reply?: Content;
  order?: Cake;
  consent?: boolean;
};
export function summary(c: Cake) {
  return `${c.occasion} (${c.occasionDate}) · ${c.flavor} · ${c.weight} kg · ${c.eggless ? "eggless" : "with egg"} · ${c.fulfillment || "Pickup"} ${c.date} ${c.slot} · Inscription: ${c.inscription || "none"} · Discount ₹${c.discount || 0} · ₹${c.price}, advance ₹${c.advance}`;
}
export function upi(id: string, name: string, amount: number) {
  return (
    "upi://pay?pa=" +
    encodeURIComponent(id) +
    "&pn=" +
    encodeURIComponent(name) +
    "&am=" +
    amount +
    "&cu=INR"
  );
}
function validDate(s: string) {
  return (
    /^\d{4}-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().startsWith(s)
  );
}
export function step(
  state: State,
  draft: Draft,
  input: string,
  today: string,
  prices: Record<string, number>,
  offer?: string,
): Step {
  const text = input.trim().replace(/\s+/g, " "),
    v = text.toLowerCase();
  const d = { ...draft };
  const ask = (next: State, msg: string, buttons?: string[]): Step => ({
    state: next,
    draft: d,
    reply: say(msg, buttons),
  });
  const retry = (msg: string) => ask(state, msg);
  if (v === "cancel")
    return {
      state: "IDLE",
      draft: {},
      reply: say("Draft cancelled. Send ORDER to start again."),
    };
  if (v === "restart" || state === "IDLE")
    return {
      state: "AWAITING_OCCASION",
      draft: {},
      reply: say(
        "Welcome to Frost Desk! What’s the occasion? Type HELP for a person. Type any occasion, CANCEL or RESTART.",
        ["Birthday", "Anniversary", "Wedding"],
      ),
    };
  switch (state) {
    case "AWAITING_OCCASION":
      if (!text || text.length > 60)
        return retry("Enter an occasion up to 60 characters.");
      d.occasion = text;
      return ask(
        "AWAITING_FLAVOR",
        "Choose a flavor (₹ per kg)\n" +
          Object.entries(prices)
            .map(([k, p]) => k + " ₹" + p)
            .join("\n"),
        Object.keys(prices),
      );
    case "AWAITING_FLAVOR": {
      const flavor = Object.keys(prices).find((k) => k.toLowerCase() === v);
      if (!flavor)
        return ask(state, "Choose a listed flavor.", Object.keys(prices));
      d.flavor = flavor;
      return ask("AWAITING_WEIGHT", "Weight in kg (0.5–20, half-kg steps)?", [
        "0.5",
        "1",
        "2",
      ]);
    }
    case "AWAITING_WEIGHT":
      if (!/^\d{1,2}(\.[05])?$/.test(v) || +v < 0.5 || +v > 20)
        return retry("Enter 0.5–20 kg in half-kg steps, e.g. 1.5");
      d.weight = +v;
      return ask("AWAITING_EGGLESS", "Make it eggless?", ["Yes", "No"]);
    case "AWAITING_EGGLESS":
      if (!["yes", "no"].includes(v)) return retry("Reply Yes or No.");
      d.eggless = v === "yes";
      return ask(
        "AWAITING_DATE",
        "Delivery date YYYY-MM-DD, optional morning/afternoon/evening and occasion date. Example: 2030-05-02 morning 2030-05-03",
      );
    case "AWAITING_DATE": {
      const [date, slot = "flexible", occasionDate = date, ...extra] =
        v.split(" ");
      if (
        extra.length ||
        !validDate(date) ||
        date < today ||
        !validDate(occasionDate) ||
        occasionDate < date ||
        !["flexible", "morning", "afternoon", "evening"].includes(slot)
      )
        return retry(
          "Use today or later, YYYY-MM-DD [morning/afternoon/evening] [occasion YYYY-MM-DD on or after delivery].",
        );
      Object.assign(d, { date, slot, occasionDate });
      return ask(
        "AWAITING_INSCRIPTION",
        "What should we write on the cake? Up to 80 characters or SKIP.",
      );
    }
    case "AWAITING_INSCRIPTION":
      if (!text || text.length > 80)
        return retry("Enter up to 80 characters or SKIP.");
      d.inscription = v === "skip" ? undefined : text;
      return ask(
        "AWAITING_PHOTO",
        "Reply PICKUP or DELIVERY followed by your complete address. For custom design photos type HELP to contact the baker.",
      );
    case "AWAITING_PHOTO": {
      // Retain the existing persisted step name for customers upgrading mid-order.
      if (v === "pickup" || v === "skip") d.fulfillment = "Pickup";
      else if (/^delivery .{8,220}$/i.test(text)) d.fulfillment = text;
      else
        return retry(
          "Use PICKUP or DELIVERY followed by your complete address. For custom designs type HELP.",
        );
      const price = prices[d.flavor!];
      if (!price) return retry("Menu changed. Please RESTART.");
      const paise = price * d.weight! * 100;
      d.offer = offer;
      d.discount = offer ? Math.round(paise / 10) / 100 : 0;
      const total = paise - Math.round(d.discount * 100);
      d.price = total / 100;
      d.advance = Math.ceil(total / 2) / 100;
      return ask(
        "AWAITING_CONFIRMATION",
        summary(d as Cake) +
          "\nConfirm + updates opts into review and annual 10% offer messages. STOP unsubscribes.",
        ["Confirm", "Confirm + updates", "Cancel"],
      );
    }
    case "AWAITING_CONFIRMATION":
      if (!["confirm", "confirm + updates", "yes"].includes(v))
        return retry("Reply CONFIRM, CONFIRM + UPDATES, CANCEL or RESTART.");
      if (d.date! < today)
        return retry("Delivery date has passed. Please RESTART.");
      return {
        state: "IDLE",
        draft: {},
        order: d as Cake,
        consent: v === "confirm + updates",
      };
  }
}
