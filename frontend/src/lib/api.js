import axios from "axios";
import { trackBeginCheckout } from "./tracking";

const BACKEND_URL = process.env.REACT_APP_BACKEND_URL;
export const API = `${BACKEND_URL}/api`;

// Portfolio (and some other) images are served by the backend at a relative
// "/api/…" path. On the live site the frontend is on Vercel while the API is on
// Railway, so a bare "/api/…" src resolves to Vercel and 404s. This prefixes any
// relative /api path with the real backend origin; absolute URLs pass through.
export function mediaUrl(u) {
  if (!u) return u;
  if (/^(https?:|data:|blob:)/i.test(u)) return u;      // already absolute
  if (u.startsWith("/api/")) return `${BACKEND_URL}${u}`;
  return u;
}

export const api = axios.create({ baseURL: API });

// ----- Admin auth (token in localStorage) -----
export const ADMIN_TOKEN_KEY = "yop_admin_token";

export function getAdminToken() {
  try { return localStorage.getItem(ADMIN_TOKEN_KEY) || ""; } catch { return ""; }
}
export function setAdminToken(token) {
  try { token ? localStorage.setItem(ADMIN_TOKEN_KEY, token) : localStorage.removeItem(ADMIN_TOKEN_KEY); } catch {}
}
export function clearAdminToken() { setAdminToken(""); }

try {
  const fbclid = new URLSearchParams(window.location.search).get("fbclid");
  if (fbclid) { sessionStorage.setItem("yop_fbclid", fbclid); sessionStorage.setItem("yop_fbclid_at", String(Date.now())); }
} catch { /* storage blocked */ }

api.interceptors.request.use((config) => {
  const token = getAdminToken();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  // Signed-in customer: lets the server apply their regular-customer discount
  // to basket prices and checkout (separate header so it never clashes with admin).
  try {
    const ct = localStorage.getItem("yop_customer_token");
    if (ct) config.headers["X-Customer-Token"] = ct;
  } catch { /* storage blocked */ }
  // Cookie choice + Meta's browser ids, so a paid order can also be sent to Meta
  // from the server (Conversions API) - only for visitors who pressed "Accept all".
  try {
    if (localStorage.getItem("yop_cookie_consent") === "all") {
      config.headers["X-Consent"] = "all";
      const ck = (n) => (document.cookie.match(new RegExp(`(?:^|; )${n}=([^;]*)`)) || [])[1];
      const fbp = ck("_fbp"); if (fbp) config.headers["X-Fbp"] = fbp;
      let fbc = ck("_fbc");
      if (!fbc) { const id = sessionStorage.getItem("yop_fbclid"); if (id) fbc = `fb.1.${sessionStorage.getItem("yop_fbclid_at") || Date.now()}.${id}`; }
      if (fbc) config.headers["X-Fbc"] = fbc;
      config.headers["X-Page-Url"] = window.location.href.slice(0, 500);
    }
  } catch { /* storage blocked */ }
  return config;
});

export async function adminLogin(email, password) {
  const { data } = await api.post("/auth/login", { email, password });
  if (data?.token) setAdminToken(data.token);
  return data;
}
export async function adminLogout() {
  clearAdminToken();
  try { await api.post("/auth/logout"); } catch {}
}
export async function fetchAdminMe() {
  const { data } = await api.get("/auth/me");
  return data;
}

export async function fetchWorkwearCollection(params = {}) {
  const { data } = await api.get("/collections/workwear", { params });
  return data;
}

export async function fetchBestSellers(limit = 12) {
  const { data } = await api.get("/products/best-sellers", { params: { limit } });
  return data;
}

export async function searchProducts(q, limit = 25, offset = 0) {
  const { data } = await api.get("/search", { params: { q, limit, offset } });
  return data;
}

export async function fetchProducts(category, limit = 500, offset = 0, genderFit, industries) {
  const { data } = await api.get("/products", { params: { ...(category ? { category } : {}), ...(industries ? { industries } : {}), ...(genderFit ? { gender_fit: genderFit } : {}), limit, offset } });
  return data; // {items, total, offset, returned}
}

export async function submitContact(payload) {
  const { data } = await api.post("/contact", payload);
  return data;
}

export async function selectTheme(theme_id, note = "") {
  const { data } = await api.post("/theme-selection", { theme_id, note });
  return data;
}

export function getDeliveryRegion() {
  try { return localStorage.getItem("yop_delivery_region") || "uk"; } catch { return "uk"; }
}
export async function createCheckout(payload) {
  // "Delivering to" (DeliveryRegionPicker / basket) decides Stripe's delivery prices + countries
  const { data } = await api.post("/checkout/session", { delivery_region: getDeliveryRegion(), ...payload });
  trackBeginCheckout(0, "single");
  return data;
}

export async function fetchCheckoutStatus(session_id) {
  const { data } = await api.get(`/checkout/status/${session_id}`);
  return data;
}

export async function fetchProductReviews(product_id) {
  const { data } = await api.get(`/reviews/product/${product_id}`);
  return data;
}

export async function fetchReviewsAggregate() {
  const { data } = await api.get("/reviews/aggregate");
  return data;
}

export async function fetchRecentReviews(limit = 12) {
  const { data } = await api.get("/reviews/recent", { params: { limit } });
  return data;
}

export async function submitReview(payload) {
  const { data } = await api.post("/reviews", payload);
  return data;
}

export async function importJudgeMe(payload) {
  const { data } = await api.post("/reviews/import-judgeme", payload);
  return data;
}

