//! ZkAgentPay: a Soroban custom account whose ONLY spend authorization is a
//! Groth16 proof over native BN254. Rules are private; only commitments go on-chain.
//! See README.md for trust boundaries (dev setup, public amounts, admin can only freeze).
#![no_std]

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractevent, contractimpl, contracttype,
    crypto::bn254::{Bn254Fr, Bn254G1Affine, Bn254G2Affine},
    crypto::Hash,
    panic_with_error, symbol_short, vec, xdr::ToXdr,
    Address, Bytes, BytesN, Env, Symbol, TryIntoVal, U256, Vec,
};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum AccError {
    NotInit = 1, BadProof = 2, BadPolicyBinding = 3, BadAmountBinding = 4,
    BadDestBinding = 5, BadContext = 6, BadSignalCount = 7, BadTokenBinding = 8,
    BadFromBinding = 9, AmountTooLarge = 10, BadSigPayload = 11, MalformedVk = 12,
    NoContext = 13, TooManyContexts = 14, AccountFrozen = 15, ZeroAmount = 16,
    NegativeAmount = 17, EpochCommitMismatch = 18,
}

#[derive(Clone)]
#[contracttype]
pub struct VerificationKey {
    pub alpha: Bn254G1Affine, pub beta: Bn254G2Affine, pub gamma: Bn254G2Affine,
    pub delta: Bn254G2Affine, pub ic: Vec<Bn254G1Affine>,
}

/// The account's "signature": a Groth16 proof + 8 public signals.
#[derive(Clone)]
#[contracttype]
pub struct ProofSig {
    pub a: BytesN<64>, pub b: BytesN<128>, pub c: BytesN<64>, pub pub_signals: Vec<U256>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
#[contracttype]
pub struct EpochStatus {
    pub anchor_ledger: u32, pub epoch_ledgers: u32,
    pub spent_commitment: U256, pub current_ledger: u32,
}

/// Public audit event for each authorized payment: no private caps or salts.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Paid {
    #[topic]
    pub dest: U256,
    pub amount: U256,
    pub spent_after: U256,
}

const VK: Symbol = symbol_short!("VK");
const POL: Symbol = symbol_short!("POL");
const ROOT: Symbol = symbol_short!("ROOT");
const ZERO: Symbol = symbol_short!("ZERO");
const TOKEN: Symbol = symbol_short!("TOKEN");
const ADMIN: Symbol = symbol_short!("ADMIN");
const FROZEN: Symbol = symbol_short!("FROZEN");
const EPOCHLEN: Symbol = symbol_short!("EPOCHLEN");
const EPOCHANC: Symbol = symbol_short!("EPOCHANC");
const EPOCHSPT: Symbol = symbol_short!("EPOCHSPT");

const N_PUBLIC: u32 = 8;      // amount, dest, policy, root, spentBefore, spentAfter, payloadHi, payloadLo
const AMOUNT_BITS: u32 = 100; // shared with Num2Bits(100) in policy.circom

#[contract]
pub struct ZkAgentPayAccount;

#[contractimpl]
impl ZkAgentPayAccount {
    pub fn __constructor(
        env: Env, vk: VerificationKey, policy_commitment: U256, allowlist_root: U256,
        zero_spent_commitment: U256, token: Address, admin: Address, epoch_ledgers: u32,
    ) {
        if vk.ic.len() != N_PUBLIC + 1 { panic_with_error!(&env, AccError::MalformedVk); }
        if epoch_ledgers == 0 { panic_with_error!(&env, AccError::NotInit); }
        let inst = env.storage().instance();
        inst.set(&VK, &vk);
        inst.set(&POL, &policy_commitment);
        inst.set(&ROOT, &allowlist_root);
        inst.set(&ZERO, &zero_spent_commitment);
        inst.set(&TOKEN, &token);
        inst.set(&ADMIN, &admin);
        inst.set(&FROZEN, &false);
        inst.set(&EPOCHLEN, &epoch_ledgers);
        inst.set(&EPOCHANC, &env.ledger().sequence());
        inst.set(&EPOCHSPT, &zero_spent_commitment);
    }

    fn require_admin(env: &Env) {
        let admin: Address = env.storage().instance().get(&ADMIN)
            .unwrap_or_else(|| panic_with_error!(env, AccError::NotInit));
        admin.require_auth();
    }

    pub fn freeze(env: Env) { Self::require_admin(&env); env.storage().instance().set(&FROZEN, &true); }
    pub fn unfreeze(env: Env) { Self::require_admin(&env); env.storage().instance().set(&FROZEN, &false); }

