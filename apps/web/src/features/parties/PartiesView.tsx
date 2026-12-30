import { formatDateTime } from '@pos/i18n';
import {
  Badge,
  Button,
  Card,
  Dialog,
  Drawer,
  EmptyState,
  Input,
  MoneyText,
  Select,
  Table,
  Tabs,
  normalizeBurmeseDigits,
} from '@pos/ui';
import type { PaymentMethod, VerificationStatus } from '@pos/validation';
import { BookOpen, CreditCard, Plus, Scale, Search } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useCustomers, usePosActions, useSuppliers, useT } from '../../hooks/usePosApp';
import { usePosStore } from '../../hooks/usePosStore';
import type { CustomerView, PartyLedgerEntryView, SupplierView } from '../../types/pos';

export function PartiesView() {
  const t = useT();
  const locale = usePosStore((s) => s.locale);
  const burmeseDigits = usePosStore((s) => s.burmeseDigits);
  const workspace = usePosStore((s) => s.workspace);
  const member = usePosStore((s) => s.member);
  const activeCashSession = usePosStore((s) => s.activeCashSession);
  const pushToast = usePosStore((s) => s.pushToast);

  const [tab, setTab] = useState<'customers' | 'suppliers'>('customers');
  const [query, setQuery] = useState('');

  const { data: customers, loading: loadingCust } = useCustomers(query);
  const { data: suppliers, loading: loadingSupp } = useSuppliers(query);
  const actions = usePosActions();

  // Create modal
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [note, setNote] = useState('');
  const [creditLimitStr, setCreditLimitStr] = useState('');

  // Payment modal
  const [payTarget, setPayTarget] = useState<{
    kind: 'CUSTOMER' | 'SUPPLIER';
    id: string;
    name: string;
    balance: number;
  } | null>(null);
  const [payAmountStr, setPayAmountStr] = useState('');
  const [payMethod, setPayMethod] = useState<PaymentMethod>('CASH');
  const [payRef, setPayRef] = useState('');
  const [payNote, setPayNote] = useState('');
  const [payVerified, setPayVerified] = useState(true);

  // Balance adjustment modal
  const [adjTarget, setAdjTarget] = useState<{
    kind: 'CUSTOMER' | 'SUPPLIER';
    id: string;
    name: string;
  } | null>(null);
  const [adjType, setAdjType] = useState<'OPENING' | 'ADJUSTMENT'>('OPENING');
  const [adjAmountStr, setAdjAmountStr] = useState('');
  const [adjReason, setAdjReason] = useState('');

  // Ledger drawer
  const [ledgerParty, setLedgerParty] = useState<{
    kind: 'CUSTOMER' | 'SUPPLIER';
    name: string;
    entries: PartyLedgerEntryView[];
  } | null>(null);

  const [saving, setSaving] = useState(false);

  const openLedger = async (kind: 'CUSTOMER' | 'SUPPLIER', id: string, partyName: string) => {
    const entries = await actions.loadPartyLedger(kind, id);
    setLedgerParty({ kind, name: partyName, entries });
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!member || !name.trim()) return;
    setSaving(true);
    try {
      if (tab === 'customers') {
        const limit = creditLimitStr.trim()
          ? Math.max(0, Math.trunc(Number(normalizeBurmeseDigits(creditLimitStr)) || 0))
          : null;
        await actions.createCustomer({
          name: name.trim(),
          phone: phone.trim() || null,
          note: note.trim() || null,
          creditLimit: limit,
          actorMemberId: member.memberId,
        });
        pushToast('Customer saved locally', 'success');
      } else {
        await actions.createSupplier({
          name: name.trim(),
          phone: phone.trim() || null,
          note: note.trim() || null,
          actorMemberId: member.memberId,
        });
        pushToast('Supplier saved locally', 'success');
      }
      setCreateOpen(false);
      setName('');
      setPhone('');
      setNote('');
      setCreditLimitStr('');
    } finally {
      setSaving(false);
    }
  };

  const handleRecordPayment = async (e: FormEvent) => {
    e.preventDefault();
    if (!member || !payTarget) return;
    const amount = Math.max(0, Math.trunc(Number(normalizeBurmeseDigits(payAmountStr)) || 0));
    if (amount <= 0) return;
    setSaving(true);
    try {
      if (payTarget.kind === 'CUSTOMER') {
        const verificationStatus: VerificationStatus =
          payMethod === 'CASH' ? 'NOT_REQUIRED' : payVerified ? 'CASHIER_CONFIRMED' : 'UNVERIFIED';
        await actions.recordCustomerPayment({
          customerId: payTarget.id,
          method: payMethod,
          amount,
          verificationStatus,
          ...(payRef.trim() ? { reference: payRef.trim() } : {}),
          ...(payNote.trim() ? { note: payNote.trim() } : {}),
          cashSessionId: activeCashSession?.id ?? null,
          actorMemberId: member.memberId,
        });
      } else {
        await actions.recordSupplierPayment({
          supplierId: payTarget.id,
          method: payMethod,
          amount,
          ...(payRef.trim() ? { reference: payRef.trim() } : {}),
          ...(payNote.trim() ? { note: payNote.trim() } : {}),
          cashSessionId: activeCashSession?.id ?? null,
          actorMemberId: member.memberId,
        });
      }
      setPayTarget(null);
      setPayAmountStr('');
      setPayRef('');
      setPayNote('');
      pushToast('Payment recorded locally', 'success');
    } finally {
      setSaving(false);
    }
  };

  const handleAdjustBalance = async (e: FormEvent) => {
    e.preventDefault();
    if (!member || !adjTarget) return;
    const amount = Math.trunc(Number(normalizeBurmeseDigits(adjAmountStr)) || 0);
    if (amount === 0 || !adjReason.trim()) return;
    setSaving(true);
    try {
      if (adjTarget.kind === 'CUSTOMER') {
        await actions.adjustCustomerBalance({
          customerId: adjTarget.id,
          type: adjType,
          amount,
          reason: adjReason.trim(),
          actorMemberId: member.memberId,
        });
      } else {
        await actions.adjustSupplierBalance({
          supplierId: adjTarget.id,
          type: adjType,
          amount,
          reason: adjReason.trim(),
          actorMemberId: member.memberId,
        });
      }
      setAdjTarget(null);
      setAdjAmountStr('');
      setAdjReason('');
      pushToast('Balance adjustment queued', 'success');
    } finally {
      setSaving(false);
    }
  };

  const renderCustomerTable = (rows: CustomerView[]) => (
    <Card padding="none">
      <Table
        loading={loadingCust}
        rows={rows}
        getRowKey={(r) => r.id}
        emptyState={
          <EmptyState
            title={t('parties:customers.empty')}
            description="Create customers to track credit sales and account payments."
          />
        }
        columns={[
          {
            key: 'name',
            header: t('parties:fields.name'),
            render: (row) => (
              <div>
                <div className="pos-text-body-strong">{row.name}</div>
                <div className="pos-text-caption">{row.phone ?? 'No phone'}</div>
              </div>
            ),
          },
          {
            key: 'balance',
            header: t('parties:customers.balance'),
            numeric: true,
            render: (row) => (
              <MoneyText
                amount={row.displayedBalance}
                locale={locale}
                currencyCode={workspace?.currencyCode}
                burmeseDigits={burmeseDigits}
                className="pos-text-body-strong"
              />
            ),
          },
          {
            key: 'limit',
            header: t('parties:customers.creditLimit'),
            numeric: true,
            render: (row) =>
              row.creditLimit !== null ? (
                <MoneyText
                  amount={row.creditLimit}
                  locale={locale}
                  currencyCode={workspace?.currencyCode}
                  burmeseDigits={burmeseDigits}
                />
              ) : (
                'No limit'
              ),
          },
          {
            key: 'actions',
            header: t('common:table.actions'),
            align: 'right',
            render: (row) => (
              <div className="app-row-gap app-justify-end">
                <Button
                  size="sm"
                  variant="primary"
                  leftIcon={<CreditCard size={14} />}
                  onClick={() => {
                    setPayTarget({
                      kind: 'CUSTOMER',
                      id: row.id,
                      name: row.name,
                      balance: row.displayedBalance,
                    });
                    setPayAmountStr(row.displayedBalance > 0 ? String(row.displayedBalance) : '');
                  }}
                >
                  Pay
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  leftIcon={<Scale size={14} />}
                  onClick={() => setAdjTarget({ kind: 'CUSTOMER', id: row.id, name: row.name })}
                >
                  Adjust
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  leftIcon={<BookOpen size={14} />}
                  onClick={() => void openLedger('CUSTOMER', row.id, row.name)}
                >
                  Ledger
                </Button>
              </div>
            ),
          },
        ]}
      />
    </Card>
  );

  const renderSupplierTable = (rows: SupplierView[]) => (
    <Card padding="none">
      <Table
        loading={loadingSupp}
        rows={rows}
        getRowKey={(r) => r.id}
        emptyState={
          <EmptyState
            title={t('parties:suppliers.empty')}
            description="Add suppliers for purchase orders and payable tracking."
          />
        }
        columns={[
          {
            key: 'name',
            header: t('parties:fields.name'),
            render: (row) => (
              <div>
                <div className="pos-text-body-strong">{row.name}</div>
                <div className="pos-text-caption">{row.phone ?? 'No phone'}</div>
              </div>
            ),
          },
          {
            key: 'balance',
            header: t('parties:suppliers.balance'),
            numeric: true,
            render: (row) => (
              <MoneyText
                amount={row.displayedBalance}
                locale={locale}
                currencyCode={workspace?.currencyCode}
                burmeseDigits={burmeseDigits}
                className="pos-text-body-strong"
              />
            ),
          },
          {
            key: 'actions',
            header: t('common:table.actions'),
            align: 'right',
            render: (row) => (
              <div className="app-row-gap app-justify-end">
                <Button
                  size="sm"
                  variant="primary"
                  leftIcon={<CreditCard size={14} />}
                  onClick={() => {
                    setPayTarget({
                      kind: 'SUPPLIER',
                      id: row.id,
                      name: row.name,
                      balance: row.displayedBalance,
                    });
                    setPayAmountStr(row.displayedBalance > 0 ? String(row.displayedBalance) : '');
                  }}
                >
                  Pay
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  leftIcon={<Scale size={14} />}
                  onClick={() => setAdjTarget({ kind: 'SUPPLIER', id: row.id, name: row.name })}
                >
                  Adjust
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  leftIcon={<BookOpen size={14} />}
                  onClick={() => void openLedger('SUPPLIER', row.id, row.name)}
                >
                  Ledger
                </Button>
              </div>
            ),
          },
        ]}
      />
    </Card>
  );

  return (
    <div className="page-container app-stack-md">
      <div className="page-header">
        <div>
          <h1 className="pos-text-heading">
            {tab === 'customers' ? t('parties:customers.title') : t('parties:suppliers.title')}
          </h1>
          <p className="pos-text-caption">
            Live watermark balances derived from append-only ledgers
          </p>
        </div>
        <Button variant="primary" leftIcon={<Plus size={16} />} onClick={() => setCreateOpen(true)}>
          {tab === 'customers'
            ? t('parties:customers.newCustomer')
            : t('parties:suppliers.newSupplier')}
        </Button>
      </div>

      <Input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={
          tab === 'customers'
            ? t('parties:customers.searchPlaceholder')
            : t('parties:suppliers.searchPlaceholder')
        }
        leadingAddon={<Search size={18} />}
      />

      <Tabs
        value={tab}
        onChange={(v) => setTab(v as 'customers' | 'suppliers')}
        items={[
          {
            id: 'customers',
            label: t('parties:customers.title'),
            badge: <Badge variant="neutral">{customers.length}</Badge>,
            panel: <div className="app-mt-md">{renderCustomerTable(customers)}</div>,
          },
          {
            id: 'suppliers',
            label: t('parties:suppliers.title'),
            badge: <Badge variant="neutral">{suppliers.length}</Badge>,
            panel: <div className="app-mt-md">{renderSupplierTable(suppliers)}</div>,
          },
        ]}
      />

      {/* Create Customer/Supplier Dialog */}
      <Dialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title={
          tab === 'customers'
            ? t('parties:customers.newCustomer')
            : t('parties:suppliers.newSupplier')
        }
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setCreateOpen(false)}>
              {t('common:actions.cancel')}
            </Button>
            <Button type="submit" form="party-form" variant="primary" loading={saving}>
              {t('common:actions.save')}
            </Button>
          </>
        }
      >
        <form id="party-form" className="app-stack-md" onSubmit={(e) => void handleCreate(e)}>
          <Input
            label={t('parties:fields.name')}
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
          <Input
            label={t('parties:fields.phone')}
            hint={t('parties:fields.phoneHint')}
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
          />
          {tab === 'customers' ? (
            <Input
              label={t('parties:fields.creditLimit')}
              inputMode="decimal"
              value={creditLimitStr}
              onChange={(e) => setCreditLimitStr(normalizeBurmeseDigits(e.target.value))}
            />
          ) : null}
          <Input
            label={t('parties:fields.note')}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </form>
      </Dialog>

      {/* Record Payment Dialog */}
      <Dialog
        open={payTarget !== null}
        onClose={() => setPayTarget(null)}
        title={`${t('parties:payment.title')} · ${payTarget?.name ?? ''}`}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setPayTarget(null)}>
              {t('common:actions.cancel')}
            </Button>
            <Button type="submit" form="party-pay-form" variant="primary" loading={saving}>
              {t('parties:payment.record')}
            </Button>
          </>
        }
      >
        <form
          id="party-pay-form"
          className="app-stack-md"
          onSubmit={(e) => void handleRecordPayment(e)}
        >
          <Input
            label={t('parties:payment.amount')}
            inputMode="decimal"
            value={payAmountStr}
            onChange={(e) => setPayAmountStr(normalizeBurmeseDigits(e.target.value))}
            required
          />
          <Select
            label={t('parties:payment.method')}
            value={payMethod}
            onChange={(e) => setPayMethod(e.target.value as PaymentMethod)}
            options={[
              { value: 'CASH', label: t('common:paymentMethod.CASH') },
              { value: 'KBZPAY', label: t('common:paymentMethod.KBZPAY') },
              { value: 'WAVEPAY', label: t('common:paymentMethod.WAVEPAY') },
              { value: 'BANK_TRANSFER', label: t('common:paymentMethod.BANK_TRANSFER') },
            ]}
          />
          {payMethod !== 'CASH' ? (
            <>
              <Input
                label={t('parties:payment.reference')}
                value={payRef}
                onChange={(e) => setPayRef(e.target.value)}
              />
              {payTarget?.kind === 'CUSTOMER' ? (
                <label className="app-checkbox">
                  <input
                    type="checkbox"
                    checked={payVerified}
                    onChange={(e) => setPayVerified(e.target.checked)}
                  />
                  <span>I have seen this payment on the shop&apos;s account</span>
                </label>
              ) : null}
            </>
          ) : null}
          <Input
            label={t('parties:payment.note')}
            value={payNote}
            onChange={(e) => setPayNote(e.target.value)}
          />
        </form>
      </Dialog>

      {/* Balance Adjustment Dialog */}
      <Dialog
        open={adjTarget !== null}
        onClose={() => setAdjTarget(null)}
        title={`Adjust Balance · ${adjTarget?.name ?? ''}`}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setAdjTarget(null)}>
              {t('common:actions.cancel')}
            </Button>
            <Button type="submit" form="party-adj-form" variant="primary" loading={saving}>
              {t('common:actions.save')}
            </Button>
          </>
        }
      >
        <form
          id="party-adj-form"
          className="app-stack-md"
          onSubmit={(e) => void handleAdjustBalance(e)}
        >
          <Select
            label="Entry type"
            value={adjType}
            onChange={(e) => setAdjType(e.target.value as 'OPENING' | 'ADJUSTMENT')}
            options={[
              { value: 'OPENING', label: t('parties:customers.openingBalance') },
              { value: 'ADJUSTMENT', label: t('parties:customers.adjustBalance') },
            ]}
          />
          <Input
            label="Signed amount (positive increases balance, negative reduces)"
            inputMode="decimal"
            value={adjAmountStr}
            onChange={(e) => setAdjAmountStr(normalizeBurmeseDigits(e.target.value))}
            required
          />
          <Input
            label="Reason"
            value={adjReason}
            onChange={(e) => setAdjReason(e.target.value)}
            required
          />
        </form>
      </Dialog>

      {/* Ledger Drawer */}
      <Drawer
        open={ledgerParty !== null}
        onClose={() => setLedgerParty(null)}
        title={`${ledgerParty?.name ?? ''} · Ledger`}
        width="md"
      >
        <div className="app-stack-sm">
          {ledgerParty && ledgerParty.entries.length === 0 ? (
            <EmptyState
              title="No ledger entries yet"
              description="Credit sales, payments, and balance adjustments appear here."
            />
          ) : (
            ledgerParty?.entries.map((entry) => (
              <div key={entry.id} className="outbox-row">
                <div>
                  <div className="pos-text-body-strong">
                    {entry.type} {entry.unconfirmed ? '(Local)' : ''}
                  </div>
                  <div className="pos-text-caption">
                    {formatDateTime(entry.occurredAt, locale, workspace?.branchTimeZone)}
                    {entry.reason ? ` · ${entry.reason}` : ''}
                  </div>
                </div>
                <MoneyText
                  amount={entry.amount}
                  showSign
                  locale={locale}
                  currencyCode={workspace?.currencyCode}
                  burmeseDigits={burmeseDigits}
                  className="pos-text-body-strong"
                />
              </div>
            ))
          )}
        </div>
      </Drawer>
    </div>
  );
}
