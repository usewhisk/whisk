// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  InvalidAddressError,
  RouteUnavailableError,
  ScreeningError,
  UserRejectedError,
} from "@usewhisk/core";
import {
  PAYER,
  RECIPIENT,
  WithWhisk,
  fakeEngine,
  sameChainQuote,
} from "../test/widget.js";

// wagmi's config is one object for the app's life; a fresh one per render
// would rebuild the adapter and requote on every render.
const wagmiConfig = vi.hoisted(() => ({}));
vi.mock("wagmi", () => ({
  useAccount: () => ({
    address: PAYER,
    isConnected: true,
    chain: { name: "Base" },
  }),
  useConfig: () => wagmiConfig,
  useConnect: () => ({ connectors: [], connect: vi.fn(), reset: vi.fn() }),
  useDisconnect: () => ({ disconnect: vi.fn() }),
}));
vi.mock("@wagmi/core", () => ({
  getChainId: () => 8453,
  switchChain: vi.fn(),
  sendTransaction: vi.fn(),
  waitForTransactionReceipt: vi.fn(),
}));
// The Stellar and Starknet kits only matter inside their providers, which
// these tests do not mount; their CommonJS builds do not load under vitest.
vi.mock("@creit.tech/stellar-wallets-kit", () => ({
  AlbedoModule: class {},
  FreighterModule: class {},
  HanaModule: class {},
  HotWalletModule: class {},
  LobstrModule: class {},
  RabetModule: class {},
  StellarWalletsKit: class {},
  WalletNetwork: {},
  xBullModule: class {},
}));
vi.mock("@starknet-io/get-starknet-core", () => ({ getStarknet: vi.fn() }));
vi.mock("@solana/wallet-adapter-react", () => ({
  useWallet: () => ({ connected: false, publicKey: null, wallet: null }),
  useConnection: () => ({ connection: {} }),
}));

const { WhiskSend } = await import("./WhiskSend.js");

afterEach(cleanup);