    pub fn policy_commitment(env: Env) -> U256 {
        env.storage().instance().get(&POL).unwrap_or_else(|| panic_with_error!(&env, AccError::NotInit))
    }
    pub fn allowlist_root(env: Env) -> U256 {
        env.storage().instance().get(&ROOT).unwrap_or_else(|| panic_with_error!(&env, AccError::NotInit))
    }
    pub fn zero_spent_commitment(env: Env) -> U256 {
        env.storage().instance().get(&ZERO).unwrap_or_else(|| panic_with_error!(&env, AccError::NotInit))
    }
    pub fn token(env: Env) -> Address {
        env.storage().instance().get(&TOKEN).unwrap_or_else(|| panic_with_error!(&env, AccError::NotInit))
    }
    pub fn admin(env: Env) -> Address {
        env.storage().instance().get(&ADMIN).unwrap_or_else(|| panic_with_error!(&env, AccError::NotInit))
    }
    pub fn is_frozen(env: Env) -> bool { env.storage().instance().get(&FROZEN).unwrap_or(false) }

    /// Effective hidden spent commitment for the current epoch. After the window
    /// elapses this returns ZERO even though storage is rewritten on the next spend.
    pub fn epoch_status(env: Env) -> EpochStatus {
        let inst = env.storage().instance();
        let now = env.ledger().sequence();
        let len: u32 = inst.get(&EPOCHLEN).unwrap_or_else(|| panic_with_error!(&env, AccError::NotInit));
        let anchor: u32 = inst.get(&EPOCHANC).unwrap_or_else(|| panic_with_error!(&env, AccError::NotInit));
        let zero: U256 = inst.get(&ZERO).unwrap_or_else(|| panic_with_error!(&env, AccError::NotInit));
        let stored: U256 = inst.get(&EPOCHSPT).unwrap_or(zero.clone());
        let spent_commitment = if now >= anchor.saturating_add(len) { zero } else { stored };
        EpochStatus { anchor_ledger: anchor, epoch_ledgers: len, spent_commitment, current_ledger: now }
    }

    /// Address -> BN254 field element (top byte zeroed), mirrored by chain/policy_utils.mjs.
    pub fn dest_field(env: Env, dest: Address) -> U256 { Self::addr_to_field(&env, &dest) }

    fn addr_to_field(env: &Env, a: &Address) -> U256 {
        let b: Bytes = a.clone().to_xdr(env);
        let h = env.crypto().sha256(&b);
        let mut arr = h.to_array();
        arr[0] = 0;
        U256::from_be_bytes(env, &Bytes::from_array(env, &arr))
    }

    fn split_payload(env: &Env, payload: &Hash<32>) -> (U256, U256) {
        let sp = payload.to_array();
        let mut hi = [0u8; 32];
        let mut lo = [0u8; 32];
        hi[16..32].copy_from_slice(&sp[0..16]);
        lo[16..32].copy_from_slice(&sp[16..32]);
        (U256::from_be_bytes(env, &Bytes::from_array(env, &hi)),
         U256::from_be_bytes(env, &Bytes::from_array(env, &lo)))
    }

    fn groth16_verify(env: &Env, vk: &VerificationKey, sig: &ProofSig) -> bool {
        let bn = env.crypto().bn254();
        if sig.pub_signals.len() + 1 != vk.ic.len() { return false; }
        let mut vk_x = vk.ic.get(0).unwrap();
        for (s, v) in sig.pub_signals.iter().zip(vk.ic.iter().skip(1)) {
            let fr = Bn254Fr::from_u256(s);
            let prod = bn.g1_mul(&v, &fr);
            vk_x = bn.g1_add(&vk_x, &prod);
        }
        let a = Bn254G1Affine::from_bytes(sig.a.clone());
        let b = Bn254G2Affine::from_bytes(sig.b.clone());
        let c = Bn254G1Affine::from_bytes(sig.c.clone());
        let neg_a = -a;
        let vk = vk.clone();
        let vp1 = vec![env, neg_a, vk.alpha, vk_x, c];
        let vp2 = vec![env, b, vk.beta, vk.gamma, vk.delta];
        bn.pairing_check(vp1, vp2)
    }
}

#[contractimpl]
impl CustomAccountInterface for ZkAgentPayAccount {
    type Signature = ProofSig;
    type Error = AccError;

