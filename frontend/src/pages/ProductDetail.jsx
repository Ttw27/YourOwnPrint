import React, { useEffect, useMemo, useRef, useState } from "react";
import DeliveryRegionPicker from "../components/bold/DeliveryRegionPicker";
import { useParams, Link, useNavigate } from "react-router-dom";
import { BoldNavbar, BoldFooter, StarRating } from "../components/bold/BoldLayout";
import ProductReviews from "../components/bold/ProductReviews";
import HowWePrint from "../components/bold/HowWePrint";
import RelatedProductsStrip from "../components/bold/RelatedProductsStrip";
import PricePromise from "../components/bold/PricePromise";
import BespokeQuoteCard from "../components/bold/BespokeQuoteCard";
import WhatsAppFAB, { WhatsAppInline } from "../components/bold/WhatsAppFAB";
import NeedHelpCTA from "../components/bold/NeedHelpCTA";
import TeamKitConfigurator from "../components/bold/TeamKitConfigurator";
import PlacementDesignerModal from "../components/bold/PlacementDesignerModal";
import { DEFAULT_PLACEMENT_AREAS } from "../components/bold/SimplePrintCanvas";
import { checkArtwork, isLargePosition, summariseChecks } from "../lib/artQuality";
import { api, uploadOrderArtwork, ARTWORK_ACCEPT, readArtworkFile, isPreviewableArt, fetchReviewsAggregate, fetchPlacements, createCheckout, fetchProductBulkTiers, fetchAllowedPlacements, fetchProductQA, postProductQuestion, fetchAlsoBought, fetchMatchWith } from "../lib/api";
import { useCart } from "../context/CartContext";
import { toast } from "sonner";
import { ArrowRight, ShieldCheck, Truck, Sparkles, Loader2, ShoppingCart, ShoppingBag, Wand2, Minus, Plus, Info, Shirt, Upload, Trash2, Lock, Check, ImageIcon, X, ChevronDown } from "lucide-react";
import usePageTitle from "../hooks/usePageTitle";
import JsonLd, { productLd } from "../components/bold/JsonLd";
import PriceTag from "../components/bold/PriceTag";
import { trackViewProduct } from "../lib/tracking";
import { useAccountDiscount, discounted } from "../context/CustomerAuthContext";