describe("WhiskSend errors", () => {
  it("#89 shows a failed send instead of leaving an unhandled rejection", async () => {
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => rejections.push(reason);
    process.on("unhandledRejection", onRejection);

    const engine = fakeEngine();
    engine.send.mockRejectedValue(new Error("RPC exploded"));
    render(
      <WithWhisk engine={engine}>
        <WhiskSend defaultRecipient={RECIPIENT} defaultAmount="5" />
      </WithWhisk>,
    );

    const button = await screen.findByRole("button", { name: "Send USDC" });
    await waitFor(() =>
      expect((button as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(button);

    expect((await screen.findByRole("alert")).textContent).toContain(
      "RPC exploded",
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    process.off("unhandledRejection", onRejection);
    expect(rejections).toEqual([]);
    expect((button as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("WhiskSend unmintable recipient", () => {
  it("says why the USDC contract is refused and keeps the button off", async () => {
    const engine = fakeEngine();
    const message =
      "This is the USDC contract on Base, not a wallet. USDC sent here is lost.";
    engine.quote.mockRejectedValue(
      new InvalidAddressError(RECIPIENT, undefined, message),
    );
    render(
      <WithWhisk engine={engine}>
        <WhiskSend defaultRecipient={RECIPIENT} defaultAmount="5" />
      </WithWhisk>,
    );

    expect(await screen.findByText(message)).toBeTruthy();
    const send = screen.getByRole("button", { name: "Send USDC" });
    expect((send as HTMLButtonElement).disabled).toBe(true);
    expect(engine.send).not.toHaveBeenCalled();
  });
});

describe("WhiskSend with Whisk Cloud", () => {
  const RECOVERY_URL =
    "https://dashboard.usewhisk.xyz/r/trf_01JABCDEFGHJKMNPQRSTVWXYZ0";

  it("refuses a screened payment with a neutral message and keeps the button off", async () => {
    const engine = fakeEngine();
    engine.quote.mockRejectedValue(new ScreeningError("hit"));
    render(
      <WithWhisk engine={engine}>
        <WhiskSend defaultRecipient={RECIPIENT} defaultAmount="5" />
      </WithWhisk>,
    );
    expect(
      await screen.findByText("This payment can't be completed."),
    ).toBeTruthy();
    const send = screen.getByRole("button", { name: "Send USDC" });
    expect((send as HTMLButtonElement).disabled).toBe(true);
    expect(engine.send).not.toHaveBeenCalled();
  });

  it("links to the transfer's recovery page once Whisk Cloud has it", async () => {
    const engine = fakeEngine();
    engine.send.mockImplementation(async (_params, listeners) => {
      listeners?.onReported?.({
        id: "trf_01JABCDEFGHJKMNPQRSTVWXYZ0",
        state: "reported",
        recoveryUrl: RECOVERY_URL,
      });
      return {
        kind: "success",
        finalTxHash: `0x${"cd".repeat(32)}`,
        steps: [],
      };
    });
    render(
      <WithWhisk engine={engine}>
        <WhiskSend defaultRecipient={RECIPIENT} defaultAmount="5" />
      </WithWhisk>,
    );
    const button = await screen.findByRole("button", { name: "Send USDC" });
    await waitFor(() =>
      expect((button as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(button);
    const link = await screen.findByRole("link", {
      name: "Track this transfer",
    });
    expect(link.getAttribute("href")).toBe(RECOVERY_URL);
    expect(link.getAttribute("rel")).toBe("noreferrer noopener");
  });
});

describe("WhiskSend quoting", () => {
  it("says it is getting a quote while one is in flight, then offers to send", async () => {
    const engine = fakeEngine();
    let finish: (quote: ReturnType<typeof sameChainQuote>) => void = () =>
      undefined;
    engine.quote.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    render(
      <WithWhisk engine={engine}>
        <WhiskSend defaultRecipient={RECIPIENT} defaultAmount="5" />
      </WithWhisk>,
    );
    const waiting = await screen.findByRole("button", {
      name: "Getting a quote…",
    });
    expect((waiting as HTMLButtonElement).disabled).toBe(true);
    finish(sameChainQuote("5"));
    expect(
      await screen.findByRole("button", { name: "Send USDC" }),
    ).toBeDefined();
  });
});

describe("WhiskSend balance", () => {
  it("says when the transfer went through but the merchant fee was not paid", async () => {
    const engine = fakeEngine();
    engine.send.mockResolvedValue({
      kind: "success",
      finalTxHash: `0x${"ab".repeat(32)}`,
      steps: [],
      customFee: {
        status: "unpaid",
        amount: "1",
        error: new UserRejectedError(),
      },
    });
    render(
      <WithWhisk engine={engine}>
        <WhiskSend defaultRecipient={RECIPIENT} defaultAmount="5" />
      </WithWhisk>,
    );
    const button = await screen.findByRole("button", { name: "Send USDC" });
    await waitFor(() =>
      expect((button as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(button);
    const status = await screen.findByRole("status");
    expect(status.textContent).toContain("Sent.");
    expect(status.textContent).toContain("The 1 USDC fee was not paid");
    expect(status.textContent).toContain("User rejected");
  });

  it("shows the payer's USDC and fills Max from the engine", async () => {
    const engine = fakeEngine();
    engine.balance.mockResolvedValue(12_500_000n);
    engine.maxSendable.mockResolvedValue({
      amount: "12.4975",
      balance: 12_500_000n,
      gasReserve: 2_500n,
    });
    render(
      <WithWhisk engine={engine}>
        <WhiskSend defaultRecipient={RECIPIENT} />
      </WithWhisk>,
    );

    expect(await screen.findByText("Balance 12.5 USDC")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Max" }));
    await waitFor(() =>
      expect(
        (screen.getByPlaceholderText("0.00") as HTMLInputElement).value,
      ).toBe("12.4975"),
    );
    expect(engine.maxSendable).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceChain: "Base",
        destinationChain: "Base",
      }),
    );
  });
});

describe("WhiskSend undeployed Starknet recipient", () => {
  it("asks the payer to confirm the address before it quotes", async () => {
    const engine = fakeEngine();
    engine.quote.mockImplementation(
      async (params: {
        amount: string;
        allowUndeployedRecipient?: boolean;
      }) => {
        if (!params.allowUndeployedRecipient) {
          throw new RouteUnavailableError(
            "recipient_not_deployed",
            "No Starknet account is deployed at this address.",
            "starknet",
          );
        }
        return sameChainQuote(params.amount);
      },
    );
    render(
      <WithWhisk engine={engine}>
        <WhiskSend defaultRecipient={RECIPIENT} defaultAmount="5" />
      </WithWhisk>,
    );

    const send = await screen.findByRole("button", { name: "Send USDC" });
    const confirm = await screen.findByRole("button", {
      name: "It's my wallet, continue",
    });
    expect((send as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(confirm);
    await waitFor(() =>
      expect((send as HTMLButtonElement).disabled).toBe(false),
    );
    expect(engine.quote).toHaveBeenLastCalledWith(
      expect.objectContaining({
        recipient: expect.objectContaining({ address: RECIPIENT }),
        allowUndeployedRecipient: true,
      }),
    );
    expect(
      screen.queryByRole("button", { name: "It's my wallet, continue" }),
    ).toBeNull();
  });
});
