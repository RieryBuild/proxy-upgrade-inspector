# proxy-upgrade-inspector

Before you ape a mint, check who can change the contract underneath it.

Given any EVM contract address, this CLI detects whether it is a proxy
(EIP-1967, UUPS, Transparent, Beacon, EIP-1167 minimal proxy, Diamond),
resolves the implementation and admin, and reports whether the logic can
be swapped — and by whom. Every answer comes from on-chain reads at one
pinned block: bytecode, storage slots, and a few feature probes. Nothing
is guessed from the bytecode alone, and nothing is taken from an
explorer's labels.

Zero dependencies. Node 18+.

## Why this exists

A token's audit means little if one key can replace the whole logic
contract tomorrow. Hunters check the mint function; almost nobody checks
whether the contract they are about to trust is a proxy, and if it is,
who holds the upgrade key. This tool answers both questions in one
command — including for the old proxies most detectors miss.

The headline case is **USDC on Ethereum**. Most proxy detectors report
it as "not a proxy": its EIP-1967 implementation slot is empty and its
`implementation()` / `admin()` getters revert for anyone but the admin.
It is in fact an upgradeable ZeppelinOS proxy (`AdminUpgradeabilityProxy`)
whose implementation lives in the pre-EIP-1967
`org.zeppelinos.proxy.implementation` slot — and whose admin is a single
EOA. This tool catches it:

```
$ node src/cli.js 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48 --chain ethereum

⚠️  UPGRADEABLE — ZEPPELINOS PROXY
  pre-EIP-1967 slots; admin can swap the implementation at any time
  contract   0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48 (Ethereum, block 26603989)
  code       2186 bytes
  proxy      Transparent proxy (ZeppelinOS)
  impl       0x43506849d7c04f9138d1a2050bbf3a0c054402dd
  admin      0x807a96288a1a408dbc13de2b1d087d10356395d2  (EOA — single key)
  upgradeable YES

  · admin 0x807a96288a1a408dbc13de2b1d087d10356395d2 can replace the implementation at any time
  · values read from the pre-EIP-1967 org.zeppelinos.proxy.* slots — this proxy's
    implementation()/admin() getters revert for non-admin callers (ifAdmin guard)
  · WARNING: admin is an EOA — a single private key controls upgrades
```

## Install

No install step — there are no dependencies:

```sh
git clone https://github.com/RieryBuild/proxy-upgrade-inspector
cd proxy-upgrade-inspector
node --version   # 18+
```

## Usage

```
proxy-upgrade-inspector <address> [options]

  <address>        contract to inspect (0x…)

  --chain <name>   bsc (default) | ethereum | base | arbitrum | optimism | polygon
  --rpc <url>      custom JSON-RPC endpoint (overrides --chain)
  --block <n>      pin reads to a block number (default: latest)
  --json           machine-readable output
  --help           this text
```

```sh
# Is this token upgradeable, and who holds the key?
node src/cli.js 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48 --chain ethereum

# WBNB on BSC — plain contract, no proxy
node src/cli.js 0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c --chain bsc

# Machine-readable, for scripts and CI
node src/cli.js 0xdAC17F958D2ee523a2206206994597C13D831ec7 --chain ethereum --json
```

## Live examples

Real outputs from `examples/` (run 11 Dec 2026, `--json`):

| Contract | Chain | Verdict | Why it matters |
|---|---|---|---|
| USDC `0xA0b8…eB48` | Ethereum | `ZOS_TRANSPARENT` | Upgradeable via pre-EIP-1967 slots; admin is an EOA |
| USDT `0xdAC1…ec7` | Ethereum | `NOT_A_PROXY` | Full 11 KB implementation contract, not a proxy — but it has its own `deprecate()` upgrade path (see Limitations) |
| WETH `0xC02a…Cc2` | Ethereum | `NOT_A_PROXY` | Plain contract, logic fixed |
| WBNB `0xbb4C…095c` | BSC | `NOT_A_PROXY` | Plain contract, logic fixed |
| BSC USDT `0x55d3…7955` | BSC | `NOT_A_PROXY` | Plain BEP-20, logic fixed |

## How detection works

In order, all reads at one pinned block:

1. **`eth_getCode`** — no code means EOA / never deployed (`NOT_A_CONTRACT`).
   Code starting `0xef0100…` is an EIP-7702 delegated EOA (`DELEGATED_EOA`).
2. **EIP-1167** — the runtime bytecode itself embeds the implementation
   address (`363d3d373d3d3d363d73<impl>5af4…`). Clones are not upgradeable
   (`MINIMAL_PROXY`).