// ---- Admin: view / edit / delete reviews ----
export async function adminFetchReviews(params = {}) {
  const { data } = await api.get("/admin/reviews", { params });
  return data;
}

export async function adminFetchReviewStats() {
  const { data } = await api.get("/admin/reviews/stats");
  return data;
}

export async function adminUpdateReview(id, payload) {
  const { data } = await api.patch(`/admin/reviews/${id}`, payload);
  return data;
}

export async function adminDeleteReview(id) {
  const { data } = await api.delete(`/admin/reviews/${id}`);
  return data;
}

export async function adminBulkDeleteReviews(ids) {
  const { data } = await api.post("/admin/reviews/bulk-delete", { ids });
  return data;
}

export async function adminBulkApproveReviews(ids, approved = true) {
  const { data } = await api.post("/admin/reviews/bulk-approve", { ids, approved });
  return data;
}

export async function fetchStoreReviews(limit = 50) {
  const { data } = await api.get("/reviews/store", { params: { limit } });
  return data;
}

export async function adminDeleteReviewImport(source) {
  const { data } = await api.post("/admin/reviews/delete-import", null, { params: { source } });
  return data;
}

export async function fetchPlacements() {
  const { data } = await api.get("/placements");
  return data;
}

export async function submitQuoteRequest(payload) {
  const { data } = await api.post("/quote-request", payload);
  return data;
}

export async function fetchFightNightAddons() {
  const { data } = await api.get("/fight-night/addons");
  return data;
}
export async function fetchFightNightTiers() {
  const { data } = await api.get("/bulk-tiers/fight-night");
  return data;
}
export async function fetchLeaversTiers() {
  const { data } = await api.get("/bulk-tiers/leavers");
  return data;
}
export async function fetchLeaversProducts() {
  const { data } = await api.get("/leavers/products");
  return data;
}
export async function createGroupOrder(payload) {
  const { data } = await api.post("/group-orders", payload);
  return data;
}
export async function fetchGroupOrder(token) {
  const { data } = await api.get(`/group-orders/${token}`);
  return data;
}
export async function joinGroupOrder(token, payload) {
  const { data } = await api.post(`/group-orders/${token}/join`, payload);
  return data;
}
export async function fetchGroupOrderManage(token, manage_token) {
  const { data } = await api.get(`/group-orders/${token}/manage/${manage_token}`);
  return data;
}
export async function removeGroupMember(token, manage_token, member_id) {
  const { data } = await api.delete(`/group-orders/${token}/manage/${manage_token}/members/${member_id}`);
  return data;
}
export async function closeGroupOrder(token, manage_token) {
  const { data } = await api.post(`/group-orders/${token}/manage/${manage_token}/close`);
  return data;
}

// ----- Product meta + generic bulk pricing -----
export async function fetchProductBulkTiers(product_id) {
  const { data } = await api.get(`/bulk-tiers/product/${product_id}`);
  return data;
}
export async function fetchBulkDefaults() {
  const { data } = await api.get("/bulk-tiers/defaults");
  return data;
}
export async function updateBulkDefaults(payload) {
  const { data } = await api.patch("/admin/bulk-tiers/defaults", payload);
  return data;
}
export async function fetchAllProductsAdmin(offset = 0, limit = 25, q = "", category = "", source = "", locked = "", visibility = "", designer = "", lite = false, supplier_status = "") {
  const { data } = await api.get("/admin/products", { params: { offset, limit, q, category, source, locked, visibility, designer, lite: lite || undefined, supplier_status: supplier_status || undefined } });
  return data;
}

// Proof maker: product + colours, and the garment photo as a Blob (fetched via
// the backend so the proof canvas can be exported - see routers/proof_maker.py).
export async function fetchProofProduct(pid) {
  const { data } = await api.get(`/admin/proof/product/${encodeURIComponent(pid)}`);
  return data;
}
export async function fetchProofPhoto(pid, colour = "", side = "front") {
  const { data } = await api.get(`/admin/proof/photo/${encodeURIComponent(pid)}`, { params: { colour, side }, responseType: "blob" });
  return data;
}

// Print prices per position (Admin > Configurator prices)
export async function adminGetProfitFloor() {
  const { data } = await api.get("/admin/profit-floor");
  return data;
}
export async function adminSetProfitFloor(changes) {
  // partial save: only the fields that changed ({pct}, {print_cost} or both)
  const { data } = await api.put("/admin/profit-floor", changes);
  return data;
}
export async function adminGetPrintPrices() {
  const { data } = await api.get("/admin/print-prices");
  return data;
}
export async function adminSetPrintPrices(prices) {
  const { data } = await api.put("/admin/print-prices", { prices });
  return data;
}

// Bundle builder (routers/bundles.py)
export async function fetchMyBundles() {
  const { data } = await api.get("/admin/bundles/list");
  return data;
}
export async function fetchBundleTemplates() {
  const { data } = await api.get("/admin/bundles/templates");
  return data;
}
export async function createTemplateBundles(names = null, cutout = "auto") {
  const { data } = await api.post("/admin/bundles/create-templates", { names, cutout }, { timeout: 600000 });
  return data;
}
export async function previewBundlePrice(items) {
  const { data } = await api.post("/admin/bundles/preview-price", { items });
  return data;
}
export async function createCustomBundle(payload) {
  const { data } = await api.post("/admin/bundles/create", payload, { timeout: 300000 });
  return data;
}
export async function rebuildBundleImage(id, cutout = "auto") {
  const { data } = await api.post(`/admin/bundles/${encodeURIComponent(id)}/rebuild-image`, null, { params: { cutout }, timeout: 300000 });
  return data;
}

