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
export const can = (user, action) => user?.access_level === "admin" || user?.caps?.has(action);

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
