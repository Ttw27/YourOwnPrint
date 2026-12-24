import { useEffect, useMemo, useState } from "react";
import {
  adminListOrders, adminEmailHealth, adminResendOrderEmail, adminSendTestEmail, mediaUrl,
  adminOrdersPrintData, adminSetOrderStage, adminBulkOrderStage, adminSaveOrderNote, adminEmailOrderCustomer,
  adminDownloadShippingCsv, adminGetInvoiceSettings, adminSaveInvoiceSettings,
  fetchProofProduct, fetchOrderFileDataUrl, adminSaveProofDraft,
} from "../lib/api";
import { positionLabel, proofMessage, orderLines, lineArtFiles, autoPlace, isSmallPosition, customerFirstName, wantedSize, sideOf, askedWidthCm, isHooded, proofNotes, DEFAULT_PRINT_AREA } from "../lib/proofs";
import { checkArtwork, isLargePosition } from "../lib/artQuality";
import { toast } from "sonner";

const STATUS_TABS = [
  { key: "todo", label: "To do" },
  { key: "drafts", label: "Proofs to check" },
  { key: "paid", label: "All paid" },
  { key: "all", label: "Everything" },
  { key: "pending", label: "Pending" },
  { key: "expired", label: "Expired" },
];
const STAGES = [
  { key: "new", label: "New", cls: "bg-zinc-700 text-zinc-100" },
  { key: "proof_sent", label: "Proof sent", cls: "bg-sky-800 text-sky-100" },
  { key: "printing", label: "Printing", cls: "bg-violet-800 text-violet-100" },
  { key: "dispatched", label: "Dispatched", cls: "bg-emerald-700 text-emerald-50" },
  { key: "collected", label: "Collected", cls: "bg-emerald-700 text-emerald-50" },
];
const stageOf = (o) => STAGES.find((x) => x.key === (o.fulfilment || "new")) || STAGES[0];
const custEmail = (o) => o.paid_email || o.customer_email || o.contact_email || (o.metadata && o.metadata.contact_email) || "";
const refOf = (o) => "YOP-" + String(o.session_id || "").slice(-8).toUpperCase();

