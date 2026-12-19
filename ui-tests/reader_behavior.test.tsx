import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../executor-app/ui/App.js";
import { MailError } from "../executor-app/ui/transport.js";
import { PREFS_KEY } from "../executor-app/ui/utils.js";
import { detailFrom, FakeTransport, folder, getMessageFor, inbox, listFor, summary } from "./fixtures.js";

const receipts = folder("rcpt", "Receipts", { unread_count: 2 });
const work = folder("work", "Work");
const travel = folder("trvl", "Travel");

function mailbox() {
  const transport = new FakeTransport();
  transport.addFolder(inbox, []);
  transport.addFolder(receipts, [
    summary("R:1", { subject: "Invoice December", unread: true }),
    summary("R:2", { subject: "Train ticket receipt", unread: true }),
    summary("R:3", { subject: "Invoice November" }),
  ]);
  transport.addFolder(work, [summary("W:1", { subject: "Quarterly plan" }), summary("W:2", { subject: "Standup notes" })]);
  transport.addFolder(travel, [summary("T:1", { subject: "Flight to Lisbon" })]);
  return transport;
}

function setup(transport: FakeTransport) {
  const user = userEvent.setup();
  const view = render(<App transport={transport} />);
  return { user, ...view };
}

const messagesPane = () => screen.getByRole("region", { name: "Messages" });
const readerPane = () => screen.getByRole("main", { name: "Reader" });
const folderHeading = () => within(messagesPane()).getByRole("heading", { level: 1 });
const readerHeading = () => within(readerPane()).getByRole("heading", { level: 1 });
const row = (subject: string) => within(messagesPane()).getByRole("button", { name: new RegExp(subject) });
const folderButton = (name: string) => within(screen.getByRole("navigation", { name: "Folders" })).getAllByRole("button", { name: new RegExp(`^${name}`) })[0]!;
const readBlob = (blob: Blob) =>
  new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new TextDecoder().decode(reader.result as ArrayBuffer));
    reader.readAsArrayBuffer(blob);
  });
const selectedRow = () =>
  within(messagesPane())
    .getAllByRole("button")
    .find((button) => button.getAttribute("aria-current") === "true");

