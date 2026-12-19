import time

import pytest

from tuta_mail_api.sanitize import html_to_plain_text, sanitize_html


@pytest.mark.parametrize(
    "markup, leaked",
    [
        ("<script>alert(1)</script>", "alert"),
        ("<style>body{color:red}</style>", "color:red"),
        ('<iframe src="https://evil"></iframe>', "iframe"),
        ('<object data="x"></object><embed src="y">', "object"),
        ("<svg><circle onload='x'/></svg>", "svg"),
        ("<math><mi>x</mi></math>", "math"),
        ('<form action="https://evil"><input name="a"><button>go</button></form>', "form"),
        ('<base href="https://evil/">', "base"),
        ('<meta http-equiv="refresh" content="0;url=https://evil">', "meta"),
        ('<link rel="stylesheet" href="https://evil/x.css">', "link"),
        ('<select><option>x</option></select><textarea>y</textarea>', "select"),
        ('<p onclick="steal()">hi</p>', "onclick"),
        ('<a href="javascript:steal()">x</a>', "javascript"),
        ('<img src="data:image/png;base64,AAAA">', "data:"),
    ],
)
def test_dangerous_markup_is_removed(markup, leaked):
    assert leaked not in sanitize_html(f"<div>{markup}safe</div>").html
    assert "safe" in sanitize_html(markup + "safe").html


def test_links_keep_allowed_schemes_and_get_rel():
    html = sanitize_html('<a href="https://ok.example/">a</a><a href="mailto:x@y.z">b</a>').html
    assert 'href="https://ok.example/"' in html
    assert 'href="mailto:x@y.z"' in html
    assert html.count('rel="noopener noreferrer"') == 2


def test_remote_images_are_blocked_by_default():
    result = sanitize_html('<img src="https://t.example/p.gif?u=1&amp;x=2" alt="a>b"><img src="//cdn.example/i.png">')
    assert result.has_remote_images
    assert " src=" not in result.html
    assert 'data-blocked-src="https://t.example/p.gif?u=1&amp;x=2"' in result.html
    assert 'data-blocked-src="//cdn.example/i.png"' in result.html


def test_remote_images_are_kept_when_allowed():
    result = sanitize_html('<img src="https://t.example/p.gif">', allow_remote_images=True)
    assert result.has_remote_images
    assert 'src="https://t.example/p.gif"' in result.html
    assert "data-blocked-src" not in result.html


def test_inline_cid_images_are_not_remote():
    result = sanitize_html('<img src="cid:logo@x">')
    assert not result.has_remote_images
    assert 'src="cid:logo@x"' in result.html


def test_mail_text_cannot_forge_the_blocking_rewrite():
    text = 'src="blocked-0000000000000000:https://x"'
    assert sanitize_html(f"<p>{text}</p><img src='https://y'>").html.count("data-blocked-src") == 1


def test_styles_keep_only_properties_without_urls():
    html = sanitize_html('<p style="color: red; background-image: url(https://t/x.png); position: fixed">x</p>').html
    assert "color:red" in html
    assert "url(" not in html
    assert "position" not in html


def test_plain_text_conversion():
    html = (
        "<style>.a{}</style><script>x()</script><h1>Title</h1><p>One&nbsp;&amp; two</p>"
        "<div>Line<br>break</div><ul><li>a</li><li>b</li></ul><blockquote>q</blockquote>"
        "<p></p><p></p><p></p><table><tr><td>c1</td><td>c2</td></tr></table>"
    )
    assert html_to_plain_text(html) == "Title\nOne & two\nLine\nbreak\na\nb\nq\n\nc1c2"


def test_plain_text_of_empty_body():
    assert html_to_plain_text("") == ""


BYPASS_SOURCES = [
    "\\\\evil.com/a.png",
    "/\\evil.com/a.png",
    "https:\\\\evil.com/a.png",
    "ht&#9;tp://evil.com/a.png",
    "h&#10;ttps://evil.com/a.png",
    " //evil.com/a.png",
    "/track.gif",
]


@pytest.mark.parametrize("src", BYPASS_SOURCES)
def test_every_non_cid_image_is_blocked_by_default(src):
    result = sanitize_html(f'<img src="{src}" alt="x">')
    assert result.has_remote_images
    assert " src=" not in result.html
    assert "data-blocked-src=" in result.html


@pytest.mark.parametrize("src", ["\\\\evil.com/a.png", "/\\evil.com/a.png", "https:\\\\evil.com/a.png", "/track.gif"])
def test_allowed_remote_images_drop_sources_that_are_not_http(src):
    result = sanitize_html(f'<img src="{src}" alt="x">', allow_remote_images=True)
    assert result.has_remote_images
    assert "src=" not in result.html
    assert 'alt="x"' in result.html


def test_allowed_remote_images_keep_http_with_control_characters():
    result = sanitize_html('<img src="ht&#9;tp://evil.com/a.png">', allow_remote_images=True)
    assert result.has_remote_images
    assert 'src="ht\ttp://evil.com/a.png"' in result.html


def test_only_cid_images_are_not_remote():
    result = sanitize_html('<img src="cid:logo@x"><img src="CID:banner@x">')
    assert result.has_remote_images is False
    assert 'src="cid:logo@x"' in result.html and 'src="CID:banner@x"' in result.html
    assert "data-blocked-src" not in result.html


def test_plain_text_hides_head_title_and_comments():
    html = "<html><head><title>T</title><meta x></head><body>A<!-- hidden -->B<br/>C</body></html>"
    assert html_to_plain_text(html) == "AB\nC"


def test_plain_text_survives_an_unclosed_head():
    assert html_to_plain_text("<head><style>x{}</style><body><p>Shown</p>") == "Shown"


def test_plain_text_keeps_stray_angle_brackets_and_crlf():
    assert html_to_plain_text("a < b <<3>>\r\nd  \r\n") == "a < b <<3>>\nd"


@pytest.mark.parametrize("payload", ["<!--" * 25_000, "<" * 100_000])
def test_plain_text_is_linear_on_hostile_markup(payload):
    started = time.perf_counter()
    html_to_plain_text(payload)
    assert time.perf_counter() - started < 0.05
