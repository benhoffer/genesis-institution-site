// GET ?t=<token>: exchange a sign-in link for a 30-day session cookie.
// A link works until it expires (15 minutes; 7 days for invites), not just once, so someone who
// leaves mid-onboarding, or opens the email on another device, can click it again.
import { q, sha256, token, setSession } from "../_lib.js";

export default async function handler(req, res) {
  const t = String(req.query?.t || "");
  const [row] = t ? await q(`update login_tokens set used_at = coalesce(used_at, now())
      where token_hash = $1 and expires_at > now() returning person_id`, [sha256(t)]) : [];
  if (!row) { res.writeHead(302, { Location: "/admin?login=expired" }); return res.end(); }
  const sid = token();
  await q(`insert into sessions (id, person_id, expires_at) values ($1, $2, now() + interval '30 days')`, [sha256(sid), row.person_id]);
  setSession(res, sid, 60 * 60 * 24 * 30);
  res.writeHead(302, { Location: "/admin" });
  res.end();
}
