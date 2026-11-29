import React from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Gift, Volume2, ShieldCheck } from 'lucide-react';
import { speak } from '../services/voice';
export default function VoucherClaimCard({ voucher, onClaim }) {
  const claimUrl = `${window.location.origin}/?claim=${encodeURIComponent(voucher.voucherId)}&authority=${encodeURIComponent(voucher.authority || '')}`;
  const announce = () => speak(`Community voucher. ${voucher.label}. ${voucher.amountKes ? `Approximately ${Math.round(voucher.amountKes)} Kenya shillings.` : `${voucher.amountSol || 0} SOL.`} ${voucher.terms}.`);
  return <article className="voucher-card">
    <div className="voucher-top"><span className="icon-chip"><Gift size={18}/></span><span className="eyebrow">COMMUNITY VOUCHER</span><span className="verified"><ShieldCheck size={14}/> VERIFIED FORMAT</span></div>
    <h3>{voucher.label}</h3><div className="voucher-value">{voucher.amountKes ? `≈ KES ${Math.round(voucher.amountKes).toLocaleString('en-KE')}` : `${Number(voucher.amountSol || 0).toFixed(4)} SOL`}</div>
    <p>{voucher.terms}</p><div className="qr-wrap"><QRCodeSVG value={claimUrl} size={128} bgColor="#ffffff" fgColor="#101827"/><div><strong>Scan to claim</strong><small>Unique voucher reference</small><code>{voucher.id}</code></div></div>
    <div className="voucher-actions"><button className="btn-secondary" onClick={announce}><Volume2 size={16}/> Hear terms</button><button className="btn-primary" onClick={() => onClaim?.(voucher)}>Continue to claim</button></div>
  </article>;
}
