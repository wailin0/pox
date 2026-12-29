# Internationalization

i18next with `react-i18next`. Languages: `en`, `my`. Catalogs are bundled, never fetched at runtime.

## 1. Structure and keys

```
packages/i18n/locales/{en,my}/{common,pos,products,inventory,parties,finance,reports,sync,settings,errors}.json
```

Keys are `namespace:screen.element`, `camelCase`, describing meaning rather than English words: `pos:payment.completeSale`. Use interpolation (`{{count}}`, `{{amount}}`) and i18next plurals. Never build sentences by joining strings. Server error `code`s map to `errors:CODE`.

## 2. Switching and fallback

Order: member preference → device preference → organization default → `my`. Switching is immediate and offline. Receipts have their own language setting.

Missing key: fall back to `en`, log once in development, never show a raw key in production. CI fails when `en` and `my` key sets differ or when a hardcoded UI string is detected by lint. Burmese strings need review by a native speaker with retail experience; machine translation is not released unreviewed.

## 3. Burmese text

- **Store Unicode only.** Much legacy data and some keyboards use Zawgyi. Detect Zawgyi on input and import (for example with Google's `myanmar-tools`), convert, and let the user confirm when detection is uncertain.
- Normalize to NFC. Build `nameNormalized` for search.
- Burmese does not separate words with spaces: search by substring, not by word tokens.
- Sort with `Intl.Collator('my')` and check results on target devices.
- Allow about 40% more height and width; never truncate inside a syllable (use `Intl.Segmenter` or wrap).
- Bundle the font; do not depend on the device.

## 4. Numbers, money, dates

All formatting goes through `packages/i18n` helpers.

| Item | Rule |
|---|---|
| Grouping | `12,500`, formatted with `Intl.NumberFormat('en-US')` for predictable output across devices |
| MMK | `12,500 Ks` (en), `12,500 ကျပ်` (my); no decimals; negative `-500 Ks` |
| Digits | ASCII by default; optional Burmese digits for display. Input accepts both. Storage, SKU and barcode are ASCII. |
| Date | `29 Dec 2026`; `my` uses Burmese month names from the catalog; Gregorian calendar |
| Time zone | Branch `timeZone` (default `Asia/Yangon`, UTC+06:30), never the device setting |
| Other currencies | Code and exponent come from the organization; formatter takes both |
| Phone | Accept `09…` and `+959…`; store E.164 |

## 5. Data versus interface

User-entered content is not translated. Products, categories and expense categories have `name` and optional `nameAlt`; the UI shows the one matching the language when present, and search covers both.

## 6. Required message keys

Every API error code, conflict type, quarantine status, verification status and sync state has an `en` and `my` string. CI checks the list against the shared enums, so a new code cannot ship untranslated.
