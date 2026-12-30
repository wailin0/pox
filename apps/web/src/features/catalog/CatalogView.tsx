import { hasPermission } from '@pos/domain';
import { formatQuantity } from '@pos/i18n';
import {
  Alert,
  Badge,
  Button,
  Card,
  Dialog,
  EmptyState,
  Input,
  MoneyText,
  Select,
  Table,
  normalizeBurmeseDigits,
} from '@pos/ui';
import { Edit, Plus, Search, Tag } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import {
  useCatalog,
  useCategories,
  useLocalReferenceLists,
  usePosActions,
  useT,
} from '../../hooks/usePosApp';
import { usePosStore } from '../../hooks/usePosStore';
import type { CatalogItemView } from '../../types/pos';

export function CatalogView() {
  const t = useT();
  const locale = usePosStore((s) => s.locale);
  const burmeseDigits = usePosStore((s) => s.burmeseDigits);
  const workspace = usePosStore((s) => s.workspace);
  const member = usePosStore((s) => s.member);
  const freshness = usePosStore((s) => s.freshness);
  const pushToast = usePosStore((s) => s.pushToast);

  const [query, setQuery] = useState('');
  const [catFilter, setCatFilter] = useState<string>('ALL');
  const { data: items, loading } = useCatalog(query, catFilter);
  const { data: categories } = useCategories();
  const { data: refs } = useLocalReferenceLists();
  const actions = usePosActions();

  // Category modal
  const [catOpen, setCatOpen] = useState(false);
  const [catName, setCatName] = useState('');
  const [catNameAlt, setCatNameAlt] = useState('');

  // Product create modal
  const [prodOpen, setProdOpen] = useState(false);
  const [prodName, setProdName] = useState('');
  const [prodNameAlt, setProdNameAlt] = useState('');
  const [prodCatId, setProdCatId] = useState('');
  const [prodSku, setProdSku] = useState('');
  const [prodBarcode, setProdBarcode] = useState('');
  const [prodUnitId, setProdUnitId] = useState('');
  const [prodRetail, setProdRetail] = useState('');
  const [prodWholesale, setProdWholesale] = useState('');
  const [prodCost, setProdCost] = useState('');
  const [prodLowStock, setProdLowStock] = useState('5');

  // Price edit modal
  const [priceTarget, setPriceTarget] = useState<CatalogItemView | null>(null);
  const [newRetailPrice, setNewRetailPrice] = useState('');
  const [newWholesalePrice, setNewWholesalePrice] = useState('');

  // Edit product modal
  const [editTarget, setEditTarget] = useState<CatalogItemView | null>(null);
  const [editName, setEditName] = useState('');
  const [editNameAlt, setEditNameAlt] = useState('');

  const [saving, setSaving] = useState(false);

  const canManage = hasPermission(member?.permissions ?? [], 'product.manage');
  const canUpdatePrice = hasPermission(member?.permissions ?? [], 'product.price.update');
  const priceRestricted = freshness ? !freshness.privilegedActionsAllowed : false;

  const handleCreateCategory = async (e: FormEvent) => {
    e.preventDefault();
    if (!member || !catName.trim()) return;
    setSaving(true);
    try {
      await actions.createCategory({
        name: catName.trim(),
        ...(catNameAlt.trim() ? { nameAlt: catNameAlt.trim() } : {}),
        actorMemberId: member.memberId,
      });
      setCatName('');
      setCatNameAlt('');
      setCatOpen(false);
      pushToast('Category saved locally', 'success');
    } finally {
      setSaving(false);
    }
  };

  const handleCreateProduct = async (e: FormEvent) => {
    e.preventDefault();
    if (!member || !prodName.trim()) return;
    const baseUnitId = prodUnitId || refs.units[0]?.id;
    if (!baseUnitId) {
      pushToast('No units available. Sync or create a unit first.', 'danger');
      return;
    }
    const retail = Math.max(0, Math.trunc(Number(normalizeBurmeseDigits(prodRetail)) || 0));
    const wholesale = prodWholesale.trim()
      ? Math.max(0, Math.trunc(Number(normalizeBurmeseDigits(prodWholesale)) || 0))
      : null;
    const cost = prodCost.trim()
      ? Math.max(0, Math.trunc(Number(normalizeBurmeseDigits(prodCost)) || 0))
      : null;
    const lowStockMilli = prodLowStock.trim()
      ? Math.max(0, Math.round((Number(normalizeBurmeseDigits(prodLowStock)) || 0) * 1000))
      : null;

    setSaving(true);
    try {
      await actions.createProduct({
        name: prodName.trim(),
        ...(prodNameAlt.trim() ? { nameAlt: prodNameAlt.trim() } : {}),
        ...(prodCatId ? { categoryId: prodCatId } : {}),
        ...(prodSku.trim() ? { sku: prodSku.trim() } : {}),
        ...(prodBarcode.trim() ? { barcode: prodBarcode.trim() } : {}),
        baseUnitId,
        retailPrice: retail,
        wholesalePrice: wholesale,
        standardCost: cost,
        lowStockThresholdMilli: lowStockMilli,
        trackStock: true,
        actorMemberId: member.memberId,
      });
      setProdOpen(false);
      setProdName('');
      setProdNameAlt('');
      setProdSku('');
      setProdBarcode('');
      setProdRetail('');
      setProdWholesale('');
      setProdCost('');
      pushToast('Product created offline and queued to sync', 'success');
    } finally {
      setSaving(false);
    }
  };

  const handleSavePrice = async (e: FormEvent) => {
    e.preventDefault();
    if (!member || !priceTarget) return;
    setSaving(true);
    try {
      const retail = Math.max(0, Math.trunc(Number(normalizeBurmeseDigits(newRetailPrice)) || 0));
      await actions.setPrice({
        variantId: priceTarget.variantId,
        productUnitId: priceTarget.productUnitId,
        priceType: 'RETAIL',
        branchId: null,
        amount: retail,
        actorMemberId: member.memberId,
      });
      if (newWholesalePrice.trim()) {
        const wholesale = Math.max(
          0,
          Math.trunc(Number(normalizeBurmeseDigits(newWholesalePrice)) || 0),
        );
        await actions.setPrice({
          variantId: priceTarget.variantId,
          productUnitId: priceTarget.productUnitId,
          priceType: 'WHOLESALE',
          branchId: null,
          amount: wholesale,
          actorMemberId: member.memberId,
        });
      }
      setPriceTarget(null);
      pushToast('Price updated locally', 'success');
    } finally {
      setSaving(false);
    }
  };

  const handleUpdateProduct = async (e: FormEvent) => {
    e.preventDefault();
    if (!member || !editTarget) return;
    setSaving(true);
    try {
      await actions.updateProduct({
        productId: editTarget.productId,
        name: editName.trim(),
        nameAlt: editNameAlt.trim() || null,
        actorMemberId: member.memberId,
      });
      setEditTarget(null);
      pushToast('Product updated locally', 'success');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="page-container app-stack-md">
      <div className="page-header">
        <div>
          <h1 className="pos-text-heading">{t('products:screen.title')}</h1>
          <p className="pos-text-caption">{t('products:screen.subtitle')}</p>
        </div>
        {canManage ? (
          <div className="app-row-gap">
            <Button variant="secondary" onClick={() => setCatOpen(true)}>
              {t('products:categories.newCategory')}
            </Button>
            <Button
              variant="primary"
              leftIcon={<Plus size={16} />}
              onClick={() => setProdOpen(true)}
            >
              {t('products:screen.newProduct')}
            </Button>
          </div>
        ) : null}
      </div>

      <div className="app-row-gap">
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('products:screen.searchPlaceholder')}
          leadingAddon={<Search size={18} />}
          containerClassName="app-flex-1"
        />
        <Select
          value={catFilter}
          onChange={(e) => setCatFilter(e.target.value)}
          options={[
            { value: 'ALL', label: t('products:screen.allCategories') },
            ...categories.map((c) => ({ value: c.id, label: c.name })),
          ]}
        />
      </div>

      <Card padding="none">
        <Table
          loading={loading}
          rows={items}
          getRowKey={(r) => r.variantId}
          emptyState={
            <EmptyState
              title={t('products:screen.empty')}
              description="Add your first product offline — it will sync automatically when connected."
              action={
                canManage ? (
                  <Button variant="primary" onClick={() => setProdOpen(true)}>
                    {t('products:screen.newProduct')}
                  </Button>
                ) : undefined
              }
            />
          }
          columns={[
            {
              key: 'name',
              header: t('products:fields.name'),
              render: (row) => (
                <div>
                  <div className="pos-text-body-strong">{row.productName}</div>
                  {row.productNameAlt ? (
                    <div className="pos-text-caption">{row.productNameAlt}</div>
                  ) : null}
                  <div className="pos-text-caption">
                    {row.sku ?? 'No SKU'} · {row.barcodes.join(', ') || 'No barcode'}
                  </div>
                </div>
              ),
            },
            {
              key: 'category',
              header: t('products:fields.category'),
              render: (row) => row.categoryName ?? '—',
            },
            {
              key: 'retail',
              header: t('products:pricing.retailPrice'),
              numeric: true,
              render: (row) =>
                row.retailPrice !== null ? (
                  <MoneyText
                    amount={row.retailPrice}
                    locale={locale}
                    currencyCode={workspace?.currencyCode}
                    burmeseDigits={burmeseDigits}
                  />
                ) : (
                  <Badge variant="warning">No price</Badge>
                ),
            },
            {
              key: 'wholesale',
              header: t('products:pricing.wholesalePrice'),
              numeric: true,
              render: (row) =>
                row.wholesalePrice !== null ? (
                  <MoneyText
                    amount={row.wholesalePrice}
                    locale={locale}
                    currencyCode={workspace?.currencyCode}
                    burmeseDigits={burmeseDigits}
                  />
                ) : (
                  '—'
                ),
            },
            {
              key: 'stock',
              header: t('inventory:levels.onHand'),
              numeric: true,
              render: (row) => (
                <Badge
                  variant={
                    row.displayedStockMilli <= 0
                      ? 'danger'
                      : row.lowStockThresholdMilli !== null &&
                          row.displayedStockMilli <= row.lowStockThresholdMilli
                        ? 'warning'
                        : 'neutral'
                  }
                >
                  {formatQuantity(row.displayedStockMilli, locale)} {row.unitName}
                </Badge>
              ),
            },
            {
              key: 'actions',
              header: t('common:table.actions'),
              align: 'right',
              render: (row) => (
                <div className="app-row-gap app-justify-end">
                  {canUpdatePrice ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={priceRestricted}
                      leftIcon={<Tag size={14} />}
                      onClick={() => {
                        setPriceTarget(row);
                        setNewRetailPrice(row.retailPrice !== null ? String(row.retailPrice) : '');
                        setNewWholesalePrice(
                          row.wholesalePrice !== null ? String(row.wholesalePrice) : '',
                        );
                      }}
                    >
                      Price
                    </Button>
                  ) : null}
                  {canManage ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      leftIcon={<Edit size={14} />}
                      onClick={() => {
                        setEditTarget(row);
                        setEditName(row.productName);
                        setEditNameAlt(row.productNameAlt ?? '');
                      }}
                    >
                      {t('common:actions.edit')}
                    </Button>
                  ) : null}
                </div>
              ),
            },
          ]}
        />
      </Card>

      {/* New Category Dialog */}
      <Dialog
        open={catOpen}
        onClose={() => setCatOpen(false)}
        title={t('products:categories.newCategory')}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setCatOpen(false)}>
              {t('common:actions.cancel')}
            </Button>
            <Button type="submit" form="cat-form" variant="primary" loading={saving}>
              {t('common:actions.save')}
            </Button>
          </>
        }
      >
        <form id="cat-form" className="app-stack-md" onSubmit={(e) => void handleCreateCategory(e)}>
          <Input
            label={t('products:categories.name')}
            value={catName}
            onChange={(e) => setCatName(e.target.value)}
            required
          />
          <Input
            label={t('products:categories.nameAlt')}
            value={catNameAlt}
            onChange={(e) => setCatNameAlt(e.target.value)}
          />
        </form>
      </Dialog>

      {/* New Product Dialog */}
      <Dialog
        open={prodOpen}
        onClose={() => setProdOpen(false)}
        title={t('products:screen.newProduct')}
        size="lg"
        footer={
          <>
            <Button variant="secondary" onClick={() => setProdOpen(false)}>
              {t('common:actions.cancel')}
            </Button>
            <Button type="submit" form="prod-form" variant="primary" loading={saving}>
              {t('common:actions.save')}
            </Button>
          </>
        }
      >
        <form id="prod-form" className="app-stack-md" onSubmit={(e) => void handleCreateProduct(e)}>
          <div className="app-grid-2">
            <Input
              label={t('products:fields.name')}
              value={prodName}
              onChange={(e) => setProdName(e.target.value)}
              required
            />
            <Input
              label={t('products:fields.nameAlt')}
              value={prodNameAlt}
              onChange={(e) => setProdNameAlt(e.target.value)}
            />
            <Select
              label={t('products:fields.category')}
              value={prodCatId}
              onChange={(e) => setProdCatId(e.target.value)}
              placeholder="No category"
              options={categories.map((c) => ({ value: c.id, label: c.name }))}
            />
            <Select
              label={t('products:fields.unit')}
              value={prodUnitId || refs.units[0]?.id || ''}
              onChange={(e) => setProdUnitId(e.target.value)}
              options={refs.units.map((u) => ({ value: u.id, label: `${u.name} (${u.symbol})` }))}
            />
            <Input
              label={t('products:fields.sku')}
              value={prodSku}
              onChange={(e) => setProdSku(e.target.value)}
            />
            <Input
              label={t('products:fields.barcode')}
              value={prodBarcode}
              onChange={(e) => setProdBarcode(e.target.value)}
            />
            <Input
              label={t('products:pricing.retailPrice')}
              inputMode="decimal"
              value={prodRetail}
              onChange={(e) => setProdRetail(normalizeBurmeseDigits(e.target.value))}
              required
            />
            <Input
              label={t('products:pricing.wholesalePrice')}
              inputMode="decimal"
              value={prodWholesale}
              onChange={(e) => setProdWholesale(normalizeBurmeseDigits(e.target.value))}
            />
            <Input
              label={t('products:pricing.costPrice')}
              inputMode="decimal"
              value={prodCost}
              onChange={(e) => setProdCost(normalizeBurmeseDigits(e.target.value))}
            />
            <Input
              label={t('inventory:levels.reorderPoint')}
              inputMode="decimal"
              value={prodLowStock}
              onChange={(e) => setProdLowStock(normalizeBurmeseDigits(e.target.value))}
            />
          </div>
        </form>
      </Dialog>

      {/* Price Modal */}
      <Dialog
        open={priceTarget !== null}
        onClose={() => setPriceTarget(null)}
        title={`Set Price · ${priceTarget?.productName ?? ''}`}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setPriceTarget(null)}>
              {t('common:actions.cancel')}
            </Button>
            <Button type="submit" form="price-form" variant="primary" loading={saving}>
              {t('common:actions.save')}
            </Button>
          </>
        }
      >
        <form id="price-form" className="app-stack-md" onSubmit={(e) => void handleSavePrice(e)}>
          {priceRestricted ? (
            <Alert variant="warning">Sync required after 30 days offline to edit prices.</Alert>
          ) : null}
          <Input
            label={t('products:pricing.retailPrice')}
            inputMode="decimal"
            value={newRetailPrice}
            onChange={(e) => setNewRetailPrice(normalizeBurmeseDigits(e.target.value))}
            required
          />
          <Input
            label={t('products:pricing.wholesalePrice')}
            inputMode="decimal"
            value={newWholesalePrice}
            onChange={(e) => setNewWholesalePrice(normalizeBurmeseDigits(e.target.value))}
          />
        </form>
      </Dialog>

      {/* Edit Product Modal */}
      <Dialog
        open={editTarget !== null}
        onClose={() => setEditTarget(null)}
        title={t('products:screen.editProduct')}
        size="sm"
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditTarget(null)}>
              {t('common:actions.cancel')}
            </Button>
            <Button type="submit" form="edit-prod-form" variant="primary" loading={saving}>
              {t('common:actions.save')}
            </Button>
          </>
        }
      >
        <form
          id="edit-prod-form"
          className="app-stack-md"
          onSubmit={(e) => void handleUpdateProduct(e)}
        >
          <Input
            label={t('products:fields.name')}
            value={editName}
            onChange={(e) => setEditName(e.target.value)}
            required
          />
          <Input
            label={t('products:fields.nameAlt')}
            value={editNameAlt}
            onChange={(e) => setEditNameAlt(e.target.value)}
          />
        </form>
      </Dialog>
    </div>
  );
}
