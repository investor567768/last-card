//! Last Card: a two-player shape-matching card game with hidden hands and
//! live stakes, on MagicBlock.
//!
//! Base layer (Solana): the host opens a table and stakes, the second player
//! joins and stakes the same. All SOL sits in a vault PDA that is never
//! delegated. At the end, `settle` pays both seats from the vault.
//!
//! Private Ephemeral Rollup (TEE): the table is public. The deck is a private
//! account with NO members, so nobody can read the draw pile. Each hand is a
//! private account whose only member is the seat that holds it, so only you
//! can read your cards: not the other player, not the host.
//! MagicBlock VRF shuffles the 54-card deck and deals.
//!
//! The money twist: every card you are forced to pick (Pick Two, Pick Three,
//! General Market) moves a slice of your stake to the other seat. Either seat
//! can offer a cash-out at any time; if the other seat accepts, the game ends
//! and the vault pays the agreed split.

use anchor_lang::prelude::*;
use anchor_lang::system_program::{transfer, Transfer};
use ephemeral_rollups_sdk::access_control::instructions::CreateEphemeralPermissionCpi;
use ephemeral_rollups_sdk::access_control::structs::{
    EphemeralMembersArgs, EphemeralPermission, Member, TX_BALANCES_FLAG, TX_LOGS_FLAG,
    TX_MESSAGE_FLAG,
};
use ephemeral_rollups_sdk::anchor::{commit, delegate, ephemeral, vrf, vrf_callback};
use ephemeral_rollups_sdk::consts::{EPHEMERAL_VAULT_ID, MAGIC_PROGRAM_ID, PERMISSION_PROGRAM_ID};
use ephemeral_rollups_sdk::cpi::DelegateConfig;
use ephemeral_rollups_sdk::ephem::MagicIntentBundleBuilder;
use ephemeral_rollups_sdk::vrf::{
    self,
    consts::program_identity_pubkey,
    instructions::{create_request_randomness_ix_const, RequestRandomnessParams},
    types::SerializableAccountMeta,
};

declare_id!("59rX5qHsD4UzhWnJVipZKXipP5GrYyfwEf3az5yXqXHU");

pub const TABLE_SEED: &[u8] = b"table";
pub const DECK_SEED: &[u8] = b"deck";
pub const HAND_SEED: &[u8] = b"hand";
pub const VAULT_SEED: &[u8] = b"vault";

pub const DECK_SIZE: usize = 54;
pub const START_HAND: usize = 5;
pub const NONE: u8 = 255;
pub const WHOT: u8 = 20;
pub const SLICE_PARTS: u64 = 10; // one forced card moves stake / 10

const PROGRAM_IDENTITY: Pubkey = program_identity_pubkey(&crate::ID);

pub mod phase {
    pub const LOBBY: u8 = 0; // base layer: waiting for the second seat
    pub const SHUFFLING: u8 = 1; // ER: waiting for VRF
    pub const PLAY: u8 = 2; // ER: turns
    pub const DONE: u8 = 3; // ER: game over, ready to commit
    pub const SETTLED: u8 = 4; // base layer: paid out
}

pub mod ended {
    pub const EMPTY_HAND: u8 = 1; // a seat played its last card
    pub const MARKET: u8 = 2; // the draw pile ran out: lowest hand total wins
    pub const DEAL: u8 = 3; // a cash-out offer was accepted
}

pub mod event {
    pub const PLAY: u8 = 1;
    pub const DRAW: u8 = 2;
    pub const OFFER: u8 = 3;
    pub const REJECT: u8 = 4;
    pub const DEAL: u8 = 5;
    pub const DEALT: u8 = 6;
}

#[ephemeral]
#[program]
pub mod lastcard {
    use super::*;

    // ---------------------------------------------------------------- base layer

    /// Host opens a table, stakes, and creates the deck and both hands.
    /// The deck and hands are pre-funded with rent for their private
    /// permissions, which they pay for themselves on the rollup.
    pub fn create_table(ctx: Context<CreateTable>, game_id: u64, stake: u64) -> Result<()> {
        require!(stake >= SLICE_PARTS, GameError::StakeTooLow);
        let sys = ctx.accounts.system_program.key();
        let host = ctx.accounts.host.to_account_info();
        fund(&sys, &host, &ctx.accounts.vault.to_account_info(), stake)?;
        let rent = ephemeral_rollups_sdk::magic_accounts::rent(EphemeralPermission::size_of(1) as u32);
        fund(&sys, &host, &ctx.accounts.deck.to_account_info(), rent)?;
        fund(&sys, &host, &ctx.accounts.hand0.to_account_info(), rent)?;
        fund(&sys, &host, &ctx.accounts.hand1.to_account_info(), rent)?;

        let t = &mut ctx.accounts.table;
        t.game_id = game_id;
        t.host = ctx.accounts.host.key();
        t.seats = [ctx.accounts.host.key(), Pubkey::default()];
        t.stake = stake;
        t.slice = stake / SLICE_PARTS;
        t.phase = phase::LOBBY;
        t.turn = 1;
        t.top = NONE;
        t.called = NONE;
        t.counts = [0, 0];
        t.deck_left = 0;
        t.balances = [stake, 0];
        t.payouts = [0, 0];
        t.offer_by = NONE;
        t.offer_amount = 0;
        t.winner = NONE;
        t.end_reason = 0;
        t.shuffle_source = 0;
        t.sealed = 0;
        t.moves = 0;
        t.last_seat = NONE;
        t.last_kind = 0;
        t.last_card = NONE;
        t.last_count = 0;

        let d = &mut ctx.accounts.deck;
        d.game_id = game_id;
        d.cards = [0; DECK_SIZE];
        d.pos = 0;
        for (seat, h) in [&mut ctx.accounts.hand0, &mut ctx.accounts.hand1]
            .into_iter()
            .enumerate()
        {
            h.game_id = game_id;
            h.seat = seat as u8;
            h.cards = [0; DECK_SIZE];
            h.count = 0;
        }
        msg!("Table {} open, stake {} lamports", game_id, stake);
        Ok(())
    }

