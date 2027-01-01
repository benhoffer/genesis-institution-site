// POST {email}: email a one-time sign-in link, if the address is in the directory.
// Always answers the same way, so it doesn't reveal who is a member.
import { q, fail, sendSignIn } from "../_lib.js";

export default async function handler(req, res) {
  if (req.method !== "POST") return fail(res, 405, "POST only");
  const email = String(req.body?.email || "").trim().toLowerCase();
  if (!email.includes("@")) return fail(res, 400, "Enter an email address");
  const [p] = await q(`select id, name from people where lower(email) = $1`, [email]);
  const out = p ? await sendSignIn(req, p, email) : {};
  res.status(200).json({ ok: true, ...(out.devLink && { devLink: out.devLink }) });
}
