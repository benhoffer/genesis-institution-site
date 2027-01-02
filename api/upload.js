// POST raw file body (≤ 4.5 MB, Vercel's request limit) with ?title=&status=&signers=id,id and header x-filename.
// Stores the file privately in Vercel Blob and records the document. The storage address never reaches the browser.
import { put } from "@vercel/blob";
import { q, requireUser, can, fail, blobAuth, notify } from "./_lib.js";

const readBody = async (req) => { const chunks = []; for await (const c of req) chunks.push(c); return Buffer.concat(chunks); };

export default async function handler(req, res) {
  if (req.method !== "POST") return fail(res, 405, "POST only");
  const u = await requireUser(req, res); if (!u) return;
  if (!can(u, "document.upload")) return fail(res, 403, "You don't have permission to upload");
  const title = String(req.query?.title || "").trim();
  if (!title) return fail(res, 400, "Give the document a title");
  const name = decodeURIComponent(req.headers["x-filename"] || "file").replace(/[^\w.\-]+/g, "_").slice(-120);
  const body = await readBody(req);
  if (!body.length) return fail(res, 400, "Empty file");
  try {
    const blob = await put(`paperwork/${name}`, body, { access: "private", addRandomSuffix: true,
      contentType: req.headers["content-type"] || "application/octet-stream", ...blobAuth(req) });
    const signers = String(req.query?.signers || "").split(",").filter(Boolean);
    const status = String(req.query?.status || "reference").trim().toLowerCase().replace(/\s+/g, "_") || "reference";
    const [d] = await q(`insert into documents (title, storage_path, uploaded_by, signer_ids, status)
      values ($1, $2, $3, $4, $5) returning id, title, uploaded_by, signer_ids, status, note, created_at`, [title, blob.pathname, u.id, signers, status]);
    if (status === "to_sign") for (const s of signers) if (s !== u.id) await notify(s, `To sign: ${title}`, [`${u.name} uploaded "${title}" and needs your signature. It's under Paperwork.`]);
    res.status(200).json(d);
  } catch (e) { console.error("upload failed", e); fail(res, 500, "Upload failed: " + e.message); }
}