    /// The second player takes seat 1 and stakes the same amount.
    pub fn join(ctx: Context<Join>) -> Result<()> {
        let t = &mut ctx.accounts.table;
        require!(t.phase == phase::LOBBY, GameError::WrongPhase);
        require!(t.seats[1] == Pubkey::default(), GameError::SeatTaken);
        let who = ctx.accounts.signer.key();
        require!(who != t.seats[0], GameError::NotAllowed);
        fund(
            &ctx.accounts.system_program.key(),
            &ctx.accounts.signer.to_account_info(),
            &ctx.accounts.vault.to_account_info(),
            t.stake,
        )?;
        t.seats[1] = who;
        t.balances[1] = t.stake;
        Ok(())
    }

    /// Delegate the table, the deck or one hand to the private rollup.
    pub fn delegate_pda(ctx: Context<DelegatePda>, target: Target) -> Result<()> {
        let seed_data = target.seeds();
        let seeds: Vec<&[u8]> = seed_data.iter().map(|s| s.as_slice()).collect();
        let validator = ctx.accounts.validator.as_ref().map(|v| v.key());
        ctx.accounts.delegate_pda(
            &ctx.accounts.payer,
            &seeds,
            DelegateConfig {
                validator,
                ..Default::default()
            },
        )?;
        Ok(())
    }

    /// Pay both seats from the vault. Base layer, after the table is committed
    /// back. Whatever is left (rounding) goes to the host.
    pub fn settle(ctx: Context<Settle>) -> Result<()> {
        let t = &mut ctx.accounts.table;
        require!(t.phase == phase::DONE, GameError::WrongPhase);
        require!(ctx.accounts.seat0.key() == t.seats[0], GameError::NotAllowed);
        require!(ctx.accounts.seat1.key() == t.seats[1], GameError::NotAllowed);
        t.phase = phase::SETTLED;

        let id = t.game_id.to_le_bytes();
        let seeds: &[&[&[u8]]] = &[&[VAULT_SEED, &id, &[ctx.bumps.vault]]];
        let vault = &ctx.accounts.vault;
        let sys = &ctx.accounts.system_program;
        pay(vault, &ctx.accounts.seat0.to_account_info(), t.payouts[0], sys, seeds)?;
        pay(vault, &ctx.accounts.seat1.to_account_info(), t.payouts[1], sys, seeds)?;
        let rest = vault.lamports();
        pay(vault, &ctx.accounts.seat0.to_account_info(), rest, sys, seeds)?;
        msg!("Settled: seat 0 {} / seat 1 {}", t.payouts[0], t.payouts[1]);
        Ok(())
    }

    // ------------------------------------------------------- ephemeral rollup

    /// Make the deck private with NO members: nobody can read the draw pile.
    pub fn seal_deck(ctx: Context<SealDeck>) -> Result<()> {
        let t = &mut ctx.accounts.table;
        let id = t.game_id.to_le_bytes();
        if ctx.accounts.permission.lamports() == 0 {
            CreateEphemeralPermissionCpi {
                payer: ctx.accounts.deck.to_account_info(),
                permissioned_account: ctx.accounts.deck.to_account_info(),
                permission: ctx.accounts.permission.to_account_info(),
                vault: ctx.accounts.ephemeral_vault.to_account_info(),
                magic_program: ctx.accounts.magic_program.to_account_info(),
                permission_program: ctx.accounts.permission_program.to_account_info(),
                args: EphemeralMembersArgs {
                    is_private: true,
                    members: vec![],
                },
            }
            .invoke_signed(&[&[DECK_SEED, &id, &[ctx.bumps.deck]]])?;
        }
        t.sealed |= 1;
        Ok(())
    }

    /// Make one hand private. Its only member is the seat that holds it.
    pub fn seal_hand(ctx: Context<SealHand>, seat: u8) -> Result<()> {
        let t = &mut ctx.accounts.table;
        require!(seat < 2, GameError::BadSeat);
        let owner = t.seats[seat as usize];
        require!(owner != Pubkey::default(), GameError::NoPlayer);
        let id = t.game_id.to_le_bytes();
        if ctx.accounts.permission.lamports() == 0 {
            CreateEphemeralPermissionCpi {
                payer: ctx.accounts.hand.to_account_info(),
                permissioned_account: ctx.accounts.hand.to_account_info(),
                permission: ctx.accounts.permission.to_account_info(),
                vault: ctx.accounts.ephemeral_vault.to_account_info(),
                magic_program: ctx.accounts.magic_program.to_account_info(),
                permission_program: ctx.accounts.permission_program.to_account_info(),
                args: EphemeralMembersArgs {
                    is_private: true,
                    members: vec![Member {
                        flags: TX_LOGS_FLAG | TX_BALANCES_FLAG | TX_MESSAGE_FLAG,
                        pubkey: owner,
                    }],
                },
            }
            .invoke_signed(&[&[HAND_SEED, &id, &[seat], &[ctx.bumps.hand]]])?;
        }
        t.sealed |= 2 << seat;
        Ok(())
    }

