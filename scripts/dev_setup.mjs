// DEV-ONLY Groth16 setup: compile circuit, local powers-of-tau (2^14), phase-2, export VK.
// Production needs a multi-party phase-2 ceremony or a universal setup.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);
fs.mkdirSync('build', { recursive: true });
const run = (cmd, args) => { console.log(`$ ${cmd} ${args.join(' ')}`); execFileSync(cmd, args, { stdio: 'inherit' }); };
const sj = path.join(ROOT, 'node_modules', 'snarkjs', 'build', 'cli.cjs');
const snark = (...args) => run(process.execPath, [sj, ...args]);

// Needs `circom` v2.2.x on PATH.
run('circom', ['circuits/policy.circom', '--r1cs', '--wasm', '--sym', '-l', 'node_modules', '-o', 'build']);
snark('powersoftau', 'new', 'bn128', '14', 'build/pot14_0000.ptau');
snark('powersoftau', 'contribute', 'build/pot14_0000.ptau', 'build/pot14_0001.ptau', '--name=zkagentpay-dev', '-e=dev entropy (NOT FOR PRODUCTION)');
snark('powersoftau', 'prepare', 'phase2', 'build/pot14_0001.ptau', 'build/pot14_final.ptau');
snark('groth16', 'setup', 'build/policy.r1cs', 'build/pot14_final.ptau', 'build/policy_0000.zkey');
snark('zkey', 'contribute', 'build/policy_0000.zkey', 'build/policy_final.zkey', '--name=dev-phase2', '-e=dev phase2 (NOT FOR PRODUCTION)');
snark('zkey', 'export', 'verificationkey', 'build/policy_final.zkey', 'build/verification_key.json');

for (const f of ['build/pot14_0000.ptau', 'build/pot14_0001.ptau', 'build/pot14_final.ptau', 'build/policy_0000.zkey',
  'build/policy.r1cs', 'build/policy.sym', 'build/policy_js/generate_witness.js', 'build/policy_js/witness_calculator.js']) {
  fs.rmSync(path.join(ROOT, f), { force: true });
}
console.log('OK: build/policy_js/policy.wasm, build/policy_final.zkey, build/verification_key.json');