// Switch a product in/out of the Design Your Own tool.
export async function setDesignerEnabled(pid, enabled) {
  const { data } = await api.post(`/admin/products/${encodeURIComponent(pid)}/designer`, { enabled });
  return data;
}

// Make an independent copy of a product (starts hidden). Returns {id, name}.
export async function duplicateProduct(pid, name) {
  const { data } = await api.post(`/admin/products/${encodeURIComponent(pid)}/duplicate`, { name });
  return data;
}

// Clearance check (routers/supplier_status.py)
export async function clearanceStatus() { return (await api.get("/admin/clearance/status")).data; }
export async function clearanceScan() { return (await api.post("/admin/clearance/scan", null, { timeout: 300000 })).data; }
export async function clearanceScanFile(file, onProgress) {
  const fd = new FormData();
  fd.append("file", file);
  const { data } = await api.post("/admin/clearance/scan-file", fd, {
    headers: { "Content-Type": "multipart/form-data" }, timeout: 900000,
    onUploadProgress: (e) => onProgress && e.total && onProgress(Math.round((e.loaded / e.total) * 100)),
  });
  return data;
}
export async function clearanceHideEnding() { return (await api.post("/admin/clearance/hide-ending")).data; }
export async function clearanceRemoveEndingColours() { return (await api.post("/admin/clearance/remove-ending-colours")).data; }

// Hide or unhide products on the live site. Products are never deleted.
export async function setProductsVisibility(productIds, hidden) {
  const { data } = await api.post("/admin/products/visibility", { product_ids: productIds, hidden });
  return data;
}

export async function unlockProducts(payload) {
  // payload: { product_ids: [...] } or { all_locked: true }
  const { data } = await api.post("/admin/products/unlock", payload);
  return data;
}

export async function fetchLockedCount() {
  const { data } = await api.get("/admin/products/locked-count");
  return data;
}

// ----- Smart Re-classify (AI product classification) -----
export async function aiClassifyStatus() {
  const { data } = await api.get("/admin/ai-classify/status");
  return data;
}
export async function aiClassifyPreview(payload) {
  const { data } = await api.post("/admin/ai-classify/preview", payload);
  return data;
}
export async function aiClassifyProposals(params = {}) {
  const { data } = await api.get("/admin/ai-classify/proposals", { params });
  return data;
}
export async function aiClassifyApply(payload = {}) {
  const { data } = await api.post("/admin/ai-classify/apply", payload);
  return data;
}
export async function aiClassifyClear() {
  const { data } = await api.post("/admin/ai-classify/clear", {});
  return data;
}

// ----- Find My Kit (AI concierge) -----
export async function findMyKit(payload) {
  const { data } = await api.post("/find-my-kit", payload);
  return data;
}

// ----- The Design Shop (ready-made printed designs) -----
export async function fetchDesignCategories() {
  const { data } = await api.get("/design-shop/categories");
  return data;
}
export async function fetchDesignProducts({ category = "", garment = "", sort = "newest", limit = 60, offset = 0 } = {}) {
  const { data } = await api.get("/design-shop/products", { params: { category, garment, sort, limit, offset } });
  return data;
}

// ----- Design Shop admin (upload tool) -----
export async function uploadDesignImage(file) {
  const form = new FormData();
  form.append("file", file);
  const { data } = await api.post("/admin/upload-image?folder=design-shop", form, { headers: { "Content-Type": "multipart/form-data" } });
  return data; // { url }
}
export async function createDesign(payload) {
  const { data } = await api.post("/admin/design-shop/create", payload);
  return data;
}
export async function listDesigns(offset = 0, limit = 60) {
  const { data } = await api.get("/admin/design-shop/list", { params: { offset, limit } });
  return data;
}
export async function ralawisePreview(file) {
  const form = new FormData();
  form.append("file", file);
  const { data } = await api.post("/admin/ralawise/preview", form, { headers: { "Content-Type": "multipart/form-data" }, timeout: 120000 });
  return data;
}
export async function ralawiseImport(file, mirrorImages = true) {
  const form = new FormData();
  form.append("file", file);
  form.append("mirror_images", mirrorImages ? "true" : "false");
  // Returns quickly with a job_id; poll ralawiseStatus for progress.
  const { data } = await api.post("/admin/ralawise/import", form, { headers: { "Content-Type": "multipart/form-data" }, timeout: 180000 });
  return data;
}
export async function ralawiseStatus(jobId) {
  const { data } = await api.get("/admin/ralawise/status", { params: { job_id: jobId } });
  return data;
}

export async function deleteDesign(product_id) {
  const { data } = await api.post("/admin/design-shop/delete", { product_id });
  return data;
}