    /// Host asks MagicBlock VRF to shuffle and deal. Only once the deck and
    /// both hands are sealed, so no card is ever readable.
    pub fn request_shuffle(ctx: Context<RequestShuffle>, client_seed: u8) -> Result<()> {
        let t = &mut ctx.accounts.table;
        require!(t.phase == phase::LOBBY, GameError::WrongPhase);
        require!(ctx.accounts.payer.key() == t.host, GameError::NotAllowed);
        require!(t.seats[1] != Pubkey::default(), GameError::NoPlayer);
        require!(t.sealed == 7, GameError::NotSealed);
        t.phase = phase::SHUFFLING;

        let id = t.game_id.to_le_bytes();
        let mut metas = vec![SerializableAccountMeta {
            pubkey: t.key(),
            is_signer: false,
            is_writable: true,
        }];
        for pda in [
            Pubkey::find_program_address(&[DECK_SEED, &id], &crate::ID).0,
            Pubkey::find_program_address(&[HAND_SEED, &id, &[0]], &crate::ID).0,
            Pubkey::find_program_address(&[HAND_SEED, &id, &[1]], &crate::ID).0,
        ] {
            metas.push(SerializableAccountMeta {
                pubkey: pda,
                is_signer: false,
                is_writable: true,
            });
        }
        let params = RequestRandomnessParams {
            payer: ctx.accounts.payer.key(),
            oracle_queue: ctx.accounts.oracle_queue.key(),
            callback_program_id: crate::ID,
            callback_discriminator: instruction::ShuffleCallback::DISCRIMINATOR.to_vec(),
            caller_seed: [client_seed; 32],
            accounts_metas: Some(metas),
            ..Default::default()
        };
        let ix = create_request_randomness_ix_const(params, PROGRAM_IDENTITY);
        ctx.accounts
            .invoke_signed_vrf(&ctx.accounts.payer.to_account_info(), &ix)?;
        Ok(())
    }

