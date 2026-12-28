import { z } from "zod";
const id = z.string().min(1).max(512);
const reply = z.object({ id });
const base = z.object({
  id,
  timestamp: z.string().regex(/^\d{1,10}$/),
  from: z
    .string()
    .regex(/^\d{7,15}$/)
    .nullish(),
  from_user_id: id.nullish(),
});
export const message = z
  .discriminatedUnion("type", [
    base.extend({
      type: z.literal("text"),
      text: z.object({ body: z.string().max(4096) }),
    }),
    base.extend({
      type: z.literal("image"),
      image: z.object({ id: id.regex(/^\d+$/) }),
    }),
    base.extend({ type: z.literal("button"), button: z.object({ text: id }) }),
    base.extend({
      type: z.literal("interactive"),
      interactive: z.union([
        z.object({ button_reply: reply }),
        z.object({ list_reply: reply }),
      ]),
    }),
  ])
  .refine((m) => m.from || m.from_user_id);
export type Message = z.infer<typeof message>;
export const status = z.object({
  id,
  status: id,
  timestamp: z.string().regex(/^\d{1,10}$/),
});
export const hook = z.object({
  object: z.literal("whatsapp_business_account"),
  entry: z.array(
    z.object({ changes: z.array(z.object({ field: id, value: z.unknown() })) }),
  ),
});
export const change = z.object({
  metadata: z.object({ phone_number_id: id.regex(/^\d+$/) }),
  messages: z.array(z.unknown()).default([]),
  statuses: z.array(z.unknown()).default([]),
  contacts: z
    .array(z.object({ profile: z.object({ name: z.string() }).optional() }))
    .default([]),
});
export type Template =
  | "order_confirmation_utility"
  | "review_request_marketing"
  | "celebration_reminder_marketing"
  | "baker_alert_utility";
type Row = { id: string; title: string };
export type Content =
  | { type: "text"; text: { body: string } }
  | {
      type: "interactive";
      interactive: { body: { text: string } } & (
        | {
            type: "button";
            action: { buttons: { type: "reply"; reply: Row }[] };
          }
        | {
            type: "list";
            action: { button: string; sections: { rows: Row[] }[] };
          }
      );
    }
  | {
      type: "template";
      template: {
        name: Template;
        language: { code: "en_US" };
        components: {
          type: "body";
          parameters: { type: "text"; text: string }[];
        }[];
      };
    };
export type Payload = Content & { messaging_product: "whatsapp"; to: string };
export function template(name: Template, ...args: string[]): Content {
  return {
    type: "template",
    template: {
      name,
      language: { code: "en_US" },
      components: [
        {
          type: "body",
          parameters: args.map((text) => ({
            type: "text",
            text: text.replace(/\s+/g, " ").trim(),
          })),
        },
      ],
    },
  };
}
export function say(text: string, options: string[] = []): Content {
  const rows = options.map((title) => ({ id: title, title }));
  if (!rows.length) return { type: "text", text: { body: text } };
  if (rows.length <= 3)
    return {
      type: "interactive",
      interactive: {
        type: "button",
        body: { text },
        action: { buttons: rows.map((reply) => ({ type: "reply", reply })) },
      },
    };
  return {
    type: "interactive",
    interactive: {
      type: "list",
      body: { text },
      action: { button: "Choose", sections: [{ rows }] },
    },
  };
}
