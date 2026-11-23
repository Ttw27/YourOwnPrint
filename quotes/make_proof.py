#!/usr/bin/env python3
"""Artwork proof: an editable page with the customer's logo on each garment photo.

    python3 quotes/make_proof.py quotes/proofs/<job>/proof.json

Opens <job>/proof.html in the browser. On that page: drag a logo to move it, use the
slider under each garment to size it, type a comment if the customer asked for something
specific, then press "Save as PDF" (Chrome: Destination > Save as PDF). Positions and
comments are remembered in that browser. The page is self-contained, so it can be kept
or sent as it is.

proof.json (paths relative to the json file):
{
  "number": "001", "date": "2026-11-23", "client": "Ekojoe",
  "logo": "logo.webp",                       # PNG/WebP with transparency
  "items": [
    {"garment": "Fruit of the Loom Classic Hooded Sweatshirt", "code": "SS14", "colour": "Bottle Green",
     "photo": "hoodie.jpg", "logo_at": [50, 42, 24]}    # starting centre x %, centre y %, width % of the photo
  ]
}
"""
import base64
import datetime as dt
import html
import io
import json
import subprocess
import sys
from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent


def esc(s) -> str:
    return html.escape(str(s or ""))


def b64_png(im: Image.Image) -> str:
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return base64.b64encode(buf.getvalue()).decode()


def b64_jpeg(path: Path) -> str:
    buf = io.BytesIO()
    Image.open(path).convert("RGB").save(buf, "JPEG", quality=90)
    return base64.b64encode(buf.getvalue()).decode()


