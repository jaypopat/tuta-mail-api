import base64
import logging
import re
import unicodedata
from collections.abc import Callable, Collection, Iterable, Mapping
from datetime import UTC, datetime
from typing import Any, Protocol

from .errors import InvalidInputError
from .models import SYSTEM_KINDS, Address, Folder, FolderKind, MessageSummary

log = logging.getLogger(__name__)

_ID = re.compile(r"[A-Za-z0-9_-]{1,64}")

FOLDER_KIND_BY_TYPE: dict[str, FolderKind] = {
    "0": FolderKind.custom,
    "1": FolderKind.inbox,
    "2": FolderKind.sent,
    "3": FolderKind.trash,
    "4": FolderKind.archive,
    "5": FolderKind.spam,
    "6": FolderKind.drafts,
    "7": FolderKind.all,
    "8": FolderKind.label,
    "9": FolderKind.imported,
    "10": FolderKind.scheduled,
}
SYSTEM_FOLDER_NAMES: dict[FolderKind, str] = {
    FolderKind.inbox: "Inbox",
    FolderKind.sent: "Sent",
    FolderKind.drafts: "Drafts",
    FolderKind.archive: "Archive",
    FolderKind.spam: "Spam",
    FolderKind.trash: "Trash",
    FolderKind.all: "All",
    FolderKind.imported: "Imported",
    FolderKind.scheduled: "Scheduled",
}
_ROOT_RANK = {kind: rank for rank, kind in enumerate((*SYSTEM_KINDS, FolderKind.all, FolderKind.imported, FolderKind.scheduled))}

UNDECRYPTABLE_SUBJECT = "(unable to decrypt)"


def extract_ref(value: Any) -> tuple[str, str] | None:
    """An IdTuple given as [[listId, elemId]] or [listId, elemId]."""
    if isinstance(value, list) and value:
        first = value[0]
        if isinstance(first, list) and len(first) >= 2:
            return str(first[0]), str(first[1])
        if isinstance(first, str) and len(value) >= 2:
            return str(value[0]), str(value[1])
    return None


def make_message_id(list_id: str, elem_id: str) -> str:
    return f"{list_id}:{elem_id}"


def parse_message_id(message_id: str) -> tuple[str, str]:
    list_id, sep, elem_id = message_id.partition(":")
    if not sep or not _ID.fullmatch(list_id) or not _ID.fullmatch(elem_id):
        raise InvalidInputError("A message id has the form <list_id>:<element_id>.")
    return list_id, elem_id


def format_address(name: str, address: str) -> Address:
    name = (name or "").strip()
    address = (address or "").strip()
    if address:
        suffix = f"<{address}>"
        if name.lower().endswith(suffix.lower()):
            name = name[: -len(suffix)].strip()
        if name.strip("'\"").lower() == address.lower():
            name = ""
    if name and address:
        shown = f'"{name.replace(chr(34), "")}"' if any(c in name for c in ',;:<>@"') else name
        formatted = f"{shown} <{address}>"
    else:
        formatted = address or name
    return Address(name=name, address=address, formatted=formatted)


class RawFolder(Protocol):
    id: str
    folder_list_id: str
    mail_list_id: str
    folder_type: str
    parent_folder_raw: list | None


def _break_cycles(parents: dict[str, str | None]) -> None:
    for start in parents:
        chain: list[str] = []
        node: str | None = start
        while node is not None and node not in chain:
            chain.append(node)
            node = parents[node]
        if node is not None:
            cycle = chain[chain.index(node):]
            parents[min(cycle)] = None


