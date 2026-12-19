import { json } from "apps";
import { createAppClient } from "apps/client";
import {
  parseAttachmentBinary,
  parseAttachmentList,
  parseCreateFolder,
  parseDeleteMessage,
  parseFolderList,
  parseMailboxIndex,
  parseMessageDetail,
  parseMessagePage,
  parseMoveMessage,
  parseSearchResponse,
  parseThreadResponse,
  parseUnreadResponse,
} from "./schemas.js";
import { classifyError, MailError, toolInputs, type MailTransport } from "./transport-contract.js";

export * from "./transport-contract.js";

export interface QueryClient {
  query(reference: { name: string; kind: "query" }, input: unknown, output: ReturnType<typeof json>): Promise<unknown>;
  mutate?(reference: { name: string; kind: "mutation" }, input: unknown, output: ReturnType<typeof json>): Promise<unknown>;
  dispose(): Promise<void>;
}

export function createExecutorTransport(client: QueryClient = createAppClient()): MailTransport {
  const output = json();
  async function call<T>(tool: string, input: unknown, parse: (value: unknown) => T): Promise<T> {
    try {
      return parse(await client.query({ name: `mail.${tool}`, kind: "query" }, input, output));
    } catch (error) {
      throw classifyError(error);
    }
  }
  async function mutate<T>(tool: string, input: unknown, parse: (value: unknown) => T): Promise<T> {
    if (!client.mutate) throw new MailError("unavailable");
    try {
      return parse(await client.mutate({ name: `mail.${tool}`, kind: "mutation" }, input, output));
    } catch (error) {
      throw classifyError(error);
    }
  }
  return {
    listFolders: (refresh) => call("listFolders", toolInputs.listFolders(refresh), parseFolderList),
    getMailboxIndex: (p) => call("getMailboxIndex", toolInputs.getMailboxIndex(p), parseMailboxIndex),
    listMessages: (p) => call("listMessages", toolInputs.listMessages(p), parseMessagePage),
    searchMessages: (p) => call("searchMessages", toolInputs.searchMessages(p), parseSearchResponse),
    getMessage: (p) => call("getMessage", toolInputs.getMessage(p), parseMessageDetail),
    listAttachments: (id) => call("listAttachments", toolInputs.listAttachments(id), parseAttachmentList),
    downloadAttachment: (id, index) =>
      call("downloadAttachment", toolInputs.downloadAttachment(id, index), parseAttachmentBinary),
    getThread: (id, limit) => call("getThread", toolInputs.getThread(id, limit), parseThreadResponse),
    moveMessage: (p) => mutate("moveMessage", toolInputs.moveMessage(p), parseMoveMessage),
    deleteMessage: (p) => mutate("deleteMessage", toolInputs.deleteMessage(p), parseDeleteMessage),
    setMessageUnread: (p) => mutate("setMessageUnread", toolInputs.setMessageUnread(p), parseUnreadResponse),
    createFolder: (p) => mutate("createFolder", toolInputs.createFolder(p), parseCreateFolder),
    dispose: () => void client.dispose().catch(() => undefined),
  };
}