    /// VRF callback: shuffle the 54 cards, deal five to each seat, turn the
    /// first plain card. remaining_accounts = deck, hand 0, hand 1.
    pub fn shuffle_callback<'info>(
        ctx: Context<'info, ShuffleCallback<'info>>,
        randomness: [u8; 32],
    ) -> Result<()> {
        let t = &mut ctx.accounts.table;
        require!(t.phase == phase::SHUFFLING, GameError::WrongPhase);
        deal_from(t, ctx.remaining_accounts, &randomness)?;
        t.shuffle_source = 1;
        msg!("Deck shuffled by VRF");
        Ok(())
    }

    /// Backup shuffle if the VRF oracle does not answer on this rollup.
    /// Host only. Seeded from the rollup clock and slot, NOT verifiable like
    /// VRF. The table records which source was used (1 = VRF, 2 = backup).
    /// remaining_accounts = deck, hand 0, hand 1.
    pub fn shuffle_backup<'info>(ctx: Context<'info, HostMove<'info>>) -> Result<()> {
        let t = &mut ctx.accounts.table;
        require!(ctx.accounts.host.key() == t.host, GameError::NotAllowed);
        require!(t.phase == phase::SHUFFLING, GameError::WrongPhase);
        let clock = Clock::get()?;
        let mut seed = [0u8; 32];
        seed[0..8].copy_from_slice(&clock.slot.to_le_bytes());
        seed[8..16].copy_from_slice(&clock.unix_timestamp.to_le_bytes());
        seed[16..32].copy_from_slice(&t.key().to_bytes()[0..16]);
        deal_from(t, ctx.remaining_accounts, &seed)?;
        t.shuffle_source = 2;
        msg!("Deck shuffled by backup source");
        Ok(())
    }

    /// Play the card at `index` in your hand. `called` is the shape you ask
    /// for when you play a Whot (20); ignored otherwise.
    pub fn play(ctx: Context<Move>, index: u8, called: u8) -> Result<()> {
        let t = &mut ctx.accounts.table;
        let me = seat_of_turn(t, &ctx.accounts.signer.key())?;
        let other = 1 - me;
        let mine = &mut ctx.accounts.my_hand;
        let theirs = &mut ctx.accounts.other_hand;
        require!(mine.seat as usize == me, GameError::BadSeat);
        require!(theirs.seat as usize == other, GameError::BadSeat);
        let deck = &mut ctx.accounts.deck;

        let card = take_card(mine, index)?;
        require!(can_play(card, t.top, t.called), GameError::CannotPlay);
        let n = number(card);
        if n == WHOT {
            require!(called < 5, GameError::BadShape);
            t.called = called;
        } else {
            t.called = NONE;
        }
        t.top = card;

        // Forced picks, and the stake that moves with them.
        let forced = forced_picks(n);
        let mut picked = 0u8;
        for _ in 0..forced {
            if draw_one(deck, theirs) {
                picked += 1;
            }
        }
        move_stake(t, other, me, picked);

        t.last_seat = me as u8;
        t.last_kind = event::PLAY;
        t.last_card = card;
        t.last_count = picked;
        t.moves = t.moves.saturating_add(1);
        sync_counts(t, mine, theirs, deck);

        if mine.count == 0 {
            end_with_winner(t, me, ended::EMPTY_HAND);
        } else if !plays_again(n) {
            t.turn = other as u8;
        }
        Ok(())
    }

    /// Go to market: pick one card, and the turn passes. If the market is
    /// empty, the game ends and the lower hand total wins.
    pub fn draw(ctx: Context<Move>) -> Result<()> {
        let t = &mut ctx.accounts.table;
        let me = seat_of_turn(t, &ctx.accounts.signer.key())?;
        let other = 1 - me;
        let mine = &mut ctx.accounts.my_hand;
        let theirs = &mut ctx.accounts.other_hand;
        require!(mine.seat as usize == me, GameError::BadSeat);
        require!(theirs.seat as usize == other, GameError::BadSeat);
        let deck = &mut ctx.accounts.deck;

        t.last_seat = me as u8;
        t.last_kind = event::DRAW;
        t.last_card = NONE;
        t.moves = t.moves.saturating_add(1);
        if draw_one(deck, mine) {
            t.last_count = 1;
            t.turn = other as u8;
            sync_counts(t, mine, theirs, deck);
        } else {
            t.last_count = 0;
            sync_counts(t, mine, theirs, deck);
            let totals = [hand_total(mine), hand_total(theirs)];
            let (mine_total, their_total) = (totals[0], totals[1]);
            if mine_total < their_total {
                end_with_winner(t, me, ended::MARKET);
            } else if their_total < mine_total {
                end_with_winner(t, other, ended::MARKET);
            } else {
                // A tie: each seat keeps its live balance.
                t.payouts = t.balances;
                t.winner = NONE;
                t.end_reason = ended::MARKET;
                t.phase = phase::DONE;
            }
        }
        Ok(())
    }

    /// Offer a cash-out: "I take `amount`, you take the rest of the pot".
    /// Either seat, at any time during play. A new offer replaces the old one.
    pub fn offer(ctx: Context<Talk>, amount: u64) -> Result<()> {
        let t = &mut ctx.accounts.table;
        require!(t.phase == phase::PLAY, GameError::WrongPhase);
        let me = seat_index(t, &ctx.accounts.signer.key())?;
        require!(amount <= pot(t), GameError::OfferTooHigh);
        t.offer_by = me as u8;
        t.offer_amount = amount;
        t.last_seat = me as u8;
        t.last_kind = event::OFFER;
        t.last_card = NONE;
        t.last_count = 0;
        Ok(())
    }

    /// Answer the other seat's cash-out offer.
    pub fn respond(ctx: Context<Talk>, accept: bool) -> Result<()> {
        let t = &mut ctx.accounts.table;
        require!(t.phase == phase::PLAY, GameError::WrongPhase);
        require!(t.offer_by != NONE, GameError::NoOffer);
        let me = seat_index(t, &ctx.accounts.signer.key())?;
        let by = t.offer_by as usize;
        require!(me != by, GameError::NotAllowed);
        t.last_seat = me as u8;
        t.last_card = NONE;
        t.last_count = 0;
        if accept {
            let total = pot(t);
            t.payouts[by] = t.offer_amount;
            t.payouts[me] = total - t.offer_amount;
            t.winner = NONE;
            t.end_reason = ended::DEAL;
            t.phase = phase::DONE;
            t.last_kind = event::DEAL;
        } else {
            t.offer_by = NONE;
            t.offer_amount = 0;
            t.last_kind = event::REJECT;
        }
        Ok(())
    }

    /// Commit the table, the deck and both hands back to Solana and
    /// undelegate them. Once committed, both hands become readable: the
    /// end-of-game reveal. remaining_accounts = deck, hand 0, hand 1.
    pub fn finish<'info>(ctx: Context<'info, Finish<'info>>) -> Result<()> {
        require!(
            ctx.accounts.table.phase == phase::DONE,
            GameError::WrongPhase
        );
        let id = ctx.accounts.table.game_id.to_le_bytes();
        let expected = [
            Pubkey::find_program_address(&[DECK_SEED, &id], &crate::ID).0,
            Pubkey::find_program_address(&[HAND_SEED, &id, &[0]], &crate::ID).0,
            Pubkey::find_program_address(&[HAND_SEED, &id, &[1]], &crate::ID).0,
        ];
        require!(
            ctx.remaining_accounts.len() == 3,
            GameError::BadAccounts
        );
        for (ai, k) in ctx.remaining_accounts.iter().zip(expected.iter()) {
            require!(ai.key() == *k, GameError::BadAccounts);
        }
        let mut accounts = vec![ctx.accounts.table.to_account_info()];
        accounts.extend(ctx.remaining_accounts.iter().cloned());
        ctx.accounts.table.exit(&crate::ID)?;
        MagicIntentBundleBuilder::new(
            ctx.accounts.payer.to_account_info(),
            ctx.accounts.magic_context.to_account_info(),
            ctx.accounts.magic_program.to_account_info(),
        )
        .commit_and_undelegate(&accounts)
        .build_and_invoke()?;
        Ok(())
    }
}

