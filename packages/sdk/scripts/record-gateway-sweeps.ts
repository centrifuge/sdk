import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { Centrifuge } from '../src/Centrifuge.js'
import { gatewaySweepsOf, sweepGatewayOf } from '../src/entities/migrationInputsRead.js'
import { PoolId } from '../src/utils/types.js'

const out = fileURLToPath(new URL('../src/entities/gatewaySweepRecord.ts', import.meta.url))
const rpcUrls = process.env.RPC_URLS ? (JSON.parse(process.env.RPC_URLS) as Record<number, string>) : undefined
const root = new Centrifuge({ environment: 'mainnet', rpcUrls })
const poolId = new PoolId(281474976710660n)

const { book, registry } = await root._addressBook()
const chains = Object.keys(book.networks.mainnet.chains)
  .map(Number)
  .filter((centrifugeId) => registry.versionsForChain('mainnet', centrifugeId).includes('3.2'))
  .sort((a, b) => a - b)

const roots = chains.map(() => new Centrifuge({ environment: 'mainnet', rpcUrls }))
roots.forEach((chainRoot) =>
  gatewaySweepsOf(chainRoot).progress$.subscribe((sweeps) => {
    for (const sweep of sweeps) {
      console.log(`${sweep.centrifugeId}: ${sweep.status} ${sweep.readTo} of ${sweep.head}`)
    }
  })
)

const results = await Promise.allSettled(
  chains.map((centrifugeId, i) => sweepGatewayOf(roots[i]!, centrifugeId, poolId))
)
const failed = chains.filter((_, i) => results[i]!.status === 'rejected')
results.forEach((result, i) => {
  if (result.status === 'rejected') console.error(`${chains[i]}: ${String(result.reason)}`)
})

const record = roots
  .flatMap((chainRoot) => gatewaySweepsOf(chainRoot).record())
  .sort((a, b) => a.centrifugeId - b.centrifugeId)
await writeFile(
  out,
  `import type { GatewaySweepRecord } from './MigrationInputs.js'\n\nexport const MAINNET_GATEWAY_SWEEPS: readonly GatewaySweepRecord[] = ${JSON.stringify(record, null, 2)}\n`
)
console.log(`wrote ${record.length} sweeps to ${out}`)
process.exit(failed.length === 0 ? 0 : 1)
