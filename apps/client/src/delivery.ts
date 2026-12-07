// What to do with a batch after one delivery attempt.
// - sent: the server stored it.
// - rejected: the server refused it for good (wrong or rotated key, invalid or
//   oversized payload, a session owned by another driver). Retrying can never
//   succeed, and keeping it would block every batch queued behind it, so drop it.
// - retry: a network error, a server error or throttling. Keep it for later.
export type Delivery = 'sent' | 'rejected' | 'retry'

export function deliveryOutcome(status: number | null): Delivery {
  if (status === null) return 'retry'
  if (status >= 200 && status < 300) return 'sent'
  if (status >= 400 && status < 500 && status !== 408 && status !== 429)
    return 'rejected'
  return 'retry'
}