// ------------------------------------------------------------------ accounts

#[derive(Accounts)]
#[instruction(game_id: u64)]
pub struct CreateTable<'info> {
    #[account(init, payer = host, space = 8 + Table::LEN,
        seeds = [TABLE_SEED, &game_id.to_le_bytes()], bump)]
    pub table: Account<'info, Table>,
    #[account(init, payer = host, space = 8 + Deck::LEN,
        seeds = [DECK_SEED, &game_id.to_le_bytes()], bump)]
    pub deck: Account<'info, Deck>,
    #[account(init, payer = host, space = 8 + Hand::LEN,
        seeds = [HAND_SEED, &game_id.to_le_bytes(), &[0]], bump)]
    pub hand0: Account<'info, Hand>,
    #[account(init, payer = host, space = 8 + Hand::LEN,
        seeds = [HAND_SEED, &game_id.to_le_bytes(), &[1]], bump)]
    pub hand1: Account<'info, Hand>,
    /// CHECK: system-owned SOL vault, never delegated.
    #[account(mut, seeds = [VAULT_SEED, &game_id.to_le_bytes()], bump)]
    pub vault: SystemAccount<'info>,
    #[account(mut)]
    pub host: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Join<'info> {
    #[account(mut, seeds = [TABLE_SEED, &table.game_id.to_le_bytes()], bump)]
    pub table: Account<'info, Table>,
    #[account(mut, seeds = [VAULT_SEED, &table.game_id.to_le_bytes()], bump)]
    pub vault: SystemAccount<'info>,
    #[account(mut)]
    pub signer: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Settle<'info> {
    #[account(mut, seeds = [TABLE_SEED, &table.game_id.to_le_bytes()], bump)]
    pub table: Account<'info, Table>,
    #[account(mut, seeds = [VAULT_SEED, &table.game_id.to_le_bytes()], bump)]
    pub vault: SystemAccount<'info>,
    /// CHECK: checked against table.seats[0]
    #[account(mut)]
    pub seat0: UncheckedAccount<'info>,
    /// CHECK: checked against table.seats[1]
    #[account(mut)]
    pub seat1: UncheckedAccount<'info>,
    #[account(mut)]
    pub payer: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[delegate]
#[derive(Accounts)]
pub struct DelegatePda<'info> {
    /// CHECK: the PDA to delegate (table, deck or hand)
    #[account(mut, del)]
    pub pda: UncheckedAccount<'info>,
    pub payer: Signer<'info>,
    /// CHECK: the ER validator (the TEE validator for private state)
    pub validator: Option<UncheckedAccount<'info>>,
}

#[derive(Accounts)]
pub struct SealDeck<'info> {
    #[account(mut, seeds = [TABLE_SEED, &table.game_id.to_le_bytes()], bump)]
    pub table: Account<'info, Table>,
    #[account(mut, seeds = [DECK_SEED, &table.game_id.to_le_bytes()], bump)]
    pub deck: Account<'info, Deck>,
    /// CHECK: checked by the permission program
    #[account(mut)]
    pub permission: UncheckedAccount<'info>,
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: permission program
    #[account(address = PERMISSION_PROGRAM_ID)]
    pub permission_program: UncheckedAccount<'info>,
    /// CHECK: ephemeral vault
    #[account(mut, address = EPHEMERAL_VAULT_ID)]
    pub ephemeral_vault: UncheckedAccount<'info>,
    /// CHECK: magic program
    #[account(address = MAGIC_PROGRAM_ID)]
    pub magic_program: UncheckedAccount<'info>,
}

#[derive(Accounts)]
#[instruction(seat: u8)]
pub struct SealHand<'info> {
    #[account(mut, seeds = [TABLE_SEED, &table.game_id.to_le_bytes()], bump)]
    pub table: Account<'info, Table>,
    #[account(mut, seeds = [HAND_SEED, &table.game_id.to_le_bytes(), &[seat]], bump)]
    pub hand: Account<'info, Hand>,
    /// CHECK: checked by the permission program
    #[account(mut)]
    pub permission: UncheckedAccount<'info>,
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: permission program
    #[account(address = PERMISSION_PROGRAM_ID)]
    pub permission_program: UncheckedAccount<'info>,
    /// CHECK: ephemeral vault
    #[account(mut, address = EPHEMERAL_VAULT_ID)]
    pub ephemeral_vault: UncheckedAccount<'info>,
    /// CHECK: magic program
    #[account(address = MAGIC_PROGRAM_ID)]
    pub magic_program: UncheckedAccount<'info>,
}

#[vrf]
#[derive(Accounts)]
pub struct RequestShuffle<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [TABLE_SEED, &table.game_id.to_le_bytes()], bump)]
    pub table: Account<'info, Table>,
    /// CHECK: VRF oracle queue
    #[account(mut, constraint =
        oracle_queue.key() == vrf::consts::DEFAULT_EPHEMERAL_QUEUE ||
        oracle_queue.key() == vrf::consts::DEFAULT_QUEUE ||
        oracle_queue.key() == vrf::consts::DEFAULT_EPHEMERAL_TEST_QUEUE ||
        oracle_queue.key() == vrf::consts::DEFAULT_TEST_QUEUE)]
    pub oracle_queue: UncheckedAccount<'info>,
}

