import { supabase } from '../lib/supabaseClient';

const localKey = 'sautipay-local-records';

function localRead() {
  try {
    return JSON.parse(localStorage.getItem(localKey) || '{"receipts":[],"presets":[],"vouchers":[],"intents":[],"audit":[]}');
  } catch {
    return { receipts: [], presets: [], vouchers: [], intents: [], audit: [] };
  }
}
function localWrite(data) { localStorage.setItem(localKey, JSON.stringify(data)); }

async function ownerId() {
  if (!supabase) return null;
  const { data: sessionData } = await supabase.auth.getSession();
  if (sessionData.session?.user?.id) return sessionData.session.user.id;
  const { data, error } = await supabase.auth.signInAnonymously();
  if (error) throw error;
  return data.user?.id || null;
}

export async function saveReceipt(receipt) {
  if (supabase) {
    try {
      const owner_id = await ownerId();
      if (owner_id) {
        const { error } = await supabase.from('receipts').upsert({ ...receipt, owner_id }, { onConflict: 'intent_id' });
        if (!error) return;
        throw error;
      }
    } catch (error) { console.warn('Supabase receipt fallback:', error.message); }
  }
  const d = localRead(); d.receipts = [receipt, ...d.receipts.filter(x => x.intent_id !== receipt.intent_id)].slice(0, 500); localWrite(d);
}

export async function saveAudit(event) {
  if (supabase) {
    try {
      const owner_id = await ownerId();
      if (owner_id) {
        const { error } = await supabase.from('offline_sync_audit').insert({ ...event, owner_id });
        if (!error) return;
        throw error;
      }
    } catch (error) { console.warn('Supabase audit fallback:', error.message); }
  }
  const d = localRead(); d.audit.unshift(event); d.audit = d.audit.slice(0, 1000); localWrite(d);
}

export async function saveOfflineIntent(intent) {
  if (supabase) {
    try {
      const owner_id = await ownerId();
      if (owner_id) {
        const row = { id: intent.id, owner_id, nonce: intent.nonce, intent_type: intent.type, payer: intent.payer, payload: intent, status: intent.status || 'queued', signature: intent.signature || null, last_error: intent.lastError || null, created_at: intent.createdAt, updated_at: intent.updatedAt };
        const { error } = await supabase.from('offline_payment_intents').upsert(row, { onConflict: 'nonce' });
        if (!error) return;
        throw error;
      }
    } catch (error) { console.warn('Supabase offline intent fallback:', error.message); }
  }
  const d = localRead(); d.intents = [intent, ...d.intents.filter(x => x.id !== intent.id)].slice(0, 500); localWrite(d);
}

export async function saveVoucher(voucher) {
  if (supabase) {
    try {
      const owner_id = await ownerId();
      if (owner_id) {
        const row = { owner_id, intent_id: voucher.intent_id, authority: voucher.authority, beneficiary: voucher.beneficiary, voucher_id: voucher.voucherId, amount_lamports: voucher.amountLamports, expires_at: voucher.expiresAt ? new Date(voucher.expiresAt * 1000).toISOString() : null, status: voucher.status, signature: voucher.signature || null };
        const { error } = await supabase.from('vouchers').upsert(row, { onConflict: 'intent_id' });
        if (!error) return;
        throw error;
      }
    } catch (error) { console.warn('Supabase voucher fallback:', error.message); }
  }
  const d = localRead(); d.vouchers = [voucher, ...d.vouchers.filter(x => x.intent_id !== voucher.intent_id)].slice(0, 500); localWrite(d);
}

export async function loadPresets() {
  if (supabase) {
    try {
      const owner_id = await ownerId();
      if (owner_id) {
        const { data, error } = await supabase.from('merchant_presets').select('*').eq('owner_id', owner_id).order('created_at', { ascending: false });
        if (!error) return data || [];
        throw error;
      }
    } catch (error) { console.warn('Supabase preset fallback:', error.message); }
  }
  return localRead().presets;
}

export async function savePreset(preset) {
  if (supabase) {
    try {
      const owner_id = await ownerId();
      if (owner_id) {
        const { error } = await supabase.from('merchant_presets').insert({ ...preset, owner_id });
        if (!error) return;
        throw error;
      }
    } catch (error) { console.warn('Supabase preset fallback:', error.message); }
  }
  const d = localRead(); d.presets.unshift(preset); d.presets = d.presets.slice(0, 100); localWrite(d);
}
