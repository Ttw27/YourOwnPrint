"""Order handling for the shop (Admin > Orders, Nov 2026 - Tim was falling behind):

- Invoice details (business name, address, VAT no...) printed on invoices
- Print data for many orders at once (invoices + job sheets); each order gets an
  invoice number the first time it's printed (YOP-1001, 1002...)
- Order progress: new -> proof sent -> printing -> dispatched (+ tracking number,
  optional "your order's on its way" email)
- Internal notes (only the shop sees them)
- Email the customer from the order (replies come back to the shop)
- Shipping CSV for Parcel2Go's spreadsheet upload (it maps the columns itself)
"""
from __future__ import annotations

import asyncio
import csv
import html
import io
import logging
from datetime import datetime, timezone
from typing import Dict, List, Optional

from fastapi import Depends, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel

from deps import api_router, db, require_admin
from services.email import email_wrap, send_email, shop_notification_recipient

INVOICE_KEY = "invoice_settings"
INVOICE_DEFAULTS = {
    "business_name": "Your Own Print",
    "legal_name": "TEZL GROUP LTD",
    "address": "Leicester",
    "email": "info@yourownprint.co.uk",
    "phone": "",
    "website": "yourownprint.co.uk",
    "vat_number": "",
    "company_number": "",
    "footer": "Thank you for your order!",
}
STAGES = {"new": "New", "proof_sent": "Proof sent", "printing": "Printing", "dispatched": "Dispatched", "collected": "Collected"}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


async def invoice_settings() -> Dict:
    doc = await db.settings.find_one({"key": INVOICE_KEY}) or {}
    return {**INVOICE_DEFAULTS, **{k: v for k, v in doc.items() if k in INVOICE_DEFAULTS}}


def customer_email_of(o: Dict) -> Optional[str]:
    return o.get("paid_email") or o.get("customer_email") or o.get("contact_email") or (o.get("metadata") or {}).get("contact_email")


def order_ref(o: Dict) -> str:
    return "YOP-" + str(o.get("session_id") or "")[-8:].upper()


@api_router.get("/admin/invoice-settings", dependencies=[Depends(require_admin)])
async def get_invoice_settings():
    return await invoice_settings()


@api_router.put("/admin/invoice-settings", dependencies=[Depends(require_admin)])
async def save_invoice_settings(payload: Dict):
    clean = {k: str(payload.get(k) or "")[:500] for k in INVOICE_DEFAULTS if k in payload}
    await db.settings.update_one({"key": INVOICE_KEY}, {"$set": clean}, upsert=True)
    return await invoice_settings()


async def _next_invoice_no() -> int:
    doc = await db.settings.find_one_and_update({"key": "invoice_counter"}, {"$inc": {"n": 1}}, upsert=True, return_document=True)
    if not doc:   # some drivers return the pre-upsert doc
        doc = await db.settings.find_one({"key": "invoice_counter"})
    return 1000 + int((doc or {}).get("n") or 1)


async def _fill_paid_amount(o: Dict) -> None:
    """amount_paid = what Stripe actually took (after discount codes, incl. delivery).
    Orders paid before Nov 2026 didn't store it - look it up once."""
    if o.get("amount_paid") is not None or o.get("payment_status") != "paid":
        return
    try:
        from server import STRIPE_API_KEY
        from services.stripe_checkout import get_checkout_status
        st = await get_checkout_status(STRIPE_API_KEY, o["session_id"])
        paid = round(float(getattr(st, "amount_total", 0) or 0) / 100.0, 2)
        o["amount_paid"] = paid
        await db.payment_transactions.update_one({"session_id": o["session_id"]}, {"$set": {"amount_paid": paid}})
    except Exception as e:
        logging.info(f"invoice: stripe lookup failed {e}")


class Ids(BaseModel):
    session_ids: List[str]