// ----- Image Health (broken image scan) -----
export async function imageHealthScan(payload = {}) {
  const { data } = await api.post("/admin/image-health/scan", payload);
  return data;
}
export async function imageHealthHide(product_ids) {
  const { data } = await api.post("/admin/image-health/hide", { product_ids });
  return data;
}
export async function imageHealthUnhide(product_ids) {
  const { data } = await api.post("/admin/image-health/unhide", { product_ids });
  return data;
}
export async function updateProductMeta(product_id, payload) {
  const { data } = await api.patch(`/admin/products/${product_id}/meta`, payload);
  return data;
}
export async function fetchTeamKitAddons() {
  const { data } = await api.get("/team-kits/addons");
  return data;
}
// Team kits built from real garments: parts + their colours (with photos), price table, defaults.
// Kit bag add-on (barrel bag / holdalls / boot bag) for the Sports Outfit + Full Squad builders.
export async function fetchClubBags() {
  const { data } = await api.get("/club-bags");
  return data;
}
// Dance studio kit builder: sets -> garment options (women's + kids), colours, size prices, print prices.
export async function fetchDanceKitConfig() {
  const { data } = await api.get("/dance-kit/config");
  return data;
}
export async function fetchKitDetails(product_id) {
  const { data } = await api.get(`/team-kits/kit/${product_id}`);
  return data;
}
export async function fetchTeamKitBrands(product_id) {
  const { data } = await api.get("/team-kit-brands", { params: product_id ? { product_id } : {} });
  return data;
}
// Admin list - includes switched-off variants so they can be switched back on.
export async function fetchTeamKitBrandsAdmin(product_id) {
  const { data } = await api.get("/admin/team-kit-brands", { params: product_id ? { product_id } : {} });
  return data;
}
export async function createTeamKitBrand(payload) {
  const { data } = await api.post("/team-kit-brands", payload);
  return data;
}
export async function updateTeamKitBrand(id, payload) {
  const { data } = await api.put(`/team-kit-brands/${id}`, payload);
  return data;
}
export async function deleteTeamKitBrand(id) {
  const { data } = await api.delete(`/team-kit-brands/${id}`);
  return data;
}

// ----- Designer (Design Your Own) -----
export async function fetchDesignerProducts() {
  const { data } = await api.get("/designer/products");
  return data;
}
export async function fetchAdminDesignerProducts(offset = 0, limit = 25, q = "") {
  const { data } = await api.get("/admin/designer-products", { params: { offset, limit, q } });
  return data;
}
export async function updateDesignerSettings(product_id, payload) {
  const { data } = await api.patch(`/admin/designer-products/${product_id}`, payload);
  return data;
}
export async function saveDesignerArtwork(payload) {
  const { data } = await api.post("/designer/artwork", payload);
  return data;
}

// ----- Allowed placements (public) -----
export async function fetchAllowedPlacements(product_id) {
  const { data } = await api.get(`/products/${product_id}/allowed-placements`);
  return data; // { allowed_placements: [...] }
}

// ----- Kit Your Workforce -----
export async function fetchWorkforceProducts() {
  const { data } = await api.get("/workforce/products");
  return data;
}
export async function fetchWorkforceTiers() {
  const { data } = await api.get("/workforce/tiers");
  return data;
}
export async function workforceCheckout(payload) {
  const { data } = await api.post("/workforce/checkout", payload);
  trackBeginCheckout(0, "workforce");
  return data;
}
export async function workforceQuote(payload) {
  const { data } = await api.post("/workforce/quote", payload);
  return data;
}
export async function updateWorkforceTiers(payload) {
  const { data } = await api.patch("/admin/workforce-tiers", payload);
  return data;
}

// ----- Your Own Print Specials -----
export async function fetchSpecialsProducts() {
  const { data } = await api.get("/specials/products");
  return data;
}

// ----- Industries -----
export async function fetchIndustries() {
  const { data } = await api.get("/industries");
  return data;
}
export async function fetchIndustry(slug, opts = {}) {
  const { data } = await api.get(`/industries/${slug}`, { params: opts });
  return data;
}

// ----- Shop by garment type -----
export async function fetchShopTypes() {
  const { data } = await api.get("/shop/types");
  return data;
}
export async function fetchBrands() {
  const { data } = await api.get("/brands");
  return data;
}

export async function fetchBrand(slug, opts = {}) {
  const { data } = await api.get(`/brands/${slug}`, { params: opts });
  return data;
}

export async function fetchShopByType(slug, opts = {}) {
  const { data } = await api.get(`/shop/type/${slug}`, { params: opts });
  return data;
}

// ----- Collection SEO (admin editable) -----
export async function fetchCollectionSeo(slug) {
  const { data } = await api.get(`/admin/collection-seo/${slug}`);
  return data;
}
export async function adminUpdateCollectionSeo(slug, payload) {
  const { data } = await api.patch(`/admin/collection-seo/${slug}`, payload);
  return data;
}

export const GENDER_FIT_VALUES = ["mens", "womens", "unisex", "kids"];
export const INDUSTRY_SLUGS = ["healthcare", "construction-trades", "retail", "security", "corporate", "sports-fitness", "industrial", "beauty-wellness", "cleaning", "hospitality-catering", "education-schools"];

// ----- Leavers' templates + checkout + bespoke -----
export async function fetchLeaversTemplates() {
  const { data } = await api.get("/leavers/templates");
  return data;
}
export async function leaversCheckout(payload) {
  const { data } = await api.post("/leavers/checkout", payload);
  trackBeginCheckout(0, "leavers");
  return data;
}
export async function leaversBespoke(payload) {
  const { data } = await api.post("/leavers/bespoke", payload);
  return data;
}
export async function adminListLeaversTemplates() {
  const { data } = await api.get("/admin/leavers/templates");
  return data;
}
export async function adminCreateLeaversTemplate(payload) {
  const { data } = await api.post("/admin/leavers/templates", payload);
  return data;
}
export async function adminUpdateLeaversTemplate(id, payload) {
  const { data } = await api.put(`/admin/leavers/templates/${id}`, payload);
  return data;
}
export async function adminDeleteLeaversTemplate(id) {
  const { data } = await api.delete(`/admin/leavers/templates/${id}`);
  return data;
}

// ----- Also bought with (cross-sells) -----
export async function fetchAlsoBought(product_id, limit = 4) {
  const { data } = await api.get(`/products/${product_id}/also-bought`, { params: { limit } });
  return data;
}

