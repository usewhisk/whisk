import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from "jose";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { Base, type IrisMessage } from "@usewhisk/cctp";
import { ConfigError, ScreeningError } from "../errors/index.js";
import { createMemoryInflightStore } from "../inflight/index.js";
import { createWhisk } from "../engine/createWhisk.js";
import type { WhiskConfig } from "../types/config.js";
import {
  createFakeEvmWallet,
  createFakeIris,
  type FakeIris,
} from "../test/harness/index.js";

const CLOUD = "https://api.whisk.test";
const APP = "app_0123456789ABCDEFGHJKMNPQ";
const RECIPIENT = "0x0000000000000000000000000000000000000020";
const TRANSFER_ID = "trf_01JABCDEFGHJKMNPQRSTVWXYZ0";
const RECOVERY_URL = `https://dashboard.whisk.test/r/${TRANSFER_ID}`;

const FORWARDED: IrisMessage = {
  message: ("0x" + "11".repeat(32)) as `0x${string}`,
  attestation: ("0x" + "22".repeat(65)) as `0x${string}`,
  eventNonce: "1",
  status: "complete",
  cctpVersion: 2,
  forwardState: "COMPLETE",
  forwardTxHash: "0xff".padEnd(66, "f"),
};

let signingKey: CryptoKey;
let jwks: { keys: object[] };

beforeAll(async () => {
  const pair = await generateKeyPair("ES256", { extractable: true });
  signingKey = pair.privateKey;
  jwks = {
    keys: [{ ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "ES256" }],
  };
});

type Body = Record<string, unknown>;

interface PlatformOptions {
  env?: "test" | "live";
  failClosed?: boolean;
  screen?: "clear" | "hit" | "partial" | number;
  down?: boolean;
}

function platform(options: PlatformOptions = {}) {
  const screens: Body[] = [];
  const reports: Body[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (options.down) throw new TypeError("fetch failed");
    if (url === `${CLOUD}/.well-known/jwks.json`) return Response.json(jwks);
    if (url === `${CLOUD}/v1/sessions`) {
      const iat = Math.floor(Date.now() / 1000);
      const jwt = await new SignJWT({
        env: options.env ?? "live",
        cfg: 1,
        config: {
          schema: 1,
          screening: { failClosed: options.failClosed ?? false },
        },
      })
        .setProtectedHeader({ alg: "ES256", kid: "k1" })
        .setIssuer(CLOUD)
        .setAudience(APP)
        .setSubject("https://shop.example.com")
        .setIssuedAt(iat)
        .setExpirationTime(iat + 900)
        .setJti("j1")
        .sign(signingKey);
      return Response.json({ token: jwt, expiresAt: "x" });
    }
    const body = JSON.parse(String(init?.body ?? "{}")) as Body;
    if (url === `${CLOUD}/v1/screen`) {
      screens.push(body);
      const screen = options.screen ?? "clear";
      return typeof screen === "number"
        ? new Response("down", { status: screen })
        : Response.json({ result: screen });
    }
    if (url === `${CLOUD}/v1/transfers`) {
      reports.push(body);
      return Response.json(
        { id: TRANSFER_ID, state: "reported", recoveryUrl: RECOVERY_URL },
        { status: 201 },
      );
    }
    return new Response("not found", { status: 404 });
  };
  return { fetch, screens, reports };
}

let iris: FakeIris;
beforeEach(() => {
  iris = createFakeIris();
  iris.replyToMessages({ message: FORWARDED });
  vi.stubGlobal("fetch", () => {
    throw new Error("the engine used the global fetch");
  });
});
afterEach(() => vi.unstubAllGlobals());

function engineWith(
  cloud: ReturnType<typeof platform> | undefined,
  config: Partial<WhiskConfig> = {},
) {
  const store = createMemoryInflightStore();
  const fetch: typeof globalThis.fetch = (input, init) =>
    cloud && String(input).startsWith(CLOUD)
      ? cloud.fetch(input, init)
      : iris.fetch(input, init);
  const engine = createWhisk({
    chains: ["Base", "Arbitrum", "Base_Sepolia", "Arc_Testnet"],
    inflightStore: store,
    fetch,
    ...(cloud && { appId: APP, cloudUrl: CLOUD }),
    ...config,
  });
  return { engine, store };
}