@api_router.post("/admin/orders/print-data", dependencies=[Depends(require_admin)])
async def orders_print_data(payload: Ids):
    """Everything the invoice / job sheet print needs for the picked orders."""
    ids = payload.session_ids[:200]
    out = []
    async for o in db.payment_transactions.find({"session_id": {"$in": ids}}):
        o.pop("_id", None)
        o.pop("tracking", None)
        if o.get("payment_status") == "paid" and not o.get("invoice_no"):
            o["invoice_no"] = await _next_invoice_no()
            o["invoice_date"] = o.get("paid_at") or o.get("created_at")
            await db.payment_transactions.update_one({"session_id": o["session_id"]},
                                                     {"$set": {"invoice_no": o["invoice_no"], "invoice_date": o["invoice_date"]}})
        out.append(o)
    await asyncio.gather(*[_fill_paid_amount(o) for o in out])
    for o in out:
        o["ref"] = order_ref(o)
        o["customer_email_resolved"] = customer_email_of(o)
    order = {sid: i for i, sid in enumerate(ids)}
    out.sort(key=lambda o: order.get(o["session_id"], 0))
    return {"orders": out, "settings": await invoice_settings()}


class StageIn(BaseModel):
    stage: str
    tracking_number: Optional[str] = None
    carrier: Optional[str] = None
    notify: bool = False


def _tracking_link(carrier: str, number: str) -> Optional[str]:
    c = (carrier or "").lower()
    if "parcel2go" in c or "p2g" in c:
        return f"https://www.parcel2go.com/tracking/{number}"
    if "royal" in c:
        return f"https://www.royalmail.com/track-your-item#/tracking-results/{number}"
    if "evri" in c or "hermes" in c:
        return f"https://www.evri.com/track/parcel/{number}"
    if "dpd" in c:
        return f"https://track.dpd.co.uk/parcels/{number}"
    if "dhl" in c:
        return f"https://www.dhl.com/gb-en/home/tracking.html?tracking-id={number}"
    if "ups" in c:
        return f"https://www.ups.com/track?tracknum={number}"
    if "yodel" in c:
        return f"https://www.yodel.co.uk/tracking/{number}"
    return None


async def _set_stage(sid: str, payload: StageIn) -> Dict:
    if payload.stage not in STAGES:
        raise HTTPException(400, "Unknown stage")
    o = await db.payment_transactions.find_one({"session_id": sid})
    if not o:
        raise HTTPException(404, "Order not found")
    upd = {"fulfilment": payload.stage, f"fulfilment_at.{payload.stage}": _now()}
    if payload.tracking_number is not None:
        upd["tracking_number"] = payload.tracking_number.strip()[:80]
    if payload.carrier is not None:
        upd["carrier"] = payload.carrier.strip()[:60]
    await db.payment_transactions.update_one({"session_id": sid}, {"$set": upd})
    result = {"ok": True, "fulfilment": payload.stage, **{k: upd[k] for k in ("tracking_number", "carrier") if k in upd}}
    if payload.notify and payload.stage in ("dispatched", "collected"):
        to = customer_email_of(o)
        if to:
            num = upd.get("tracking_number") or o.get("tracking_number") or ""
            car = upd.get("carrier") or o.get("carrier") or ""
            link = _tracking_link(car, num) if num else None
            e = html.escape
            if payload.stage == "dispatched":
                body = ("<p>Good news - your order is on its way!</p>"
                        + (f"<p><strong>Tracking:</strong> {e(car + ' ') if car else ''}{e(num)}"
                           + (f" - <a href='{e(link)}'>track your parcel</a>" if link else "") + "</p>" if num else "")
                        + f"<p>Order reference: <strong>{order_ref(o)}</strong></p>"
                        + "<p>Any questions, just reply to this email.</p><p>- The Your Own Print team</p>")
                subject = f"Your order {order_ref(o)} is on its way"
            else:
                body = (f"<p>Your order <strong>{order_ref(o)}</strong> is ready to collect.</p>"
                        "<p>Any questions, just reply to this email.</p><p>- The Your Own Print team</p>")
                subject = f"Your order {order_ref(o)} is ready to collect"
            res = await send_email(to=[to], subject=subject, html=email_wrap(subject, body),
                                   reply_to=await shop_notification_recipient())
            await _log_email(sid, subject, "dispatch", res)
            result["emailed"] = bool(res.get("ok"))
            if not res.get("ok"):
                result["email_error"] = res.get("error")
        else:
            result["emailed"] = False
            result["email_error"] = "No customer email on this order"
    return result


