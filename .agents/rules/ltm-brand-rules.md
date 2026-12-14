---
description: Mandatory LTM brand, palette, typography, icon, contrast, and layout guardrails enforced across every session in the Info Cloud workspace.
trigger: always_on
---

# Mandatory LTM Brand & Engineering Guardrails

Always read `INFOCLOUD_SPEC.md` before planning or editing any file. Enforce these non-negotiable visual and engineering rules on every change:

## 1. Approved Color Tokens Only (Zero Off-Brand Hex)
- Define the 9 approved LTM hex values ONLY as CSS custom properties in `src/app/globals.css`, and disable default Tailwind color palettes in `@theme` so off-brand colors cannot be used.
- Never hard-code hex values inside React/TypeScript components.
- **Core Palette:**
  - Coral: `#FF5E4F`
  - Charcoal: `#1A1A1A`
  - Grey: `#C1C1C1`
  - White: `#FFFFFF`
- **Secondary Palette (Charts & Data Visualization ONLY, max 20% of any screen):**
  - Aqua: `#559BB5`
  - Purple: `#482475`
  - Lemon: `#F8FFC8`
  - Forest Green: `#35754D`
- **Restricted Palette:**
  - L&T Blue: `#004B88` — use EXCLUSIVELY for the text `"A Larsen & Toubro Group Company"`.

## 2. Contrast & Metric Discipline
- On Coral (`#FF5E4F`) buttons, always use Charcoal (`#1A1A1A`) text for WCAG AA contrast.
- Never use Grey (`#C1C1C1`) for body text on white backgrounds.
- Never use Coral (`#FF5E4F`) for KPI numbers, chart values, percentages, or small body text.
- Render all metrics, KPIs, latency figures, trust scores, and costs in Charcoal (or White on dark surfaces) with `font-variant-numeric: tabular-nums`.

## 3. Typography & Prose Uniformity
- Use `Klarheit Grotesk, Arial, sans-serif` ONLY across the entire application.
- Never mix font weights or text colors on individual words inside a sentence — apply weight or color changes to whole lines or whole blocks only.

## 4. Icons & Dividers
- Use Google Material Symbols Sharp outline icons ONLY (`FILL 0, wght 400, GRAD 0`) via `<BrandIcon />`.
- Never install or use `lucide-react`, `@heroicons/react`, or emojis anywhere in code, navigation, badges, headers, or tables.
- Never place background shapes behind icons that appear next to dates, timestamps, or locations.
- Dividers must be short thin accent lines only — never render full-width horizontal rules (`<hr>` or full-width horizontal divider borders).

## 5. Brand Assets & Copy Placement
- Centralize all product naming, tagline, and endorsement strings in `src/config/brand.ts`; never hardcode `"Info Cloud"` inside UI components.
- Never alter, redraw, or recolor the LTM logo. Use `<LtmLogo />` with clean placeholders until official SVG assets are placed in `/public/brand/`.
- The brand line `"It's time to Outcreate"` may appear ONLY in the welcome hero and the global footer.

## 6. Enterprise Anti-Slop Layout Rules
- Target architectural clarity and high information density without visual gimmicks (no purple/violet/pink gradients, neon glows, glassmorphism, sparkle icons, or ChatGPT-style chat bubbles).
- Use `rounded-md` (6px) for inputs, buttons, and badges, and `rounded-lg` (8px) for cards and panels.
- Never use placeholder copy (`Lorem ipsum`, `Test Product 1`, `John Doe`); use the realistic Meridian Financial & Retail Group domain model from Section 7 of `INFOCLOUD_SPEC.md`.
