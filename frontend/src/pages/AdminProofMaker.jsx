import React, { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Search, Loader2, ImagePlus, Trash2, Download, Crosshair, X, Send } from "lucide-react";
import { fetchAllProductsAdmin, fetchProofProduct, fetchProofPhoto, adminGetOrder, adminSendProof, fetchOrderFileDataUrl, adminSaveProofDraft, adminListOrders, uploadArtwork } from "../lib/api";
import { positionLabel, proofMessage, orderLines, lineArtFiles, autoPlace, isSmallPosition, customerFirstName, wantedSize, sideOf, askedWidthCm, isHooded, backViewSrc, proofNotes, usualWidthCm, typicalWidthCm, bodyWidthPct, DEFAULT_PRINT_AREA } from "../lib/proofs";
import { checkArtwork, isLargePosition } from "../lib/artQuality";

/**
 * Proof maker - mock up a customer's logo on any product + colour and download
 * a watermarked PNG proof to send them.
 *
 * Everything lives on a 4:5 "stage". Artwork positions are stored as % of the
 * stage (x/y = top-left corner, w = width; height follows the image's own
 * shape), so the on-screen preview and the exported canvas use the same maths.
 * The garment photo is fetched through the backend (/admin/proof/photo) as a
 * blob, because a canvas can't be exported if it contains a cross-site image.
 */

const STAGE_ASPECT = 4 / 5;           // width / height
const EXPORT_W = 1600;                // exported stage size in px
const EXPORT_H = EXPORT_W / STAGE_ASPECT;
const FOOTER_H = 300;                 // info strip under the garment in the export
const STAGE_BG = "#f6f7f6";
const WATERMARK_OPACITY = 0.3;
const PRINT_POSITIONS = ["Front - centre", "Front and back", "Front - left chest", "Front - right chest", "Back - centre", "Back - neck", "Left sleeve", "Right sleeve"];

let nextId = 1;


function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

