# Design System

Tokens are CSS variables consumed through the Tailwind theme. Components come from shadcn/ui on Radix, restyled with these tokens, in `packages/ui`. No raw hex values in feature code.

## 1. Colour

| Token | Value | Use | Contrast |
|---|---|---|---|
| `--bg` | `#F3F5F5` | app background | |
| `--surface` | `#FFFFFF` | panels, inputs | |
| `--text` | `#14201F` | body | 16.7:1 on surface |
| `--text-muted` | `#52605F` | secondary | 6.6:1 |
| `--border` | `#D5DCDB` | dividers (decorative) | |
| `--border-strong` | `#768483` | input and control borders | 3.9:1 on surface |
| `--primary` / `--on-primary` | `#0B5D57` / `#FFFFFF` | main actions, selection, focus ring | 7.7:1 |
| `--pay` / `--on-pay` | `#F2B705` / `#14201F` | **Pay** and **Complete sale** only | 9.2:1 |
| `--danger` | `#B3261E` | destructive, errors | 6.5:1 |
| `--success` | `#1E7A3C` | synced, paid | 5.4:1 |
| `--warning-fg` / `--warning-bg` | `#7A4E00` / `#FFF3D1` | low stock, unverified, attention | 6.5:1 |
| `--info` | `#1D5FA8` | information | 6.5:1 |

Dark mode is not in the MVP. Using semantic tokens keeps it possible.

## 2. Typography

`font-family: "Noto Sans", "Noto Sans Myanmar", system-ui, sans-serif`. Both are self-hosted and precached. One family keeps Latin and Burmese consistent. Use `font-variant-numeric: tabular-nums` for amounts.

| Token | Size / line height (Latin) | Weight | Use |
|---|---|---|---|
| `caption` | 13 / 18 | 400 | meta; never for amounts |
| `body` | 15 / 22 | 400 | default |
| `body-strong` | 15 / 22 | 600 | names, labels |
| `title` | 18 / 26 | 600 | section titles |
| `heading` | 22 / 30 | 700 | page titles |
| `total` | 32 / 40 | 700 | cart total |
| `change` | 48 / 56 | 700 | change due |

For Burmese (`:lang(my)`): line height 1.75, minimum 14 px, no letter spacing, no all caps, no fixed-height text boxes. Weights 400 and 700 only if 600 renders poorly on target devices.

## 3. Space, shape, depth

- Spacing: 4, 8, 12, 16, 24, 32, 48.
- Radius: controls 6 px; dialogs and drawers 12 px; badges full; table rows 0.
- Borders: 1 px. Focus: 2 px `--primary` ring with 2 px offset.
- Shadows only for floating layers: `--shadow-pop: 0 4px 12px rgb(20 32 31 / .14)`; dialogs `0 16px 40px rgb(20 32 31 / .22)`.
- Cart panel motif: dashed separators like a receipt, only in cart and receipt.
- Motion: 120–180 ms for drawers and dialogs; none on the product grid.

## 4. Components

| Component | Variants and rules |
|---|---|
| Button | `primary`, `pay`, `secondary`, `ghost`, `danger`. Heights 36 (dense desktop), 44 (default), 56 (POS). Verb labels. One primary per view. Loading keeps width. |
| Input | 44 px; label above; error text below with icon; `inputmode="decimal"` for amounts; accepts Burmese digits |
| Money input, keypad | 56 px keys, `00`, backspace, quick amounts |
| Select, combobox | Radix; searchable above 8 options; bottom sheet on phones |
| Dialog | confirmation and short forms; focus trapped; full screen on phones |
| Drawer | cart on tablet portrait, filters, detail |
| Table | 44 px rows, sticky header, right-aligned numbers; becomes a list on phones |
| Badge | `neutral`, `success`, `warning`, `danger`, always with text |
| Toast | non-critical confirmations, 4 s; never the only report of a failure |
| Alert, banner | persistent: storage, backup, subscription, conflicts |
| Card | product tile and dashboard figures only |
| Navigation | rail (desktop), bottom bar (phone) |
| Tabs | categories and report views; scrollable |
| Loading | skeletons; spinner only inside buttons and for bootstrap progress (with step and percent) |
| Empty state | one sentence and one action |
| Sync indicator, money text | shared components, so wording and formatting are identical everywhere |

Each component has stories or tests for default, focus, disabled, error, Burmese text and long text.
