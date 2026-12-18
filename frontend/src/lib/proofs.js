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
  return [{ product_id: o.product_id, product_name: o.product_name, color: o.color, placements: o.placements, design_meta: o.design_meta }];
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

/** Where an image starts: centred in the print area (small positions: smaller, at the chest). */
export function autoPlace(pa, aspect, small) {
  const area = pa || DEFAULT_PRINT_AREA;
  const w = area.w * (small ? 0.3 : 0.5);
  const h = (w * STAGE_ASPECT) / aspect;
  if (small) return { w, x: area.x + area.w * 0.55, y: area.y + area.h * 0.08 };
  return { w, x: area.x + (area.w - w) / 2, y: area.y + Math.max(0, (area.h - h) / 3) };
}

export function customerFirstName(o) {
  return (((o.delivery && o.delivery.name) || "").trim().split(" ")[0]) || "";
}

/** The size the customer asked for, for the proof's "Print" line. */
export function wantedSize(line) {
  const t = String(((line && line.design_meta) || {}).print_sizes || "");
  return t.split(" | ").map((x) => x.replace(/^[^:]*:\s*/, "")).filter(Boolean)[0] || "";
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
