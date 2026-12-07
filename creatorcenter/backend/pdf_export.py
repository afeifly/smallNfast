"""
PDF export module using WeasyPrint for high-quality HTML/CSS → PDF rendering.

WeasyPrint supports:
  - Full CSS2/3 (Flexbox-lite, colors, fonts, borders, padding…)
  - @page rules for margins, page numbers, page breaks
  - System fonts + @font-face for CJK via Noto
  - Native table rendering
"""

import os
import re
import json
import markdown
import logging
import base64
import html
from types import SimpleNamespace
import xml.etree.ElementTree as ET
import httpx
import ziamath as zm
from ziafont.fonttypes import BBox as _ZiaBBox
from ziamath.mathfont import MathFont as _ZiaMathFont
from fontTools.ttLib import TTFont as _FTFont, TTCollection as _FTCollection
from fontTools.pens.svgPathPen import SVGPathPen as _SVGPathPen
from fontTools.pens.transformPen import TransformPen as _TransformPen
from fontTools.pens.boundsPen import BoundsPen as _BoundsPen
zm.config.svg2 = False  # Emit direct <path> elements so WeasyPrint renders cleanly without <symbol> artifacts or duplicate IDs

_CJK_FT_DATA = None
_CJK_FT_INITIALIZED = False


class _FontToolsGlyph:
    """
    ziamath-compatible glyph backed by fontTools.
    Supports TTF, OTF, TTC collections, and CID-keyed CFF fonts (such as Ubuntu's
    NotoSansCJK-Regular.ttc), which ziafont cannot load natively.
    """

    def __init__(self, glyph_name: str, math_font, ft_data: dict):
        self._gname = glyph_name
        self.font = math_font
        self._glyph_set = ft_data["glyph_set"]
        self._ft_upm = ft_data["upm"]
        math_upm = math_font.info.layout.unitsperem
        scale_to_math = math_upm / self._ft_upm

        adv, _ = ft_data["hmtx"].get(glyph_name, (self._ft_upm, 0))
        self._advance = adv * scale_to_math

        bp = _BoundsPen(self._glyph_set)
        self._glyph_set[glyph_name].draw(bp)
        if bp.bounds:
            x0, y0, x1, y1 = bp.bounds
            self.bbox = _ZiaBBox(
                xmin=x0 * scale_to_math,
                xmax=x1 * scale_to_math,
                ymin=y0 * scale_to_math,
                ymax=y1 * scale_to_math,
            )
        else:
            self.bbox = _ZiaBBox(0, self._advance, 0, math_upm * 0.8)

        self.path = SimpleNamespace(bbox=self.bbox)
        self.index = 1
        self.id = f"ft_{glyph_name}"

    def advance(self, nextchr=None):
        return self._advance

    def place(self, x: float, y: float, point_size: float):
        scale = point_size / self._ft_upm
        pen = _SVGPathPen(self._glyph_set)
        tpen = _TransformPen(pen, (scale, 0, 0, -scale, x, y))
        self._glyph_set[self._gname].draw(tpen)
        d = pen.getCommands()
        if not d:
            return None
        return ET.Element("path", {"d": d})


def _pick_ttc_cjk_face(ttc: _FTCollection):
    """Prefer the Simplified Chinese (SC) face in a CJK TTC collection, else face 0."""
    for f in ttc.fonts:
        try:
            name_table = f["name"]
            for rec in name_table.names:
                s = rec.toUnicode()
                if "SC" in s or "Simplified" in s:
                    return f
        except Exception:
            continue
    return ttc.fonts[0] if ttc.fonts else None


def _get_cjk_ft_data():
    """Lazily load a CJK font via fontTools (supports TTF, OTF, TTC, and CID-keyed CFF)."""
    global _CJK_FT_DATA, _CJK_FT_INITIALIZED
    if _CJK_FT_INITIALIZED:
        return _CJK_FT_DATA
    _CJK_FT_INITIALIZED = True

    candidates = [
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/opentype/noto/NotoSansCJK.ttc",
        "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/opentype/noto/NotoSansSC-Regular.otf",
        "/usr/share/fonts/truetype/noto/NotoSansSC-Regular.ttf",
        "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
        "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc",
        "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
        "/Library/Fonts/Arial Unicode.ttf",
        "/System/Library/Fonts/STHeiti Medium.ttc",
        "/System/Library/Fonts/PingFang.ttc",
    ]

    for path in candidates:
        if not os.path.exists(path):
            continue
        try:
            if path.lower().endswith(".ttc"):
                ttc = _FTCollection(path)
                ft_font = _pick_ttc_cjk_face(ttc)
                if ft_font is None:
                    continue
            else:
                ft_font = _FTFont(path)

            cmap = ft_font.getBestCmap()
            if not cmap:
                continue
            _CJK_FT_DATA = {
                "font": ft_font,
                "cmap": cmap,
                "glyph_set": ft_font.getGlyphSet(),
                "hmtx": ft_font["hmtx"].metrics,
                "upm": ft_font["head"].unitsPerEm,
            }
            return _CJK_FT_DATA
        except Exception as e:
            print(f"Failed to load CJK fallback font {path}: {e}", flush=True)
            continue

    return None