@api_router.post("/admin/orders/{sid}/stage", dependencies=[Depends(require_admin)])
async def set_order_stage(sid: str, payload: StageIn):
    return await _set_stage(sid, payload)


class BulkStageIn(StageIn):
    session_ids: List[str]


@api_router.post("/admin/orders/bulk-stage", dependencies=[Depends(require_admin)])
async def bulk_order_stage(payload: BulkStageIn):
    done, failed = 0, []
    for sid in payload.session_ids[:200]:
        try:
            r = await _set_stage(sid, StageIn(stage=payload.stage, notify=payload.notify))
            done += 1
            if payload.notify and not r.get("emailed"):
                failed.append(sid)
        except HTTPException:
            failed.append(sid)
    return {"done": done, "email_failed": failed}


class NoteIn(BaseModel):
    text: str


@api_router.post("/admin/orders/{sid}/note", dependencies=[Depends(require_admin)])
async def set_order_note(sid: str, payload: NoteIn):
    r = await db.payment_transactions.update_one({"session_id": sid}, {"$set": {"admin_notes": payload.text[:4000], "admin_notes_at": _now()}})
    if not r.matched_count:
        raise HTTPException(404, "Order not found")
    return {"ok": True}


async def _log_email(sid: str, subject: str, kind: str, res: Dict) -> None:
    await db.payment_transactions.update_one({"session_id": sid}, {"$push": {"emails_sent": {
        "at": _now(), "subject": subject[:200], "kind": kind, "ok": bool(res.get("ok")), "error": None if res.get("ok") else str(res.get("error"))[:200]}}})


class EmailIn(BaseModel):
    subject: str
    message: str


@api_router.post("/admin/orders/{sid}/email", dependencies=[Depends(require_admin)])
async def email_order_customer(sid: str, payload: EmailIn):
    o = await db.payment_transactions.find_one({"session_id": sid})
    if not o:
        raise HTTPException(404, "Order not found")
    to = customer_email_of(o)
    if not to:
        raise HTTPException(400, "There's no email address on this order")
    if not payload.message.strip():
        raise HTTPException(400, "Write a message first")
    subject = (payload.subject.strip() or f"About your order {order_ref(o)}")[:200]
    paras = "".join(f"<p>{html.escape(p).replace(chr(10), '<br>')}</p>" for p in payload.message.strip().split("\n\n"))
    body = paras + f"<p style='color:#4b5563;font-size:13px;margin-top:16px'>Order reference: {order_ref(o)} - just reply to this email.</p>"
    res = await send_email(to=[to], subject=subject, html=email_wrap(subject, body), reply_to=await shop_notification_recipient())
    await _log_email(sid, subject, "message", res)
    if not res.get("ok"):
        raise HTTPException(502, f"Email didn't send: {res.get('error')}")
    return {"ok": True, "to": to}


def _order_weight(o: Dict, s: Dict) -> float:
    from server import PRODUCTS
    from routers.delivery import garment_weight_kg
    lines = o.get("items") or [{"product_id": o.get("product_id"), "product_name": o.get("product_name"), "total_quantity": o.get("total_quantity")}]
    kg = 0.0
    for l in lines:
        p = PRODUCTS.get(l.get("product_id")) or {"name": l.get("product_name") or ""}
        kg += garment_weight_kg(p, s) * int(l.get("total_quantity") or 1)
    return round(max(kg, 0.1), 2)