def build_folder_tree(
    raw_folders: Iterable[RawFolder],
    decrypt_name_fn: Callable[[RawFolder], str],
    unread_counts: Mapping[str, int] | None,
) -> tuple[list[Folder], list[Folder]]:
    raws = list(raw_folders)
    kinds = {raw.id: FOLDER_KIND_BY_TYPE.get(str(raw.folder_type), FolderKind.custom) for raw in raws}
    names: dict[str, str] = {}
    for raw in raws:
        kind = kinds[raw.id]
        names[raw.id] = SYSTEM_FOLDER_NAMES.get(kind) or decrypt_name_fn(raw) or f"Folder {raw.id}"

    folder_ids = {raw.id for raw in raws if kinds[raw.id] != FolderKind.label}
    parents: dict[str, str | None] = {}
    for raw in raws:
        if raw.id not in folder_ids:
            continue
        ref = extract_ref(raw.parent_folder_raw)
        parent = ref[1] if ref else None
        parents[raw.id] = parent if parent in folder_ids and parent != raw.id else None
    _break_cycles(parents)

    def ancestry(folder_id: str) -> list[str]:
        chain = [folder_id]
        while (parent := parents[chain[-1]]) is not None:
            chain.append(parent)
        return chain[::-1]

    def sort_key(chain: list[str]) -> list[tuple[int, str]]:
        root_rank = _ROOT_RANK.get(kinds[chain[0]], len(_ROOT_RANK))
        return [(root_rank, names[chain[0]].casefold())] + [(0, names[i].casefold()) for i in chain[1:]]

    def to_folder(raw: RawFolder, chain: list[str]) -> Folder:
        kind = kinds[raw.id]
        if unread_counts is None:
            unread_count = None
        elif kind == FolderKind.label:
            unread_count = unread_counts.get(raw.id)
        else:
            unread_count = unread_counts.get(raw.id, 0)
        return Folder(
            id=raw.id,
            folder_list_id=raw.folder_list_id,
            entries_list_id=raw.mail_list_id,
            name=names[raw.id],
            kind=kind,
            parent_id=parents.get(raw.id),
            path="/".join(names[i] for i in chain),
            depth=len(chain) - 1,
            unread_count=unread_count,
            is_system=kind in SYSTEM_KINDS,
            is_label=kind == FolderKind.label,
        )

    by_id = {raw.id: raw for raw in raws}
    chains = {folder_id: ancestry(folder_id) for folder_id in folder_ids}
    folders = [to_folder(by_id[i], chains[i]) for i in sorted(folder_ids, key=lambda i: sort_key(chains[i]))]
    label_raws = sorted((r for r in raws if r.id not in folder_ids), key=lambda r: names[r.id].casefold())
    labels = [to_folder(raw, [raw.id]) for raw in label_raws]
    return folders, labels


def _first(value: Any) -> dict:
    """An aggregation Tuta sends as either a dict or a one-element list."""
    if isinstance(value, list):
        value = value[0] if value else {}
    return value if isinstance(value, dict) else {}


def _b64(value: str) -> bytes:
    return base64.b64decode(value)


def decrypt_str(key: bytes, b64_value: str) -> str:
    if not b64_value:
        return ""
    from tuta.crypto import aes_decrypt_tuta

    try:
        return aes_decrypt_tuta(key, _b64(b64_value)).decode("utf-8", errors="replace")
    except Exception as error:
        log.debug("string decryption failed: %s", type(error).__name__)
        return ""


def decrypt_folder_name(folder: Any, mail_group_key: bytes) -> str:
    from tuta.crypto import decrypt_mail_session_key

    try:
        folder_key = decrypt_mail_session_key(mail_group_key, _b64(folder.owner_enc_session_key))
    except Exception as error:
        log.debug("folder key decryption failed: %s", type(error).__name__)
        return ""
    return decrypt_str(folder_key, folder.name_encrypted)


def _bucket_instance_key(mail_raw: dict, session: Any, instance_id: str) -> bytes | None:
    """An instance session key from the TutaCrypt PQ bucket (fields 1310 -> 2048)."""
    entry = _first(mail_raw.get("1310"))
    pq_message = entry.get("2045")
    if not pq_message or not session.priv_ecc or not session.kyber_sk:
        return None
    from tuta.crypto import aes_decrypt_tuta, pq_decapsulate_bucket_key

    bucket_key = pq_decapsulate_bucket_key(
        session.priv_ecc, session.pub_ecc, session.pub_kyber_tuta, session.kyber_sk, _b64(pq_message)
    )
    for instance in entry.get("2048") or []:
        if instance.get("2041") == instance_id:
            return aes_decrypt_tuta(bucket_key, _b64(instance["2042"]), remove_padding=False)
    return None


def _session_key(owner_enc_key: str, mail_raw: dict, mail_group_key: bytes, session: Any, instance_id: str) -> bytes | None:
    try:
        if owner_enc_key:
            from tuta.crypto import decrypt_mail_session_key

            return decrypt_mail_session_key(mail_group_key, _b64(owner_enc_key))
        return _bucket_instance_key(mail_raw, session, instance_id)
    except Exception as error:
        log.warning("session key decryption failed: %s", type(error).__name__)
        return None


def decrypt_mail_key(mail_raw: dict, mail_group_key: bytes, session: Any) -> bytes | None:
    ref = extract_ref(mail_raw.get("99"))
    return _session_key(mail_raw.get("102") or "", mail_raw, mail_group_key, session, ref[1] if ref else "")


def decrypt_file_key(file_obj: dict, mail_raw: dict, mail_group_key: bytes, session: Any) -> bytes | None:
    ref = extract_ref(file_obj.get("15"))
    return _session_key(file_obj.get("18") or "", mail_raw, mail_group_key, session, ref[1] if ref else "")