    #[allow(non_snake_case)]
    fn __check_auth(
        env: Env, signature_payload: Hash<32>, sig: ProofSig, auth_contexts: Vec<Context>,
    ) -> Result<(), AccError> {
        let inst = env.storage().instance();
        let vk: VerificationKey = inst.get(&VK).ok_or(AccError::NotInit)?;
        let pol: U256 = inst.get(&POL).ok_or(AccError::NotInit)?;
        let root: U256 = inst.get(&ROOT).ok_or(AccError::NotInit)?;
        let token: Address = inst.get(&TOKEN).ok_or(AccError::NotInit)?;

        if inst.get(&FROZEN).unwrap_or(false) { return Err(AccError::AccountFrozen); }
        if sig.pub_signals.len() != N_PUBLIC { return Err(AccError::BadSignalCount); }
        let sig_amount = sig.pub_signals.get(0).unwrap();
        let sig_dest = sig.pub_signals.get(1).unwrap();
        let sig_pol = sig.pub_signals.get(2).unwrap();
        let sig_root = sig.pub_signals.get(3).unwrap();
        let sig_before = sig.pub_signals.get(4).unwrap();
        let sig_after = sig.pub_signals.get(5).unwrap();
        let sig_phi = sig.pub_signals.get(6).unwrap();
        let sig_plo = sig.pub_signals.get(7).unwrap();

        // Proof must be about this account's committed policy and THIS authorization.
        if sig_pol != pol || sig_root != root { return Err(AccError::BadPolicyBinding); }
        let (sp_hi, sp_lo) = Self::split_payload(&env, &signature_payload);
        if sp_hi != sig_phi || sp_lo != sig_plo { return Err(AccError::BadSigPayload); }

        if auth_contexts.len() == 0 { return Err(AccError::NoContext); }
        if auth_contexts.len() > 1 { return Err(AccError::TooManyContexts); }

        // Expected hidden cumulative-spend commitment before this payment.
        let now = env.ledger().sequence();
        let epoch_len: u32 = inst.get(&EPOCHLEN).ok_or(AccError::NotInit)?;
        let epoch_anchor: u32 = inst.get(&EPOCHANC).ok_or(AccError::NotInit)?;
        let zero: U256 = inst.get(&ZERO).ok_or(AccError::NotInit)?;
        let stored: U256 = inst.get(&EPOCHSPT).unwrap_or(zero.clone());
        let (new_anchor, expected_before) = if now >= epoch_anchor.saturating_add(epoch_len) {
            (now, zero.clone())
        } else {
            (epoch_anchor, stored)
        };
        if sig_before != expected_before { return Err(AccError::EpochCommitMismatch); }

        // The one authorized call must be transfer(from=this, to, amount) on the pinned token.
        match auth_contexts.get(0).unwrap() {
            Context::Contract(c) => {
                if c.fn_name != symbol_short!("transfer") { return Err(AccError::BadContext); }
                if c.contract != token { return Err(AccError::BadTokenBinding); }
                let from: Address = c.args.get(0).ok_or(AccError::BadContext)?
                    .try_into_val(&env).map_err(|_| AccError::BadContext)?;
                if from != env.current_contract_address() { return Err(AccError::BadFromBinding); }
                let to: Address = c.args.get(1).ok_or(AccError::BadContext)?
                    .try_into_val(&env).map_err(|_| AccError::BadContext)?;
                let amount: i128 = c.args.get(2).ok_or(AccError::BadContext)?
                    .try_into_val(&env).map_err(|_| AccError::BadContext)?;
                if amount < 0 { return Err(AccError::NegativeAmount); }
                if amount == 0 { return Err(AccError::ZeroAmount); }
                if amount >= (1i128 << AMOUNT_BITS) { return Err(AccError::AmountTooLarge); }
                if U256::from_u128(&env, amount as u128) != sig_amount { return Err(AccError::BadAmountBinding); }
                if Self::addr_to_field(&env, &to) != sig_dest { return Err(AccError::BadDestBinding); }
            }
            _ => return Err(AccError::BadContext),
        }

        if !Self::groth16_verify(&env, &vk, &sig) { return Err(AccError::BadProof); }

        // Authorization is fully valid: commit the new hidden spent-total commitment.
        inst.set(&EPOCHANC, &new_anchor);
        inst.set(&EPOCHSPT, &sig_after);
        // Public audit event; private caps/salts never appear here.
        Paid { dest: sig_dest, amount: sig_amount, spent_after: sig_after }.publish(&env);
        Ok(())
    }
}