@api_router.get("/admin/orders/shipping.csv", dependencies=[Depends(require_admin)])
async def shipping_csv(ids: str):
    """One row per parcel for Parcel2Go's spreadsheet upload (Smart Send > Import > CSV).
    Parcel2Go asks which column is which the first time and remembers it."""
    from routers.delivery import get_settings
    s = await get_settings()
    sids = [x for x in ids.split(",") if x][:200]
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["Order reference", "Name", "Address line 1", "Address line 2", "Town", "County", "Postcode", "Country",
                "Phone", "Email", "Weight (kg)", "Value (GBP)", "Contents", "Quantity", "Delivery chosen"])
    by_id = {}
    async for o in db.payment_transactions.find({"session_id": {"$in": sids}}):
        by_id[o["session_id"]] = o
    for sid in sids:
        o = by_id.get(sid)
        if not o:
            continue
        d = o.get("delivery") or {}
        a = d.get("address") or {}
        lines = o.get("items") or [{"product_name": o.get("product_name")}]
        contents = "Printed clothing" if len(lines) > 1 else (lines[0].get("product_name") or "Printed clothing")[:60]
        value = o.get("amount_paid") if o.get("amount_paid") is not None else o.get("amount")
        w.writerow([order_ref(o), d.get("name") or "", a.get("line1") or "", a.get("line2") or "", a.get("city") or "",
                    a.get("state") or "", a.get("postal_code") or "", a.get("country") or "GB", d.get("phone") or "",
                    customer_email_of(o) or "", _order_weight(o, s), f"{float(value or 0):.2f}", contents,
                    o.get("total_quantity") or "", d.get("method") or ""])
    return Response(content=buf.getvalue(), media_type="text/csv",
                    headers={"Content-Disposition": f"attachment; filename=parcel2go-{datetime.now().strftime('%Y-%m-%d')}.csv"})


# ---------------------------------------------------------------------------
# Proofs: made in Admin > Proof maker from an order, emailed to the customer
# with an Approve / Ask for changes page (a button, not a bare link, so email
# link-scanners can't approve by just opening it).
# ---------------------------------------------------------------------------
import base64 as _b64
import secrets
import uuid
from urllib.parse import parse_qs

from fastapi import Request
from fastapi.responses import HTMLResponse


def _api_base() -> str:
    from server import _backend_public_url
    return _backend_public_url()


@api_router.get("/admin/orders/{sid}", dependencies=[Depends(require_admin)])
async def get_one_order(sid: str):
    o = await db.payment_transactions.find_one({"session_id": sid})
    if not o:
        raise HTTPException(404, "Order not found")
    o.pop("_id", None)
    o.pop("tracking", None)
    o["ref"] = order_ref(o)
    o["customer_email_resolved"] = customer_email_of(o)
    return o


class ProofIn(BaseModel):
    image: str            # data:image/png;base64,...
    subject: str
    message: str
    label: Optional[str] = None   # e.g. "Gildan hoodie - Black"
    line: Optional[int] = None    # order line it's for - its draft proof is cleared once sent


@api_router.post("/admin/orders/{sid}/send-proof", dependencies=[Depends(require_admin)])
async def send_proof(sid: str, payload: ProofIn):
    from server import _storage_put_async
    o = await db.payment_transactions.find_one({"session_id": sid})
    if not o:
        raise HTTPException(404, "Order not found")
    to = customer_email_of(o)
    if not to:
        raise HTTPException(400, "There's no email address on this order")
    if not payload.image.startswith("data:image/png;base64,") or len(payload.image) > 25_000_000:
        raise HTTPException(400, "The proof image is missing or too big")
    raw = _b64.b64decode(payload.image.split(",", 1)[1])
    token = secrets.token_urlsafe(24)
    path = f"proofs/{sid[-12:]}/{uuid.uuid4().hex}.png"
    await _storage_put_async(path, raw, "image/png")
    view = f"{_api_base()}/api/proofs/{token}"
    e = html.escape
    paras = "".join(f"<p>{e(p).replace(chr(10), '<br>')}</p>" for p in payload.message.strip().split("\n\n") if p.strip())
    body = (paras
            + f"<p style='margin:18px 0'><a href='{view}' style='background:#7bc67e;color:#1a1a1a;font-weight:900;"
              "padding:12px 22px;border-radius:999px;text-decoration:none;display:inline-block'>View &amp; approve your proof</a></p>"
            + "<p style='font-size:13px;color:#4b5563'>Your proof is also attached. Nothing is printed until you approve it - "
              "if you'd like changes, use the button above or just reply to this email.</p>"
            + f"<p style='font-size:13px;color:#4b5563'>Order reference: {order_ref(o)}</p>")
    subject = (payload.subject.strip() or f"Your proof for order {order_ref(o)}")[:200]
    res = await send_email(to=[to], subject=subject, html=email_wrap(subject, body),
                           reply_to=await shop_notification_recipient(),
                           attachments=[{"filename": f"proof-{order_ref(o)}.png", "content": _b64.b64encode(raw).decode()}])
    await _log_email(sid, subject, "proof", res)
    if not res.get("ok"):
        raise HTTPException(502, f"Email didn't send: {res.get('error')}")
    proof = {"token": token, "path": path, "at": _now(), "label": (payload.label or "")[:120], "status": "sent"}
    await db.payment_transactions.update_one({"session_id": sid}, {
        "$push": {"proofs": proof},
        "$set": {"fulfilment": "proof_sent", "fulfilment_at.proof_sent": _now(), "proof_status": "sent"}})
    await db.proof_links.insert_one({"token": token, "session_id": sid, "path": path, "at": _now()})
    if payload.line is not None:
        await _clear_draft(sid, payload.line)
    return {"ok": True, "to": to}


