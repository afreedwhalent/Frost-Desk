"use strict";
const el = (id) => document.getElementById(id);
let token = "",
  offset = 0,
  version = 0;
function logout() {
  version++;
  token = "";
  offset = 0;
  el("demoCheck").hidden = true;
  el("lastSend").textContent = "";
  el("filter").value = "";
  el("cards").replaceChildren();
  el("title").textContent = el("notice").textContent = el("key").value = "";
  el("login").hidden = false;
  el("desk").hidden = el("out").hidden = true;
}
async function api(path, body) {
  const response = await fetch("/shop/" + path, {
    redirect: "error",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    method: path === "demo-check" ? "POST" : body ? "PATCH" : "GET",
    body: JSON.stringify(body),
  });
  if (response.status === 401) throw Error("Check your personal access key.");
  if (!response.ok)
    throw Error(
      "Request failed (" +
        response.status +
        "). Refresh and check the order, amount and reference.",
    );
  return response.json();
}
function card(o, role, demo) {
  const article = document.createElement("article");
  function add(tag, value) {
    const node = document.createElement(tag);
    node.textContent = value;
    article.append(node);
    return node;
  }
  add("small", o.status.replace(/_/g, " ") + " · " + o.id);
  add("h2", o.delivery_date + " · " + o.delivery_slot);
  add(
    "p",
    o.flavor +
      " · " +
      o.weight_kg +
      " kg · " +
      (o.is_eggless ? "Eggless" : "With egg"),
  );
  add(
    "p",
    [
      o.occasion,
      o.inscription,
      o.fulfillment || "Check arrangements",
      o.contact,
    ]
      .filter(Boolean)
      .join(" / "),
  );
  add(
    "p",
    "Total ₹" + o.estimated_price_inr + " · Advance ₹" + o.advance_amount_inr,
  );
  if (o.rating) add("p", "Rating " + o.rating + "/5");
  function action(label, status) {
    add("button", label).onclick = () => {
      article.querySelector("form")?.remove();
      const form = add(
        "form",
        label + " for " + o.contact + " on " + o.delivery_date + "?",
      );
      function field(title, type) {
        const wrapper = document.createElement("label");
        wrapper.textContent = title;
        const input = document.createElement("input");
        input.type = type;
        input.required = true;
        input.autocomplete = "off";
        wrapper.append(input);
        form.append(wrapper);
        return input;
      }
      let amount, reference;
      if (!demo && status === "CONFIRMED") {
        amount = field(
          "Check your bank statement. Advance credited (₹)",
          "number",
        );
        amount.step = "0.01";
        amount.min = "0.01";
        reference = field(
          "Bank reference (6–64 letters, numbers or hyphens)",
          "text",
        );
        reference.pattern = "[a-zA-Z0-9\\-]{6,64}";
      }
      const submit = document.createElement("button"),
        back = document.createElement("button");
      submit.textContent = "Yes, " + label.toLowerCase();
      back.textContent = "Go back";
      back.type = "button";
      back.onclick = () => form.remove();
      const error = document.createElement("p");
      error.setAttribute("role", "alert");
      form.append(submit, back, error);
      (amount ?? back).focus();
      form.onsubmit = async (event) => {
        event.preventDefault();
        const body = { status };
        if (amount) {
          body.received_inr = amount.valueAsNumber;
          body.payment_reference = reference.value;
        }
        const current = version;
        submit.disabled = true;
        try {
          await api("orders/" + o.id + "/status", body);
          if (current === version) await load();
        } catch (e) {
          error.textContent = e.message;
          submit.disabled = false;
        }
      };
    };
  }
  if (o.status === "CONFIRMED") action("Mark delivered", "DELIVERED");
  if (role === "owner") {
    if (o.status === "PENDING_ADVANCE")
      action(demo ? "Simulate payment" : "Confirm payment", "CONFIRMED");
    if (["PENDING_ADVANCE", "CONFIRMED"].includes(o.status))
      action("Cancel order", "CANCELLED");
  }
  return article;
}
async function load() {
  const current = ++version;
  el("notice").textContent = "";
  try {
    const data = await api(
      "orders?offset=" +
        offset +
        (el("filter").value ? "&status=" + el("filter").value : ""),
    );
    if (version !== current) return;
    el("login").hidden = true;
    el("desk").hidden = el("out").hidden = false;
    el("title").textContent =
      data.name +
      " · " +
      data.role +
      (data.demo
        ? " · No real payments"
        : data.dryRun
          ? " · Dry run"
          : " · Live");
    el("demoCheck").hidden = !(
      data.demo &&
      data.paired &&
      data.role === "owner"
    );
    const last = data.latest;
    el("lastSend").textContent = last
      ? "Latest WhatsApp reply • " +
        (last.delivery_status ||
          (last.status === "SENT" ? "Accepted by Meta" : last.status)) +
        (last.error_code ? " • Error " + last.error_code : "") +
        (last.detail ? " • " + last.detail : "")
      : "";
    if (data.demo)
      el("notice").textContent =
        data.accountIssue ||
        (data.paired
          ? "Send Hi on WhatsApp. Choose Confirm + updates. After simulated payment and delivery, send REVIEW or REMIND in the chat."
          : "Replies locked. Set DEMO_PHONE in Render to your verified recipient number including country code, digits only.");
    el("cards").replaceChildren(
      ...data.orders.map((o) => card(o, data.role, data.demo)),
    );
    if (!data.orders.length)
      el("cards").textContent = "No orders on this page.";
    el("prev").disabled = !offset;
    el("next").disabled = data.orders.length < 50;
  } catch (e) {
    if (version === current) {
      logout();
      el("notice").textContent = e.message;
    }
  }
}
el("login").onsubmit = (e) => {
  e.preventDefault();
  token = el("key").value.trim();
  el("key").value = "";
  load();
};
el("demoCheck").onclick = async () => {
  const current = version;
  el("demoCheck").disabled = true;
  try {
    const result = await api("demo-check", {});
    if (current === version)
      el("lastSend").textContent = result.queued
        ? "Test queued. Refresh in a few seconds for the result."
        : "Send HELP from your test phone within the last 24 hours. Allow one minute between checks.";
  } catch {
    if (current === version)
      el("lastSend").textContent = "Could not queue the test. Sign in again.";
  } finally {
    el("demoCheck").disabled = false;
  }
};
el("out").onclick = logout;
el("refresh").onclick = load;
el("filter").onchange = () => {
  offset = 0;
  load();
};
el("prev").onclick = () => {
  offset -= 50;
  load();
};
el("next").onclick = () => {
  offset += 50;
  load();
};
window.addEventListener("pagehide", logout);
