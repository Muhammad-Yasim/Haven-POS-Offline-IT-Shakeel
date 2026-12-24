'use strict';

/**
 * electron/database/repositories/contacts.repo.js
 *
 * Repository for Contacts (Customers & Suppliers) and Contact Ledger.
 * Uses Node.js built-in `node:sqlite`.
 */

const { getDb, transaction } = require('../db');
const authRepo = require('./auth.repo');

/**
 * Get contacts with calculated balance.
 * Balance = opening_balance + SUM(contact_ledger.amount WHERE reference_type != 'opening_balance')
 */
function getContacts(params = {}) {
  const db = getDb();
  const businessId = params.businessId || authRepo.getCurrentBusinessId() || 1;

  let whereClauses = ['c.business_id = ?'];
  let sqlParams = [businessId];

  // Active / soft-delete
  if (params.includeInactive) {
    // include both
  } else {
    whereClauses.push('c.is_active = 1');
  }

  // Contact Type (customer / supplier)
  if (params.contact_type) {
    whereClauses.push('c.contact_type = ?');
    sqlParams.push(params.contact_type);
  }

  // Location filter
  if (params.location_id) {
    whereClauses.push('(c.location_id = ? OR c.location_id IS NULL)');
    sqlParams.push(Number(params.location_id));
  }

  // Free-text search
  if (params.search && params.search.trim()) {
    const q = `%${params.search.trim()}%`;
    whereClauses.push('(c.name LIKE ? OR c.contact_number LIKE ? OR c.business_name LIKE ?)');
    sqlParams.push(q, q, q);
  }

  const whereSql = whereClauses.join(' AND ');

  const query = `
    SELECT
      c.*,
      l.name AS location_name,
      (
        c.opening_balance + COALESCE((
          SELECT SUM(cl.amount)
          FROM contact_ledger cl
          WHERE cl.contact_id = c.id
            AND cl.business_id = c.business_id
            AND cl.reference_type != 'opening_balance'
        ), 0)
      ) AS balance
    FROM contacts c
    LEFT JOIN locations l ON l.id = c.location_id
    WHERE ${whereSql}
    ORDER BY c.name COLLATE NOCASE ASC
  `;

  return db.prepare(query).all(...sqlParams);
}

/**
 * Get contact by ID (including live balance)
 */
function getContactById(id, businessId = 1) {
  const db = getDb();
  const query = `
    SELECT
      c.*,
      l.name AS location_name,
      (
        c.opening_balance + COALESCE((
          SELECT SUM(cl.amount)
          FROM contact_ledger cl
          WHERE cl.contact_id = c.id
            AND cl.business_id = c.business_id
            AND cl.reference_type != 'opening_balance'
        ), 0)
      ) AS balance
    FROM contacts c
    LEFT JOIN locations l ON l.id = c.location_id
    WHERE c.id = ? AND c.business_id = ?
  `;
  return db.prepare(query).get(id, businessId);
}

/**
 * Create a new contact.
 * Also inserts an 'opening_balance' entry into contact_ledger if opening_balance != 0.
 */