def _received_at(mail_raw: dict) -> datetime | None:
    millis = int(mail_raw.get("107") or 0)
    return datetime.fromtimestamp(millis / 1000, tz=UTC) if millis else None


def _decode_address(aggregate: Any, key: bytes, decrypt_str_fn: Callable[[bytes, str], str]) -> Address | None:
    agg = _first(aggregate)
    address = agg.get("95") or ""
    name = decrypt_str_fn(key, agg.get("94") or "")
    if not address and not name:
        return None
    return format_address(name, address)


def decode_summary(
    mail_raw: dict,
    mail_group_key: bytes,
    session: Any,
    folder_id: str | None = None,
    decrypt_mail_key_fn: Callable[[dict, bytes, Any], bytes | None] = decrypt_mail_key,
    decrypt_str_fn: Callable[[bytes, str], str] = decrypt_str,
    labels: Collection[str] = (),
) -> MessageSummary:
    """`labels` are the label MailSet ids; the mail's other sets (field 1465) are folders."""
    list_id, elem_id = extract_ref(mail_raw.get("99")) or ("", "")
    set_ids = [ref[1] for ref in (extract_ref(s) for s in mail_raw.get("1465") or []) if ref]
    if folder_id is None:
        folder_id = next((s for s in set_ids if s not in labels), None)
    conversation = extract_ref(mail_raw.get("117"))
    attachment_count = len(mail_raw.get("115") or [])

    key = decrypt_mail_key_fn(mail_raw, mail_group_key, session)
    if key is None:
        subject, sender, first_recipient = UNDECRYPTABLE_SUBJECT, None, None
    else:
        subject = decrypt_str_fn(key, mail_raw.get("105") or "")
        sender = _decode_address(mail_raw.get("111"), key, decrypt_str_fn)
        first_recipient = _decode_address(mail_raw.get("1306"), key, decrypt_str_fn)

    return MessageSummary(
        id=make_message_id(list_id, elem_id),
        list_id=list_id,
        element_id=elem_id,
        folder_id=folder_id,
        subject=subject,
        sender=sender or format_address("", ""),
        first_recipient=first_recipient,
        received_at=_received_at(mail_raw),
        unread=mail_raw.get("109") == "1",
        has_attachments=attachment_count > 0,
        attachment_count=attachment_count,
        e2e=bool(mail_raw.get("1310")),
        recipient_count=int(mail_raw.get("1307") or 0),
        conversation_id=conversation[0] if conversation else None,
        label_ids=[s for s in set_ids if s in labels],
    )


def _decrypt_mail_body(key: bytes, data: bytes) -> bytes:
    from tuta.crypto import decrypt_mail_body

    return decrypt_mail_body(key, data)


def _uncompress_lz4(data: bytes) -> bytes:
    from tuta.crypto import uncompress_lz4

    return uncompress_lz4(data)


def decode_mail_details(
    details_raw: dict,
    mail_key: bytes,
    is_draft: bool,
    decrypt_body_fn: Callable[[bytes, bytes], bytes] = _decrypt_mail_body,
    uncompress_lz4_fn: Callable[[bytes], bytes] = _uncompress_lz4,
    decrypt_str_fn: Callable[[bytes, str], str] = decrypt_str,
) -> tuple[str, list[Address], list[Address], list[Address]]:
    details = _first(details_raw.get("1297" if is_draft else "1305"))
    recipients = _first(details.get("1286"))

    def addresses(field: str) -> list[Address]:
        decoded = (_decode_address(agg, mail_key, decrypt_str_fn) for agg in recipients.get(field) or [])
        return [a for a in decoded if a is not None and a.address]

    body = _first(details.get("1288"))
    if body.get("1276"):
        html = uncompress_lz4_fn(decrypt_body_fn(mail_key, _b64(body["1276"])))
    elif body.get("1275"):
        html = decrypt_body_fn(mail_key, _b64(body["1275"]))
    else:
        html = b""
    return html.decode("utf-8", errors="replace"), addresses("1279"), addresses("1280"), addresses("1281")


_UNSAFE_FILENAME = re.compile(r'[\x00-\x1f\x7f"\\/:*?<>|]+')


def sanitize_filename(name: str) -> str:
    name = unicodedata.normalize("NFC", name or "").replace("\\", "/").rsplit("/", 1)[-1]
    name = _UNSAFE_FILENAME.sub("_", name)
    name = " ".join(name.split()).strip(" .")
    return name[:200] or "attachment"


def truncate_utf8(text: str, max_bytes: int) -> tuple[str, bool]:
    encoded = text.encode("utf-8")
    if len(encoded) <= max_bytes:
        return text, False
    return encoded[:max_bytes].decode("utf-8", errors="ignore"), True
