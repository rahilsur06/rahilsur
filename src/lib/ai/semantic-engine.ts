import { CloudProvider, RiskTier } from "@prisma/client";

/**
 * Execution engine mode used for semantic resolution and governance classification.
 */
export type EngineMode = "LIVE_LLM" | "LOCAL_BM25_SEMANTIC";

/**
 * Minimal structural shape compatible with Prisma ContextNode records.
 */
export interface ContextNodeLike {
  id: string;
  type?: string;
  key: string;
  title: string;
  definition: string;
  domain: string;
  conflictResolutionNote?: string | null;
}

/**
 * Minimal structural shape compatible with Prisma DataProduct records.
 */
export interface DataProductLike {
  id: string;
  slug: string;
  name: string;
  domain: string;
  description: string;
  riskTier?: RiskTier | string;
  requiredClearance?: string;
  reuseCount?: number;
  trustScore?: number;
  status?: string;
}

/**
 * Ranked candidate returned by BM25 + TF-IDF cosine vector similarity scoring.
 */
export interface SemanticMatchItem<T> {
  item: T;
  bm25Score: number;
  cosineSimilarity: number;
  queryCoverage: number;
  combinedScore: number;
  overlapPct: number;
  matchedTerms: string[];
  noveltyTerms: string[];
}

/**
 * Complete governance classification and semantic similarity analysis output.
 */
export interface SemanticEngineResult {
  engineMode: EngineMode;
  llmProvider: "OPENAI" | "GEMINI" | "NONE";
  fallbackReason?: string;
  riskTier: RiskTier;
  detectedSensitiveTerms: string[];
  domain: string;
  preferredProvider: CloudProvider;
  intentType: "LOOKUP_REUSE" | "CREATE_METRIC" | "REGULATORY_BUILD";
  confidence: number;
  latencyMs: number;
  rankedContextNodes: Array<SemanticMatchItem<ContextNodeLike>>;
  rankedProducts: Array<SemanticMatchItem<DataProductLike>>;
  rationale: string;
}

const STOPWORDS = new Set([
  "is",
  "by",
  "as",
  "at",
  "be",
  "do",
  "if",
  "in",
  "it",
  "no",
  "of",
  "on",
  "or",
  "so",
  "to",
  "up",
  "we",
  "my",
  "an",
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "what",
  "which",
  "where",
  "when",
  "how",
  "are",
  "was",
  "were",
  "our",
  "your",
  "their",
  "into",
  "across",
  "per",
  "using",
  "via",
  "versus",
  "show",
  "get",
  "give",
  "fetch",
  "pull",
  "list",
  "display",
  "query",
  "find",
  "view",
  "please",
  "can",
  "you",
  "all",
  "any",
  "about",
  "over",
  "under",
  "between",
  "data",
  "product",
  "information",
  "dashboard",
  "report",
  "table",
  "metric",
  "chart",
  "build",
  "create",
  "new",
  "generate",
  "design",
  "make",
  "want",
  "need",
]);

const LOOKUP_VERBS = [
  "show",
  "what is",
  "whats",
  "give me",
  "fetch",
  "get",
  "pull",
  "display",
  "list",
  "query",
  "lookup",
  "retrieve",
];

const BUILD_VERBS = [
  "build",
  "create",
  "new product",
  "new metric",
  "generate",
  "design",
  "compose",
  "construct",
  "pipeline",
  "mart",
];

/**
 * Semantic concept expansions for enterprise financial, risk, customer, and supply-chain terms.
 * Expansion weights are capped at 0.45 so direct matches always outrank indirect synonyms.
 */
const SEMANTIC_SYNONYMS: Record<string, string[]> = {
  roas: ["marketing", "attribution", "roi", "campaign"],
  cac: ["marketing", "acquisition", "campaign", "ltv"],
  nrr: ["net", "revenue", "retent", "cohort", "expans"],
  ltv: ["customer", "lifetim", "valu", "margin"],
  lcr: ["liquid", "basel", "regulatori", "treasuri"],
  nsfr: ["liquid", "basel", "regulatori"],
  basel: ["liquid", "regulatori", "exposur", "credit"],
  gdpr: ["eu", "pii", "mask", "privac", "residen"],
  kyc: ["ident", "verif", "audit", "eu"],
  pci: ["card", "redact", "token", "pan"],
  fraud: ["risk", "veloc", "anomali", "transact"],
  churn: ["attrit", "retent", "cancel", "customer"],
  stockout: ["inventori", "sku", "out", "warehous"],
  fulfil: ["shipment", "dispatch", "deliveri", "sla"],
  lead: ["transit", "turnaround", "supplier", "time"],
  fx: ["currenc", "ecb", "spot", "rate"],
  sox: ["ledger", "financi", "audit", "signoff"],
};