#[vrf_callback]
#[derive(Accounts)]
pub struct ShuffleCallback<'info> {
    #[account(mut, seeds = [TABLE_SEED, &table.game_id.to_le_bytes()], bump)]
    pub table: Account<'info, Table>,
}

#[derive(Accounts)]
pub struct HostMove<'info> {
    #[account(mut, seeds = [TABLE_SEED, &table.game_id.to_le_bytes()], bump)]
    pub table: Account<'info, Table>,
    pub host: Signer<'info>,
}

#[derive(Accounts)]
pub struct Move<'info> {
    #[account(mut, seeds = [TABLE_SEED, &table.game_id.to_le_bytes()], bump)]
    pub table: Account<'info, Table>,
    #[account(mut, seeds = [DECK_SEED, &table.game_id.to_le_bytes()], bump)]
    pub deck: Account<'info, Deck>,
    #[account(mut, seeds = [HAND_SEED, &table.game_id.to_le_bytes(), &[my_hand.seat]], bump)]
    pub my_hand: Account<'info, Hand>,
    #[account(mut, seeds = [HAND_SEED, &table.game_id.to_le_bytes(), &[other_hand.seat]], bump)]
    pub other_hand: Account<'info, Hand>,
    pub signer: Signer<'info>,
}

#[derive(Accounts)]
pub struct Talk<'info> {
    #[account(mut, seeds = [TABLE_SEED, &table.game_id.to_le_bytes()], bump)]
    pub table: Account<'info, Table>,
    pub signer: Signer<'info>,
}

#[commit]
#[derive(Accounts)]
pub struct Finish<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [TABLE_SEED, &table.game_id.to_le_bytes()], bump)]
    pub table: Account<'info, Table>,
}

// ------------------------------------------------------------------- state

#[account]
pub struct Table {
    pub game_id: u64,
    pub host: Pubkey,
    pub seats: [Pubkey; 2],
    pub stake: u64,
    pub slice: u64, // lamports moved per forced card
    pub phase: u8,
    pub turn: u8,
    pub top: u8,    // the card on the pile (public)
    pub called: u8, // the shape asked for by a Whot, or NONE
    pub counts: [u8; 2],
    pub deck_left: u8,
    pub balances: [u64; 2], // live stake of each seat
    pub payouts: [u64; 2],  // set when the game ends
    pub offer_by: u8,
    pub offer_amount: u64, // what the offering seat would take
    pub winner: u8,
    pub end_reason: u8,
    pub shuffle_source: u8, // 0 = not yet, 1 = VRF, 2 = backup
    pub sealed: u8,         // bit 0 deck, bit 1 hand 0, bit 2 hand 1
    pub moves: u16,
    pub last_seat: u8,
    pub last_kind: u8,
    pub last_card: u8,
    pub last_count: u8, // cards picked by the move
}
impl Table {
    pub const LEN: usize =
        8 + 32 + 64 + 8 + 8 + 1 + 1 + 1 + 1 + 2 + 1 + 16 + 16 + 1 + 8 + 1 + 1 + 1 + 1 + 2 + 1 + 1 + 1 + 1;
}

#[account]
pub struct Deck {
    pub game_id: u64,
    pub cards: [u8; DECK_SIZE], // private: nobody can read the draw pile
    pub pos: u8,                // next card to draw
}
impl Deck {
    pub const LEN: usize = 8 + DECK_SIZE + 1;
}