async function openedOn(name: string) {
  await waitFor(() => expect(folderHeading()).toHaveTextContent(name));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Tuta Mail reader", () => {
  it("opens a populated custom folder when Inbox is empty and remembers only ids", async () => {
    const transport = mailbox();
    const { user, unmount } = setup(transport);
    await openedOn("Receipts");
    expect(await within(messagesPane()).findByText("Invoice December")).toBeInTheDocument();
    expect(transport.count("listMessages", listFor("inbox1"))).toBe(0);

    await user.click(screen.getAllByRole("button", { name: "Pin Work" })[0]!);
    await user.click(folderButton("Travel"));
    await openedOn("Travel");
    await user.click(await within(messagesPane()).findByRole("button", { name: /Flight to Lisbon/ }));
    await waitFor(() => expect(readerPane()).toHaveTextContent("HTML body of T:1"));

    const raw = localStorage.getItem(PREFS_KEY) ?? "";
    expect(JSON.parse(raw)).toEqual({
      lastFolderId: "trvl",
      lastMessageId: "T:1",
      favoriteFolderIds: ["work"],
      preferPlainText: false,
    });
    for (const secret of ["Flight to Lisbon", "Sender T:1", "T-1@example.com", "body of T:1", "Invoice"]) {
      expect(raw).not.toContain(secret);
    }
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i)!;
      expect(localStorage.getItem(key)).not.toContain("Lisbon");
    }

    unmount();
    setup(mailbox());
    await openedOn("Travel");
    await waitFor(() => expect(readerHeading()).toHaveTextContent("Flight to Lisbon"));
    expect(within(screen.getByRole("navigation", { name: "Folders" })).getByRole("heading", { name: "Favorites" })).toBeInTheDocument();
  });

  it("shows a cached folder immediately and refreshes it quietly in the background", async () => {
    const transport = mailbox();
    const { user } = setup(transport);
    await openedOn("Receipts");
    await within(messagesPane()).findByText("Invoice December");
    await user.click(folderButton("Work"));
    await within(messagesPane()).findByText("Quarterly plan");

    const release = transport.hold("listMessages", listFor("rcpt"));
    transport.messages.get("rcpt")!.unshift(summary("R:0", { subject: "Fresh refund notice", unread: true }));
    await user.click(folderButton("Receipts"));

    expect(folderHeading()).toHaveTextContent("Receipts");
    expect(within(messagesPane()).getByText("Invoice December")).toBeInTheDocument();
    expect(within(messagesPane()).queryByText("Loading messages…")).not.toBeInTheDocument();
    expect(transport.count("listMessages", listFor("rcpt"))).toBe(2);

    await act(async () => release());
    expect(await within(messagesPane()).findByText("Fresh refund notice")).toBeInTheDocument();
    expect(within(messagesPane()).getByText("Invoice December")).toBeInTheDocument();
  });

  it("never lets a slow earlier response overwrite the active folder or message", async () => {
    const transport = mailbox();
    const { user } = setup(transport);
    await openedOn("Receipts");
    await within(messagesPane()).findByText("Invoice December");

    const releaseWork = transport.hold("listMessages", listFor("work"));
    await user.click(folderButton("Work"));
    await user.click(folderButton("Travel"));
    await within(messagesPane()).findByText("Flight to Lisbon");
    await act(async () => releaseWork());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(folderHeading()).toHaveTextContent("Travel");
    expect(within(messagesPane()).queryByText("Quarterly plan")).not.toBeInTheDocument();

    await user.click(folderButton("Receipts"));
    await within(messagesPane()).findByText("Invoice November");
    const releaseFirst = transport.hold("getMessage", getMessageFor("R:3"));
    transport.details.set("R:3", detailFrom(summary("R:3", { subject: "Invoice November" })));
    await user.click(row("Invoice November"));
    await user.click(row("Train ticket receipt"));
    await waitFor(() => expect(readerHeading()).toHaveTextContent("Train ticket receipt"));
    await act(async () => releaseFirst());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(readerHeading()).toHaveTextContent("Train ticket receipt");
    expect(readerPane()).toHaveTextContent("HTML body of R:2");
  });

  it("prefetches the next message so j opens it without another fetch", async () => {
    const transport = mailbox();
    const { user } = setup(transport);
    await openedOn("Receipts");
    await user.click(await within(messagesPane()).findByRole("button", { name: /Invoice December/ }));
    await waitFor(() => expect(readerPane()).toHaveTextContent("HTML body of R:1"));
    await waitFor(() => expect(transport.count("getMessage", getMessageFor("R:2"))).toBe(1));
    expect(transport.calls.find((call) => call.method === "getMessage" && getMessageFor("R:2")(call.args))?.args[0]).toEqual({
      messageId: "R:2",
      allowRemoteImages: undefined,
    });

    await user.keyboard("j");
    expect(readerHeading()).toHaveTextContent("Train ticket receipt");
    expect(readerPane()).toHaveTextContent("HTML body of R:2");
    expect(transport.count("getMessage", getMessageFor("R:2"))).toBe(1);
  });

  it("blocks remote images until the reader asks for them", async () => {
    const transport = mailbox();
    const s = summary("R:1", { subject: "Invoice December" });
    transport.details.set("R:1", detailFrom(s, { has_remote_images: true, body_html: "<p>Logo blocked</p>" }));
    transport.remoteDetails.set("R:1", detailFrom(s, { has_remote_images: true, body_html: '<p>Logo <img src="https://cdn.example/logo.png" alt="logo"></p>' }));
    const { user } = setup(transport);
    await openedOn("Receipts");
    await user.click(await within(messagesPane()).findByRole("button", { name: /Invoice December/ }));
    expect(await within(readerPane()).findByText("Remote images blocked")).toBeInTheDocument();
    expect(within(readerPane()).queryByAltText("logo")).not.toBeInTheDocument();

    await user.click(within(readerPane()).getByRole("button", { name: "Load images" }));
    expect(await within(readerPane()).findByAltText("logo")).toBeInTheDocument();
    expect(within(readerPane()).queryByText("Remote images blocked")).not.toBeInTheDocument();
    expect(transport.count("getMessage", (args) => (args[0] as { allowRemoteImages?: boolean }).allowRemoteImages === true)).toBe(1);
  });

  it("loads attachments only on request and downloads the decoded bytes", async () => {
    const transport = mailbox();
    const s = summary("R:1", { subject: "Invoice December", has_attachments: true, attachment_count: 2 });
    transport.messages.get("rcpt")![0] = s;
    transport.details.set("R:1", detailFrom(s));
    transport.attachments.set("R:1", [
      { index: 0, name: "invoice.pdf", mime_type: "application/pdf", size: 2150, cid: null, is_inline: false, error: null },
      { index: 1, name: "terms.txt", mime_type: "text/plain", size: 512, cid: null, is_inline: false, error: null },
    ]);
    transport.binaries.set("R:1#0", { base64: btoa("%PDF-1.7 hello"), contentType: "application/octet-stream" });
    const blobs: Blob[] = [];
    const createObjectURL = vi.fn((blob: Blob) => {
      blobs.push(blob);
      return "blob:download";
    });
    const revokeObjectURL = vi.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const downloads: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push(`${this.download}|${this.getAttribute("href")}`);
    });

    const { user } = setup(transport);
    await openedOn("Receipts");
    await user.click(await within(messagesPane()).findByRole("button", { name: /Invoice December/ }));
    await waitFor(() => expect(readerPane()).toHaveTextContent("HTML body of R:1"));
    expect(transport.count("listAttachments")).toBe(0);

    await user.click(within(readerPane()).getByRole("button", { name: "Attachments (2)" }));
    expect(await within(readerPane()).findByText("invoice.pdf")).toBeInTheDocument();
    expect(within(readerPane()).getByText("2.1 KB · application/pdf")).toBeInTheDocument();
    expect(transport.count("listAttachments")).toBe(1);

    await user.click(within(readerPane()).getByRole("button", { name: "Download invoice.pdf" }));
    await waitFor(() => expect(downloads).toEqual(["invoice.pdf|blob:download"]));
    expect(blobs[0]?.type).toBe("application/octet-stream");
    expect(await readBlob(blobs[0]!)).toBe("%PDF-1.7 hello");
    expect(revokeObjectURL).not.toHaveBeenCalled();
  });

  it("searches a folder with / and scans further, and opens thread messages with t", async () => {
    const transport = mailbox();
    const conversation = "conv-1";
    const items = transport.messages.get("rcpt")!;
    items[0] = summary("R:1", { subject: "Invoice December", conversation_id: conversation });
    transport.details.set("R:1", detailFrom(items[0]));
    const reply = summary("X:9", { subject: "Re: Invoice December", conversation_id: conversation });
    transport.details.set("X:9", detailFrom(reply, { body_html: "<p>Reply body</p>" }));
    transport.threads.set("R:1", { message_id: "R:1", conversation_id: conversation, thread_size: 2, older_omitted: 0, items: [items[0], reply] });
    const { user } = setup(transport);
    await openedOn("Receipts");
    await within(messagesPane()).findByText("Invoice December");

    await user.keyboard("/");
    const input = within(messagesPane()).getByRole("searchbox", { name: "Search this folder" });
    await waitFor(() => expect(input).toHaveFocus());
    await user.type(input, "invoice");
    const results = await within(messagesPane()).findByRole("list", { name: "Search results" });
    await waitFor(() => expect(within(results).getAllByRole("listitem")).toHaveLength(1));
    expect(transport.calls.filter((c) => c.method === "searchMessages").at(-1)?.args[0]).toEqual({
      folderId: "rcpt",
      q: "invoice",
      unread: undefined,
      hasAttachments: undefined,
      cursor: undefined,
      limit: 30,
    });

    await user.click(within(messagesPane()).getByRole("button", { name: "Scan more" }));
    await waitFor(() => expect(within(results).getAllByRole("listitem")).toHaveLength(2));
    expect(within(results).getByText("Invoice November")).toBeInTheDocument();
    expect(transport.calls.filter((c) => c.method === "searchMessages").at(-1)?.args[0]).toMatchObject({ cursor: "2" });

    await user.click(within(results).getByRole("button", { name: /Invoice December/ }));
    await waitFor(() => expect(readerPane()).toHaveTextContent("HTML body of R:1"));
    await user.keyboard("t");
    const thread = await within(readerPane()).findByRole("region", { name: "Thread" });
    await user.click(await within(thread).findByRole("button", { name: /Re: Invoice December/ }));
    await waitFor(() => expect(readerHeading()).toHaveTextContent("Re: Invoice December"));
    expect(readerPane()).toHaveTextContent("Reply body");
    expect(within(readerPane()).getByRole("region", { name: "Thread" })).toBeInTheDocument();
    expect(transport.count("getThread")).toBe(1);
  });

  it("drives the reader from the keyboard but ignores keys typed into inputs", async () => {
    const transport = mailbox();
    const { user } = setup(transport);
    await openedOn("Receipts");
    await within(messagesPane()).findByText("Invoice December");

    await user.keyboard("j");
    await waitFor(() => expect(readerHeading()).toHaveTextContent("Invoice December"));
    await user.keyboard("j");
    expect(readerHeading()).toHaveTextContent("Train ticket receipt");
    await user.keyboard("j");
    expect(readerHeading()).toHaveTextContent("Invoice November");
    await user.keyboard("k");
    expect(readerHeading()).toHaveTextContent("Train ticket receipt");
    expect(selectedRow()).toHaveTextContent("Train ticket receipt");

    await user.keyboard("?");
    expect(screen.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeInTheDocument();
    await user.keyboard("j");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(readerHeading()).toHaveTextContent("Train ticket receipt");

    const before = transport.count("listMessages", listFor("rcpt"));
    await user.keyboard("r");
    await waitFor(() => expect(transport.count("listFolders", (args) => args[0] === true)).toBe(1));
    expect(transport.count("listMessages", listFor("rcpt"))).toBe(before + 1);
    expect(transport.calls.filter((c) => c.method === "listMessages").at(-1)?.args[0]).toMatchObject({ refresh: true });

    await user.keyboard("g");
    const palette = await screen.findByRole("dialog", { name: "Command palette" });
    const paletteInput = within(palette).getByRole("combobox");
    await waitFor(() => expect(paletteInput).toHaveFocus());
    await user.keyboard("trav");
    expect(paletteInput).toHaveValue("trav");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Command palette" })).not.toBeInTheDocument());
    expect(readerHeading()).toHaveTextContent("Train ticket receipt");

    await user.keyboard("/");
    const search = within(messagesPane()).getByRole("searchbox", { name: "Search this folder" });
    await waitFor(() => expect(search).toHaveFocus());
    await user.keyboard("jk");
    expect(search).toHaveValue("jk");
    expect(readerHeading()).toHaveTextContent("Train ticket receipt");
    await user.keyboard("{Escape}");
    await user.keyboard("{Meta>}j{/Meta}");
    expect(readerHeading()).toHaveTextContent("Train ticket receipt");
  });

  it("explains how to connect the account when Executor has none", async () => {
    const transport = mailbox();
    transport.failures.set("listFolders", new MailError("account_required"));
    setup(transport);
    expect(await screen.findByText("Connect your Tuta Mail API account in Executor to open your mailbox.")).toBeInTheDocument();
    expect(transport.count("listMessages")).toBe(0);

    transport.failures.delete("listFolders");
    await userEvent.setup().click(screen.getByRole("button", { name: "I've connected it" }));
    await openedOn("Receipts");
  });

  it("keeps cached mail visible behind a retryable error banner", async () => {
    const transport = mailbox();
    const { user } = setup(transport);
    await openedOn("Receipts");
    await within(messagesPane()).findByText("Invoice December");
    transport.failures.set("listMessages", new MailError("unavailable"));
    await user.keyboard("r");
    expect(await screen.findByRole("alert")).toHaveTextContent("The mail service is unreachable right now.");
    expect(within(messagesPane()).getByText("Invoice December")).toBeInTheDocument();

    transport.failures.delete("listMessages");
    await user.click(within(screen.getByRole("alert")).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("opens the command palette with Ctrl+K or Meta+K even when focused in search", async () => {
    const transport = mailbox();
    const { user } = setup(transport);
    await openedOn("Receipts");

    await user.keyboard("/");
    const search = within(messagesPane()).getByRole("searchbox", { name: "Search this folder" });
    await waitFor(() => expect(search).toHaveFocus());

    await user.keyboard("{Control>}k{/Control}");
    expect(screen.getByRole("dialog", { name: "Command palette" })).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Command palette" })).not.toBeInTheDocument());

    await user.click(search);
    expect(search).toHaveFocus();
    await user.keyboard("{Meta>}k{/Meta}");
    expect(screen.getByRole("dialog", { name: "Command palette" })).toBeInTheDocument();
  });

  it("switches folders directly from the command palette and closes it", async () => {
    const transport = mailbox();
    const { user } = setup(transport);
    await openedOn("Receipts");
    await within(messagesPane()).findByText("Invoice December");

    await user.keyboard("{Control>}k{/Control}");
    const palette = screen.getByRole("dialog", { name: "Command palette" });
    const input = within(palette).getByRole("combobox");
    await user.type(input, "Travel");
    await user.click(within(palette).getByRole("option", { name: /^Travel$/ }));

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Command palette" })).not.toBeInTheDocument());
    await openedOn("Travel");
    expect(await within(messagesPane()).findByText("Flight to Lisbon")).toBeInTheDocument();
  });

  it("runs server search in the current folder from the command palette", async () => {
    const transport = mailbox();
    const { user } = setup(transport);
    await openedOn("Receipts");
    await within(messagesPane()).findByText("Invoice December");

    await user.keyboard("{Control>}k{/Control}");
    const palette = screen.getByRole("dialog", { name: "Command palette" });
    await user.type(within(palette).getByRole("combobox"), "invoice");
    await user.click(within(palette).getByRole("option", { name: /Search Receipts for “invoice”/ }));

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Command palette" })).not.toBeInTheDocument());
    const results = await within(messagesPane()).findByRole("list", { name: "Search results" });
    await waitFor(() => expect(within(results).getByText("Invoice December")).toBeInTheDocument());
    expect(transport.calls.filter((c) => c.method === "searchMessages").at(-1)?.args[0]).toEqual({
      folderId: "rcpt",
      q: "invoice",
      unread: undefined,
      hasAttachments: undefined,
      cursor: undefined,
      limit: 30,
    });
  });

  it("executes actions and jumps to cached messages in other folders from the command palette", async () => {
    const transport = mailbox();
    const { user } = setup(transport);
    await openedOn("Receipts");
    await within(messagesPane()).findByText("Invoice December");

    await user.click(folderButton("Work"));
    await openedOn("Work");
    await user.click(await within(messagesPane()).findByRole("button", { name: /Quarterly plan/ }));
    await waitFor(() => expect(readerPane()).toHaveTextContent("HTML body of W:1"));

    await user.keyboard("{Control>}k{/Control}");
    let palette = screen.getByRole("dialog", { name: "Command palette" });
    await user.type(within(palette).getByRole("combobox"), "plain text");
    await user.click(within(palette).getByRole("option", { name: /^Toggle plain text/ }));

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Command palette" })).not.toBeInTheDocument());
    expect(readerPane()).toHaveTextContent("Plain body of W:1");

    const beforeRefresh = transport.count("listFolders", (args) => args[0] === true);
    await user.keyboard("{Control>}k{/Control}");
    palette = screen.getByRole("dialog", { name: "Command palette" });
    await user.type(within(palette).getByRole("combobox"), "Refresh mailbox");
    await user.click(within(palette).getByRole("option", { name: /^Refresh mailbox/ }));

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Command palette" })).not.toBeInTheDocument());
    await waitFor(() => expect(transport.count("listFolders", (args) => args[0] === true)).toBe(beforeRefresh + 1));

    await user.keyboard("{Control>}k{/Control}");
    palette = screen.getByRole("dialog", { name: "Command palette" });
    await user.type(within(palette).getByRole("combobox"), "Train ticket");
    await user.click(within(palette).getByRole("option", { name: /Sender R:2.*Train ticket receipt/ }));

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Command palette" })).not.toBeInTheDocument());
    await openedOn("Receipts");
    await waitFor(() => expect(readerHeading()).toHaveTextContent("Train ticket receipt"));
  });

  it("toggles the desktop sidebar via SidebarTrigger and Ctrl+B", async () => {
    const transport = mailbox();
    const { user } = setup(transport);
    await openedOn("Receipts");

    const trigger = within(messagesPane()).getByRole("button", { name: "Toggle sidebar" });
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("navigation", { name: "Folders" })).toBeInTheDocument();

    await user.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("navigation", { name: "Folders" })).not.toBeInTheDocument();

    await user.keyboard("{Control>}b{/Control}");
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("navigation", { name: "Folders" })).toBeInTheDocument();
  });

  it("caches the full mailbox index on load and runs Ctrl+K, folder switching, and search client-side", async () => {
    const transport = new FakeTransport().enableIndex();
    transport.addFolder(inbox, []);
    transport.addFolder(receipts, [
      summary("R:1", { subject: "Invoice December", unread: true, folder_id: receipts.id }),
      summary("R:2", { subject: "Train ticket receipt", unread: true, folder_id: receipts.id }),
    ]);
    transport.addFolder(travel, [
      summary("T:1", {
        subject: "IndiGo Flight 6E-204",
        folder_id: travel.id,
        sender: { name: "IndiGo", address: "bookings@goindigo.in", formatted: "IndiGo <bookings@goindigo.in>" },
        received_at: "2026-12-19T12:00:00Z",
      }),
    ]);

    const { user } = setup(transport);
    await openedOn("All Mail");
    await screen.findByText("3 emails cached");
    expect(within(messagesPane()).getByText("IndiGo Flight 6E-204")).toBeInTheDocument();
    expect(within(messagesPane()).getByText("Invoice December")).toBeInTheDocument();
    expect(transport.count("listMessages")).toBe(0);

    const listCallsBefore = transport.count("listMessages");
    const searchCallsBefore = transport.count("searchMessages");

    // Ctrl+K finds IndiGo from the unvisited Travel folder immediately with zero network calls.
    await user.keyboard("{Control>}k{/Control}");
    const palette = screen.getByRole("dialog", { name: "Command palette" });
    await user.type(within(palette).getByRole("combobox"), "indigo");
    const option = await within(palette).findByRole("option", { name: /IndiGo.*IndiGo Flight 6E-204.*Travel/ });
    await user.click(option);

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Command palette" })).not.toBeInTheDocument());
    await openedOn("Travel");
    await waitFor(() => expect(readerHeading()).toHaveTextContent("IndiGo Flight 6E-204"));
    expect(transport.count("listMessages")).toBe(listCallsBefore);

    // Switching back to Receipts and searching with / also stays 100% client-side.
    await user.click(folderButton("Receipts"));
    await openedOn("Receipts");
    expect(transport.count("listMessages")).toBe(listCallsBefore);

    await user.type(within(messagesPane()).getByRole("searchbox", { name: "Search this folder" }), "Train{Enter}");
    await waitFor(() => expect(within(messagesPane()).getByText("Train ticket receipt")).toBeInTheDocument());
    expect(within(messagesPane()).queryByText("Invoice December")).not.toBeInTheDocument();
    expect(transport.count("searchMessages")).toBe(searchCallsBefore);
  });

  it("moves a message to another folder via m and deletes a message via #, rolling back on error", async () => {
    const transport = mailbox().enableIndex();
    const { user } = setup(transport);
    await openedOn("All Mail");
    await screen.findByText("6 emails cached");
    await user.click(folderButton("Receipts"));
    await openedOn("Receipts");

    await user.click(await within(messagesPane()).findByRole("button", { name: /Invoice December/ }));
    await waitFor(() => expect(readerHeading()).toHaveTextContent("Invoice December"));

    // Move via 'm' shortcut -> pick Travel
    await user.keyboard("m");
    const moveDialog = await screen.findByRole("dialog", { name: "Move to folder" });
    await user.type(within(moveDialog).getByRole("combobox"), "Travel");
    await user.click(await within(moveDialog).findByRole("option", { name: /Travel/ }));

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Move to folder" })).not.toBeInTheDocument());
    expect(within(messagesPane()).queryByText("Invoice December")).not.toBeInTheDocument();
    await waitFor(() => expect(readerHeading()).toHaveTextContent("Train ticket receipt"));
    expect(transport.count("moveMessage")).toBe(1);

    // Moved email is already inside Travel immediately (0 network calls).
    await user.click(folderButton("Travel"));
    await openedOn("Travel");
    expect(within(messagesPane()).getByText("Invoice December")).toBeInTheDocument();

    // Delete via '#' shortcut removes it optimistically and calls deleteMessage.
    await user.click(within(messagesPane()).getByRole("button", { name: /Invoice December/ }));
    await waitFor(() => expect(readerHeading()).toHaveTextContent("Invoice December"));
    await user.keyboard("#");
    await waitFor(() => expect(within(messagesPane()).queryByText("Invoice December")).not.toBeInTheDocument());
    expect(transport.count("deleteMessage")).toBe(1);

    // Failed delete rolls back and shows the error banner.
    transport.failures.set("deleteMessage", new MailError("unavailable"));
    await user.click(within(messagesPane()).getByRole("button", { name: /Flight to Lisbon/ }));
    await waitFor(() => expect(readerHeading()).toHaveTextContent("Flight to Lisbon"));
    await user.keyboard("#");
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("unreachable"));
    expect(within(messagesPane()).getByText("Flight to Lisbon")).toBeInTheDocument();
  });

  it("auto-marks read on open, toggles unread with u, archives with e + Undo with z, and creates a folder inline from Move", async () => {
    const transport = mailbox().enableIndex();
    const archive = folder("arch", "Archive", { kind: "archive", is_system: true });
    transport.addFolder(archive, []);
    const { user } = setup(transport);
    await openedOn("All Mail");
    await screen.findByText("6 emails cached");
    await user.click(folderButton("Receipts"));
    await openedOn("Receipts");

    // Opening unread "Invoice December" auto-marks it read.
    await user.click(await within(messagesPane()).findByRole("button", { name: /Invoice December/ }));
    await waitFor(() => expect(readerHeading()).toHaveTextContent("Invoice December"));
    await waitFor(() =>
      expect(transport.calls.some((c) => c.method === "setMessageUnread" && (c.args[0] as { unread: boolean }).unread === false)).toBe(true),
    );

    // Pressing 'u' marks it unread again.
    await user.keyboard("u");
    await waitFor(() =>
      expect(transport.calls.some((c) => c.method === "setMessageUnread" && (c.args[0] as { unread: boolean }).unread === true)).toBe(true),
    );
    expect(screen.getByRole("status")).toHaveTextContent("Marked unread");

    // Pressing 'e' archives it and shows Undo toast; pressing 'z' undoes the archive.
    await user.keyboard("e");
    expect(within(messagesPane()).queryByText("Invoice December")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Archived");

    await user.keyboard("z");
    await waitFor(() => expect(within(messagesPane()).getByText("Invoice December")).toBeInTheDocument());

    // Pressing 'm' and typing a new folder name creates the folder and moves the message in one step.
    await user.click(within(messagesPane()).getByRole("button", { name: /Invoice December/ }));
    await waitFor(() => expect(readerHeading()).toHaveTextContent("Invoice December"));
    await user.keyboard("m");
    const moveDialog = await screen.findByRole("dialog", { name: "Move to folder" });
    await user.type(within(moveDialog).getByRole("combobox"), "Taxes 2026");
    await user.click(await within(moveDialog).findByRole("option", { name: /Create folder “Taxes 2026”/ }));

    await waitFor(() => expect(transport.count("createFolder")).toBe(1));
    await waitFor(() => expect(within(messagesPane()).queryByText("Invoice December")).not.toBeInTheDocument());
    await user.click(folderButton("Taxes 2026"));
    await openedOn("Taxes 2026");
    expect(within(messagesPane()).getByText("Invoice December")).toBeInTheDocument();
  });

  it("overrides a saved empty Inbox with All Mail and collapses nested folders and sections", async () => {
    localStorage.setItem(
      PREFS_KEY,
      JSON.stringify({ lastFolderId: inbox.id, lastMessageId: null, favoriteFolderIds: [], preferPlainText: false }),
    );
    const transport = new FakeTransport().enableIndex();
    const child = folder("work-q4", "Q4", { parent_id: work.id, path: "Work/Q4", depth: 1 });
    transport.addFolder(inbox, []);
    transport.addFolder(work, [summary("W:1", { subject: "Quarterly plan", folder_id: work.id })]);
    transport.addFolder(child, [summary("Q:1", { subject: "Q4 Budget", folder_id: child.id })]);

    const { user } = setup(transport);
    await openedOn("All Mail");
    await screen.findByText("2 emails cached");
    expect(within(messagesPane()).getByText("Q4 Budget")).toBeInTheDocument();

    const nav = screen.getByRole("navigation", { name: "Folders" });
    expect(within(nav).getByRole("button", { name: /^Q4/ })).toBeInTheDocument();

    await user.click(within(nav).getByRole("button", { name: "Collapse Work" }));
    await waitFor(() => expect(within(nav).queryByRole("button", { name: /^Q4/ })).not.toBeInTheDocument());

    await user.click(within(nav).getByRole("button", { name: "Expand Work" }));
    expect(await within(nav).findByRole("button", { name: /^Q4/ })).toBeInTheDocument();

    // Collapse the Mailboxes section to hide empty system folders.
    expect(within(nav).getByRole("button", { name: /^Inbox/ })).toBeInTheDocument();
    await user.click(within(nav).getByRole("button", { name: "Mailboxes" }));
    await waitFor(() => expect(within(nav).queryByRole("button", { name: /^Inbox/ })).not.toBeInTheDocument());
  });
});
