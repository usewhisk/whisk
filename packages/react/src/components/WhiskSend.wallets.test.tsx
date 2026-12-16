// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { WhiskClientConfig } from "../config/types.js";
import { WithWhisk, fakeEngine } from "../test/widget.js";

const SOLANA_PAYER = "9rihePU99zDWyAKgih6s4MRCwLcx5dGJNhHREeUCaNP6";

const wallets = {
  evm: { address: undefined as string | undefined, isConnected: false },
  solana: { connected: false },
};

vi.mock("wagmi", () => ({
  useAccount: () => ({
    address: wallets.evm.address,
    isConnected: wallets.evm.isConnected,
    chain: undefined,
  }),
  useConfig: () => ({}),
  useConnect: () => ({ connectors: [], connect: vi.fn(), reset: vi.fn() }),
  useDisconnect: () => ({ disconnect: vi.fn() }),
}));
vi.mock("@wagmi/core", () => ({
  getChainId: () => 5042002,
  switchChain: vi.fn(),
  sendTransaction: vi.fn(),
  waitForTransactionReceipt: vi.fn(),
}));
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
  useWallet: () =>
    wallets.solana.connected
      ? {
          connected: true,
          publicKey: { toBase58: () => SOLANA_PAYER },
          wallet: { adapter: { name: "Phantom" } },
        }
      : { connected: false, publicKey: null, wallet: null },
  useConnection: () => ({ connection: {} }),
}));

const { WhiskSend } = await import("./WhiskSend.js");

const config: WhiskClientConfig = {
  chains: ["Arc_Testnet", "Base_Sepolia", "Solana_Devnet"],
  wallets: [],
};

afterEach(() => {
  cleanup();
  wallets.evm = { address: undefined, isConnected: false };
  wallets.solana = { connected: false };
});

function sourceLabel(): string {
  return screen.getByRole("combobox", { name: "Source chain" }).textContent;
}

function widget(props: { sourceChain?: "Arc_Testnet" } = {}) {
  return (
    <WithWhisk engine={fakeEngine()} config={config}>
      <WhiskSend defaultSourceChain="Arc_Testnet" {...props} />
    </WithWhisk>
  );
}

describe("WhiskSend source chain and wallets", () => {
  it("moves the source to the wallet the payer just connected when the source chain has none", async () => {
    const { rerender } = render(widget());
    expect(sourceLabel()).toContain("Arc Testnet");
    expect(
      screen.getAllByRole("button", { name: "Connect wallet" }).length,
    ).toBeGreaterThan(0);

    wallets.solana = { connected: true };
    rerender(widget());

    await waitFor(() => expect(sourceLabel()).toContain("Solana Devnet"));
    expect(screen.getByText("9riheP…aNP6")).toBeDefined();
  });

  it("leaves a source the payer chose alone when a wallet was already connected", () => {
    wallets.solana = { connected: true };
    render(widget());
    expect(sourceLabel()).toContain("Arc Testnet");
  });

  it("keeps the source on the chain whose wallet is connected", async () => {
    wallets.evm = {
      address: "0x0000000000000000000000000000000000000010",
      isConnected: true,
    };
    const { rerender } = render(widget());
    wallets.solana = { connected: true };
    rerender(widget());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sourceLabel()).toContain("Arc Testnet");
  });

  it("never moves a source chain the integrator locked", async () => {
    const { rerender } = render(widget({ sourceChain: "Arc_Testnet" }));
    wallets.solana = { connected: true };
    rerender(widget({ sourceChain: "Arc_Testnet" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sourceLabel()).toContain("Arc Testnet");
  });
});