const PII_REGULATORY_PATTERNS = [
  "ssn",
  "social security",
  "email",
  "customer_email",
  "eu residency",
  "gdpr",
  "basel",
  "iban",
  "tax id",
  "kyc",
  "pci",
  "cardholder",
  "sox",
  "pii",
  "national id",
  "passport",
  "biometric",
  "hipaa",
];

const ELEVATED_PATTERNS = [
  "revenue",
  "margin",
  "nrr",
  "fraud",
  "risk",
  "customer 360",
  "active customer",
  "finance",
  "billing",
  "cohort",
  "credit",
  "liquidity",
  "treasury",
];

/**
 * Distinct analytical qualifiers that signal a novel requirement when absent from an existing asset.
 */
const QUALIFIER_CONCEPTS = new Set([
  "margin",
  "partner",
  "vertical",
  "b2b",
  "email",
  "basel",
  "checkout",
  "declin",
  "rail",
  "stockout",
  "kyc",
  "iban",
  "tax",
  "ssn",
  "passport",
  "cohort",
  "convers",
  "exposur",
  "latenc",
  "correl",
]);

function stemToken(token: string): string {
  if (token.length <= 3 || /^\d+$/.test(token)) {
    return token;
  }
  let word = token;
  if (word.endsWith("ies") && word.length > 4) {
    word = `${word.slice(0, -3)}y`;
  } else if (word.endsWith("es") && word.length > 4 && !word.endsWith("ses")) {
    word = word.slice(0, -2);
  } else if (word.endsWith("s") && word.length > 3 && !word.endsWith("ss")) {
    word = word.slice(0, -1);
  }

  if (word.endsWith("ing") && word.length > 5) {
    word = word.slice(0, -3);
  } else if (word.endsWith("tion") && word.length > 6) {
    word = word.slice(0, -3);
  } else if (word.endsWith("ment") && word.length > 7) {
    word = word.slice(0, -4);
  } else if (word.endsWith("ional") && word.length > 7) {
    word = word.slice(0, -5);
  } else if (word.endsWith("al") && word.length > 5) {
    word = word.slice(0, -2);
  } else if (
    word.endsWith("ly") &&
    word.length > 5 &&
    !word.endsWith("ily") &&
    !word.endsWith("pply")
  ) {
    word = word.slice(0, -2);
  } else if (word.endsWith("ed") && word.length > 4) {
    word = word.slice(0, -2);
  }
  return word;
}

export function normalizeAndTokenize(text: string): string[] {
  const splitCamel = text
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_./-]+/g, " ")
    .toLowerCase();

  const rawTokens = splitCamel
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2);

  const tokens: string[] = [];
  for (const raw of rawTokens) {
    if (STOPWORDS.has(raw)) continue;
    const stemmed = stemToken(raw);
    if (stemmed.length >= 2 && !STOPWORDS.has(stemmed)) {
      tokens.push(stemmed);
    }
  }
  return tokens;
}

function buildBigrams(tokens: string[]): string[] {
  const bigrams: string[] = [];
  for (let i = 0; i < tokens.length - 1; i++) {
    bigrams.push(`${tokens[i]}_${tokens[i + 1]}`);
  }
  return bigrams;
}

interface WeightedDocument {
  index: number;
  termFreqs: Map<string, number>;
  primaryTermFreqs: Map<string, number>;
  uniqueTerms: Set<string>;
  docLength: number;
}

