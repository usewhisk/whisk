import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  Keypair as StellarKeypair,
  MuxedAccount,
  Account as StellarAccount,
  StrKey,
} from "@stellar/stellar-sdk";
import {
  Avalanche,
  Base,
  CCTP_FORWARD_HOOK_DATA,
  Solana,
  Starknet,
  Stellar,
  buildSolanaForwarderHookData,
  buildStellarForwarderHookData,
  canonicalToStellarSubunits,
  contractStrkeyToBytes32Hex,
  toBytes32,
  type IrisMessage,
} from "@usewhisk/cctp";
import type { Chain } from "../types/chain.js";
import type { WhiskAdapter } from "./adapter.js";
import { createWhisk } from "./createWhisk.js";
import {
  createFakeEvmWallet,
  createFakeIris,
  createFakeSolanaWallet,
  createFakeStarknetWallet,
  createFakeStellarWallet,
  type DecodedBurn,
  type FakeIris,
} from "../test/harness/index.js";

const EVM_RECIPIENT = "0x0000000000000000000000000000000000000020";
const STELLAR_RECIPIENT = StellarKeypair.random().publicKey();
const STARKNET_RECIPIENT = `0x04${"ab".repeat(31)}`;
const ZERO32: `0x${string}` = `0x${"0".repeat(64)}`;
const NONCE = `0x${"cd".repeat(32)}`;

const word = (hex: string) => hex.replace(/^0x/, "").padStart(64, "0");
const u32 = (n: number) => n.toString(16).padStart(8, "0");

function burnMessage(source: number, destination: number): `0x${string}` {
  return `0x${[
    u32(1),
    u32(source),
    u32(destination),
    word(NONCE),
    word("0x0"),
    word("0x0"),
    word("0x0"),
    u32(1000),
    u32(1000),
    u32(1),
    word("0x0"),
    word("0x0"),
    word(5_000_000n.toString(16)),
    word("0x0"),
    word("0x0"),
    word("0x0"),
    word("0x0"),
  ].join("")}`;
}

function attested(source: number, destination: number): IrisMessage {
  return {
    message: burnMessage(source, destination),
    attestation: `0x${"22".repeat(65)}`,
    eventNonce: NONCE,
    status: "complete",
    cctpVersion: 2,
  };
}

const FORWARDED: IrisMessage = {
  ...attested(Base.cctpDomain, 3),
  forwardState: "COMPLETE",
  forwardTxHash: `0x${"ff".repeat(32)}`,
};

