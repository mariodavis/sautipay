use anchor_lang::prelude::*;
use anchor_lang::system_program::{self, Transfer};

declare_id!("GFGQfnCieEKXZq64R9oYwmrxEcC6K6E5qkQNt71q7Pdu");

#[program]
pub mod sautipay {
    use super::*;

    pub fn initialize_vault(ctx: Context<InitializeVault>) -> Result<()> {
        let vault = &mut ctx.accounts.vault;
        vault.authority = ctx.accounts.authority.key();
        vault.bump = ctx.bumps.vault;
        vault.total_funded = 0;
        vault.reserved_lamports = 0;
        Ok(())
    }

    pub fn fund_vault(ctx: Context<FundVault>, amount: u64) -> Result<()> {
        require!(amount > 0, SautiPayError::InvalidAmount);
        let cpi_accounts = Transfer {
            from: ctx.accounts.funder.to_account_info(),
            to: ctx.accounts.vault.to_account_info(),
        };
        system_program::transfer(
            CpiContext::new(ctx.accounts.system_program.to_account_info(), cpi_accounts),
            amount,
        )?;
        let vault = &mut ctx.accounts.vault;
        vault.total_funded = vault.total_funded.checked_add(amount).ok_or(SautiPayError::MathOverflow)?;
        Ok(())
    }

    pub fn create_voucher(ctx: Context<CreateVoucher>, voucher_id: u64, amount: u64, expires_at: i64) -> Result<()> {
        require!(voucher_id > 0, SautiPayError::InvalidVoucherId);
        require!(amount > 0, SautiPayError::InvalidAmount);
        require!(expires_at == 0 || expires_at > Clock::get()?.unix_timestamp, SautiPayError::VoucherExpired);
        let vault = &mut ctx.accounts.vault;
        require!(vault.authority == ctx.accounts.authority.key(), SautiPayError::Unauthorized);
        let available = ctx.accounts.vault.to_account_info().lamports()
            .checked_sub(Rent::get()?.minimum_balance(Vault::SPACE))
            .and_then(|value| value.checked_sub(vault.reserved_lamports))
            .ok_or(SautiPayError::InsufficientVaultFunds)?;
        require!(available >= amount, SautiPayError::InsufficientVaultFunds);
        vault.reserved_lamports = vault.reserved_lamports.checked_add(amount).ok_or(SautiPayError::MathOverflow)?;
        let voucher = &mut ctx.accounts.voucher;
        voucher.vault = vault.key();
        voucher.authority = ctx.accounts.authority.key();
        voucher.beneficiary = ctx.accounts.beneficiary.key();
        voucher.voucher_id = voucher_id;
        voucher.amount = amount;
        voucher.claimed = false;
        voucher.created_at = Clock::get()?.unix_timestamp;
        voucher.expires_at = expires_at;
        voucher.bump = ctx.bumps.voucher;
        Ok(())
    }

    pub fn claim_voucher(ctx: Context<ClaimVoucher>) -> Result<()> {
        let voucher = &mut ctx.accounts.voucher;
        require!(!voucher.claimed, SautiPayError::AlreadyClaimed);
        require!(voucher.beneficiary == ctx.accounts.beneficiary.key(), SautiPayError::Unauthorized);
        require!(voucher.expires_at == 0 || voucher.expires_at > Clock::get()?.unix_timestamp, SautiPayError::VoucherExpired);
        let amount = voucher.amount;
        let vault_info = ctx.accounts.vault.to_account_info();
        let beneficiary_info = ctx.accounts.beneficiary.to_account_info();
        let rent_floor = Rent::get()?.minimum_balance(Vault::SPACE);
        let remaining = vault_info.lamports().checked_sub(amount).ok_or(SautiPayError::InsufficientVaultFunds)?;
        require!(remaining >= rent_floor, SautiPayError::InsufficientVaultFunds);
        **vault_info.try_borrow_mut_lamports()? = remaining;
        **beneficiary_info.try_borrow_mut_lamports()? = beneficiary_info.lamports()
            .checked_add(amount).ok_or(SautiPayError::MathOverflow)?;
        let vault = &mut ctx.accounts.vault;
        vault.reserved_lamports = vault.reserved_lamports.checked_sub(amount).ok_or(SautiPayError::MathOverflow)?;
        voucher.claimed = true;
        Ok(())
    }