function readFile(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

// logo.png is dark lettering on a solid white background, so it can't be tiled
// as-is (faint white boxes, and invisible on dark garments). Turn it into a
// mid-grey mark whose transparency follows the lettering - white becomes
// see-through - so it reads on light AND dark garments. Returns a canvas.
function makeWatermarkMark(logo) {
  const scale = 4; // the source is only 250px wide - upscale before sampling for smoother edges
  const c = document.createElement("canvas");
  c.width = logo.naturalWidth * scale;
  c.height = logo.naturalHeight * scale;
  const ctx = c.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(logo, 0, 0, c.width, c.height);
  const d = ctx.getImageData(0, 0, c.width, c.height);
  const px = d.data;
  for (let i = 0; i < px.length; i += 4) {
    const lum = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
    px[i + 3] = Math.max(0, Math.min(255, (255 - lum) * 1.4)) * (px[i + 3] / 255);
    px[i] = px[i + 1] = px[i + 2] = 128;
  }
  ctx.putImageData(d, 0, 0);
  return c;
}

// Drafts made before proofs had a back view: front and back prints were laid on top
// of each other, so those are placed again.
const oldTwoSided = (draft) => (draft.items || []).some((it) => !it.side && sideOf(it.name) === "back");

// Size + position of an "object-contain" image inside a box.
function containRect(imgW, imgH, boxW, boxH) {
  const scale = Math.min(boxW / imgW, boxH / imgH);
  const w = imgW * scale, h = imgH * scale;
  return { x: (boxW - w) / 2, y: (boxH - h) / 2, w, h };
}

export default function AdminProofMaker() {
  // Product picking
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [product, setProduct] = useState(null);   // from /admin/proof/product/{id}
  const [colour, setColour] = useState("");
  const [photoUrl, setPhotoUrl] = useState("");   // blob: URL of the garment photo
  const [photoLoading, setPhotoLoading] = useState(false);
  const [backUrl, setBackUrl] = useState("");     // blob: URL of the supplier's back photo ("" = none, use the drawing)
  const [size, setSize] = useState("");           // garment size the proof is drawn for
  const [garmentCm, setGarmentCm] = useState(53); // that size's width, armpit to armpit
  const [bodyPct, setBodyPct] = useState({ front: 53, back: 53 });  // body width in the photos, % of the stage

  // Artwork + proof details
  const [items, setItems] = useState([]);         // {id, src, name, x, y, w, aspect}
  const [selectedId, setSelectedId] = useState(null);
  const [side, setSide] = useState("front");      // which side of the garment is on screen
  const [details, setDetails] = useState({ customer: "", position: PRINT_POSITIONS[0], size: "", notes: "" });
  const [watermark, setWatermark] = useState(true);
  const [showGuide, setShowGuide] = useState(true);
  const [exporting, setExporting] = useState(false);

  const [watermarkSrc, setWatermarkSrc] = useState("");  // data URL of the grey mark, for the preview
  // Opened from an order (Admin > Orders > Make proof): /admin/proof-maker?order=<session id>&line=<n>
  const [order, setOrder] = useState(null);
  const [sendOpts, setSendOpts] = useState({ sorry: false, betterArt: false });
  const [mail, setMail] = useState({ subject: "", message: "" });
  const [sending, setSending] = useState(false);
  const [issues, setIssues] = useState([]);       // image check warnings for the shop
  const [lineNo, setLineNo] = useState(0);
  const [sentOk, setSentOk] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const keepMsgRef = useRef(false);              // don't overwrite a saved draft's message on load
  const stageRef = useRef(null);
  const dragRef = useRef(null);   // {id, mode: "move"|"resize", startX, startY, orig}
  const fileRef = useRef(null);

  useEffect(() => {
    loadImage("/logo.png").then((logo) => setWatermarkSrc(makeWatermarkMark(logo).toDataURL("image/png"))).catch(() => {});
  }, []);

  // Debounced product search
  useEffect(() => {
    const q = query.trim();
    if (!q) { setResults([]); return; }
    setSearching(true);
    const t = setTimeout(() => {
      fetchAllProductsAdmin(0, 12, q)
        .then((d) => setResults(d.items || []))
        .catch(() => setResults([]))
        .finally(() => setSearching(false));
    }, 300);
    return () => clearTimeout(t);
  }, [query]);

  // Garment photo for the chosen product + colour
  useEffect(() => {
    if (!product) return;
    let alive = true;
    let objectUrl = "";
    setPhotoLoading(true);
    fetchProofPhoto(product.id, colour)
      .then((blob) => {
        objectUrl = URL.createObjectURL(blob);
        if (alive) setPhotoUrl(objectUrl);
      })
      .catch(() => {
        if (alive) { setPhotoUrl(""); toast.error("Couldn't load a photo for this product - the proof will use a plain background."); }
      })
      .finally(() => alive && setPhotoLoading(false));
    return () => { alive = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [product, colour]);

  // The supplier's photo of the back, in the same colour (not every garment has one)
  useEffect(() => {
    setBackUrl("");
    if (!product || !colour) return;
    let alive = true;
    let objectUrl = "";
    fetchProofPhoto(product.id, colour, "back")
      .then((blob) => { objectUrl = URL.createObjectURL(blob); if (alive) setBackUrl(objectUrl); })
      .catch(() => {});
    return () => { alive = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [product, colour]);

  // Real-life scale: 1cm of print = this many % of the stage
  const pctPerCm = (sd) => (bodyPct[sd] || 53) / (garmentCm || 53);
  const itemCm = (it) => it.w / pctPerCm(it.side);
  const cmText = (it) => { const w = itemCm(it); const r = (n) => Math.round(n * 10) / 10; return `${r(w)} x ${r(w / it.aspect)}cm`; };
  // Resize about the top centre, so a print stays where it is on the garment
  const atWidth = (it, w) => ({ ...it, w, x: it.x + (it.w - w) / 2 });
  const setCm = (it, cm) => { if (cm > 0) updateItem(it.id, { ...atWidth(it, cm * pctPerCm(it.side)), autoCm: 0 }); };
  const changeGarment = (cm) => {
    const v = Number(cm);
    if (v >= 15 && v <= 120) setItems((prev) => prev.map((it) => atWidth(it, (it.w * garmentCm) / v)));
    setGarmentCm(v >= 15 && v <= 120 ? v : garmentCm);
  };
  const sizeWidth = (prod, sz) => ((prod && prod.size_widths) || {})[sz] || typicalWidthCm(sz);
  const measured = (sd, src) => {
    loadImage(src).then((img) => {
      const pct = bodyWidthPct(img);
      setBodyPct((prev) => {
        // keep every print the same real size when the photo changes
        if (Math.abs(prev[sd] - pct) > 0.05) setItems((its) => its.map((it) => (it.side === sd && !it.autoCm ? atWidth(it, (it.w * pct) / prev[sd]) : it)));
        return { ...prev, [sd]: pct };
      });
    }).catch(() => {});
  };

  const pickProduct = async (p) => {
    try {
      const full = await fetchProofProduct(p.id);
      setProduct({ ...full, thumb: p.image });
      const sz = (full.sizes || []).includes("L") ? "L" : (full.sizes || [])[0] || "";
      setSize(sz);
      changeGarment(sizeWidth(full, sz));
      const firstWithPhoto = (full.colors || []).find((c) => c.has_photo);
      setColour(firstWithPhoto ? firstWithPhoto.name : (full.colors?.[0]?.name || ""));
      setQuery("");
      setResults([]);
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Couldn't load that product");
    }
  };

  // url = the file's /api/... link when it came from the order (kept for drafts); place = saved {x,y,w}
  const addSrc = async (src, name, paIn, small, url, place, opts) => {
    const img = await loadImage(src);
    const aspect = (img.naturalWidth && img.naturalHeight) ? img.naturalWidth / img.naturalHeight : 1;
    const item = { id: nextId++, src, name, aspect, url: url || "", side: (place && place.side) || (opts && opts.side) || "front",
      autoCm: place ? 0 : (opts && opts.cm) || usualWidthCm(aspect, small), ...(place || autoPlace(paIn || product?.print_area, aspect, small, opts)) };
    setItems((prev) => [...prev, item]);
    setSelectedId(item.id);
    return img;
  };
  const addFiles = async (files) => {
    for (const file of Array.from(files || [])) {
      if (!file.type.startsWith("image/")) { toast.error(`${file.name} isn't an image`); continue; }
      if (file.size > 15 * 1024 * 1024) { toast.error(`${file.name} is over 15MB`); continue; }
      try {
        await addSrc(await readFile(file), file.name, null, false, "", null, { side, hood: isHooded(product?.name) });
      } catch {
        toast.error(`Couldn't read ${file.name}`);
      }
    }
    if (fileRef.current) fileRef.current.value = "";
  };

  // Load an order: garment, colour, customer, position, notes and their artwork
  // (or the draft proof already made for it).
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const sid = q.get("order");
    if (!sid) return;
    const n = Number(q.get("line") || 0);
    setLineNo(n);
    (async () => {
      let o;
      try { o = await adminGetOrder(sid); } catch { toast.error("Couldn't load that order"); return; }
      setOrder(o);
      const l = orderLines(o)[n] || orderLines(o)[0];
      const dm = l.design_meta || {};
      const draft = (o.proof_drafts || {})[String(n)];
      const name = ((o.delivery && o.delivery.name) || "").trim();
      if (draft) {
        keepMsgRef.current = true;
        setDetails(oldTwoSided(draft)
          ? { ...(draft.details || {}), position: "Front and back", size: wantedSize(l), notes: proofNotes(l, o.order_notes) }
          : draft.details || {});
        setMail(draft.mail || { subject: "", message: "" });
        setSendOpts(draft.sendOpts || { sorry: false, betterArt: false });
        setIssues(draft.issues || []);
        setWatermark(draft.watermark !== false);
      } else {
        setDetails({
          customer: name || o.customer_email_resolved || "",
          position: new Set(lineArtFiles(l).images.map((f) => sideOf(f.name))).size > 1 ? "Front and back"
            : positionLabel((l.placements || [])[0] || (dm.flow === "designer" ? "front" : ""), dm.logo_position),
          size: wantedSize(l),
          notes: proofNotes(l, o.order_notes),
        });
        setMail({ subject: `Your proof - order ${o.ref}`, message: proofMessage({ name: customerFirstName(o), ref: o.ref }) });
      }
      let full = null;
      try {
        full = await fetchProofProduct((draft && draft.product_id) || l.product_id);
        setProduct({ ...full, thumb: full.image });
        const ordered = Object.entries(l.size_qtys || {}).filter(([, q]) => Number(q) > 0).map(([z]) => z)[0] || "";
        const sz = (draft && draft.size) || ordered;
        setSize(sz);
        setGarmentCm((draft && draft.garment_cm) || sizeWidth(full, sz));
        const want = String((draft && draft.colour) || l.color || "").toLowerCase();
        const match = (full.colors || []).find((c) => c.name.toLowerCase() === want);
        const firstWithPhoto = (full.colors || []).find((c) => c.has_photo);
        setColour(match ? match.name : firstWithPhoto ? firstWithPhoto.name : (full.colors?.[0]?.name || ""));
      } catch {
        toast.error(`Couldn't find "${l.product_name}" in the catalogue - search for the garment on the left.`);
      }
      const pa = (full && full.print_area) || DEFAULT_PRINT_AREA;
      if (draft) {
        for (const it of draft.items || []) {
          const s = it.side || sideOf(it.name);
          const place = !draft.garment_cm ? null : { x: it.x, y: it.y, w: it.w, side: s };
          try { await addSrc(await fetchOrderFileDataUrl(it.url), it.name, pa, isSmallPosition(it.name), it.url, place, { side: s, cm: askedWidthCm(l, it.name), hood: isHooded(full && full.name) }); }
          catch { toast.error(`Couldn't load ${it.name}`); }
        }
        setSide((draft.items || []).some((it) => (it.side || sideOf(it.name)) === "front") ? "front" : "back");
        return;
      }
      const small = isSmallPosition(`${(l.placements || [])[0] || ""} ${dm.logo_position || ""}`);
      const { images, other } = lineArtFiles(l);
      if (other.length) toast.message("The customer sent a PDF / AI / EPS file - open it from the order, save it as a PNG and add it here.");
      const found = [];
      for (const f of images) {
        try {
          const src = await fetchOrderFileDataUrl(f.url);
          await addSrc(src, f.name, pa, images.length > 1 ? isSmallPosition(f.name) : small, f.url, null, { side: sideOf(f.name), cm: askedWidthCm(l, f.name), hood: isHooded(full && full.name) });
          const r = await checkArtwork(src, { large: !small && isLargePosition(f.key) });
          r.warnings.forEach((w) => found.push({ ...w, file: f.name }));
        } catch { toast.error(`Couldn't load the customer's file (${f.name})`); }
      }
      if (images.length && images.every((f) => sideOf(f.name) === "back")) setSide("back");
      setIssues(found);
      if (found.length) setSendOpts((x) => ({ ...x, betterArt: found.some((w) => w.code === "tiny" || w.code === "small"), cutOff: found.some((w) => w.code === "cutoff") }));
      if (!images.length && !other.length) toast.message("No artwork on this order line - upload it on the left.");
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!order) return;
    if (keepMsgRef.current) { keepMsgRef.current = false; return; }
    setMail((m) => ({ ...m, message: proofMessage({ name: customerFirstName(order), ref: order.ref, ...sendOpts }) }));
  }, [sendOpts]); // eslint-disable-line react-hooks/exhaustive-deps

  // Prints placed automatically start at their real size (the customer's, or the usual one)
  useEffect(() => {
    setItems((prev) => (prev.some((it) => it.autoCm && Math.abs(it.w - it.autoCm * pctPerCm(it.side)) > 0.05)
      ? prev.map((it) => (it.autoCm ? atWidth(it, it.autoCm * pctPerCm(it.side)) : it)) : prev));
  }, [items, bodyPct, garmentCm]); // eslint-disable-line react-hooks/exhaustive-deps

  const updateItem = (id, patch) => setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  const removeItem = (id) => { setItems((prev) => prev.filter((it) => it.id !== id)); if (selectedId === id) setSelectedId(null); };
  const selected = items.find((it) => it.id === selectedId) || null;
  const itemH = (it) => (it.w * STAGE_ASPECT) / it.aspect;

  const centreSelected = () => {
    if (!selected) return;
    const pa = product?.print_area || { x: 22, y: 20, w: 56, h: 55 };
    updateItem(selected.id, { x: pa.x + (pa.w - selected.w) / 2, y: pa.y + (pa.h - itemH(selected)) / 2 });
  };

  // Drag to move / corner-drag to resize (pointer events work for mouse + touch)
  const onPointerDown = (e, it, mode) => {
    e.stopPropagation();
    e.preventDefault();
    setSelectedId(it.id);
    dragRef.current = { id: it.id, mode, startX: e.clientX, startY: e.clientY, orig: { ...it } };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e) => {
    const d = dragRef.current;
    if (!d || !stageRef.current) return;
    const rect = stageRef.current.getBoundingClientRect();
    const dx = ((e.clientX - d.startX) / rect.width) * 100;
    const dy = ((e.clientY - d.startY) / rect.height) * 100;
    if (d.mode === "move") updateItem(d.id, { x: d.orig.x + dx, y: d.orig.y + dy });
    else updateItem(d.id, { w: Math.max(3, Math.min(150, d.orig.w + dx)), autoCm: 0 });
  };
  const onPointerUp = () => { dragRef.current = null; };

  const colourObj = (product?.colors || []).find((c) => c.name === colour);
  const backSrc = product ? (backUrl || backViewSrc(product.name, colourObj?.hex) || photoUrl) : "";
  useEffect(() => { if (photoUrl) measured("front", photoUrl); }, [photoUrl]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (backSrc) measured("back", backSrc); }, [backSrc]); // eslint-disable-line react-hooks/exhaustive-deps
  const printText = () => ["front", "back"].map((sd) => {
    const l = items.filter((it) => it.side === sd).map(cmText);
    return l.length ? `${sd === "front" ? "Front" : "Back"} ${l.join(" + ")}` : "";
  }).filter(Boolean).join(", ");
  const hasBack = items.some((it) => it.side === "back");
  const showSide = (s) => { setSide(s); setSelectedId(null); };

  const buildProof = async () => {
      // One panel per printed side: front, back, or both next to each other
      const sides = ["front", "back"].filter((sd) => items.some((it) => it.side === sd));
      const PW = sides.length > 1 ? 1200 : EXPORT_W;
      const PH = PW / STAGE_ASPECT;
      const TOTAL_W = PW * sides.length;
      const canvas = document.createElement("canvas");
      canvas.width = TOTAL_W;
      canvas.height = PH + FOOTER_H;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = STAGE_BG;
      ctx.fillRect(0, 0, TOTAL_W, PH);

      for (let n = 0; n < sides.length; n++) {
        const ox = n * PW;
        ctx.save();
        ctx.beginPath();
        ctx.rect(ox, 0, PW, PH);
        ctx.clip();
        // Garment (object-contain, same as the preview)
        const gSrc = sides[n] === "back" ? backSrc : photoUrl;
        if (gSrc) {
          const g = await loadImage(gSrc);
          const r = containRect(g.naturalWidth, g.naturalHeight, PW, PH);
          ctx.drawImage(g, ox + r.x, r.y, r.w, r.h);
        }
        // Artwork
        for (const it of items.filter((x) => x.side === sides[n])) {
          const img = await loadImage(it.src);
          ctx.drawImage(img, ox + (it.x / 100) * PW, (it.y / 100) * PH, (it.w / 100) * PW, (itemH(it) / 100) * PH);
        }
        ctx.restore();
      }

      const logo = await loadImage("/logo.png").catch(() => null);

      // Watermark - the logo tiled diagonally across the garment AND the artwork
      if (watermark && logo) {
        const mark = makeWatermarkMark(logo);
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, TOTAL_W, PH);
        ctx.clip();
        ctx.globalAlpha = WATERMARK_OPACITY;
        ctx.translate(TOTAL_W / 2, PH / 2);
        ctx.rotate(-Math.PI / 6);
        const lw = PW * 0.28;
        const lh = lw * (mark.height / mark.width);
        const stepX = lw * 1.5, stepY = lh * 3;
        const span = Math.hypot(TOTAL_W, PH);
        let row = 0;
        for (let y = -span; y < span; y += stepY, row++) {
          for (let x = -span + (row % 2) * (stepX / 2); x < span; x += stepX) ctx.drawImage(mark, x, y, lw, lh);
        }
        ctx.restore();
      }

      if (hasBack) {
        ctx.font = "800 34px Nunito, Arial, sans-serif";
        ctx.fillStyle = "#1a1a1a";
        sides.forEach((sd, n) => ctx.fillText(sd === "back" ? "BACK" : "FRONT", n * PW + 40, 60));
      }

      // Footer info strip
      const fy = PH;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, fy, TOTAL_W, FOOTER_H);
      ctx.fillStyle = "#7bc67e";
      ctx.fillRect(0, fy, TOTAL_W, 8);
      if (logo) {
        const lh = 110, lw = lh * (logo.naturalWidth / logo.naturalHeight);
        ctx.drawImage(logo, 60, fy + 60, Math.min(lw, 420), lh * Math.min(1, 420 / lw));
      }
      ctx.fillStyle = "#1a1a1a";
      ctx.font = "800 40px Nunito, Arial, sans-serif";
      ctx.fillText("DESIGN PROOF", 60, fy + 235);
      ctx.font = "400 26px Nunito, Arial, sans-serif";
      ctx.fillStyle = "#4b5563";
      ctx.fillText(`yourownprint.co.uk  ·  ${new Date().toLocaleDateString("en-GB")}`, 60, fy + 272);

      const lines = [
        details.customer && ["For", details.customer],
        ["Product", `${product.name}${product.sku ? ` (${product.sku})` : ""}`],
        colour && ["Colour", colour],
        size && ["Size", `Shown on size ${size}`],
        ["Print", [details.position === "Front and back" ? "" : details.position, printText()].filter(Boolean).join(" - ")],
        details.notes && ["Notes", details.notes],
      ].filter(Boolean);
      const colX = 620, maxW = TOTAL_W - colX - 60;
      let ly = fy + (lines.length > 5 ? 56 : 78);
      for (const [label, value] of lines.slice(0, 6)) {
        ctx.font = "800 26px Nunito, Arial, sans-serif";
        ctx.fillStyle = "#1a1a1a";
        ctx.fillText(label, colX, ly);
        ctx.font = "400 26px Nunito, Arial, sans-serif";
        ctx.fillStyle = "#374151";
        let v = String(value);
        while (v.length > 1 && ctx.measureText(v).width > maxW - 130) v = v.slice(0, -2);
        ctx.fillText(v === String(value) ? v : `${v}…`, colX + 130, ly);
        ly += lines.length > 5 ? 34 : 44;
      }
      ctx.font = "400 20px Nunito, Arial, sans-serif";
      ctx.fillStyle = "#6b7280";
      ctx.fillText(`Colours and placement are a guide${hasBack && backSrc.startsWith("data:") ? " (back shown as a drawing)" : ""} - please check and approve before we print.`, colX, fy + 272);

      const blob = await new Promise((res) => canvas.toBlob(res, "image/png"));
      if (!blob) throw new Error("export failed");
      return blob;
  };

  const exportProof = async () => {
    if (!product) { toast.error("Pick a product first"); return; }
    if (!items.length) { toast.error("Add a logo or image first"); return; }
    setExporting(true);
    try {
      const blob = await buildProof();
      const slug = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `proof-${slug(details.customer || product.name)}${colour ? `-${slug(colour)}` : ""}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      toast.success("Proof downloaded");
    } catch (e) {
      toast.error("Couldn't create the proof - try a different photo or image file.");
    } finally {
      setExporting(false);
    }
  };

  const sendProof = async () => {
    if (!order) return;
    if (!items.length) { toast.error("Add the logo first"); return; }
    if (!window.confirm(`Email this proof to ${order.customer_email_resolved}?`)) return;
    setSending(true);
    try {
      const blob = await buildProof();
      const image = await readFile(blob);
      const r = await adminSendProof(order.session_id, { image, subject: mail.subject, message: mail.message, label: `${product.name}${colour ? " - " + colour : ""}`, line: lineNo });
      toast.success(`Proof sent to ${r.to} - you'll get an email when they approve it`);
      setSentOk(true);
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Couldn't send the proof");
    } finally {
      setSending(false);
    }
  };

  // Save where everything is + the email, to check / send later. Images added here
  // by hand are uploaded first (drafts only keep links).
  const saveDraft = async (quiet) => {
    if (!order || !product) return false;
    setSavingDraft(true);
    try {
      const saved = [];
      for (const it of items) {
        let url = it.url;
        if (!url) {
          const up = await uploadArtwork({ dataUrl: it.src, filename: `${it.name || "proof-image"}.png`, purpose: "proof" });
          url = up.url;
          updateItem(it.id, { url });
        }
        saved.push({ url, name: it.name, side: it.side, x: it.x, y: it.y, w: it.w });
      }
      await adminSaveProofDraft(order.session_id, lineNo, { product_id: product.id, colour, items: saved, size, garment_cm: garmentCm, details, mail, sendOpts, issues, watermark });
      if (!quiet) toast.success("Draft saved - it's in Admin > Orders > Proofs to check");
      return true;
    } catch (e) {
      toast.error(e?.response?.data?.detail || "Couldn't save the draft");
      return false;
    } finally {
      setSavingDraft(false);
    }
  };

  // The next order with a draft proof waiting
  const openNextDraft = async () => {
    try {
      const list = await adminListOrders("drafts", 200);
      const rows = (Array.isArray(list) ? list : list.orders || []);
      for (const o of rows) {
        for (const k of Object.keys(o.proof_drafts || {}).sort()) {
          if (o.session_id === order?.session_id && Number(k) === lineNo) continue;
          window.location.href = `/admin/proof-maker?order=${encodeURIComponent(o.session_id)}&line=${k}`;
          return;
        }
      }
      toast.success("That's all the draft proofs done");
      window.location.href = "/admin/orders";
    } catch { toast.error("Couldn't load the next draft"); }
  };

  const pa = product?.print_area;
  const ic = "w-full bg-white border border-[#e5e7eb] rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-[#7bc67e]";

  return (
    <div className="bg-white min-h-screen">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 py-10">
        <div className="text-xs uppercase tracking-[0.2em] text-[#7bc67e] font-extrabold">Admin</div>
        <h1 className="font-nunito font-black text-4xl mt-1">Proof maker</h1>
        <p className="text-[#4b5563] mt-2 max-w-2xl">Put a customer's logo on any product, in any colour, and download a watermarked proof to send them.</p>
        {order && (
          <div className="mt-4 bg-[#f0fdf4] border-2 border-[#dcfce7] rounded-2xl p-4 text-sm" data-testid="proof-order-banner">
            Proof for order <strong>{order.ref}</strong> - {order.customer_email_resolved || "no email"}. The garment, colour and their artwork are loaded: check the size and position, then send it at the bottom left.
            {(() => {
              const l = orderLines(order)[lineNo] || orderLines(order)[0];
              const dm = l.design_meta || {};
              const n = [dm.notes, dm.print_notes, order.order_notes].filter(Boolean).join(" · ");
              return n ? <div className="mt-2" data-testid="proof-customer-notes"><strong>What the customer asked for:</strong> {n}</div> : null;
            })()}
            {(order.proofs || []).length > 0 && <div className="mt-1 text-[#4b5563]">Proofs already sent: {order.proofs.map((p) => `${new Date(p.at).toLocaleDateString("en-GB")} (${p.status === "approved" ? "approved" : p.status === "changes" ? "changes asked" : "waiting"})`).join(", ")}</div>}
          </div>
        )}
        {issues.length > 0 && (
          <div className="mt-3 bg-[#fff7ed] border-2 border-[#fed7aa] rounded-2xl p-3 text-sm space-y-1" data-testid="proof-lowres">
            <div className="font-extrabold">Image check</div>
            {issues.map((w, i) => <div key={i}><strong>{w.file}:</strong> {w.text}</div>)}
            <div className="text-xs text-[#4b5563]">The matching lines have been ticked in the email below - untick them if the image is fine.</div>
          </div>
        )}
        {sentOk && (
          <div className="mt-3 bg-[#f0fdf4] border-2 border-[#7bc67e] rounded-2xl p-3 text-sm flex items-center justify-between gap-3 flex-wrap" data-testid="proof-sent-banner">
            <span><strong>Proof sent.</strong> The order is marked "proof sent" - you'll get an email when they approve or ask for changes.</span>
            <span className="flex gap-2">
              <button onClick={openNextDraft} className="bg-[#1a1a1a] text-white font-extrabold rounded-full px-4 py-2" data-testid="proof-next">Next proof to check →</button>
              <a href="/admin/orders" className="border-2 border-[#1a1a1a] font-extrabold rounded-full px-4 py-1.5">Back to orders</a>
            </span>
          </div>
        )}

        <div className="mt-8 grid lg:grid-cols-[minmax(0,380px)_minmax(0,1fr)] gap-8 items-start">
          {/* ---- Controls ---- */}
          <div className="space-y-4 min-w-0">
            <Card title="1. Product" hint="Search by name, brand or product code.">
              {product ? (
                <div className="flex items-center gap-3 bg-[#f0fdf4] border-2 border-[#dcfce7] rounded-xl p-2" data-testid="proof-selected-product">
                  {product.thumb && <img src={product.thumb} alt="" className="w-10 h-10 rounded-lg object-cover flex-shrink-0" />}
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-extrabold truncate">{product.name}</div>
                    <div className="text-[11px] text-[#4b5563] truncate">{[product.brand, product.sku].filter(Boolean).join(" · ")}</div>
                  </div>
                  <button onClick={() => { setProduct(null); setPhotoUrl(""); setColour(""); }} className="text-[#4b5563] hover:text-rose-500 p-1" title="Choose a different product" data-testid="proof-change-product"><X size={16} /></button>
                </div>
              ) : (
                <div className="relative">
                  <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#9ca3af]" />
                  <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="e.g. Gildan hoodie" className={ic + " pl-8"} data-testid="proof-search" autoFocus />
                  {searching && <Loader2 size={14} className="absolute right-3 top-1/2 -translate-y-1/2 animate-spin text-[#7bc67e]" />}
                  {results.length > 0 && (
                    <div className="mt-2 border border-[#e5e7eb] rounded-xl divide-y divide-[#f3f4f6] max-h-80 overflow-y-auto" data-testid="proof-results">
                      {results.map((p) => (
                        <button key={p.id} onClick={() => pickProduct(p)} className="w-full flex items-center gap-3 p-2 text-left hover:bg-[#f9fafb]" data-testid={`proof-result-${p.id}`}>
                          <img src={p.image} alt="" className="w-9 h-9 rounded-lg object-cover flex-shrink-0 bg-[#f0fdf4]" />
                          <span className="min-w-0">
                            <span className="block text-sm font-bold truncate">{p.name}</span>
                            <span className="block text-[11px] text-[#4b5563] truncate">{[p.brand, p.sku].filter(Boolean).join(" · ")}{p.hidden ? " · hidden" : ""}</span>
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                  {!searching && query.trim() && results.length === 0 && <div className="text-xs text-[#4b5563] mt-2">No products found.</div>}
                </div>
              )}
            </Card>

            {product && (
              <Card title="2. Colour" hint={(product.colors || []).length ? "Colours with a photo show the real garment in that colour." : "This product has no colour options - its main photo will be used."}>
                {(product.colors || []).length > 0 && (
                  <div className="flex items-center gap-2">
                    <span className="w-8 h-8 rounded-full border border-[#e5e7eb] flex-shrink-0" style={{ background: colourObj?.hex || "#fff" }} />
                    <select value={colour} onChange={(e) => setColour(e.target.value)} className={ic} data-testid="proof-colour">
                      {product.colors.map((c) => <option key={c.name} value={c.name}>{c.name}{c.has_photo ? "" : " (no photo - uses main photo)"}</option>)}
                    </select>
                  </div>
                )}
              </Card>
            )}

            {product && (
              <Card title="Garment size" hint="Sets the scale, so a 30cm print looks the right size on this garment. The width is a guide from the size chart: type the real one if you've measured it.">
                <div className="flex items-center gap-2 text-sm font-bold">
                  {(product.sizes || []).length > 0 && (
                    <select value={size} onChange={(e) => { setSize(e.target.value); changeGarment(sizeWidth(product, e.target.value)); }} className={ic} data-testid="proof-garment-size">
                      {!product.sizes.includes(size) && <option value={size}>{size || "Choose a size"}</option>}
                      {product.sizes.map((z) => <option key={z}>{z}</option>)}
                    </select>
                  )}
                  <CmBox value={garmentCm} onSet={changeGarment} testid="proof-garment-cm" label="Garment width in cm" /> <span className="whitespace-nowrap">cm wide</span>
                </div>
                <div className="text-[11px] text-[#4b5563] mt-1">Measured flat, armpit to armpit.</div>
              </Card>
            )}

            {product && (
              <Card title="3. Logo or artwork" hint="PNG with a transparent background looks best. Drag it on the garment to move it, and drag the corner to resize.">
                <input ref={fileRef} type="file" accept="image/*" multiple onChange={(e) => addFiles(e.target.files)} className="hidden" data-testid="proof-file" />
                <button onClick={() => fileRef.current?.click()} className="w-full inline-flex items-center justify-center gap-2 border-2 border-dashed border-[#7bc67e] rounded-xl py-3 text-sm font-extrabold text-[#166534] hover:bg-[#f0fdf4]" data-testid="proof-add-image">
                  <ImagePlus size={16} /> {items.length ? "Add another image" : "Upload a logo or image"}
                </button>
                {items.length > 0 && (
                  <div className="mt-3 space-y-2">
                    {items.map((it) => (
                      <div key={it.id} onClick={() => { setSide(it.side); setSelectedId(it.id); }} className={`flex items-center gap-2 rounded-xl p-2 border-2 cursor-pointer ${it.id === selectedId ? "border-[#7bc67e] bg-[#f0fdf4]" : "border-[#f3f4f6]"}`}>
                        <img src={it.src} alt="" className="w-8 h-8 object-contain bg-white rounded flex-shrink-0" />
                        <span className="text-xs font-bold truncate flex-1">{it.name}</span>
                        <select value={it.side} onClick={(e) => e.stopPropagation()} onChange={(e) => { updateItem(it.id, { side: e.target.value }); setSide(e.target.value); }} className="text-xs border border-[#e5e7eb] rounded-lg px-1 py-1 bg-white" title="Which side it's printed on" data-testid={`proof-side-${it.id}`}>
                          <option value="front">Front</option>
                          <option value="back">Back</option>
                        </select>
                        <button onClick={(e) => { e.stopPropagation(); removeItem(it.id); }} className="text-rose-500 p-1" title="Remove"><Trash2 size={14} /></button>
                      </div>
                    ))}
                    {selected && (
                      <div className="pt-1">
                        <div className="text-[11px] font-extrabold text-[#4b5563] mb-1">Print size</div>
                        <div className="flex items-center gap-2 text-sm font-bold mb-2">
                          <CmBox value={itemCm(selected)} onSet={(v) => setCm(selected, v)} testid="proof-cm-w" label="Width in cm" /> wide x
                          <CmBox value={itemCm(selected) / selected.aspect} onSet={(v) => setCm(selected, v * selected.aspect)} testid="proof-cm-h" label="Height in cm" /> cm high
                        </div>
                        <input type="range" min="3" max="120" step="0.5" value={selected.w} onChange={(e) => updateItem(selected.id, { ...atWidth(selected, Number(e.target.value)), autoCm: 0 })} className="w-full accent-[#7bc67e]" data-testid="proof-size" />
                        <button onClick={centreSelected} className="mt-2 text-xs font-extrabold text-[#166534] inline-flex items-center gap-1 hover:underline"><Crosshair size={12} /> Centre in print area</button>
                        <button onClick={() => setCm(selected, usualWidthCm(selected.aspect, false))} className="mt-2 ml-4 text-xs font-extrabold text-[#166534] hover:underline" data-testid="proof-full-size">Full size (30cm wide, 40cm high at most)</button>
                      </div>
                    )}
                  </div>
                )}
              </Card>
            )}

            {product && (
              <Card title="4. Proof details" hint="Optional - printed along the bottom of the proof.">
                <div className="space-y-2">
                  <input value={details.customer} onChange={(e) => setDetails({ ...details, customer: e.target.value })} placeholder="Customer or company name" className={ic} data-testid="proof-customer" />
                  <select value={details.position} onChange={(e) => setDetails({ ...details, position: e.target.value })} className={ic}>
                    {PRINT_POSITIONS.map((p) => <option key={p}>{p}</option>)}
                  </select>
                  {items.length > 0 && <div className="text-xs text-[#4b5563] bg-[#f9fafb] rounded-xl px-3 py-2" data-testid="proof-print-text">Print size on the proof: <strong>{printText()}</strong></div>}
                  <input value={details.notes} onChange={(e) => setDetails({ ...details, notes: e.target.value })} placeholder="Notes, e.g. white print, 2 colours" className={ic} />
                </div>
              </Card>
            )}

            {product && (
              <div className="space-y-3">
                <label className="flex items-center gap-2 text-sm font-bold cursor-pointer">
                  <input type="checkbox" checked={watermark} onChange={(e) => setWatermark(e.target.checked)} className="w-4 h-4 accent-[#7bc67e]" data-testid="proof-watermark" />
                  Add Your Own Print watermark
                </label>
                <label className="flex items-center gap-2 text-sm font-bold cursor-pointer">
                  <input type="checkbox" checked={showGuide} onChange={(e) => setShowGuide(e.target.checked)} className="w-4 h-4 accent-[#7bc67e]" />
                  Show print area guide <span className="font-normal text-[#4b5563]">(not included in the proof)</span>
                </label>
                <button onClick={exportProof} disabled={exporting || !items.length} className="w-full inline-flex items-center justify-center gap-2 bg-[#1a1a1a] hover:bg-black disabled:opacity-40 text-white font-extrabold rounded-full py-3" data-testid="proof-download">
                  {exporting ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />} Download proof (PNG)
                </button>
                {order && (
                  <Card title="5. Email it to the customer" hint={`To ${order.customer_email_resolved || "-"}. They get the proof attached plus an Approve / Ask for changes page. Replies come to your inbox.`}>
                    <div className="space-y-2" data-testid="proof-send">
                      <label className="flex items-center gap-2 text-sm font-bold"><input type="checkbox" checked={sendOpts.sorry} onChange={(e) => setSendOpts({ ...sendOpts, sorry: e.target.checked })} className="w-4 h-4 accent-[#7bc67e]" data-testid="proof-sorry" /> Say sorry for the delay (technical problem)</label>
                      <label className="flex items-center gap-2 text-sm font-bold"><input type="checkbox" checked={sendOpts.betterArt} onChange={(e) => setSendOpts({ ...sendOpts, betterArt: e.target.checked })} className="w-4 h-4 accent-[#7bc67e]" data-testid="proof-betterart" /> Ask for a better image</label>
                      <label className="flex items-center gap-2 text-sm font-bold"><input type="checkbox" checked={!!sendOpts.cutOff} onChange={(e) => setSendOpts({ ...sendOpts, cutOff: e.target.checked })} className="w-4 h-4 accent-[#7bc67e]" data-testid="proof-cutoff" /> Say the design looks cut off</label>
                      <input value={mail.subject} onChange={(e) => setMail({ ...mail, subject: e.target.value })} className={ic} />
                      <textarea value={mail.message} onChange={(e) => setMail({ ...mail, message: e.target.value })} rows={9} className={ic} data-testid="proof-message" />
                      <button onClick={sendProof} disabled={sending || !items.length || !order.customer_email_resolved} className="w-full inline-flex items-center justify-center gap-2 bg-[#7bc67e] hover:bg-[#5eb062] disabled:opacity-40 text-[#1a1a1a] font-extrabold rounded-full py-3" data-testid="proof-send-btn">
                        {sending ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />} Email proof to customer
                      </button>
                      <div className="flex gap-2">
                        <button onClick={() => saveDraft(false)} disabled={savingDraft || !items.length} className="flex-1 border-2 border-[#1a1a1a] disabled:opacity-40 font-extrabold rounded-full py-2 text-sm" data-testid="proof-save-draft">
                          {savingDraft ? "Saving..." : "Save as draft"}
                        </button>
                        <button onClick={openNextDraft} className="flex-1 border-2 border-[#e5e7eb] font-extrabold rounded-full py-2 text-sm" data-testid="proof-skip">Skip to next draft</button>
                      </div>
                    </div>
                  </Card>
                )}
              </div>
            )}
          </div>

          {/* ---- Stage / preview ---- */}
          <div className="min-w-0">
            {product && (
              <div className="flex justify-center gap-2 mb-3" data-testid="proof-sides">
                {["front", "back"].map((s) => (
                  <button key={s} onClick={() => showSide(s)} className={`font-extrabold rounded-full px-5 py-2 text-sm border-2 ${side === s ? "bg-[#1a1a1a] text-white border-[#1a1a1a]" : "bg-white border-[#e5e7eb]"}`} data-testid={`proof-view-${s}`}>
                    {s === "front" ? "Front" : "Back"} ({items.filter((it) => it.side === s).length})
                  </button>
                ))}
              </div>
            )}
            <div
              ref={stageRef}
              onPointerDown={() => setSelectedId(null)}
              className="relative w-full max-w-[560px] mx-auto rounded-2xl overflow-hidden border-2 border-[#e5e7eb] select-none touch-none"
              style={{ aspectRatio: "4 / 5", background: STAGE_BG }}
              data-testid="proof-stage"
            >
              {!product && (
                <div className="absolute inset-0 grid place-items-center text-center p-8 text-sm text-[#4b5563]">Search for a product on the left to start.</div>
              )}
              {product && (side === "back" ? backSrc : photoUrl) && <img src={side === "back" ? backSrc : photoUrl} alt="" className="absolute inset-0 w-full h-full object-contain pointer-events-none" draggable={false} />}
              {product && photoLoading && <div className="absolute inset-0 grid place-items-center"><Loader2 className="animate-spin text-[#7bc67e]" /></div>}

              {product && showGuide && pa && (
                <div className="absolute border-2 border-dashed border-[#7bc67e]/70 rounded pointer-events-none" style={{ left: `${pa.x}%`, top: `${pa.y}%`, width: `${pa.w}%`, height: `${pa.h}%` }} />
              )}

              {items.filter((it) => it.side === side).map((it) => (
                <div
                  key={it.id}
                  onPointerDown={(e) => onPointerDown(e, it, "move")}
                  onPointerMove={onPointerMove}
                  onPointerUp={onPointerUp}
                  className={`absolute cursor-move ${it.id === selectedId ? "outline outline-2 outline-[#7bc67e]" : ""}`}
                  style={{ left: `${it.x}%`, top: `${it.y}%`, width: `${it.w}%`, height: `${itemH(it)}%` }}
                  data-testid={`proof-item-${it.id}`}
                >
                  <img src={it.src} alt="" className="w-full h-full pointer-events-none" draggable={false} />
                  <span className="absolute left-1/2 -translate-x-1/2 top-full mt-1 bg-[#1a1a1a]/80 text-white text-[11px] font-bold rounded px-1.5 py-0.5 whitespace-nowrap pointer-events-none z-10" data-testid="proof-cm-label">{cmText(it)}</span>
                  {it.id === selectedId && (
                    <span
                      onPointerDown={(e) => onPointerDown(e, it, "resize")}
                      onPointerMove={onPointerMove}
                      onPointerUp={onPointerUp}
                      className="absolute -right-2 -bottom-2 w-4 h-4 bg-white border-2 border-[#7bc67e] rounded-full cursor-nwse-resize"
                      title="Drag to resize"
                    />
                  )}
                </div>
              ))}

              {/* Watermark preview - roughly matches what's drawn into the export */}
              {product && watermark && watermarkSrc && (
                <div className="absolute inset-0 overflow-hidden pointer-events-none">
                  <div
                    className="absolute"
                    style={{
                      left: "-50%", top: "-50%", width: "200%", height: "200%",
                      transform: "rotate(-30deg)",
                      // Each tile = logo (28% of stage width) plus the same gaps the export uses.
                      backgroundImage: `url(${watermarkSrc})`, backgroundRepeat: "space",
                      backgroundSize: "14% auto",
                      opacity: WATERMARK_OPACITY,
                    }}
                  />
                </div>
              )}
            </div>
            {product && <p className="text-center text-[11px] text-[#4b5563] mt-2">The downloaded proof also includes a strip along the bottom with your logo and the proof details.{hasBack ? " Front and back are shown next to each other." : ""}{side === "back" && backSrc.startsWith("data:") ? " The back is a drawing, as the supplier has no back photo of this one." : ""}</p>}
          </div>
        </div>
      </div>
    </div>
  );
}

// A cm number box: type freely, applied on Enter or when you click away.
function CmBox({ value, onSet, testid, label }) {
  const [text, setText] = useState(null);
  const shown = text === null ? String(Math.round(value * 10) / 10) : text;
  const apply = () => { if (text !== null) { const v = Number(text); if (v > 0) onSet(v); setText(null); } };
  return (
    <input value={shown} onChange={(e) => setText(e.target.value)} onBlur={apply} onKeyDown={(e) => { if (e.key === "Enter") apply(); }}
      inputMode="decimal" aria-label={label} className="w-16 bg-white border border-[#e5e7eb] rounded-xl px-2 py-1.5 text-sm text-center focus:outline-none focus:border-[#7bc67e]" data-testid={testid} />
  );
}

function Card({ title, hint, children }) {
  return (
    <div className="bg-white border-2 border-[#eef2f7] rounded-2xl p-4">
      <div className="font-nunito font-black text-sm text-[#1a1a1a]">{title}</div>
      {hint && <div className="text-[11px] text-[#4b5563] mt-0.5 mb-3">{hint}</div>}
      {!hint && <div className="mt-3" />}
      {children}
    </div>
  );
}
