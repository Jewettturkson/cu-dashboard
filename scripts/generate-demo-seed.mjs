#!/usr/bin/env node
// Write the demo union as SQL to stdout.
//
//   npm run demo:seed > demo-seed.sql
//   node scripts/generate-demo-seed.mjs --members 500 --days 180 --seed 11 > demo-seed.sql
//
// Paste the result into the Supabase SQL editor. It replaces the Demo
// Credit Union's data and touches no other organization.
import { buildDemoData, demoDataSql } from './demo-data.mjs'

const args = process.argv.slice(2)
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  if (i === -1) return fallback
  const n = Number(args[i + 1])
  if (!Number.isInteger(n) || n <= 0) {
    console.error(`--${name} needs a positive whole number`)
    process.exit(1)
  }
  return n
}

const data = buildDemoData({
  members: opt('members', 300),
  days: opt('days', 120),
  seed: opt('seed', 7),
})
process.stdout.write(demoDataSql(data))
console.error(
  `Demo data: ${data.clients.length} members, ${data.bankers.length} officers, ${data.transactions.length} ledger entries.`
)