export default function AdminOrders() {
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState("todo");
  const [picked, setPicked] = useState([]);
  const [busy, setBusy] = useState("");
  const [draftSorry, setDraftSorry] = useState(true);
  const [bulkMail, setBulkMail] = useState(null);   // {subject, message} while the bulk email box is open

  const load = async (s) => {
    setLoading(true);
    try {
      const data = await adminListOrders(s);
      setOrders(data.orders || []);
    } catch {
      toast.error("Failed to load orders");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { load(status); setPicked([]); }, [status]);

  const totalPaid = useMemo(
    () => orders.filter((o) => o.payment_status === "paid").reduce((sum, o) => sum + (Number(o.amount_paid ?? o.amount) || 0), 0),
    [orders]
  );
  const paidIds = orders.filter((o) => o.payment_status === "paid").map((o) => o.session_id);
  const toggle = (sid) => setPicked((p) => (p.includes(sid) ? p.filter((x) => x !== sid) : [...p, sid]));
  const patch = (sid, upd) => setOrders((os) => os.map((o) => (o.session_id === sid ? { ...o, ...upd } : o)));

  const orderLabel = (o) => o.product_name || (o.flow ? `${o.flow} order` : o.kind === "cart" ? `Basket order (${(o.items || []).length} item${(o.items || []).length === 1 ? "" : "s"})` : "Order");

  // Make a draft proof for every line with an image, on ticked orders (or all paid
  // orders shown) that have no proof sent or drafted yet. Nothing is emailed.
  const doDrafts = async () => {
    const pool = orders.filter((o) => o.payment_status === "paid" && (picked.length ? picked.includes(o.session_id) : true)
      && !(o.proofs || []).length && !Object.keys(o.proof_drafts || {}).length);
    if (!pool.length) return toast.error(picked.length ? "Those orders already have a proof sent or drafted" : "Every order here already has a proof sent or drafted");
    setBusy("drafts");
    const products = {};
    let made = 0, noArt = 0;
    try {
      for (const [n, o] of pool.entries()) {
        setBusy(`drafts:${n + 1}/${pool.length}`);
        const lines = orderLines(o);
        for (const [li, l] of lines.entries()) {
          const { images } = lineArtFiles(l);
          if (!images.length || !l.product_id) { noArt++; continue; }
          try {
            if (!products[l.product_id]) products[l.product_id] = await fetchProofProduct(l.product_id);
            const prod = products[l.product_id];
            const dm = l.design_meta || {};
            const small = isSmallPosition(`${(l.placements || [])[0] || ""} ${dm.logo_position || ""}`);
            const items = [], issues = [];
            for (const f of images) {
              const src = await fetchOrderFileDataUrl(f.url);
              const r = await checkArtwork(src, { large: !small && isLargePosition(f.key) });
              r.warnings.forEach((w) => issues.push({ ...w, file: f.name }));
              const aspect = r.width && r.height ? r.width / r.height : 1;
              const side = sideOf(f.name);
              items.push({ url: f.url, name: f.name, side, ...autoPlace(prod.print_area || DEFAULT_PRINT_AREA, aspect, images.length > 1 ? isSmallPosition(f.name) : small, { side, cm: askedWidthCm(l, f.name), hood: isHooded(prod.name) }) });
            }
            const match = (prod.colors || []).find((c) => c.name.toLowerCase() === String(l.color || "").toLowerCase());
            const sendOpts = { sorry: draftSorry, betterArt: issues.some((w) => w.code === "tiny" || w.code === "small"), cutOff: issues.some((w) => w.code === "cutoff") };
            const name = ((o.delivery && o.delivery.name) || "").trim();
            const draft = {
              product_id: l.product_id, colour: match ? match.name : (l.color || ""), items, issues, sendOpts, watermark: true,
              details: { customer: name || custEmail(o), position: new Set(items.map((x) => x.side)).size > 1 ? "Front and back" : positionLabel((l.placements || [])[0] || (dm.flow === "designer" ? "front" : ""), dm.logo_position),
                size: wantedSize(l), notes: proofNotes(l, o.order_notes) },
              mail: { subject: `Your proof - order ${refOf(o)}`, message: proofMessage({ name: customerFirstName(o), ref: refOf(o), ...sendOpts }) },
            };
            await adminSaveProofDraft(o.session_id, li, draft);
            patch(o.session_id, { proof_drafts: { ...(o.proof_drafts || {}), [li]: draft } });
            o.proof_drafts = { ...(o.proof_drafts || {}), [li]: draft };
            made++;
          } catch { noArt++; }
        }
      }
      toast.success(`${made} draft proof${made === 1 ? "" : "s"} made${noArt ? ` - ${noArt} item${noArt === 1 ? "" : "s"} had no image to use (make those by hand)` : ""}. Nothing has been emailed yet.`);
    } finally { setBusy(""); }
  };

  // One email to every ticked order. [name] and [ref] are filled in per customer.
  const fill = (t, o) => t.replace(/\[name\]/g, firstName(o)).replace(/\[ref\]/g, refOf(o)).replace(/^Hi ,/m, "Hi,");
  const doBulkEmail = async () => {
    const pool = orders.filter((o) => picked.includes(o.session_id) && custEmail(o));
    if (!pool.length) return toast.error("Tick the orders first");
    if (!window.confirm(`Send this email to ${pool.length} customer${pool.length === 1 ? "" : "s"}?\n\n${pool.map((o) => `${refOf(o)}  ${custEmail(o)}`).join("\n")}`)) return;
    let ok = 0; const failed = [];
    for (const [n, o] of pool.entries()) {
      setBusy(`mail:${n + 1}/${pool.length}`);
      const subject = fill(bulkMail.subject, o);
      try {
        await adminEmailOrderCustomer(o.session_id, subject, fill(bulkMail.message, o));
        ok++;
        patch(o.session_id, { emails_sent: [...(o.emails_sent || []), { at: new Date().toISOString(), subject, kind: "message", ok: true }] });
      } catch (e) { failed.push(`${refOf(o)}: ${e?.response?.data?.detail || "didn't send"}`); }
    }
    setBusy("");
    if (failed.length) toast.error(`${ok} sent, ${failed.length} didn't: ${failed.join("; ")}`, { duration: 15000 });
    else toast.success(`${ok} email${ok === 1 ? "" : "s"} sent - replies come back to your inbox`);
    setBulkMail(null); setPicked([]);
  };

  const doPrint = async (kind) => {
    if (!picked.length) return toast.error("Tick the orders first");
    const w = window.open("", "_blank");   // open now, or the browser blocks it as a pop-up
    if (!w) return toast.error("Allow pop-ups for this site to print");
    w.document.write("<p style='font-family:Arial;padding:24px'>Getting the orders ready...</p>");
    setBusy(kind);
    try {
      const data = await adminOrdersPrintData(picked);
      w.document.open();
      w.document.write(kind === "invoice" ? invoicesHtml(data) : jobSheetsHtml(data));
      w.document.close();
      setTimeout(() => { w.focus(); w.print(); }, 900);
      if (kind === "invoice") data.orders.forEach((o) => patch(o.session_id, { invoice_no: o.invoice_no, amount_paid: o.amount_paid }));
    } catch (e) {
      w.close();
      toast.error(e?.response?.data?.detail || "Couldn't get the orders");
    }
    setBusy("");
  };
  const doCsv = async () => {
    if (!picked.length) return toast.error("Tick the orders first");
    setBusy("csv");
    try { await adminDownloadShippingCsv(picked); toast.success("Saved - upload it in Parcel2Go (Smart Send > Import > CSV)"); }
    catch { toast.error("Couldn't make the file"); }
    setBusy("");
  };
  const doBulkStage = async (stage) => {
    if (!picked.length) return toast.error("Tick the orders first");
    const notify = (stage === "dispatched" || stage === "collected") &&
      window.confirm(stage === "dispatched" ? "Email each customer that their order is on its way?" : "Email each customer that their order is ready to collect?");
    setBusy("stage");
    try {
      const r = await adminBulkOrderStage(picked, stage, notify);
      toast.success(`${r.done} order${r.done === 1 ? "" : "s"} marked ${STAGES.find((x) => x.key === stage).label.toLowerCase()}`
        + (r.email_failed.length ? ` - ${r.email_failed.length} email(s) didn't send` : ""));
      picked.forEach((sid) => patch(sid, { fulfilment: stage }));
      setPicked([]);
    } catch { toast.error("Couldn't update"); }
    setBusy("");
  };

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100" data-testid="admin-orders-page">
      <div className="max-w-6xl mx-auto px-4 py-8">
        <h1 className="text-3xl font-extrabold mb-2">Orders</h1>
        <p className="text-zinc-400 mb-6"><strong className="text-zinc-200">To do</strong> = paid orders not sent or collected yet.
          Tick orders to print invoices or job sheets, make a Parcel2Go file, or mark them sent. Pending / expired = someone opened the payment page and didn&apos;t pay.</p>
        <EmailHealth />
        <InvoiceSettings />

        <div className="flex items-center gap-4 mb-4 flex-wrap">
          <div className="flex gap-2 flex-wrap">
            {STATUS_TABS.map((t) => (
              <button
                key={t.key}
                onClick={() => setStatus(t.key)}
                className={`px-4 py-2 rounded-full text-sm font-bold ${status === t.key ? "bg-amber-400 text-zinc-950" : "bg-zinc-900 border border-zinc-800 text-zinc-300"}`}
                data-testid={`admin-orders-tab-${t.key}`}
              >
                {t.label}{status === t.key && !loading ? ` (${orders.length})` : ""}
              </button>
            ))}
          </div>
          {(status === "paid" || status === "todo") && !loading && orders.length > 0 && (
            <div className="text-sm text-zinc-400">total <span className="text-amber-400 font-bold">£{totalPaid.toFixed(2)}</span></div>
          )}
        </div>

        {paidIds.length > 0 && (
          <div className="bg-zinc-950 border border-zinc-800 rounded-xl p-3 mb-4 flex flex-wrap items-center gap-2 text-sm" data-testid="orders-toolbar">
            <label className="flex items-center gap-2 font-bold mr-2">
              <input type="checkbox" checked={picked.length > 0 && picked.length === paidIds.length}
                onChange={(e) => setPicked(e.target.checked ? paidIds : [])} data-testid="orders-pick-all" />
              {picked.length ? `${picked.length} ticked` : "Tick all paid"}
            </label>
            <button onClick={() => doPrint("invoice")} disabled={!!busy} className="bg-amber-400 text-zinc-950 font-bold rounded-lg px-3 py-1.5" data-testid="print-invoices">{busy === "invoice" ? "..." : "Print invoices"}</button>
            <button onClick={() => doPrint("job")} disabled={!!busy} className="bg-zinc-100 text-zinc-950 font-bold rounded-lg px-3 py-1.5" data-testid="print-jobsheets">{busy === "job" ? "..." : "Print job sheets"}</button>
            <button onClick={doDrafts} disabled={!!busy} className="bg-emerald-600 text-white font-bold rounded-lg px-3 py-1.5" data-testid="make-drafts"
              title="Puts each customer's image on their garment as a draft proof for you to check. Nothing is emailed.">{busy.startsWith("drafts") ? `Making drafts ${busy.split(":")[1] || ""}...` : `Make draft proofs${picked.length ? "" : " (all)"}`}</button>
            <label className="flex items-center gap-1 text-xs text-zinc-400"><input type="checkbox" checked={draftSorry} onChange={(e) => setDraftSorry(e.target.checked)} data-testid="drafts-sorry" /> say sorry for the delay</label>
            <button onClick={() => setBulkMail(bulkMail ? null : { subject: APOLOGY_SUBJECT("[ref]"), message: APOLOGY_BODY("[name]") })} disabled={!!busy}
              className="bg-rose-600 text-white font-bold rounded-lg px-3 py-1.5" data-testid="bulk-email">{busy.startsWith("mail") ? `Sending ${busy.split(":")[1]}...` : "Email ticked customers"}</button>
            <button onClick={doCsv} disabled={!!busy} className="bg-sky-600 text-white font-bold rounded-lg px-3 py-1.5" data-testid="shipping-csv">{busy === "csv" ? "..." : "Parcel2Go file (CSV)"}</button>
            <span className="text-zinc-500 ml-1">Mark as:</span>
            {STAGES.filter((x) => x.key !== "new").map((x) => (
              <button key={x.key} onClick={() => doBulkStage(x.key)} disabled={!!busy} className={`rounded-lg px-2.5 py-1.5 font-bold text-xs ${x.cls}`}>{x.label}</button>
            ))}
            {bulkMail && (
              <div className="w-full mt-2 space-y-1.5" data-testid="bulk-email-box">
                <div className="text-zinc-400 text-xs">Goes to each ticked order separately ({picked.length} ticked). <strong>[name]</strong> = their first name, <strong>[ref]</strong> = their order number. Replies come back to your inbox.</div>
                <input value={bulkMail.subject} onChange={(e) => setBulkMail({ ...bulkMail, subject: e.target.value })} className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-1.5" data-testid="bulk-email-subject" />
                <textarea value={bulkMail.message} onChange={(e) => setBulkMail({ ...bulkMail, message: e.target.value })} rows={11} className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2" data-testid="bulk-email-msg" />
                <button onClick={doBulkEmail} disabled={!!busy || !picked.length || !bulkMail.message.trim()} className="bg-rose-600 text-white font-bold rounded-lg px-3 py-1.5" data-testid="bulk-email-send">Send to {picked.length} customer{picked.length === 1 ? "" : "s"}</button>
              </div>
            )}
          </div>
        )}

        {loading && <div className="text-zinc-500">Loading…</div>}
        {!loading && orders.length === 0 && <div className="text-zinc-500">{status === "todo" ? "Nothing to do - every paid order has been sent or collected." : "No orders here yet."}</div>}

        <div className="space-y-3">
          {orders.map((o) => (
            <div key={o.id || o.session_id} className={`bg-zinc-900 border rounded-xl p-4 ${picked.includes(o.session_id) ? "border-amber-400" : "border-zinc-800"}`} data-testid={`admin-order-${o.id}`}>
              <div className="flex items-start justify-between gap-4 flex-wrap">
                <div className="flex gap-3 min-w-0">
                  {o.payment_status === "paid" && (
                    <input type="checkbox" className="mt-1 w-4 h-4" checked={picked.includes(o.session_id)} onChange={() => toggle(o.session_id)} data-testid={`order-pick-${o.id}`} />
                  )}
                  <div className="min-w-0">
                    <div className="font-bold text-sm">{orderLabel(o)}</div>
                    <div className="text-xs text-zinc-400 mt-1">
                      <strong className="text-zinc-200">{(o.delivery && o.delivery.name) || ""}</strong>{o.delivery && o.delivery.name ? " · " : ""}
                      {custEmail(o) || "-"} · {o.total_quantity ? `${o.total_quantity} items · ` : ""}
                      {o.created_at ? new Date(o.created_at).toLocaleString("en-GB") : ""}
                    </div>
                    <div className="text-xs text-zinc-500 mt-1"><span className="font-mono">{refOf(o)}</span>
                      {o.invoice_no ? ` · invoice ${o.invoice_no}` : ""}
                      {o.delivery && o.delivery.method ? ` · ${o.delivery.method}` : ""}</div>
                  </div>
                </div>
                <div className="text-right">
                  <div className="font-extrabold text-amber-400">£{Number(o.amount_paid ?? o.amount ?? 0).toFixed(2)}</div>
                  <StatusBadge status={o.payment_status} />
                  {o.payment_status === "paid" && <div className={`mt-1 inline-block ml-1 px-2 py-0.5 rounded text-[10px] uppercase tracking-wider font-bold ${stageOf(o).cls}`}>{stageOf(o).label}</div>}
                  {o.payment_status === "paid" && Object.keys(o.proof_drafts || {}).length > 0 && <div className="mt-1 text-[10px] font-bold text-amber-300" data-testid="draft-badge">Draft proof ready - check & send</div>}
                  {o.payment_status === "paid" && Object.values(o.proof_drafts || {}).some((d) => (d.issues || []).length) && <div className="text-[10px] font-bold text-orange-300">Image problem spotted</div>}
                  {o.payment_status === "paid" && o.proof_status && <div className={`mt-1 text-[10px] font-bold ${o.proof_status === "approved" ? "text-emerald-300" : o.proof_status === "changes" ? "text-amber-300" : "text-sky-300"}`}>
                    Proof: {o.proof_status === "approved" ? "APPROVED - ready to print" : o.proof_status === "changes" ? "customer wants changes" : "sent, waiting"}</div>}
                  {o.payment_status === "paid" && <OrderEmailStatus o={o} />}
                </div>
              </div>
              {o.admin_notes && <div className="mt-2 text-xs bg-amber-950/40 border border-amber-800 rounded-lg px-3 py-2 text-amber-100"><strong>Your notes:</strong> {o.admin_notes}</div>}
              <OrderDetails o={o} />
              {o.payment_status === "paid" && <OrderTools o={o} onChange={(upd) => patch(o.session_id, upd)} />}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

const firstName = (o) => (((o.delivery && o.delivery.name) || "").trim().split(" ")[0]) || "";
const SIGN = "\n\nThanks,\nTim\nYour Own Print";
const APOLOGY_SUBJECT = (ref) => `Your order ${ref} – an apology`;
const APOLOGY_BODY = (n) => `Hi${n ? " " + n : ""},\n\nI'm very sorry for the delay with your order. We had a serious problem with our new website, and order details weren't reaching us. It's now fixed.\n\nYou're very welcome to a full refund. Just reply and I'll do it the same day.\n\nIf you'd still like your order, I'll send your proof straight away. Once you've approved it, we'll print it as a priority, refund your postage and take 10% off your order.\n\nKind regards,\nTim\nYour Own Print`;
const TEMPLATES = {
  apology: { label: "Apology + refund offer", subject: APOLOGY_SUBJECT, body: (n) => APOLOGY_BODY(n) },
  sorry: { label: "Sorry for the delay", subject: (ref) => `Your order ${ref} - sorry for the delay`,
    body: (n, ref) => `Hi${n ? " " + n : ""},\n\nI'm sorry for the delay with your order (${ref}). We had a technical problem with our order system, which is now fixed, and your order is being worked on now. We'll send you a proof to approve shortly.\n\nThank you for your patience.${SIGN}` },
  art: { label: "Need a better image", subject: (ref) => `Your order ${ref} - could you send a clearer image?`,
    body: (n, ref) => `Hi${n ? " " + n : ""},\n\nThanks for your order (${ref}). The image we received is quite small / low quality, so it may print a little blurry.\n\nIf you have a bigger or clearer version - ideally a PNG with a see-through background, or a PDF - could you reply to this email with it? If not, no problem: we'll print the best we can and send you a proof first.${SIGN}` },
  both: { label: "Sorry + better image", subject: (ref) => `Your order ${ref} - update and a quick question`,
    body: (n, ref) => `Hi${n ? " " + n : ""},\n\nI'm sorry for the delay with your order (${ref}) - we had a technical problem with our order system, which is now fixed.\n\nOne quick question: the image we received is quite small / low quality, so it may print a little blurry. If you have a bigger or clearer version (ideally a PNG with a see-through background, or a PDF), could you reply with it? If not, we'll print the best we can and send you a proof first.\n\nThank you for your patience.${SIGN}` },
  ready: { label: "Ready to collect", subject: (ref) => `Your order ${ref} is ready`,
    body: (n, ref) => `Hi${n ? " " + n : ""},\n\nGood news - your order (${ref}) is ready to collect.${SIGN}` },
};

// Progress, tracking, your own notes and an email to the customer - under each paid order.
function OrderTools({ o, onChange }) {
  const [open, setOpen] = useState("");
  const [tracking, setTracking] = useState(o.tracking_number || "");
  const [carrier, setCarrier] = useState(o.carrier || "Parcel2Go");
  const [note, setNote] = useState(o.admin_notes || "");
  const [subject, setSubject] = useState(`About your order ${refOf(o)}`);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const email = custEmail(o);
  const stage = async (key) => {
    const notify = (key === "dispatched" || key === "collected") && email &&
      window.confirm(key === "dispatched" ? `Email ${email} that it's on its way${tracking ? " with the tracking number" : ""}?` : `Email ${email} that it's ready to collect?`);
    setBusy(true);
    try {
      const r = await adminSetOrderStage(o.session_id, { stage: key, tracking_number: tracking, carrier, notify });
      onChange({ fulfilment: key, tracking_number: tracking, carrier });
      toast.success(`Marked ${STAGES.find((x) => x.key === key).label.toLowerCase()}` + (notify ? (r.emailed ? " - customer emailed" : ` - email didn't send: ${r.email_error}`) : ""));
    } catch { toast.error("Couldn't update"); }
    setBusy(false);
  };
  const saveNote = async () => {
    setBusy(true);
    try { await adminSaveOrderNote(o.session_id, note); onChange({ admin_notes: note }); toast.success("Note saved"); }
    catch { toast.error("Couldn't save the note"); }
    setBusy(false);
  };
  const send = async () => {
    setBusy(true);
    try {
      const r = await adminEmailOrderCustomer(o.session_id, subject, msg);
      toast.success(`Sent to ${r.to}`);
      onChange({ emails_sent: [...(o.emails_sent || []), { at: new Date().toISOString(), subject, kind: "message", ok: true }] });
      setMsg(""); setOpen("");
    } catch (e) { toast.error(e?.response?.data?.detail || "Didn't send"); }
    setBusy(false);
  };
  const cur = o.fulfilment || "new";
  return (
    <div className="mt-3 pt-3 border-t border-zinc-800 text-xs" data-testid={`order-tools-${o.id}`}>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-zinc-500 mr-1">Progress:</span>
        {STAGES.map((x) => (
          <button key={x.key} disabled={busy} onClick={() => stage(x.key)}
            className={`rounded-full px-2.5 py-1 font-bold ${cur === x.key ? x.cls + " ring-2 ring-amber-400" : "bg-zinc-800 text-zinc-400 hover:text-zinc-100"}`}>{x.label}</button>
        ))}
        <span className="flex-1" />
        <button onClick={() => setOpen(open === "track" ? "" : "track")} className="underline text-zinc-300">Tracking{o.tracking_number ? `: ${o.tracking_number}` : ""}</button>
        <button onClick={() => setOpen(open === "note" ? "" : "note")} className="underline text-zinc-300">Your notes</button>
        <button onClick={() => setOpen(open === "email" ? "" : "email")} disabled={!email} className="underline text-emerald-300 disabled:opacity-40" data-testid={`order-email-${o.id}`}>Email customer</button>
      </div>
      {open === "track" && (
        <div className="mt-2 flex flex-wrap gap-2 items-center">
          <select value={carrier} onChange={(e) => setCarrier(e.target.value)} className="bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5">
            {["Parcel2Go", "Royal Mail", "Evri", "DPD", "DHL", "UPS", "Yodel", "Other"].map((c) => <option key={c}>{c}</option>)}
          </select>
          <input value={tracking} onChange={(e) => setTracking(e.target.value)} placeholder="Tracking number" className="bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-1.5 w-52" />
          <button disabled={busy} onClick={() => stage("dispatched")} className="bg-emerald-600 text-white font-bold rounded-lg px-3 py-1.5">Save + mark dispatched</button>
        </div>
      )}
      {open === "note" && (
        <div className="mt-2">
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} placeholder="Only you see this - e.g. proof approved 12 Nov, logo 9cm, waiting on stock..." className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2" />
          <button disabled={busy} onClick={saveNote} className="mt-1 bg-zinc-100 text-zinc-950 font-bold rounded-lg px-3 py-1.5">Save note</button>
        </div>
      )}
      {open === "email" && (
        <div className="mt-2 space-y-1.5">
          <div className="text-zinc-400">To <strong className="text-zinc-200">{email}</strong> - their reply comes back to your inbox.</div>
          <div className="flex flex-wrap gap-1.5">
            <span className="text-zinc-500">Start from:</span>
            {Object.entries(TEMPLATES).map(([k, t]) => (
              <button key={k} type="button" onClick={() => { setSubject(t.subject(refOf(o))); setMsg(t.body(firstName(o), refOf(o))); }} className="bg-zinc-800 hover:bg-zinc-700 rounded-full px-2.5 py-1">{t.label}</button>
            ))}
          </div>
          <input value={subject} onChange={(e) => setSubject(e.target.value)} className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-1.5" />
          <textarea value={msg} onChange={(e) => setMsg(e.target.value)} rows={5} placeholder={"Hi,\n\nThanks for your order. Quick question about your logo..."} className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2" data-testid={`order-email-msg-${o.id}`} />
          <button disabled={busy || !msg.trim()} onClick={send} className="bg-emerald-600 text-white font-bold rounded-lg px-3 py-1.5" data-testid={`order-email-send-${o.id}`}>{busy ? "Sending..." : "Send email"}</button>
        </div>
      )}
      {(o.emails_sent || []).length > 0 && (
        <div className="mt-2 text-zinc-500">Emails sent: {o.emails_sent.slice(-4).map((m, i) => (
          <span key={i} className={m.ok ? "" : "text-red-300"}>{i ? " · " : ""}{new Date(m.at).toLocaleDateString("en-GB")} "{m.subject}"{m.ok ? "" : " (failed)"}</span>
        ))}</div>
      )}
    </div>
  );
}

// Business details printed at the top of every invoice.
function InvoiceSettings() {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(null);
  useEffect(() => { if (open && !v) adminGetInvoiceSettings().then(setV).catch(() => toast.error("Couldn't load")); }, [open, v]);
  const fields = [["business_name", "Shop name"], ["legal_name", "Company name"], ["address", "Address (one line each)", true], ["email", "Email"],
    ["phone", "Phone"], ["website", "Website"], ["vat_number", "VAT number (leave empty if not VAT registered)"], ["company_number", "Company number"], ["footer", "Message at the bottom", true]];
  const save = async () => {
    try { setV(await adminSaveInvoiceSettings(v)); toast.success("Saved - new invoices use these details"); } catch { toast.error("Couldn't save"); }
  };
  return (
    <details className="mb-6 bg-zinc-900 border border-zinc-800 rounded-xl p-4 text-sm" onToggle={(e) => setOpen(e.target.open)}>
      <summary className="cursor-pointer font-bold">Invoice details <span className="text-zinc-500 font-normal">- your name, address and VAT number printed on invoices</span></summary>
      {v && (
        <div className="grid sm:grid-cols-2 gap-3 mt-3">
          {fields.map(([k, label, area]) => (
            <label key={k} className={area ? "sm:col-span-2" : ""}>
              <span className="text-xs text-zinc-400">{label}</span>
              {area
                ? <textarea rows={k === "address" ? 3 : 2} value={v[k] || ""} onChange={(e) => setV({ ...v, [k]: e.target.value })} className="mt-1 w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2" />
                : <input value={v[k] || ""} onChange={(e) => setV({ ...v, [k]: e.target.value })} className="mt-1 w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-1.5" />}
            </label>
          ))}
          <div><button onClick={save} className="bg-amber-400 text-zinc-950 font-bold rounded-lg px-4 py-2">Save invoice details</button></div>
        </div>
      )}
    </details>
  );
}

// ---- Printing: one invoice / job sheet per A4 page ----
const esc = (x) => String(x ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (n) => `£${Number(n || 0).toFixed(2)}`;
const ukDate = (d) => (d ? new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");
function linesOf(o) {
  if (o.items && o.items.length) return o.items.map((it) => ({ name: it.product_name, color: it.color, size_qtys: it.size_qtys, qty: it.total_quantity, total: it.line_total, placements: it.placements, dm: it.design_meta || {} }));
  return [{ name: o.product_name || "Order", color: o.color, size_qtys: o.size_qtys, qty: o.total_quantity, total: o.amount, placements: o.placements, dm: o.design_meta || {} }];
}
const sizesText = (sq) => Object.entries(sq || {}).filter(([, q]) => Number(q) > 0).map(([sz, q]) => `${q} × ${sz}`).join(", ");
function printText(l) {
  const parts = [];
  if (l.dm.flow === "fight_night_tee") parts.push("front (logo / sponsors)");
  if (l.dm.flow === "designer" && Number(l.dm.items) > 0) parts.push("front (their design)");
  (l.placements || []).forEach((p) => parts.push(String(p).replace(/-/g, " ")));
  return parts.join(", ") || "blank";
}
function addressHtml(o) {
  const d = o.delivery || {}, a = d.address || {};
  return [d.name, a.line1, a.line2, a.city, a.state, a.postal_code, a.country && a.country !== "GB" ? a.country : ""].filter(Boolean).map(esc).join("<br>");
}
const PRINT_CSS = `<style>
  *{box-sizing:border-box} body{font-family:Arial,Helvetica,sans-serif;color:#111;margin:0;font-size:12px}
  .page{padding:14mm 14mm;page-break-after:always;min-height:270mm} .page:last-child{page-break-after:auto}
  h1{font-size:26px;margin:0} h2{font-size:15px;margin:16px 0 6px}
  table{width:100%;border-collapse:collapse;margin-top:10px} th{text-align:left;border-bottom:2px solid #111;padding:6px 4px;font-size:11px;text-transform:uppercase}
  td{border-bottom:1px solid #ddd;padding:6px 4px;vertical-align:top} .r{text-align:right} .muted{color:#555} .row{display:flex;justify-content:space-between;gap:20px}
  .tot td{border:none;padding:3px 4px} .big{font-size:15px;font-weight:bold} .box{border:1px solid #bbb;border-radius:6px;padding:8px 10px;margin-top:8px}
  .warn{background:#fff7d6;border-color:#e0b400} .art{display:inline-block;margin:4px 8px 0 0;text-align:center;font-size:10px}
  .art img{width:110px;height:110px;object-fit:contain;border:1px solid #ccc;background:#fff} .tick{display:inline-block;width:14px;height:14px;border:1.5px solid #111;margin-right:6px;vertical-align:middle}
  @page{size:A4;margin:0} @media print{.noprint{display:none}}
</style>`;
function invoicesHtml({ orders, settings: s }) {
  const pages = orders.map((o) => {
    const lines = linesOf(o);
    const goods = lines.reduce((t, l) => t + Number(l.total || 0), 0);
    const del = Number((o.delivery && o.delivery.cost) || 0);
    const paid = o.amount_paid != null ? Number(o.amount_paid) : goods + del;
    const discount = Math.round((goods + del - paid) * 100) / 100;
    return `<div class="page">
      <div class="row"><div><h1>${esc(s.business_name)}</h1><div class="muted">${esc(s.legal_name)}<br>${esc(s.address).replace(/\n/g, "<br>")}<br>
        ${[s.email, s.phone, s.website].filter(Boolean).map(esc).join(" · ")}</div></div>
        <div class="r"><h1>${o.payment_status === "paid" ? "INVOICE" : "ORDER"}</h1>
        <div>${o.invoice_no ? `Invoice no. <strong>${esc(o.invoice_no)}</strong><br>` : ""}Order <strong>${esc(o.ref)}</strong><br>Date ${ukDate(o.invoice_date || o.paid_at || o.created_at)}
        ${o.payment_status === "paid" ? "<br><strong>PAID - card (Stripe)</strong>" : ""}</div></div></div>
      <div class="row" style="margin-top:18px"><div><h2>Bill / deliver to</h2>${addressHtml(o) || "-"}<br>${esc(o.customer_email_resolved || "")}${o.delivery && o.delivery.phone ? "<br>" + esc(o.delivery.phone) : ""}</div>
        <div class="r"><h2>Delivery</h2>${esc((o.delivery && o.delivery.method) || "-")}</div></div>
      <table><thead><tr><th>Item</th><th>Colour</th><th>Sizes</th><th>Print</th><th class="r">Qty</th><th class="r">Amount</th></tr></thead><tbody>
        ${lines.map((l) => `<tr><td>${esc(l.name)}</td><td>${esc(l.color || "")}</td><td>${esc(sizesText(l.size_qtys))}</td><td>${esc(printText(l))}</td><td class="r">${esc(l.qty || "")}</td><td class="r">${money(l.total)}</td></tr>`).join("")}
      </tbody></table>
      <table class="tot" style="width:280px;margin-left:auto"><tbody>
        <tr><td>Goods</td><td class="r">${money(goods)}</td></tr>
        <tr><td>Delivery</td><td class="r">${del ? money(del) : "Free"}</td></tr>
        ${discount > 0.009 ? `<tr><td>Discount code</td><td class="r">-${money(discount)}</td></tr>` : ""}
        <tr class="big"><td>Total ${o.payment_status === "paid" ? "paid" : ""}</td><td class="r">${money(paid)}</td></tr>
        <tr><td colspan="2" class="muted" style="font-size:10px">Prices include VAT where applicable${s.vat_number ? ` · VAT no. ${esc(s.vat_number)}` : ""}</td></tr>
      </tbody></table>
      <div style="margin-top:28px" class="muted">${esc(s.footer)}${s.company_number ? `<br>Company no. ${esc(s.company_number)}` : ""}</div>
    </div>`;
  });
  return `<!doctype html><html><head><meta charset="utf-8"><title>Invoices</title>${PRINT_CSS}</head><body>${pages.join("")}</body></html>`;
}
function jobSheetsHtml({ orders }) {
  const pages = orders.map((o) => {
    const lines = linesOf(o);
    return `<div class="page">
      <div class="row"><div><h1>JOB SHEET</h1><div class="big">${esc(o.ref)}</div><div class="muted">Paid ${ukDate(o.paid_at || o.created_at)} · ${esc(o.customer_email_resolved || "")}</div></div>
        <div class="r"><div class="big">${esc((o.delivery && o.delivery.name) || "")}</div>${esc((o.delivery && o.delivery.method) || "")}<br>${esc((o.delivery && o.delivery.address && o.delivery.address.postal_code) || "")}</div></div>
      ${o.order_notes ? `<div class="box warn"><strong>Customer's notes at checkout:</strong> ${esc(o.order_notes)}</div>` : ""}
      ${o.admin_notes ? `<div class="box"><strong>Your notes:</strong> ${esc(o.admin_notes)}</div>` : ""}
      ${lines.map((l) => {
        const arts = Object.entries(l.dm).filter(([k, v]) => k.startsWith("art_") && k !== "art_pending" && v);
        const extra = dmExtra(l.dm).map(([k, v]) => `<div><strong>${esc(k)}:</strong> ${esc(Array.isArray(v) ? v.map((r) => Object.values(r).join(" / ")).join(" | ") : v)}</div>`).join("");
        return `<div class="box"><div class="big">${esc(l.name)}</div>
          <div>Colour: <strong>${esc(l.color || "-")}</strong> · Sizes: <strong>${esc(sizesText(l.size_qtys) || "-")}</strong> · Qty ${esc(l.qty || "")}</div>
          <div>Print: <strong>${esc(printText(l))}</strong>${l.dm.logo_position ? ` · Logo position: <strong>${esc(l.dm.logo_position)}</strong>` : ""}</div>
          ${l.dm.print_notes ? `<div><strong>Print notes:</strong> ${esc(l.dm.print_notes)}</div>` : ""}
          ${l.dm.pack_sizes_text ? `<div><strong>Pack sizes:</strong> ${esc(l.dm.pack_sizes_text)}</div>` : ""}
          ${l.dm.child_name ? `<div><strong>Name on back:</strong> ${esc(l.dm.child_name)}</div>` : ""}
          ${extra}
          ${arts.length ? `<div>${arts.map(([k, v]) => `<span class="art">${/\.(png|jpe?g|webp|gif|svg)(\?|$)/i.test(v) || /designer\/artwork/.test(v) ? `<img src="${esc(mediaUrl(v))}">` : "<div style='width:110px;height:110px;border:1px solid #ccc;display:flex;align-items:center;justify-content:center'>FILE</div>"}<br>${esc(k.startsWith("art_original") ? "customer's file" : k.slice(4).replace(/[-_]/g, " "))}</span>`).join("")}</div>` : ""}
        </div>`;
      }).join("")}
      <div style="margin-top:14px"><span class="tick"></span>Proof approved &nbsp; <span class="tick"></span>Printed &nbsp; <span class="tick"></span>Checked &nbsp; <span class="tick"></span>Packed</div>
    </div>`;
  });
  return `<!doctype html><html><head><meta charset="utf-8"><title>Job sheets</title>${PRINT_CSS}</head><body>${pages.join("")}</body></html>`;
}

// Are order emails going out? Red box with the reason if not.
function EmailHealth() {
  const [h, setH] = useState(null);
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const load = () => adminEmailHealth().then(setH).catch(() => {});
  useEffect(() => { load(); }, []);
  if (!h) return null;
  const test = async () => {
    if (!to.trim()) return toast.error("Type the email address to send the test to");
    setBusy(true);
    try {
      const r = await adminSendTestEmail(to.trim());
      r.ok ? toast.success("Test email sent - check that inbox (and spam)") : toast.error(`Didn't send: ${r.error}`);
    } catch { toast.error("Couldn't send the test"); }
    setBusy(false); load();
  };
  return (
    <div className={`rounded-xl border p-4 mb-6 text-sm ${h.ok ? "bg-emerald-950/30 border-emerald-800" : "bg-red-950/40 border-red-700"}`} data-testid="email-health">
      <div className="font-bold">{h.ok ? "Order emails: working" : "Order emails are NOT going out"}</div>
      {h.problems.map((p, i) => <div key={i} className="text-red-200 mt-1">• {p}</div>)}
      <div className="text-zinc-400 text-xs mt-2">
        New-order emails go to <strong className="text-zinc-200">{h.shop_email}</strong>
        {h.sender ? <> · sent from {h.sender}</> : null}
        {h.last_ok_at ? <> · last email sent OK {new Date(h.last_ok_at).toLocaleString("en-GB")}</> : null}
        {h.paid_orders_without_email_30d > 0 && <span className="text-red-300"> · {h.paid_orders_without_email_30d} paid order{h.paid_orders_without_email_30d === 1 ? "" : "s"} whose email failed - use "Resend order email" on each</span>}
      </div>
      <div className="flex gap-2 mt-3 flex-wrap">
        <input value={to} onChange={(e) => setTo(e.target.value)} placeholder="your@email.co.uk" className="bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-1.5 text-xs w-56" data-testid="email-health-to" />
        <button onClick={test} disabled={busy} className="bg-zinc-800 hover:bg-zinc-700 rounded-lg px-3 py-1.5 text-xs font-bold">{busy ? "Sending..." : "Send a test email"}</button>
      </div>
    </div>
  );
}

// Did the "new paid order" email reach the shop? + a button to send it again.
function OrderEmailStatus({ o }) {
  const [se, setSe] = useState(o.shop_email);
  const [busy, setBusy] = useState(false);
  const resend = async () => {
    setBusy(true);
    try {
      const r = await adminResendOrderEmail(o.session_id);
      setSe(r);
      r.ok ? toast.success(`Order email sent to ${r.to}`) : toast.error(`Didn't send: ${r.error}`);
    } catch (e) { toast.error(e?.response?.data?.detail || "Couldn't resend"); }
    setBusy(false);
  };
  return (
    <div className="mt-1 text-[10px]">
      {se ? (se.ok ? <div className="text-emerald-400">Email sent to you ✓</div> : <div className="text-red-300" title={se.error || ""}>Email failed</div>)
          : <div className="text-zinc-500">Email: not recorded</div>}
      <button onClick={resend} disabled={busy} className="underline text-zinc-300 hover:text-white" data-testid={`resend-order-email-${o.id}`}>{busy ? "Sending..." : "Resend order email"}</button>
    </div>
  );
}

// Every other detail the customer gave (names, players list, wording, notes...) -
// mirrors server._dm_extra so nothing on an order line is hidden from the shop.
const DM_OWN_ROWS = ["pack_sizes_text", "pack_sizes", "garment_name", "design_image", "print_size", "bespoke", "design_notes",
  "club_code", "club_name", "child_name", "logo_position", "print_notes", "mode", "flow", "group_id", "artwork_id", "design_id",
  "garment", "group_qty", "image_count", "text_count", "placements_uploaded"];
const DM_LABELS = { notes: "Customer notes", art_pending: "Artwork", team_name: "Team", set: "Kit", roster: "Players",
  kit_socks: "Socks", kit_names: "Names & numbers", kit_type: "Kit", front_text: "Front wording", back_text: "Back wording",
  print_colour: "Name & number colour", names: "Names", staff: "Staff", event_date: "Event date", front_sponsor: "Front sponsor",
  names_numbers: "Names & numbers", print_sizes: "Exact print size", art_check: "Image check" };
const isArtKey = (k) => k.startsWith("art_") && k !== "art_pending";
function dmExtra(dm) {
  const out = [];
  Object.entries(dm || {}).forEach(([k, v]) => {
    if (DM_OWN_ROWS.includes(k) || isArtKey(k) || k.endsWith("_id") || v == null || v === "" || (Array.isArray(v) && !v.length)) return;
    const label = DM_LABELS[k] || (k.charAt(0).toUpperCase() + k.slice(1)).replace(/_/g, " ");
    if (k === "art_pending") v = v === true ? "Customer will email their artwork" : String(v);
    else if (typeof v === "boolean") v = v ? "yes" : "no";
    else if (Array.isArray(v) && v.every((x) => x && typeof x === "object")) v = v.slice(0, 200);
    else if (Array.isArray(v)) v = v.join(", ");
    else if (typeof v === "object") v = Object.entries(v).filter(([, b]) => b != null && b !== "").map(([a, b]) => `${a}: ${b}`).join(", ");
    else v = String(v);
    out.push([label, v]);
  });
  return out.sort((a, b) => (b[0] === "Customer notes") - (a[0] === "Customer notes"));
}

function DmExtraRows({ dm }) {
  return dmExtra(dm).map(([label, v]) => {
    if (Array.isArray(v)) {
      const cols = [...new Set(v.flatMap((r) => Object.keys(r)))];
      return (
        <div key={label} className="pt-1">
          <div className="font-bold">{label} ({v.length})</div>
          <div className="overflow-x-auto"><table className="text-[11px] mt-0.5">
            <thead><tr>{cols.map((c) => <th key={c} className="text-left pr-3 text-zinc-500 font-bold">{c.replace(/_/g, " ")}</th>)}</tr></thead>
            <tbody>{v.map((r, i) => <tr key={i}>{cols.map((c) => <td key={c} className="pr-3">{String(r[c] ?? "")}</td>)}</tr>)}</tbody>
          </table></div>
        </div>
      );
    }
    if (v.includes(" | ")) return <div key={label}><span className="font-bold">{label}:</span>{v.split(" | ").map((x, i) => <div key={i} className="pl-2">{x}</div>)}</div>;
    const loud = label === "Customer notes" || label === "Artwork";
    return <div key={label} className={loud ? "text-amber-300 font-bold" : ""}>{label}: {v}</div>;
  });
}

// What was actually ordered: product, colour, sizes, print positions, and for
// bulk packs the size split per garment. Collapsed by default.
function OrderDetails({ o }) {
  const lines = (o.items && o.items.length)
    ? o.items.map((it) => ({ name: it.product_name, color: it.color, size_qtys: it.size_qtys, placements: it.placements, dm: it.design_meta }))
    : o.product_name ? [{ name: o.product_name, color: o.color || (o.metadata || {}).color, size_qtys: o.size_qtys, placements: o.placements, dm: o.design_meta }] : [];
  const extra = Object.entries(o.metadata || {}).filter(([k]) => !["product_id", "product_name", "color", "placements", "sizes", "total_qty", "blank", "print_cost_per_garment"].includes(k) && !k.startsWith("design_pack_sizes") && !(k.startsWith("design_") && lines.some((l) => l.dm && Object.keys(l.dm).length)));
  const dl = o.delivery;
  if (!lines.length && !extra.length && !dl) return null;
  const flagged = o.order_notes || lines.some((l) => l.dm && (l.dm.notes || l.dm.art_pending || l.dm.print_notes));
  return (
    <details className="mt-3 group" data-testid={`admin-order-details-${o.id}`}>
      <summary className="cursor-pointer text-xs font-bold text-emerald-400 hover:underline list-none">Show what was ordered{flagged && <span className="ml-2 text-amber-300">· has customer notes / artwork to come</span>}</summary>
      <div className="mt-2 space-y-2 text-xs text-zinc-300">
        {(o.proofs || []).filter((p) => p.changes).map((p, i) => <div key={i} className="bg-amber-950/40 border border-amber-700 rounded-lg p-3 text-amber-200"><strong>Proof changes asked ({new Date(p.changes_at || p.at).toLocaleDateString("en-GB")}):</strong> {p.changes}</div>)}
        {o.order_notes && <div className="bg-amber-950/40 border border-amber-700 rounded-lg p-3 text-amber-200" data-testid={`admin-order-notes-${o.id}`}><strong>Customer&apos;s notes at checkout:</strong> {o.order_notes}</div>}
        {lines.map((l, i) => (
          <div key={i} className="bg-zinc-950 border border-zinc-800 rounded-lg p-3 space-y-0.5">
            <div className="flex items-center justify-between gap-2">
              <div className="font-bold text-zinc-100">{l.name}</div>
              {o.payment_status === "paid" && ((o.proof_drafts || {})[i]
                ? <a href={`/admin/proof-maker?order=${encodeURIComponent(o.session_id)}&line=${i}`} className="shrink-0 bg-amber-400 hover:bg-amber-300 text-zinc-950 font-bold rounded-lg px-2.5 py-1" data-testid={`check-draft-${o.id}-${i}`}>Check & send draft proof</a>
                : <a href={`/admin/proof-maker?order=${encodeURIComponent(o.session_id)}&line=${i}`} className="shrink-0 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-lg px-2.5 py-1" data-testid={`make-proof-${o.id}-${i}`}>Make proof</a>)}
            </div>
            {l.color && <div>Colour: {l.color}</div>}
            {l.size_qtys && Object.keys(l.size_qtys).length > 0 && <div>Sizes: {Object.entries(l.size_qtys).map(([sz, q]) => `${q}×${sz}`).join(", ")}</div>}
            {l.dm && l.dm.pack_sizes_text && <div className="text-amber-300">Pack size split: {l.dm.pack_sizes_text}</div>}
            <div>Print: {[...(l.dm && l.dm.flow === "fight_night_tee" ? ["front (logo / sponsors - in the price)"] : []), ...(l.dm && l.dm.flow === "designer" && Number(l.dm.items) > 0 ? ["front (their design)"] : []), ...(l.placements || [])].join(", ") || "blank / none"}</div>
            {l.dm && (l.dm.mode || l.dm.flow) && <div className="text-zinc-500">Artwork: {l.dm.mode || l.dm.flow}</div>}
            {l.dm && (l.dm.bespoke || l.dm.design_notes) && <div className="text-amber-300">Bespoke design{l.dm.bespoke ? ` (${l.dm.bespoke})` : ""}{l.dm.design_notes ? `: ${l.dm.design_notes}` : ""}</div>}
            {l.dm && l.dm.logo_position && <div>Logo position: <strong>{l.dm.logo_position}</strong></div>}
            {l.dm && l.dm.print_notes && <div className="text-amber-300">Print notes: {l.dm.print_notes}</div>}
            {l.dm && <DmExtraRows dm={l.dm} />}
            {l.dm && l.dm.child_name && <div>Name on back: <strong>{l.dm.child_name}</strong>{l.dm.club_name ? ` · ${l.dm.club_name} club shop` : ""}</div>}
            {l.dm && Object.keys(l.dm).some((k) => isArtKey(k) && l.dm[k]) && (
              <div className="flex flex-wrap gap-2 pt-1" data-testid="admin-order-artwork">
                {Object.entries(l.dm).filter(([k, v]) => isArtKey(k) && v).map(([k, v]) => (
                  <a key={k} href={mediaUrl(v)} target="_blank" rel="noreferrer" className="block text-center" title="Open the customer's file">
                    {/\.(png|jpe?g|webp|gif|svg)(\?|$)/i.test(v) || /designer\/artwork/.test(v)
                      ? <img src={mediaUrl(v)} alt="" className="w-16 h-16 object-contain bg-white rounded-lg border border-zinc-700" />
                      : <span className="w-16 h-16 grid place-items-center bg-zinc-800 rounded-lg border border-zinc-700 text-[10px] font-bold text-zinc-300">FILE</span>}
                    <span className="block text-[10px] text-zinc-400 mt-0.5">{k.startsWith("art_original") ? "customer's own file" : k.slice(4).replace(/[-_]/g, " ")}</span>
                  </a>
                ))}
              </div>
            )}
          </div>
        ))}
        {dl && (
          <div className="bg-zinc-950 border border-zinc-800 rounded-lg p-3 space-y-0.5" data-testid={`admin-order-delivery-${o.id}`}>
            <div className="font-bold text-zinc-100">Delivery: {dl.method || "-"} {dl.cost ? `(£${Number(dl.cost).toFixed(2)})` : "(free)"}</div>
            {dl.name && <div>{dl.name}</div>}
            {dl.address && <div>{[dl.address.line1, dl.address.line2, dl.address.city, dl.address.state, dl.address.postal_code].filter(Boolean).join(", ")}</div>}
            {dl.phone && <div>Phone: {dl.phone}</div>}
            {dl.warning && <div className="text-amber-300 font-bold">{dl.warning}</div>}
          </div>
        )}
        {extra.length > 0 && (
          <div className="bg-zinc-950 border border-zinc-800 rounded-lg p-3 space-y-0.5 text-zinc-400">
            {extra.map(([k, v]) => <div key={k}><span className="text-zinc-500">{k.replace(/_/g, " ")}:</span> {String(v)}</div>)}
          </div>
        )}
      </div>
    </details>
  );
}

function StatusBadge({ status }) {
  const styles = {
    paid: "bg-emerald-900 text-emerald-300",
    pending: "bg-amber-900 text-amber-300",
    expired: "bg-red-900 text-red-300",
    unpaid: "bg-zinc-800 text-zinc-400",
  };
  return (
    <span className={`inline-block mt-1 px-2 py-0.5 rounded text-[10px] uppercase tracking-wider font-bold ${styles[status] || "bg-zinc-800 text-zinc-400"}`}>
      {status || "unknown"}
    </span>
  );
}