#[account]
pub struct Hand {
    pub game_id: u64,
    pub seat: u8,
    pub cards: [u8; DECK_SIZE], // private: only this seat can read it
    pub count: u8,
}
impl Hand {
    pub const LEN: usize = 8 + 1 + DECK_SIZE + 1;
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub enum Target {
    Table { game_id: u64 },
    Deck { game_id: u64 },
    Hand { game_id: u64, seat: u8 },
}
impl Target {
    fn seeds(&self) -> Vec<Vec<u8>> {
        match self {
            Target::Table { game_id } => vec![TABLE_SEED.to_vec(), game_id.to_le_bytes().to_vec()],
            Target::Deck { game_id } => vec![DECK_SEED.to_vec(), game_id.to_le_bytes().to_vec()],
            Target::Hand { game_id, seat } => vec![
                HAND_SEED.to_vec(),
                game_id.to_le_bytes().to_vec(),
                vec![*seat],
            ],
        }
    }
}

#[error_code]
pub enum GameError {
    #[msg("Not allowed in this phase")]
    WrongPhase,
    #[msg("Not allowed for this wallet")]
    NotAllowed,
    #[msg("Seat already taken")]
    SeatTaken,
    #[msg("Bad seat")]
    BadSeat,
    #[msg("No second player yet")]
    NoPlayer,
    #[msg("Deck and hands must be sealed first")]
    NotSealed,
    #[msg("Not your turn")]
    NotYourTurn,
    #[msg("No card at that position")]
    BadCard,
    #[msg("That card does not match the pile")]
    CannotPlay,
    #[msg("Call a shape: 0 circle, 1 triangle, 2 cross, 3 square, 4 star")]
    BadShape,
    #[msg("Offer is more than the pot")]
    OfferTooHigh,
    #[msg("No offer to answer")]
    NoOffer,
    #[msg("Stake too low")]
    StakeTooLow,
    #[msg("Wrong accounts")]
    BadAccounts,
}

// ------------------------------------------------------------------- rules

/// Card byte: shape in the top 3 bits, number in the low 5.
/// Shapes: 0 circle, 1 triangle, 2 cross, 3 square, 4 star, 5 whot.
pub const fn card(shape: u8, n: u8) -> u8 {
    (shape << 5) | n
}
pub const fn shape(c: u8) -> u8 {
    c >> 5
}
pub const fn number(c: u8) -> u8 {
    c & 31
}

/// The standard 54-card deck.
pub fn full_deck() -> [u8; DECK_SIZE] {
    const ROUND: [u8; 12] = [1, 2, 3, 4, 5, 7, 8, 10, 11, 12, 13, 14];
    const CROSS: [u8; 9] = [1, 2, 3, 5, 7, 10, 11, 13, 14];
    const STAR: [u8; 7] = [1, 2, 3, 4, 5, 7, 8];
    let mut d = [0u8; DECK_SIZE];
    let mut k = 0;
    for (s, nums) in [
        (0u8, &ROUND[..]),
        (1, &ROUND[..]),
        (2, &CROSS[..]),
        (3, &CROSS[..]),
        (4, &STAR[..]),
    ] {
        for n in nums {
            d[k] = card(s, *n);
            k += 1;
        }
    }
    while k < DECK_SIZE {
        d[k] = card(5, WHOT);
        k += 1;
    }
    d
}

pub fn is_special(n: u8) -> bool {
    matches!(n, 1 | 2 | 5 | 8 | 14 | 20)
}

/// Can `c` go on `top`? A Whot goes on anything. On a Whot, match the called
/// shape. Otherwise match the shape or the number.
pub fn can_play(c: u8, top: u8, called: u8) -> bool {
    if number(c) == WHOT {
        return true;
    }
    if number(top) == WHOT {
        return shape(c) == called;
    }
    shape(c) == shape(top) || number(c) == number(top)
}

/// Cards the other seat must pick: Pick Two, Pick Three, General Market.
pub fn forced_picks(n: u8) -> u8 {
    match n {
        2 => 2,
        5 => 3,
        14 => 1,
        _ => 0,
    }
}

/// Hold On (1), Pick Two (2), Pick Three (5), Suspension (8) and General
/// Market (14) keep the turn with two players.
pub fn plays_again(n: u8) -> bool {
    matches!(n, 1 | 2 | 5 | 8 | 14)
}

pub fn shuffled(randomness: &[u8; 32]) -> [u8; DECK_SIZE] {
    let mut order = full_deck();
    // splitmix64 stream seeded from all 32 random bytes
    let mut state = 0u64;
    for k in 0..4 {
        state ^= u64::from_le_bytes(randomness[k * 8..k * 8 + 8].try_into().unwrap())
            .rotate_left(k as u32 * 16);
    }
    for i in (1..DECK_SIZE).rev() {
        state = state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        let r = z ^ (z >> 31);
        let j = (r % (i as u64 + 1)) as usize;
        order.swap(i, j);
    }
    order
}

/// Shuffle, deal five each, and turn the first plain card.
/// Returns (deck, hand0, hand1, top, next draw position).
pub fn deal(randomness: &[u8; 32]) -> ([u8; DECK_SIZE], [u8; START_HAND], [u8; START_HAND], u8, u8) {
    let mut cards = shuffled(randomness);
    let mut h0 = [0u8; START_HAND];
    let mut h1 = [0u8; START_HAND];
    h0.copy_from_slice(&cards[0..START_HAND]);
    h1.copy_from_slice(&cards[START_HAND..2 * START_HAND]);
    let mut pos = 2 * START_HAND;
    let k = (pos..DECK_SIZE)
        .find(|k| !is_special(number(cards[*k])))
        .unwrap_or(pos);
    cards.swap(pos, k);
    let top = cards[pos];
    pos += 1;
    (cards, h0, h1, top, pos as u8)
}

fn deal_from<'info>(
    t: &mut Account<'info, Table>,
    accounts: &'info [AccountInfo<'info>],
    randomness: &[u8; 32],
) -> Result<()> {
    require!(accounts.len() == 3, GameError::BadAccounts);
    let id = t.game_id.to_le_bytes();
    require!(
        accounts[0].key() == Pubkey::find_program_address(&[DECK_SEED, &id], &crate::ID).0,
        GameError::BadAccounts
    );
    for s in 0..2u8 {
        require!(
            accounts[1 + s as usize].key()
                == Pubkey::find_program_address(&[HAND_SEED, &id, &[s]], &crate::ID).0,
            GameError::BadAccounts
        );
    }
    let (cards, h0, h1, top, pos) = deal(randomness);
    let mut d: Account<Deck> = Account::try_from(&accounts[0])?;
    d.cards = cards;
    d.pos = pos;
    d.exit(&crate::ID)?;
    for (s, dealt) in [h0, h1].iter().enumerate() {
        let mut h: Account<Hand> = Account::try_from(&accounts[1 + s])?;
        h.cards = [0; DECK_SIZE];
        h.cards[..START_HAND].copy_from_slice(dealt);
        h.count = START_HAND as u8;
        h.exit(&crate::ID)?;
    }
    t.top = top;
    t.called = NONE;
    t.counts = [START_HAND as u8; 2];
    t.deck_left = DECK_SIZE as u8 - pos;
    t.turn = 1; // the guest plays first
    t.last_kind = event::DEALT;
    t.last_seat = NONE;
    t.last_card = top;
    t.last_count = 0;
    t.phase = phase::PLAY;
    Ok(())
}