function buildWeightedDoc(
  index: number,
  zones: Array<{ text: string; weight: number }>
): WeightedDocument {
  const termFreqs = new Map<string, number>();
  const primaryTermFreqs = new Map<string, number>();
  const uniqueTerms = new Set<string>();
  let docLength = 0;

  zones.forEach((zone, zoneIdx) => {
    if (!zone.text) return;
    const unigrams = normalizeAndTokenize(zone.text);
    const bigrams = buildBigrams(unigrams);
    const isPrimaryZone = zoneIdx < 2;

    for (const tok of unigrams) {
      termFreqs.set(tok, (termFreqs.get(tok) ?? 0) + zone.weight);
      if (isPrimaryZone) {
        primaryTermFreqs.set(
          tok,
          (primaryTermFreqs.get(tok) ?? 0) + zone.weight
        );
      }
      uniqueTerms.add(tok);
      docLength += zone.weight;
    }
    for (const bg of bigrams) {
      const bgWeight = zone.weight * 1.35;
      termFreqs.set(bg, (termFreqs.get(bg) ?? 0) + bgWeight);
      if (isPrimaryZone) {
        primaryTermFreqs.set(
          bg,
          (primaryTermFreqs.get(bg) ?? 0) + bgWeight
        );
      }
      uniqueTerms.add(bg);
      docLength += bgWeight * 0.5;
    }
  });

  return { index, termFreqs, primaryTermFreqs, uniqueTerms, docLength };
}

interface QueryTermEntry {
  term: string;
  weight: number;
  isExpansion: boolean;
}

function buildQueryProfile(prompt: string): {
  coreTokens: string[];
  entries: QueryTermEntry[];
  tfMap: Map<string, number>;
} {
  const coreTokens = normalizeAndTokenize(prompt);
  const coreBigrams = buildBigrams(coreTokens);
  const weightByTerm = new Map<string, { weight: number; isExpansion: boolean }>();

  for (const tok of coreTokens) {
    const existing = weightByTerm.get(tok);
    weightByTerm.set(tok, {
      weight: (existing?.weight ?? 0) + 1.0,
      isExpansion: false,
    });

    const synonyms = SEMANTIC_SYNONYMS[tok];
    if (synonyms) {
      for (const syn of synonyms) {
        const stemmedSyn = stemToken(syn);
        if (!weightByTerm.has(stemmedSyn)) {
          weightByTerm.set(stemmedSyn, { weight: 0.45, isExpansion: true });
        }
      }
    }
  }

  for (const bg of coreBigrams) {
    const existing = weightByTerm.get(bg);
    weightByTerm.set(bg, {
      weight: (existing?.weight ?? 0) + 1.5,
      isExpansion: false,
    });
  }

  const entries: QueryTermEntry[] = [];
  const tfMap = new Map<string, number>();
  for (const [term, meta] of weightByTerm.entries()) {
    entries.push({ term, weight: meta.weight, isExpansion: meta.isExpansion });
    tfMap.set(term, meta.weight);
  }

  return { coreTokens: Array.from(new Set(coreTokens)), entries, tfMap };
}

