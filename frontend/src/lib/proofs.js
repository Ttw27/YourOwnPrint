/**
 * Shared by Admin > Proof maker and Admin > Orders "Make draft proofs": which
 * order lines / files to use, where the logo goes, and the ready-written email.
 * Positions are % of the proof maker's 4:5 stage (see AdminProofMaker.jsx).
 */
export const STAGE_ASPECT = 4 / 5;
export const DEFAULT_PRINT_AREA = { x: 22, y: 20, w: 56, h: 55 };

// Order print position -> proof position label
export function positionLabel(placement, logoPosition) {
  const t = `${placement || ""} ${logoPosition || ""}`.toLowerCase();
  if (/left.?(breast|chest)/.test(t)) return "Front - left chest";
  if (/right.?(breast|chest)/.test(t)) return "Front - right chest";
  if (/left.?sleeve/.test(t)) return "Left sleeve";
  if (/right.?sleeve/.test(t)) return "Right sleeve";
  if (/neck/.test(t)) return "Back - neck";
  if (/back/.test(t)) return "Back - centre";
  return "Front - centre";
}

export function isSmallPosition(text) {
  return /chest|breast|sleeve|neck/i.test(String(text || ""));
}

/** Every line of an order (basket orders have items, single checkouts don't). */
export function orderLines(o) {
  if (o.items && o.items.length) return o.items;
  return [{ product_id: o.product_id, product_name: o.product_name, color: o.color, size_qtys: o.size_qtys, placements: o.placements, design_meta: o.design_meta }];
}

/** The customer's image files on a line: [{key, url, name}] (PDF/AI/EPS left out, listed in `other`). */
export function lineArtFiles(line) {
  const dm = (line && line.design_meta) || {};
  const all = Object.entries(dm).filter(([k, v]) => k.startsWith("art_") && k !== "art_pending" && k !== "art_check" && typeof v === "string" && v.includes("/api/")
    && !k.startsWith("art_mockup") && !k.startsWith("art_original"));
  const isVector = (v) => /\.(pdf|ai|eps|psd)(\?|$)/i.test(v);
  return {
    images: all.filter(([, v]) => !isVector(v)).map(([k, v]) => ({ key: k, url: v, name: k.slice(4).replace(/[-_]/g, " ") })),
    other: all.filter(([, v]) => isVector(v)).map(([k, v]) => ({ key: k, url: v })),
  };
}

/** Which side of the garment a print goes on, from its position name ("back print", "full-front"...). */
export function sideOf(text) {
  return /back|neck/i.test(String(text || "")) ? "back" : "front";
}

/** Width in cm the customer asked for at a position (key/name like "back-print"), or 0. */
export function askedWidthCm(line, name) {
  const norm = (t) => String(t || "").toLowerCase().replace(/[^a-z]+/g, " ").trim();
  const parts = String(((line && line.design_meta) || {}).print_sizes || "").split(" | ").filter(Boolean);
  const hit = parts.find((x) => x.includes(":") && norm(x.split(":")[0]) === norm(name)) || (parts.length === 1 && !parts[0].includes(":") ? parts[0] : "");
  const m = hit.match(/([\d.]+)\s*cm wide/i);
  return m ? Number(m[1]) : 0;
}

/**
 * Where an image starts: centred in the print area (small positions: smaller, at
 * the chest). `cm` = width the customer asked for: an adult garment's body is about
 * 53cm across and about 53% of the stage, so 1cm is about 1%.
 */
export function autoPlace(pa, aspect, small, { side = "front", cm = 0, hood = false } = {}) {
  const area = pa || DEFAULT_PRINT_AREA;
  const w = cm ? Math.max(3, Math.min(60, cm)) : area.w * (small ? 0.18 : 0.54);
  const h = (w * STAGE_ASPECT) / aspect;
  if (side === "back" && small) return { w, x: 50 - w / 2, y: hood ? 29 : area.y - 2 };
  if (side === "back") return { w, x: 50 - w / 2, y: hood ? 31 : area.y + 2 };
  if (small) return { w, x: area.x + area.w * 0.55, y: area.y + area.h * 0.08 };
  return { w, x: area.x + (area.w - w) / 2, y: area.y + Math.max(0, Math.min((area.h - h) / 3, area.h * 0.2)) };
}

/** Usual width when the customer gave no size: about 10cm for a chest logo, 30cm for a full front or
 * back - narrower for tall designs, so they're never over 40cm high. */
export function usualWidthCm(aspect, small) {
  return small ? Math.min(10, 10 * aspect) : Math.min(30, 40 * aspect);
}

/** A typical garment width (cm, armpit to armpit) for when the size chart has no chest size. */
export function typicalWidthCm(size) {
  const t = { XS: 46, S: 48, M: 53, L: 58, XL: 63, XXL: 68, "2XL": 68, "3XL": 73, "4XL": 78, "5XL": 83 };
  return t[String(size || "").toUpperCase().trim()] || 53;
}

/**
 * How wide the garment's body is in its photo, as a % of the 4:5 stage: the widest
 * gap-free run through the middle, below the sleeves. Falls back to 53% when it
 * can't tell (white garment on white, or arms touching the body).
 */