// ----- Match with (curator-picked complementary items) -----
export async function fetchMatchWith(product_id, limit = 4) {
  const { data } = await api.get(`/products/${product_id}/match-with`, { params: { limit } });
  return data;
}

// ----- Customer Q&A -----
export async function fetchProductQA(product_id) {
  const { data } = await api.get(`/qa/${product_id}`);
  return data;
}
export async function postProductQuestion(payload) {
  const { data } = await api.post(`/qa`, payload);
  return data;
}
export async function fetchAllAdminQA() {
  const { data } = await api.get(`/admin/qa`);
  return data;
}
export async function answerProductQuestion(qa_id, answer) {
  const { data } = await api.post(`/admin/qa/${qa_id}/answer`, { answer });
  return data;
}
export async function publishProductQuestion(qa_id, approved = true) {
  const { data } = await api.post(`/admin/qa/${qa_id}/publish`, null, { params: { approved } });
  return data;
}

export async function deleteProductQuestion(qa_id) {
  const { data } = await api.delete(`/admin/qa/${qa_id}`);
  return data;
}

export const PLACEMENT_LABELS = {
  "left-breast": "Left breast",
  "right-breast": "Right breast",
  "full-front": "Full front",
  "back-print": "Back print",
  "left-sleeve": "Left sleeve",
  "right-sleeve": "Right sleeve",
  "neck-label": "Neck label",
  "left-pocket": "Below left pocket",
  "right-pocket": "Below right pocket",
};
export const ALL_PLACEMENTS = ["left-breast", "right-breast", "full-front", "back-print", "left-sleeve", "right-sleeve", "neck-label", "left-pocket", "right-pocket"];

// ----- Sports & Fitness Teams landings -----
export async function fetchSportsTeams() {
  const { data } = await api.get("/sports-teams");
  return data;
}
export async function fetchSportsTeam(slug, opts = {}) {
  // Forwards the whole options object. An earlier version listed limit and
  // offset explicitly, which silently dropped every filter the sidebar sent -
  // the request succeeded and returned the unfiltered lineup, so it looked like
  // the filters simply didn't work rather than like an error.
  const { data } = await api.get(`/sports-teams/${slug}`, {
    params: { limit: 12, offset: 0, ...opts },
  });
  return data;
}

// ----- Portfolio -----
export async function fetchPortfolio(params = {}) {
  const { data } = await api.get("/portfolio", { params });
  return data;
}

/**
 * Every visible portfolio photo, following pagination to the end.
 *
 * The gallery filters by category in the browser, so it needs the whole set -
 * a server-side page would leave the category chips showing counts for
 * whatever happened to load. The endpoint caps a single response at 500, so
 * this walks the pages, bounded so a runaway total can't spin forever.
 */
export async function fetchAllPortfolio(params = {}) {
  const PAGE = 500;
  const MAX_REQUESTS = 6;
  const first = await fetchPortfolio({ ...params, limit: PAGE, offset: 0 });
  const items = [...(first.items || [])];
  const total = first.total ?? items.length;
  let requests = 1;
  while (items.length < total && requests < MAX_REQUESTS) {
    const next = await fetchPortfolio({ ...params, limit: PAGE, offset: items.length });
    const batch = next.items || [];
    if (batch.length === 0) break;  // nothing more coming - don't loop on an empty page
    items.push(...batch);
    requests += 1;
  }
  return { ...first, items, total };
}
export async function fetchPortfolioCategories() {
  const { data } = await api.get("/portfolio/categories");
  return data;
}
export async function adminListPortfolio() {
  const { data } = await api.get("/admin/portfolio");
  return data;
}
export async function adminCreatePortfolio(payload) {
  const { data } = await api.post("/admin/portfolio", payload);
  return data;
}
export async function adminUpdatePortfolio(id, payload) {
  const { data } = await api.patch(`/admin/portfolio/${id}`, payload);
  return data;
}
export async function adminDeletePortfolio(id) {
  const { data } = await api.delete(`/admin/portfolio/${id}`);
  return data;
}

// ----- Navigation -----
export async function fetchNavigation() {
  const { data } = await api.get("/navigation");
  return data;
}
export async function adminUpdateNavigation(config) {
  const { data } = await api.patch("/admin/navigation", { config });
  return data;
}
export async function adminNavigationMissingDefaults() {
  const { data } = await api.get("/admin/navigation/missing-defaults");
  return data;
}

export async function adminNavigationAddMissingDefaults() {
  const { data } = await api.post("/admin/navigation/add-missing-defaults");
  return data;
}

export async function adminResetNavigation() {
  const { data } = await api.post("/admin/navigation/reset");
  return data;
}

// ----- Integration keys -----
export async function adminListIntegrations() {
  const { data } = await api.get("/admin/integrations");
  return data;
}
export async function adminUpdateIntegrations(values) {
  const { data } = await api.patch("/admin/integrations", { values });
  return data;
}
export async function fetchSiteWhatsApp() {
  const { data } = await api.get("/site/whatsapp");
  return data;
}

// ----- Bundle variants -----
export async function fetchBundleVariants(bundleId) {
  const { data } = await api.get(`/bundles/${bundleId}/variants`);
  return data;
}
export async function adminListBundleVariants(bundleId) {
  const { data } = await api.get("/admin/bundle-variants", { params: bundleId ? { bundle_id: bundleId } : {} });
  return data;
}
export async function adminCreateBundleVariant(payload) {
  const { data } = await api.post("/admin/bundle-variants", payload);
  return data;
}
export async function adminUpdateBundleVariant(id, payload) {
  const { data } = await api.patch(`/admin/bundle-variants/${id}`, payload);
  return data;
}
export async function adminDeleteBundleVariant(id) {
  const { data } = await api.delete(`/admin/bundle-variants/${id}`);
  return data;
}