_ORIG_MATHFONT_GLYPH = _ZiaMathFont.glyph


def _mathfont_glyph_with_cjk_fallback(self, char: str):
    idx = self.glyphindex(char)
    if idx == 0 and ord(char) > 127:
        ft_data = _get_cjk_ft_data()
        if ft_data is not None:
            gname = ft_data["cmap"].get(ord(char))
            if gname and gname in ft_data["glyph_set"]:
                return _FontToolsGlyph(gname, self, ft_data)
    return _ORIG_MATHFONT_GLYPH(self, char)


_ZiaMathFont.glyph = _mathfont_glyph_with_cjk_fallback
from pygments import highlight
from pygments.lexers import get_lexer_by_name, TextLexer
from pygments.formatters import HtmlFormatter
from weasyprint import HTML, CSS
from backend.config import UPLOADS_DIR
from backend.job_manager import update_job_progress

IMAGES_DIR = UPLOADS_DIR / "images"


def _resolve_images(html: str) -> str:
    """
    Two-pass image normalisation for WeasyPrint:

    Pass 1 – Rewrite src="/api/images/<file>" to src="file:///absolute/path"
             so WeasyPrint can load images from disk.

    Pass 2 – Convert HTML presentational attributes (width, height) on every
             <img> tag into inline CSS styles.  WeasyPrint honours CSS but
             largely ignores legacy HTML width/height attributes.

    Supported width values coming from the editor toolbar:
      width="400"    → style="width:400px; max-width:100%; height:auto"
      width="50%"    → style="width:50%;   max-width:100%; height:auto"
    """

    # ── Pass 1: src path rewrite ──────────────────────────────────────────
    def _rewrite_src(m: re.Match) -> str:
        quote = m.group(1)
        filename = m.group(2)
        abs_path = IMAGES_DIR / filename
        if abs_path.exists():
            return f'src={quote}file://{abs_path}{quote}'
        return m.group(0)  # file missing – leave unchanged, don't crash

    html = re.sub(
        r'src=([\'"])(?:/api/images/|/uploads/images/)([^\'"]+)\1',
        _rewrite_src,
        html,
    )

    # ── Pass 2: width/height → inline style ──────────────────────────────
    def _normalise_img(m: re.Match) -> str:
        tag = m.group(0)          # full <img ...> tag

        # Extract user-supplied width (pixels or percent)
        w_match = re.search(r'\bwidth=[\'"]?(\d+%?)[\'"]?', tag)
        h_match = re.search(r'\bheight=[\'"]?(\d+%?)[\'"]?', tag)

        w_val = w_match.group(1) if w_match else None
        h_val = h_match.group(1) if h_match else None

        # Remove old width/height attrs (we'll replace them with CSS instead)
        # Handles: width="400", width='50%', width=400 (unquoted)
        tag = re.sub(r'''\s*\bwidth=(?:"[^"]*"|'[^']*'|\S+)''', '', tag)
        tag = re.sub(r'''\s*\bheight=(?:"[^"]*"|'[^']*'|\S+)''', '', tag)


        # Pull existing style attr if present
        style_match = re.search(r'\bstyle=[\'"]([^\'"]*)[\'"]', tag)
        existing_style = style_match.group(1).rstrip(';') if style_match else ''
        if style_match:
            tag = re.sub(r'\s*\bstyle=[\'"][^\'"]*[\'"]', '', tag)

        # Build new style
        css_parts = []
        if existing_style:
            css_parts.append(existing_style)

        if w_val:
            px = f'{w_val}px' if not w_val.endswith('%') else w_val
            css_parts.append(f'width:{px}')
        css_parts.append('max-width:100%')

        if h_val:
            px = f'{h_val}px' if not h_val.endswith('%') else h_val
            css_parts.append(f'height:{px}')
        else:
            css_parts.append('height:auto')

        new_style = '; '.join(css_parts)

        # Inject style into the tag (before the closing >)
        tag = re.sub(r'\s*/?>$', f' style="{new_style}" />', tag.rstrip())
        return tag

    html = re.sub(r'<img\b[^>]*/?>', _normalise_img, html, flags=re.IGNORECASE)
    return html


