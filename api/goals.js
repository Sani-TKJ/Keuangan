import { neon } from "@neondatabase/serverless";

const sql = neon(process.env.DATABASE_URL);

const num = (v) => Number(v || 0);

function positive(value) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

// "2027-12" atau "2027-12-05" -> hari terakhir bulan itu. undefined = format salah.
function lastDayOfMonth(value) {
  if (!value) return null;
  const m = String(value).match(/^(\d{4})-(0[1-9]|1[0-2])/);
  if (!m || +m[1] < 2000 || +m[1] > 2100) return undefined;
  return new Date(Date.UTC(+m[1], +m[2], 0)).toISOString().slice(0, 10);
}

const MAX_IMAGE_BASE64 = 3_000_000; // sekitar 2.2 MB gambar asli (batas body Vercel 4.5 MB)

// Terima base64 (boleh berawalan data:...;base64,). Tipe file ditentukan dari isi, bukan dari klaim pengirim.
function parseImage(raw) {
  const data = String(raw ?? "").replace(/^data:[^,]*,/, "").replace(/\s+/g, "");
  if (!data) return { error: "Foto kosong" };
  if (data.length > MAX_IMAGE_BASE64) return { error: "Foto terlalu besar (maksimal sekitar 2 MB)" };
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return { error: "Format foto tidak valid" };
  const head = Buffer.from(data.slice(0, 16), "base64");
  let mime = null;
  if (head[0] === 0xff && head[1] === 0xd8) mime = "image/jpeg";
  else if (head[0] === 0x89 && head.toString("ascii", 1, 4) === "PNG") mime = "image/png";
  else if (head.toString("ascii", 0, 4) === "RIFF" && head.toString("ascii", 8, 12) === "WEBP") mime = "image/webp";
  if (!mime) return { error: "Foto harus berformat JPG, PNG, atau WebP" };
  return { data, mime };
}

async function saveImage(goalId, userId, image) {
  await sql`
    INSERT INTO goal_images (goal_id, user_id, mime, data, updated_at)
    VALUES (${goalId}, ${userId}, ${image.mime}, ${image.data}, now())
    ON CONFLICT (goal_id) DO UPDATE SET mime = EXCLUDED.mime, data = EXCLUDED.data, updated_at = now()`;
}

async function freeBalance(userId) {
  const [t] = await sql`
    SELECT COALESCE(SUM(CASE WHEN type = 'income' THEN amount WHEN type = 'expense' THEN -amount ELSE 0 END), 0) AS bal
    FROM transactions WHERE user_id = ${userId}`;
  const [s] = await sql`SELECT COALESCE(SUM(amount), 0) AS saved FROM savings WHERE user_id = ${userId}`;
  return { balance: num(t.bal) - num(s.saved), saved: num(s.saved) };
}

async function getGoals(userId, id = null) {
  const rows = await sql`
    SELECT g.id, g.kind, g.name, g.target_amount, g.status, g.created_at, g.done_at,
           to_char(g.deadline, 'YYYY-MM-DD') AS deadline,
           EXISTS (SELECT 1 FROM goal_images i WHERE i.goal_id = g.id) AS has_image,
           (SELECT extract(epoch FROM i.updated_at)::bigint FROM goal_images i WHERE i.goal_id = g.id) AS image_v,
           COALESCE(SUM(s.amount), 0) AS saved
    FROM goals g
    LEFT JOIN savings s ON s.goal_id = g.id
    WHERE g.user_id = ${userId} AND (${id}::int IS NULL OR g.id = ${id}::int)
    GROUP BY g.id
    ORDER BY (g.status = 'done'), g.created_at DESC`;
  return rows.map((g) => ({ ...g, target_amount: num(g.target_amount), saved: num(g.saved), image_v: g.image_v ? num(g.image_v) : null }));
}

async function respond(res, code, message, userId, goalId) {
  const [goal] = goalId ? await getGoals(userId, goalId) : [];
  const bal = await freeBalance(userId);
  return res.status(code).json({ success: true, message, data: goal || null, ...bal });
}

const fail = (res, code, message) => res.status(code).json({ success: false, message });