def build_html(job: dict, base: Path, co: dict) -> str:
    logo = Image.open(base / job["logo"]).convert("RGBA")
    logo = logo.crop(logo.getbbox())
    logo.thumbnail((1200, 1200))
    logo_b64 = b64_png(logo)
    date = dt.date.fromisoformat(job["date"])
    number = f'YOP-P-{date.year}-{job["number"]}'
    brand = base64.b64encode((HERE / co["logo"]).read_bytes()).decode()

    cards = []
    for i, it in enumerate(job["items"]):
        x, y, w = it.get("logo_at") or [50, 42, 30]
        cards.append(f"""
      <div class="card" data-i="{i}" data-x="{x}" data-y="{y}" data-w="{w}">
        <div class="ph"><img class="garm" src="data:image/jpeg;base64,{b64_jpeg(base / it['photo'])}" draggable="false">
          <img class="logo" src="data:image/png;base64,{logo_b64}" draggable="false"></div>
        <div class="ctl"><span>Logo size</span><input type="range" min="8" max="75" step="0.5"></div>
        <h3>{esc(it['garment'])}</h3>
        <dl><dt>Code</dt><dd>{esc(it.get('code'))}</dd><dt>Colour</dt><dd>{esc(it['colour'])}</dd></dl>
        <textarea placeholder="Comment for this garment (optional) - only shows on the PDF if filled in"></textarea>
        <div class="cmt"></div>
      </div>""")

    return f"""<!doctype html><html><head><meta charset="utf-8"><title>Proof {number} - {esc(job['client'])}</title>
<style>
  @page {{ size: A4 landscape; margin: 10mm 12mm; }}
  :root {{ --accent: {co['accent']}; --ink: #1d1d1f; --muted: #6b6b70; --line: #e6e6e9; }}
  * {{ box-sizing: border-box; }}
  body {{ margin: 0; font: 13px/1.4 -apple-system, "Helvetica Neue", Helvetica, Arial, sans-serif; color: var(--ink); background: #f4f4f6; }}
  .bar {{ position: sticky; top: 0; z-index: 5; display: flex; gap: 12px; align-items: center; padding: 10px 16px;
          background: var(--ink); color: #fff; font-size: 13px; }}
  .bar b {{ font-size: 14px; }} .bar span {{ color: #c9c9cf; flex: 1; }}
  .bar button {{ font: inherit; font-weight: 700; border: 0; border-radius: 6px; padding: 8px 14px; cursor: pointer; }}
  .bar .save {{ background: var(--accent); color: #fff; }} .bar .reset {{ background: #3a3a3e; color: #fff; }}
  .page {{ width: 297mm; min-height: 210mm; margin: 16px auto; padding: 10mm 12mm; background: #fff; box-shadow: 0 2px 14px rgba(0,0,0,.08); }}
  .top {{ display: flex; justify-content: space-between; align-items: flex-end; padding-bottom: 3mm; border-bottom: 3px solid var(--accent); }}
  .top img {{ height: 10mm; }}
  .top h1 {{ margin: 0; font-size: 18pt; letter-spacing: .12em; font-weight: 800; text-align: right; }}
  .top .meta {{ text-align: right; color: var(--muted); font-size: 8.6pt; }} .top .meta b {{ color: var(--ink); }}
  .row {{ display: grid; grid-template-columns: 1fr 1fr 1fr 52mm; gap: 4mm; margin-top: 4mm; font-size: 8.6pt; }}
  .card {{ border: 1px solid var(--line); border-radius: 3mm; overflow: hidden; break-inside: avoid; }}
  .ph {{ position: relative; background: #fff; touch-action: none; }}
  .ph .garm {{ width: 100%; display: block; user-select: none; }}
  .ph .logo {{ position: absolute; transform: translate(-50%, -50%); cursor: move; user-select: none; opacity: .96; }}
  .ph .logo:hover {{ outline: 1px dashed rgba(255,255,255,.7); }}
  .ph::after {{ content: "PROOF"; position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; pointer-events: none;
               font-size: 44pt; font-weight: 800; letter-spacing: .2em; color: rgba(0,0,0,.045); transform: rotate(-30deg); }}
  .ctl {{ display: flex; gap: 8px; align-items: center; padding: 6px 3mm; background: #f7f7f8; border-top: 1px solid var(--line); color: var(--muted); }}
  .ctl input {{ flex: 1; accent-color: var(--accent); }}
  .card h3 {{ margin: 0; padding: 2.2mm 3mm 1mm; font-size: 9.4pt; border-top: 1px solid var(--line); }}
  dl {{ margin: 0; padding: 0 3mm 2.5mm; display: grid; grid-template-columns: 13mm 1fr; gap: .3mm 2mm; }}
  dt {{ color: var(--muted); }} dd {{ margin: 0; font-weight: 600; }}
  textarea {{ display: block; width: calc(100% - 6mm); margin: 0 3mm 3mm; min-height: 44px; font: inherit; padding: 6px;
              border: 1px dashed #c9c9cf; border-radius: 4px; resize: vertical; }}
  .cmt {{ display: none; margin: 0 3mm 3mm; padding: 2mm 2.5mm; background: #fff8e6; border-left: 3px solid #f0b429; border-radius: 2px; white-space: pre-wrap; }}
  .side {{ display: flex; flex-direction: column; gap: 4mm; }}
  .box {{ border: 1px solid var(--line); border-radius: 3mm; padding: 3mm; }}
  .box h4 {{ margin: 0 0 1.5mm; font-size: 9.4pt; }}
  .art img {{ width: 100%; border-radius: 2mm; display: block; background: #28282c; padding: 3mm; }}
  .check ul {{ margin: 0; padding-left: 4mm; }} .check li {{ margin: .6mm 0; }}
  .approve {{ background: var(--ink); color: #fff; border: 0; }} .approve p {{ margin: 0; color: #d0d0d5; }}
  .foot {{ margin-top: 3mm; text-align: center; color: var(--muted); font-size: 7pt; }}
  @media print {{
    body {{ background: #fff; -webkit-print-color-adjust: exact; print-color-adjust: exact; }}
    .bar, .ctl, textarea {{ display: none !important; }}
    .page {{ width: auto; min-height: 0; margin: 0; padding: 0; box-shadow: none; }}
    .cmt.has {{ display: block; }}
    .ph .logo:hover {{ outline: 0; }}
  }}
</style></head><body>
  <div class="bar"><b>Proof editor</b>
    <span>Drag a logo to move it · slider to resize · add a comment if needed · then Save as PDF (choose "Save as PDF" as the printer)</span>
    <button class="reset" onclick="resetAll()">Reset</button><button class="save" onclick="window.print()">Save as PDF</button></div>
  <div class="page">
  <div class="top">
    <div><img src="data:image/png;base64,{brand}"></div>
    <div><h1>ARTWORK PROOF</h1>
      <div class="meta">For <b>{esc(job['client'])}</b> · Proof <b>{number}</b> · {date.strftime('%-d %B %Y')}</div></div>
  </div>
  <div class="row">
    {''.join(cards)}
    <div class="side">
      <div class="box art"><h4>Your artwork</h4><img src="data:image/png;base64,{logo_b64}"></div>
      <div class="box check"><h4>Please check</h4><ul>
        <li>Spelling and wording</li><li>Logo size and position</li><li>Garment and colour</li></ul></div>
      <div class="box approve"><h4>Happy with it?</h4>
        <p>Reply "approved" to {esc(co['email'])}, or tell us what to change. Nothing is printed until you approve.</p></div>
    </div>
  </div>
  <div class="foot">Mock-up for guidance only: on-screen colours may differ from the finished garment.
    {esc(co['trading_name'])} · {esc(co['legal_name'])} · {esc(co['website'])}</div>
  </div>
<script>
  const KEY = "yop-proof-{number}";
  let saved = {{}};
  try {{ saved = JSON.parse(localStorage.getItem(KEY) || "{{}}"); }} catch (e) {{}}
  const store = () => {{ try {{ localStorage.setItem(KEY, JSON.stringify(saved)); }} catch (e) {{}} }};

  document.querySelectorAll(".card").forEach(card => {{
    const i = card.dataset.i, logo = card.querySelector(".logo"), ph = card.querySelector(".ph");
    const range = card.querySelector("input"), ta = card.querySelector("textarea"), cmt = card.querySelector(".cmt");
    const start = {{ x: +card.dataset.x, y: +card.dataset.y, w: +card.dataset.w, c: "" }};
    let s = Object.assign({{}}, start, saved[i] || {{}});
    const draw = () => {{
      logo.style.left = s.x + "%"; logo.style.top = s.y + "%"; logo.style.width = s.w + "%";
      range.value = s.w; ta.value = s.c; cmt.textContent = s.c; cmt.classList.toggle("has", !!s.c.trim());
      saved[i] = s; store();
    }};
    card.reset = () => {{ s = Object.assign({{}}, start); draw(); }};
    range.addEventListener("input", () => {{ s.w = +range.value; draw(); }});
    ta.addEventListener("input", () => {{ s.c = ta.value; draw(); }});
    logo.addEventListener("pointerdown", e => {{
      e.preventDefault(); logo.setPointerCapture(e.pointerId);
      const r = ph.getBoundingClientRect(), ox = e.clientX, oy = e.clientY, sx = s.x, sy = s.y;
      const move = ev => {{
        s.x = Math.min(95, Math.max(5, sx + (ev.clientX - ox) / r.width * 100));
        s.y = Math.min(95, Math.max(5, sy + (ev.clientY - oy) / r.height * 100)); draw();
      }};
      const up = () => {{ logo.removeEventListener("pointermove", move); logo.removeEventListener("pointerup", up); }};
      logo.addEventListener("pointermove", move); logo.addEventListener("pointerup", up);
    }});
    draw();
  }});
  function resetAll() {{ document.querySelectorAll(".card").forEach(c => c.reset()); }}
</script>
</body></html>"""


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    src = Path(sys.argv[1]).resolve()
    job = json.loads(src.read_text())
    co = json.loads((HERE / "company.json").read_text())
    out = src.parent / f"proof-{job['client'].lower().replace(' ', '-')}.html"
    out.write_text(build_html(job, src.parent, co))
    subprocess.run(["open", str(out)], check=False)
    print(out)


if __name__ == "__main__":
    main()