function createContact(data) {
  const db = getDb();
  const businessId = data.business_id || authRepo.getCurrentBusinessId() || 1;
  const currentUserId = authRepo.getCurrentUserId();

  return transaction(() => {
    try {
      const trimmedName = data.name.trim();
      const trimmedNumber = data.contact_number.trim();
      const openingBalance = Number(data.opening_balance || 0);

      const stmt = db.prepare(`
        INSERT INTO contacts (
          business_id, contact_type, name, contact_number, alternate_number,
          email, landline, opening_balance, city, country, tax_ntn_number,
          custom_fields, is_active, business_name, address, location_id,
          created_by
        ) VALUES (
          @business_id, @contact_type, @name, @contact_number, @alternate_number,
          @email, @landline, @opening_balance, @city, @country, @tax_ntn_number,
          '{}', @is_active, @business_name, @address, @location_id,
          @created_by
        )
      `);

      const result = stmt.run({
        business_id: businessId,
        contact_type: data.contact_type || 'customer',
        name: trimmedName,
        contact_number: trimmedNumber,
        alternate_number: data.alternate_number ? data.alternate_number.trim() : null,
        email: data.email ? data.email.trim() : null,
        landline: data.landline ? data.landline.trim() : null,
        opening_balance: openingBalance,
        city: data.city ? data.city.trim() : null,
        country: data.country ? data.country.trim() : null,
        tax_ntn_number: data.contact_type === 'supplier' && data.tax_ntn_number ? data.tax_ntn_number.trim() : null,
        is_active: data.is_active !== undefined ? (data.is_active ? 1 : 0) : 1,
        business_name: data.business_name ? data.business_name.trim() : null,
        address: data.address ? data.address.trim() : null,
        location_id: data.location_id ? Number(data.location_id) : null,
        created_by: currentUserId,
      });

      const contactId = Number(result.lastInsertRowid);

      // Insert opening balance entry into ledger if not 0
      if (openingBalance !== 0) {
        db.prepare(`
          INSERT INTO contact_ledger (
            business_id, contact_id, reference_type, reference_id, amount
          ) VALUES (?, ?, 'opening_balance', NULL, ?)
        `).run(businessId, contactId, openingBalance);
      }

      return { id: contactId };
    } catch (err) {
      if (err.message && err.message.includes('UNIQUE constraint failed')) {
        throw new Error('A contact with this contact number already exists.');
      }
      throw err;
    }
  });
}

/**
 * Update contact
 */
function updateContact(id, data) {
  const db = getDb();
  const businessId = data.business_id || authRepo.getCurrentBusinessId() || 1;

  return transaction(() => {
    try {
      const openingBalance = Number(data.opening_balance || 0);

      db.prepare(`
        UPDATE contacts SET
          name = @name,
          contact_number = @contact_number,
          alternate_number = @alternate_number,
          email = @email,
          landline = @landline,
          opening_balance = @opening_balance,
          city = @city,
          country = @country,
          tax_ntn_number = @tax_ntn_number,
          is_active = @is_active,
          business_name = @business_name,
          address = @address,
          location_id = @location_id
        WHERE id = @id AND business_id = @business_id
      `).run({
        id: Number(id),
        business_id: businessId,
        name: data.name.trim(),
        contact_number: data.contact_number.trim(),
        alternate_number: data.alternate_number ? data.alternate_number.trim() : null,
        email: data.email ? data.email.trim() : null,
        landline: data.landline ? data.landline.trim() : null,
        opening_balance: openingBalance,
        city: data.city ? data.city.trim() : null,
        country: data.country ? data.country.trim() : null,
        tax_ntn_number: data.tax_ntn_number ? data.tax_ntn_number.trim() : null,
        is_active: data.is_active ? 1 : 0,
        business_name: data.business_name ? data.business_name.trim() : null,
        address: data.address ? data.address.trim() : null,
        location_id: data.location_id ? Number(data.location_id) : null,
      });

      // Update or create opening balance ledger entry if changed
      const existingOpening = db.prepare(`
        SELECT id, amount FROM contact_ledger
        WHERE contact_id = ? AND reference_type = 'opening_balance'
      `).get(id);

      if (existingOpening) {
        if (openingBalance !== Number(existingOpening.amount)) {
          db.prepare(`
            UPDATE contact_ledger
            SET amount = ?
            WHERE id = ?
          `).run(openingBalance, existingOpening.id);
        }
      } else if (openingBalance !== 0) {
        db.prepare(`
          INSERT INTO contact_ledger (
            business_id, contact_id, reference_type, reference_id, amount
          ) VALUES (?, ?, 'opening_balance', NULL, ?)
        `).run(businessId, Number(id), openingBalance);
      }

      return { id: Number(id) };
    } catch (err) {
      if (err.message && err.message.includes('UNIQUE constraint failed')) {
        throw new Error('A contact with this contact number already exists.');
      }
      throw err;
    }
  });
}

