import { createHmac, timingSafeEqual } from "node:crypto";
export function equal(a: string, b: string) {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
export function verify(
  raw: Buffer,
  header: string | undefined,
  secret: string,
) {
  return (
    Buffer.isBuffer(raw) &&
    !!header &&
    equal(
      header,
      "sha256=" + createHmac("sha256", secret).update(raw).digest("hex"),
    )
  );
}