export default async function handler(req, res) {
  if (!process.env.DATABASE_URL) return fail(res, 500, "DATABASE_URL belum diatur");

  try {
    if (req.method === "GET") {
      const { user_id } = req.query;
      if (!user_id) return fail(res, 400, "user_id wajib diisi");
      const userId = String(user_id);
      const [data, bal] = await Promise.all([getGoals(userId), freeBalance(userId)]);
      return res.status(200).json({ success: true, data, ...bal });
    }

    if (req.method === "POST") {
      const body = req.body ?? {};
      if (!body.user_id) return fail(res, 400, "user_id wajib diisi");
      const userId = String(body.user_id);
      const action = String(body.action || "");

      if (action === "create") {
        const kind = body.kind === "target" ? "target" : "wishlist";
        const name = String(body.name ?? "").trim().slice(0, 60);
        const target = positive(body.target_amount);
        const deadline = lastDayOfMonth(body.deadline);
        if (!name) return fail(res, 400, "Nama wajib diisi");
        if (!target) return fail(res, 400, "Target harus lebih dari 0");
        if (deadline === undefined) return fail(res, 400, "Format deadline harus YYYY-MM");
        const image = body.image ? parseImage(body.image) : null;
        if (image?.error) return fail(res, 400, image.error);

        const [row] = await sql`
          INSERT INTO goals (user_id, kind, name, target_amount, deadline)
          VALUES (${userId}, ${kind}, ${name}, ${target}, ${deadline}::date)
          RETURNING id`;
        if (image) await saveImage(row.id, userId, image);
        return respond(res, 201, "Goal berhasil dibuat", userId, row.id);
      }

      const goalId = positive(body.goal_id);
      const [goal] = goalId ? await getGoals(userId, goalId) : [];
      if (!goal) return fail(res, 404, "Goal tidak ditemukan. Cek ID di daftar wishlist.");

      if (action === "set_image") {
        const image = parseImage(body.image);
        if (image.error) return fail(res, 400, image.error);
        await saveImage(goal.id, userId, image);
        return respond(res, 200, "Foto disimpan", userId, goal.id);
      }

      if (action === "remove_image") {
        await sql`DELETE FROM goal_images WHERE goal_id = ${goal.id}::int AND user_id = ${userId}`;
        return respond(res, 200, "Foto dihapus", userId, goal.id);
      }

      if (goal.status !== "active") return fail(res, 400, "Goal ini sudah selesai.");

      if (action === "save") {
        const amount = positive(body.amount);
        if (!amount) return fail(res, 400, "Nominal harus lebih dari 0");

        // Atomik: hanya masuk kalau nominal <= sisa uang bebas
        const ins = await sql`
          INSERT INTO savings (goal_id, user_id, amount)
          SELECT ${goal.id}::int, ${userId}::text, ${amount}::bigint
          WHERE ${amount}::numeric <=
            (SELECT COALESCE(SUM(CASE WHEN type = 'income' THEN amount WHEN type = 'expense' THEN -amount ELSE 0 END), 0)
               FROM transactions WHERE user_id = ${userId})
            - (SELECT COALESCE(SUM(amount), 0) FROM savings WHERE user_id = ${userId})
          RETURNING id`;
        if (!ins.length) {
          const { balance } = await freeBalance(userId);
          return fail(res, 400, `Sisa uang tidak cukup. Sisa uang kamu Rp${balance.toLocaleString("id-ID")}.`);
        }
        return respond(res, 200, "Tabungan bertambah", userId, goal.id);
      }

      if (action === "withdraw") {
        const amount = positive(body.amount);
        if (!amount) return fail(res, 400, "Nominal harus lebih dari 0");

        const ins = await sql`
          INSERT INTO savings (goal_id, user_id, amount)
          SELECT ${goal.id}::int, ${userId}::text, ${-amount}::bigint
          WHERE (SELECT COALESCE(SUM(amount), 0) FROM savings WHERE goal_id = ${goal.id}::int) >= ${amount}::bigint
          RETURNING id`;
        if (!ins.length) {
          return fail(res, 400, `Tabungan di goal ini hanya Rp${goal.saved.toLocaleString("id-ID")}.`);
        }
        return respond(res, 200, "Tabungan ditarik ke sisa uang", userId, goal.id);
      }

      if (action === "complete") {
        if (goal.saved <= 0) return fail(res, 400, "Belum ada tabungan di goal ini.");
        const queries = [];
        if (goal.kind === "wishlist") {
          queries.push(sql`
            INSERT INTO transactions (user_id, type, category, description, amount)
            VALUES (${userId}, 'expense', 'Wishlist', ${`Beli ${goal.name}`}, ${goal.saved})`);
        }
        queries.push(
          sql`INSERT INTO savings (goal_id, user_id, amount) VALUES (${goal.id}, ${userId}, ${-goal.saved})`,
          sql`UPDATE goals SET status = 'done', done_at = now() WHERE id = ${goal.id}`
        );
        await sql.transaction(queries);
        const msg = goal.kind === "wishlist" ? "Wishlist terbeli, pengeluaran dicatat" : "Target selesai, tabungan kembali ke sisa uang";
        return respond(res, 200, msg, userId, goal.id);
      }

      return fail(res, 400, "action harus create, save, withdraw, complete, set_image, atau remove_image");
    }

    if (req.method === "DELETE") {
      const { user_id, id } = req.body ?? {};
      const goalId = positive(id);
      if (!user_id || !goalId) return fail(res, 400, "user_id dan id goal wajib diisi");
      // savings ikut terhapus (CASCADE) -> uangnya otomatis balik ke sisa uang
      const del = await sql`DELETE FROM goals WHERE id = ${goalId} AND user_id = ${String(user_id)} RETURNING id, name`;
      if (!del.length) return fail(res, 404, "Goal tidak ditemukan");
      return respond(res, 200, `Goal "${del[0].name}" dihapus, tabungannya kembali ke sisa uang`, String(user_id), null);
    }

    res.setHeader("Allow", "GET, POST, DELETE");
    return fail(res, 405, "Method not allowed");
  } catch (error) {
    console.error("goals API error:", error);
    return fail(res, 500, "Terjadi kesalahan server");
  }
}
