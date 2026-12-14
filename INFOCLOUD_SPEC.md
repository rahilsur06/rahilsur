# Technical & Product Specification: Info Cloud (Working Name)
**Subtitle:** Governed DIY Information Utility — Multi-Cloud Control Plane

---

## 1. Product Overview & Architectural Thesis

Info Cloud is an enterprise SaaS control plane that turns fragmented multi-cloud data into **trusted, contract-backed, metered information products**. It sits *above* existing client data platforms (Google Cloud BigQuery, Snowflake, Databricks, AWS Redshift/S3, Microsoft Azure/Fabric). Data stays in place; Info Cloud orchestrates context, engineering agents, risk-tiered human approval, and consumption metering.

### Core Architectural Principle
**Users serve themselves. Agents build. Engineers approve.**

Every user action automatically triggers an embedded guardrail without requiring tickets or manual governance checks:
1. **Ask in plain language** -> Answers resolve strictly from Certified Products (or trigger a governed build).
2. **Compose a metric/view** -> Shared Context Graph definitions apply; duplicate products are automatically flagged before creation.
3. **Request a new information product** -> Platform-specific agents design, build, and test it via Cloud Adapters; approval routes automatically by Risk Tier (Tier 1, Tier 2, Tier 3).
4. **Publish & share** -> Mandatory named Owner, Data Contract (SLA, freshness, schema, lineage), and Certification state.
5. **Subscribe & consume** -> Access policy evaluated per request; usage metered per query/product.

### Brand Configurability
Because "Info Cloud" is a working title pending legal clearance, centralize all product naming, tagline, and domain prefixes in `/src/config/brand.ts`. Never hardcode the brand name inside UI components.

---

## 2. Visual Design System & Anti-Slop Rules (STRICT)

Target aesthetic: **Linear + Stripe Dashboard + Palantir Foundry**. High information density, architectural clarity, executive polish, zero visual gimmicks.

### Color Palette (Light-Mode Primary)
- **App Canvas:** `#F8FAFC` (Slate 50)
- **Surface / Cards / Drawers:** `#FFFFFF` with `1px solid #E2E8F0` border (no heavy drop shadows; use `shadow-xs` max)
- **Sidebar Surface:** `#F1F5F9` (Slate 100) with `1px solid #E2E8F0` right border
- **Primary Ink:** `#0F172A` (Slate 900)
- **Secondary Ink:** `#475569` (Slate 600)
- **Muted / Meta Ink:** `#64748B` (Slate 500)
- **Primary Brand Accent:** `#1D4ED8` (Cobalt 700), Hover `#1E40AF`, Subtle Tint `#EFF6FF`
- **Semantic Status Colors (Muted Enterprise Pills, 1px border):**
  - Certified / Healthy / Approved: Text `#065F46`, Bg `#ECFDF5`, Border `#A7F3D0`
  - Pending / Risk Tier 2 / Warning: Text `#92400E`, Bg `#FFFBEB`, Border `#FDE68A`
  - Regulatory / PII / Risk Tier 3 / Blocked: Text `#991B1B`, Bg `#FEF2F2`, Border `#FECACA`
  - Agent Active / In-Build: Text `#1E40AF`, Bg `#EFF6FF`, Border `#BFDBFE`

### Typography
- **UI Font:** `Inter` or `Geist Sans` — tight tracking (`-0.015em`) on headings.
- **Technical / Data Font:** `JetBrains Mono` or `Geist Mono` — mandatory for Product IDs (`prd_fin_004`), SQL/dbt diffs, YAML contracts, SLA timestamps, cloud URIs, and policy rules.
- **Numeric Discipline:** Apply `font-variant-numeric: tabular-nums` to all tables, KPIs, latency figures, trust scores, and metered costs.

### Explicit "Anti-AI-Slop" Prohibitions
- **DO NOT** use purple/violet/pink gradients, neon glows, glassmorphism (`backdrop-blur` cards over gradients), or animated sparkle icons.
- **DO NOT** render the "Ask" screen as a bubble-based ChatGPT clone. Render it as a structured **Query & Resolution Workbench**.
- **DO NOT** use emojis anywhere in navigation, badges, headers, or tables. Use `lucide-react` icons strictly (`strokeWidth={1.5}`, sizes `14px`–`18px`).
- **DO NOT** use placeholder text ("Lorem ipsum", "Test Product 1", "John Doe"). Use the realistic enterprise dataset defined in Section 7.
- **DO NOT** over-round corners. Use `rounded-md` (6px) for inputs/buttons/badges and `rounded-lg` (8px) for cards/panels.

