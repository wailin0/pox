# Responsive Design

## 1. Breakpoints

| Name | Width | Tailwind | Typical |
|---|---|---|---|
| Phone | < 640 px | default | handheld |
| Tablet portrait | 640–1023 | `sm` | counter tablet |
| Laptop / tablet landscape | 1024–1439 | `lg` | main target |
| Desktop | ≥ 1440 | `2xl` = 1440 | monitor |

Set the `2xl` screen to 1440 in the theme. Use `dvh` for full height, safe-area insets, and support 320 px width and 200% zoom. Reference checks: 360×800, 800×1280, 1280×800, 1920×1080.

## 2. POS layouts

| Width | Product area | Cart | Payment |
|---|---|---|---|
| Phone | full screen, 2-column tiles or list | sticky summary bar "3 items, 4,500 Ks" opens full screen | full screen steps |
| Tablet portrait | 3 columns | bottom drawer, half height, draggable | dialog |
| Laptop | 4 columns | fixed right, 360 px | right panel replaces cart |
| Desktop | 5–6 columns | fixed right, 420 px | right panel |

```
Phone POS
┌──────────────────────┐
│ [Search…]      [Scan]│
│ All Drinks Snacks ▸  │
│ ┌────────┐┌────────┐ │
│ └────────┘└────────┘ │
│ 3 items     4,500 Ks │ → cart
│ POS  Sales  Items  ⋯ │
└──────────────────────┘
```

- On the phone cart screen, the bottom bar is replaced by the Pay button, so there is one primary action.
- The on-screen keyboard must not cover the payment amount or the confirm button.
- Camera barcode scanning (where supported, via a bundled decoder) is an alternative to a hardware scanner.

## 3. Tables become lists

Each table defines a phone list item: a primary line, a secondary line, a right-aligned amount and a badge. Example, sales: `YGN1-D02-261229-0042` / `10:42, Su, Cash` / `4,500` / `Waiting to send`. Tapping opens a detail screen. Filters move into a bottom sheet. Bulk actions are desktop only. Reports show the summary first, with the full table in its own horizontally scrolling container.

## 4. Input differences

Do not rely on hover. Swipe to remove a cart line always has a visible button alternative. Targets are at least 48 px on POS and 44 px elsewhere. Keyboard shortcuts appear only when a keyboard is detected.

## 5. Orientation and interruption

Rotation and resize keep the cart, payment entries and scroll position; drafts are persisted in `carts`, so an incoming call or app switch on a phone loses nothing.
