import { useCallback, useEffect, useState } from 'react';
import { Connection, PublicKey, SystemProgram, Transaction, TransactionInstruction, LAMPORTS_PER_SOL } from '@solana/web3.js';
import { enqueueIntent, listIntents, updateIntent } from '../services/offlineQueue';
import { saveAudit, saveReceipt } from '../services/persistence';

const rpc = import.meta.env.VITE_SOLANA_RPC_URL || 'https://api.devnet.solana.com';
const cluster = import.meta.env.VITE_SOLANA_CLUSTER || 'devnet';
const programId = new PublicKey(import.meta.env.VITE_PROGRAM_ID || 'GFGQfnCieEKXZq64R9oYwmrxEcC6K6E5qkQNt71q7Pdu');
const connection = new Connection(rpc, 'confirmed');

const toLamports = (sol) => {
  if (typeof sol !== 'string' && typeof sol !== 'number') return NaN;
  const value = Number(sol);
  if (!Number.isFinite(value) || value <= 0) return NaN;
  const lamports = Math.round(value * LAMPORTS_PER_SOL);
  return Number.isSafeInteger(lamports) ? lamports : NaN;
};
const u64 = (n) => { const out = new Uint8Array(8); new DataView(out.buffer).setBigUint64(0, BigInt(n), true); return out; };
const i64 = (n) => { const out = new Uint8Array(8); new DataView(out.buffer).setBigInt64(0, BigInt(n), true); return out; };
const anchorDiscriminator = async (name) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`global:${name}`))).slice(0, 8);
const instructionData = async (name, parts) => {
  const head = await anchorDiscriminator(name);
  const chunks = [head, ...parts];
  const out = new Uint8Array(chunks.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of chunks) { out.set(part, offset); offset += part.length; }
  return out;
};
const deriveVault = (authority) => PublicKey.findProgramAddressSync([new TextEncoder().encode('vault'), authority.toBuffer()], programId)[0];
const deriveVoucher = (vault, voucherId) => PublicKey.findProgramAddressSync([new TextEncoder().encode('voucher'), vault.toBuffer(), u64(voucherId)], programId)[0];
const paymentIdFromUuid = (id) => BigInt('0x' + id.replaceAll('-', '').slice(0, 16));
const derivePaymentReceipt = (payer, paymentId) => PublicKey.findProgramAddressSync([new TextEncoder().encode('payment'), payer.toBuffer(), u64(paymentId)], programId)[0];