# Draft proofs: made automatically (Admin > Orders > "Make draft proofs") or saved
# from the Proof maker, then checked / moved and sent by the shop. Stored on the
# order as proof_drafts {"<line>": {...}} - artwork is kept as /api/... links, never
# data URLs, so drafts stay small.
class DraftIn(BaseModel):
    line: int
    draft: Dict


async def _clear_draft(sid: str, line: int):
    await db.payment_transactions.update_one({"session_id": sid}, {"$unset": {f"proof_drafts.{int(line)}": ""}})
    o = await db.payment_transactions.find_one({"session_id": sid}, {"proof_drafts": 1})
    if o is not None and not (o.get("proof_drafts") or {}):
        await db.payment_transactions.update_one({"session_id": sid}, {"$unset": {"proof_drafts": ""}})


@api_router.post("/admin/orders/{sid}/proof-draft", dependencies=[Depends(require_admin)])
async def save_proof_draft(sid: str, payload: DraftIn):
    import json as _json
    d = dict(payload.draft or {})
    if len(_json.dumps(d)) > 60_000 or "data:" in _json.dumps(d):
        raise HTTPException(400, "Draft too big - images must be uploaded first")
    d["saved_at"] = _now()
    res = await db.payment_transactions.update_one({"session_id": sid}, {"$set": {f"proof_drafts.{int(payload.line)}": d}})
    if not res.matched_count:
        raise HTTPException(404, "Order not found")
    return {"ok": True}


@api_router.delete("/admin/orders/{sid}/proof-draft/{line}", dependencies=[Depends(require_admin)])
async def delete_proof_draft(sid: str, line: int):
    await _clear_draft(sid, line)
    return {"ok": True}


async def _proof(token: str) -> Dict:
    p = await db.proof_links.find_one({"token": token})
    if not p:
        raise HTTPException(404, "This proof link isn't valid")
    return p


@api_router.get("/proofs/{token}.png")
async def proof_image(token: str):
    from server import _storage_get
    p = await _proof(token)
    data, _ = await asyncio.to_thread(_storage_get, p["path"])
    return Response(content=data, media_type="image/png", headers={"Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff"})


def _page(title: str, inner: str) -> HTMLResponse:
    return HTMLResponse(f"""<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{html.escape(title)} - Your Own Print</title><meta name="robots" content="noindex">
<style>body{{margin:0;font-family:Arial,sans-serif;background:#f8fafc;color:#1a1a1a}} .w{{max-width:640px;margin:0 auto;padding:20px}}
.top{{background:#7bc67e;font-weight:900;padding:14px 20px;font-size:18px}} img{{width:100%;border-radius:12px;border:1px solid #e5e7eb;background:#fff}}
button{{font:inherit;font-weight:900;border:0;border-radius:999px;padding:14px 24px;cursor:pointer;width:100%;margin-top:10px}}
.ok{{background:#7bc67e;color:#1a1a1a}} .ch{{background:#1a1a1a;color:#fff}} textarea{{width:100%;box-sizing:border-box;font:inherit;padding:10px;border-radius:10px;border:1px solid #d1d5db;margin-top:8px}}
.card{{background:#fff;border-radius:16px;padding:18px;margin-top:14px;border:2px solid #dcfce7}}</style></head>
<body><div class="top">Your Own Print</div><div class="w">{inner}</div></body></html>""")


