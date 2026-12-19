from datetime import UTC, datetime

import pytest

from tuta_mail_api.decode import (
    UNDECRYPTABLE_SUBJECT,
    build_folder_tree,
    decode_mail_details,
    decode_summary,
    extract_ref,
    format_address,
    make_message_id,
    parse_message_id,
    sanitize_filename,
    truncate_utf8,
)
from tuta_mail_api.errors import InvalidInputError
from tuta_mail_api.models import FolderKind

from .support import RawFolder


def tree(raws, counts=None):
    return build_folder_tree(raws, lambda raw: raw.name, counts)


def test_extract_ref_accepts_both_id_tuple_shapes():
    assert extract_ref([["L", "E"]]) == ("L", "E")
    assert extract_ref(["L", "E"]) == ("L", "E")
    assert extract_ref([]) is None
    assert extract_ref(None) is None
    assert extract_ref(["L"]) is None


def test_message_id_round_trip():
    assert parse_message_id(make_message_id("Abc-1", "x_Y9")) == ("Abc-1", "x_Y9")


@pytest.mark.parametrize("bad", ["", "abc", ":x", "x:", "a:b:c", "a b:c", "a:" + "x" * 65, "../x:y"])
def test_parse_message_id_rejects_malformed(bad):
    with pytest.raises(InvalidInputError):
        parse_message_id(bad)


def test_format_address():
    assert format_address("Zoë Ångström", "zoe@example.com").formatted == "Zoë Ångström <zoe@example.com>"
    assert format_address("Bob <bob@x.io>", "bob@x.io").model_dump() == {
        "name": "Bob",
        "address": "bob@x.io",
        "formatted": "Bob <bob@x.io>",
    }
    assert format_address("bob@x.io", "bob@x.io").formatted == "bob@x.io"
    assert format_address("Doe, Jane", "j@x.io").formatted == '"Doe, Jane" <j@x.io>'
    assert format_address("", "").formatted == ""


def test_folder_tree_orders_system_then_custom_and_builds_paths():
    folders, labels = tree(
        [
            RawFolder("trash", "3"),
            RawFolder("work", "0", "Work"),
            RawFolder("inbox", "1"),
            RawFolder("receipts", "0", "receipts", parent="work"),
            RawFolder("a-team", "0", "A-Team", parent="work"),
            RawFolder("sent", "2"),
            RawFolder("drafts", "6"),
            RawFolder("spam", "5"),
            RawFolder("archive", "4"),
            RawFolder("lbl-z", "8", "Zeta"),
            RawFolder("lbl-a", "8", "alpha"),
            RawFolder("apple", "0", "Apple"),
        ],
        counts={"inbox": 3, "work": 1},
    )
    assert [f.path for f in folders] == [
        "Inbox", "Sent", "Drafts", "Archive", "Spam", "Trash", "Apple", "Work", "Work/A-Team", "Work/receipts",
    ]
    receipts = next(f for f in folders if f.id == "receipts")
    assert (receipts.parent_id, receipts.depth, receipts.kind, receipts.is_system) == ("work", 1, FolderKind.custom, False)
    inbox = folders[0]
    assert (inbox.kind, inbox.is_system, inbox.unread_count, inbox.entries_list_id) == (FolderKind.inbox, True, 3, "E-inbox")
    assert next(f for f in folders if f.id == "work").unread_count == 1
    assert folders[-1].unread_count == 0
    assert [(label.name, label.is_label, label.parent_id, label.unread_count) for label in labels] == [
        ("alpha", True, None, None),
        ("Zeta", True, None, None),
    ]


def test_folder_tree_tolerates_missing_parents_and_cycles():
    folders, _ = tree(
        [
            RawFolder("orphan", "0", "Orphan", parent="gone"),
            RawFolder("a", "0", "A", parent="b"),
            RawFolder("b", "0", "B", parent="a"),
            RawFolder("self", "0", "Self", parent="self"),
        ]
    )
    by_id = {f.id: f for f in folders}
    assert (by_id["orphan"].parent_id, by_id["orphan"].path) == (None, "Orphan")
    assert (by_id["self"].parent_id, by_id["self"].depth) == (None, 0)
    assert (by_id["a"].parent_id, by_id["a"].path) == (None, "A")
    assert (by_id["b"].parent_id, by_id["b"].path, by_id["b"].depth) == ("a", "A/B", 1)


def test_folder_tree_names_unnamed_custom_folders():
    folders, _ = tree([RawFolder("x1", "0", "")])
    assert folders[0].name == "Folder x1"