// Supplier size lists can arrive jumbled ("2X3X, 4X5X, L/XL, S/M") - put them smallest first.
const SIZE_RANK = ["XXS", "XS", "S", "S/M", "M", "M/L", "L", "L/XL", "XL", "XL/2XL", "XXL", "2XL", "2X3X", "XXL/3XL", "3XL", "4XL", "4X5X", "5XL", "6XL", "7XL", "8XL"];
function sortSizes(list) {
  const rank = (s) => {
    const k = String(s).toUpperCase().replace(/\s+/g, "");
    const i = SIZE_RANK.indexOf(k);
    if (i >= 0) return i;
    const n = parseFloat(k);  // ages / waist sizes: numeric order after letter sizes
    return Number.isFinite(n) ? 100 + n : 1000;
  };
  return [...list].map((s, i) => [s, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map((x) => x[0]);
}

// Common garment colour names → hex, so a swatch still shows a colour when the
// supplier data didn't include a hex value.
const COLOUR_NAME_HEX = {
  white: "#ffffff", black: "#1a1a1a", navy: "#1e3a5f", "navy blue": "#1e3a5f",
  red: "#d32f2f", royal: "#1e40af", "royal blue": "#1e40af", blue: "#2563eb",
  green: "#166534", "bottle green": "#0b3d2e", "kelly green": "#1b7a3d", emerald: "#059669",
  grey: "#9ca3af", gray: "#9ca3af", "grey marl": "#b0b3b8", charcoal: "#374151",
  yellow: "#f5c518", gold: "#d4af37", orange: "#ea580c", purple: "#7c3aed",
  pink: "#ec4899", "hot pink": "#db2777", burgundy: "#6b1f2e", maroon: "#6b1f2e",
  brown: "#78350f", sand: "#d8c9a3", khaki: "#8f8b66", olive: "#5b5327",
  sky: "#7dd3fc", "sky blue": "#7dd3fc", teal: "#0d9488", cream: "#f5f0e1",
  silver: "#c0c0c0", lime: "#84cc16", turquoise: "#14b8a6", "light blue": "#93c5fd",
};

function hexForName(name = "") {
  const n = name.trim().toLowerCase();
  if (COLOUR_NAME_HEX[n]) return COLOUR_NAME_HEX[n];
  // try individual words (e.g. "heather grey" → grey)
  for (const word of n.split(/\s+/)) {
    if (COLOUR_NAME_HEX[word]) return COLOUR_NAME_HEX[word];
  }
  return null;
}

// Returns a style object for a colour swatch. Handles single colours, missing
// hex (derives from the name), and two-tone names like "Black/Red" (split fill).
function swatchBackground(c) {
  const name = c?.name || "";
  // Multi-colour name → split the swatch between the parts
  if (name.includes("/")) {
    const parts = name.split("/").map((p) => hexForName(p) || "#d1d5db");
    if (parts.length >= 2) {
      return { background: `linear-gradient(135deg, ${parts[0]} 0 50%, ${parts[1]} 50% 100%)` };
    }
  }
  const hex = (c?.hex && String(c.hex).trim()) || hexForName(name) || "#d1d5db";
  return { background: hex };
}

export default function ProductDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { addLine } = useCart();
  const [product, setProduct] = useState(null);
  usePageTitle(product?.name, { description: product?.description });
  const [placements, setPlacements] = useState([]);
  const [allowedPlacements, setAllowedPlacements] = useState(null); // null => unrestricted
  const [qa, setQA] = useState([]);
  const [qaText, setQaText] = useState("");
  const [qaName, setQaName] = useState("");
  const [qaBusy, setQaBusy] = useState(false);
  const [aggregates, setAggregates] = useState({});
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState(null);

  // Selections
  const [color, setColor] = useState(null);
  const colorHex = useMemo(() => product?.colors?.find(c => c.name === color)?.hex || "#f0fdf4", [product, color]);
  const [sizeQtys, setSizeQtys] = useState({});
  // Bulk packs: size split per garment, {product_id: {size: qty}}
  const [packSizes, setPackSizes] = useState({});
  const [printMode, setPrintMode] = useState("custom"); // "custom" | "blank"
  const [showSizeGuide, setShowSizeGuide] = useState(false);
  const accountPct = useAccountDiscount();
  const [selectedPlacements, setSelectedPlacements] = useState([]);
  // Per-placement artwork uploads (data URLs)
  const [artwork, setArtwork] = useState({}); // { 'left-breast': dataUrl, ... }
  // "I'll email my artwork" (positions without a file are sent as art_pending) + free-text print notes
  const [artLater, setArtLater] = useState(false);
  const [artChecks, setArtChecks] = useState({});   // { placement: {width, height, warnings} } - image quality warnings
  const [printSizes, setPrintSizes] = useState({}); // { placement: {w, h} } exact print size in cm, optional
  const [printNotes, setPrintNotes] = useState("");
  const [checkingOut, setCheckingOut] = useState(false);

  useEffect(() => {
    // Old prototype kits (now hidden) -> the real kits that replaced them.
    const KIT_MOVED = {
      "football-kit-bundle": "kit-classic", "football-kit-front-only": "kit-classic", "full-squad-pack": "kit-classic",
      "football-premium-bundle": "kit-contrast", "football-premium-front-only": "kit-contrast",
      "training-pack-bundle": "kit-training", "training-pack-front-only": "kit-training",
    };
    // Prototype placeholder products (stock photos, made-up prices) hidden Oct 2026 -
    // old links go to the real garment, or the page that replaced them.
    const PLACEHOLDER_MOVED = {
      "football-jersey": "/product/jc003", "football-shorts": "/product/jc080", "rugby-shirt": "/product/fr100",
      "training-tracksuit": "/product/kit-tracksuit", "training-tee": "/product/jc001", "basketball-vest": "/product/sr278m",
      "cricket-polo": "/product/cn155", "hockey-shirt": "/product/jc003", "athletics-vest": "/product/jc007",
      "gym-shorts": "/product/jc080", "performance-leggings": "/product/jc070", "joggers": "/product/jh072",
      "workwear-jacket": "/product/ba514", "hi-vis-vest": "/product/pw002", "workwear-trousers": "/product/pr565",
      "bib-apron": "/product/pr165", "waist-apron": "/product/pr155", "denim-apron": "/product/pr126",
      "muay-thai-shorts": "/sports", "fight-shorts": "/sports", "cycling-jersey": "/sports",
      "sports-team-bundle": "/team-kits", "full-squad-match-day": "/full-squad-configurator",
      "full-squad-training": "/full-squad-configurator", "full-squad-tracksuit": "/full-squad-configurator",
      "sports-outfit-training": "/sports-outfit-configurator", "sports-outfit-tracksuit": "/sports-outfit-configurator",
    };
    if (PLACEHOLDER_MOVED[id]) { navigate(PLACEHOLDER_MOVED[id], { replace: true }); return; }
    if (KIT_MOVED[id]) { navigate(`/product/${KIT_MOVED[id]}`, { replace: true }); return; }
    if (id === "rugby-kit-bundle" || id === "rugby-kit-front-only") { navigate("/team-kits#bundles", { replace: true }); return; }
    setLoading(true);
    Promise.all([
      api.get(`/products/${id}`).then(r => r.data),
      fetchPlacements().catch(() => []),
      fetchReviewsAggregate().catch(() => ({})),
      fetchAllowedPlacements(id).then(r => r.allowed_placements).catch(() => null),
      fetchProductQA(id).catch(() => []),
    ])
      .then(([p, pl, ag, ap, qaList]) => {
        // Design Shop designs have their own page (garment choice + mockup, no print options).
        if (p && p.design_shop) { navigate(`/design/${p.id}`, { replace: true }); return; }
        // Design Your Own products are only sold through the designer - wherever
        // they're clicked (collections, search...), open them there.
        if (p && p.designer_enabled) { navigate(`/design?product=${encodeURIComponent(p.id)}`, { replace: true }); return; }
        // Leavers garments are ordered on the Leavers page (design, names, bags).
        if (p && p.category === "leavers") { navigate(`/leavers-hoodies/start?garment=${encodeURIComponent(p.id)}`, { replace: true }); return; }
        // Fight Night tees are ordered on their own page (sponsor logos + proof).
        if (p && (p.id === "boxing-fight-tee" || p.id === "boxing-fight-performance")) {
          navigate(`/fight-night-tee${p.id === "boxing-fight-performance" ? "?tee=performance" : ""}`, { replace: true }); return;
        }
        setProduct(p); setPlacements(pl); setAggregates(ag);
        trackViewProduct(p);
        setAllowedPlacements(ap);
        setQA(qaList || []);
        // ?colour=Name (Google Shopping / ads links) opens that colour
        const wantColour = new URLSearchParams(window.location.search).get("colour");
        const linked = wantColour && (p.colors || []).find((c) => c.name === wantColour);
        setColor((linked && linked.name) || (p.colors && p.colors[0]?.name) || null);
        setSizeQtys({});
        setPrintMode("custom");
        // Specials products auto-select left-breast so the upload widget is visible immediately
        setSelectedPlacements(p?.specials_eligible ? [(p.allowed_placements && p.allowed_placements[0]) || "left-breast"] : []);
        setArtwork({});
        setArtLater(false);
        setPrintNotes("");
        setPrintSizes({});
        setArtChecks({});
      })
      .catch((e) => setErr(e?.response?.status === 404 ? "Product not found" : "Could not load product"))
      .finally(() => setLoading(false));
  }, [id]);

  const blank = printMode === "blank";
  const isSpecial = !!product?.specials_eligible;
  // Specials print ONE logo in their own spot: left breast, or large front (tote, apron), or the beanie's patch
  const specialPos = (isSpecial && product?.allowed_placements?.[0]) || "left-breast";
  const specialWhere = product?.category === "hats" ? "on the front patch" : specialPos === "full-front" ? "large on the front" : "on the left breast";
  const agg = aggregates[id];
  const placementById = useMemo(() => Object.fromEntries(placements.map(p => [p.id, p])), [placements]);
  const visiblePlacements = useMemo(() => {
    if (isSpecial) {
      return placements.filter((pl) => pl.id === specialPos);
    }
    if (!Array.isArray(allowedPlacements)) return placements;
    return placements.filter(p => allowedPlacements.includes(p.id));
  }, [placements, allowedPlacements, isSpecial, specialPos]);

  // No print positions allowed for this product (e.g. footwear, socks - set in
  // Product settings > Printing): it's sold as-is, so skip the print step.
  const notPrintable = !isSpecial && Array.isArray(allowedPlacements) && visiblePlacements.length === 0 && placements.length > 0;
  useEffect(() => { if (notPrintable) setPrintMode("blank"); }, [notPrintable]);

  // Bundles include one logo: pre-tick it (left chest where allowed, else the
  // garment's cheapest position) so nobody checks out without their logo.
  const isBundleProduct = Array.isArray(product?.bundle_items) && product.bundle_items.length > 0;
  // Bundles are logo-only: ONE logo, included, in the garment's logo spot (left
  // chest, or e.g. the front of a cap) - same rule as the server.
  const isLogoOnlyBundle = isBundleProduct && !!product?.bundle_included_print;
  const bundleLogoPos = useMemo(() => {
    if (!isLogoOnlyBundle || !visiblePlacements.length) return null;
    const lb = visiblePlacements.find((x) => x.id === "left-breast");
    return (lb || [...visiblePlacements].sort((x, y) => (x.price || 0) - (y.price || 0))[0]).id;
  }, [isLogoOnlyBundle, visiblePlacements]);
  useEffect(() => {
    if (!bundleLogoPos) return;
    setPrintMode("custom");
    setSelectedPlacements([bundleLogoPos]);
  }, [bundleLogoPos]);

  const togglePlacement = (pid) => {
    if (blank) return;
    setSelectedPlacements((prev) => {
      const has = prev.includes(pid);
      if (has) {
        // also drop any uploaded art for that placement
        setArtwork((a) => { const next = { ...a }; delete next[pid]; return next; });
        return prev.filter(x => x !== pid);
      }
      const excludes = placementById[pid]?.excludes || [];
      const next = prev.filter(x => !excludes.includes(x));
      const reverseExcl = placements.filter(p => p.excludes.includes(pid)).map(p => p.id);
      // also drop artwork for excluded placements
      excludes.concat(reverseExcl).forEach((excl) => {
        setArtwork((a) => { const nx = { ...a }; delete nx[excl]; return nx; });
      });
      return [...next.filter(x => !reverseExcl.includes(x)), pid];
    });
  };
  const isPlacementDisabled = (pid) => {
    if (blank) return true;
    const excl = placementById[pid]?.excludes || [];
    return excl.some(e => selectedPlacements.includes(e));
  };

  // Artwork upload - auto-resize to <800px
  const runArtCheck = (pid, url) => {
    checkArtwork(url, { large: isLargePosition(pid) })
      .then((r) => setArtChecks((prev) => ({ ...prev, [pid]: r })))
      .catch(() => {});
  };
  const onPickArtwork = (pid, file, isDataUrl) => {
    if (!file) return;
    if (isDataUrl) {
      // Already a flattened PNG data URL from the "Design your print" canvas - use as-is.
      setArtwork(prev => ({ ...prev, [pid]: file }));
      setArtChecks((prev) => { const n = { ...prev }; delete n[pid]; return n; });
      return;
    }
    if (!/^image\/(png|jpe?g|webp|gif)$/.test(file.type)) {
      // PDF / AI / EPS / SVG logos: keep the original file (no resize)
      if (file.size > 15_000_000) { toast.error("That file is over 15MB - please email it to us instead"); return; }
      readArtworkFile(file).then((url) => setArtwork(prev => ({ ...prev, [pid]: url }))).catch(() => toast.error("Couldn't read that file"));
      return;
    }
    if (file.size > 15_000_000) { toast.error("That file is over 15MB - please email it to us instead"); return; }
    if (file.size <= 12_000_000) {
      // Keep the customer's original file - shrinking it made big prints blurry.
      readArtworkFile(file).then((url) => { setArtwork(prev => ({ ...prev, [pid]: url })); runArtCheck(pid, url); })
        .catch(() => toast.error("Couldn't read that file"));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      runArtCheck(pid, reader.result);
      const img = new Image();
      img.onload = () => {
        const max = 3000;
        const sc = Math.min(1, max / Math.max(img.width, img.height));
        const w = Math.round(img.width * sc), h = Math.round(img.height * sc);
        const c = document.createElement("canvas"); c.width = w; c.height = h;
        c.getContext("2d").drawImage(img, 0, 0, w, h);
        setArtwork(prev => ({ ...prev, [pid]: c.toDataURL("image/png") }));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  };
  const removeArtwork = (pid) => {
    setArtwork(prev => { const next = { ...prev }; delete next[pid]; return next; });
    setArtChecks(prev => { const next = { ...prev }; delete next[pid]; return next; });
  };

  const totalQty = useMemo(() => Object.values(sizeQtys).reduce((a, b) => a + (Number(b) || 0), 0), [sizeQtys]);
  // Bundle sets: each print position is printed on every item in the set, so it's
  // charged per item (matches the backend's _resolve_line_pricing).
  const setItemCount = product?.bundle_item_count > 1 ? product.bundle_item_count : 1;
  const isBundle = Array.isArray(product?.bundle_items) && product.bundle_items.length > 0;
  const isPack = product?.bundle_kind === "pack";
  // Bundles include ONE print position on every item; anything beyond that is
  // charged per item in the set/pack (matches the backend's _resolve_line_pricing).
  // Normally a chest logo; on garments with no chest position (hi-vis vests,
  // caps) the cheapest position the garment has - same as the server.
  const includedPrint = useMemo(() => {
    const v = Number(product?.bundle_included_print?.value || 0);
    const pos = product?.bundle_included_print?.position || "left-breast";
    if (!Array.isArray(allowedPlacements) || !allowedPlacements.length || allowedPlacements.includes(pos)) return v;
    const prices = placements.filter((x) => allowedPlacements.includes(x.id)).map((x) => Number(x.price || 0));
    return prices.length ? Math.max(v, Math.min(...prices)) : v;
  }, [product, allowedPlacements, placements]);
  const printCostPerGarment = useMemo(
    () => {
      if (blank) return 0;
      if (isSpecial) return 0;    // breast logo print is included in the base price for Specials
      const raw = selectedPlacements.reduce((s, pid) => s + (placementById[pid]?.price || 0), 0);
      if (!isBundle) return raw;
      const perItem = product?.bundle_included_print ? Math.max(0, raw - includedPrint) : raw;
      return perItem * setItemCount;
    },
    [blank, selectedPlacements, placementById, isSpecial, setItemCount, isBundle, includedPrint, product]
  );
  // Bundles include one logo (worth `includedPrint`): show what each position
  // ACTUALLY adds given what's already ticked - "Included", or the extra.
  const placementLabel = (pl) => {
    if (!isBundle || !product?.bundle_included_print) return `+£${pl.price.toFixed(2)} / garment`;
    // positions this one replaces (e.g. full front replaces the chest logo) don't count
    const others = selectedPlacements.filter((x) => x !== pl.id && !(pl.excludes || []).includes(x)).reduce((s, x) => s + (placementById[x]?.price || 0), 0);
    const extra = Math.max(0, others + pl.price - includedPrint) - Math.max(0, others - includedPrint);
    return extra <= 0.001 ? "Included" : `+£${extra.toFixed(2)} / garment`;
  };
  const packsOrdered = isPack ? (Number(sizeQtys.PACK) || 0) : 0;
  const packProgress = isPack ? (product.bundle_items || []).map((bi) => {
    const need = (bi.qty || 1) * packsOrdered;
    const got = Object.values(packSizes[bi.product_id] || {}).reduce((a, b) => a + (Number(b) || 0), 0);
    return { ...bi, need, got };
  }) : [];
  const packComplete = !isPack || (packsOrdered > 0 && packProgress.every((x) => x.got === x.need));
  const setPackSize = (pid, sz, q) => setPackSizes((prev) => {
    const n = Math.max(0, Math.min(5000, Number(q) || 0));
    const cur = { ...(prev[pid] || {}) };
    if (n === 0) delete cur[sz]; else cur[sz] = n;
    return { ...prev, [pid]: cur };
  });
  const packMeta = isPack ? { pack_sizes: JSON.stringify(packSizes) } : {};
  // Bulk % ladder (products with bulk pricing switched on) - same maths as checkout
  const [bulkLadder, setBulkLadder] = useState(null);
  useEffect(() => {
    if (!product?.id) return;
    fetchProductBulkTiers(product.id).then(setBulkLadder).catch(() => setBulkLadder(null));
  }, [product?.id]);
  // The account discount's profit floor for THIS line (blank / number of prints / their
  // price), worked out exactly like checkout (server garment_floor via floor_units).
  const pricingProduct = useMemo(() => {
    const u = product?.floor_units;
    if (!product || !Array.isArray(u) || !u.length) return product;
    const n = blank ? 0 : Math.min(selectedPlacements.length, u.length - 1);
    const raw = u[n] - (blank ? 0 : printCostPerGarment);
    const floor = Math.max(0.99, Math.ceil(Math.round(raw * 100) / 100 + 0.01) - 0.01);
    return { ...product, min_price: Math.min(Number(product.price) || 0, Math.round(floor * 100) / 100) };
  }, [product, blank, selectedPlacements, printCostPerGarment]);
  // garment base after the bulk % for this quantity (snapped to .99, held at the profit floor)
  const bulkBase = useMemo(() => {
    const price = Number(product?.price) || 0;
    const raw = bulkLadder?.mode === "percent" ? bulkLadder.raw_tiers || [] : [];
    const tier = raw.filter(([q]) => totalQty >= q).pop();
    if (!tier) return price;
    const snapped = Math.max(0.99, Math.round(price * (1 - tier[1] / 100)) - 0.01);
    const floor = pricingProduct && pricingProduct.min_price ? Number(pricingProduct.min_price) : 0;
    return Math.min(price, Math.max(snapped, floor));
  }, [product, bulkLadder, totalQty, pricingProduct]);
  const lineTotal = useMemo(() => {
    if (!product) return 0;
    const upcharges = product.size_upcharges || {};
    let total = 0;
    Object.entries(sizeQtys).forEach(([sz, q]) => {
      const qn = Number(q) || 0;
      if (qn <= 0) return;
      // Regular-customer discount: garment only, print stays full price (matches server).
      const colourUp = Number(product.colour_upcharges?.[color] || 0);   // e.g. Black +£2 on Specials
      const unit = discounted(bulkBase + (upcharges[sz] || 0) + colourUp, accountPct, { ...pricingProduct, price: bulkBase }) + printCostPerGarment;
      total += Math.round(unit * qn * 100) / 100;
    });
    return total;
  }, [product, pricingProduct, bulkBase, sizeQtys, printCostPerGarment, accountPct, color]);
  // Headline price follows the chosen colour when that colour costs more
  // (e.g. Black +£2 on the Specials range).
  const priceShown = useMemo(() => {
    const up = Number(product?.colour_upcharges?.[color] || 0);
    if (!product || !up) return product;
    const gross = Math.round(((Number(product.price_inc_vat ?? product.price) || 0) + up) * 100) / 100;
    return { ...product, price: gross, price_inc_vat: gross,
      price_ex_vat: product.vat_zero_rated ? gross : Math.round((gross / 1.2) * 100) / 100 };
  }, [product, color]);
  const accountSaving = useMemo(() => {
    if (!product || !accountPct) return 0;
    const upcharges = product.size_upcharges || {};
    return Object.entries(sizeQtys).reduce((s, [sz, q]) => {
      const g = (product.price || 0) + (upcharges[sz] || 0);
      return s + (g - discounted(g, accountPct, pricingProduct)) * (Number(q) || 0);
    }, 0);
  }, [product, pricingProduct, sizeQtys, accountPct]);

  const allArtworkUploaded = useMemo(
    () => blank || (selectedPlacements.length > 0 && (artLater || selectedPlacements.every(p => artwork[p]))),
    [blank, selectedPlacements, artwork, artLater]
  );
  const allUploadedNow = selectedPlacements.length > 0 && selectedPlacements.every((p) => artwork[p]);
  // extra order details: print notes + positions whose file the customer will email
  const cmText = (v) => { const n = parseFloat(String(v || "").replace(",", ".")); return n > 0 && n < 200 ? `${Math.round(n * 10) / 10}cm` : ""; };
  const sizesText = selectedPlacements.map((p) => {
    const z = printSizes[p] || {};
    const w = cmText(z.w), h = cmText(z.h);
    return w || h ? `${placementById[p]?.label || p}: ${[w && `${w} wide`, h && `${h} high`].filter(Boolean).join(" x ")}` : "";
  }).filter(Boolean).join(" | ");
  const checksText = selectedPlacements.map((p) => (artwork[p] ? summariseChecks(placementById[p]?.label || p, artChecks[p]) : "")).filter(Boolean).join(" | ");
  const orderNotesMeta = () => {
    const pending = artLater ? selectedPlacements.filter((p) => !artwork[p]) : [];
    return {
      ...(printNotes.trim() ? { notes: printNotes.trim().slice(0, 600) } : {}),
      ...(sizesText ? { print_sizes: sizesText } : {}),
      ...(checksText ? { art_check: checksText } : {}),
      ...(pending.length ? { art_pending: `Customer will email artwork for: ${pending.map((p) => placementById[p]?.label || p).join(", ")}` } : {}),
    };
  };
  const checkoutBlocked = totalQty < 1
    || (!blank && selectedPlacements.length === 0)
    || (!blank && !allArtworkUploaded)
    || !packComplete;

  const setSizeQty = (sz, q) => {
    const n = Math.max(0, Math.min(5000, Number(q) || 0));
    setSizeQtys((prev) => { const next = { ...prev }; if (n === 0) delete next[sz]; else next[sz] = n; return next; });
  };
  const bump = (sz, d) => setSizeQty(sz, (sizeQtys[sz] || 0) + d);

  const onCheckout = async () => {
    if (checkoutBlocked) {
      if (totalQty < 1) toast.error(isPack ? "Choose how many packs you'd like" : "Add at least 1 item to a size");
      else if (!packComplete) toast.error("Split the sizes for each garment in the pack - they need to add up");
      else if (!blank && selectedPlacements.length === 0) toast.error("Pick at least one print placement (or switch to Buy Blank)");
      else toast.error("Please upload artwork for every selected placement - or tick \"I'll email my artwork\"");
      return;
    }
    setCheckingOut(true);
    try {
      const art = blank ? {} : await uploadOrderArtwork(artwork, `product:${product.id}`);
      const { url } = await createCheckout({
        product_id: product.id,
        size_qtys: sizeQtys,
        color,
        placements: blank ? [] : selectedPlacements,
        blank,
        origin_url: window.location.origin,
        design_meta: blank ? { mode: "blank", ...packMeta } : {
          mode: "uploaded",
          placements_uploaded: Object.keys(artwork).join(","),
          ...packMeta,
          ...art,
          ...orderNotesMeta(),
        },
      });
      window.location.href = url;
    } catch (e) {
      toast.error(e?.response?.data?.detail || e.message || "Checkout failed");
      setCheckingOut(false);
    }
  };

  return (
    <div className="bg-white text-[#1a1a1a] font-nunito min-h-screen">
      <BoldNavbar />
      {product && <JsonLd id="product" data={productLd(product, { rating: agg?.average, count: agg?.count, colour: color,
        image: (product.colors || []).find((c) => c.name === color)?.image })} />}
      <WhatsAppFAB preset={`Hi! Question about the ${product?.name || "product"}…`} />

      <div className="max-w-7xl mx-auto px-6 py-10">
        <div className="text-xs font-nunito font-bold text-[#4b5563] mb-4">
          <Link to="/" className="hover:text-[#7bc67e]">Home</Link>
          <span className="mx-2">/</span>
          <Link to={product?.category === "workwear" ? "/workwear" : product?.category === "teams-schools" ? "/teams-schools" : product?.category === "sports" ? "/sports" : product?.category === "team-kits" ? "/team-kits" : "/"} className="hover:text-[#7bc67e]">{product?.category || "Shop"}</Link>
          <span className="mx-2">/</span>
          <span data-testid="product-breadcrumb-name">{product?.name || ""}</span>
        </div>

        {loading ? (
          <div className="text-[#4b5563] py-20 text-center">Loading…</div>
        ) : err ? (
          <div className="text-rose-600 py-20 text-center font-nunito font-bold">{err}</div>
        ) : product && product.category === "team-kits" ? (
          <>
            <div className="grid lg:grid-cols-12 gap-8 mb-12">
              <div className="lg:col-span-5">
                <div className="bg-[#f0fdf4] rounded-3xl p-6 border border-[#dcfce7] sticky top-20">
                  <div className="aspect-square overflow-hidden rounded-2xl bg-white">
                    <img src={product.image} alt={product.name} className="w-full h-full object-contain" />
                  </div>
                  <div className="mt-4">
                    <span className="inline-block bg-[#fde68a] text-[#1a1a1a] text-xs font-nunito font-extrabold uppercase tracking-wider px-3 py-1 rounded-full">Team Kit Bundle</span>
                    <h1 data-testid="product-name" className="mt-2 font-nunito font-black text-3xl lg:text-4xl">{product.name}</h1>
                    <p className="text-[#4b5563] mt-2 text-sm">{product.description}</p>
                    <div className="mt-3">
                      <PriceTag product={product} size="xl" tone="brand" prefix="from" suffix=" /player" testid="product-price-kit" />
                    </div>
                    {agg && <div className="mt-2"><StarRating value={agg.average} size={14} /> <span className="text-xs text-[#4b5563]">({agg.count} reviews)</span></div>}
                  </div>
                </div>
              </div>
              <div className="lg:col-span-7">
                <TeamKitConfigurator product={product} />
                <div className="mt-5">
                  <BespokeQuoteCard productName={product.name} />
                </div>
                <div className="mt-5">
                  <PricePromise variant="card" />
                </div>
              </div>
            </div>
            <HowWePrint variant="compact" className="mb-6" />
            <ProductReviews productId={product.id} productName={product.name} />
          </>
        ) : product && (
          <>
            <div className="grid lg:grid-cols-12 gap-8 mb-8">
              {/* Left column on desktop: image gallery only (description & size guide moved below the buy panel for mobile-first ordering) */}
              {/* min-w-0 is essential: without it this grid column sizes to the
                  intrinsic width of the scrolling thumbnail strip, pushing the
                  page wider than the screen so mobile browsers zoom to fit. */}
              <div className="lg:col-span-6 min-w-0">
                <ProductGallery product={product} color={color} />
              </div>

              {/* Right column: title, price, selections - directly under the gallery on mobile */}
              <div className="lg:col-span-6 min-w-0 space-y-5">
                <div>
                  <span className="inline-block bg-[#fde68a] text-[#1a1a1a] text-xs font-nunito font-extrabold uppercase tracking-wider px-3 py-1 rounded-full">{product.category}</span>
                  <h1 data-testid="product-name" className="mt-3 font-nunito font-black text-3xl lg:text-5xl text-[#1a1a1a]">{product.name}</h1>
                  <div className="mt-2 flex items-center gap-3 flex-wrap text-xs text-[#4b5563]">
                    {product.brand && <span data-testid="product-brand" className="font-nunito font-extrabold text-[#1a1a1a]">{product.brand}</span>}
                    {product.brand && product.sku && <span>·</span>}
                    {product.sku && <span data-testid="product-sku">SKU: <strong className="text-[#1a1a1a]">{product.sku}</strong></span>}
                  </div>
                  <div className="mt-3 flex items-center gap-3 flex-wrap">
                    {agg ? <><StarRating value={agg.average} size={16} /><span className="text-sm text-[#4b5563]">{agg.average.toFixed(1)} ({agg.count} reviews)</span></> : <span className="text-sm text-[#4b5563]">No reviews yet</span>}
                    <span className="text-xs font-nunito font-bold text-[#1a1a1a] bg-[#f0fdf4] px-2 py-1 rounded-full border border-[#dcfce7]">
                      <PriceTag product={priceShown} inline size="sm" prefix="From" testid="product-price-badge" />
                    </span>
                    {(product.size_guide_image || (product.size_guide_table || []).length > 0) && (
                      <button data-testid="open-size-guide" onClick={() => setShowSizeGuide(true)} className="text-xs font-nunito font-extrabold text-[#7bc67e] hover:underline inline-flex items-center gap-1">📏 Size guide</button>
                    )}
                  </div>
                  <p className="text-[#4b5563] mt-3 text-sm" data-testid="product-description-short">{product.description}</p>
                </div>

                <BulkTierLadder productId={product.id} currentQty={totalQty} />

                {/* Colours */}
                {product.colors?.length > 0 && (
                  <Section title="1. Colour" right={<span className="text-xs text-[#4b5563]">{color || "Pick one"}{Number(product.colour_upcharges?.[color] || 0) > 0 ? ` (+£${Number(product.colour_upcharges[color]).toFixed(2)})` : ""}</span>}>
                    <div className="flex gap-2 flex-wrap" data-testid="color-swatches">
                      {product.colors.map((c) => {
                        const bg = swatchBackground(c);
                        return (
                          <button
                            key={c.name}
                            data-testid={`color-${c.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}
                            onClick={() => setColor(c.name)}
                            title={c.name}
                            aria-label={c.name}
                            className={`w-10 h-10 rounded-full border-2 transition-transform hover:scale-110 ${color === c.name ? "border-[#7bc67e] ring-2 ring-[#7bc67e]/40" : "border-[#e5e7eb]"}`}
                            style={bg}
                          />
                        );
                      })}
                    </div>
                    {Object.entries(product.colour_upcharges || {}).some(([, v]) => Number(v) > 0) && (
                      <div className="text-[11px] text-[#4b5563] mt-2" data-testid="colour-upcharges-note">
                        {Object.entries(product.colour_upcharges).filter(([, v]) => Number(v) > 0).map(([n, v]) => `${n} +£${Number(v).toFixed(2)} per item`).join(" · ")}
                      </div>
                    )}
                  </Section>
                )}

                {/* Sizes */}
                {isPack ? (
                <Section title="2. Packs & sizes" right={
                  <span className="text-xs text-[#4b5563]">Packs: <span data-testid="size-total-qty" className="font-nunito font-extrabold text-[#1a1a1a]">{packsOrdered}</span></span>
                }>
                  <div className="flex items-center gap-3 flex-wrap" data-testid="pack-count">
                    <span className="text-sm font-nunito font-extrabold">How many packs?</span>
                    <div className="flex items-center gap-1">
                      <button onClick={() => bump("PACK", -1)} disabled={packsOrdered === 0} className="w-8 h-8 grid place-items-center rounded-full bg-white border border-[#e5e7eb] hover:border-[#7bc67e] disabled:opacity-40"><Minus size={12} /></button>
                      <input type="number" min={0} value={packsOrdered} onChange={(e) => setSizeQty("PACK", e.target.value)} className="w-14 text-center border border-[#e5e7eb] rounded-lg py-1 font-nunito font-extrabold" data-testid="pack-count-input" />
                      <button onClick={() => bump("PACK", 1)} className="w-8 h-8 grid place-items-center rounded-full bg-white border border-[#e5e7eb] hover:border-[#7bc67e]" data-testid="pack-count-plus"><Plus size={12} /></button>
                    </div>
                  </div>
                  {packsOrdered > 0 ? (
                    <div className="mt-4 space-y-4" data-testid="pack-size-split">
                      <p className="text-xs text-[#4b5563]">Split the sizes for each garment - the numbers just need to add up.</p>
                      {packProgress.map((bi) => {
                        const done = bi.got === bi.need;
                        return (
                          <div key={bi.product_id} className={`rounded-2xl border-2 p-3 ${done ? "border-[#7bc67e] bg-[#f0fdf4]" : "border-[#e5e7eb]"}`} data-testid={`pack-item-${bi.product_id}`}>
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-sm font-nunito font-extrabold truncate">{bi.name}</span>
                              <span className={`text-xs font-extrabold flex-shrink-0 ${done ? "text-[#166534]" : bi.got > bi.need ? "text-rose-600" : "text-[#4b5563]"}`} data-testid={`pack-progress-${bi.product_id}`}>
                                {done ? <><Check size={12} className="inline" /> </> : null}{bi.got} / {bi.need}
                              </span>
                            </div>
                            <div className="grid grid-cols-3 sm:grid-cols-5 gap-1.5 mt-2">
                              {sortSizes(bi.sizes && bi.sizes.length ? bi.sizes : ["ONE"]).map((sz) => {
                                const q = (packSizes[bi.product_id] || {})[sz] || 0;
                                return (
                                  <label key={sz} className={`rounded-lg border px-2 py-1 text-center ${q > 0 ? "border-[#7bc67e] bg-white" : "border-[#e5e7eb] bg-white"}`}>
                                    <span className="block text-[10px] font-nunito font-extrabold text-[#4b5563]">{sz}</span>
                                    <input type="number" min={0} value={q} onChange={(e) => setPackSize(bi.product_id, sz, e.target.value)} className="w-full text-center font-nunito font-extrabold text-sm focus:outline-none bg-transparent" data-testid={`pack-size-${bi.product_id}-${sz}`} />
                                  </label>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="text-xs text-[#4b5563] mt-3">Choose how many packs, then split the sizes for each garment.</p>
                  )}
                </Section>
                ) : (
                <Section title="2. Sizes & quantity" right={
                  <span className="text-xs text-[#4b5563]">Total: <span data-testid="size-total-qty" className="font-nunito font-extrabold text-[#1a1a1a]">{totalQty}</span></span>
                }>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2" data-testid="size-grid">
                    {(product.sizes || []).map((sz) => {
                      const qty = sizeQtys[sz] || 0;
                      const upcharge = (product.size_upcharges || {})[sz] || 0;
                      const active = qty > 0;
                      return (
                        <div key={sz} data-testid={`size-row-${sz}`} className={`rounded-xl border-2 p-2.5 transition-colors ${active ? "border-[#7bc67e] bg-[#f0fdf4]" : "border-[#e5e7eb] bg-white"}`}>
                          <div className="flex items-center justify-between">
                            <span className="font-nunito font-extrabold text-sm">{sz}</span>
                            {upcharge > 0 && <span className="text-[10px] font-nunito font-bold text-[#4b5563]">+£{upcharge.toFixed(2)}</span>}
                          </div>
                          <div className="flex items-center gap-1 mt-2">
                            <button data-testid={`size-${sz}-minus`} onClick={() => bump(sz, -1)} className="w-7 h-7 grid place-items-center rounded-full bg-white border border-[#e5e7eb] hover:border-[#7bc67e] disabled:opacity-40" disabled={qty === 0}><Minus size={12} /></button>
                            <input data-testid={`size-${sz}-qty`} type="number" min={0} value={qty} onChange={(e) => setSizeQty(sz, e.target.value)} className="w-full text-center bg-transparent font-nunito font-extrabold text-sm focus:outline-none" />
                            <button data-testid={`size-${sz}-plus`} onClick={() => bump(sz, 1)} className="w-7 h-7 grid place-items-center rounded-full bg-white border border-[#e5e7eb] hover:border-[#7bc67e]"><Plus size={12} /></button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </Section>
                )}

                {/* PRINT MODE - prominent segmented choice (hidden for Specials, they include a breast print in the price) */}
                {isLogoOnlyBundle ? (
                  <Section title="3. Your logo">
                    <div className="bg-[#f0fdf4] border-2 border-[#7bc67e] rounded-2xl p-4 flex items-start gap-3" data-testid="bundle-logo-included">
                      <Check size={18} className="text-[#166534] mt-0.5 flex-shrink-0" />
                      <div className="text-sm">
                        <div className="font-nunito font-extrabold">
                          Your logo, printed {bundleLogoPos === "left-breast" ? "on the left chest" : "on the front"} of every garment - included in the price
                        </div>
                        <div className="text-xs text-[#4b5563] mt-1">Upload it below - we&rsquo;ll send a free proof before we print.</div>
                      </div>
                    </div>
                    <div className="mt-3 text-xs text-[#4b5563] flex items-start gap-1.5" data-testid="bundle-more-prints">
                      <Info size={12} className="mt-0.5 flex-shrink-0" />
                      <span>Need a back print or more print positions? Use <Link to="/workforce" className="font-extrabold text-[#166534] hover:underline">Kit Your Workforce</Link> or <Link to="/contact" className="font-extrabold text-[#166534] hover:underline">get a quote</Link>.</span>
                    </div>
                  </Section>
                ) : isSpecial ? (
                  <>
                    <Section title={specialPos === "left-breast" ? "3. Your breast logo" : "3. Your logo"}>
                      <div className="bg-[#f0fdf4] border-2 border-[#dcfce7] rounded-2xl p-4 flex items-start gap-3" data-testid="specials-included-note">
                        <div className="w-8 h-8 grid place-items-center bg-[#7bc67e] text-[#1a1a1a] rounded-full flex-shrink-0"><Check size={16} /></div>
                        <div className="text-sm">
                          <div className="font-nunito font-extrabold text-[#1a1a1a]">Your logo printed {specialWhere} - included in the price</div>
                          <div className="text-xs text-[#4b5563] mt-1">This is one of our Starter Specials - no MOQ, no setup, no upsell. Just upload your logo below and we'll print it neatly {specialWhere} of every item.</div>
                        </div>
                      </div>
                    </Section>
                    <NeedHelpCTA
                      title="Not confident with your logo file? Send it to us."
                      body="Send your logo (even a phone screenshot) and we'll clean it up, vectorise it, and prep it for print - no cost, no upsell."
                      presetMessage="Hi! I've bought Specials and my logo needs some love - can you sort it?"
                      testid="specials-need-help"
                      variant="banner"
                    />
                  </>
                ) : notPrintable ? (
                  <div className="bg-[#f9fafb] border-2 border-[#e5e7eb] rounded-2xl p-4 text-sm text-[#4b5563] flex items-start gap-2" data-testid="not-printable-note">
                    <Info size={14} className="mt-0.5 text-[#1a1a1a] flex-shrink-0" />
                    <span>This item is sold <strong>as it is</strong> - it can&rsquo;t be printed or branded. Just pick your sizes and buy.</span>
                  </div>
                ) : (
                  <Section title="3. Print options">
                    <div className="grid grid-cols-2 gap-2 mb-4" data-testid="print-mode-toggle">
                      <button
                        data-testid="print-mode-custom"
                        onClick={() => setPrintMode("custom")}
                        className={`p-4 rounded-2xl border-2 text-left transition-all ${printMode === "custom" ? "border-[#7bc67e] bg-[#f0fdf4] shadow-md" : "border-[#e5e7eb] bg-white hover:border-[#dcfce7]"}`}
                      >
                        <div className="flex items-center gap-2">
                          <span className={`w-4 h-4 rounded-full border-2 ${printMode === "custom" ? "border-[#7bc67e] bg-[#7bc67e]" : "border-[#e5e7eb]"}`} />
                          <span className="font-nunito font-extrabold">Add Custom Print</span>
                        </div>
                        <div className="text-xs text-[#4b5563] mt-1.5">Pick placements, upload your logo, free proof.</div>
                      </button>
                      <button
                        data-testid="print-mode-blank"
                        onClick={() => setPrintMode("blank")}
                        className={`p-4 rounded-2xl border-2 text-left transition-all ${printMode === "blank" ? "border-[#1a1a1a] bg-[#1a1a1a] text-white shadow-md" : "border-[#e5e7eb] bg-white hover:border-[#dcfce7]"}`}
                      >
                        <div className="flex items-center gap-2">
                          <span className={`w-4 h-4 rounded-full border-2 ${printMode === "blank" ? "border-white bg-white" : "border-[#e5e7eb]"}`} />
                          <span className="font-nunito font-extrabold">Buy Blank - No Print</span>
                        </div>
                        <div className={`text-xs mt-1.5 ${printMode === "blank" ? "text-neutral-300" : "text-[#4b5563]"}`}>Plain garment, no decoration. Just the base price.</div>
                      </button>
                    </div>

                    {!blank && (
                      <>
                        <div className={`grid grid-cols-2 gap-2`} data-testid="placements-grid">
                          {visiblePlacements.map((p) => {
                            const checked = selectedPlacements.includes(p.id);
                            const disabled = isPlacementDisabled(p.id);
                            return (
                              <label
                                key={p.id}
                                data-testid={`placement-${p.id}`}
                                className={`flex items-center gap-3 p-3 rounded-xl border-2 cursor-pointer transition-colors ${checked ? "border-[#7bc67e] bg-[#f0fdf4]" : "border-[#e5e7eb] bg-white hover:border-[#dcfce7]"} ${disabled ? "opacity-40 cursor-not-allowed" : ""}`}
                              >
                                <input type="checkbox" checked={checked} disabled={disabled} onChange={() => togglePlacement(p.id)} className="w-4 h-4 accent-[#7bc67e]" data-testid={`placement-${p.id}-checkbox`} />
                                <div className="flex-1">
                                  <div className="font-nunito font-extrabold text-sm">{p.label}</div>
                                  <div className={`text-xs ${placementLabel(p) === "Included" ? "text-[#166534] font-extrabold" : "text-[#4b5563]"}`} data-testid={`placement-${p.id}-price`}>{placementLabel(p)}</div>
                                </div>
                                <Shirt size={16} className="text-[#7bc67e]" />
                              </label>
                            );
                          })}
                        </div>
                        <div className="mt-3 text-xs text-[#4b5563] flex items-start gap-1.5">
                          <Info size={12} className="mt-0.5 flex-shrink-0" />
                          <span>{isBundle && product?.bundle_included_print
                            ? <><strong>One logo is included</strong> on every garment. A bigger print or extra positions cost the difference shown.</>
                            : <><strong>Full front replaces left/right breast.</strong> Pick any combination of front, back & sleeves.</>}</span>
                        </div>
                      </>
                    )}
                    {blank && (
                      <div className="bg-[#1a1a1a]/5 rounded-xl p-4 text-sm text-[#4b5563] flex items-start gap-2">
                        <Info size={14} className="mt-0.5 text-[#1a1a1a]" />
                        <span>You're buying <strong>blank garments only</strong> - no print, just the base price.</span>
                      </div>
                    )}
                  </Section>
                )}

                {/* UPLOAD ARTWORK - visible only when custom + at least 1 placement */}
                {!blank && selectedPlacements.length > 0 && (
                  <Section
                    title={isSpecial || isLogoOnlyBundle ? "4. Upload your logo" : "4. Upload your prints"}
                    right={
                      allArtworkUploaded
                        ? <span className="inline-flex items-center gap-1 text-xs font-nunito font-extrabold text-[#7bc67e]"><Check size={14} /> {!allUploadedNow ? "Emailing artwork later" : isSpecial ? "Logo uploaded" : "All artwork uploaded"}</span>
                        : <span className="inline-flex items-center gap-1 text-xs font-nunito font-extrabold text-rose-500"><Lock size={12} /> Required to checkout</span>
                    }
                  >
                    <div className="grid sm:grid-cols-2 gap-3" data-testid="artwork-grid">
                      {selectedPlacements.map((pid) => (
                        <ArtworkSlot
                          key={pid}
                          placement={placementById[pid]}
                          dataUrl={artwork[pid]}
                          later={artLater}
                          onPick={(file, isDataUrl) => onPickArtwork(pid, file, isDataUrl)}
                          productColor={colorHex}
                          onRemove={() => removeArtwork(pid)}
                          testId={`artwork-${pid}`}
                        />
                      ))}
                    </div>
                    <div className="mt-3 text-xs text-[#4b5563] flex items-start gap-1.5">
                      <Info size={12} className="mt-0.5 flex-shrink-0" />
                      <span>PNG with transparent background works best (PDF, AI and EPS are fine too) · we'll send a free proof before printing · same logo for every placement? Just upload the same file for each.</span>
                    </div>
                    {!allUploadedNow && (
                      <label className="mt-3 flex items-start gap-2 text-sm bg-[#fffbeb] border-2 border-[#fde68a] rounded-xl p-3 cursor-pointer" data-testid="art-later">
                        <input type="checkbox" checked={artLater} onChange={(e) => setArtLater(e.target.checked)} className="mt-1 w-4 h-4 accent-[#7bc67e]" data-testid="art-later-checkbox" />
                        <span><strong>I&apos;ll email my artwork after ordering</strong> - or ask us to tidy up / design it. Reply to your order email or send it to info@yourownprint.co.uk; nothing prints until you&apos;ve approved your free proof.</span>
                      </label>
                    )}
                    {selectedPlacements.some((p) => artwork[p] && artChecks[p]?.warnings?.length) && (
                      <div className="mt-3 bg-[#fff7ed] border-2 border-[#fed7aa] rounded-xl p-3 text-sm space-y-1.5" data-testid="art-quality-warning">
                        <div className="font-nunito font-extrabold">A quick check on your image</div>
                        {selectedPlacements.filter((p) => artwork[p] && artChecks[p]?.warnings?.length).map((p) => (
                          <div key={p}>
                            {selectedPlacements.length > 1 && <strong>{placementById[p]?.label || p}: </strong>}
                            {artChecks[p].warnings.map((w) => w.text).join(" ")}
                          </div>
                        ))}
                        <div className="text-xs text-[#4b5563]">You can still order - we'll send you a free proof first, and you can send a better file any time before you approve it.</div>
                      </div>
                    )}
                    <div className="mt-3" data-testid="print-sizes">
                      <span className="text-xs font-nunito font-extrabold">Exact print size (optional)</span>
                      <span className="text-xs text-[#4b5563]"> - leave blank and we'll size it to suit the garment</span>
                      <div className="mt-1 space-y-1.5">
                        {selectedPlacements.map((p) => (
                          <div key={p} className="flex items-center gap-2 text-sm flex-wrap">
                            <span className="min-w-[110px] font-bold text-xs">{placementById[p]?.label || p}</span>
                            <input inputMode="decimal" value={printSizes[p]?.w || ""} onChange={(e) => setPrintSizes((prev) => ({ ...prev, [p]: { ...(prev[p] || {}), w: e.target.value.slice(0, 5) } }))}
                              placeholder="width" className="w-20 border-2 border-[#dcfce7] focus:border-[#7bc67e] rounded-lg px-2 py-1 outline-none" data-testid={`print-size-w-${p}`} />
                            <span className="text-xs text-[#4b5563]">cm wide</span>
                            <input inputMode="decimal" value={printSizes[p]?.h || ""} onChange={(e) => setPrintSizes((prev) => ({ ...prev, [p]: { ...(prev[p] || {}), h: e.target.value.slice(0, 5) } }))}
                              placeholder="height" className="w-20 border-2 border-[#dcfce7] focus:border-[#7bc67e] rounded-lg px-2 py-1 outline-none" data-testid={`print-size-h-${p}`} />
                            <span className="text-xs text-[#4b5563]">cm high</span>
                          </div>
                        ))}
                      </div>
                    </div>
                    <label className="block mt-3">
                      <span className="text-xs font-nunito font-extrabold">Print notes (optional)</span>
                      <textarea value={printNotes} onChange={(e) => setPrintNotes(e.target.value)} maxLength={600} rows={2} data-testid="print-notes"
                        placeholder="e.g. 'Logo about 8cm wide', 'White print please', 'Small logo on the front, big one on the back', 'Need them by 20th'"
                        className="mt-1 w-full border-2 border-[#dcfce7] focus:border-[#7bc67e] rounded-xl px-3 py-2 text-sm outline-none resize-none" />
                    </label>
                  </Section>
                )}

                {/* Price summary */}
                <div className="bg-[#1a1a1a] text-white rounded-3xl p-6" data-testid="price-summary">
                  <div className="flex items-center justify-between text-sm">
                    <span>Base price ({totalQty || 0} × £{product.price.toFixed(2)})</span>
                    <span data-testid="price-base">£{((product.price || 0) * totalQty).toFixed(2)}</span>
                  </div>
                  {bulkBase < (product.price || 0) && totalQty > 0 && (
                    <div className="flex items-center justify-between text-sm mt-1 text-[#86efac]" data-testid="price-bulk-line">
                      <span>Bulk price ({totalQty} × £{bulkBase.toFixed(2)} each)</span>
                      <span>-£{(((product.price || 0) - bulkBase) * totalQty).toFixed(2)}</span>
                    </div>
                  )}
                  {Number(product.colour_upcharges?.[color] || 0) > 0 && totalQty > 0 && (
                    <div className="flex items-center justify-between text-sm mt-1 text-neutral-300" data-testid="price-colour-extra">
                      <span>{color} ({totalQty} × £{Number(product.colour_upcharges[color]).toFixed(2)})</span>
                      <span>£{(Number(product.colour_upcharges[color]) * totalQty).toFixed(2)}</span>
                    </div>
                  )}
                  {Object.entries(product.size_upcharges || {}).some(([sz]) => (sizeQtys[sz] || 0) > 0) && (
                    <div className="flex items-center justify-between text-sm mt-1 text-neutral-300">
                      <span>Size upcharges</span>
                      <span data-testid="price-upcharge">£{Object.entries(sizeQtys).reduce((s, [sz, q]) => s + ((product.size_upcharges?.[sz] || 0) * (Number(q) || 0)), 0).toFixed(2)}</span>
                    </div>
                  )}
                  {printCostPerGarment > 0 && (
                    <div className="flex items-center justify-between text-sm mt-1 text-neutral-300">
                      <span>{isBundle && product.bundle_included_print ? "Extra print positions" : "Print"} ({setItemCount > 1 ? `on ${setItemCount} items, ` : ""}£{printCostPerGarment.toFixed(2)} × {totalQty})</span>
                      <span data-testid="price-print">£{(printCostPerGarment * totalQty).toFixed(2)}</span>
                    </div>
                  )}
                  {accountSaving > 0 && (
                    <div className="flex items-center justify-between text-sm mt-1 text-[#86efac]" data-testid="price-account-discount-line">
                      <span>Your {accountPct}% regular-customer discount (garments)</span>
                      <span>-£{accountSaving.toFixed(2)}</span>
                    </div>
                  )}
                  <div className="border-t border-white/10 mt-3 pt-3 flex items-baseline justify-between">
                    <span className="font-nunito font-extrabold">Total</span>
                    <div className="text-right">
                      <span data-testid="price-total" className="text-[#7bc67e] font-nunito font-black text-4xl">£{lineTotal.toFixed(2)}</span>
                      {/* Derived from the same figures the cards use, so the
                          basket and the product page can't disagree. */}
                      <div className="text-[11px] text-white/60 mt-0.5" data-testid="price-total-vat">
                        {product.vat_zero_rated
                          ? "No VAT - children\u2019s clothing"
                          : `\u00a3${(lineTotal / 1.2).toFixed(2)} ex. VAT`}
                      </div>
                    </div>
                  </div>

                  <DeliveryRegionPicker dark className="mt-4" />
                  <div className="mt-5 grid sm:grid-cols-2 gap-2">
                    <button
                      data-testid="add-to-cart"
                      onClick={async () => {
                        if (checkoutBlocked) {
                          if (totalQty < 1) toast.error(isPack ? "Choose how many packs you'd like" : "Add at least 1 item to a size");
      else if (!packComplete) toast.error("Split the sizes for each garment in the pack - they need to add up");
                          else if (!blank && selectedPlacements.length === 0) toast.error("Pick at least one print placement (or switch to Buy Blank)");
                          else toast.error("Please upload artwork for every selected placement - or tick \"I'll email my artwork\"");
                          return;
                        }
                        let art = {};
                        try { art = blank ? {} : await uploadOrderArtwork(artwork, `product:${product.id}`); }
                        catch { toast.error("Couldn't upload your artwork - please try again"); return; }
                        addLine({
                          product_id: product.id,
                          name: product.name,
                          size_qtys: sizeQtys,
                          color,
                          placements: blank ? [] : selectedPlacements,
                          blank,
                          design_meta: blank ? { mode: "blank", ...packMeta } : {
                            mode: "uploaded",
                            placements_uploaded: Object.keys(artwork).join(","),
                            ...packMeta,
                            ...art,
                            ...orderNotesMeta(),
                          },
                        });
                      }}
                      disabled={checkoutBlocked}
                      className="inline-flex items-center justify-center gap-2 bg-white border-2 border-[#7bc67e] hover:bg-[#f0fdf4] disabled:opacity-50 disabled:cursor-not-allowed text-[#1a1a1a] font-nunito font-extrabold rounded-full px-5 py-3.5 transition-colors"
                    >
                      <ShoppingBag size={16} /> Add to basket
                    </button>
                    <button
                      data-testid="buy-now"
                      onClick={onCheckout}
                      disabled={checkingOut || checkoutBlocked}
                      className="inline-flex items-center justify-center gap-2 bg-[#7bc67e] hover:bg-[#5eb062] disabled:opacity-50 disabled:cursor-not-allowed text-[#1a1a1a] font-nunito font-extrabold rounded-full px-5 py-3.5 shadow-md transition-transform hover:-translate-y-0.5"
                    >
                      {checkingOut
                        ? <><Loader2 className="animate-spin" size={16} /> Redirecting…</>
                        : blank
                          ? (notPrintable ? <><ShoppingCart size={16} /> Buy now £{lineTotal.toFixed(2)}</> : <><ShoppingCart size={16} /> Buy Blank</>)
                          : !allArtworkUploaded
                            ? <><Lock size={14} /> Upload prints to buy</>
                            : <><ShoppingCart size={16} /> Buy now £{lineTotal.toFixed(2)}</>}
                    </button>
                  </div>
                </div>

                {Array.isArray(product.bundle_items) && product.bundle_items.length > 0 && (
                  <div className="bg-[#f0fdf4] rounded-2xl p-4 border border-[#dcfce7]" data-testid="pdp-bundle-items">
                    <div className="text-sm font-nunito font-black">What&rsquo;s in each {isPack ? "pack" : "set"}</div>
                    <ul className="mt-2 space-y-1">
                      {product.bundle_items.map((bi) => (
                        <li key={bi.product_id} className="text-sm flex items-center justify-between gap-3">
                          <Link to={`/product/${bi.product_id}`} className="hover:underline truncate">{bi.qty > 1 ? `${bi.qty} × ` : ""}{bi.name}</Link>
                          <span className="text-xs text-[#4b5563] flex-shrink-0">usually £{Number(bi.price).toFixed(2)} each</span>
                        </li>
                      ))}
                    </ul>
                    <div className="text-xs text-[#166534] font-bold mt-2">
                      {product.bundle_included_print ? "Logo included - printed in one position on every item. " : "Your design is printed on every item. "}
                      {product.bundle_saving_pct ? `Save ${product.bundle_saving_pct}% vs buying separately.` : ""}
                    </div>
                  </div>
                )}

                <div className="text-xs text-[#4b5563] text-center" data-testid="pdp-easy-ordering">
                  Rather not order online? <Link to="/easy-ordering" className="font-extrabold text-[#166534] hover:underline">Order by WhatsApp or email</Link> - pay by invoice or payment link.
                </div>

                {/* Trust strip */}
                <div className="grid grid-cols-3 gap-3 text-xs">
                  {[
                    { icon: ShieldCheck, label: "UK based" },
                    { icon: Truck, label: "Fast dispatch" },
                    { icon: Sparkles, label: "Free logo design" },
                  ].map(({ icon: Icon, label }) => (
                    <div key={label} className="bg-[#f0fdf4] rounded-xl p-3 border border-[#dcfce7] text-center">
                      <Icon size={20} className="mx-auto text-[#7bc67e]" />
                      <div className="mt-1 font-nunito font-bold text-[#1a1a1a]">{label}</div>
                    </div>
                  ))}
                </div>

                <BespokeQuoteCard productName={product.name} />
                <PricePromise variant="card" />

                <div className="bg-[#f0fdf4] rounded-2xl p-4 border border-[#dcfce7] flex items-center justify-between gap-3 flex-wrap">
                  <div className="text-sm font-nunito font-bold text-[#1a1a1a]">Need instant help? Our UK team is on WhatsApp.</div>
                  <WhatsAppInline preset={`Hi! Question about the ${product.name}…`} label="WhatsApp" />
                </div>
              </div>
            </div>

            {/* Collapsible product info - description + size guide. Closed by default so title/price/selections lead the page. */}
            <div className="grid lg:grid-cols-2 gap-5 mb-12" data-testid="product-info-collapsibles">
              {product.description_full && (
                <details className="group bg-white border-2 border-[#dcfce7] rounded-3xl overflow-hidden">
                  <summary className="cursor-pointer list-none flex items-center justify-between px-5 py-4 hover:bg-[#f0fdf4] transition-colors" data-testid="product-description-toggle">
                    <span className="font-nunito font-extrabold text-base text-[#1a1a1a]">📋 Full description &amp; care</span>
                    <ChevronDown size={18} className="text-[#7bc67e] group-open:rotate-180 transition-transform" />
                  </summary>
                  <div className="px-5 pb-5 text-sm text-[#1a1a1a] leading-relaxed whitespace-pre-line" data-testid="product-description-full">
                    {product.description_full}
                  </div>
                </details>
              )}

              {(product.size_guide_table || []).length > 0 && (
                <details className="group bg-white border-2 border-[#dcfce7] rounded-3xl overflow-hidden">
                  <summary className="cursor-pointer list-none flex items-center justify-between px-5 py-4 hover:bg-[#f0fdf4] transition-colors" data-testid="product-size-guide-toggle">
                    <span className="font-nunito font-extrabold text-base text-[#1a1a1a]">📏 Size guide</span>
                    <ChevronDown size={18} className="text-[#7bc67e] group-open:rotate-180 transition-transform" />
                  </summary>
                  <div className="px-5 pb-5">
                    <SizeGuidePanel
                      rows={product.size_guide_table}
                      name={product.name}
                      onOpenModal={() => setShowSizeGuide(true)}
                      embedded
                    />
                  </div>
                </details>
              )}
            </div>

            <RelatedProductsStrip
              productId={product.id}
              title="Customers also bought"
              subtitle="Popular pairings"
              fetcher={fetchAlsoBought}
              accentColor="#7bc67e"
              testidPrefix="pdp-also-bought"
            />

            <RelatedProductsStrip
              productId={product.id}
              title="Match with"
              subtitle="Complete the look"
              fetcher={fetchMatchWith}
              accentColor="#fbbf24"
              testidPrefix="pdp-match-with"
            />

            <ProductQASection
              productId={product.id}
              qa={qa}
              qaText={qaText}
              qaName={qaName}
              setQaText={setQaText}
              setQaName={setQaName}
              busy={qaBusy}
              onSubmit={async () => {
                const text = qaText.trim();
                if (text.length < 5) { toast.error("Please write a slightly longer question."); return; }
                setQaBusy(true);
                try {
                  const created = await postProductQuestion({ product_id: product.id, question: text, asker_name: qaName.trim() || "Customer" });
                  setQA((prev) => [created, ...prev]);
                  setQaText("");
                  toast.success("Question posted - we'll answer soon.");
                } catch (e) {
                  const detail = e?.response?.data?.detail;
                  toast.error(typeof detail === "string" ? detail : "Could not post your question");
                } finally { setQaBusy(false); }
              }}
            />

            {!notPrintable && <HowWePrint variant="compact" className="mb-6" />}
            <ProductReviews productId={product.id} productName={product.name} />
          </>
        )}
      </div>

      <BoldFooter />
      {showSizeGuide && <SizeGuideModal product={product} onClose={() => setShowSizeGuide(false)} />}
    </div>
  );
}

// ---- Bulk tier ladder for PDP ----
function BulkTierLadder({ productId, currentQty = 0 }) {
  const [data, setData] = useState(null);
  useEffect(() => { fetchProductBulkTiers(productId).then(setData).catch(() => setData({ mode: "none" })); }, [productId]);
  if (!data || data.mode === "none" || !data.tiers?.length) return null;
  const tiersAsc = [...data.tiers].sort((a, b) => a.min_qty - b.min_qty);
  // Active tier: highest tier whose min_qty <= currentQty (0 if none)
  let activeMin = 0;
  for (const t of tiersAsc) if (currentQty >= t.min_qty) activeMin = t.min_qty;
  const base1 = activeMin === 0 && currentQty >= 1;
  return (
    <div className="bg-white rounded-2xl border-2 border-[#dcfce7] p-4" data-testid="pdp-bulk-tiers">
      <div className="flex items-baseline justify-between gap-2">
        <div className="text-[10px] font-nunito font-extrabold uppercase tracking-[0.3em] text-[#7bc67e]">Bulk pricing</div>
        {currentQty > 0 && <div className="text-[10px] text-[#4b5563]">Your qty: <strong className="text-[#1a1a1a]" data-testid="bulk-tier-current-qty">{currentQty}</strong></div>}
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 mt-3">
        <div
          className={`rounded-xl p-2 text-center transition ${base1 ? "bg-[#7bc67e] text-[#1a1a1a] ring-2 ring-[#7bc67e] ring-offset-1" : "bg-[#f0fdf4] text-[#4b5563]"}`}
          data-testid="pdp-tier-base"
          data-active={base1 ? "true" : "false"}
        >
          <div className="font-nunito font-extrabold text-sm">£{data.base_price.toFixed(2)}</div>
          <div className="text-[10px] mt-0.5">1{tiersAsc[0] ? `–${tiersAsc[0].min_qty - 1}` : "+"}</div>
        </div>
        {tiersAsc.map((t) => {
          const active = t.min_qty === activeMin;
          return (
            <div
              key={t.min_qty}
              data-testid={`pdp-tier-${t.min_qty}`}
              data-active={active ? "true" : "false"}
              className={`rounded-xl p-2 text-center transition ${active ? "bg-[#7bc67e] text-[#1a1a1a] ring-2 ring-[#7bc67e] ring-offset-1 scale-105" : "bg-[#f0fdf4] text-[#1a1a1a]"}`}
            >
              <div className="font-nunito font-extrabold text-sm">£{t.unit_price.toFixed(2)}</div>
              <div className="text-[10px] mt-0.5">{t.min_qty}+ · save £{t.savings_per_unit.toFixed(2)}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---- Product image gallery with thumbnails ----
function ProductGallery({ product, color }) {
  const main = product.image;
  // Bundles: pack picture first, then the garment in the picked colour.
  const bundlePhoto = product.bundle_colour_photos && color ? product.bundle_colour_photos[color] : null;
  const gallery = product.bundle_colour_photos ? (bundlePhoto ? [bundlePhoto] : [])
    : (Array.isArray(product.image_gallery) ? product.image_gallery : []);
  const images = [main, ...gallery.filter((u) => u && u !== main)];
  const colorImage = color && !product.bundle_colour_photos ? product.colors?.find((c) => c.name === color)?.image : null;

  // null = "following the selected colour automatically"; a number = the user
  // has manually clicked a thumbnail and wants to browse away from that.
  const [manualIndex, setManualIndex] = useState(null);
  useEffect(() => { setManualIndex(null); }, [color]); // new colour picked -> go back to auto-following it

  // Bundles open on the pack picture; once a colour is picked, show that colour.
  const firstColour = useRef(color);
  const pickedNew = !!product.bundle_colour_photos && color !== firstColour.current && !!bundlePhoto;
  const current = manualIndex !== null ? images[manualIndex] : (pickedNew ? bundlePhoto : (colorImage || images[0] || main));
  const showingColorPhoto = manualIndex === null && !!colorImage;

  return (
    <div className="bg-[#f0fdf4] rounded-3xl p-4 sm:p-6 border border-[#dcfce7] min-w-0 overflow-hidden" data-testid="product-image-block">
      <div className="aspect-square overflow-hidden rounded-2xl bg-white relative">
        <img src={current} alt={product.name} className="w-full h-full object-contain" data-testid="product-image-main" />
        {color && (
          <div className="absolute bottom-3 left-3 bg-white px-3 py-1.5 rounded-full shadow-md font-nunito font-bold text-xs flex items-center gap-2">
            <span className="w-4 h-4 rounded-full border border-[#dcfce7]" style={{ background: (product.colors?.find((c) => c.name === color)?.hex) || "#ccc" }} />
            {color}
          </div>
        )}
      </div>
      {images.length > 1 && (
        <div className="mt-3 flex gap-2 overflow-x-auto pb-1 snap-x min-w-0 w-full" data-testid="product-image-thumbnails">
          {/* Previously hard-capped at .slice(0, 5) with no arrows or scroll -
              any product with more than 5 photos silently hid the rest. */}
          {images.map((src, i) => (
            <button
              key={src + i}
              onClick={() => setManualIndex(i)}
              className={`w-[19%] min-w-[64px] flex-shrink-0 aspect-square overflow-hidden rounded-lg border-2 transition snap-start ${!showingColorPhoto && (manualIndex === i || (manualIndex === null && (pickedNew ? src === bundlePhoto : i === 0))) ? "border-[#7bc67e] ring-2 ring-[#7bc67e]/40" : "border-transparent hover:border-[#dcfce7]"}`}
              data-testid={`product-thumb-${i}`}
              aria-label={`View image ${i + 1}`}
            >
              <img src={src} alt="" className="w-full h-full object-contain bg-white" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---- Inline size-guide table preview (left column under description) ----
// Every column used by any row (charts differ: chest, waist, UK dress size, age...).
function sizeGuideCols(rows) {
  const cols = [];
  (rows || []).forEach((r) => Object.keys(r || {}).forEach((k) => { if (k !== "size" && !cols.includes(k)) cols.push(k); }));
  return cols;
}

function SizeGuidePanel({ rows, name, onOpenModal, embedded = false }) {
  const cols = sizeGuideCols(rows);
  const wrapperClass = embedded ? "" : "bg-white rounded-2xl border-2 border-[#dcfce7] p-4";
  return (
    <div className={wrapperClass} data-testid="pdp-size-guide-panel">
      {!embedded && (
        <div className="flex items-center justify-between mb-3">
          <div>
            <div className="text-[10px] font-nunito font-extrabold uppercase tracking-[0.3em] text-[#7bc67e]">Size guide</div>
            <div className="text-xs text-[#4b5563]">{name}</div>
          </div>
          <button onClick={onOpenModal} className="text-xs font-nunito font-extrabold text-[#7bc67e] hover:underline" data-testid="pdp-size-guide-expand">Expand →</button>
        </div>
      )}
      {embedded && (
        <div className="text-xs text-[#4b5563] mb-2">
          {name} ·{" "}
          <button onClick={onOpenModal} className="font-nunito font-extrabold text-[#7bc67e] hover:underline" data-testid="pdp-size-guide-expand-embedded">expand full guide →</button>
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead><tr className="border-b border-[#dcfce7]">
            <th className="text-left py-1.5 px-2 font-nunito font-extrabold">Size</th>
            {cols.map((c) => <th key={c} className="text-left py-1.5 px-2 font-nunito font-extrabold capitalize">{c}{c === "chest" || c === "length" ? " (cm)" : ""}</th>)}
          </tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className="border-b border-[#dcfce7]/40">
                <td className="py-1.5 px-2 font-nunito font-extrabold">{r.size}</td>
                {cols.map((c) => <td key={c} className="py-1.5 px-2 text-[#4b5563]">{r[c] ?? "-"}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ---- Size guide modal ----
function SizeGuideModal({ product, onClose }) {
  const rows = product.size_guide_table || [];
  const cols = sizeGuideCols(rows);
  return (
    <div className="fixed inset-0 bg-black/50 z-50 grid place-items-center p-4" onClick={onClose} data-testid="size-guide-modal">
      <div onClick={(e) => e.stopPropagation()} className="bg-white rounded-3xl max-w-2xl w-full max-h-[90vh] overflow-auto p-6 relative">
        <button onClick={onClose} data-testid="size-guide-close" className="absolute top-4 right-4 w-8 h-8 rounded-full bg-[#f0fdf4] hover:bg-[#dcfce7] grid place-items-center"><X size={14} /></button>
        <h2 className="font-nunito font-black text-3xl">Size guide</h2>
        <p className="text-xs text-[#4b5563] mt-1">{product.name}</p>
        {product.size_guide_image && (
          <img src={product.size_guide_image} alt="Size guide" className="mt-4 rounded-2xl border border-[#dcfce7] w-full" data-testid="size-guide-image" />
        )}
        {rows.length > 0 && (
          <div className="mt-4 overflow-x-auto" data-testid="size-guide-table">
            <table className="w-full text-sm">
              <thead><tr className="border-b border-[#dcfce7]">
                <th className="text-left py-2 px-3 font-nunito font-extrabold">Size</th>
                {cols.map((c) => <th key={c} className="text-left py-2 px-3 font-nunito font-extrabold capitalize">{c}{c === "chest" || c === "length" ? " (cm)" : ""}</th>)}
              </tr></thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} className="border-b border-[#dcfce7]/50">
                    <td className="py-2 px-3 font-nunito font-extrabold">{r.size}</td>
                    {cols.map((c) => <td key={c} className="py-2 px-3 text-[#4b5563]">{r[c] ?? "-"}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function Section({ title, right, children }) {
  return (
    <div className="bg-white rounded-3xl border-2 border-[#dcfce7] p-5">
      <div className="flex items-center justify-between mb-3 gap-2 flex-wrap">
        <h3 className="font-nunito font-extrabold text-[#1a1a1a]">{title}</h3>
        {right}
      </div>
      {children}
    </div>
  );
}

function ArtworkSlot({ placement, dataUrl, onPick, onRemove, testId, productColor, later }) {
  const ref = useRef(null);
  const [designing, setDesigning] = useState(false);
  const printArea = DEFAULT_PLACEMENT_AREAS[placement?.id] || DEFAULT_PLACEMENT_AREAS["full-front"];

  return (
    <div className={`rounded-xl border-2 p-3 transition-colors ${dataUrl ? "border-[#7bc67e] bg-[#f0fdf4]" : "border-dashed border-[#e5e7eb] bg-white"}`} data-testid={testId}>
      <div className="flex items-center justify-between mb-2">
        <span className="font-nunito font-extrabold text-sm">{placement?.label}</span>
        {dataUrl
          ? <span className="inline-flex items-center gap-1 text-xs font-nunito font-bold text-[#7bc67e]"><Check size={12} /> Uploaded</span>
          : later ? <span className="text-xs text-amber-600 font-nunito font-bold">Emailing later</span>
          : <span className="text-xs text-rose-500 font-nunito font-bold">Required</span>}
      </div>
      {dataUrl ? (
        <div className="flex items-center gap-2">
          {isPreviewableArt(dataUrl)
            ? <img src={dataUrl} alt="" className="w-16 h-16 object-contain bg-white rounded-lg border border-[#dcfce7] p-1" />
            : <span className="w-16 h-16 grid place-items-center bg-white rounded-lg border border-[#dcfce7] text-[10px] font-nunito font-extrabold text-center leading-tight">📄<br />{(String(dataUrl).match(/^data:application\/(pdf)/) ? "PDF" : "FILE")} attached</span>}
          <div className="flex flex-col gap-1.5">
            <button data-testid={`${testId}-replace`} onClick={() => ref.current?.click()} className="text-xs font-nunito font-extrabold bg-white border border-[#dcfce7] hover:border-[#7bc67e] rounded-full px-3 py-1.5 transition-colors">Replace</button>
            <button data-testid={`${testId}-remove`} onClick={onRemove} className="text-xs font-nunito font-extrabold text-rose-500 hover:bg-rose-50 rounded-full px-3 py-1.5 transition-colors inline-flex items-center gap-1"><Trash2 size={10} /> Remove</button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          <button data-testid={`${testId}-upload`} onClick={() => ref.current?.click()} className="bg-white hover:bg-[#f0fdf4] border border-dashed border-[#7bc67e] text-[#7bc67e] py-4 rounded-lg flex flex-col items-center gap-1 transition-colors">
            <Upload size={18} />
            <span className="text-xs font-nunito font-extrabold">Upload artwork</span>
          </button>
          <button data-testid={`${testId}-design`} onClick={() => setDesigning(true)} className="bg-white hover:bg-[#f0fdf4] border border-dashed border-[#7bc67e] text-[#7bc67e] py-4 rounded-lg flex flex-col items-center gap-1 transition-colors">
            <Wand2 size={18} />
            <span className="text-xs font-nunito font-extrabold">Design your print</span>
          </button>
        </div>
      )}
      <input ref={ref} type="file" accept={ARTWORK_ACCEPT} hidden onChange={(e) => { onPick(e.target.files?.[0]); e.target.value = ""; }} />

      {designing && (
        <PlacementDesignerModal
          placementLabel={placement?.label}
          printArea={printArea}
          backgroundColor={productColor || "#f0fdf4"}
          onClose={() => setDesigning(false)}
          onConfirm={(dataUrlResult) => { onPick(dataUrlResult, true); setDesigning(false); }}
        />
      )}
    </div>
  );
}


// ---- Customer Q&A section on PDP ----
function ProductQASection({ productId, qa, qaText, qaName, setQaText, setQaName, busy, onSubmit }) {
  const list = qa || [];
  return (
    <section className="mt-12 max-w-3xl mx-auto" data-testid="pdp-qa-section">
      <div className="flex items-baseline justify-between gap-3 mb-4">
        <h2 className="font-nunito font-black text-2xl sm:text-3xl">Questions &amp; answers</h2>
        <span className="text-xs text-[#4b5563]" data-testid="pdp-qa-count">{list.length} question{list.length === 1 ? "" : "s"}</span>
      </div>

      <div className="bg-[#f0fdf4] border-2 border-[#dcfce7] rounded-3xl p-5 mb-6" data-testid="pdp-qa-ask">
        <div className="text-xs uppercase tracking-[0.3em] text-[#7bc67e] font-nunito font-extrabold mb-2">Ask us anything</div>
        <textarea
          value={qaText}
          onChange={(e) => setQaText(e.target.value)}
          maxLength={500}
          placeholder="e.g. 'Can I have the front print in white on a navy hoodie?'"
          className="w-full bg-white border border-[#dcfce7] rounded-xl px-3 py-2 text-sm min-h-[80px] focus:outline-none focus:border-[#7bc67e] resize-none"
          data-testid="pdp-qa-question-input"
        />
        <div className="mt-2 flex flex-col sm:flex-row gap-2 sm:items-center">
          <input
            value={qaName}
            onChange={(e) => setQaName(e.target.value)}
            maxLength={60}
            placeholder="Your name (optional)"
            className="bg-white border border-[#dcfce7] rounded-xl px-3 py-2 text-sm flex-1 focus:outline-none focus:border-[#7bc67e]"
            data-testid="pdp-qa-name-input"
          />
          <button
            onClick={onSubmit}
            disabled={busy}
            className="bg-[#7bc67e] hover:bg-[#5eb062] disabled:opacity-60 text-[#1a1a1a] font-nunito font-extrabold text-sm px-5 py-2.5 rounded-full"
            data-testid="pdp-qa-submit"
          >
            {busy ? "Posting…" : "Post question"}
          </button>
        </div>
        <div className="text-[11px] text-[#4b5563] mt-2">Once we&rsquo;ve answered, your question and our reply are shown here for other shoppers.</div>
      </div>

      {list.length === 0 ? (
        <div className="text-sm text-[#4b5563] text-center py-6" data-testid="pdp-qa-empty">No questions yet - be the first to ask.</div>
      ) : (
        <div className="space-y-3" data-testid="pdp-qa-list">
          {list.map((q) => (
            <article
              key={q.id}
              className="bg-white border border-[#e5e7eb] rounded-2xl p-4"
              data-testid={`pdp-qa-item-${q.id}`}
            >
              <div className="flex items-start gap-2 mb-1">
                <span className="text-xs font-nunito font-extrabold bg-[#1a1a1a] text-white px-1.5 py-0.5 rounded">Q</span>
                <div className="flex-1">
                  <div className="text-sm font-nunito font-extrabold">{q.question}</div>
                  <div className="text-[11px] text-[#4b5563] mt-0.5">{q.asker_name || "Customer"} · {new Date(q.asked_at).toLocaleDateString("en-GB")}</div>
                </div>
              </div>
              {q.answer ? (
                <div className="flex items-start gap-2 mt-2 pl-2 border-l-2 border-[#7bc67e]" data-testid={`pdp-qa-answer-${q.id}`}>
                  <span className="text-xs font-nunito font-extrabold bg-[#7bc67e] text-[#1a1a1a] px-1.5 py-0.5 rounded mt-0.5">A</span>
                  <div className="flex-1">
                    <div className="text-sm text-[#1a1a1a]">{q.answer}</div>
                    <div className="text-[11px] text-[#4b5563] mt-0.5">Your Own Print · {new Date(q.answered_at).toLocaleDateString("en-GB")}</div>
                  </div>
                </div>
              ) : (
                <div className="text-[12px] text-[#4b5563] italic mt-2 pl-7" data-testid={`pdp-qa-pending-${q.id}`}>Awaiting reply from the team…</div>
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
