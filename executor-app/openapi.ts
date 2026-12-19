import type { OpenapiToolNamesOptions } from "apps/openapi";

// Replace with the private HTTPS origin where your tuta-mail-api instance is hosted.
export const origin = "https://tuta-api.example.com";

export const options = {
  source: { url: `${origin}/openapi.json` },
  allowedOrigin: origin,
  baseUrl: origin,
  securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } },
  methods: { apiKey: [{ scheme: "bearerAuth", field: "token", part: "value", prefix: "" }] },
  oauth: [],
} satisfies OpenapiToolNamesOptions;
