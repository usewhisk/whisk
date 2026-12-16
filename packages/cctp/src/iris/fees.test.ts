import { describe, expect, it } from "vitest";
import { getBurnFees } from "./fees.js";

function recorder() {
  const urls: URL[] = [];
  const fetch = (async (input: string | URL) => {
    urls.push(new URL(String(input)));
    return new Response("[]", { status: 200 });
  }) as typeof globalThis.fetch;
  return { urls, fetch };
}

describe("getBurnFees", () => {
  it("asks for the forwarding fee and leaves out the account setup by default", async () => {
    const r = recorder();
    await getBurnFees("testnet", 6, 5, { fetch: r.fetch });
    expect(r.urls[0]?.searchParams.get("forward")).toBe("true");
    expect(r.urls[0]?.searchParams.has("includeRecipientSetup")).toBe(false);
  });

  it("includes the recipient's account setup when asked", async () => {
    const r = recorder();
    await getBurnFees("testnet", 6, 5, {
      fetch: r.fetch,
      includeRecipientSetup: true,
    });
    expect(r.urls[0]?.searchParams.get("forward")).toBe("true");
    expect(r.urls[0]?.searchParams.get("includeRecipientSetup")).toBe("true");
  });
});