let iris: FakeIris;
beforeEach(() => {
  iris = createFakeIris();
  vi.stubGlobal("fetch", () => {
    throw new Error("the engine used the global fetch");
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const engineFor = (
  source: Chain,
  destination: Chain,
  options: { useForwarder?: boolean } = {},
) =>
  createWhisk({ chains: [source, destination], fetch: iris.fetch, ...options });

function baseWallet() {
  const wallet = createFakeEvmWallet({ chainId: Base.evmChainId });
  wallet.fund(Base.evmChainId, Base.usdc, 100_000_000n);
  return wallet;
}

function solanaAta(owner: string): `0x${string}` {
  const ata = getAssociatedTokenAddressSync(
    new PublicKey(Solana.usdc),
    new PublicKey(owner),
  );
  return `0x${Buffer.from(ata.toBytes()).toString("hex")}`;
}

function solanaForwardHook(owner: string): `0x${string}` {
  return buildSolanaForwarderHookData(new PublicKey(owner).toBytes());
}

const SOLANA_FORWARD_TX = "5".repeat(88);

function forwardedTo(source: number, destination: number): IrisMessage {
  return {
    ...attested(source, destination),
    forwardState: "COMPLETE",
    forwardTxHash: SOLANA_FORWARD_TX,
  };
}

function askedForAccountSetup(): boolean {
  return iris.requests.some(
    (r) =>
      r.url.pathname.startsWith("/v2/burn/USDC/fees/") &&
      r.url.searchParams.get("includeRecipientSetup") === "true",
  );
}

const STELLAR_FORWARDER = contractStrkeyToBytes32Hex(Stellar.cctpForwarder);

type Route = {
  source: Chain;
  destination: Chain;
  recipient: string;
  sourceAdapter: WhiskAdapter;
  destinationAdapter?: WhiskAdapter;
  message: IrisMessage;
  useForwarder?: boolean;
};

async function send(route: Route) {
  const engine = engineFor(route.source, route.destination, {
    ...(route.useForwarder !== undefined && {
      useForwarder: route.useForwarder,
    }),
  });
  const quote = await engine.quote({
    sourceChain: route.source,
    destinationChain: route.destination,
    recipient: { address: route.recipient, chain: route.destination },
    amount: "5",
    adapter: route.sourceAdapter,
    ...(route.destinationAdapter && {
      destinationAdapter: route.destinationAdapter,
    }),
  });
  iris.replyToMessages({ message: route.message });
  const result = await engine.send({
    adapter: route.sourceAdapter,
    quote,
    ...(route.destinationAdapter && {
      destinationAdapter: route.destinationAdapter,
    }),
  });
  return { engine, quote, result };
}

async function refusesWithoutDestinationWallet(route: Route) {
  const engine = engineFor(route.source, route.destination, {
    ...(route.useForwarder !== undefined && {
      useForwarder: route.useForwarder,
    }),
  });
  const quote = await engine.quote({
    sourceChain: route.source,
    destinationChain: route.destination,
    recipient: { address: route.recipient, chain: route.destination },
    amount: "5",
    adapter: route.sourceAdapter,
    destinationAdapter: route.destinationAdapter!,
  });
  await expect(
    engine.send({ adapter: route.sourceAdapter, quote }),
  ).rejects.toMatchObject({
    code: "ROUTE_UNAVAILABLE",
    reason: "destination_adapter_required",
  });
}

function expectBurn(
  burns: readonly DecodedBurn[],
  expected: Partial<DecodedBurn>,
) {
  expect(burns).toHaveLength(1);
  expect(burns[0]).toMatchObject(expected);
}

describe("EVM source", () => {
  it("EVM to EVM: Circle forwards, fees paid upfront", async () => {
    const wallet = baseWallet();
    const { result } = await send({
      source: "Base",
      destination: "Arbitrum",
      recipient: EVM_RECIPIENT,
      sourceAdapter: wallet.adapter,
      message: FORWARDED,
    });
    expect(result.kind).toBe("success");
    expect(wallet.feeBurns).toHaveLength(1);
    expect(wallet.feeBurns[0]).toMatchObject({
      amount: 5_000_000n,
      destinationDomain: 3,
      mintRecipient: toBytes32(EVM_RECIPIENT),
      destinationCaller: ZERO32,
    });
    expect(iris.quoteRequests[0]?.body.requests).toEqual([
      { type: "FORWARD" },
      { type: "PRE_FINALITY" },
    ]);
  });

  it("EVM to EVM: an expired quote burns nothing", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const wallet = baseWallet();
    const engine = engineFor("Base", "Arbitrum");
    const quote = await engine.quote({
      sourceChain: "Base",
      destinationChain: "Arbitrum",
      recipient: { address: EVM_RECIPIENT, chain: "Arbitrum" },
      amount: "5",
      adapter: wallet.adapter,
    });
    vi.setSystemTime(Date.now() + 60_001);
    await expect(
      engine.send({ adapter: wallet.adapter, quote }),
    ).rejects.toMatchObject({ code: "QUOTE_EXPIRED" });
    expect(wallet.batches).toEqual([]);
  });

  it("EVM to Solana: Circle forwards and creates the USDC account, with only the EVM wallet", async () => {
    const wallet = baseWallet();
    const owner = createFakeSolanaWallet(Solana).address;
    const { quote, result } = await send({
      source: "Base",
      destination: "Solana",
      recipient: owner,
      sourceAdapter: wallet.adapter,
      message: forwardedTo(Base.cctpDomain, Solana.cctpDomain),
    });
    expect(result).toMatchObject({
      kind: "success",
      finalTxHash: SOLANA_FORWARD_TX,
    });
    expect(quote.feeMode).toBe("maxFee");
    expect(quote.subunits.forwarderFee).toBeGreaterThan(0n);
    expect(askedForAccountSetup()).toBe(true);
    expect(wallet.feeBurns).toEqual([]);
    expectBurn(wallet.burns, {
      amount: quote.subunits.burnAmount,
      destinationDomain: Solana.cctpDomain,
      mintRecipient: solanaAta(owner),
      destinationCaller: ZERO32,
      maxFee: quote.subunits.maxFee,
      hookData: solanaForwardHook(owner),
    });
  });

  it("EVM to Solana: a failed forward keeps the burn for recovery", async () => {
    const wallet = baseWallet();
    const owner = createFakeSolanaWallet(Solana).address;
    const { result } = await send({
      source: "Base",
      destination: "Solana",
      recipient: owner,
      sourceAdapter: wallet.adapter,
      message: {
        ...attested(Base.cctpDomain, Solana.cctpDomain),
        forwardState: "FAILED",
      },
    });
    expect(result.kind).toBe("failure");
    if (result.kind !== "failure") return;
    expect(result.raw).toMatchObject({
      sourceDomain: Base.cctpDomain,
      destinationDomain: Solana.cctpDomain,
      burnTxHash: expect.any(String),
      message: expect.any(String),
      attestation: expect.any(String),
    });
  });

  it("EVM to Solana: mints with the Solana wallet when forwarding is off", async () => {
    const wallet = baseWallet();
    const solana = createFakeSolanaWallet(Solana);
    const route: Route = {
      source: "Base",
      destination: "Solana",
      recipient: solana.address,
      sourceAdapter: wallet.adapter,
      destinationAdapter: solana.adapter,
      message: attested(Base.cctpDomain, Solana.cctpDomain),
      useForwarder: false,
    };
    const { result } = await send(route);
    expect(result.kind).toBe("success");
    expect(wallet.feeBurns[0]).toMatchObject({
      destinationDomain: Solana.cctpDomain,
      mintRecipient: solanaAta(solana.address),
      destinationCaller: ZERO32,
    });
    expect(solana.mints).toHaveLength(1);

    const again = baseWallet();
    await refusesWithoutDestinationWallet({
      ...route,
      sourceAdapter: again.adapter,
    });
    expect(again.batches).toEqual([]);
  });

  it("EVM to Stellar: burns to the CctpForwarder with the recipient in hookData", async () => {
    const wallet = baseWallet();
    const stellar = createFakeStellarWallet(Stellar);
    const route: Route = {
      source: "Base",
      destination: "Stellar",
      recipient: STELLAR_RECIPIENT,
      sourceAdapter: wallet.adapter,
      destinationAdapter: stellar.adapter,
      message: attested(Base.cctpDomain, Stellar.cctpDomain),
    };
    const { quote, result } = await send(route);
    expect(result.kind).toBe("success");
    expectBurn(wallet.burns, {
      destinationDomain: Stellar.cctpDomain,
      mintRecipient: STELLAR_FORWARDER,
      destinationCaller: STELLAR_FORWARDER,
      maxFee: quote.subunits.maxFee,
      hookData: buildStellarForwarderHookData(STELLAR_RECIPIENT),
    });
    expect(stellar.invocations).toContain("mint_and_forward");

    const again = baseWallet();
    await refusesWithoutDestinationWallet({
      ...route,
      sourceAdapter: again.adapter,
    });
    expect(again.batches).toEqual([]);
  });

  it("EVM to Starknet: mints with the Starknet wallet", async () => {
    const wallet = baseWallet();
    const starknet = createFakeStarknetWallet(Starknet);
    const route: Route = {
      source: "Base",
      destination: "Starknet",
      recipient: STARKNET_RECIPIENT,
      sourceAdapter: wallet.adapter,
      destinationAdapter: starknet.adapter,
      message: attested(Base.cctpDomain, Starknet.cctpDomain),
    };
    const { result } = await send(route);
    expect(result.kind).toBe("success");
    expect(wallet.feeBurns[0]).toMatchObject({
      destinationDomain: Starknet.cctpDomain,
      mintRecipient: `0x${word(STARKNET_RECIPIENT)}`,
      destinationCaller: ZERO32,
    });
    expect(starknet.entrypoints).toContain("receive_message");

    const again = baseWallet();
    await refusesWithoutDestinationWallet({
      ...route,
      sourceAdapter: again.adapter,
    });
    expect(again.batches).toEqual([]);
  });
});

describe("Solana source", () => {
  it("Solana to EVM: Circle forwards", async () => {
    const solana = createFakeSolanaWallet(Solana);
    const { quote, result } = await send({
      source: "Solana",
      destination: "Base",
      recipient: EVM_RECIPIENT,
      sourceAdapter: solana.adapter,
      message: {
        ...FORWARDED,
        message: burnMessage(Solana.cctpDomain, Base.cctpDomain),
      },
    });
    expect(result.kind).toBe("success");
    expectBurn(solana.burns, {
      amount: quote.subunits.burnAmount,
      destinationDomain: Base.cctpDomain,
      mintRecipient: toBytes32(EVM_RECIPIENT),
      destinationCaller: ZERO32,
      maxFee: quote.subunits.maxFee,
      hookData: CCTP_FORWARD_HOOK_DATA,
    });
  });

  it("Solana to Stellar: burns to the CctpForwarder", async () => {
    const solana = createFakeSolanaWallet(Solana);
    const stellar = createFakeStellarWallet(Stellar);
    const route: Route = {
      source: "Solana",
      destination: "Stellar",
      recipient: STELLAR_RECIPIENT,
      sourceAdapter: solana.adapter,
      destinationAdapter: stellar.adapter,
      message: attested(Solana.cctpDomain, Stellar.cctpDomain),
    };
    const { quote, result } = await send(route);
    expect(result.kind).toBe("success");
    expectBurn(solana.burns, {
      destinationDomain: Stellar.cctpDomain,
      mintRecipient: STELLAR_FORWARDER,
      destinationCaller: STELLAR_FORWARDER,
      maxFee: quote.subunits.maxFee,
      hookData: buildStellarForwarderHookData(STELLAR_RECIPIENT),
    });
    expect(stellar.invocations).toContain("mint_and_forward");

    const again = createFakeSolanaWallet(Solana);
    await refusesWithoutDestinationWallet({
      ...route,
      sourceAdapter: again.adapter,
    });
    expect(again.burns).toEqual([]);
  });

  it("Solana to Starknet: mints with the Starknet wallet", async () => {
    const solana = createFakeSolanaWallet(Solana);
    const starknet = createFakeStarknetWallet(Starknet);
    const route: Route = {
      source: "Solana",
      destination: "Starknet",
      recipient: STARKNET_RECIPIENT,
      sourceAdapter: solana.adapter,
      destinationAdapter: starknet.adapter,
      message: attested(Solana.cctpDomain, Starknet.cctpDomain),
    };
    const { quote, result } = await send(route);
    expect(result.kind).toBe("success");
    expectBurn(solana.burns, {
      destinationDomain: Starknet.cctpDomain,
      mintRecipient: `0x${word(STARKNET_RECIPIENT)}`,
      destinationCaller: ZERO32,
      maxFee: quote.subunits.maxFee,
    });
    expect(starknet.entrypoints).toContain("receive_message");

    const again = createFakeSolanaWallet(Solana);
    await refusesWithoutDestinationWallet({
      ...route,
      sourceAdapter: again.adapter,
    });
    expect(again.burns).toEqual([]);
  });
});

describe("Stellar source", () => {
  it("Stellar to EVM: Circle forwards, with only the Stellar wallet", async () => {
    const stellar = createFakeStellarWallet(Stellar);
    const { quote, result } = await send({
      source: "Stellar",
      destination: "Base",
      recipient: EVM_RECIPIENT,
      sourceAdapter: stellar.adapter,
      message: {
        ...FORWARDED,
        message: burnMessage(Stellar.cctpDomain, Base.cctpDomain),
      },
    });
    expect(result).toMatchObject({
      kind: "success",
      finalTxHash: FORWARDED.forwardTxHash,
    });
    expect(quote.subunits.forwarderFee).toBeGreaterThan(0n);
    expect(stellar.invocations).toContain("deposit_for_burn_with_hook");
    expectBurn(stellar.burns, {
      destinationDomain: Base.cctpDomain,
      mintRecipient: toBytes32(EVM_RECIPIENT),
      destinationCaller: ZERO32,
      maxFee: canonicalToStellarSubunits(quote.subunits.maxFee),
      hookData: CCTP_FORWARD_HOOK_DATA,
    });
  });

  it("Stellar to EVM: a failed forward keeps the burn for recovery", async () => {
    const stellar = createFakeStellarWallet(Stellar);
    const { result } = await send({
      source: "Stellar",
      destination: "Base",
      recipient: EVM_RECIPIENT,
      sourceAdapter: stellar.adapter,
      message: {
        ...attested(Stellar.cctpDomain, Base.cctpDomain),
        forwardState: "FAILED",
      },
    });
    expect(result.kind).toBe("failure");
    if (result.kind !== "failure") return;
    expect(result.raw).toMatchObject({
      sourceDomain: Stellar.cctpDomain,
      destinationDomain: Base.cctpDomain,
      burnTxHash: expect.any(String),
      message: expect.any(String),
      attestation: expect.any(String),
    });
  });

  it("Stellar to EVM: mints with the EVM wallet when forwarding is off", async () => {
    const stellar = createFakeStellarWallet(Stellar);
    const evm = createFakeEvmWallet({ chainId: Base.evmChainId });
    const route: Route = {
      source: "Stellar",
      destination: "Base",
      recipient: EVM_RECIPIENT,
      sourceAdapter: stellar.adapter,
      destinationAdapter: evm.adapter,
      message: attested(Stellar.cctpDomain, Base.cctpDomain),
      useForwarder: false,
    };
    const { quote, result } = await send(route);
    expect(result.kind).toBe("success");
    expect(quote.subunits.forwarderFee).toBe(0n);
    expect(stellar.invocations).not.toContain("deposit_for_burn_with_hook");
    expectBurn(stellar.burns, {
      destinationDomain: Base.cctpDomain,
      mintRecipient: toBytes32(EVM_RECIPIENT),
      destinationCaller: ZERO32,
      maxFee: canonicalToStellarSubunits(quote.subunits.maxFee),
    });
    expect(evm.mints.map((m) => m.chainId)).toEqual([Base.evmChainId]);

    const again = createFakeStellarWallet(Stellar);
    await refusesWithoutDestinationWallet({
      ...route,
      sourceAdapter: again.adapter,
    });
    expect(again.burns).toEqual([]);
  });

  it("Stellar to Solana: Circle forwards and creates the USDC account, with only the Stellar wallet", async () => {
    const stellar = createFakeStellarWallet(Stellar);
    const owner = createFakeSolanaWallet(Solana).address;
    const { quote, result } = await send({
      source: "Stellar",
      destination: "Solana",
      recipient: owner,
      sourceAdapter: stellar.adapter,
      message: forwardedTo(Stellar.cctpDomain, Solana.cctpDomain),
    });
    expect(result).toMatchObject({
      kind: "success",
      finalTxHash: SOLANA_FORWARD_TX,
    });
    expect(quote.subunits.forwarderFee).toBeGreaterThan(0n);
    expect(askedForAccountSetup()).toBe(true);
    expectBurn(stellar.burns, {
      destinationDomain: Solana.cctpDomain,
      mintRecipient: solanaAta(owner),
      destinationCaller: ZERO32,
      maxFee: canonicalToStellarSubunits(quote.subunits.maxFee),
      hookData: solanaForwardHook(owner),
    });
  });

  it("Stellar to Solana: mints with the Solana wallet when forwarding is off", async () => {
    const stellar = createFakeStellarWallet(Stellar);
    const solana = createFakeSolanaWallet(Solana);
    const route: Route = {
      source: "Stellar",
      destination: "Solana",
      recipient: solana.address,
      sourceAdapter: stellar.adapter,
      destinationAdapter: solana.adapter,
      message: attested(Stellar.cctpDomain, Solana.cctpDomain),
      useForwarder: false,
    };
    const { quote, result } = await send(route);
    expect(result.kind).toBe("success");
    expectBurn(stellar.burns, {
      destinationDomain: Solana.cctpDomain,
      mintRecipient: solanaAta(solana.address),
      destinationCaller: ZERO32,
      maxFee: quote.subunits.maxFee,
    });
    expect(solana.mints).toHaveLength(1);

    const again = createFakeStellarWallet(Stellar);
    await refusesWithoutDestinationWallet({
      ...route,
      sourceAdapter: again.adapter,
    });
    expect(again.burns).toEqual([]);
  });

  it("Stellar to Starknet: mints with the Starknet wallet", async () => {
    const stellar = createFakeStellarWallet(Stellar);
    const starknet = createFakeStarknetWallet(Starknet);
    const route: Route = {
      source: "Stellar",
      destination: "Starknet",
      recipient: STARKNET_RECIPIENT,
      sourceAdapter: stellar.adapter,
      destinationAdapter: starknet.adapter,
      message: attested(Stellar.cctpDomain, Starknet.cctpDomain),
    };
    const { quote, result } = await send(route);
    expect(result.kind).toBe("success");
    expectBurn(stellar.burns, {
      destinationDomain: Starknet.cctpDomain,
      mintRecipient: `0x${word(STARKNET_RECIPIENT)}`,
      destinationCaller: ZERO32,
      maxFee: quote.subunits.maxFee,
    });
    expect(starknet.entrypoints).toContain("receive_message");

    const again = createFakeStellarWallet(Stellar);
    await refusesWithoutDestinationWallet({
      ...route,
      sourceAdapter: again.adapter,
    });
    expect(again.burns).toEqual([]);
  });
});

describe("Starknet source", () => {
  it("Starknet to EVM: Circle forwards, with only the Starknet wallet", async () => {
    const starknet = createFakeStarknetWallet(Starknet);
    const { quote, result } = await send({
      source: "Starknet",
      destination: "Base",
      recipient: EVM_RECIPIENT,
      sourceAdapter: starknet.adapter,
      message: {
        ...FORWARDED,
        message: burnMessage(Starknet.cctpDomain, Base.cctpDomain),
      },
    });
    expect(result).toMatchObject({
      kind: "success",
      finalTxHash: FORWARDED.forwardTxHash,
    });
    expect(quote.subunits.forwarderFee).toBeGreaterThan(0n);
    expect(starknet.entrypoints).toContain("deposit_for_burn_with_hook");
    expectBurn(starknet.burns, {
      amount: quote.subunits.burnAmount,
      destinationDomain: Base.cctpDomain,
      mintRecipient: toBytes32(EVM_RECIPIENT),
      destinationCaller: ZERO32,
      maxFee: quote.subunits.maxFee,
      hookData: CCTP_FORWARD_HOOK_DATA,
    });
  });

  it("Starknet to EVM: a failed forward keeps the burn for recovery", async () => {
    const starknet = createFakeStarknetWallet(Starknet);
    const { result } = await send({
      source: "Starknet",
      destination: "Base",
      recipient: EVM_RECIPIENT,
      sourceAdapter: starknet.adapter,
      message: {
        ...attested(Starknet.cctpDomain, Base.cctpDomain),
        forwardState: "FAILED",
      },
    });
    expect(result.kind).toBe("failure");
    if (result.kind !== "failure") return;
    expect(result.raw).toMatchObject({
      sourceDomain: Starknet.cctpDomain,
      destinationDomain: Base.cctpDomain,
      burnTxHash: expect.any(String),
      message: expect.any(String),
      attestation: expect.any(String),
    });
  });

  it("Starknet to EVM: mints with the EVM wallet when forwarding is off", async () => {
    const starknet = createFakeStarknetWallet(Starknet);
    const evm = createFakeEvmWallet({ chainId: Base.evmChainId });
    const route: Route = {
      source: "Starknet",
      destination: "Base",
      recipient: EVM_RECIPIENT,
      sourceAdapter: starknet.adapter,
      destinationAdapter: evm.adapter,
      message: attested(Starknet.cctpDomain, Base.cctpDomain),
      useForwarder: false,
    };
    const { quote, result } = await send(route);
    expect(result.kind).toBe("success");
    expect(quote.subunits.forwarderFee).toBe(0n);
    expect(starknet.entrypoints).not.toContain("deposit_for_burn_with_hook");
    expectBurn(starknet.burns, {
      destinationDomain: Base.cctpDomain,
      mintRecipient: toBytes32(EVM_RECIPIENT),
      destinationCaller: ZERO32,
      maxFee: quote.subunits.maxFee,
    });
    expect(evm.mints.map((m) => m.chainId)).toEqual([Base.evmChainId]);

    const again = createFakeStarknetWallet(Starknet);
    await refusesWithoutDestinationWallet({
      ...route,
      sourceAdapter: again.adapter,
    });
    expect(again.burns).toEqual([]);
  });

  it("Starknet to Solana: Circle forwards and creates the USDC account, with only the Starknet wallet", async () => {
    const starknet = createFakeStarknetWallet(Starknet);
    const owner = createFakeSolanaWallet(Solana).address;
    const { quote, result } = await send({
      source: "Starknet",
      destination: "Solana",
      recipient: owner,
      sourceAdapter: starknet.adapter,
      message: forwardedTo(Starknet.cctpDomain, Solana.cctpDomain),
    });
    expect(result).toMatchObject({
      kind: "success",
      finalTxHash: SOLANA_FORWARD_TX,
    });
    expect(quote.subunits.forwarderFee).toBeGreaterThan(0n);
    expect(askedForAccountSetup()).toBe(true);
    expectBurn(starknet.burns, {
      destinationDomain: Solana.cctpDomain,
      mintRecipient: solanaAta(owner),
      destinationCaller: ZERO32,
      maxFee: quote.subunits.maxFee,
      hookData: solanaForwardHook(owner),
    });
  });

  it("Starknet to Solana: mints with the Solana wallet when forwarding is off", async () => {
    const starknet = createFakeStarknetWallet(Starknet);
    const solana = createFakeSolanaWallet(Solana);
    const route: Route = {
      source: "Starknet",
      destination: "Solana",
      recipient: solana.address,
      sourceAdapter: starknet.adapter,
      destinationAdapter: solana.adapter,
      message: attested(Starknet.cctpDomain, Solana.cctpDomain),
      useForwarder: false,
    };
    const { quote, result } = await send(route);
    expect(result.kind).toBe("success");
    expectBurn(starknet.burns, {
      destinationDomain: Solana.cctpDomain,
      mintRecipient: solanaAta(solana.address),
      destinationCaller: ZERO32,
      maxFee: quote.subunits.maxFee,
    });
    expect(solana.mints).toHaveLength(1);

    const again = createFakeStarknetWallet(Starknet);
    await refusesWithoutDestinationWallet({
      ...route,
      sourceAdapter: again.adapter,
    });
    expect(again.burns).toEqual([]);
  });

  it("Starknet to Stellar: burns to the CctpForwarder", async () => {
    const starknet = createFakeStarknetWallet(Starknet);
    const stellar = createFakeStellarWallet(Stellar);
    const route: Route = {
      source: "Starknet",
      destination: "Stellar",
      recipient: STELLAR_RECIPIENT,
      sourceAdapter: starknet.adapter,
      destinationAdapter: stellar.adapter,
      message: attested(Starknet.cctpDomain, Stellar.cctpDomain),
    };
    const { quote, result } = await send(route);
    expect(result.kind).toBe("success");
    expectBurn(starknet.burns, {
      destinationDomain: Stellar.cctpDomain,
      mintRecipient: STELLAR_FORWARDER,
      destinationCaller: STELLAR_FORWARDER,
      maxFee: quote.subunits.maxFee,
    });
    expect(stellar.invocations).toContain("mint_and_forward");

    const again = createFakeStarknetWallet(Starknet);
    await refusesWithoutDestinationWallet({
      ...route,
      sourceAdapter: again.adapter,
    });
    expect(again.burns).toEqual([]);
  });
});

describe("into Solana without forwarding, the recipient is checked before the burn", () => {
  // receive_message cannot create the USDC account, so a burn to a recipient
  // without one would sit unminted.
  const sources = [
    {
      source: "Base" as const,
      domain: Base.cctpDomain,
      wallet: () => {
        const wallet = baseWallet();
        return { adapter: wallet.adapter, burned: () => wallet.batches };
      },
    },
    {
      source: "Stellar" as const,
      domain: Stellar.cctpDomain,
      wallet: () => {
        const wallet = createFakeStellarWallet(Stellar);
        return { adapter: wallet.adapter, burned: () => wallet.burns };
      },
    },
    {
      source: "Starknet" as const,
      domain: Starknet.cctpDomain,
      wallet: () => {
        const wallet = createFakeStarknetWallet(Starknet);
        return { adapter: wallet.adapter, burned: () => wallet.burns };
      },
    },
  ];

  it.each(sources)(
    "$source to Solana: no USDC account for the recipient burns nothing",
    async ({ source, domain, wallet }) => {
      const sender = wallet();
      const solana = createFakeSolanaWallet(Solana);
      solana.missing.add(
        getAssociatedTokenAddressSync(
          new PublicKey(Solana.usdc),
          new PublicKey(solana.address),
        ).toBase58(),
      );
      const { result } = await send({
        source,
        destination: "Solana",
        recipient: solana.address,
        sourceAdapter: sender.adapter,
        destinationAdapter: solana.adapter,
        message: attested(domain, Solana.cctpDomain),
        useForwarder: false,
      });
      expect(result.kind).toBe("failure");
      expect(result.kind === "failure" && result.error).toMatchObject({
        code: "ROUTE_UNAVAILABLE",
        reason: "recipient_account_missing",
      });
      expect(sender.burned()).toEqual([]);
      expect(solana.mints).toEqual([]);
    },
  );

  it.each(sources)(
    "$source to Solana: a Solana wallet on the wrong cluster burns nothing",
    async ({ source, domain, wallet }) => {
      const sender = wallet();
      const solana = createFakeSolanaWallet(Solana);
      const { result } = await send({
        source,
        destination: "Solana",
        recipient: solana.address,
        sourceAdapter: sender.adapter,
        destinationAdapter: {
          ...solana.adapter,
          getCluster: async () => "devnet",
        },
        message: attested(domain, Solana.cctpDomain),
        useForwarder: false,
      });
      expect(result.kind).toBe("failure");
      expect(sender.burned()).toEqual([]);
      expect(solana.mints).toEqual([]);
    },
  );
});

describe("into Stellar, the recipient is checked before the burn", () => {
  // mint_and_forward pays the recipient through the USDC contract, which
  // fails for a classic account without an authorized trustline.
  const sources = [
    {
      source: "Base" as const,
      domain: Base.cctpDomain,
      wallet: () => {
        const wallet = baseWallet();
        return { adapter: wallet.adapter, burned: () => wallet.batches };
      },
    },
    {
      source: "Solana" as const,
      domain: Solana.cctpDomain,
      wallet: () => {
        const wallet = createFakeSolanaWallet(Solana);
        return { adapter: wallet.adapter, burned: () => wallet.burns };
      },
    },
    {
      source: "Starknet" as const,
      domain: Starknet.cctpDomain,
      wallet: () => {
        const wallet = createFakeStarknetWallet(Starknet);
        return { adapter: wallet.adapter, burned: () => wallet.burns };
      },
    },
  ];

  const sendToStellar = (
    source: (typeof sources)[number],
    recipient: string,
    destinationAdapter: WhiskAdapter,
  ) => {
    const sender = source.wallet();
    return send({
      source: source.source,
      destination: "Stellar",
      recipient,
      sourceAdapter: sender.adapter,
      destinationAdapter,
      message: attested(source.domain, Stellar.cctpDomain),
    }).then(({ result }) => ({ result, burned: sender.burned() }));
  };

  it.each(sources)(
    "$source to Stellar: no USDC trustline for the recipient burns nothing",
    async (source) => {
      const stellar = createFakeStellarWallet(Stellar);
      stellar.noTrustline.add(STELLAR_RECIPIENT);
      const { result, burned } = await sendToStellar(
        source,
        STELLAR_RECIPIENT,
        stellar.adapter,
      );
      expect(result.kind).toBe("failure");
      expect(result.kind === "failure" && result.error).toMatchObject({
        code: "ROUTE_UNAVAILABLE",
        reason: "recipient_account_missing",
      });
      expect(burned).toEqual([]);
      expect(stellar.invocations).toEqual([]);
    },
  );

  it.each(sources)(
    "$source to Stellar: a trustline the issuer has not authorized burns nothing",
    async (source) => {
      const stellar = createFakeStellarWallet(Stellar);
      stellar.unauthorized.add(STELLAR_RECIPIENT);
      const { result, burned } = await sendToStellar(
        source,
        STELLAR_RECIPIENT,
        stellar.adapter,
      );
      expect(result.kind).toBe("failure");
      expect(result.kind === "failure" && result.error).toMatchObject({
        code: "ROUTE_UNAVAILABLE",
        reason: "recipient_account_missing",
      });
      expect(burned).toEqual([]);
    },
  );

  it.each(sources)(
    "$source to Stellar: a Stellar wallet on the wrong network burns nothing",
    async (source) => {
      const stellar = createFakeStellarWallet(Stellar);
      const { result, burned } = await sendToStellar(
        source,
        STELLAR_RECIPIENT,
        { ...stellar.adapter, getNetwork: async () => "testnet" },
      );
      expect(result.kind).toBe("failure");
      expect(result.kind === "failure" && result.error).toMatchObject({
        code: "WRONG_CHAIN",
      });
      expect(burned).toEqual([]);
      expect(stellar.invocations).toEqual([]);
    },
  );

  it.each(sources)(
    "$source to Stellar: a muxed recipient is checked on its base account",
    async (source) => {
      const stellar = createFakeStellarWallet(Stellar);
      const muxed = new MuxedAccount(
        new StellarAccount(STELLAR_RECIPIENT, "0"),
        "7",
      ).accountId();
      stellar.noTrustline.add(STELLAR_RECIPIENT);
      const { result, burned } = await sendToStellar(
        source,
        muxed,
        stellar.adapter,
      );
      expect(result.kind).toBe("failure");
      expect(stellar.trustlineReads).toEqual([STELLAR_RECIPIENT]);
      expect(burned).toEqual([]);
    },
  );

  it.each(sources)(
    "$source to Stellar: a contract recipient needs no trustline",
    async (source) => {
      const stellar = createFakeStellarWallet(Stellar);
      const contract = StrKey.encodeContract(Buffer.alloc(32, 7));
      const { result } = await sendToStellar(source, contract, stellar.adapter);
      expect(result.kind).toBe("success");
      expect(stellar.trustlineReads).toEqual([]);
    },
  );

  it.each(sources)(
    "$source to Stellar: a wallet that cannot read trustlines burns nothing",
    async (source) => {
      const stellar = createFakeStellarWallet(Stellar);
      const { getTrustline: _unused, ...withoutReader } = stellar.adapter;
      const { result, burned } = await sendToStellar(
        source,
        STELLAR_RECIPIENT,
        withoutReader,
      );
      expect(result.kind).toBe("failure");
      expect(result.kind === "failure" && result.error).toMatchObject({
        code: "CONFIG_ERROR",
      });
      expect(burned).toEqual([]);
    },
  );
});

describe("into Starknet, the destination wallet is checked before the burn", () => {
  const sources = [
    {
      source: "Base" as const,
      domain: Base.cctpDomain,
      wallet: () => {
        const wallet = baseWallet();
        return { adapter: wallet.adapter, burned: () => wallet.batches };
      },
    },
    {
      source: "Solana" as const,
      domain: Solana.cctpDomain,
      wallet: () => {
        const wallet = createFakeSolanaWallet(Solana);
        return { adapter: wallet.adapter, burned: () => wallet.burns };
      },
    },
    {
      source: "Stellar" as const,
      domain: Stellar.cctpDomain,
      wallet: () => {
        const wallet = createFakeStellarWallet(Stellar);
        return { adapter: wallet.adapter, burned: () => wallet.burns };
      },
    },
  ];

  it.each(sources)(
    "$source to Starknet: a Starknet wallet on the wrong chain burns nothing",
    async ({ source, domain, wallet }) => {
      const sender = wallet();
      const starknet = createFakeStarknetWallet(Starknet);
      const { result } = await send({
        source,
        destination: "Starknet",
        recipient: STARKNET_RECIPIENT,
        sourceAdapter: sender.adapter,
        destinationAdapter: {
          ...starknet.adapter,
          getChainId: async () => "0x534e5f5345504f4c4941",
        },
        message: attested(domain, Starknet.cctpDomain),
      });
      expect(result.kind).toBe("failure");
      expect(result.kind === "failure" && result.error).toMatchObject({
        code: "WRONG_CHAIN",
      });
      expect(sender.burned()).toEqual([]);
      expect(starknet.entrypoints).toEqual([]);
    },
  );
});

describe("a Starknet recipient is checked when quoting", () => {
  const ETH_ADDRESS = `0x${"ab".repeat(20)}`;

  function quoteInto(
    recipient: string,
    options: {
      starknet?: ReturnType<typeof createFakeStarknetWallet>;
      allowUndeployedRecipient?: boolean;
      fetch?: typeof fetch;
    } = {},
  ) {
    const wallet = baseWallet();
    const starknet = options.starknet ?? createFakeStarknetWallet(Starknet);
    const engine = createWhisk({
      chains: ["Base", "Starknet"],
      fetch: options.fetch ?? iris.fetch,
    });
    const quote = engine.quote({
      sourceChain: "Base",
      destinationChain: "Starknet",
      recipient: { address: recipient, chain: "Starknet" },
      amount: "5",
      adapter: wallet.adapter,
      destinationAdapter: starknet.adapter,
      ...(options.allowUndeployedRecipient && {
        allowUndeployedRecipient: true,
      }),
    });
    return { engine, quote, wallet, starknet };
  }

  it.each([
    ["an Ethereum address", ETH_ADDRESS],
    [
      "an Ethereum address padded to 32 bytes",
      `0x${"0".repeat(24)}${"ab".repeat(20)}`,
    ],
  ])("refuses %s", async (_, address) => {
    const { quote, wallet } = quoteInto(address);
    await expect(quote).rejects.toMatchObject({
      code: "INVALID_ADDRESS",
      message: expect.stringMatching(/Ethereum address/),
    });
    expect(wallet.batches).toEqual([]);
  });

  it("refuses a value past the end of Starknet's address range", async () => {
    const { quote } = quoteInto(`0x08${"0".repeat(62)}`);
    await expect(quote).rejects.toMatchObject({ code: "INVALID_ADDRESS" });
  });

  it("refuses an address with no deployed account", async () => {
    iris.setStarknetUndeployed(STARKNET_RECIPIENT);
    const { quote, wallet } = quoteInto(STARKNET_RECIPIENT);
    await expect(quote).rejects.toMatchObject({
      code: "ROUTE_UNAVAILABLE",
      reason: "recipient_not_deployed",
      ecosystem: "starknet",
    });
    expect(wallet.batches).toEqual([]);
  });

  it("bridges to an undeployed account once the payer confirms it", async () => {
    iris.setStarknetUndeployed(STARKNET_RECIPIENT);
    const { engine, quote, wallet, starknet } = quoteInto(STARKNET_RECIPIENT, {
      allowUndeployedRecipient: true,
    });
    iris.replyToMessages({
      message: attested(Base.cctpDomain, Starknet.cctpDomain),
    });
    const result = await engine.send({
      adapter: wallet.adapter,
      destinationAdapter: starknet.adapter,
      quote: await quote,
    });
    expect(result.kind).toBe("success");
    expect(wallet.feeBurns[0]).toMatchObject({
      mintRecipient: `0x${word(STARKNET_RECIPIENT)}`,
    });
  });

  it("asks to confirm new fees, not the account again, when fees rise", async () => {
    iris.setStarknetUndeployed(STARKNET_RECIPIENT);
    const { engine, quote, wallet, starknet } = quoteInto(STARKNET_RECIPIENT, {
      allowUndeployedRecipient: true,
    });
    const confirmed = await quote;
    iris.replyToQuote({ fee: 600_000n });
    await expect(
      engine.send({
        adapter: wallet.adapter,
        destinationAdapter: starknet.adapter,
        quote: confirmed,
      }),
    ).rejects.toMatchObject({ code: "QUOTE_CHANGED" });
    expect(wallet.batches).toEqual([]);
  });

  it("takes the connected Starknet wallet's own address without asking", async () => {
    const starknet = createFakeStarknetWallet(Starknet);
    iris.setStarknetUndeployed(starknet.address);
    const unpadded = `0x${BigInt(starknet.address).toString(16)}`;
    const { quote } = quoteInto(unpadded, { starknet });
    await expect(quote).resolves.toMatchObject({
      recipient: { address: unpadded },
    });
  });

  it("refuses to quote when the Starknet RPC cannot say", async () => {
    const down: typeof fetch = async (input, init) => {
      if (String(init?.body).includes("starknet_getClassHashAt")) {
        return new Response("unavailable", { status: 503 });
      }
      return iris.fetch(input, init);
    };
    const { quote, wallet } = quoteInto(STARKNET_RECIPIENT, { fetch: down });
    await expect(quote).rejects.toMatchObject({
      message: expect.stringMatching(/starknet_getClassHashAt/),
    });
    expect(wallet.batches).toEqual([]);
  });

  it("checks a same-chain Starknet send the same way", async () => {
    iris.setStarknetUndeployed(STARKNET_RECIPIENT);
    const starknet = createFakeStarknetWallet(Starknet);
    const engine = createWhisk({ chains: ["Starknet"], fetch: iris.fetch });
    const quote = (recipient: string) =>
      engine.quote({
        sourceChain: "Starknet",
        destinationChain: "Starknet",
        recipient: { address: recipient, chain: "Starknet" },
        amount: "5",
        adapter: starknet.adapter,
      });
    await expect(quote(ETH_ADDRESS)).rejects.toMatchObject({
      code: "INVALID_ADDRESS",
    });
    await expect(quote(STARKNET_RECIPIENT)).rejects.toMatchObject({
      reason: "recipient_not_deployed",
    });
  });
});

describe("into EVM, an address USDC can never reach is refused before the burn", () => {
  const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

  const quoteInto = (
    recipient: string,
    sourceAdapter: WhiskAdapter,
    source: Chain = "Solana",
  ) =>
    engineFor(source, "Avalanche").quote({
      sourceChain: source,
      destinationChain: "Avalanche",
      recipient: { address: recipient, chain: "Avalanche" },
      amount: "5",
      adapter: sourceAdapter,
    });

  it.each([
    ["checksummed", Avalanche.usdc],
    ["lowercase", Avalanche.usdc.toLowerCase()],
  ])("refuses the destination's USDC contract, %s", async (_, address) => {
    const solana = createFakeSolanaWallet(Solana);
    await expect(quoteInto(address, solana.adapter)).rejects.toMatchObject({
      code: "INVALID_ADDRESS",
      message:
        "This is the USDC contract on Avalanche, not a wallet. USDC sent here is lost.",
    });
    expect(solana.burns).toEqual([]);
  });

  it("refuses the zero address", async () => {
    const wallet = baseWallet();
    await expect(
      quoteInto(ZERO_ADDRESS, wallet.adapter, "Base"),
    ).rejects.toMatchObject({
      code: "INVALID_ADDRESS",
      message: "The zero address cannot receive USDC.",
    });
    expect(wallet.batches).toEqual([]);
  });

  it("refuses them on a same-chain send too", async () => {
    const wallet = baseWallet();
    const engine = createWhisk({ chains: ["Base"], fetch: iris.fetch });
    const quote = (recipient: string) =>
      engine.quote({
        sourceChain: "Base",
        destinationChain: "Base",
        recipient: { address: recipient, chain: "Base" },
        amount: "5",
        adapter: wallet.adapter,
      });
    await expect(quote(Base.usdc)).rejects.toMatchObject({
      message:
        "This is the USDC contract on Base, not a wallet. USDC sent here is lost.",
    });
    await expect(quote(ZERO_ADDRESS)).rejects.toMatchObject({
      message: "The zero address cannot receive USDC.",
    });
    expect(wallet.batches).toEqual([]);
  });

  it("still quotes an ordinary address", async () => {
    const solana = createFakeSolanaWallet(Solana);
    await expect(
      quoteInto(EVM_RECIPIENT, solana.adapter),
    ).resolves.toMatchObject({ recipient: { address: EVM_RECIPIENT } });
  });
});
