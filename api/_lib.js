// Shared server code for the members portal: database, sessions, permissions.
import { neon } from "@neondatabase/serverless";
import crypto from "node:crypto";

// q(text, params) -> rows. Tests swap in another driver with setQuery().
let driver = null;
export function setQuery(fn) { driver = fn; }
export async function q(text, params = []) {
  if (!driver) { const sql = neon(process.env.DATABASE_URL || process.env.STORAGE_DATABASE_URL); driver = (t, p) => sql.query(t, p); }
  return driver(text, params);
}

export const COOKIE = "genesis_session";
export const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
export const token = () => crypto.randomBytes(32).toString("base64url");

export function cookie(req, name) {
  const m = (req.headers.cookie || "").match(new RegExp("(?:^|; )" + name + "=([^;]+)"));
  return m ? decodeURIComponent(m[1]) : null;
}
export function setSession(res, id, maxAge) {
  res.setHeader("Set-Cookie", `${COOKIE}=${id}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`);
}

// The signed-in person (with access level and capabilities), or null.
export async function currentUser(req) {
  const sid = cookie(req, COOKIE);
  if (!sid) return null;
  const [p] = await q(`select p.* from sessions s join people p on p.id = s.person_id
                        where s.id = $1 and s.expires_at > now()`, [sha256(sid)]);
  if (!p) return null;
  const caps = await q(`select action from capabilities where level = $1`, [p.access_level]);
  p.caps = new Set(caps.map((c) => c.action));
  return p;
}
// owner (Ben) > admin > staff > member > volunteer. Owner and admin can do everything,
// except editing people's records (names, emails, roles, access), which only the owner can do.
export const isAdmin = (user) => ["owner", "admin"].includes(user?.access_level);
export const isOwner = (user) => user?.access_level === "owner";
export const can = (user, action) => action === "people.edit" ? isOwner(user) : isAdmin(user) || !!user?.caps?.has(action);

// What the signed-in person can see. core: active board or staff (sees workflow templates);
// all: admins, active board members and project.view_all holders (see every project).
const inBodies = async (u, bodies) => (await q(`select 1 from memberships where person_id = $1 and body_id = any($2::text[]) and status = 'active'`, [u.id, bodies])).length > 0;
export async function scope(u) {
  const admin = isAdmin(u);
  return { admin, core: admin || (await inBodies(u, ["board", "staff"])), all: admin || u.caps.has("project.view_all") || (await inBodies(u, ["board"])) };
}
export const SUGGESTION = ["suggested", "not_adopted"]; // suggestions are projects in these states; everyone sees them
export async function canSeeProject(u, p, sc) {
  if (!p) return false;
  sc ||= await scope(u);
  if (p.is_template) return sc.core;
  if (sc.all || SUGGESTION.includes(p.status) || p.owner_id === u.id) return true;
  return (await q(`select 1 from tasks where project_id = $1 and assignee_id = $2`, [p.id, u.id])).length > 0;
}

export async function requireUser(req, res) {
  const u = await currentUser(req);
  if (!u) { res.status(401).json({ error: "Not signed in" }); return null; }
  return u;
}
export function fail(res, code, msg) { res.status(code).json({ error: msg }); }

// Vercel Blob credentials: a read-write token if set, else the project's OIDC token with BLOB_STORE_ID.
export function blobAuth(req) {
  if (process.env.BLOB_READ_WRITE_TOKEN) return { token: process.env.BLOB_READ_WRITE_TOKEN };
  const oidcToken = req.headers["x-vercel-oidc-token"] || process.env.VERCEL_OIDC_TOKEN;
  return oidcToken ? { oidcToken, storeId: process.env.BLOB_STORE_ID } : {};
}

// Create a one-time sign-in link and email it (or return it, off production, when no mail service is set).
export async function sendSignIn(req, person, email, { invitedBy = null, days = 0 } = {}) {
  const t = token();
  await q(`delete from login_tokens where person_id = $1 and (used_at is not null or expires_at < now())`, [person.id]);
  await q(`insert into login_tokens (token_hash, person_id, expires_at) values ($1, $2, now() + $3::interval)`,
    [sha256(t), person.id, days ? `${days} days` : "15 minutes"]);
  const origin = process.env.SITE_URL || `https://${req.headers.host}`;
  const link = `${origin}/api/auth/verify?t=${t}`;
  const first = person.name.split(" ")[0];
  const text = invitedBy
    ? `Hi ${first},\n\n${invitedBy} has added you to the Genesis Institute members portal, where you'll find projects, tasks, announcements and paperwork.\n\nSign in here (the link works once, within ${days} days):\n${link}\n\nAfter that, sign in any time at ${origin}/admin with this email address.`
    : `Hi ${first},\n\nSign in to the Genesis members portal:\n${link}\n\nThe link works once and expires in 15 minutes. If you didn't ask for it, ignore this email.`;
  if (process.env.RESEND_API_KEY) {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: process.env.MAIL_FROM || "Genesis Institute <portal@genesisinstitution.org>", to: email,
        subject: invitedBy ? "You've been added to the Genesis members portal" : "Your Genesis sign-in link", text }),
    });
    if (!r.ok) { console.error("resend failed", r.status, await r.text()); return { sent: false }; }
    return { sent: true };
  }
  if (process.env.VERCEL_ENV !== "production") return { sent: false, devLink: link };
  console.error("RESEND_API_KEY missing: email not sent");
  return { sent: false };
}
