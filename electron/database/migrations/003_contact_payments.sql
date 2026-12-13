-- ============================================================================
-- 003_contact_payments.sql
--
-- Dedicated payment history log for Customers (receive) and Suppliers (pay)
-- so every payment keeps its exact date/time, payment method, note, invoice
-- allocations, and running balance before/after.
-- ============================================================================

CREATE TABLE IF NOT EXISTS contact_payments (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  business_id     INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  contact_id      INTEGER NOT NULL REFERENCES contacts(id) ON DELETE RESTRICT,
  payment_type    TEXT NOT NULL CHECK (payment_type IN ('receive','pay')),
  amount          DECIMAL(12,2) NOT NULL CHECK (amount > 0),
  payment_method  TEXT NOT NULL DEFAULT 'Cash',
  note            TEXT,
  allocation_json TEXT,
  balance_before  DECIMAL(12,2),
  balance_after   DECIMAL(12,2),
  created_by      TEXT REFERENCES users(id) ON DELETE SET NULL,
  paid_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_contact_payments_contact
  ON contact_payments (business_id, contact_id, paid_at DESC);

-- Backfill existing historical payments from contact_ledger so prior
-- payments also appear in Payment History with their original date & time.
INSERT INTO contact_payments (
  business_id, contact_id, payment_type, amount, payment_method, note, allocation_json, paid_at
)
SELECT
  cl.business_id,
  cl.contact_id,
  CASE WHEN c.contact_type = 'supplier' THEN 'pay' ELSE 'receive' END,
  ABS(cl.amount),
  'Cash',
  CASE
    WHEN cl.reference_id IS NOT NULL AND c.contact_type = 'supplier' THEN 'Purchase #' || cl.reference_id || ' payment'
    WHEN cl.reference_id IS NOT NULL THEN 'Sale #' || cl.reference_id || ' payment'
    ELSE 'Payment adjustment'
  END,
  CASE
    WHEN cl.reference_id IS NOT NULL THEN '[{"id":' || cl.reference_id || ',"applied":' || ABS(cl.amount) || '}]'
    ELSE NULL
  END,
  cl.created_at
FROM contact_ledger cl
JOIN contacts c ON c.id = cl.contact_id
WHERE cl.reference_type = 'payment'
  AND ABS(cl.amount) > 0;

