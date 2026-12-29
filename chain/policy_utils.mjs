// Local mirror of the circuit's policy encoding. Secrets never leave this machine.
import crypto from 'node:crypto';
import { Address } from '@stellar/stellar-sdk';
import { buildPoseidon } from 'circomlibjs';

let _p;
async function poseidon() { if (!_p) _p = await buildPoseidon(); return _p; }

export async function poseidonHash(inputs) {
  const p = await poseidon();
  return p.F.toObject(p(inputs.map((x) => BigInt(x)))).toString();
}

// Same as contract.dest_field: sha256(xdr(Address ScVal)) with top byte zeroed (< 2^248 < r).
export function addrToField(address) {
  const d = crypto.createHash('sha256').update(Address.fromString(address).toScVal().toXDR()).digest();
  d[0] = 0;
  return BigInt('0x' + d.toString('hex')).toString();
}

// Poseidon Merkle tree, DEPTH=8 -> 256 allowlist slots, unused leaves are 0.
export async function buildPolicy({ perTxCap, dailyCap, salt, allowlist, depth = 8 }) {
  if (!allowlist.length) throw new Error('allowlist is empty');
  if (allowlist.length > 2 ** depth) throw new Error(`allowlist supports at most ${2 ** depth} addresses`);
  if (new Set(allowlist).size !== allowlist.length) throw new Error('allowlist contains duplicate addresses');

  const fields = allowlist.map((address) => ({ address, destField: addrToField(address) }));
  const leaves = new Array(2 ** depth).fill(0n);
  fields.forEach((m, i) => { leaves[i] = BigInt(m.destField); });
  const levels = [leaves];
  for (let lvl = 0; lvl < depth; lvl++) {
    const next = [];
    for (let i = 0; i < levels[lvl].length; i += 2) next.push(BigInt(await poseidonHash([levels[lvl][i], levels[lvl][i + 1]])));
    levels.push(next);
  }
  const members = fields.map((m, idx) => {
    const path = [], indexBits = [];
    for (let lvl = 0; lvl < depth; lvl++) {
      const nodeIndex = idx >> lvl;
      path.push(levels[lvl][nodeIndex ^ 1].toString());
      indexBits.push(String(nodeIndex & 1));
    }
    return { ...m, index: idx, path, indexBits };
  });
  return {
    commitment: await poseidonHash([perTxCap, dailyCap, salt]),
    allowlistRoot: levels[depth][0].toString(),
    zeroSpentCommitment: await poseidonHash([0, 0]),
    members,
  };
}
