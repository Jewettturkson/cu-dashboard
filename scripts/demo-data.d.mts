// Types for scripts/demo-data.mjs, so server code can import the generator.
export interface DemoBanker { id: string; full_name: string; phone: string; employee_id: string }
export interface DemoClient {
  id: string; full_name: string; phone: string; momo_number: string | null
  account_number: string; address: string; assigned_banker_id: string
  habit: string; created_at: string
}
export interface DemoTransaction {
  id: string; client_id: string; banker_id: string | null; amount: number
  type: 'deposit' | 'withdrawal' | 'reversal'; method: string; notes: string | null
  reverses_id: string | null; created_at: string
}
export interface DemoData {
  bankers: DemoBanker[]; clients: DemoClient[]
  transactions: DemoTransaction[]; today: DemoTransaction[]
  balances: Map<string, number>
}
export const DEMO_ORG_ID: string
export const DEMO_ORG_NAME: string
export const ANOMALY_EMPLOYEE_ID: string
export function buildDemoData(opts?: {
  members?: number; days?: number; seed?: number; today?: Date | string; includeToday?: boolean
}): DemoData
export function demoDataSql(data: DemoData): string
