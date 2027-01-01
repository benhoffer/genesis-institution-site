// POST: end the session.
import { q, sha256, cookie, COOKIE, setSession } from "../_lib.js";

export default async function handler(req, res) {
  const sid = cookie(req, COOKIE);
  if (sid) await q(`delete from sessions where id = $1`, [sha256(sid)]);
  setSession(res, "", 0);
  res.status(200).json({ ok: true });
}