3. **Storage slots** — implementation, admin and beacon, in both slot
   standards, read in parallel (EIP-1967 wins when both are set):

   | | EIP-1967 | ZeppelinOS (`org.zeppelinos.proxy.*`) |
   |---|---|---|
   | implementation | `0x360894a1…82bbc` | `0x7050c9e0…3f8c3` |
   | admin | `0xb5312768…6103` | `0x10d6a54a…390b` |
   | beacon | `0xa3f0ad74…133d` | `0xbc7cd75a…2d3b` |

   An implementation slot pointing at an address with no code is
   `BROKEN` — every call fails. An admin slot present means a
   transparent proxy (`TRANSPARENT` / `ZOS_TRANSPARENT`); the admin is
   flagged as EOA (single key) or contract (ProxyAdmin / multisig /
   timelock — check its owner next).
4. **UUPS** — with no admin slot, `proxiableUUID()` (`0x52d1902d`) on
   the implementation must return the EIP-1967 implementation slot
   (`UUPS`); otherwise the pattern is unclear but the slot is set, so
   it is still reported upgradeable (`GENERIC_1967` / `ZOS_PROXY`).
5. **Beacon** — the beacon contract must answer `implementation()`
   (`0x5c60da1b`) with the current logic address (`BEACON`). One beacon
   upgrade changes every proxy pointing at it.
6. **Diamond** — `facets()` (`0x7a0ed627`) returning a non-empty facet
   list (`DIAMOND`, upgradeable via `diamondCut()`).

Reads are retried on 429/5xx (public RPCs throttle under load). Pass
`--rpc` with a private endpoint if a public one is slow or down.

## The USDC gotcha, in detail

USDC's proxy is an OpenZeppelin `AdminUpgradeabilityProxy` from before
EIP-1967 existed. Two things make naive detectors miss it:

- **Wrong slots.** The EIP-1967 implementation slot
  (`0x3608…82bbc`) reads zero. The implementation lives in the
  ZeppelinOS slot `0x7050c9e0…3f8c3` — confirmed by the exact `PUSH32`
  constant in the proxy's own bytecode, next to the error strings
  *"Cannot change the admin of a proxy to the zero address"* and
  *"Cannot call fallback function from the proxy admin"*.
- **Reverting getters.** The proxy's `implementation()`, `admin()` and
  `owner()` all revert for non-admin callers: the `ifAdmin` guard
  delegatecalls any non-admin call into the implementation, which has
  no such functions. So the tool never calls those getters — it reads
  the slots directly.

## Verdicts

| Verdict | Meaning | Upgradeable |
|---|---|---|
| `NOT_A_CONTRACT` | No code at the address | — |
| `DELEGATED_EOA` | EOA with EIP-7702 delegation | No (but behaviour comes from the delegate) |
| `NOT_A_PROXY` | Plain contract, no proxy markers | No |
| `MINIMAL_PROXY` | EIP-1167 clone, impl baked into bytecode | No |
| `TRANSPARENT` | EIP-1967 proxy + admin | **Yes** |
| `ZOS_TRANSPARENT` | ZeppelinOS proxy + admin | **Yes** |
| `ZOS_PROXY` | ZeppelinOS impl slot, no admin | **Yes** (path unclear) |
| `UUPS` | EIP-1967 proxy, logic upgrades itself | **Yes** |
| `BEACON` | Logic comes from a shared beacon | **Yes** |
| `GENERIC_1967` | EIP-1967 impl slot, pattern unclear | **Yes** (path unclear) |
| `DIAMOND` | EIP-2535 diamond | **Yes** (via `diamondCut`) |
| `BROKEN` | Proxy slots point at an address with no code | Calls fail |

"Not a proxy" is not "safe": a plain contract can still self-destruct
or carry its own upgrade function (USDT's `deprecate()` is the famous
case — see below).

## Tests

```sh
npm test   # node --test test/*.test.js
```

24 tests, all against a local mock JSON-RPC server — no network, no
live chain — so the suite is fast and deterministic: every verdict
above (transparent, UUPS, generic, beacon incl. dead beacon, diamond,
minimal proxy, broken proxy, EIP-7702, EOA, plain contract, and all
four ZeppelinOS cases) plus the pure decoding helpers. Live-chain
behaviour is covered by the `examples/` runs.

## Limitations

- **Non-proxy upgrade paths are out of scope.** USDT is correctly
  `NOT_A_PROXY`, yet Tether can deprecate it and point users at a new
  contract via `deprecate()`. The verdict means "no proxy upgrade
  path", not "immutable forever".
- **Unusual layouts are missed.** Proxies that hide the implementation
  in a custom slot, behind `CREATE2`/metamorphic patterns, or in
  immutable variables are not detected — the tool reports what the
  standard slots say.
- **The admin is only the first hop.** A contract admin (ProxyAdmin,
  multisig, timelock) is flagged as such, but who owns *that* contract
  needs a second lookup.
- **Public RPCs.** The built-in endpoints are public and can throttle
  or lag; `--rpc` accepts any endpoint, and `--block` pins every read
  to one block so a reorg cannot mix answers.

## License

MIT — see [LICENSE](LICENSE).
