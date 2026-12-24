"""
Proof maker (admin) - /admin/proof/*

Lets admin mock up a customer's logo on any catalogue product + colour and
download a watermarked proof. The browser builds the proof on a <canvas>, and
a canvas can only be exported if the garment photo is CORS-readable - supplier
CDNs (and possibly R2) aren't, so the photo is fetched here and passed through.

The photo endpoint only ever fetches the photo that belongs to a real product
and colour - never a caller-supplied URL - so it can't be used as an open proxy.
"""
from __future__ import annotations

import json
import logging
import re
from pathlib import Path
from typing import Dict, Optional

import httpx
from fastapi import Depends, HTTPException, Response

from deps import api_router, require_admin

# Supplier CDNs block obvious bots (see CLAUDE.md), so look like a browser.
_BROWSER_HEADERS = {
    "User-Agent": ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                   "(KHTML, like Gecko) Chrome/126.0 Safari/537.36"),
    "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
    "Referer": "https://www.yourownprint.co.uk/",
}
_MAX_BYTES = 10_000_000


def _get_product(pid: str) -> Dict:
    from server import PRODUCTS  # local import avoids a cycle
    p = PRODUCTS.get(pid)
    if not p:
        raise HTTPException(404, "Product not found")
    return p


def _colour_photos(p: Dict) -> Dict[str, str]:
    """Colour name -> photo URL. Designer photos (set per colour in admin) win
    over the supplier's per-colour photos, as they're chosen for mock-ups."""
    out: Dict[str, str] = {}
    for c in p.get("colors") or []:
        if isinstance(c, dict) and c.get("name") and c.get("image"):
            out[c["name"]] = c["image"]
    for name, url in (p.get("designer_images_by_colour") or {}).items():
        if name and url:
            out[name] = url
    return out


_BACKS: Optional[Dict] = None


def _back_photo(p: Dict, colour: str) -> str:
    """Photo of the BACK in this colour: one uploaded in Admin > Designer products,
    else PenCarrie's (backend/data/pencarrie_back_photos.json, from their product
    export: style -> {base, c: {colour: file or full URL}}). "" if there isn't one."""
    global _BACKS
    own = (p.get("designer_images_by_colour_back") or {}).get(colour)
    if own:
        return own
    if _BACKS is None:
        try:
            _BACKS = json.loads((Path(__file__).resolve().parent.parent / "data" / "pencarrie_back_photos.json").read_text())
            for k in list(_BACKS):  # SOL'S "04770" is "4770" on the site
                if k.startswith("0") and k.lstrip("0"):
                    _BACKS.setdefault(k.lstrip("0"), _BACKS[k])
        except Exception as e:
            logging.warning(f"PenCarrie back photos unavailable: {e}")
            _BACKS = {}
    if (p.get("source") or p.get("_source")) == "ralawise":
        return p.get("designer_image_back") or ""
    st = _BACKS.get(str(p.get("source_sku") or p.get("sku") or p.get("id") or "").upper()) or {}
    fn = (st.get("c") or {}).get((colour or "").strip().lower())
    if not fn:
        return p.get("designer_image_back") or ""
    return fn if fn.startswith("http") else st["base"] + fn


def _size_widths(p: Dict) -> Dict[str, int]:
    """Roughly how wide each size is, armpit to armpit, in cm - to show print sizes
    in proportion on the proof. Half the chest it's made to fit, plus 5cm for
    hoodies and sweatshirts (cut looser). Only a guide: admin can type the real one."""
    loose = 5 if re.search(r"hood|sweat|fleece|jacket|softshell|jumper", str(p.get("name") or ""), re.I) else 0
    out: Dict[str, int] = {}
    for row in p.get("size_guide_table") or []:
        if not isinstance(row, dict) or not row.get("size"):
            continue
        for k, v in row.items():
            nums = [float(n) for n in re.findall(r"\d+(?:\.\d+)?", str(v))]
            if "chest" in str(k).lower() and "inch" in str(k).lower() and nums and 15 <= max(nums) <= 80:
                out[str(row["size"])] = round(max(nums) * 2.54 / 2 + loose)
                break
    return out


@api_router.get("/admin/proof/product/{pid}", dependencies=[Depends(require_admin)])
async def proof_product(pid: str):
    from server import DEFAULT_PRINT_AREA
    p = _get_product(pid)
    photos = _colour_photos(p)
    colours = []
    for c in p.get("colors") or []:
        if isinstance(c, dict) and c.get("name"):
            colours.append({"name": c["name"], "hex": c.get("hex") or "", "has_photo": c["name"] in photos})
    return {
        "id": p["id"],
        "name": p.get("name") or "",
        "brand": p.get("brand") or "",
        "sku": p.get("sku") or p.get("source_sku") or "",
        "colors": colours,
        "sizes": [str(x) for x in (p.get("sizes") or [])],
        "size_widths": _size_widths(p),
        "print_area": p.get("designer_print_area") or DEFAULT_PRINT_AREA,
    }


@api_router.get("/admin/proof/photo/{pid}", dependencies=[Depends(require_admin)])
async def proof_photo(pid: str, colour: Optional[str] = "", side: str = "front"):
    """The garment photo for a product (and colour, if it has one), as image bytes."""
    p = _get_product(pid)
    url = _back_photo(p, colour or "") if side == "back" else (_colour_photos(p).get(colour) if colour else None) or p.get("designer_image") or p.get("image") or ""
    if not url.startswith(("http://", "https://")):
        raise HTTPException(404, "This product has no photo to use")
    try:
        async with httpx.AsyncClient(timeout=15, follow_redirects=True) as client:
            resp = await client.get(url, headers=_BROWSER_HEADERS)
            resp.raise_for_status()
    except httpx.HTTPError:
        raise HTTPException(502, "Couldn't fetch the product photo from the supplier")
    content_type = resp.headers.get("content-type", "").split(";")[0].strip()
    if not content_type.startswith("image/") or len(resp.content) > _MAX_BYTES:
        raise HTTPException(502, "The product photo isn't a usable image")
    return Response(content=resp.content, media_type=content_type,
                    headers={"Cache-Control": "private, max-age=3600"})