/**
 * Soft delete contact (sets is_active = 0)
 */
function softDeleteContact(id, businessId = 1) {
  const db = getDb();
  db.prepare(`
    UPDATE contacts
    SET is_active = 0
    WHERE id = ? AND business_id = ?
  `).run(id, businessId);
}

/**
 * Hard delete contact (fails with error if FK constraint violated)
 */
function deleteContact(id, businessId = 1) {
  const db = getDb();
  try {
    db.prepare(`
      DELETE FROM contacts
      WHERE id = ? AND business_id = ?
    `).run(id, businessId);
  } catch (err) {
    if (err.message && err.message.includes('FOREIGN KEY')) {
      throw new Error('Cannot delete this contact because sales, purchases, or ledger entries still reference it.');
    }
    throw err;
  }
}

/**
 * Get contact ledger history
 */
function getContactLedger(contactId, businessId) {
  const db = getDb();
  const bizId = Number(businessId || authRepo.getCurrentBusinessId() || 1);
  return db.prepare(`
    SELECT * FROM contact_ledger
    WHERE contact_id = ? AND business_id = ?
    ORDER BY created_at ASC
  `).all(Number(contactId), bizId);
}

/**
 * Get contact payment history (newest first) with date, time, method,
 * invoice allocations, and balance before/after.
 */
function getPaymentHistory(contactId, businessId) {
  const db = getDb();
  const bizId = Number(businessId || authRepo.getCurrentBusinessId() || 1);
  return db.prepare(`
    SELECT cp.*, u.first_name, u.last_name, u.username
    FROM contact_payments cp
    LEFT JOIN users u ON u.id = cp.created_by
    WHERE cp.contact_id = ? AND cp.business_id = ?
    ORDER BY cp.paid_at DESC, cp.id DESC
  `).all(Number(contactId), bizId);
}

/**
 * Insert a contact_payments audit entry inside an already-open transaction.
 * Computes balance_after from the current contact_ledger state if omitted.
 */