fn seat_index(t: &Table, who: &Pubkey) -> Result<usize> {
    t.seats
        .iter()
        .position(|s| s == who)
        .ok_or(error!(GameError::NotAllowed))
}

fn seat_of_turn(t: &Table, who: &Pubkey) -> Result<usize> {
    require!(t.phase == phase::PLAY, GameError::WrongPhase);
    let me = seat_index(t, who)?;
    require!(me == t.turn as usize, GameError::NotYourTurn);
    Ok(me)
}

fn take_card(h: &mut Hand, index: u8) -> Result<u8> {
    let i = index as usize;
    require!(i < h.count as usize, GameError::BadCard);
    let c = h.cards[i];
    let last = h.count as usize - 1;
    for k in i..last {
        h.cards[k] = h.cards[k + 1];
    }
    h.cards[last] = 0;
    h.count -= 1;
    Ok(c)
}

fn draw_one(d: &mut Deck, h: &mut Hand) -> bool {
    if d.pos as usize >= DECK_SIZE || h.count as usize >= DECK_SIZE {
        return false;
    }
    h.cards[h.count as usize] = d.cards[d.pos as usize];
    d.cards[d.pos as usize] = 0;
    h.count += 1;
    d.pos += 1;
    true
}

fn hand_total(h: &Hand) -> u32 {
    h.cards[..h.count as usize]
        .iter()
        .map(|c| number(*c) as u32)
        .sum()
}

fn pot(t: &Table) -> u64 {
    t.balances[0] + t.balances[1]
}

fn move_stake(t: &mut Table, from: usize, to: usize, cards: u8) {
    let amt = (t.slice * cards as u64).min(t.balances[from]);
    t.balances[from] -= amt;
    t.balances[to] += amt;
}

fn sync_counts(t: &mut Table, mine: &Hand, theirs: &Hand, d: &Deck) {
    t.counts[mine.seat as usize] = mine.count;
    t.counts[theirs.seat as usize] = theirs.count;
    t.deck_left = DECK_SIZE as u8 - d.pos;
}

fn end_with_winner(t: &mut Table, winner: usize, reason: u8) {
    let total = pot(t);
    t.payouts = [0, 0];
    t.payouts[winner] = total;
    t.winner = winner as u8;
    t.end_reason = reason;
    t.phase = phase::DONE;
}

fn fund<'info>(
    system_program: &Pubkey,
    from: &AccountInfo<'info>,
    to: &AccountInfo<'info>,
    amount: u64,
) -> Result<()> {
    transfer(
        CpiContext::new(
            *system_program,
            Transfer {
                from: from.clone(),
                to: to.clone(),
            },
        ),
        amount,
    )
}

fn pay<'info>(
    vault: &SystemAccount<'info>,
    to: &AccountInfo<'info>,
    amount: u64,
    system_program: &Program<'info, System>,
    seeds: &[&[&[u8]]],
) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }
    transfer(
        CpiContext::new_with_signer(
            system_program.key(),
            Transfer {
                from: vault.to_account_info(),
                to: to.clone(),
            },
            seeds,
        ),
        amount,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deck_is_standard() {
        let d = full_deck();
        assert_eq!(d.len(), 54);
        assert_eq!(d.iter().filter(|c| number(**c) == WHOT).count(), 5);
        assert_eq!(d.iter().filter(|c| shape(**c) == 0).count(), 12);
        assert_eq!(d.iter().filter(|c| shape(**c) == 4).count(), 7);
    }

    #[test]
    fn shuffle_is_a_permutation_and_deal_turns_a_plain_card() {
        for s in 0..200u8 {
            let (cards, h0, h1, top, pos) = deal(&[s; 32]);
            let mut a = cards.to_vec();
            a.sort();
            let mut b = full_deck().to_vec();
            b.sort();
            assert_eq!(a, b);
            assert_eq!(pos, 11);
            assert!(!is_special(number(top)));
            assert_eq!(&cards[0..5], &h0);
            assert_eq!(&cards[5..10], &h1);
            assert_eq!(cards[10], top);
        }
    }

    #[test]
    fn matching_rules() {
        let top = card(0, 7); // circle 7
        assert!(can_play(card(0, 3), top, NONE));
        assert!(can_play(card(2, 7), top, NONE));
        assert!(!can_play(card(2, 3), top, NONE));
        assert!(can_play(card(5, WHOT), top, NONE));
        let w = card(5, WHOT);
        assert!(can_play(card(4, 3), w, 4));
        assert!(!can_play(card(1, 3), w, 4));
        assert!(can_play(card(5, WHOT), w, 4));
    }

    #[test]
    fn specials() {
        assert_eq!(forced_picks(2), 2);
        assert_eq!(forced_picks(5), 3);
        assert_eq!(forced_picks(14), 1);
        assert_eq!(forced_picks(7), 0);
        assert!(plays_again(1) && plays_again(8) && plays_again(14));
        assert!(!plays_again(20) && !plays_again(7));
    }
}