def identity_decrypt(key, value):
    return value


def mail_raw(**overrides):
    raw = {
        "99": ["BAG", "M1"],
        "102": "enc-key",
        "105": "Hello",
        "107": "1700000000000",
        "109": "1",
        "111": [{"94": "Alice", "95": "alice@example.com"}],
        "1306": [{"94": "", "95": "me@example.com"}],
        "1307": "2",
        "115": [["F", "f1"], ["F", "f2"]],
        "117": [["CONV", "ce1"]],
        "1465": [["FL", "inbox"], ["FL", "lbl-a"]],
    }
    raw.update(overrides)
    return raw


def test_decode_summary_maps_fields():
    summary = decode_summary(
        mail_raw(), b"mgk", None, decrypt_mail_key_fn=lambda *a: b"k", decrypt_str_fn=identity_decrypt, labels={"lbl-a"}
    )
    assert summary.model_dump() == {
        "id": "BAG:M1",
        "list_id": "BAG",
        "element_id": "M1",
        "folder_id": "inbox",
        "subject": "Hello",
        "sender": {"name": "Alice", "address": "alice@example.com", "formatted": "Alice <alice@example.com>"},
        "first_recipient": {"name": "", "address": "me@example.com", "formatted": "me@example.com"},
        "received_at": datetime(2023, 11, 14, 22, 13, 20, tzinfo=UTC),
        "unread": True,
        "has_attachments": True,
        "attachment_count": 2,
        "e2e": False,
        "recipient_count": 2,
        "conversation_id": "CONV",
        "label_ids": ["lbl-a"],
    }


def test_decode_summary_explicit_folder_and_e2e():
    summary = decode_summary(
        mail_raw(**{"1310": [{"2045": "pq"}], "109": "0", "115": []}),
        b"mgk", None, folder_id="custom", decrypt_mail_key_fn=lambda *a: b"k", decrypt_str_fn=identity_decrypt,
    )
    assert (summary.folder_id, summary.e2e, summary.unread, summary.has_attachments) == ("custom", True, False, False)


def test_decode_summary_without_key_marks_subject():
    summary = decode_summary(mail_raw(), b"mgk", None, decrypt_mail_key_fn=lambda *a: None, decrypt_str_fn=identity_decrypt)
    assert summary.subject == UNDECRYPTABLE_SUBJECT
    assert summary.sender.address == ""
    assert summary.first_recipient is None


def details(container, body):
    recipients = {
        "1279": [{"94": "To One", "95": "to1@x.io"}, {"94": "", "95": ""}],
        "1280": [{"94": "", "95": "cc@x.io"}],
        "1281": [],
    }
    return {container: [{"1286": [recipients], "1288": [body]}]}


def test_decode_mail_details_compressed_body():
    html, to, cc, bcc = decode_mail_details(
        details("1305", {"1276": "aGk="}),
        b"k",
        is_draft=False,
        decrypt_body_fn=lambda key, data: b"Z" + data,
        uncompress_lz4_fn=lambda data: data[1:].upper(),
        decrypt_str_fn=identity_decrypt,
    )
    assert html == "HI"
    assert [a.formatted for a in to] == ["To One <to1@x.io>"]
    assert [a.address for a in cc] == ["cc@x.io"]
    assert bcc == []


def test_decode_mail_details_raw_draft_body():
    html, *_ = decode_mail_details(
        details("1297", {"1275": "aGk="}),
        b"k",
        is_draft=True,
        decrypt_body_fn=lambda key, data: data,
        uncompress_lz4_fn=lambda data: pytest.fail("raw body must not be uncompressed"),
        decrypt_str_fn=identity_decrypt,
    )
    assert html == "hi"


def test_decode_mail_details_empty_body():
    assert decode_mail_details({}, b"k", is_draft=False)[0] == ""


@pytest.mark.parametrize(
    "name, expected",
    [
        ("report.pdf", "report.pdf"),
        ("../../etc/passwd", "passwd"),
        ("C:\\Users\\x\\evil.exe", "evil.exe"),
        ('a"b\r\nc.txt', "a_b_c.txt"),
        ("   ", "attachment"),
        ("..", "attachment"),
        ("résumé.docx", "résumé.docx"),
    ],
)
def test_sanitize_filename(name, expected):
    assert sanitize_filename(name) == expected


def test_truncate_utf8_never_splits_characters():
    assert truncate_utf8("héllo", 100) == ("héllo", False)
    assert truncate_utf8("héllo", 2) == ("h", True)
    assert truncate_utf8("héllo", 3) == ("hé", True)