// ----- Full Squad Configurator -----
export async function fetchFullSquadConfig() {
  const { data } = await api.get("/full-squad/config");
  return data;
}
export async function adminUpdateFullSquadAddons(values) {
  const { data } = await api.patch("/admin/full-squad/addons", { values });
  return data;
}

// ----- Sports Outfit Configurator (Gyms / PTs / Boxing / Thai / Kick) -----
export async function fetchSportsOutfitConfig() {
  const { data } = await api.get("/sports-outfit/config");
  return data;
}
export async function adminUpdateSportsOutfitAddons(values) {
  const { data } = await api.patch("/admin/sports-outfit/addons", { values });
  return data;
}

// ----- Artwork upload (Sports Outfit + Full Squad design attachments) -----
export async function uploadArtwork({ dataUrl, filename, purpose }) {
  const { data } = await api.post("/uploads/artwork", {
    image_data_url: dataUrl,
    filename: filename || "",
    purpose: purpose || "artwork",
  });
  // data => { id, url, filename, size_bytes }
  const backendBase = process.env.REACT_APP_BACKEND_URL || "";
  return { ...data, absolute_url: `${backendBase}${data.url}` };
}
// Customer print files -> stored on the server, returned as {art_<key>: url}
// to put in the order line's design_meta, so the order carries the actual
// logos (previously only the position names reached the order).
// Print files customers can send: images plus the vector/PDF files logos usually come as.
export const ARTWORK_ACCEPT = "image/*,application/pdf,.pdf,.ai,.eps,.svg";
const _ART_MIME = { pdf: "application/pdf", ai: "application/postscript", eps: "application/postscript", svg: "image/svg+xml" };

/** Read a chosen print file as a data URL (fixes the type browsers leave blank for .ai / .eps). */
export function readArtworkFile(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      let url = String(r.result || "");
      const ext = (file.name.split(".").pop() || "").toLowerCase();
      if (_ART_MIME[ext] && !/^data:(image|application\/pdf|application\/postscript)/.test(url)) url = url.replace(/^data:[^;,]*/, `data:${_ART_MIME[ext]}`);
      resolve(url);
    };
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

/** True when a data URL / link can be shown as an <img> (PDF / AI / EPS can't - show a "file attached" tile). */
export function isPreviewableArt(src) {
  const s = String(src || "");
  return s.startsWith("data:image/") || /\.(png|jpe?g|webp|gif|svg)(\?|$)/i.test(s);
}

export async function uploadOrderArtwork(files, purpose = "order") {
  const out = {};
  for (const [key, dataUrl] of Object.entries(files || {})) {
    if (!dataUrl || !String(dataUrl).startsWith("data:")) continue;
    const mime = String(dataUrl).slice(5).split(/[;,]/)[0];
    const ext = { "application/pdf": "pdf", "application/postscript": "eps", "image/svg+xml": "svg", "image/jpeg": "jpg" }[mime] || "png";
    const r = await uploadArtwork({ dataUrl, filename: `${key}.${ext}`, purpose });
    out[`art_${key}`] = r.url;
  }
  return out;
}
export async function fetchSockSizes() {
  const { data } = await api.get("/sock-sizes");
  return data;
}
export async function adminUpdateSockSizes(values) {
  const { data } = await api.patch("/admin/sock-sizes", { values });
  return data;
}

// ----- Product bulk import (PenCarrie / manual one-off) -----
export async function bulkUpdateImported(payload) {
  const { data } = await api.post("/admin/products/bulk-update-imported", payload);
  return data;
}

export async function uploadAdminMedia(file, folder = "page-media") {
  const fd = new FormData();
  fd.append("file", file);
  const { data } = await api.post(`/admin/upload-media?folder=${encodeURIComponent(folder)}`, fd, {
    headers: { "Content-Type": "multipart/form-data" },
  });
  return data; // { url, kind, content_type, bytes }
}

export async function uploadAdminImage(file, folder = "admin-uploads") {
  const formData = new FormData();
  formData.append("file", file);
  const { data } = await api.post("/admin/upload-image", formData, {
    params: { folder },
    headers: { "Content-Type": "multipart/form-data" },
  });
  return data; // {url}
}

export async function fetchImportedProducts(offset = 0, limit = 25, q = "") {
  const { data } = await api.get("/admin/products/imported", { params: { offset, limit, q } });
  return data;
}
export async function bulkImportProducts(payload) {
  const { data } = await api.post("/admin/products/bulk-import", payload);
  return data;
}
export async function patchImportedProduct(id, patch) {
  const { data } = await api.patch(`/admin/products/imported/${id}`, patch);
  return data;
}
export async function deleteImportedProduct(id) {
  const { data } = await api.delete(`/admin/products/imported/${id}`);
  return data;
}

// ----- Product overrides (edit hardcoded catalogue products) -----
export async function patchProductOverride(pid, patch) {
  const { data } = await api.patch(`/admin/products/${pid}/override`, patch);
  return data;
}
export async function clearProductOverride(pid) {
  const { data } = await api.delete(`/admin/products/${pid}/override`);
  return data;
}
export async function fetchProductOverride(pid) {
  const { data } = await api.get(`/admin/products/${pid}/override`);
  return data;
}
export async function suggestCrossSell(pid, limit = 6) {
  const { data } = await api.get(`/admin/products/${pid}/suggest-cross-sell`, { params: { limit } });
  return data;
}

