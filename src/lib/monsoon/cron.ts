import { createHash, timingSafeEqual } from "node:crypto";

const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest();

/** Whether Vercel Cron is calling. Both sides are hashed first, so the compare takes the same time whatever the lengths. */
export function cronAuthorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET ?? "";
  const given = request.headers.get("authorization") ?? "";
  const ok = timingSafeEqual(sha256(`Bearer ${secret}`), sha256(given));
  return ok && secret.length > 0;
}