export function bodyWidthPct(img) {
  const W = 300, H = Math.round((W * img.naturalHeight) / img.naturalWidth);
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, H);
  let px;
  try { ctx.drawImage(img, 0, 0, W, H); px = ctx.getImageData(0, 0, W, H).data; } catch { return 53; }
  const ink = (x, y) => { const i = (y * W + x) * 4; return Math.min(px[i], px[i + 1], px[i + 2]) < 242; };
  const widths = [];
  for (let f = 0.62; f <= 0.86; f += 0.03) {
    const y = Math.round(H * f), mid = Math.round(W / 2);
    if (!ink(mid, y)) continue;
    let a = mid, b = mid;
    while (a > 0 && ink(a - 1, y)) a--;
    while (b < W - 1 && ink(b + 1, y)) b++;
    widths.push(b - a);
  }
  if (!widths.length) return 53;
  const shown = Math.min(1, (img.naturalWidth / img.naturalHeight) / STAGE_ASPECT);   // photo width on the stage
  const pct = (Math.min(...widths) / W) * 100 * shown;
  return pct >= 30 && pct <= 78 ? pct : 53;
}

export const isHooded = (name) => /hood/i.test(String(name || ""));

/**
 * Suppliers only send front photos, so the back view is a plain drawing in the
 * garment's colour, lined up with the front photo. Returns an SVG data URL, or ""
 * for things that aren't tops (caps, bags...), which keep their photo.
 */
export function backViewSrc(name, hex) {
  const n = String(name || "");
  if (/\b(cap|beanie|hat|bag|tote|holdall|backpack|gymsac|apron|jogger|trouser|short|shorts|legging|sock|mug|snood|scarf|towel)s?\b/i.test(n) && !/short.?sleeve/i.test(n)) return "";
  const hood = isHooded(n);
  const long = hood || /sweat|jumper|fleece|jacket|softshell|long.?sleeve|zip|quarter|coat/i.test(n);
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
  let rgb = m ? [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)) : [229, 231, 235];
  const lum = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
  if (lum < 30) rgb = rgb.map((v) => Math.max(v, 32));   // pure black would hide every seam
  const mix = (t, k) => `rgb(${rgb.map((v) => Math.round(v + (t - v) * k)).join(",")})`;
  const body = mix(0, 0);
  const line = lum < 90 ? mix(255, 0.28) : mix(0, 0.28);
  const shade = lum < 90 ? mix(255, 0.06) : mix(0, 0.07);
  const st = `stroke="${line}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"`;
  const sleeves = long
    ? `<path d="M128 78 C92 88 68 104 58 142 C42 210 32 320 28 440 L30 470 L78 470 L80 440 C84 360 92 270 98 190Z" fill="${body}" ${st}/><path d="M272 78 C308 88 332 104 342 142 C358 210 368 320 372 440 L370 470 L322 470 L320 440 C316 360 308 270 302 190Z" fill="${body}" ${st}/><path d="M28 440 L80 440 M320 440 L372 440" fill="none" ${st}/>`
    : `<path d="M128 78 C96 88 76 102 62 130 L28 204 L80 230 L100 190Z" fill="${body}" ${st}/><path d="M272 78 C304 88 324 102 338 130 L372 204 L320 230 L300 190Z" fill="${body}" ${st}/>`;
  const hem = long ? `<path d="M96 446 L304 446" fill="none" ${st}/>` : `<path d="M96 462 L304 462" fill="none" ${st}/>`;
  const top = hood
    ? `<path d="M126 80 C122 48 158 26 200 26 C242 26 278 48 274 80 C268 116 234 138 200 138 C166 138 132 116 126 80Z" fill="${shade}" ${st}/><path d="M200 26 L200 138" fill="none" ${st}/>`
    : `<path d="M160 66 C176 78 224 78 240 66 C226 60 174 60 160 66Z" fill="${shade}" ${st}/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="2000" viewBox="0 0 400 500">${sleeves}<path d="M160 66 C150 72 138 76 128 78 C108 110 98 150 98 190 L94 474 L306 474 L302 190 C302 150 292 110 272 78 C262 76 250 72 240 66 C224 76 176 76 160 66Z" fill="${body}" ${st}/>${hem}${top}</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** The customer's notes for the proof itself: long instructions are left off (they show on the page instead). */
export function proofNotes(line, orderNotes) {
  const dm = (line && line.design_meta) || {};
  const t = [dm.notes, dm.print_notes, orderNotes].filter(Boolean).join(" · ");
  return t.length > 120 ? "" : t;
}

export function customerFirstName(o) {
  const n = (((o.delivery && o.delivery.name) || "").trim().split(" ")[0]) || "";
  return n.charAt(0).toUpperCase() + n.slice(1);
}

/** The size(s) the customer asked for, for the proof's "Print" line. */
export function wantedSize(line) {
  const parts = String(((line && line.design_meta) || {}).print_sizes || "").split(" | ").filter(Boolean);
  return parts.length > 1 ? parts.join(", ") : (parts[0] || "").replace(/^[^:]*:\s*/, "");
}

// Ready-written emails; name and ref are filled in.
export function proofMessage({ name, ref, sorry, betterArt, cutOff }) {
  const hi = `Hi${name ? " " + name : ""},`;
  const open = sorry
    ? `Sorry for the delay with your order (${ref}) - we had a technical problem with our order system, which is now fixed. Thank you for your patience.`
    : `Thanks for your order (${ref}).`;
  const art = betterArt
    ? `\n\nOne thing: the image we received is quite small / low quality, so it may print a little blurry. If you have a bigger or clearer version (ideally a PNG with a see-through background, or a PDF), just reply with it and we'll update your proof. If you're happy with how it looks, click Approve and we'll print it as shown.`
    : "";
  const cut = cutOff
    ? `\n\nAlso, your design looks like it may be cut off at the edge - if part of it is missing, please reply with the full version.`
    : "";
  return `${hi}\n\n${open} Here's your proof - please take a look and click Approve if you're happy, or tell us what you'd like changed.${art}${cut}\n\nThanks,\nTim\nYour Own Print`;
}
