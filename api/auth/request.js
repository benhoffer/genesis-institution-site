// POST {email}: email a one-time sign-in link, if the address is in the directory.
// Always answers the same way, so it doesn't reveal who is a member.
import { q, sha256, token, fail } from "../_lib.js";

export default async function handler(req, res) {
  if (req.method !== "POST") return fail(res, 405, "POST only");
  const email = String(req.body?.email || "").trim().toLowerCase();
  if (!email.includes("@")) return fail(res, 400, "Enter an email address");
  const [p] = await q(`select id, name from people where lower(email) = $1`, [email]);
  let devLink;
  if (p) {
    const t = token();
    await q(`delete from login_tokens where person_id = $1 and (used_at is not null or expires_at < now())`, [p.id]);
    await q(`insert into login_tokens (token_hash, person_id, expires_at) values ($1, $2, now() + interval '15 minutes')`, [sha256(t), p.id]);
    const origin = process.env.SITE_URL || `https://${req.headers.host}`;
    const link = `${origin}/api/auth/verify?t=${t}`;
    if (process.env.RESEND_API_KEY) {
      const r = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: process.env.MAIL_FROM || "Genesis Institute <portal@genesisinstitution.org>",
          to: email,
          subject: "Your Genesis sign-in link",
          text: `Hi ${p.name.split(" ")[0]},\n\nSign in to the Genesis members portal:\n${link}\n\nThe link works once and expires in 15 minutes. If you didn't ask for it, ignore this email.`,
        }),
      });
      if (!r.ok) console.error("resend failed", r.status, await r.text());
    } else if (process.env.VERCEL_ENV !== "production") {
      devLink = link; // local/preview only, when no mail service is set up
    } else {
      console.error("RESEND_API_KEY missing: sign-in email not sent");
    }
  }
  res.status(200).json({ ok: true, ...(devLink && { devLink }) });
}