// ----- Page copy CMS -----
export async function fetchPageCopy(slug) {
  try { const { data } = await api.get(`/page-copy/${slug}`); return data || {}; }
  catch { return {}; }
}
export async function adminUpdatePageCopy(slug, patch) {
  const { data } = await api.patch(`/admin/page-copy/${slug}`, patch);
  return data;
}
export async function adminDeletePageCopy(slug) {
  const { data } = await api.delete(`/admin/page-copy/${slug}`);
  return data;
}
export async function adminListPageCopySlugs() {
  const { data } = await api.get("/admin/page-copy-slugs");
  return data;
}

// ----- Designer AI helpers (require a logged-in customer - see CUSTOMER_TOKEN_KEY) -----
export const CUSTOMER_TOKEN_KEY = "yop_customer_token";
export function getCustomerToken() {
  try { return localStorage.getItem(CUSTOMER_TOKEN_KEY) || ""; } catch { return ""; }
}
export async function designerRemoveBg(imageBase64) {
  const { data } = await api.post("/designer/remove-bg", { image_base64: imageBase64 }, { headers: { Authorization: `Bearer ${getCustomerToken()}` } });
  return data;
}
export async function designerAiEffect(imageBase64, effect) {
  const { data } = await api.post("/designer/ai-effect", { image_base64: imageBase64, effect }, { headers: { Authorization: `Bearer ${getCustomerToken()}` } });
  return data;
}
export async function designerAiUsage() {
  const { data } = await api.get("/designer/ai-usage", { headers: { Authorization: `Bearer ${getCustomerToken()}` } });
  return data;
}
export async function adminSendTestEmail(to) {
  const { data } = await api.post("/admin/test-email", { to });
  return data;
}

// ----- Multi-product cart -----
export async function priceCart(items) {
  const { data } = await api.post("/cart/price", { items, origin_url: window.location.origin });
  return data;
}
export async function createCartCheckout(items, customer_email, delivery_region = "uk") {
  const { data } = await api.post("/checkout/cart-session", { items, origin_url: window.location.origin, customer_email: customer_email || null, delivery_region });
  trackBeginCheckout(0, "basket");
  return data;
}

// ----- Customer auth -----
export async function customerRegister({ email, password, name }) {
  const { data } = await api.post("/customer/register", { email, password, name });
  return data;
}
export async function customerLogin({ email, password }) {
  const { data } = await api.post("/customer/login", { email, password });
  return data;
}
export async function customerLogout() {
  const { data } = await api.post("/customer/logout", {});
  return data;
}
export async function customerMe(token) {
  const { data } = await api.get("/customer/me", token ? { headers: { Authorization: `Bearer ${token}` } } : {});
  return data;
}
export async function customerForgotPassword(email) {
  const { data } = await api.post("/customer/forgot-password", { email });
  return data;
}
export async function customerResetPassword({ token, new_password }) {
  const { data } = await api.post("/customer/reset-password", { token, new_password });
  return data;
}
// Customer cart / orders / addresses / designs
export async function customerGetCart(token) {
  const { data } = await api.get("/customer/cart", { headers: { Authorization: `Bearer ${token}` } });
  return data;
}
export async function customerPutCart(token, items) {
  const { data } = await api.put("/customer/cart", { items }, { headers: { Authorization: `Bearer ${token}` } });
  return data;
}
export async function customerMergeCart(token, items) {
  const { data } = await api.post("/customer/cart/merge", { items }, { headers: { Authorization: `Bearer ${token}` } });
  return data;
}
export async function customerOrders(token) {
  const { data } = await api.get("/customer/orders", { headers: { Authorization: `Bearer ${token}` } });
  return data;
}
export async function customerAddresses(token) {
  const { data } = await api.get("/customer/addresses", { headers: { Authorization: `Bearer ${token}` } });
  return data;
}
export async function customerAddAddress(token, address) {
  const { data } = await api.post("/customer/addresses", address, { headers: { Authorization: `Bearer ${token}` } });
  return data;
}
export async function customerDeleteAddress(token, id) {
  const { data } = await api.delete(`/customer/addresses/${id}`, { headers: { Authorization: `Bearer ${token}` } });
  return data;
}
export async function customerSaveBusiness(token, profile) {
  const { data } = await api.put("/customer/business", profile, { headers: { Authorization: `Bearer ${token}` } });
  return data;
}

export async function customerDesigns(token) {
  const { data } = await api.get("/customer/designs", { headers: { Authorization: `Bearer ${token}` } });
  return data;
}
export async function customerSaveDesign(token, design) {
  const { data } = await api.post("/customer/designs", design, { headers: { Authorization: `Bearer ${token}` } });
  return data;
}
export async function customerDeleteDesign(token, id) {
  const { data } = await api.delete(`/customer/designs/${id}`, { headers: { Authorization: `Bearer ${token}` } });
  return data;
}

// ----- Configurator settings (addon prices) -----
export async function adminGetConfiguratorSettings() {
  const { data } = await api.get("/admin/configurator-settings");
  return data;
}