---

## 3. Recommended Technical Stack

- **Framework:** Next.js 15+ (App Router), React 19, TypeScript (`strict: true`).
- **Styling & Primitives:** Tailwind CSS + Radix UI / shadcn/ui (heavily customized to Section 2 tokens).
- **Interactive Graphs:** `@xyflow/react` (React Flow) for the **Context Graph** and **Cross-Cloud Lineage Visualizer** with dagre auto-layout.
- **Charts & Telemetry:** `recharts` (minimalist styling: subtle gridlines `#F1F5F9`, sharp tooltips, no 3D or rainbow pies).
- **Code / Contract Viewer:** `@monaco-editor/react` or `shiki` (read-only syntax highlighting for YAML Product Contracts and SQL/dbt agent diffs).
- **Persistence & API:** SQLite with Prisma ORM (or Drizzle ORM) for zero-setup local state persistence across restarts, backed by Next.js Route Handlers (`/api/*`) and Zod schema validation.
- **State & Fetching:** TanStack Query (`@tanstack/react-query`) for optimistic updates (e.g., Engineer approves a Risk Tier 2 product -> Marketplace and KPIs update immediately).

---

## 4. Control Plane Domain Model (Database Schema)

Implement the following core entities in Prisma/Drizzle:

1. **`UserPersona`**
   - `id`, `name`, `email`, `role` (`BUSINESS_USER` | `ANALYST` | `DATA_SCIENTIST` | `DATA_ENGINEER` | `AI_AGENT`), `department`, `clearanceLevel` (`PUBLIC` | `INTERNAL` | `CONFIDENTIAL` | `RESTRICTED_PII`).
2. **`CloudAdapter`**
   - `id`, `provider` (`GCP_BIGQUERY` | `SNOWFLAKE` | `DATABRICKS` | `AWS_REDSHIFT` | `AZURE_FABRIC`), `displayName`, `region`, `nativeAgentName` (e.g., `BigQuery Data Agent`, `Snowflake CoWork Adapter`, `Databricks Genie Adapter`), `status` (`CONNECTED` | `DEGRADED` | `POLICY_SYNCING`), `policyFederationMode` (`ENFORCED` | `TRANSLATED` | `MANUAL_REVIEW`), `activeProductsCount`, `avgLatencyMs`, `lastSyncedAt`.
3. **`ContextNode`** (The Portable Context Layer: Meaning, Rules, Memory)
   - `id`, `type` (`MEANING` | `RULE` | `MEMORY`), `key` (e.g., `metric.active_customer`), `title`, `definition`, `domain`, `ownerName`, `version`, `conflictResolutionNote` (e.g., reconciles Marketing 30-day vs. Finance 90-day logic), `linkedCloudMappings` (JSON array mapping canonical definition to platform-specific expressions on BigQuery, Snowflake, Databricks), `updatedAt`.
4. **`DataProduct`** (Marketplace Asset)
   - `id`, `slug` (e.g., `prd_rev_active_customers_v3`), `name`, `domain` (`Finance` | `Customer` | `Supply Chain` | `Risk & Compliance` | `Marketing`), `description`, `status` (`CERTIFIED` | `PENDING_APPROVAL` | `BUILDING` | `DEPRECATED`), `riskTier` (`TIER_1_LOW` | `TIER_2_ELEVATED` | `TIER_3_REGULATORY_PII`), `ownerName`, `stewardEmail`, `sourceCloudIds` (multi-cloud array), `trustScore` (0–100), `reuseCount`, `monthlySubscribers`, `costPer1kQueriesUsd`, `freshnessSla` (e.g., `15m`), `availabilitySla` (e.g., `99.95%`), `contractYaml` (full Data Contract spec), `sampleQueryResult` (JSON realistic rows), `contextNodeIds` (linked definitions/policies), `createdAt`, `certifiedAt`.