function scoreCorpusWithBm25AndCosine<T>(
  prompt: string,
  items: T[],
  extractZones: (item: T) => Array<{ text: string; weight: number }>,
  domainBoost?: (item: T, lowerPrompt: string) => number,
  options?: { applyQualifierPenalty?: boolean }
): Array<SemanticMatchItem<T>> {
  if (items.length === 0) return [];

  const docs = items.map((item, idx) =>
    buildWeightedDoc(idx, extractZones(item))
  );
  const query = buildQueryProfile(prompt);
  if (query.entries.length === 0) {
    return items.map((item) => ({
      item,
      bm25Score: 0,
      cosineSimilarity: 0,
      queryCoverage: 0,
      combinedScore: 0,
      overlapPct: 0,
      matchedTerms: [],
      noveltyTerms: [],
    }));
  }

  const N = docs.length;
  const effectiveN = Math.max(N, 5);
  const avgdl =
    docs.reduce((sum, d) => sum + d.docLength, 0) / Math.max(1, N) || 1;

  // Document frequency across corpus
  const dfMap = new Map<string, number>();
  for (const doc of docs) {
    for (const term of doc.uniqueTerms) {
      dfMap.set(term, (dfMap.get(term) ?? 0) + 1);
    }
  }

  const idf = (term: string): number => {
    const df = dfMap.get(term) ?? 0;
    return Math.log(1 + (effectiveN - df + 0.5) / (df + 0.5));
  };

  // Query TF-IDF vector & theoretical BM25 max ceiling for normalization
  const k1 = 1.5;
  const b = 0.75;
  const queryVec = new Map<string, number>();
  let queryNormSq = 0;
  let maxBm25Ceiling = 0;

  for (const entry of query.entries) {
    const termIdf = idf(entry.term);
    const qWeight = entry.weight * termIdf;
    queryVec.set(entry.term, qWeight);
    queryNormSq += qWeight * qWeight;
    // Reference tf=2.5 at avgdl gives realistic upper bound for strong single-doc match
    const refBm25 = (2.5 * (k1 + 1)) / (2.5 + k1);
    maxBm25Ceiling += entry.weight * termIdf * refBm25;
  }
  const queryNorm = Math.sqrt(queryNormSq) || 1;
  const safeCeiling = maxBm25Ceiling || 1;

  const lowerPrompt = prompt.toLowerCase();

  const results: Array<SemanticMatchItem<T>> = docs.map((doc) => {
    const item = items[doc.index];
    let rawBm25 = 0;
    let dotProduct = 0;
    let docNormSq = 0;

    for (const [term, tf] of doc.termFreqs.entries()) {
      const termIdf = idf(term);
      const docWeight = (1 + Math.log(Math.max(1, tf))) * termIdf;
      docNormSq += docWeight * docWeight;
      const qWeight = queryVec.get(term);
      if (qWeight !== undefined) {
        dotProduct += qWeight * docWeight;
      }
    }

    const docNorm = Math.sqrt(docNormSq) || 1;
    const fullDocCosine = Math.min(1, dotProduct / (queryNorm * docNorm));

    let primaryDot = 0;
    let primaryNormSq = 0;
    for (const [term, tf] of doc.primaryTermFreqs.entries()) {
      const termIdf = idf(term);
      const docWeight = (1 + Math.log(Math.max(1, tf))) * termIdf;
      primaryNormSq += docWeight * docWeight;
      const qWeight = queryVec.get(term);
      if (qWeight !== undefined) {
        primaryDot += qWeight * docWeight;
      }
    }
    const primaryNorm = Math.sqrt(primaryNormSq) || 1;
    const primaryCosine = Math.min(1, primaryDot / (queryNorm * primaryNorm));
    const cosineSimilarity = Math.max(fullDocCosine, 0.94 * primaryCosine);

    for (const entry of query.entries) {
      const tf = doc.termFreqs.get(entry.term) ?? 0;
      if (tf <= 0) continue;
      const termIdf = idf(entry.term);
      const num = tf * (k1 + 1);
      const den = tf + k1 * (1 - b + b * (doc.docLength / avgdl));
      rawBm25 += entry.weight * termIdf * (num / den);
    }

    const bm25Norm = Math.min(1, rawBm25 / safeCeiling);

    // Core concept coverage & novelty penalty
    const matchedTerms: string[] = [];
    const noveltyTerms: string[] = [];
    let matchedCoreWeight = 0;
    let totalCoreWeight = 0;

    for (const coreTok of query.coreTokens) {
      totalCoreWeight += 1;
      if (doc.uniqueTerms.has(coreTok)) {
        matchedCoreWeight += 1;
        matchedTerms.push(coreTok);
      } else {
        const synonyms = SEMANTIC_SYNONYMS[coreTok] ?? [];
        const hasSynHit = synonyms.some((syn) =>
          doc.uniqueTerms.has(stemToken(syn))
        );
        if (hasSynHit) {
          matchedCoreWeight += 0.55;
          matchedTerms.push(coreTok);
        } else {
          noveltyTerms.push(coreTok);
        }
      }
    }

    const queryCoverage =
      totalCoreWeight > 0 ? matchedCoreWeight / totalCoreWeight : 0;

    const applyPenalty = options?.applyQualifierPenalty !== false;
    const unservedQualifiers = applyPenalty
      ? noveltyTerms.filter((t) => QUALIFIER_CONCEPTS.has(t)).length
      : 0;
    const qualifierPenalty = Math.min(0.45, unservedQualifiers * 0.14);

    const extraBoost = domainBoost ? domainBoost(item, lowerPrompt) : 0;
    const rawCombined =
      0.34 * bm25Norm +
      0.32 * cosineSimilarity +
      0.34 * queryCoverage +
      extraBoost -
      qualifierPenalty;

    const combinedScore = Math.max(0, Math.min(0.99, rawCombined));

    return {
      item,
      bm25Score: Number(rawBm25.toFixed(4)),
      cosineSimilarity: Number(cosineSimilarity.toFixed(4)),
      queryCoverage: Number(queryCoverage.toFixed(4)),
      combinedScore: Number(combinedScore.toFixed(4)),
      overlapPct: Math.min(99, Math.max(0, Math.round(combinedScore * 100))),
      matchedTerms,
      noveltyTerms,
    };
  });

  results.sort((a, b) => b.combinedScore - a.combinedScore);
  return results;
}

