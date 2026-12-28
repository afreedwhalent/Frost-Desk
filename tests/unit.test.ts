import { test, expect } from "vitest";
import { createHmac } from "node:crypto";
import { verify } from "../src/security/signature.js";
import {
  step,
  upi,
  type State,
  type Draft,
} from "../src/flows/cakeOrderFsm.js";
test("signature authenticates the exact bytes and rejects malformed lengths", () => {
  const body = Buffer.from('{ "a":1 }'),
    key = crypto.randomUUID();
  const mac = "sha256=" + createHmac("sha256", key).update(body).digest("hex");
  expect(verify(body, mac, key)).toBe(true);
  expect(verify(Buffer.from('{"a":1}'), mac, key)).toBe(false);
  for (const h of [undefined, "", "sha256=x", mac + "0"])
    expect(verify(body, h, key)).toBe(false);
});
const run = (s: State, d: Draft, input: string) =>
  step(s, d, input, "2028-01-01", { Vanilla: 800 });
test("FSM collects a validated order and quotes half in INR", () => {
  let current = run("IDLE", {}, "hi");
  for (const value of [
    "Birthday",
    "Vanilla",
    "1.5",
    "yes",
    "2028-02-29 morning",
    "Sam",
    "skip",
    "Confirm + updates",
  ])
    current = run(current.state, current.draft, value);
  expect(current).toMatchObject({
    state: "IDLE",
    consent: true,
    order: {
      eggless: true,
      slot: "morning",
      advance: 600,
      price: 1200,
      occasionDate: "2028-02-29",
    },
  });
  expect(upi("b@upi", "A & B", 600)).toBe(
    "upi://pay?pa=b%40upi&pn=A%20%26%20B&am=600&cu=INR",
  );
});
test("invalid dates, weights and unexpected text cannot advance a draft", () => {
  for (const date of [
    "2028-02-30",
    "2027-01-01",
    "2030-13-10",
    "2030-01-01 evening 2029-12-31",
  ])
    expect(run("AWAITING_DATE", {}, date).state).toBe("AWAITING_DATE");
  for (const w of ["0", "NaN", "1.2", "21"])
    expect(run("AWAITING_WEIGHT", {}, w).state).toBe("AWAITING_WEIGHT");
  expect(run("AWAITING_CONFIRMATION", {}, "ok").order).toBeUndefined();
  expect(run("AWAITING_PHOTO", { occasion: "A" }, "cancel")).toMatchObject({
    draft: {},
    state: "IDLE",
  });
  expect(run("AWAITING_DATE", { occasion: "A" }, "restart")).toMatchObject({
    draft: {},
    state: "AWAITING_OCCASION",
  });
});
test("discounts preserve paise and round a half-paisa deposit up", () => {
  const draft = {
    weight: 0.5,
    flavor: "Vanilla",
    occasion: "Birthday",
    date: "2028-03-01",
    occasionDate: "2028-03-01",
    slot: "morning",
    eggless: true,
  };
  const quote = (choice: string) =>
    step(
      "AWAITING_PHOTO",
      draft,
      choice,
      "2028-01-01",
      { Vanilla: 701 },
      "offer",
    );
  expect(quote("https://example.org").state).toBe("AWAITING_PHOTO");
  expect(quote("DELIVERY 123 Test Street").draft).toMatchObject({
    discount: 35.05,
    price: 315.45,
    advance: 157.73,
    offer: "offer",
    fulfillment: "DELIVERY 123 Test Street",
  });
});