// ----- Orders & enquiries (admin) -----
export async function adminListOrders(status = "all", limit = 200) {
  const { data } = await api.get("/admin/orders", { params: { status, limit } });
  return data;
}
export async function adminOrdersPrintData(sessionIds) {
  const { data } = await api.post("/admin/orders/print-data", { session_ids: sessionIds });
  return data;
}
export async function adminSetOrderStage(sessionId, body) {
  const { data } = await api.post(`/admin/orders/${encodeURIComponent(sessionId)}/stage`, body);
  return data;
}
export async function adminBulkOrderStage(sessionIds, stage, notify) {
  const { data } = await api.post("/admin/orders/bulk-stage", { session_ids: sessionIds, stage, notify });
  return data;
}
export async function adminSaveOrderNote(sessionId, text) {
  const { data } = await api.post(`/admin/orders/${encodeURIComponent(sessionId)}/note`, { text });
  return data;
}
export async function adminEmailOrderCustomer(sessionId, subject, message) {
  const { data } = await api.post(`/admin/orders/${encodeURIComponent(sessionId)}/email`, { subject, message });
  return data;
}
export async function adminDownloadShippingCsv(sessionIds) {
  const res = await api.get("/admin/orders/shipping.csv", { params: { ids: sessionIds.join(",") }, responseType: "blob" });
  const url = URL.createObjectURL(res.data);
  const a = document.createElement("a");
  a.href = url; a.download = `parcel2go-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
export async function adminGetInvoiceSettings() {
  const { data } = await api.get("/admin/invoice-settings");
  return data;
}
export async function adminSaveInvoiceSettings(values) {
  const { data } = await api.put("/admin/invoice-settings", values);
  return data;
}
export async function adminGetOrder(sessionId) {
  const { data } = await api.get(`/admin/orders/${encodeURIComponent(sessionId)}`);
  return data;
}
export async function adminSaveProofDraft(sessionId, line, draft) {
  const { data } = await api.post(`/admin/orders/${encodeURIComponent(sessionId)}/proof-draft`, { line, draft });
  return data;
}
export async function adminDeleteProofDraft(sessionId, line) {
  const { data } = await api.delete(`/admin/orders/${encodeURIComponent(sessionId)}/proof-draft/${line}`);
  return data;
}
export async function adminSendProof(sessionId, body) {
  const { data } = await api.post(`/admin/orders/${encodeURIComponent(sessionId)}/send-proof`, body);
  return data;
}
// A customer's file (/api/uploads/artwork/..., /api/designer/artwork/...) as a data URL,
// fetched through the API so the proof canvas can be exported.
export async function fetchOrderFileDataUrl(path) {
  const rel = String(path).replace(/^.*?\/api\//, "/");
  const { data } = await api.get(rel, { responseType: "blob" });
  return await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsDataURL(data); });
}
export async function adminEmailHealth() {
  const { data } = await api.get("/admin/email-health");
  return data;
}
export async function adminResendOrderEmail(sessionId) {
  const { data } = await api.post(`/admin/orders/${encodeURIComponent(sessionId)}/resend-email`);
  return data;
}
export async function adminListEnquiries(limit = 200) {
  const { data } = await api.get("/admin/enquiries", { params: { limit } });
  return data;
}

// ----- PenCarrie API import -----
export async function pencarrieFetchCatalogue(offset = 0, limit = 500, brand = "", q = "") {
  const { data } = await api.get("/admin/pencarrie/fetch-catalogue", { params: { offset, limit, brand, q } });
  return data;
}

// ---- Admin: customers + regular-customer discounts ----
export async function adminListCustomers(params = {}) {
  const { data } = await api.get("/admin/customers", { params });
  return data;
}
export async function adminSetCustomerDiscount(customerId, discountPct) {
  const { data } = await api.put(`/admin/customers/${customerId}/discount`, { discount_pct: discountPct });
  return data;
}

// ---- Design Shop: one design + garments (mockup data); admin garment settings ----
export async function fetchDesignShopProduct(id, opts = {}) {
  const { data } = await api.get(`/design-shop/product/${id}`, { params: opts.includeHidden ? { include_hidden: true } : {} });
  return data;
}
export async function adminGetDesignGarments() {
  const { data } = await api.get("/admin/design-shop/garments");
  return data;
}
export async function adminSetDesignColours(id, hidden) {
  const { data } = await api.put(`/admin/design-shop/${id}/colours`, { hidden });
  return data;
}
export async function adminSetDesignPlacement(id, body) {
  const { data } = await api.put(`/admin/design-shop/${id}/placement`, body);
  return data;
}
export async function adminSaveDesignGarments(garments) {
  const { data } = await api.put("/admin/design-shop/garments", { garments });
  return data;
}

// ---- Delivery (rates by weight, free local/collection) ----
export async function adminGetDeliverySettings() {
  const { data } = await api.get("/admin/delivery-settings");
  return data;
}
export async function adminSaveDeliverySettings(values) {
  const { data } = await api.put("/admin/delivery-settings", values);
  return data;
}

// ---- "Trusted by" homepage logos ----
export async function fetchTrustedLogos() {
  const { data } = await api.get("/trusted-logos");
  return data.logos || [];
}
export async function adminSaveTrustedLogos(logos) {
  const { data } = await api.put("/admin/trusted-logos", { logos });
  return data.logos || [];
}

// ---- Portfolio: extra photos per job (front/back/close-ups) ----
export async function adminAddPortfolioImage(id, image_data_url) {
  const { data } = await api.post(`/admin/portfolio/${id}/images`, { image_data_url });
  return data.image;
}
export async function adminRemovePortfolioImage(id, imageId) {
  const { data } = await api.delete(`/admin/portfolio/${id}/images/${imageId}`);
  return data;
}
export async function adminSetPortfolioFocus(id, focus, imageId) {
  const { data } = await api.put(`/admin/portfolio/${id}/focus`, focus, { params: imageId ? { image_id: imageId } : {} });
  return data.focus;
}
export async function adminReorderPortfolioPhotos(id, order) {
  const { data } = await api.put(`/admin/portfolio/${id}/photo-order`, { order });
  return data;
}