/**
 * Ranks Certified/Catalog DataProducts against a natural-language prompt using
 * field-weighted BM25 + TF-IDF Cosine Vector Similarity + Novelty Concept Penalty.
 */
export function rankProductsBySemanticSimilarity<T extends DataProductLike>(
  prompt: string,
  products: T[]
): Array<SemanticMatchItem<T>> {
  return scoreCorpusWithBm25AndCosine(prompt, products, (product) => [
    { text: product.name, weight: 3.0 },
    { text: product.slug.replace(/^prd_/, "").replace(/_v\d+$/, ""), weight: 2.2 },
    { text: product.domain, weight: 1.5 },
    { text: product.description, weight: 1.2 },
  ]);
}

/**
 * Ranks Context Graph nodes (Meaning, Rules, Memory) against a natural-language prompt
 * using BM25 + TF-IDF cosine vector similarity plus governance rule reinforcement.
 */
export function rankContextNodesSemantically<T extends ContextNodeLike>(
  prompt: string,
  contextNodes: T[]
): Array<SemanticMatchItem<T>> {
  return scoreCorpusWithBm25AndCosine(
    prompt,
    contextNodes,
    (node) => [
      { text: node.title, weight: 3.0 },
      { text: node.key, weight: 2.5 },
      { text: node.domain, weight: 1.5 },
      { text: node.definition, weight: 1.2 },
      { text: node.conflictResolutionNote ?? "", weight: 0.8 },
    ],
    (node, lower) => {
      let boost = 0;
      if (lower.includes("churn") && node.key === "metric.active_customer") {
        boost += 0.25;
      }
      if (
        lower.includes("revenue") &&
        node.key === "metric.net_revenue_retention"
      ) {
        boost += 0.22;
      }
      if (
        (lower.includes("email") ||
          lower.includes("eu") ||
          lower.includes("pii") ||
          lower.includes("gdpr")) &&
        node.key === "rule.gdpr_eu_pii_masking"
      ) {
        boost += 0.35;
      }
      if (
        (lower.includes("basel") ||
          lower.includes("sox") ||
          lower.includes("liquidity")) &&
        node.key === "rule.sox_financial_signoff"
      ) {
        boost += 0.35;
      }
      if (
        (lower.includes("card") ||
          lower.includes("pci") ||
          lower.includes("pan") ||
          lower.includes("checkout")) &&
        node.key === "rule.pci_dss_card_redaction"
      ) {
        boost += 0.3;
      }
      return boost;
    },
    { applyQualifierPenalty: false }
  );
}

const DOMAIN_PROTOTYPES: Array<{
  domain: string;
  description: string;
}> = [
  {
    domain: "Finance",
    description:
      "net revenue gross margin liquidity basel iii sox finance billing fx currency ledger treasury arr",
  },
  {
    domain: "Risk & Compliance",
    description:
      "fraud risk kyc gdpr pci card decline checkout latency identity compliance regulatory audit",
  },
  {
    domain: "Supply Chain",
    description:
      "supply chain warehouse shipment sku stockout fulfillment lead time logistics inventory hub",
  },
  {
    domain: "Marketing",
    description:
      "campaign marketing roas cac attribution customer lifetime value ltv channel funnel",
  },
  {
    domain: "Customer",
    description:
      "active customer 360 churn retention segment account cohort enterprise subscriber",
  },
];