5. **`BuildRequest`** (The "Ask -> Build Once -> Approve -> Publish" Lifecycle)
   - `id`, `requesterId`, `naturalLanguagePrompt`, `intentSummary`, `resolutionPath` (`REUSED_EXISTING` | `BUILD_NEW` | `DUPLICATE_FLAGGED`), `matchedProductId` (nullable), `targetCloudId`, `riskTier`, `status` (`PARSING_CONTEXT` | `AGENT_BUILDING` | `AWAITING_ENGINEER` | `AWAITING_DUAL_SIGNOFF` | `APPROVED_PUBLISHED` | `REJECTED`), `estimatedCostPer1kUsd`, `agentPlanSteps` (JSON array with status, timestamps, generated SQL/dbt code, automated test checks: schema, null-rate, PII-scan, duplicate-check), `engineerApproval` (nullable object), `dataOwnerApproval` (nullable object — required for Tier 3), `createdAt`.
6. **`MeteringEvent`**
   - `id`, `productId`, `consumerId`, `consumerType` (`HUMAN` | `AI_AGENT` | `BI_TOOL`), `action` (`QUERY` | `SUBSCRIBE` | `AGENT_BUILD` | `EXPORT`), `costUsd`, `latencyMs`, `policyCheckPassed` (boolean), `timestamp`.
7. **`AuditLog`**
   - Immutable append-only ledger of every query, guardrail trigger, duplicate flag, policy evaluation, and approval signature.

---

## 5. Application Architecture & Screen Specifications

### Global App Shell
- **Left Navigation Rail (240px fixed, collapsible to 64px):**
  1. **Ask & Resolve** (Governed DIY Workbench)
  2. **Information Marketplace** (Certified Product Catalog)
  3. **Context Graph** (Meaning, Rules & Memory Layer)
  4. **Agent Supervision** (Engineer Approval Queue — shows live badge count of pending items)
  5. **Cloud Adapters** (Multi-Cloud Control & Policy Federation)
  6. **Metering & Impact** (Consumption Utility & 5 Executive KPIs)
  7. **Audit Ledger** (Every Guardrail & Access Event)
- **Top Utility Bar (52px height):**
  - Global `Cmd+K` quick jump.
  - **Active Persona Switcher** (allows instant switching between Business User, Analyst, Data Scientist, Data Engineer, and AI Agent Service Account to demonstrate how guardrails adapt live).
  - Active Control Plane Health indicator (e.g., `5 Clouds Connected · Policy Sync OK`).

---

### Screen 1: Ask & Resolve (Governed DIY Workbench)
*Primary entry point for the 5-step workflow: Ask -> Understand -> Reuse or Build -> Approve -> Publish.*

