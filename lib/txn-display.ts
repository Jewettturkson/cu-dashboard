import type { TransactionType } from './supabase'

// One place that decides how a ledger entry reads on screen.
// A reversal ("correction") carries no +/- sign in lists: which way
// it moved the balance depends on the entry it corrects, and its
// note says what that was.
export function txnDisplay(type: TransactionType): { label: string; sign: string; color: string } {
  switch (type) {
    case 'deposit':    return { label: 'Deposit',         sign: '+', color: 'var(--success)' }
    case 'opening':    return { label: 'Opening balance', sign: '+', color: 'var(--accent)' }
    case 'withdrawal': return { label: 'Withdrawal',      sign: '−', color: 'var(--danger)' }
    case 'reversal':   return { label: 'Correction',      sign: '',  color: 'var(--text-muted)' }
  }
}