export function classifyIntentType(
  prompt: string,
  riskTier: RiskTier
): "LOOKUP_REUSE" | "CREATE_METRIC" | "REGULATORY_BUILD" {
  const lower = prompt.toLowerCase();
  if (riskTier === RiskTier.TIER_3_REGULATORY_PII) {
    return "REGULATORY_BUILD";
  }
  if (BUILD_VERBS.some((v) => lower.includes(v))) {
    return "CREATE_METRIC";
  }
  if (LOOKUP_VERBS.some((v) => lower.includes(v))) {
    return "LOOKUP_REUSE";
  }
  return "CREATE_METRIC";
}

function resolvePreferredProvider(
  prompt: string,
  domain: string
): CloudProvider {
  const lower = prompt.toLowerCase();

  if (lower.includes("snowflake")) return CloudProvider.SNOWFLAKE;
  if (lower.includes("databricks")) return CloudProvider.DATABRICKS;
  if (lower.includes("redshift")) return CloudProvider.AWS_REDSHIFT;
  if (lower.includes("fabric")) return CloudProvider.AZURE_FABRIC;
  if (lower.includes("bigquery")) return CloudProvider.GCP_BIGQUERY;
  if (lower.includes("sap")) return CloudProvider.SAP_DATASPHERE;
  if (lower.includes("oracle")) return CloudProvider.ORACLE_ADW;
  if (lower.includes("trino") || lower.includes("iceberg")) {
    return CloudProvider.TRINO_ICEBERG;
  }

  switch (domain) {
    case "Finance":
      return CloudProvider.SNOWFLAKE;
    case "Risk & Compliance":
      return lower.includes("eu")
        ? CloudProvider.GCP_BIGQUERY
        : CloudProvider.DATABRICKS;
    case "Supply Chain":
      return CloudProvider.AWS_REDSHIFT;
    case "Marketing":
    case "Customer":
    default:
      return CloudProvider.GCP_BIGQUERY;
  }
}

/**
 * Synchronous local BM25 + TF-IDF Cosine classification & semantic ranking engine.
 * Guaranteed deterministic and safe as the zero-latency governance fallback.
 */
export function analyzePromptGovernanceLocal(
  prompt: string,
  contextNodes: ContextNodeLike[] = [],
  products: DataProductLike[] = []
): SemanticEngineResult {
  const startedAt = Date.now();
  const lower = prompt.toLowerCase();

  const detectedSensitiveTerms = PII_REGULATORY_PATTERNS.filter((term) =>
    lower.includes(term)
  );

  // Domain classification using BM25 + TF-IDF Cosine against domain prototypes
  // coupled with deterministic high-signal domain routing
  let domain = "Customer";
  const rankedDomains = scoreCorpusWithBm25AndCosine(
    prompt,
    DOMAIN_PROTOTYPES,
    (proto) => [
      { text: proto.domain, weight: 2.0 },
      { text: proto.description, weight: 1.5 },
    ],
    undefined,
    { applyQualifierPenalty: false }
  );

  if (
    lower.includes("revenue") ||
    lower.includes("margin") ||
    lower.includes("liquidity") ||
    lower.includes("basel") ||
    lower.includes("sox") ||
    lower.includes("finance") ||
    lower.includes("fx")
  ) {
    domain = "Finance";
  } else if (
    lower.includes("fraud") ||
    lower.includes("risk") ||
    lower.includes("kyc") ||
    lower.includes("gdpr") ||
    lower.includes("pci") ||
    lower.includes("checkout") ||
    lower.includes("decline")
  ) {
    domain = "Risk & Compliance";
  } else if (
    lower.includes("supply") ||
    lower.includes("warehouse") ||
    lower.includes("shipment") ||
    lower.includes("sku") ||
    lower.includes("fulfillment") ||
    lower.includes("lead time") ||
    lower.includes("lead-time")
  ) {
    domain = "Supply Chain";
  } else if (
    lower.includes("campaign") ||
    lower.includes("marketing") ||
    lower.includes("roas") ||
    lower.includes("attribution") ||
    lower.includes("ltv")
  ) {
    domain = "Marketing";
  } else if (rankedDomains[0] && rankedDomains[0].combinedScore > 0.12) {
    domain = rankedDomains[0].item.domain;
  }

  let riskTier: RiskTier = RiskTier.TIER_1_LOW;
  if (detectedSensitiveTerms.length > 0) {
    riskTier = RiskTier.TIER_3_REGULATORY_PII;
  } else if (ELEVATED_PATTERNS.some((term) => lower.includes(term))) {
    riskTier = RiskTier.TIER_2_ELEVATED;
  }

  const preferredProvider = resolvePreferredProvider(prompt, domain);
  const intentType = classifyIntentType(prompt, riskTier);
  const rankedContextNodes = rankContextNodesSemantically(prompt, contextNodes);
  const rankedProducts = rankProductsBySemanticSimilarity(prompt, products);

  const topScore = rankedProducts[0]?.combinedScore ?? rankedDomains[0]?.combinedScore ?? 0.72;
  const confidence = Number(Math.max(0.65, Math.min(0.99, topScore)).toFixed(2));

  return {
    engineMode: "LOCAL_BM25_SEMANTIC",
    llmProvider: "NONE",
    riskTier,
    detectedSensitiveTerms,
    domain,
    preferredProvider,
    intentType,
    confidence,
    latencyMs: Math.max(1, Date.now() - startedAt),
    rankedContextNodes,
    rankedProducts,
    rationale: `Classified via local BM25 + TF-IDF Cosine semantic engine (${domain}, ${riskTier}, target ${preferredProvider}).`,
  };
}