function wallet() {
  const w = createFakeEvmWallet({ chainId: Base.evmChainId });
  w.fund(Base.evmChainId, Base.usdc, 100_000_000n);
  return w;
}

const bridge = (adapter: ReturnType<typeof wallet>["adapter"]) => ({
  sourceChain: "Base" as const,
  destinationChain: "Arbitrum" as const,
  recipient: { address: RECIPIENT, chain: "Arbitrum" as const },
  amount: "5",
  adapter,
});

async function settle() {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
}

describe("createWhisk without an app ID", () => {
  it("never calls Whisk Cloud", async () => {
    const { engine } = engineWith(undefined);
    const w = wallet();
    const quote = await engine.quote(bridge(w.adapter));
    const result = await engine.send({ adapter: w.adapter, quote });
    expect(result.kind).toBe("success");
    expect(iris.requests.some((r) => r.url.href.startsWith(CLOUD))).toBe(false);
  });
});

describe("createWhisk with an app ID", () => {
  it("screens the payer and recipient during the quote", async () => {
    const cloud = platform();
    const { engine } = engineWith(cloud);
    const w = wallet();
    await engine.quote(bridge(w.adapter));
    expect(cloud.screens).toEqual([
      {
        payer: { chain: "Base", address: w.adapter.address },
        recipient: { chain: "Arbitrum", address: RECIPIENT },
      },
    ]);
  });

  it("refuses the quote on a hit, so nothing is ever signed", async () => {
    const cloud = platform({ screen: "hit" });
    const { engine } = engineWith(cloud);
    const w = wallet();
    await expect(engine.quote(bridge(w.adapter))).rejects.toBeInstanceOf(
      ScreeningError,
    );
    expect(w.feeBurns).toHaveLength(0);
  });

  it("refuses an unscreened quote when the app fails closed", async () => {
    const cloud = platform({ failClosed: true, screen: 503 });
    const { engine } = engineWith(cloud);
    await expect(engine.quote(bridge(wallet().adapter))).rejects.toMatchObject({
      reason: "unscreened",
    });
  });

  it("refuses a testnet source under a live app ID before anything is signed", async () => {
    const cloud = platform({ env: "live" });
    const { engine } = engineWith(cloud);
    const w = createFakeEvmWallet({ chainId: 84532 });
    await expect(
      engine.quote({
        sourceChain: "Base_Sepolia",
        destinationChain: "Arc_Testnet",
        recipient: { address: RECIPIENT, chain: "Arc_Testnet" },
        amount: "1",
        adapter: w.adapter,
      }),
    ).rejects.toBeInstanceOf(ConfigError);
  });

  it("reports the burn and its mint, and keeps the recovery link with the transfer", async () => {
    const cloud = platform();
    const { engine, store } = engineWith(cloud);
    const w = wallet();
    const quote = await engine.quote(bridge(w.adapter));
    const onReported = vi.fn();
    const result = await engine.send(
      { adapter: w.adapter, quote },
      { onReported },
    );
    expect(result.kind).toBe("success");
    await settle();

    expect(cloud.reports[0]).toMatchObject({
      sourceChain: "Base",
      clientTransferId: quote.id,
    });
    expect(cloud.reports[0]).not.toHaveProperty("mintTxHash");
    expect(cloud.reports[1]).toMatchObject({
      mintTxHash: FORWARDED.forwardTxHash,
    });
    expect(onReported).toHaveBeenCalledWith({
      id: TRANSFER_ID,
      state: "reported",
      recoveryUrl: RECOVERY_URL,
    });
    const [record] = await store.list();
    expect(record?.cloud).toEqual({
      transferId: TRANSFER_ID,
      recoveryUrl: RECOVERY_URL,
    });
  });

  it("pays as usual when Whisk Cloud is unreachable", async () => {
    const cloud = platform({ down: true });
    const { engine } = engineWith(cloud);
    const w = wallet();
    const quote = await engine.quote(bridge(w.adapter));
    const result = await engine.send({ adapter: w.adapter, quote });
    expect(result.kind).toBe("success");
  });
});
