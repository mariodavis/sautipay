import * as anchor from "@coral-xyz/anchor";
import { SystemProgram, Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import { expect } from "chai";

describe("sautipay integration", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = anchor.workspace.Sautipay as anchor.Program;
  const authority = provider.wallet.publicKey;
  const beneficiary = Keypair.generate();
  const unauthorized = Keypair.generate();
  const merchant = Keypair.generate();
  const voucherId = new anchor.BN(2048);
  const paymentId = new anchor.BN(99001);
  let vault: PublicKey;
  let voucher: PublicKey;
  let paymentReceipt: PublicKey;

  before(async () => {
    [vault] = PublicKey.findProgramAddressSync([Buffer.from("vault"), authority.toBuffer()], program.programId);
    [voucher] = PublicKey.findProgramAddressSync([Buffer.from("voucher"), vault.toBuffer(), voucherId.toArrayLike(Buffer, "le", 8)], program.programId);
    [paymentReceipt] = PublicKey.findProgramAddressSync([Buffer.from("payment"), authority.toBuffer(), paymentId.toArrayLike(Buffer, "le", 8)], program.programId);
    const airdrop = await provider.connection.requestAirdrop(beneficiary.publicKey, LAMPORTS_PER_SOL / 10);
    await provider.connection.confirmTransaction(airdrop, "confirmed");
  });

  it("initializes and funds a deterministic vault", async () => {
    await program.methods.initializeVault().accounts({ authority, vault, systemProgram: SystemProgram.programId }).rpc();
    await program.methods.fundVault(new anchor.BN(LAMPORTS_PER_SOL)).accounts({ funder: authority, vault, systemProgram: SystemProgram.programId }).rpc();
    const account = await program.account.vault.fetch(vault);
    expect(account.authority.toBase58()).to.equal(authority.toBase58());
    expect(account.totalFunded.toNumber()).to.equal(LAMPORTS_PER_SOL);
  });

  it("rejects zero voucher amounts", async () => {
    let rejected = false;
    try {
      await program.methods.createVoucher(new anchor.BN(2049), new anchor.BN(0), new anchor.BN(0)).accounts({ authority, beneficiary: beneficiary.publicKey, vault, voucher: PublicKey.findProgramAddressSync([Buffer.from("voucher"), vault.toBuffer(), new anchor.BN(2049).toArrayLike(Buffer, "le", 8)], program.programId)[0], systemProgram: SystemProgram.programId }).rpc();
    } catch { rejected = true; }
    expect(rejected).to.equal(true);
  });

  it("creates a voucher and rejects unauthorized claims", async () => {
    await program.methods.createVoucher(voucherId, new anchor.BN(LAMPORTS_PER_SOL / 10), new anchor.BN(0)).accounts({ authority, beneficiary: beneficiary.publicKey, vault, voucher, systemProgram: SystemProgram.programId }).rpc();
    const account = await program.account.voucher.fetch(voucher);
    expect(account.beneficiary.toBase58()).to.equal(beneficiary.publicKey.toBase58());
    expect(account.claimed).to.equal(false);

    let unauthorizedClaim = false;
    try {
      await program.methods.claimVoucher().accounts({ beneficiary: unauthorized.publicKey, vault, voucher }).signers([unauthorized]).rpc();
    } catch { unauthorizedClaim = true; }
    expect(unauthorizedClaim).to.equal(true);
  });

  it("claims once and rejects a duplicate claim", async () => {
    const before = await provider.connection.getBalance(beneficiary.publicKey);
    await program.methods.claimVoucher().accounts({ beneficiary: beneficiary.publicKey, vault, voucher }).signers([beneficiary]).rpc();
    const after = await provider.connection.getBalance(beneficiary.publicKey);
    expect(after).to.be.greaterThan(before);
    const account = await program.account.voucher.fetch(voucher);
    expect(account.claimed).to.equal(true);

    let replayRejected = false;
    try {
      await program.methods.claimVoucher().accounts({ beneficiary: beneficiary.publicKey, vault, voucher }).signers([beneficiary]).rpc();
    } catch { replayRejected = true; }
    expect(replayRejected).to.equal(true);
  });

  it("rejects an expired voucher", async () => {
    const expiredId = new anchor.BN(2050);
    const [expiredVoucher] = PublicKey.findProgramAddressSync([Buffer.from("voucher"), vault.toBuffer(), expiredId.toArrayLike(Buffer, "le", 8)], program.programId);
    await program.methods.createVoucher(expiredId, new anchor.BN(1000), new anchor.BN(Math.floor(Date.now() / 1000) - 3600)).accounts({ authority, beneficiary: beneficiary.publicKey, vault, voucher: expiredVoucher, systemProgram: SystemProgram.programId }).rpc().then(() => { throw new Error("expired voucher should not initialize"); }).catch((error: any) => {
      expect(error.message).to.not.equal("expired voucher should not initialize");
    });
  });

  it("settles a micropayment once and rejects a replayed receipt", async () => {
    const amount = new anchor.BN(25_000_000);
    const before = await provider.connection.getBalance(merchant.publicKey);
    await program.methods.makePayment(paymentId, amount).accounts({ payer: authority, merchant: merchant.publicKey, receipt: paymentReceipt, systemProgram: SystemProgram.programId }).rpc();
    const after = await provider.connection.getBalance(merchant.publicKey);
    expect(after - before).to.equal(amount.toNumber());
    const receipt = await program.account.paymentReceipt.fetch(paymentReceipt);
    expect(receipt.amount.toNumber()).to.equal(amount.toNumber());

    let replayRejected = false;
    try {
      await program.methods.makePayment(paymentId, amount).accounts({ payer: authority, merchant: merchant.publicKey, receipt: paymentReceipt, systemProgram: SystemProgram.programId }).rpc();
    } catch { replayRejected = true; }
    expect(replayRejected).to.equal(true);
  });
});