def _render_mermaid_charts_in_html(html_string: str) -> str:
    """
    Finds <pre><code class="language-mermaid">...</code></pre> blocks in the HTML,
    extracts the Mermaid code, unescapes it, URL-safe base64 encodes it, fetches a
    WeasyPrint-compatible rendered image (PNG via mermaid.ink/img, avoiding SVG
    <foreignObject> blank-label bugs in WeasyPrint), and embeds it inline.
    """
    pattern = re.compile(
        r'<pre(?:\s+class="[^"]*")?\s*><code\s+class="language-mermaid"\s*>(.*?)</code></pre>',
        re.DOTALL | re.IGNORECASE
    )

    def replacer(match):
        escaped_code = match.group(1)
        mermaid_code = html.unescape(escaped_code).strip()
        if not mermaid_code:
            return match.group(0)

        try:
            payload = json.dumps({
                "code": mermaid_code,
                "mermaid": {"theme": "default"},
            }).encode("utf-8")
            base64_str = base64.urlsafe_b64encode(payload).decode("ascii")

            # Use PNG from mermaid.ink/img so WeasyPrint renders all text labels accurately
            # (WeasyPrint does not support <foreignObject> HTML labels inside Mermaid SVGs).
            img_url = f"https://mermaid.ink/img/{base64_str}?type=png&bgColor=white"
            response = httpx.get(img_url, timeout=15.0, follow_redirects=True)
            content_type = response.headers.get("content-type", "")
            if response.status_code == 200 and content_type.startswith("image/"):
                img_b64 = base64.b64encode(response.content).decode("ascii")
                mime = content_type.split(";")[0].strip()
                return (
                    f'<div class="mermaid-chart">'
                    f'<img src="data:{mime};base64,{img_b64}" alt="Mermaid Diagram" '
                    f'style="display: inline-block; max-width: 100%; height: auto; margin: 0 auto;" />'
                    f'</div>'
                )

            # Fallback to SVG with htmlLabels disabled so WeasyPrint can render native SVG <text>
            svg_payload = json.dumps({
                "code": mermaid_code,
                "mermaid": {"theme": "default", "flowchart": {"htmlLabels": False}},
            }).encode("utf-8")
            svg_b64 = base64.urlsafe_b64encode(svg_payload).decode("ascii")
            svg_url = f"https://mermaid.ink/svg/{svg_b64}"
            svg_resp = httpx.get(svg_url, timeout=15.0, follow_redirects=True)
            if svg_resp.status_code == 200 and svg_resp.text.strip().startswith("<svg"):
                return f'<div class="mermaid-chart">{svg_resp.text.strip()}</div>'
        except Exception as e:
            # Fallback gracefully to raw code on any fetch failure or timeout
            print(f"Failed to fetch/render mermaid chart from mermaid.ink: {e}", flush=True)

        return match.group(0)

    return pattern.sub(replacer, html_string)


# ---------------------------------------------------------------------------
# Font detection
# ---------------------------------------------------------------------------

def _find_font(*paths: str) -> str:
    for p in paths:
        if p and os.path.exists(p):
            return p
    return ""