    pub fn make_payment(ctx: Context<MakePayment>, payment_id: u64, amount: u64) -> Result<()> {
        require!(payment_id > 0, SautiPayError::InvalidPaymentId);
        require!(amount > 0, SautiPayError::InvalidAmount);
        let cpi_accounts = Transfer {
            from: ctx.accounts.payer.to_account_info(),
            to: ctx.accounts.merchant.to_account_info(),
        };
        system_program::transfer(
            CpiContext::new(ctx.accounts.system_program.to_account_info(), cpi_accounts),
            amount,
        )?;
        let receipt = &mut ctx.accounts.receipt;
        receipt.payer = ctx.accounts.payer.key();
        receipt.merchant = ctx.accounts.merchant.key();
        receipt.payment_id = payment_id;
        receipt.amount = amount;
        receipt.created_at = Clock::get()?.unix_timestamp;
        receipt.bump = ctx.bumps.receipt;
        Ok(())
    }
}

#[derive(Accounts)]
pub struct InitializeVault<'info> {
    #[account(mut)] pub authority: Signer<'info>,
    #[account(init, payer = authority, space = Vault::SPACE, seeds = [b"vault", authority.key().as_ref()], bump)]
    pub vault: Account<'info, Vault>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct FundVault<'info> {
    #[account(mut)] pub funder: Signer<'info>,
    #[account(mut, seeds = [b"vault", vault.authority.as_ref()], bump = vault.bump)]
    pub vault: Account<'info, Vault>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(voucher_id: u64, amount: u64, expires_at: i64)]
pub struct CreateVoucher<'info> {
    #[account(mut)] pub authority: Signer<'info>,
    /// CHECK: Beneficiary is stored and must sign to claim.
    pub beneficiary: UncheckedAccount<'info>,
    #[account(mut, seeds = [b"vault", authority.key().as_ref()], bump = vault.bump, has_one = authority)]
    pub vault: Account<'info, Vault>,
    #[account(init, payer = authority, space = Voucher::SPACE, seeds = [b"voucher", vault.key().as_ref(), &voucher_id.to_le_bytes()], bump)]
    pub voucher: Account<'info, Voucher>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ClaimVoucher<'info> {
    #[account(mut)] pub beneficiary: Signer<'info>,
    #[account(mut, seeds = [b"vault", vault.authority.as_ref()], bump = vault.bump)]
    pub vault: Account<'info, Vault>,
    #[account(mut, seeds = [b"voucher", vault.key().as_ref(), &voucher.voucher_id.to_le_bytes()], bump = voucher.bump, has_one = vault, has_one = beneficiary)]
    pub voucher: Account<'info, Voucher>,
}

#[derive(Accounts)]
#[instruction(payment_id: u64)]
pub struct MakePayment<'info> {
    #[account(mut)] pub payer: Signer<'info>,
    /// CHECK: Destination account; the on-chain instruction performs a validated SOL transfer.
    #[account(mut)] pub merchant: UncheckedAccount<'info>,
    #[account(init, payer = payer, space = PaymentReceipt::SPACE, seeds = [b"payment", payer.key().as_ref(), &payment_id.to_le_bytes()], bump)]
    pub receipt: Account<'info, PaymentReceipt>,
    pub system_program: Program<'info, System>,
}

#[account]
pub struct Vault { pub authority: Pubkey, pub bump: u8, pub total_funded: u64, pub reserved_lamports: u64 }
impl Vault { pub const SPACE: usize = 8 + 32 + 1 + 8 + 8; }

#[account]
pub struct Voucher {
    pub vault: Pubkey, pub authority: Pubkey, pub beneficiary: Pubkey,
    pub voucher_id: u64, pub amount: u64, pub claimed: bool,
    pub created_at: i64, pub expires_at: i64, pub bump: u8,
}
impl Voucher { pub const SPACE: usize = 8 + 32 + 32 + 32 + 8 + 8 + 1 + 8 + 8 + 1; }

#[account]
pub struct PaymentReceipt {
    pub payer: Pubkey, pub merchant: Pubkey, pub payment_id: u64,
    pub amount: u64, pub created_at: i64, pub bump: u8,
}
impl PaymentReceipt { pub const SPACE: usize = 8 + 32 + 32 + 8 + 8 + 8 + 1; }

#[error_code]
pub enum SautiPayError {
    #[msg("Amount must be greater than zero.")] InvalidAmount,
    #[msg("Voucher ID must be greater than zero.")] InvalidVoucherId,
    #[msg("Payment ID must be greater than zero.")] InvalidPaymentId,
    #[msg("The requested operation is not authorized.")] Unauthorized,
    #[msg("This voucher has already been claimed.")] AlreadyClaimed,
    #[msg("This voucher has expired.")] VoucherExpired,
    #[msg("The vault does not have enough spendable SOL.")] InsufficientVaultFunds,
    #[msg("Arithmetic overflow.")] MathOverflow,
}
