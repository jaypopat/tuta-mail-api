from dataclasses import replace

from tuta_mail_api.cache import MailCache
from tuta_mail_api.models import FolderTree, MessagePageResponse

from .support import make_settings


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


def page(name="Inbox"):
    return MessagePageResponse(folder_id="f", folder_name=name, items=[], next_cursor=None, has_more=False, cached=False)


def make_cache(**overrides):
    clock = Clock()
    return MailCache(replace(make_settings(), **overrides), clock=clock), clock


def test_new_generation_clears_every_bucket():
    cache, _ = make_cache()
    cache.sync_generation(1)
    cache.put_folders(FolderTree([], []))
    cache.put_page(("E", None, 50, False), page())
    cache.put_raw_header(("L", "M"), {"99": ["L", "M"]})
    cache.put_attachments(("L", "M"), [])
    cache.sync_generation(1)
    assert cache.get_raw_header(("L", "M")) is not None
    cache.sync_generation(2)
    assert cache.get_folders() is None
    assert cache.get_page(("E", None, 50, False)) is None
    assert cache.get_raw_header(("L", "M")) is None
    assert cache.get_attachments(("L", "M")) is None


def test_folders_and_pages_expire_on_their_ttl():
    cache, clock = make_cache(folder_cache_ttl=60, page_cache_ttl=30)
    cache.put_folders(FolderTree([], []))
    cache.put_page(("E", None, 50, False), page())
    clock.now += 29.9
    assert cache.get_page(("E", None, 50, False)) is not None
    clock.now += 0.1
    assert cache.get_page(("E", None, 50, False)) is None
    assert cache.get_folders() is not None
    clock.now += 30
    assert cache.get_folders() is None


def test_headers_are_lru_bounded():
    cache, _ = make_cache(max_cached_headers=2)
    cache.put_raw_header(("L", "1"), {"n": 1})
    cache.put_raw_header(("L", "2"), {"n": 2})
    assert cache.get_raw_header(("L", "1")) == {"n": 1}
    cache.put_raw_header(("L", "3"), {"n": 3})
    assert cache.get_raw_header(("L", "2")) is None
    assert cache.get_raw_header(("L", "1")) == {"n": 1}


def test_headers_expire_on_their_ttl():
    cache, clock = make_cache(header_cache_ttl=60)
    cache.put_raw_header(("L", "M"), {"109": "1"})
    clock.now += 59.9
    assert cache.get_raw_header(("L", "M")) == {"109": "1"}
    clock.now += 0.1
    assert cache.get_raw_header(("L", "M")) is None


def test_invalidate_folder_drops_only_that_folders_pages():
    cache, _ = make_cache()
    cache.put_page(("A", None, 50, False), page("A"))
    cache.put_page(("A", "cur", 50, True), page("A"))
    cache.put_page(("B", None, 50, False), page("B"))
    cache.invalidate_folder("A")
    assert cache.get_page(("A", None, 50, False)) is None
    assert cache.get_page(("A", "cur", 50, True)) is None
    assert cache.get_page(("B", None, 50, False)).folder_name == "B"


def test_clear_empties_without_changing_generation():
    cache, _ = make_cache()
    cache.sync_generation(5)
    cache.put_raw_header(("L", "M"), {})
    cache.clear()
    assert cache.get_raw_header(("L", "M")) is None
    assert cache.generation == 5