function insertPaymentHistoryEntry(db, {
  businessId,
  contactId,
  paymentType,
  amount,
  paymentMethod = 'Cash',
  note = null,
  allocations = null,
  balanceBefore = null,
  balanceAfter = null,
  createdBy = null,
}) {
  const amt = Math.round(Number(amount || 0) * 100) / 100;
  if (amt <= 0) return null;

  const bizId = Number(businessId || authRepo.getCurrentBusinessId() || 1);
  const cId = Number(contactId);

  let balAfter = balanceAfter;
  if (balAfter == null) {
    const contactRow = getContactById(cId, bizId);
    balAfter = contactRow ? Math.round(Number(contactRow.balance || 0) * 100) / 100 : null;
  }
  const balBefore = balanceBefore != null
    ? Math.round(Number(balanceBefore) * 100) / 100
    : (balAfter != null ? Math.round((balAfter + amt) * 100) / 100 : null);

  let resolvedType = paymentType;
  if (!resolvedType) {
    const cRow = db.prepare('SELECT contact_type FROM contacts WHERE id = ?').get(cId);
    resolvedType = cRow?.contact_type === 'supplier' ? 'pay' : 'receive';
  }

  const userId = createdBy || authRepo.getCurrentUserId() || null;
  const allocStr = Array.isArray(allocations) && allocations.length > 0
    ? JSON.stringify(allocations)
    : null;

  const res = db.prepare(`
    INSERT INTO contact_payments (
      business_id, contact_id, payment_type, amount, payment_method,
      note, allocation_json, balance_before, balance_after, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    bizId,
    cId,
    resolvedType,
    amt,
    paymentMethod || 'Cash',
    note || null,
    allocStr,
    balBefore,
    balAfter,
    userId
  );

  return Number(res.lastInsertRowid);
}

/**
 * Record a payment against contact ledger
 * (Negative amount reduces debt)
 */
function recordPayment({ contactId, amount, paymentMethod, note, businessId }) {
  const db = getDb();
  const bizId = Number(businessId || authRepo.getCurrentBusinessId() || 1);
  const cId = Number(contactId);
  const payAmount = Math.round(Number(amount) * 100) / 100;
  if (payAmount <= 0) {
    throw new Error('Payment amount must be greater than zero.');
  }

  return transaction(() => {
    const contactBefore = getContactById(cId, bizId);
    const balBefore = contactBefore ? Math.round(Number(contactBefore.balance || 0) * 100) / 100 : null;

    // Negative amount on ledger reduces contact balance
    const result = db.prepare(`
      INSERT INTO contact_ledger (
        business_id, contact_id, reference_type, reference_id, amount
      ) VALUES (?, ?, 'payment', NULL, ?)
    `).run(bizId, cId, -payAmount);

    const balAfter = balBefore != null ? Math.round((balBefore - payAmount) * 100) / 100 : null;
    insertPaymentHistoryEntry(db, {
      businessId: bizId,
      contactId: cId,
      paymentType: contactBefore?.contact_type === 'supplier' ? 'pay' : 'receive',
      amount: payAmount,
      paymentMethod: paymentMethod || 'Cash',
      note: note || 'Payment adjustment',
      balanceBefore: balBefore,
      balanceAfter: balAfter,
    });

    return { id: Number(result.lastInsertRowid) };
  });
}

/**
 * Settle a general payment (Receive from Customer or Pay Supplier) using
 * First-Come, First-Served (oldest pending sale/purchase first) inside one
 * atomic SQLite transaction. Any remaining amount after all open invoices
 * (e.g. opening balance) is recorded directly in contact_ledger.
 */
function settlePayment({ contactId, amount, paymentMethod, note, businessId }) {
  const db = getDb();
  const bizId = Number(businessId || authRepo.getCurrentBusinessId() || 1);
  const cId = Number(contactId);
  const payAmount = Math.round(Number(amount) * 100) / 100;

  if (!cId) throw new Error('Contact ID is required.');
  if (isNaN(payAmount) || payAmount <= 0) {
    throw new Error('Payment amount must be greater than zero.');
  }

  return transaction(() => {
    const contact = getContactById(cId, bizId);
    if (!contact) throw new Error('Contact not found.');

    const outstanding = Math.round(Number(contact.balance || 0) * 100) / 100;
    if (outstanding <= 0) {
      throw new Error(
        `No outstanding balance. There is nothing to ${contact.contact_type === 'customer' ? 'receive' : 'pay'} right now.`
      );
    }
    if (payAmount > outstanding) {
      throw new Error(
        `Amount (${payAmount.toFixed(2)}) cannot exceed the outstanding balance of ${outstanding.toFixed(2)}.`
      );
    }

    let remaining = payAmount;
    const settledInvoices = [];
    const method = paymentMethod || 'Cash';
    const today = new Date().toISOString().slice(0, 10);

    if (contact.contact_type === 'customer') {
      const openSales = db.prepare(`
        SELECT id, sale_date, grand_total, paid_amount, due_amount, payment_method
        FROM sales
        WHERE business_id = ?
          AND customer_id = ?
          AND status IN ('confirmed', 'shipped', 'returned', 'partially_returned')
          AND is_active = 1
          AND due_amount > 0
        ORDER BY sale_date ASC, id ASC
      `).all(bizId, cId);

      for (const sale of openSales) {
        if (remaining <= 0) break;
        const saleDue = Math.round(Number(sale.due_amount || 0) * 100) / 100;
        if (saleDue <= 0) continue;

        const toPay = Math.round(Math.min(saleDue, remaining) * 100) / 100;
        const newPaid = Math.round((Number(sale.paid_amount || 0) + toPay) * 100) / 100;
        const newDue = Math.max(Math.round((saleDue - toPay) * 100) / 100, 0);

        db.prepare(`
          UPDATE sales
          SET paid_amount = ?, due_amount = ?, payment_method = ?
          WHERE id = ?
        `).run(newPaid, newDue, method || sale.payment_method || null, sale.id);

        db.prepare(`
          INSERT INTO contact_ledger (
            business_id, contact_id, reference_type, reference_id, amount
          ) VALUES (?, ?, 'payment', ?, ?)
        `).run(bizId, cId, sale.id, -toPay);

        settledInvoices.push({ id: sale.id, applied: toPay, remainingDue: newDue });
        remaining = Math.round((remaining - toPay) * 100) / 100;
      }
    } else {
      const openPurchases = db.prepare(`
        SELECT id, purchase_date, grand_total, advance_payment, payment_method,
               (grand_total - advance_payment) AS due
        FROM purchases
        WHERE business_id = ?
          AND supplier_id = ?
          AND is_active = 1
          AND purchase_status = 'received'
          AND (grand_total - advance_payment) > 0
        ORDER BY purchase_date ASC, id ASC
      `).all(bizId, cId);

      for (const pur of openPurchases) {
        if (remaining <= 0) break;
        const purDue = Math.round(Number(pur.due || 0) * 100) / 100;
        if (purDue <= 0) continue;

        const toPay = Math.round(Math.min(purDue, remaining) * 100) / 100;
        const newAdvance = Math.round((Number(pur.advance_payment || 0) + toPay) * 100) / 100;
        const newDue = Math.max(Math.round((purDue - toPay) * 100) / 100, 0);

        db.prepare(`
          UPDATE purchases
          SET advance_payment = ?, payment_method = ?, paid_on = ?
          WHERE id = ?
        `).run(newAdvance, method || pur.payment_method || 'Cash', today, pur.id);

        db.prepare(`
          INSERT INTO contact_ledger (
            business_id, contact_id, reference_type, reference_id, amount
          ) VALUES (?, ?, 'payment', ?, ?)
        `).run(bizId, cId, pur.id, -toPay);

        settledInvoices.push({ id: pur.id, applied: toPay, remainingDue: newDue });
        remaining = Math.round((remaining - toPay) * 100) / 100;
      }
    }

    if (remaining > 0) {
      db.prepare(`
        INSERT INTO contact_ledger (
          business_id, contact_id, reference_type, reference_id, amount
        ) VALUES (?, ?, 'payment', NULL, ?)
      `).run(bizId, cId, -remaining);
    }

    const allocations = [...settledInvoices];
    if (remaining > 0) {
      allocations.push({ id: null, applied: remaining, label: 'Opening / General Balance' });
    }

    const paymentId = insertPaymentHistoryEntry(db, {
      businessId: bizId,
      contactId: cId,
      paymentType: contact.contact_type === 'supplier' ? 'pay' : 'receive',
      amount: payAmount,
      paymentMethod: method,
      note: note || (contact.contact_type === 'supplier' ? 'Supplier payment' : 'Customer payment received'),
      allocations,
      balanceBefore: outstanding,
      balanceAfter: Math.round((outstanding - payAmount) * 100) / 100,
    });

    const paymentRecord = paymentId
      ? db.prepare('SELECT * FROM contact_payments WHERE id = ?').get(paymentId)
      : null;

    return {
      contactId: cId,
      totalPaid: payAmount,
      settledInvoices,
      unlinkedApplied: remaining,
      paymentRecord,
    };
  });
}

module.exports = {
  getContacts,
  getContactById,
  createContact,
  updateContact,
  softDeleteContact,
  deleteContact,
  getContactLedger,
  getPaymentHistory,
  insertPaymentHistoryEntry,
  recordPayment,
  settlePayment,
};
