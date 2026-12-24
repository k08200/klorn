import { describe, expect, it } from "vitest";
import { ApiError, androidForm, createApiClient } from "./client";
import { endpoints } from "./endpoints";

/** What Capacitor's Android writeBytes puts on the wire: each char's low byte. */
const wire = (name: string) =>
  new TextDecoder().decode(Uint8Array.from(name, (c) => c.charCodeAt(0) & 0xff));

describe("multipart file names on Android", () => {
  it("reach the server as the real name", () => {
    const form = new FormData();
    form.append("subject", "계약");
    form.append("files", new Blob(["x"]), "계약서 최종.pdf");
    expect(wire("계약서 최종.pdf")).not.toBe("계약서 최종.pdf");
    const out = androidForm(form);
    expect(out.get("subject")).toBe("계약");
    expect(wire((out.get("files") as File).name)).toBe("계약서 최종.pdf");
  });
});

describe("a mail that no longer exists", () => {
  it("is a 404 even though the server answers 200 { error }", async () => {
    const api = createApiClient({
      baseUrl: "https://api.test",
      getToken: () => "t",
      transport: async () => new Response(JSON.stringify({ error: "Email not found" })),
    });
    const err = await endpoints(api)
      .mail.detail("gone")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(404);
  });
});
