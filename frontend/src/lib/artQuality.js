/**
 * Quick checks on a customer's image before it's printed - used on the product
 * pages / builders (warns the customer as they upload) and in Admin > Proof maker
 * (warns the shop and ticks "ask for a better image").
 *
 * Rough print maths: ~150 pixels per inch looks sharp, ~100 is OK.
 * Chest logo ~9cm (3.5in) -> 500px is fine. Big front/back ~28cm (11in) -> needs ~1100px+.
 */

function load(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

/** True for print positions that are printed big (full front / back). */
export function isLargePosition(placement) {
  const t = String(placement || "").toLowerCase();
  return !/(breast|chest|sleeve|neck|pocket|cuff|nape|hood|leg|small|badge)/.test(t);
}

/**
 * Returns { width, height, warnings: [{ code, text }] }. Never throws - files it
 * can't read (PDF, AI, EPS) just come back with no warnings.
 *   large: true when the image will be printed big (full front / back).
 */
export async function checkArtwork(src, { large = true } = {}) {
  const out = { width: 0, height: 0, warnings: [] };
  if (!src || !/^(data:image\/|blob:|https?:|\/)/.test(String(src)) || /^data:image\/svg/.test(String(src))) return out;
  let img;
  try { img = await load(src); } catch { return out; }
  const W = img.naturalWidth, H = img.naturalHeight;
  out.width = W; out.height = H;
  const longest = Math.max(W, H);
  if (longest < 500) {
    out.warnings.push({ code: "tiny", text: `This image is very small (${W} x ${H} pixels), so it will print blurry. A bigger version (ideally 2000 pixels or more) will look much better.` });
  } else if (large && longest < 1100) {
    out.warnings.push({ code: "small", text: `This image is quite small (${W} x ${H} pixels) for a big print and may look a little blurry. Fine for a small logo - for a large print, a bigger version will look sharper.` });
  }

  // Edge checks on a small copy (fast)
  try {
    const sc = Math.min(1, 300 / longest);
    const w = Math.max(1, Math.round(W * sc)), h = Math.max(1, Math.round(H * sc));
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);
    const px = ctx.getImageData(0, 0, w, h).data;
    const at = (x, y) => (y * w + x) * 4;
    let clear = 0;
    for (let i = 3; i < px.length; i += 4) if (px[i] < 20) clear++;
    const hasTransparency = clear / (w * h) > 0.05;
    const edges = {
      top: Array.from({ length: w }, (_, x) => at(x, 0)),
      bottom: Array.from({ length: w }, (_, x) => at(x, h - 1)),
      left: Array.from({ length: h }, (_, y) => at(0, y)),
      right: Array.from({ length: h }, (_, y) => at(w - 1, y)),
    };
    if (hasTransparency) {
      // A logo on a see-through background whose shapes run into the edge = cut off.
      const cut = Object.entries(edges).filter(([, idx]) => idx.filter((i) => px[i + 3] > 200).length / idx.length > 0.12).map(([k]) => k);
      if (cut.length) out.warnings.push({ code: "cutoff", text: `Your design looks cut off at the ${cut.join(" and ")} edge. If part of it is missing, please upload the full version.` });
    } else {
      // Solid background: every edge pixel is (nearly) the same colour -> prints as a box.
      const all = [].concat(...Object.values(edges));
      const avg = [0, 1, 2].map((k) => all.reduce((s, i) => s + px[i + k], 0) / all.length);
      const off = all.filter((i) => Math.abs(px[i] - avg[0]) + Math.abs(px[i + 1] - avg[1]) + Math.abs(px[i + 2] - avg[2]) > 40).length / all.length;
      if (off < 0.04) {
        const white = avg.every((v) => v > 235);
        out.warnings.push({ code: "background", text: `This image has a solid ${white ? "white " : ""}background, which will print as a ${white ? "white " : ""}box around your design. If you don't want that, upload a PNG with a see-through background - or tell us in the print notes and we'll remove it.` });
      }
    }
  } catch { /* cross-site image - skip the edge checks */ }
  return out;
}

/** One line for the order (design_meta.art_check), e.g. "Front: very small (400x300); cut off". */
export function summariseChecks(label, result) {
  if (!result || !result.warnings.length) return "";
  const words = { tiny: "very small", small: "small for a big print", cutoff: "looks cut off", background: "solid background" };
  return `${label}: ${result.warnings.map((w) => words[w.code] || w.code).join(", ")} (${result.width}x${result.height}px)`;
}