@api_router.get("/proofs/{token}", response_class=HTMLResponse)
async def proof_page(token: str):
    p = await _proof(token)
    o = await db.payment_transactions.find_one({"session_id": p["session_id"]}, {"session_id": 1, "proofs": 1}) or {}
    this = next((x for x in o.get("proofs") or [] if x.get("token") == token), {})
    status = this.get("status")
    done = ("<div class='card'><strong>Thanks - you approved this proof"
            f"{' on ' + this['approved_at'][:10] if this.get('approved_at') else ''}.</strong> We'll get it printed.</div>") if status == "approved" else (
           "<div class='card'><strong>Thanks - we've got your changes</strong> and will send a new proof.</div>" if status == "changes" else "")
    form = "" if status in ("approved",) else f"""
      <form method="post" action="/api/proofs/{token}/approve"><button class="ok">Approve - please print it</button></form>
      <div class="card"><strong>Want something changed?</strong>
        <form method="post" action="/api/proofs/{token}/changes"><textarea name="text" rows="4" maxlength="2000" placeholder="e.g. make the logo a bit smaller, move it 2cm higher" required></textarea>
        <button class="ch">Send my changes</button></form></div>"""
    return _page("Your proof", f"<h2>Your proof - order {order_ref(o)}</h2>"
                 f"<img src='/api/proofs/{token}.png' alt='Your proof'>{done}{form}"
                 "<p style='font-size:13px;color:#4b5563;margin-top:16px'>Colours on screen are a guide. Questions? Email info@yourownprint.co.uk</p>")


async def _proof_update(token: str, status: str, text: str = "") -> Dict:
    p = await _proof(token)
    sid = p["session_id"]
    upd = {"proofs.$.status": status, f"proofs.$.{status}_at": _now(), "proof_status": status}
    if text:
        upd["proofs.$.changes"] = text[:2000]
    await db.payment_transactions.update_one({"session_id": sid, "proofs.token": token}, {"$set": upd})
    o = await db.payment_transactions.find_one({"session_id": sid}) or {}
    shop = await shop_notification_recipient()
    if shop:
        what = "APPROVED" if status == "approved" else "wants changes"
        body = (f"<p>Order <strong>{order_ref(o)}</strong> ({html.escape(customer_email_of(o) or '-')}): the customer <strong>{what}</strong>.</p>"
                + (f"<p><strong>Changes:</strong> {html.escape(text)}</p>" if text else "")
                + f"<p><img src='{_api_base()}/api/proofs/{token}.png' style='max-width:320px;border:1px solid #ddd'></p>")
        await send_email(to=[shop], subject=f"[Proof {what}] {order_ref(o)}", html=email_wrap(f"Proof {what}", body),
                         reply_to=customer_email_of(o))
    return o


@api_router.post("/proofs/{token}/approve", response_class=HTMLResponse)
async def proof_approve(token: str):
    o = await _proof_update(token, "approved")
    return _page("Proof approved", f"<h2>Thank you!</h2><div class='card'>Your proof for order <strong>{order_ref(o)}</strong> is approved. "
                 "We'll print it and let you know when it's on its way.</div>")


@api_router.post("/proofs/{token}/changes", response_class=HTMLResponse)
async def proof_changes(token: str, request: Request):
    form = parse_qs((await request.body()).decode("utf-8", "ignore"))
    text = (form.get("text") or [""])[0].strip()
    if not text:
        return await proof_page(token)
    o = await _proof_update(token, "changes", text)
    return _page("Changes sent", f"<h2>Thanks - got it</h2><div class='card'>We'll make your changes and send a new proof for order "
                 f"<strong>{order_ref(o)}</strong>.</div>")