export function useSautiPaySolana() {
  const [wallet, setWallet] = useState(null);
  const [balance, setBalance] = useState(null);
  const [busy, setBusy] = useState(false);
  const [lastSignature, setLastSignature] = useState(null);
  const connected = Boolean(wallet);

  const refreshBalance = useCallback(async (key = wallet) => {
    if (!key) return null;
    try { const lamports = await connection.getBalance(key, 'confirmed'); const sol = lamports / LAMPORTS_PER_SOL; setBalance(sol); return sol; }
    catch (error) { throw new Error(`Could not read wallet balance: ${error.message}`); }
  }, [wallet]);

  const connectWallet = useCallback(async () => {
    if (!window.solana?.connect) throw new Error('Install a supported Solana wallet such as Phantom to continue.');
    try {
      const result = await window.solana.connect({ onlyIfTrusted: false });
      const key = new PublicKey(result.publicKey.toString());
      setWallet(key);
      await refreshBalance(key);
      return key;
    } catch (error) {
      throw new Error(error.message?.includes('User rejected') ? 'Wallet connection was rejected.' : `Wallet connection failed: ${error.message}`);
    }
  }, [refreshBalance]);

  useEffect(() => {
    const provider = window.solana;
    if (!provider) return;
    const disconnect = () => { setWallet(null); setBalance(null); };
    const accountChanged = (pubkey) => { if (!pubkey) disconnect(); else { const key = new PublicKey(pubkey.toString()); setWallet(key); refreshBalance(key).catch(() => setBalance(null)); } };
    provider.on?.('disconnect', disconnect); provider.on?.('accountChanged', accountChanged);
    return () => { provider.off?.('disconnect', disconnect); provider.off?.('accountChanged', accountChanged); };
  }, [refreshBalance]);

  const processIntent = useCallback(async (id) => {
    const intent = (await listIntents()).find(x => x.id === id);
    if (!intent || !navigator.onLine || intent.status === 'confirmed') return;
    if (intent.status === 'submitted' && intent.signature) {
      const status = await connection.getSignatureStatuses([intent.signature], { searchTransactionHistory: true });
      const value = status.value?.[0];
      if (value?.confirmationStatus && ['confirmed', 'finalized'].includes(value.confirmationStatus) && !value.err) {
        await updateIntent(id, { status: 'confirmed', confirmedAt: new Date().toISOString() });
        if (intent.type === 'payment') await saveReceipt({ intent_id: id, signature: intent.signature, payer: intent.payer, merchant: intent.merchant, amount_lamports: intent.amountLamports, currency: 'SOL', status: 'confirmed', memo: intent.memo || '' });
        await saveAudit({ intent_id: id, event: 'transaction_confirmed', status: 'confirmed', signature: intent.signature, details: { type: intent.type, recovered: true } });
        await refreshBalance(new PublicKey(intent.payer));
        return;
      }
    }
    if (!window.solana?.publicKey || window.solana.publicKey.toString() !== intent.payer) {
      await updateIntent(id, { status: 'awaiting_wallet', lastError: 'Reconnect the original wallet to continue.' });
      return;
    }
    setBusy(true);
    try {
      const payer = new PublicKey(intent.payer);
      let instruction;
      let receiptPda = null;
      let voucherPda = null;

      if (intent.type === 'payment') {
        const paymentId = paymentIdFromUuid(intent.id);
        receiptPda = derivePaymentReceipt(payer, paymentId);
        if (await connection.getAccountInfo(receiptPda, 'confirmed')) {
          await updateIntent(id, { status: 'confirmed', confirmedAt: new Date().toISOString(), receipt: receiptPda.toBase58() });
          await refreshBalance(payer);
          return;
        }
        const merchant = new PublicKey(intent.merchant);
        if (merchant.equals(payer)) throw new Error('Merchant address cannot be the payer wallet.');
        const available = await connection.getBalance(payer, 'confirmed');
        if (available <= intent.amountLamports) throw new Error('Insufficient balance. Keep SOL available for network fees.');
        instruction = new TransactionInstruction({ programId, keys: [{ pubkey: payer, isSigner: true, isWritable: true }, { pubkey: merchant, isSigner: false, isWritable: true }, { pubkey: receiptPda, isSigner: false, isWritable: true }, { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }], data: await instructionData('make_payment', [u64(paymentId), u64(intent.amountLamports)]) });
      } else if (intent.type === 'create_voucher') {
        const vault = new PublicKey(intent.vault); voucherPda = deriveVoucher(vault, intent.voucherId);
        if (await connection.getAccountInfo(voucherPda, 'confirmed')) {
          await updateIntent(id, { status: 'confirmed', voucher: voucherPda.toBase58(), confirmedAt: new Date().toISOString() });
          return;
        }
        instruction = new TransactionInstruction({ programId, keys: [{ pubkey: payer, isSigner: true, isWritable: true }, { pubkey: new PublicKey(intent.beneficiary), isSigner: false, isWritable: false }, { pubkey: vault, isSigner: false, isWritable: true }, { pubkey: voucherPda, isSigner: false, isWritable: true }, { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }], data: await instructionData('create_voucher', [u64(intent.voucherId), u64(intent.amountLamports), i64(intent.expiresAt || 0)]) });
      } else if (intent.type === 'claim_voucher') {
        const vault = new PublicKey(intent.vault); voucherPda = deriveVoucher(vault, intent.voucherId);
        const voucherAccount = await connection.getAccountInfo(voucherPda, 'confirmed');
        if (!voucherAccount) throw new Error('Voucher was not found on-chain.');
        if (voucherAccount.data.length > 120 && voucherAccount.data[120] === 1) {
          await updateIntent(id, { status: 'confirmed', confirmedAt: new Date().toISOString(), voucher: voucherPda.toBase58() });
          await refreshBalance(payer);
          return;
        }
        instruction = new TransactionInstruction({ programId, keys: [{ pubkey: payer, isSigner: true, isWritable: true }, { pubkey: vault, isSigner: false, isWritable: true }, { pubkey: voucherPda, isSigner: false, isWritable: true }], data: await anchorDiscriminator('claim_voucher') });
      } else throw new Error(`Unsupported intent type: ${intent.type}`);

      await updateIntent(id, { status: 'awaiting_signature', attempts: (intent.attempts || 0) + 1 });
      const tx = new Transaction().add(instruction); tx.feePayer = payer;
      const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed'); tx.recentBlockhash = blockhash;
      let signed;
      try { signed = await window.solana.signTransaction(tx); }
      catch (error) { throw new Error(error.message?.includes('User rejected') ? 'Signature approval was rejected.' : `Wallet signing failed: ${error.message}`); }
      let signature;
      try { signature = await connection.sendRawTransaction(signed.serialize(), { skipPreflight: false, maxRetries: 3 }); }
      catch (error) { throw new Error(`Transaction submission failed: ${error.message}`); }
      setLastSignature(signature);
      await updateIntent(id, { status: 'submitted', signature, submittedAt: new Date().toISOString() });
      await saveAudit({ intent_id: id, event: 'transaction_submitted', status: 'submitted', signature, details: { type: intent.type } });

      const confirmation = await connection.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, 'confirmed');
      if (confirmation.value.err) throw new Error(`Transaction failed on chain: ${JSON.stringify(confirmation.value.err)}`);

      await updateIntent(id, { status: 'confirmed', signature, confirmedAt: new Date().toISOString(), receipt: receiptPda?.toBase58(), voucher: voucherPda?.toBase58() });
      if (intent.type === 'payment') await saveReceipt({ intent_id: id, signature, payer: intent.payer, merchant: intent.merchant, amount_lamports: intent.amountLamports, currency: 'SOL', status: 'confirmed', memo: intent.memo || '' });
      await saveAudit({ intent_id: id, event: 'transaction_confirmed', status: 'confirmed', signature, details: { type: intent.type } });
      await refreshBalance(payer);
    } catch (error) {
      await updateIntent(id, { status: 'failed', lastError: error.message });
      await saveAudit({ intent_id: id, event: 'sync_failed', status: 'failed', details: { error: error.message, type: intent.type } });
      throw error;
    } finally { setBusy(false); }
  }, [refreshBalance]);

  const queueAction = useCallback(async (intent) => {
    await enqueueIntent(intent);
    await saveAudit({ intent_id: intent.id, event: 'intent_queued', status: 'queued', details: { type: intent.type, nonce: intent.nonce } });
    return intent;
  }, []);

  const createPaymentIntent = useCallback(async ({ merchant, amountSol, memo = '' }) => {
    if (!wallet) throw new Error('Connect your wallet first.');
    let merchantKey;
    try { merchantKey = new PublicKey(merchant.trim()); } catch { throw new Error('Enter a valid Solana merchant wallet address.'); }
    if (merchantKey.equals(wallet)) throw new Error('Merchant address cannot be the payer wallet.');
    const amount = toLamports(amountSol); if (!Number.isSafeInteger(amount) || amount < 1) throw new Error('Enter a valid SOL amount greater than zero.');
    const intent = await queueAction({ id: crypto.randomUUID(), nonce: crypto.randomUUID(), type: 'payment', payer: wallet.toBase58(), merchant: merchantKey.toBase58(), amountLamports: amount, memo });
    if (navigator.onLine) { try { await processIntent(intent.id); } catch (error) { /* Intent remains failed and retryable. */ } }
    return (await listIntents()).find(x => x.id === intent.id) || intent;
  }, [wallet, queueAction, processIntent]);

  const createVoucherIntent = useCallback(async ({ beneficiary, amountSol, voucherId = Math.floor(Date.now() * 1000 + Math.random() * 1000), expiresAt = 0 }) => {
    if (!wallet) throw new Error('Connect the issuing wallet first.');
    let beneficiaryKey;
    try { beneficiaryKey = new PublicKey(beneficiary.trim()); } catch { throw new Error('Enter a valid beneficiary Solana wallet address.'); }
    const amount = toLamports(amountSol); if (!Number.isSafeInteger(amount) || amount < 1) throw new Error('Enter a valid voucher amount greater than zero.');
    if (!Number.isSafeInteger(voucherId) || voucherId <= 0) throw new Error('Voucher ID must be a positive integer.');
    const vault = deriveVault(wallet);
    const intent = await queueAction({ id: crypto.randomUUID(), nonce: crypto.randomUUID(), type: 'create_voucher', payer: wallet.toBase58(), beneficiary: beneficiaryKey.toBase58(), vault: vault.toBase58(), voucherId, amountLamports: amount, expiresAt });
    if (navigator.onLine) { try { await processIntent(intent.id); } catch { /* retained for retry */ } }
    return intent;
  }, [wallet, queueAction, processIntent]);

  const claimVoucherIntent = useCallback(async ({ authority, voucherId }) => {
    if (!wallet) throw new Error('Connect the beneficiary wallet first.');
    if (!Number.isSafeInteger(voucherId) || voucherId <= 0) throw new Error('Invalid voucher identifier.');
    const vault = deriveVault(new PublicKey(authority));
    const intent = await queueAction({ id: crypto.randomUUID(), nonce: crypto.randomUUID(), type: 'claim_voucher', payer: wallet.toBase58(), authority: new PublicKey(authority).toBase58(), vault: vault.toBase58(), voucherId });
    if (navigator.onLine) { try { await processIntent(intent.id); } catch { /* retained for retry */ } }
    return intent;
  }, [wallet, queueAction, processIntent]);

  const submitDirect = useCallback(async (instruction) => {
    if (!wallet) throw new Error('Connect wallet first.');
    const tx = new Transaction().add(instruction); tx.feePayer = wallet;
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed'); tx.recentBlockhash = blockhash;
    let signed;
    try { signed = await window.solana.signTransaction(tx); } catch (error) { throw new Error(error.message?.includes('User rejected') ? 'Signature approval was rejected.' : `Wallet signing failed: ${error.message}`); }
    const signature = await connection.sendRawTransaction(signed.serialize(), { maxRetries: 3 });
    setLastSignature(signature);
    const result = await connection.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, 'confirmed');
    if (result.value.err) throw new Error('Transaction failed on chain.');
    await refreshBalance(wallet);
    return signature;
  }, [wallet, refreshBalance]);

  const initializeVault = useCallback(async () => {
    if (!wallet) throw new Error('Connect wallet first.');
    const vault = deriveVault(wallet);
    const existing = await connection.getAccountInfo(vault, 'confirmed');
    if (existing) return 'already-initialized';
    const ix = new TransactionInstruction({ programId, keys: [{ pubkey: wallet, isSigner: true, isWritable: true }, { pubkey: vault, isSigner: false, isWritable: true }, { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }], data: await anchorDiscriminator('initialize_vault') });
    return submitDirect(ix);
  }, [wallet, submitDirect]);

  const fundVault = useCallback(async (amountSol) => {
    if (!wallet) throw new Error('Connect wallet first.');
    const vault = deriveVault(wallet); const amount = toLamports(amountSol);
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('Enter a valid vault funding amount.');
    const ix = new TransactionInstruction({ programId, keys: [{ pubkey: wallet, isSigner: true, isWritable: true }, { pubkey: vault, isSigner: false, isWritable: true }, { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }], data: await instructionData('fund_vault', [u64(amount)]) });
    return submitDirect(ix);
  }, [wallet, submitDirect]);

  const explorerUrl = useCallback((signature) => signature ? `https://explorer.solana.com/tx/${signature}${cluster === 'mainnet-beta' ? '' : `?cluster=${cluster}`}` : null, []);

  return { wallet, balance, connected, busy, lastSignature, explorerUrl, connectWallet, refreshBalance, createPaymentIntent, createVoucherIntent, claimVoucherIntent, processIntent, initializeVault, fundVault, cluster };
}
