import { createClient } from '@supabase/supabase-js'

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!

export const supabase = createClient(supabaseUrl, supabaseAnonKey)

// ── Types ────────────────────────────────────────────────────
export type Client = {
  id: string
  full_name: string
  phone: string
  momo_number: string | null
  account_number: string | null
  address: string | null
  is_active: boolean
  assigned_banker_id: string | null
  created_at: string
  accounts?: EmbeddedAccount
}

// `accounts(balance)` embedded in a clients query. Each client has
// at most one account (unique client_id), and the API returns such
// a relationship as a single object on current Supabase versions
// and as a one-element array on older ones. Read it through
// accountBalance() so either shape gives the right figure.
export type EmbeddedAccount = { balance: number } | { balance: number }[] | null

export function accountBalance(accounts: EmbeddedAccount | undefined): number {
  const row = Array.isArray(accounts) ? accounts[0] : accounts
  return Number(row?.balance ?? 0)
}

export type Banker = {
  id: string
  full_name: string
  phone: string
  employee_id: string | null
  is_active: boolean
  created_at: string
}

// 'reversal' is a correction: it undoes exactly one earlier entry.
export type TransactionType = 'deposit' | 'withdrawal' | 'opening' | 'reversal'

export type Transaction = {
  id: string
  client_id: string
  banker_id: string | null
  amount: number
  type: TransactionType
  method: 'cash' | 'momo'
  notes: string | null
  reverses_id: string | null   // set on a 'reversal': the entry it corrects
  created_at: string
  clients?: { full_name: string; account_number: string | null }
  bankers?: { full_name: string } | null
}