const VALID_DOMAINS = new Set([
  "Finance",
  "Customer",
  "Supply Chain",
  "Risk & Compliance",
  "Marketing",
]);

const RISK_RANK: Record<RiskTier, number> = {
  [RiskTier.TIER_1_LOW]: 1,
  [RiskTier.TIER_2_ELEVATED]: 2,
  [RiskTier.TIER_3_REGULATORY_PII]: 3,
};

interface LlmGovernancePayload {
  domain?: string;
  riskTier?: string;
  preferredProvider?: string;
  rationale?: string;
  detectedSensitiveTerms?: string[];
}

function mergeLlmWithLocalFloor(
  local: SemanticEngineResult,
  llmData: LlmGovernancePayload,
  llmProvider: "OPENAI" | "GEMINI",
  latencyMs: number
): SemanticEngineResult {
  const validDomain =
    llmData.domain && VALID_DOMAINS.has(llmData.domain)
      ? llmData.domain
      : local.domain;

  const llmRisk = Object.values(RiskTier).includes(llmData.riskTier as RiskTier)
    ? (llmData.riskTier as RiskTier)
    : local.riskTier;

  // Guardrail invariant: Live LLM can escalate risk tier, never weaken deterministic PII floor
  const finalRiskTier =
    RISK_RANK[llmRisk] >= RISK_RANK[local.riskTier] ? llmRisk : local.riskTier;

  const validProvider = Object.values(CloudProvider).includes(
    llmData.preferredProvider as CloudProvider
  )
    ? (llmData.preferredProvider as CloudProvider)
    : local.preferredProvider;

  const mergedSensitiveTerms = Array.from(
    new Set([
      ...local.detectedSensitiveTerms,
      ...(Array.isArray(llmData.detectedSensitiveTerms)
        ? llmData.detectedSensitiveTerms.filter(
            (t): t is string => typeof t === "string" && t.length > 0
          )
        : []),
    ])
  );

  return {
    ...local,
    engineMode: "LIVE_LLM",
    llmProvider,
    riskTier: finalRiskTier,
    detectedSensitiveTerms: mergedSensitiveTerms,
    domain: validDomain,
    preferredProvider: validProvider,
    intentType: classifyIntentType(
      local.rationale,
      finalRiskTier
    ) === "REGULATORY_BUILD"
      ? "REGULATORY_BUILD"
      : local.intentType,
    latencyMs,
    rationale:
      typeof llmData.rationale === "string" && llmData.rationale.trim().length > 0
        ? llmData.rationale.trim()
        : local.rationale,
  };
}

