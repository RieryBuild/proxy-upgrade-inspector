#!/usr/bin/env node
// proxy-upgrade-inspector — is this contract a proxy, and who can change it?
//
//   node src/cli.js <address> [--chain bsc] [--rpc URL] [--block N] [--json]
//
// Zero dependencies, Node 18+. Every answer comes from on-chain reads at
// one pinned block: bytecode, EIP-1967 slots, proxiableUUID, beacon
// implementation(), diamond facets().

import { ethBlockNumber, normalizeAddress, RpcError } from './rpc.js';
import { resolveChain, CHAINS } from './chains.js';
import { inspect } from './proxy.js';
import { formatText, formatJson } from './report.js';

const HELP = `
proxy-upgrade-inspector <address> [options]

  <address>        contract to inspect (0x…)

  --chain <name>   bsc (default) | ${Object.keys(CHAINS).filter((c) => c !== 'bsc').join(' | ')}
  --rpc <url>      custom JSON-RPC endpoint (overrides --chain)
  --block <n>      pin reads to a block number (default: latest)
  --json           machine-readable output
  --help           this text

Examples:
  node src/cli.js 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48 --chain ethereum
  node src/cli.js 0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c --chain bsc
  node src/cli.js 0xdAC17F958D2ee523a2206206994597C13D831ec7 --chain ethereum --json
`.trim();

function parseArgs(argv) {
  const args = { positionals: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') args.help = true;
    else if (a === '--json') args.json = true;
    else if (a === '--chain') args.chain = argv[++i];
    else if (a === '--rpc') args.rpc = argv[++i];
    else if (a === '--block') args.block = argv[++i];
    else if (a.startsWith('--')) throw new Error(`unknown flag: ${a}`);
    else args.positionals.push(a);
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(HELP);
    return;
  }
  if (args.positionals.length !== 1) {
    console.error(HELP);
    process.exitCode = 2;
    return;
  }

  let address;
  try {
    address = normalizeAddress(args.positionals[0]);
  } catch (e) {
    console.error(`error: ${e.message}`);
    process.exitCode = 2;
    return;
  }

  let chain;
  try {
    chain = resolveChain(args.chain, args.rpc);
  } catch (e) {
    console.error(`error: ${e.message}`);
    process.exitCode = 2;
    return;
  }

  const block = args.block ? BigInt(args.block) : 'latest';
  let blockNumber;
  try {
    blockNumber = block === 'latest'
      ? await ethBlockNumber(chain.rpc)
      : block;
    const result = await inspect(chain.rpc, address, block === 'latest' ? 'latest' : blockNumber.toString());
    if (args.json) console.log(formatJson(result, chain, blockNumber));
    else console.log(formatText(result, chain, blockNumber));
  } catch (e) {
    if (e instanceof RpcError) {
      console.error(`error: ${e.message}`);
    } else {
      console.error(`error: ${e.message}`);
    }
    process.exitCode = 1;
  }
}

main();
