// Build build/policy.private.json from env: PER_TX_CAP, DAILY_CAP (base units), ALLOWLIST, optional SALT.
import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { buildPolicy } from '../chain/policy_utils.mjs';

const OUT = process.env.POLICY_OUT || 'build/policy.private.json';
const perTxCap = process.env.PER_TX_CAP;
const dailyCap = process.env.DAILY_CAP;
const allowlist = (process.env.ALLOWLIST || '').split(',').map((x) => x.trim()).filter(Boolean);

if (!/^\d+$/.test(perTxCap || '') || !/^\d+$/.test(dailyCap || '')) throw new Error('Set PER_TX_CAP and DAILY_CAP as integer base units.');
if (BigInt(perTxCap) <= 0n || BigInt(perTxCap) > BigInt(dailyCap)) throw new Error('Require 0 < PER_TX_CAP <= DAILY_CAP.');
if (BigInt(dailyCap) >= (1n << 100n)) throw new Error('DAILY_CAP must be < 2^100.');
if (!allowlist.length) throw new Error('Set ALLOWLIST to comma-separated Stellar addresses.');

const salt = process.env.SALT
  ? BigInt(process.env.SALT).toString()
  : BigInt('0x' + crypto.randomBytes(16).toString('hex')).toString();
const built = await buildPolicy({ perTxCap, dailyCap, salt, allowlist, depth: 8 });
const policy = {
  version: 1, network: process.env.STELLAR_NETWORK || 'testnet', createdAt: new Date().toISOString(),
  account: '', token: process.env.TOKEN_SAC || '', admin: '', perTxCap, dailyCap, salt,
  commitment: built.commitment, allowlistRoot: built.allowlistRoot,
  zeroSpentCommitment: built.zeroSpentCommitment, depth: 8, members: built.members,
  localState: { spent: '0', nonce: '0' },
};
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(policy, null, 2) + '\n', { mode: 0o600 });
console.log(`Wrote ${OUT} (SECRET — never commit).`);
console.log(`commitment=${policy.commitment}\nallowlistRoot=${policy.allowlistRoot}\nzeroSpentCommitment=${policy.zeroSpentCommitment}`);