- **Top Command Panel:** Clean, prominent enterprise input bar ("Ask a business question or describe an information product...") with 4 one-click realistic executive prompt chips (covering: 1 certified reuse hit, 1 duplicate warning, 1 Tier-2 new build, 1 Tier-3 PII/regulatory build).
- **Step-by-Step Resolution Trace Bar (Horizontal Stepper):**
  1. `Context Mapped` (shows exact Context Graph nodes matched, e.g., `Active Customer [v2.4]` + `Net Revenue [v3.1]` — clickable to inspect definitions).
  2. `Policy Checked` (verifies active persona's clearance across source clouds).
  3. `Marketplace Check` (shows semantic similarity scan against existing certified products).
  4. `Outcome` (branches cleanly into Path A or Path B).
- **Path A — Certified Product Match (Reuse):**
  - Displays a crisp **Governed Answer Card**: headline KPI summary + clean sortable data table (`tabular-nums`).
  - Right-hand **Product Contract Sidebar**: displays `CERTIFIED` badge, Named Owner, Source Cloud badges (e.g., `Snowflake` + `GCP BigQuery`), Freshness (`Updated 6m ago · SLA 15m`), Trust Score (`98/100`), Metered Query Cost (`$0.04`), and one-click actions: `Subscribe`, `Copy API / MCP Endpoint`, `Compose Derivative Metric`, `Inspect Full Contract`.
- **Path B — No Certified Match (Build Once):**
  - Shows a **Duplicate Guardrail Alert** if an 80%+ overlapping product exists (offers "Extend Existing Product" vs. "Justify New Product").
  - Shows an **Agent Build Blueprint Card**:
    - Recommended target execution cloud & adapter (with rationale: e.g., *"Executing on GCP BigQuery via BigQuery Data Agent — 84% of source rows reside here; zero data movement"*).
    - Auto-assigned **Risk Tier Badge** (`Tier 1: Auto-Approve + Post-Audit`, `Tier 2: Engineer Sign-Off`, `Tier 3: Dual Sign-Off [Engineer + Data Owner]` if PII/Regulatory rules trigger).
    - Preview of the **Auto-Generated Product Contract** (YAML + human-readable SLA table).
    - Button: **`Dispatch Engineering Agent`** -> Runs a realistic, step-by-step live build progression (Schema discovery -> Context binding -> SQL/dbt generation -> Automated Data Quality & PII Tests -> Route to Supervision Queue).

---

### Screen 2: Information Marketplace
- **Filter Bar:** Search, Domain, Source Cloud (`GCP`, `Snowflake`, `Databricks`, `AWS`, `Azure`), Risk Tier, Certification Status, Sort by (`Most Reused`, `Trust Score`, `Lowest Cost`, `Recently Certified`).
- **View Toggle:** Dense Enterprise Table View (default for scannability) vs. Structured Grid Cards.
- **Columns / Metadata per Product:** Product Name & Slug, Domain, Cloud Origin Pills, Status & Risk Tier, Named Owner, Reuse Count, Trust Score, SLA, Cost / 1k Queries.
- **Product Detail View (Dedicated Route `/marketplace/[slug]` with 5 Tabs):**
  1. **Overview & Live Preview:** Business summary, governed data preview table, quick-consume snippets (SQL, Python DataFrame, REST API, MCP Tool schema for AI Agents).
  2. **Product Contract:** Split view — left shows human-readable SLA/Guarantees/Terms of Use; right shows syntax-highlighted canonical YAML contract with version history and SHA-256 contract hash.
  3. **Context & Cross-Cloud Lineage:** Interactive mini-graph tracing Business Meaning -> Policy Rules -> Multi-Cloud Physical Tables -> Downstream Subscribers (dashboards & AI agents).
  4. **Guardrails & Access Policy:** Shows cross-cloud policy translation table (e.g., how `Mask EU Customer Email` compiles to BigQuery Policy Tags, Snowflake Masking Policy, and Databricks Unity Catalog Column Mask).
  5. **Metering & Subscribers:** Consumption trend chart, active human vs. AI agent subscribers, total cost saved via reuse vs. bespoke engineering.

---

### Screen 3: Context Graph (Meaning, Rules & Memory)
*Visualizes why Context is the real portable asset.*

- **Top Segmented Filter:** `All Context` | `Meaning (Definitions)` | `Rules (Policies)` | `Memory (Decisions & Fixes)`.
- **Split Workspace:**
  - **Left/Center (70%):** Interactive React Flow graph showing canonical Context Nodes connected to Multi-Cloud Physical Bindings and Certified Products. Clicking a node highlights its blast radius across all clouds.
  - **Right Inspector Drawer (30%):** Shows canonical definition, **Resolved Conflict History** (e.g., *"Resolved Q3 2026: Unified Marketing 30-day login and Finance 90-day billing into canonical Active Customer v2.4"*), portable SQL/expression mappings per cloud, and past agent fixes stored in Memory.
- **Action:** `Propose Context Update` modal (demonstrates impact analysis: *"Changing this definition impacts 4 certified products across Snowflake and BigQuery"*).

---

### Screen 4: Agent Supervision & Risk Approval Queue (Data Engineer Cockpit)
*Designed like a GitHub Pull Request + Linear Triage interface.*

- **Queue Filters:** `Needs My Sign-Off`, `Tier 3 Dual Sign-Off`, `Tier 1 Post-Audit`, `Agent Building`, `Completed`.
- **Master-Detail Split Pane:**
  - **Left List:** Pending build requests showing Prompt summary, Requester, Target Cloud, Risk Tier pill, Automated Test pass rate (`6/6 Checks Passed`), and Wait Time.
  - **Right Review Workspace:**
    - **Header:** Approval status tracker (for Tier 3, explicitly displays two sign-off slots: `Data Engineer` + `Data Owner`).
    - **Tab 1 — Execution Plan & Code Diff:** Agent's architectural rationale + syntax-highlighted generated SQL / dbt model / Spark job + target Cloud Adapter execution details.
    - **Tab 2 — Automated Trust Engine Checks:** Explicit pass/fail table:
      - Context Alignment Check (e.g., `99% — Uses Active Customer v2.4`)
      - Duplicate Detection (`No overlap above 75%`)
      - PII & Regulatory Classification (`Detected email_hash -> Auto-masked`)
      - Cross-Cloud Policy Parity (`BigQuery + Snowflake policies matched`)
      - Data Quality & Freshness Simulation (`0.00% null keys, 420ms execution`)
    - **Tab 3 — Generated Data Contract:** Editable SLA, cost estimate, and owner assignment.
  - **Sticky Action Footer:** `Approve & Publish to Marketplace` (immediately flips status to `CERTIFIED`, logs to Audit Ledger, makes product live in Marketplace & Ask Workbench), `Request Agent Revision` (with feedback input that re-runs the agent step), or `Reject`.

---

### Screen 5: Multi-Cloud Adapters & Policy Federation
*Proves the "One Layer, Every Cloud — Data Stays Where It Is" thesis.*

- **Architecture Topology Banner:** Clean horizontal diagram showing `Info Cloud Control Plane (Context + Contracts + Trust + Metering)` -> `Adapter Layer` -> `5 Connected Platforms (GCP BigQuery, Snowflake, Databricks, AWS Redshift, Azure Fabric)`.
- **Adapter Cards / Matrix:** Each cloud shows Native Agent integration, Zero-Data-Movement verification (`0 GB copied`), Active Products, Policy Federation status, and Latency.
- **Policy Federation Matrix Table (Addressing the Hardest Problem):** Rows are enterprise access rules (e.g., `PII Masking`, `Region Residency: EU`, `Row-Level Finance Dept`); columns are the 5 clouds showing exact native enforcement mechanism (`BigQuery Policy Tags`, `Snowflake Dynamic Masking`, `Databricks Unity Catalog`, `AWS Lake Formation`, `Microsoft Purview`) and real-time Drift Detection status (`In Sync` / `Drift Detected -> Auto-Remediate`).
- **Action:** `+ Connect Cloud Adapter` drawer (demonstrating "New cloud = integration, not rebuild").

---

### Screen 6: Metering & Executive Impact Dashboard
*Tracks the shift from Effort/Headcount to Information Consumed + the 5 Core KPIs.*

- **Top KPI Strip (The 5 Exact Program Metrics):**
  1. **Time to Trusted Answer:** e.g., `4.2 min` (down from `11.5 days` baseline)
  2. **Product Reuse Rate:** e.g., `74.8%` (queries answered by existing certified products)
  3. **Zero-Touch Change Share:** e.g., `61.2%` (Tier 1 automated with post-audit)
  4. **Avg. Cost per Information Product:** e.g., `$18.40` (vs. `$4,200` manual pipeline benchmark)
  5. **User Trust Score:** e.g., `94.6 / 100` (derived from SLA adherence + user verifications)
- **Utility Consumption & Economics Charts:**
  - Stacked area chart: **Metered Consumption by Consumer Type** (Business Users, Analysts, Data Scientists, AI Agents) across domains.
  - Comparative visual: **Effort-Based Delivery Cost vs. Info Cloud Utility Metering** (showing compounding margin and savings as reuse rate climbs).
- **Departmental Chargeback Ledger:** Table showing metered spend per business unit, top reused products, and estimated engineering hours saved.

---

### Screen 7: Guardrail & Audit Ledger
- Immutable, filterable enterprise audit log showing every plain-language query, duplicate flagged, policy check (pass/block), agent build run, and risk-tier approval signature with timestamp, actor, persona, cloud adapter, and contract version.

---

## 6. Guardrail Enforcement Rules (Interactive Demonstrations)

Make these 4 guardrails genuinely interactive in the app so stakeholders can test them live:
1. **Unverified Source Prevention:** Asking a question in Business User mode never returns uncertified/draft tables; it strictly binds to Certified Products or initiates a governed Build Request.
2. **Duplicate Detection:** Submitting a prompt close to an existing product (e.g., *"Monthly churn rate by region"*) triggers an immediate inline warning naming the existing Certified Product (`prd_cust_regional_churn_v2`) with 91% semantic overlap.
3. **Risk-Tier Escalation:** Any build request touching PII/regulatory context nodes (`SSN`, `Customer Email`, `EU Residency`, `Basel III Capital`) automatically locks into `TIER_3_REGULATORY_PII`, preventing single-engineer publish until both Engineer AND Data Owner sign off.
4. **Persona Access Boundary:** Switching to a Business User with `INTERNAL` clearance and attempting to preview a `RESTRICTED_PII` product masks sensitive columns in real time and logs a policy-enforced redaction event in the Audit Ledger.

---

## 7. Pre-Seeded Realistic Enterprise Dataset

Seed the database (`prisma/seed.ts`) with a cohesive fictional multi-cloud global enterprise (**Meridian Financial & Retail Group**) operating across all 5 platforms:
- **Cloud Adapters (5):** GCP BigQuery (Customer & Digital Analytics), Snowflake (Core Finance & Billing), Databricks (ML & Risk Feature Store), AWS Redshift (Supply Chain & Logistics), Azure Fabric (Enterprise ERP).
- **Context Nodes (12):**
  - *Meaning:* `Active Customer v2.4` (reconciles 30-day Marketing vs 90-day Finance conflict), `Net Revenue Retention`, `Customer Lifetime Value`, `Fulfillment SLA Breach`, `High-Risk Transaction`.
  - *Rules:* `GDPR EU PII Masking`, `SOX Financial Sign-Off`, `PCI-DSS Card Redaction`, `Cross-Border Data Residency`.
  - *Memory:* `Q3-2026 Fiscal Calendar Cutover Fix`, `Snowflake-BigQuery Currency FX Normalization Standard`, `Legacy ERP Null-SKU Handling`.
- **Certified Data Products (10):** Realistic products spanning all 5 domains and clouds (e.g., *Enterprise Active Customer 360*, *Daily Net Revenue by Region*, *Real-Time Fraud Feature Vector*, *APAC Supply Chain Lead-Time Index*, *Quarterly Regulatory Liquidity Summary*).
- **Pending Build Requests in Supervision Queue (4):**
  - 1 `TIER_1_LOW` (auto-approved, awaiting post-audit confirmation).
  - 2 `TIER_2_ELEVATED` (ready for Data Engineer diff review & publish).
  - 1 `TIER_3_REGULATORY_PII` (requires dual sign-off from Engineer + Data Owner, demonstrating PII auto-masking).
- **Metering & Audit History:** 90 days of realistic metered events so charts render smooth, authentic enterprise curves (no flat lines or random spikes).

---

# Mandatory LTM Brand & Engineering Guardrails (Always Enforce)
- Read `INFOCLOUD_SPEC.md` before planning or editing any file.
- APPROVED HEX VALUES ONLY (define in `globals.css` CSS variables; never hard-code hex in components; disable default Tailwind colors):
  - Core: Coral #FF5E4F | Charcoal #1A1A1A | Grey #C1C1C1 | White #FFFFFF
  - Secondary (charts/data viz ONLY, max 20% of any screen): Aqua #559BB5 | Purple #482475 | Lemon #F8FFC8 | Forest Green #35754D
  - Restricted: L&T Blue #004B88 (ONLY for "A Larsen & Toubro Group Company").
- NEVER use Coral (#FF5E4F) for KPI numbers, chart values, percentages, or small body text. Render all metrics in Charcoal (or White on dark) using `tabular-nums`.
- On Coral buttons, use Charcoal text for WCAG AA contrast. Never use Grey (#C1C1C1) for body text on white.
- Typography: `Klarheit Grotesk, Arial, sans-serif` ONLY. Never mix font weights or text colors on individual words inside a sentence—apply weight/color changes to whole lines or blocks only.
- Icons: Google Material Symbols Sharp outline ONLY (`FILL 0, wght 400, GRAD 0`). Never install or use Lucide, Heroicons, or emojis. Never put background shapes behind icons next to dates, timestamps, or locations.
- Dividers: Short thin accent lines only—never full-width horizontal rules.
- Never alter, redraw, or recolor the LTM logo. Use clean placeholders if SVG files are absent.
- Brand line "It's time to Outcreate" appears ONLY in the welcome hero and global footer.
