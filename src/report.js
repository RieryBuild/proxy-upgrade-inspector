// Human-readable + JSON report for an inspection result.

const VERDICT_LABEL = {
  NOT_A_CONTRACT: ['✖ NOT A CONTRACT', 'no code here — nothing to upgrade, nothing to call'],
  DELEGATED_EOA: ['ℹ️  EIP-7702 DELEGATED ACCOUNT', 'an EOA whose execution is delegated — behaviour comes from the delegate'],
  NOT_A_PROXY: ['✅ NOT A PROXY', 'plain contract — logic is fixed, no proxy upgrade path'],
  MINIMAL_PROXY: ['ℹ️  MINIMAL PROXY', 'EIP-1167 clone — implementation fixed in bytecode, not upgradeable'],
  TRANSPARENT: ['⚠️  UPGRADEABLE — TRANSPARENT PROXY', 'admin can swap the implementation at any time'],
  ZOS_TRANSPARENT: ['⚠️  UPGRADEABLE — ZEPPELINOS PROXY', 'pre-EIP-1967 slots; admin can swap the implementation at any time'],
  ZOS_PROXY: ['⚠️  UPGRADEABLE — ZEPPELINOS PROXY', 'implementation slot set; upgrade path unclear, treat as upgradeable'],
  UUPS: ['⚠️  UPGRADEABLE — UUPS PROXY', 'logic upgrades itself; whoever controls upgradeTo() controls the contract'],
  BEACON: ['⚠️  UPGRADEABLE — BEACON PROXY', 'logic comes from a shared beacon; one beacon upgrade hits every proxy'],
  GENERIC_1967: ['⚠️  UPGRADEABLE — EIP-1967 PROXY', 'implementation slot set; upgrade path unclear, treat as upgradeable'],
  DIAMOND: ['⚠️  UPGRADEABLE — DIAMOND', 'EIP-2535 diamond; logic changes via diamondCut()'],
  BROKEN: ['⛔ BROKEN PROXY', 'proxy slots point at an address with no code — calls will fail'],
};

export function formatText(result, chain, block) {
  const [label, tagline] = VERDICT_LABEL[result.verdict] || [result.verdict, ''];
  const lines = [];
  lines.push('');
  lines.push(label);
  lines.push(`  ${tagline}`);
  lines.push(`  contract   ${result.address} (${chain.name}, block ${block})`);
  lines.push(`  code       ${result.codeSize} bytes`);
  lines.push(`  proxy      ${result.proxyType}`);
  if (result.implementation) lines.push(`  impl       ${result.implementation}`);
  if (result.admin) {
    lines.push(`  admin      ${result.admin}${result.adminIsContract === false ? '  (EOA — single key)' : result.adminIsContract ? '  (contract)' : ''}`);
  }
  if (result.beacon) lines.push(`  beacon     ${result.beacon}`);
  if (result.facets != null) lines.push(`  facets     ${result.facets}`);
  lines.push(`  upgradeable ${result.upgradeable ? 'YES' : 'no'}`);
  if (result.notes.length) {
    lines.push('');
    for (const note of result.notes) lines.push(`  · ${note}`);
  }
  if (chain.explorer) {
    lines.push('');
    lines.push(`  ${chain.explorer}${result.address}`);
  }
  lines.push('');
  return lines.join('\n');
}

export function formatJson(result, chain, block) {
  return JSON.stringify({
    address: result.address,
    chain: chain.key,
    chainId: chain.chainId,
    block: block.toString(),
    codeSize: result.codeSize,
    proxyType: result.proxyType,
    slotStandard: result.slotStandard,
    implementation: result.implementation,
    admin: result.admin,
    adminIsContract: result.adminIsContract,
    beacon: result.beacon,
    facets: result.facets,
    upgradeable: result.upgradeable,
    verdict: result.verdict,
    notes: result.notes,
  }, null, 2);
}