def _get_font_css(target_lang: str = "en") -> str:
    """
    Build @font-face CSS blocks for regular, bold, italic, bold-italic, and CJK fonts.
    Falls back gracefully when individual weights are missing.
    """
    # --- Latin / sans-serif ---
    regular = _find_font(
        "/System/Library/Fonts/Supplemental/Arial.ttf",
        "/Library/Fonts/Arial.ttf",
        "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
    )
    bold = _find_font(
        "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
        "/Library/Fonts/Arial Bold.ttf",
        "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    )
    italic = _find_font(
        "/System/Library/Fonts/Supplemental/Arial Italic.ttf",
        "/Library/Fonts/Arial Italic.ttf",
        "/usr/share/fonts/truetype/noto/NotoSans-Italic.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Italic.ttf",
    )
    bold_italic = _find_font(
        "/System/Library/Fonts/Supplemental/Arial Bold Italic.ttf",
        "/Library/Fonts/Arial Bold Italic.ttf",
        "/usr/share/fonts/truetype/noto/NotoSans-BoldItalic.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-BoldItalic.ttf",
    )
    # Fall back missing weights to regular
    bold = bold or regular
    italic = italic or regular
    bold_italic = bold_italic or bold or regular

    # --- Monospace ---
    mono_regular = _find_font(
        "/System/Library/Fonts/Supplemental/Courier New.ttf",
        "/Library/Fonts/Courier New.ttf",
        "/usr/share/fonts/truetype/noto/NotoMono-Regular.ttf",
        "/usr/share/fonts/truetype/noto/NotoSansMono-Regular.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
    )
    mono_bold = _find_font(
        "/System/Library/Fonts/Supplemental/Courier New Bold.ttf",
        "/Library/Fonts/Courier New Bold.ttf",
        "/usr/share/fonts/truetype/noto/NotoSansMono-Bold.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationMono-Bold.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf",
    ) or mono_regular

    # --- CJK fallback ---
    cjk = _find_font(
        "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
        "/Library/Fonts/Arial Unicode.ttf",
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/opentype/noto/NotoSansCJK.ttc",
        "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
    )

    def face(family, weight, style, path):
        if not path:
            return ""
        return (
            f"@font-face {{"
            f"  font-family: '{family}';"
            f"  font-weight: {weight};"
            f"  font-style: {style};"
            f"  src: url('file://{path}');"
            f"}}\n"
        )

    css = ""
    css += face("DocSans", "normal", "normal", regular)
    css += face("DocSans", "bold",   "normal", bold)
    css += face("DocSans", "normal", "italic", italic)
    css += face("DocSans", "bold",   "italic", bold_italic)
    css += face("DocMono", "normal", "normal", mono_regular)
    css += face("DocMono", "bold",   "normal", mono_bold)
    
    if cjk:
        css += face("DocCJK", "normal", "normal", cjk)

    return css


# ---------------------------------------------------------------------------
# Master stylesheet
# ---------------------------------------------------------------------------

def _build_css(extra_font_css: str = "", include_cjk: bool = True, orientation: str = "portrait") -> str:
    font_stack = "'DocSans', 'DocCJK', sans-serif" if include_cjk else "'DocSans', sans-serif"
    mono_stack = "'DocMono', 'Courier New', monospace"
    page_size = "A4 landscape" if orientation == "landscape" else "A4"

    return f"""
{extra_font_css}

@page {{
    size: {page_size};
    margin: 20mm 22mm 22mm 22mm;

    @bottom-center {{
        content: "Page " counter(page) " of " counter(pages);
        font-family: {font_stack};
        font-size: 8pt;
        color: #94a3b8;
    }}
}}

/* ── Base ── */
body {{
    font-family: {font_stack};
    font-size: 10.5pt;
    line-height: 1.65;
    color: #334155;
    background: white;
    margin: 0;
    padding: 0;
    word-wrap: break-word;
}}

/* ── Page breaks ── */
.page-break {{ page-break-after: always; }}

/* ── Headings ── */
h1 {{
    font-size: 22pt;
    font-weight: bold;
    color: #0f172a;
    margin: 0 0 10pt 0;
    padding-bottom: 5pt;
    border-bottom: 2px solid #e2e8f0;
    page-break-after: avoid;
}}
h2 {{
    font-size: 16pt;
    font-weight: bold;
    color: #1e293b;
    margin: 14pt 0 7pt 0;
    padding-bottom: 3pt;
    border-bottom: 1px solid #e2e8f0;
    page-break-after: avoid;
}}
h3 {{
    font-size: 13pt;
    font-weight: bold;
    color: #334155;
    margin: 12pt 0 5pt 0;
    page-break-after: avoid;
}}
h4, h5, h6 {{
    font-size: 11pt;
    font-weight: bold;
    color: #475569;
    margin: 10pt 0 4pt 0;
    page-break-after: avoid;
}}

/* ── Paragraphs ── */
p {{
    margin: 0 0 8pt 0;
    orphans: 2;
    widows: 2;
}}

/* ── Links ── */
a {{
    color: #2563eb;
    text-decoration: underline;
}}

/* ── Inline code ── */
code {{
    font-family: {mono_stack};
    font-size: 9pt;
    color: #be185d;
    background: #fdf2f8;
    padding: 1px 4px;
    border-radius: 3px;
}}

/* ── Code blocks ── */
pre {{
    font-family: {mono_stack};
    font-size: 8.5pt;
    line-height: 1.5;
    color: #1e293b;
    background: #f8fafc;
    border: 1px solid #e2e8f0;
    border-left: 3px solid #6366f1;
    border-radius: 4px;
    padding: 8pt 10pt;
    margin: 8pt 0;
    white-space: pre-wrap;
    word-wrap: break-word;
    overflow-wrap: break-word;
    page-break-inside: avoid;
}}
pre code {{
    font-family: {mono_stack};
    font-size: inherit;
    color: inherit;
    background: none;
    padding: 0;
    border: none;
    border-radius: 0;
}}
.code-block-wrapper {{
    margin: 8pt 0;
    border: 1px solid #e2e8f0;
    border-left: 3px solid #6366f1;
    border-radius: 4px;
    background: #f8fafc;
    page-break-inside: avoid;
    overflow: hidden;
}}
.code-block-lang {{
    font-family: {mono_stack};
    font-size: 7.5pt;
    font-weight: bold;
    color: #64748b;
    background: #f1f5f9;
    border-bottom: 1px solid #e2e8f0;
    padding: 2pt 10pt;
    text-transform: uppercase;
    letter-spacing: 0.04em;
}}
.code-block-wrapper .codehilite {{
    margin: 0;
    background: transparent;
}}
.code-block-wrapper .codehilite pre {{
    margin: 0;
    border: none;
    border-radius: 0;
    background: transparent;
    padding: 8pt 10pt;
    font-family: {mono_stack};
    font-size: 8.5pt;
    line-height: 1.5;
    color: #1e293b;
    white-space: pre-wrap;
    word-wrap: break-word;
    overflow-wrap: break-word;
}}
/* Pygments GitHub-light syntax colors */
.codehilite .c, .codehilite .ch, .codehilite .cm, .codehilite .c1, .codehilite .cs {{ color: #6a737d; font-style: italic; }}
.codehilite .cp, .codehilite .cpf {{ color: #d73a49; font-weight: bold; }}
.codehilite .k, .codehilite .kc, .codehilite .kd, .codehilite .kn, .codehilite .kp, .codehilite .kr, .codehilite .kt {{ color: #d73a49; font-weight: bold; }}
.codehilite .o, .codehilite .ow {{ color: #d73a49; }}
.codehilite .s, .codehilite .sa, .codehilite .sb, .codehilite .sc, .codehilite .dl, .codehilite .sd, .codehilite .s2, .codehilite .se, .codehilite .sh, .codehilite .si, .codehilite .sx, .codehilite .sr, .codehilite .s1, .codehilite .ss {{ color: #032f62; }}
.codehilite .m, .codehilite .mb, .codehilite .mf, .codehilite .mh, .codehilite .mi, .codehilite .il, .codehilite .mo {{ color: #005cc5; }}
.codehilite .nf, .codehilite .fm {{ color: #6f42c1; font-weight: bold; }}
.codehilite .nc, .codehilite .nn, .codehilite .ne {{ color: #6f42c1; }}
.codehilite .nb, .codehilite .bp {{ color: #005cc5; }}
.codehilite .na, .codehilite .nd {{ color: #6f42c1; }}
.codehilite .nt {{ color: #22863a; font-weight: bold; }}
.codehilite .nv, .codehilite .vc, .codehilite .vg, .codehilite .vi, .codehilite .vm {{ color: #e36209; }}
.codehilite .gd {{ color: #b31d28; background-color: #ffeef0; }}
.codehilite .gi {{ color: #22863a; background-color: #f0fff4; }}

/* ── Math Formulas ── */
.math-display {{
    display: block;
    margin: 8pt 0;
    text-align: center;
    page-break-inside: avoid;
}}
.math-display svg {{
    max-width: 100%;
    height: auto;
    display: inline-block;
}}
.math-inline {{
    display: inline-block;
    vertical-align: middle;
    line-height: 1;
}}
.math-inline svg {{
    display: inline-block;
    max-width: 100%;
}}
.math-fallback {{
    font-family: {mono_stack};
    font-size: 9pt;
    color: #334155;
    background: #f8fafc;
    padding: 1px 4px;
    border-radius: 3px;
}}

/* ── Blockquote ── */
blockquote {{
    border-left: 3px solid #cbd5e1;
    margin: 8pt 0 8pt 0;
    padding: 4pt 0 4pt 12pt;
    color: #64748b;
    font-style: italic;
}}

/* ── Lists ── */
ul, ol {{
    margin: 0 0 8pt 0;
    padding-left: 18pt;
}}
li {{
    margin-bottom: 2pt;
}}

/* ── Horizontal rule ── */
hr {{
    border: none;
    border-top: 1px solid #e2e8f0;
    margin: 12pt 0;
}}

/* ── Images ── */
img {{
    max-width: 100%;
    height: auto;
    display: block;
    margin: 8pt 0;
    page-break-inside: avoid;
}}


/* ── Tables ── */
table {{
    width: 100%;
    border-collapse: collapse;
    margin: 10pt 0;
    font-size: 9.5pt;
    page-break-inside: auto;
}}
thead {{
    background-color: #1e293b;
    color: white;
}}
thead th {{
    padding: 6pt 8pt;
    font-weight: bold;
    text-align: left;
    border: 1px solid #334155;
    color: white;
}}
tbody tr:nth-child(even) {{
    background-color: #f8fafc;
}}
tbody tr:nth-child(odd) {{
    background-color: #ffffff;
}}
td {{
    padding: 5pt 8pt;
    border: 1px solid #e2e8f0;
    vertical-align: top;
    color: #334155;
}}

/* ── Mermaid Charts ── */
.mermaid-chart {{
    display: block;
    margin: 12pt 0;
    text-align: center;
    page-break-inside: avoid;
}}
.mermaid-chart svg {{
    max-width: 100%;
    height: auto;
}}
"""


# ---------------------------------------------------------------------------
# HTML wrapper
# ---------------------------------------------------------------------------

def _wrap_html(body_html: str, font_css: str, include_cjk: bool = True, orientation: str = "portrait") -> str:
    css = _build_css(font_css, include_cjk, orientation)
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<style>
{css}
</style>
</head>
<body>
{body_html}
</body>
</html>"""


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------

class JobProgressHandler(logging.Handler):
    def __init__(self, job_id: str):
        super().__init__()
        self.job_id = job_id
        # WeasyPrint typically logs steps 1 through 7
        self.step = 0

    def emit(self, record):
        msg = record.getMessage()
        if msg.startswith("Step"):
            self.step += 1
            progress = min(95, int((self.step / 7.0) * 100))
            update_job_progress(self.job_id, progress)

def _generate_pdf(html_string: str, output_path: str, job_id: str = None):
    # Render mermaid diagrams in the HTML prior to compiling to PDF
    html_string = _render_mermaid_charts_in_html(html_string)

    handler = None
    logger = logging.getLogger('weasyprint.progress')
    if job_id:
        handler = JobProgressHandler(job_id)
        logger.setLevel(logging.DEBUG)
        logger.addHandler(handler)

    try:
        HTML(string=html_string).write_pdf(output_path, stylesheets=[CSS(string="")])
    finally:
        if handler:
            logger.removeHandler(handler)

def _render_math_svg(expr: str, inline: bool) -> str:
    """
    Render a LaTeX math expression to inline SVG using ziamath.
    Falls back gracefully to escaped code text if the expression cannot be parsed.
    """
    expr = expr.strip()
    if not expr:
        return ""
    try:
        font_size = 11.5 if inline else 13.0
        math_obj = zm.Latex(expr, inline=inline, size=font_size)
        svg = math_obj.svg()
        if inline:
            yofst = math_obj.getyofst()
            # yofst is negative when the formula descends below the baseline (e.g. subscripts)
            return (
                f'<span class="math-inline" style="vertical-align: {yofst:.2f}px;">'
                f"{svg}"
                f"</span>"
            )
        return f'<span class="math-display">{svg}</span>'
    except Exception as e:
        print(f"Failed to render LaTeX math ({expr[:60]}): {e}", flush=True)
        escaped = html.escape(expr)
        if inline:
            return f'<code class="math-fallback">${escaped}$</code>'
        return f'<div class="math-display"><code class="math-fallback">$${escaped}$$</code></div>'


def _render_code_block_html(code: str, lang: str) -> str:
    """
    Render a fenced code block with Pygments syntax highlighting.
    Mermaid fences are preserved as <pre><code class="language-mermaid">...</code></pre>
    so _render_mermaid_charts_in_html can convert them into SVGs.
    """
    clean_lang = (lang or "").strip().split()[0] if lang and lang.strip() else ""
    if clean_lang.lower() == "mermaid":
        return f'<pre><code class="language-mermaid">{html.escape(code)}</code></pre>'

    try:
        lexer = get_lexer_by_name(clean_lang, stripall=False) if clean_lang else TextLexer()
    except Exception:
        lexer = TextLexer()

    formatter = HtmlFormatter(cssclass="codehilite", nowrap=False)
    highlighted = highlight(code, lexer, formatter)
    lang_header = f'<div class="code-block-lang">{html.escape(clean_lang)}</div>' if clean_lang else ""
    return f'<div class="code-block-wrapper">{lang_header}{highlighted}</div>'


def _preprocess_markdown_for_pdf(md_text: str):
    """
    Extract fenced code blocks (including indented ones inside lists/blockquotes)
    and LaTeX math expressions ($...$, $$...$$, \\(...\\), \\[...\\]) BEFORE running
    Python-Markdown so that:
      1. Indented fenced code blocks are never collapsed into inline <code>.
      2. Code blocks receive Pygments syntax highlighting.
      3. Underscores/asterisks/backslashes inside math are never mangled by Markdown.
      4. Dollar signs inside inline code or fenced code are never treated as math.
    Returns (processed_markdown, block_replacements, inline_replacements).
    """
    block_replacements = {}
    inline_replacements = {}
    code_idx = 0
    math_display_idx = 0
    math_inline_idx = 0

    # ── 1. Extract fenced code blocks (supports ``` and ~~~, optional leading indent) ──
    lines = md_text.split("\n")
    out_lines = []
    i = 0
    fence_open_re = re.compile(r"^([ \t]*)(`{3,}|~{3,})(.*)$")

    while i < len(lines):
        m = fence_open_re.match(lines[i])
        if m:
            indent, fence, info = m.group(1), m.group(2), m.group(3).strip()
            fence_char = fence[0]
            fence_len = len(fence)
            close_re = re.compile(rf"^[ \t]*{re.escape(fence_char)}{{{fence_len},}}[ \t]*$")

            code_lines = []
            i += 1
            while i < len(lines) and not close_re.match(lines[i]):
                raw_line = lines[i]
                # Dedent by opening fence's leading whitespace so indented list code stays clean
                if indent and raw_line.startswith(indent):
                    raw_line = raw_line[len(indent):]
                code_lines.append(raw_line)
                i += 1
            if i < len(lines):
                i += 1  # consume closing fence

            token = f"PDFCODEBLOCKPLACEHOLDER{code_idx}END"
            code_idx += 1
            block_replacements[token] = _render_code_block_html("\n".join(code_lines), info)
            if indent:
                # Keep inside the parent list/blockquote so list numbering is preserved
                out_lines.append(f"{indent}{token}")
            else:
                # Surround with blank lines so Python-Markdown keeps it as a clean block
                out_lines.append("")
                out_lines.append(token)
                out_lines.append("")
            continue

        out_lines.append(lines[i])
        i += 1

    text = "\n".join(out_lines)

    # ── 2. Temporarily protect inline code spans (`...` or ``...``) ──
    inline_code_store = {}
    ic_idx = 0

    def _protect_inline_code(match: re.Match) -> str:
        nonlocal ic_idx
        token = f"PDFINLINECODEPROTECT{ic_idx}END"
        ic_idx += 1
        inline_code_store[token] = match.group(0)
        return token

    text = re.sub(r"(`+)([^\n`]+?)\1", _protect_inline_code, text)

    # ── 3. Extract display math: $$...$$ and \[...\] ──
    def _replace_display_math(match: re.Match) -> str:
        nonlocal math_display_idx
        expr = match.group(1)
        token = f"PDFMATHDISPLAYPLACEHOLDER{math_display_idx}END"
        math_display_idx += 1
        inline_replacements[token] = _render_math_svg(expr, inline=False)
        return token

    # Match $$...$$ (multi-line or single-line)
    text = re.sub(r"(?<!\\)\$\$([\s\S]+?)(?<!\\)\$\$", _replace_display_math, text)
    # Match \[...\]
    text = re.sub(r"\\\[([\s\S]+?)\\\]", _replace_display_math, text)

    # ── 4. Extract inline math: $...$ and \(...\) ──
    def _replace_inline_math(match: re.Match) -> str:
        nonlocal math_inline_idx
        expr = match.group(1)
        token = f"PDFMATHINLINEPLACEHOLDER{math_inline_idx}END"
        math_inline_idx += 1
        inline_replacements[token] = _render_math_svg(expr, inline=True)
        return token

    text = re.sub(r"(?<!\\)\$(?!\s)([^$\n]+?)(?<!\s)(?<!\\)\$", _replace_inline_math, text)
    text = re.sub(r"\\\((.+?)\\\)", _replace_inline_math, text)

    # ── 5. Restore inline code spans so Markdown renders <code>...</code> normally ──
    for token, raw_code in inline_code_store.items():
        text = text.replace(token, raw_code)

    return text, block_replacements, inline_replacements


def _restore_pdf_placeholders(html_str: str, block_replacements: dict, inline_replacements: dict) -> str:
    """Restore pre-rendered code block and math SVG placeholders into converted HTML."""
    for token, replacement in block_replacements.items():
        html_str = html_str.replace(f"<p>{token}</p>", replacement)
        html_str = html_str.replace(token, replacement)

    for token, replacement in inline_replacements.items():
        # If a display math placeholder was the sole content of a <p>, unwrap the <p>
        if token.startswith("PDFMATHDISPLAYPLACEHOLDER"):
            html_str = html_str.replace(f"<p>{token}</p>", f'<div class="math-display">{replacement}</div>')
        html_str = html_str.replace(token, replacement)

    return html_str


def markdown_to_pdf(md_text: str, output_path: str, target_lang: str = "en", job_id: str = None, orientation: str = "portrait") -> str:
    """Convert a Markdown string to a PDF file at output_path."""
    font_css = _get_font_css(target_lang)
    needs_cjk = True

    # Split on custom page-break markers
    parts = re.split(r"\n*---\s*newpage\s*---\n*", md_text)

    html_parts = []
    for i, part in enumerate(parts):
        if not part.strip():
            continue
        processed, block_repl, inline_repl = _preprocess_markdown_for_pdf(part.strip())
        converted = markdown.markdown(
            processed,
            extensions=["tables", "fenced_code", "nl2br"],
        )
        converted = _restore_pdf_placeholders(converted, block_repl, inline_repl)
        if i > 0:
            html_parts.append('<div class="page-break"></div>')
        html_parts.append(converted)

    body_html = _resolve_images("\n".join(html_parts))
    full_html = _wrap_html(body_html, font_css, needs_cjk, orientation)
    _generate_pdf(full_html, output_path, job_id)
    return output_path


def segments_to_pdf(segments, output_path: str, target_lang: str = "en", job_id: str = None, orientation: str = "portrait") -> str:
    """Build a PDF from DOCX segments, including proper table cell rendering."""

    font_css = _get_font_css(target_lang)
    needs_cjk = True

    # ── Group segments into structural blocks ──────────────────────────────
    blocks = []
    current_table_idx = None
    current_table = None
    current_row_idx = None
    current_row = None
    current_col_idx = None
    current_cell = None
    current_cell_para_idx = None

    current_para_idx = None
    current_para = None

    for seg in segments:
        fmt = seg.get("formatting_json", {})
        if isinstance(fmt, str):
            try:
                fmt = json.loads(fmt)
            except Exception:
                fmt = {}

        text = (seg.get("translated_text") or seg.get("source_text", "")).strip()
        if not text:
            continue

        # Escape HTML special characters
        text = (
            text.replace("&", "&amp;")
                .replace("<", "&lt;")
                .replace(">", "&gt;")
        )

        c_type = seg.get("container_type", "paragraph")
        is_heading = c_type == "heading"
        is_cell = c_type in ("table_cell", "header_table_cell", "footer_table_cell")

        # Apply inline formatting
        if fmt.get("bold") and fmt.get("italic"):
            text = f"<strong><em>{text}</em></strong>"
        elif fmt.get("bold"):
            text = f"<strong>{text}</strong>"
        elif fmt.get("italic"):
            text = f"<em>{text}</em>"

        # Heading level from formatting_json
        heading_level = fmt.get("heading_level") or (
            seg.get("style_name", "").lower().replace("heading ", "").strip()
            if "heading" in seg.get("style_name", "").lower()
            else None
        )

        # ── Table cell ──
        if is_cell:
            tbl_idx = seg.get("container_index", 0)
            row_idx = seg.get("table_row", 0)
            col_idx = seg.get("table_col", 0)

            # Flush any open paragraph
            if current_para is not None:
                blocks.append(current_para)
                current_para = None
                current_para_idx = None

            # New table?
            if current_table_idx != tbl_idx:
                if current_table is not None:
                    blocks.append(current_table)
                current_table = {"type": "table", "rows": []}
                current_table_idx = tbl_idx
                current_row_idx = None

            # New row?
            if current_row_idx != row_idx:
                current_row = []
                current_table["rows"].append(current_row)
                current_row_idx = row_idx
                current_col_idx = None

            # New cell?
            if current_col_idx != col_idx:
                current_cell = {"paragraphs": [], "is_header": c_type == "header_table_cell"}
                current_row.append(current_cell)
                current_col_idx = col_idx
                current_cell_para_idx = None

            cell_p_idx = seg.get("container_paragraph_index", 0)
            if not current_cell["paragraphs"] or current_cell_para_idx != cell_p_idx:
                current_cell["paragraphs"].append({"runs": []})
                current_cell_para_idx = cell_p_idx

            current_cell["paragraphs"][-1]["runs"].append(text)

        else:
            # Flush any open table
            if current_table is not None:
                blocks.append(current_table)
                current_table = None
                current_table_idx = None
                current_row = None
                current_row_idx = None
                current_cell = None
                current_col_idx = None

            p_idx = seg.get("paragraph_index", 0)
            if current_para_idx != p_idx:
                if current_para is not None:
                    blocks.append(current_para)

                style = "heading"
                level = 1
                if is_heading and heading_level:
                    try:
                        level = int(heading_level)
                    except (ValueError, TypeError):
                        level = 1
                    style = "heading"
                else:
                    style = "paragraph"

                current_para = {"type": style, "level": level, "runs": []}
                current_para_idx = p_idx

            current_para["runs"].append(text)

    # Flush remaining
    if current_para is not None:
        blocks.append(current_para)
    if current_table is not None:
        blocks.append(current_table)

    # ── Render blocks to HTML ──────────────────────────────────────────────
    html_parts = []
    for b in blocks:
        btype = b.get("type")

        if btype == "heading":
            level = max(1, min(6, b.get("level", 1)))
            content = " ".join(b["runs"]).strip()
            if content:
                html_parts.append(f"<h{level}>{content}</h{level}>")

        elif btype == "paragraph":
            content = " ".join(b["runs"]).strip()
            if content:
                html_parts.append(f"<p>{content}</p>")

        elif btype == "table":
            rows = b.get("rows", [])
            if not rows:
                continue
            html_parts.append("<table>")
            for ri, row in enumerate(rows):
                html_parts.append("<tr>")
                for cell in row:
                    tag = "th" if cell.get("is_header") else "td"
                    para_texts = []
                    for para in cell["paragraphs"]:
                        t = " ".join(para["runs"]).strip()
                        if t:
                            para_texts.append(t)
                    cell_content = " ".join(para_texts)
                    html_parts.append(f"<{tag}>{cell_content}</{tag}>")
                html_parts.append("</tr>")
            html_parts.append("</table>")

    body_html = _resolve_images("\n".join(html_parts))
    full_html = _wrap_html(body_html, font_css, needs_cjk, orientation)
    _generate_pdf(full_html, output_path, job_id)
    return output_path

