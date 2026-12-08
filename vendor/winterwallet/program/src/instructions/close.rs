use pinocchio::{
    AccountView, Address, ProgramResult,
    error::ProgramError,
    sysvars::{Sysvar, rent::Rent},
};
use winterwallet_core::WinternitzRoot;

use crate::{CLOSED_ROOT, WinterWallet};

pub struct Close<'a> {
    wallet: &'a mut AccountView,
    receiver: &'a mut AccountView,
}

impl<'a> TryFrom<(&'a mut [AccountView], &'a [u8])> for Close<'a> {
    type Error = ProgramError;

    #[inline(always)]
    fn try_from(inputs: (&'a mut [AccountView], &'a [u8])) -> Result<Self, Self::Error> {
        let [wallet, receiver] = inputs.0 else {
            return Err(ProgramError::NotEnoughAccountKeys);
        };

        // Ensure `wallet` account is a signer
        if !wallet.is_signer() {
            return Err(ProgramError::MissingRequiredSignature);
        }

        // Error if `wallet` and `receiver` are the same account to prevent
        // permanent destroying our lamports.
        if wallet.address().eq(receiver.address()) {
            return Err(ProgramError::InvalidAccountData);
        }

        // Safety: We can technically ignore on-curve keypairs assigned to our
        // program invoking `close` as a top-level instruction, as it isn't
        // dangerous, however this is a simple way to stop them from doing so.
        if wallet.data_len().eq(&0) {
            return Err(ProgramError::InvalidAccountData);
        }

        if !inputs.1.is_empty() {
            return Err(ProgramError::InvalidInstructionData);
        }

        Ok(Self { wallet, receiver })
    }
}

impl<'a> Close<'a> {
    #[inline(always)]
    pub fn process(
        program_id: &Address,
        accounts: &'a mut [AccountView],
        instruction_data: &'a [u8],
    ) -> ProgramResult {
        let mut close = Self::try_from((accounts, instruction_data))?;
        WinterWallet::check_open(close.wallet, program_id)?;
        close.execute()
    }

    /// Every lamport above the account's rent-exempt minimum goes to the
    /// receiver. The account stays, owned by this program, with the closed
    /// marker as its root (F-01): Initialize refuses it (not System-owned) and
    /// Advance, Withdraw and Close refuse it (closed), so the address can never
    /// be re-initialised, taken over or revived.
    #[inline(always)]
    pub fn execute(&mut self) -> ProgramResult {
        let rent_exempt_lamports = Rent::get()?.try_minimum_balance(WinterWallet::LEN)?;
        let balance = self.wallet.lamports();
        let sweep = balance.saturating_sub(rent_exempt_lamports);
        self.wallet.set_lamports(balance.saturating_sub(sweep));
        self.receiver
            .set_lamports(self.receiver.lamports().saturating_add(sweep));
        let wallet: &mut WinterWallet = (&mut *self.wallet).try_into()?;
        wallet.root = WinternitzRoot::new(CLOSED_ROOT);
        Ok(())
    }
}
