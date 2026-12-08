import { neon } from "@neondatabase/serverless";

const sql = neon(process.env.DATABASE_URL);

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).end();
  }
  if (!process.env.DATABASE_URL) return res.status(500).end();

  const id = Number(req.query.id);
  const userId = String(req.query.user_id || "");
  if (!Number.isSafeInteger(id) || id <= 0 || !userId) return res.status(400).end();

  try {
    const [row] = await sql`
      SELECT mime, data FROM goal_images WHERE goal_id = ${id}::int AND user_id = ${userId}`;
    if (!row) return res.status(404).end();

    res.setHeader("Content-Type", row.mime);
    res.setHeader("X-Content-Type-Options", "nosniff");
    // Link foto selalu membawa ?v=<versi>, jadi aman di-cache lama
    res.setHeader("Cache-Control", req.query.v ? "public, max-age=31536000, immutable" : "private, max-age=300");
    return res.status(200).send(Buffer.from(row.data, "base64"));
  } catch (error) {
    console.error("goal-image API error:", error);
    return res.status(500).end();
  }
}
