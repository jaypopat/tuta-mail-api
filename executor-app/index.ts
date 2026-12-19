import { defineApp, defineProvider, object, router, secrets, string, withApprovals } from "apps";
import { liveOpenapiRouter } from "apps/openapi";
import { always } from "apps/operations/approval";
import { options, origin } from "./openapi.js";

const provider = defineProvider({
  name: "Tuta Mail API",
  hosts: [new URL(origin).host],
  auth: {
    apiKey: secrets({
      label: "Bearer token (TUTA_API_TOKEN)",
      fields: object({ token: string({ minLength: 32 }) }),
    }),
  },
});

const UI_MUTATIONS = new Set([
  "mail.moveMessage",
  "mail.deleteMessage",
  "mail.setMessageUnread",
  "mail.createFolder",
]);

export default defineApp({ user: { accounts: { service: provider } } }, async ({ user, cache, fetch, signal }) => {
  const account = user?.accounts.service;
  if (!account) return { tools: router({}) };
  return {
    tools: withApprovals(liveOpenapiRouter({ ...options, cache, fetch, signal, account }), (tool, name) =>
      tool.kind === "mutation" && !UI_MUTATIONS.has(name) ? always() : undefined,
    ),
  };
});
