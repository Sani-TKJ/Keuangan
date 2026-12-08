const USER_ID = "6281343229317";

function rupiah(value) {
  return new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(Number(value || 0));
}
function escapeHTML(value) {
  const div = document.createElement("div"); div.textContent = value ?? ""; return div.innerHTML;
}
function monthLabel(date) {
  const [y, m] = date.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString("id-ID", { month: "long", year: "numeric" });
}
// Selisih bulan dari sekarang sampai deadline (minimal 1). null kalau sudah lewat.
function monthsLeft(deadline) {
  const [y, m, d] = deadline.split("-").map(Number);
  const end = new Date(y, m - 1, d, 23, 59, 59);
  const now = new Date();
  if (end < now) return null;
  return Math.max(1, (y - now.getFullYear()) * 12 + (m - 1 - now.getMonth()) + 1);
}

function hint(goal, left) {
  if (goal.status === "done") return goal.kind === "wishlist" ? "Sudah terbeli" : "Target selesai";
  if (left <= 0) return "Target tercapai, siap dibeli / dicairkan";
  if (!goal.deadline) return `kurang ${rupiah(left)}`;
  const months = monthsLeft(goal.deadline);
  if (months === null) return `lewat deadline · kurang ${rupiah(left)}`;
  return `kurang ${rupiah(left)} · nabung ± ${rupiah(Math.ceil(left / months))}/bln`;
}

function goalHTML(goal) {
  const saved = Number(goal.saved), target = Number(goal.target_amount);
  const done = goal.status === "done";
  const pct = target ? Math.min(100, Math.floor((saved / target) * 100)) : 0;
  const fill = saved > 0 && pct < 4 ? 4 : pct;
  const left = Math.max(0, target - saved);
  const initial = (String(goal.name || "?").trim()[0] || "?").toUpperCase();
  const meta = `#${goal.id} · ${goal.kind === "target" ? "Target nabung" : "Wishlist"}${goal.deadline && !done ? ` · ${monthLabel(goal.deadline)}` : ""}`;
  const photo = goal.has_image
    ? `<img class="goal-photo" src="/api/goal-image?id=${goal.id}&user_id=${USER_ID}&v=${goal.image_v || 0}" alt="${escapeHTML(goal.name)}" decoding="async">`
    : "";
  return `<article class="goal ${goal.kind === "target" ? "target" : "wish"}${done ? " done" : ""}">
    <div class="goal-top"><div class="goal-emoji${photo ? " has-photo" : ""}">${escapeHTML(initial)}${photo}</div>
      <div class="goal-title"><h3 title="${escapeHTML(goal.name)}">${escapeHTML(goal.name)}</h3><small>${escapeHTML(meta)}</small></div>
      <strong class="goal-pct">${pct}%</strong></div>
    <div class="bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><i style="width:${fill}%"></i></div>
    <div class="goal-nums"><span>${rupiah(saved)}<em>terkumpul</em></span><span>${rupiah(target)}<em>target</em></span></div>
    <small class="goal-hint">${escapeHTML(hint(goal, left))}</small>
  </article>`;
}

async function load() {
  const button = document.getElementById("refreshButton"); button.disabled = true;
  try {
    const response = await fetch(`/api/goals?user_id=${USER_ID}&_=${Date.now()}`, { cache: "no-store" });
    const result = await response.json();
    if (!response.ok || !result.success) throw new Error(result.message || `HTTP ${response.status}`);
    document.getElementById("free").textContent = rupiah(result.balance);
    document.getElementById("saved").textContent = rupiah(result.saved);
    document.getElementById("goalList").innerHTML = result.data.length
      ? result.data.map(goalHTML).join("")
      : '<div class="empty">Belum ada wishlist.<br>Mulai lewat bot: .keuangan wishlist tambah 500000 sepatu</div>';
  } catch (error) {
    console.error("Wishlist error:", error);
    document.getElementById("goalList").innerHTML = '<div class="empty">Gagal memuat data. Tekan ↻ untuk coba lagi.</div>';
  } finally {
    button.disabled = false;
  }
}

// Foto gagal dimuat -> kembali ke huruf awal
document.addEventListener("error", (e) => {
  if (e.target instanceof HTMLImageElement && e.target.classList.contains("goal-photo")) e.target.remove();
}, true);

// Tap foto -> tampil besar
const lightbox = document.getElementById("lightbox");
const lightboxImg = lightbox.querySelector("img");
document.getElementById("goalList").addEventListener("click", (e) => {
  const img = e.target.closest(".goal-photo");
  if (!img) return;
  lightboxImg.src = img.src; lightboxImg.alt = img.alt; lightbox.hidden = false;
});
lightbox.addEventListener("click", () => { lightbox.hidden = true; lightboxImg.removeAttribute("src"); });

document.getElementById("refreshButton").addEventListener("click", load);
load();
