import re
import secrets
from dataclasses import dataclass
from html.parser import HTMLParser

import nh3

_DROP_WITH_CONTENT = {"script", "style", "iframe", "object", "embed", "svg", "math", "select", "textarea", "title"}
_DANGEROUS = _DROP_WITH_CONTENT | {"form", "input", "button", "base", "meta", "link"}
_EXTRA_TAGS = {"font", "tfoot", "address"}
ALLOWED_TAGS = (nh3.ALLOWED_TAGS | _EXTRA_TAGS) - _DANGEROUS

_LAYOUT_ATTRIBUTES = {"align", "valign", "width", "height", "bgcolor", "dir", "lang", "title", "style"}
ALLOWED_ATTRIBUTES: dict[str, set[str]] = {
    **{tag: set(attrs) for tag, attrs in nh3.ALLOWED_ATTRIBUTES.items()},
    "*": _LAYOUT_ATTRIBUTES,
    "a": {"href", "hreflang", "name"},
    "img": {"src", "alt", "width", "height", "align", "border"},
    "font": {"color", "face", "size"},
    "table": {"align", "summary", "border", "cellpadding", "cellspacing"},
    "td": {"align", "colspan", "rowspan", "headers", "nowrap"},
    "th": {"align", "colspan", "rowspan", "headers", "scope", "nowrap"},
}

ALLOWED_STYLE_PROPERTIES = {
    "color", "background-color", "font", "font-family", "font-size", "font-style", "font-weight",
    "line-height", "letter-spacing", "text-align", "text-decoration", "text-indent", "text-transform",
    "vertical-align", "white-space", "word-break", "word-wrap", "direction",
    "margin", "margin-top", "margin-right", "margin-bottom", "margin-left",
    "padding", "padding-top", "padding-right", "padding-bottom", "padding-left",
    "border", "border-top", "border-right", "border-bottom", "border-left",
    "border-color", "border-style", "border-width", "border-collapse", "border-spacing", "border-radius",
    "width", "height", "max-width", "min-width", "max-height", "min-height", "display",
}
URL_SCHEMES = {"http", "https", "mailto", "cid"}
_URL_NOISE = re.compile(r"[\x00-\x20\x7f]+")


@dataclass(frozen=True)
class SanitizedHtml:
    html: str
    has_remote_images: bool


def sanitize_html(raw_html: str, allow_remote_images: bool = False) -> SanitizedHtml:
    marker = f"blocked-{secrets.token_hex(8)}:"
    found_remote = False

    def attribute_filter(tag: str, attr: str, value: str) -> str | None:
        nonlocal found_remote
        if tag != "img" or attr != "src":
            return value
        url = _URL_NOISE.sub("", value).lower()
        if not url or url.startswith("cid:"):
            return value
        found_remote = True
        if not allow_remote_images:
            return marker + value
        return value if url.startswith(("http://", "https://")) else None

    cleaned = nh3.clean(
        raw_html,
        tags=ALLOWED_TAGS,
        clean_content_tags=_DROP_WITH_CONTENT,
        attributes=ALLOWED_ATTRIBUTES,
        attribute_filter=attribute_filter,
        url_schemes=URL_SCHEMES,
        filter_style_properties=ALLOWED_STYLE_PROPERTIES,
        link_rel="noopener noreferrer",
    )
    if found_remote and not allow_remote_images:
        cleaned = cleaned.replace(f'src="{marker}', 'data-blocked-src="')
    return SanitizedHtml(html=cleaned, has_remote_images=found_remote)


_HIDDEN = {"script", "style", "head", "title"}
_BLOCKS = {"p", "div", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "table"}
# A "<" that cannot open a tag is text, but HTMLParser emits each one as its own data event.
_STRAY_LT = re.compile(r"<(?![A-Za-z/!?])")
_STRAY_LT_STANDIN = "\ue000"
_TRAILING_SPACE = re.compile(r"[ \t]+\n")
_BLANK_RUN = re.compile(r"\n{3,}")


class _TextExtractor(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self._hidden = dict.fromkeys(_HIDDEN, 0)

    def handle_starttag(self, tag: str, attrs: list) -> None:
        if tag in _HIDDEN:
            self._hidden[tag] += 1
        elif tag == "body":
            self._hidden["head"] = self._hidden["title"] = 0
        elif tag == "br":
            self.parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        if tag in _HIDDEN:
            self._hidden[tag] = max(0, self._hidden[tag] - 1)
        elif tag in _BLOCKS:
            self.parts.append("\n")

    def handle_data(self, data: str) -> None:
        if not any(self._hidden.values()):
            self.parts.append(data)


def html_to_plain_text(html: str) -> str:
    extractor = _TextExtractor()
    extractor.feed(_STRAY_LT.sub(_STRAY_LT_STANDIN, html))
    extractor.close()
    text = "".join(extractor.parts).replace(_STRAY_LT_STANDIN, "<")
    text = text.replace("\r\n", "\n").replace("\xa0", " ")
    text = _TRAILING_SPACE.sub("\n", text)
    return _BLANK_RUN.sub("\n\n", text).strip()
