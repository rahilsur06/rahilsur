---
description: Always-on project rule referencing INFOCLOUD_SPEC.md as the authoritative technical and product specification for Info Cloud in every Antigravity session.
---

# Info Cloud Session Rules

Every Antigravity session working in this project **MUST** reference and strictly enforce `INFOCLOUD_SPEC.md` at the project root before planning, designing, or writing code.

- Centralize all product branding in `/src/config/brand.ts` (never hardcode "Info Cloud" in UI components).
- Strictly follow Section 2 (Anti-Slop Rules & layout density), Section 3 (Technical Stack), Section 4 (Control Plane Domain Model), Section 5 (7 Screens & App Shell), Section 6 (4 Interactive Guardrails), Section 7 (Meridian Financial & Retail Group seed data), and `# Mandatory LTM Brand & Engineering Guardrails (Always Enforce)` (which overrides Section 2 colors, fonts, dividers, and `lucide-react` icons).
- If the included specification below is ever truncated (over Antigravity's 24 KB rule limit) or not expanded in context, read `INFOCLOUD_SPEC.md` in full before proceeding.

@[INFOCLOUD_SPEC.md](INFOCLOUD_SPEC.md)