function buildGovernanceSystemPrompt(): string {
  return [
    "You are Info Cloud's enterprise data governance classifier.",
    "Respond ONLY with a valid JSON object matching:",
    '{"domain":"Finance|Customer|Supply Chain|Risk & Compliance|Marketing","riskTier":"TIER_1_LOW|TIER_2_ELEVATED|TIER_3_REGULATORY_PII","preferredProvider":"GCP_BIGQUERY|SNOWFLAKE|DATABRICKS|AWS_REDSHIFT|AZURE_FABRIC","detectedSensitiveTerms":["..."],"rationale":"short 1-sentence reason"}',
    "Always classify PII, email, SSN, GDPR, EU residency, Basel III, SOX, or PCI as TIER_3_REGULATORY_PII.",
  ].join(" ");
}

/**
 * Analyzes prompt governance and semantic product/context matches.
 * Uses Live LLM (OPENAI_API_KEY or GEMINI_API_KEY) when configured with a safe
 * abort timeout, and automatically falls back to LOCAL_BM25_SEMANTIC on absence
 * or any network/parse error while strictly preserving the deterministic PII floor.
 */
export async function analyzePromptGovernance(
  prompt: string,
  contextNodes: ContextNodeLike[] = [],
  products: DataProductLike[] = [],
  options?: { timeoutMs?: number }
): Promise<SemanticEngineResult> {
  const startedAt = Date.now();
  const local = analyzePromptGovernanceLocal(prompt, contextNodes, products);
  const timeoutMs = options?.timeoutMs ?? 4500;

  const openaiKey = process.env.OPENAI_API_KEY?.trim();
  const geminiKey = process.env.GEMINI_API_KEY?.trim();

  if (!openaiKey && !geminiKey) {
    return local;
  }

  if (openaiKey) {
    try {
      const model = process.env.OPENAI_MODEL?.trim() || "gpt-4o-mini";
      const response = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${openaiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          temperature: 0,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: buildGovernanceSystemPrompt() },
            { role: "user", content: prompt },
          ],
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!response.ok) {
        return {
          ...local,
          fallbackReason: `OpenAI returned HTTP ${response.status}; fell back to LOCAL_BM25_SEMANTIC.`,
        };
      }

      const payload = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const rawContent = payload.choices?.[0]?.message?.content;
      if (!rawContent) {
        return {
          ...local,
          fallbackReason: "OpenAI returned empty message content; fell back to LOCAL_BM25_SEMANTIC.",
        };
      }
      const parsed = JSON.parse(rawContent) as LlmGovernancePayload;
      return mergeLlmWithLocalFloor(
        local,
        parsed,
        "OPENAI",
        Math.max(1, Date.now() - startedAt)
      );
    } catch (error) {
      const reason =
        error instanceof Error ? error.message : "OpenAI request failed";
      return {
        ...local,
        fallbackReason: `OpenAI error (${reason.slice(0, 120)}); fell back to LOCAL_BM25_SEMANTIC.`,
      };
    }
  }

  if (geminiKey) {
    try {
      const model = process.env.GEMINI_MODEL?.trim() || "gemini-2.5-flash";
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        model
      )}:generateContent`;

      const response = await fetch(url, {
        method: "POST",
        headers: {
          "x-goog-api-key": geminiKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          contents: [
            {
              role: "user",
              parts: [
                {
                  text: `${buildGovernanceSystemPrompt()}\n\nPrompt: ${prompt}`,
                },
              ],
            },
          ],
          generationConfig: {
            temperature: 0,
            responseMimeType: "application/json",
          },
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!response.ok) {
        return {
          ...local,
          fallbackReason: `Gemini returned HTTP ${response.status}; fell back to LOCAL_BM25_SEMANTIC.`,
        };
      }

      const payload = (await response.json()) as {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string }> };
        }>;
      };
      const rawContent = payload.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!rawContent) {
        return {
          ...local,
          fallbackReason: "Gemini returned empty candidate content; fell back to LOCAL_BM25_SEMANTIC.",
        };
      }
      const parsed = JSON.parse(rawContent) as LlmGovernancePayload;
      return mergeLlmWithLocalFloor(
        local,
        parsed,
        "GEMINI",
        Math.max(1, Date.now() - startedAt)
      );
    } catch (error) {
      const reason =
        error instanceof Error ? error.message : "Gemini request failed";
      return {
        ...local,
        fallbackReason: `Gemini error (${reason.slice(0, 120)}); fell back to LOCAL_BM25_SEMANTIC.`,
      };
    }
  }

  return local;
}
