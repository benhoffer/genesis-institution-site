// Vercel Blob client uploads: the browser sends the file straight to Blob storage after this issues a token.
import { handleUpload } from "@vercel/blob/client";
import { requireUser, can, fail } from "./_lib.js";

export default async function handler(req, res) {
  const u = await requireUser(req, res); if (!u) return;
  try {
    const out = await handleUpload({
      request: req, body: req.body,
      onBeforeGenerateToken: async () => {
        if (!can(u, "document.upload")) throw new Error("You don't have permission to upload");
        return { addRandomSuffix: true, maximumSizeInBytes: 50 * 1024 * 1024, tokenPayload: u.id };
      },
      onUploadCompleted: async () => {}, // the browser records the document through /api/write
    });
    res.status(200).json(out);
  } catch (e) { fail(res, 400, e.message); }
}
