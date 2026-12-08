#![cfg_attr(any(target_os = "solana", target_arch = "bpf"), no_std)]

use pinocchio::{
    AccountView, Address, ProgramResult, error::ProgramError, no_allocator, nostd_panic_handler,
    program_entrypoint,
};

mod constants;
mod instructions;
mod state;

use constants::*;
use instructions::*;
use state::*;

program_entrypoint!(process_instruction);

nostd_panic_handler!();
no_allocator!();

// The RUNTIME program id (the address this program runs at) is used
// everywhere, never the declared ID, so the same .so bytes serve every
// cluster (program audit 7 Dec 2026, F-02).
fn process_instruction(
    program_id: &Address,
    accounts: &mut [AccountView],
    instruction_data: &[u8],
) -> ProgramResult {
    let (disc, instruction_data) = instruction_data
        .split_first()
        .ok_or(ProgramError::InvalidInstructionData)?;
    match *disc {
        discriminator::INITIALIZE => Initialize::process(program_id, accounts, instruction_data),
        discriminator::ADVANCE => Advance::process(program_id, accounts, instruction_data),
        discriminator::WITHDRAW => Withdraw::process(program_id, accounts, instruction_data),
        discriminator::CLOSE => Close::process(program_id, accounts, instruction_data),
        _ => Err(ProgramError::InvalidInstructionData),
    }
}
