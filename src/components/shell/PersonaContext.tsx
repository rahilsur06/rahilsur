"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  BRAND_CONFIG,
  type ClearanceLevel,
  type PersonaRoleId,
} from "@/config/brand";

export const SESSION_CHANGED_EVENT = "info-cloud-session-change";

export type PersonaAccount = {
  id: string;
  role: PersonaRoleId;
  label: string;
  memberName: string;
  department: string;
  clearanceLevel: ClearanceLevel;
  clearanceSummary: string;
  email?: string;
  isDataOwner: boolean;
  ssoSubject?: string | null;
  mfaEnabled?: boolean;
};

export type AuthSessionStatus = {
  authenticated: boolean;
  authMethod:
    | "SIGNED_COOKIE"
    | "OIDC_SSO"
    | "AGENT_BEARER_KEY"
    | "UNAUTHENTICATED";
  mode: "OIDC_ENTERPRISE_SSO" | "LOCAL_IDP_DEMO";
  oidcConfigured: boolean;
  oidcAuthorizeUrl: string | null;
  issuer: string | null;
  ssoProviders: string[];
  expiresAt: number | null;
  mfaEnabled: boolean;
};

type DbPersonaDto = {
  id: string;
  name: string;
  email: string;
  role: PersonaRoleId;
  department: string;
  clearanceLevel: ClearanceLevel;
  isDataOwner?: boolean;
  ssoSubject?: string | null;
  mfaEnabled?: boolean;
};

type ApiSessionUser = {
  id: string;
  name: string;
  email: string;
  role: PersonaRoleId;
  department: string;
  clearanceLevel: ClearanceLevel;
  isDataOwner: boolean;
  mfaEnabled: boolean;
  ssoSubject: string | null;
  authMethod: "SIGNED_COOKIE" | "OIDC_SSO" | "AGENT_BEARER_KEY";
  issuedAt: number;
  expiresAt: number;
};

type ApiAuthMode = {
  mode: "OIDC_ENTERPRISE_SSO" | "LOCAL_IDP_DEMO";
  oidcConfigured: boolean;
  issuer: string | null;
  ssoProviders?: string[];
};

type PersonaContextValue = {
  activePersona: PersonaAccount;
  setActivePersonaId: (id: string) => Promise<void>;
  personas: readonly PersonaAccount[];
  switchingPersona: boolean;
  authStatus: AuthSessionStatus;
  authError: string | null;
  refreshSession: () => Promise<void>;
  triggerOidcLogin: () => void;
};

const FALLBACK_PERSONAS: PersonaAccount[] = BRAND_CONFIG.personas.map((p) => ({
  id: p.id,
  role: p.id,
  label: p.label,
  memberName: p.memberName,
  department: p.department,
  clearanceLevel: p.clearanceLevel,
  clearanceSummary: p.clearanceSummary,
  isDataOwner: false,
  mfaEnabled: true,
}));

const DEFAULT_AUTH_STATUS: AuthSessionStatus = {
  authenticated: false,
  authMethod: "UNAUTHENTICATED",
  mode: "LOCAL_IDP_DEMO",
  oidcConfigured: false,
  oidcAuthorizeUrl: null,
  issuer: null,
  ssoProviders: ["Local IdP Demo (Persona Sign-In)"],
  expiresAt: null,
  mfaEnabled: true,
};

const PERSONA_SORT_ORDER: Record<string, number> = {
  BUSINESS_USER: 0,
  ANALYST: 1,
  DATA_SCIENTIST: 2,
  DATA_ENGINEER: 3,
  DATA_OWNER: 4,
  AI_AGENT: 5,
};

const PersonaContext = createContext<PersonaContextValue | null>(null);

function mergeDbPersonas(dbPersonas: DbPersonaDto[]): PersonaAccount[] {
  if (!Array.isArray(dbPersonas) || dbPersonas.length === 0) {
    return FALLBACK_PERSONAS;
  }

  const mapped = dbPersonas.map((db): PersonaAccount => {
    const template = BRAND_CONFIG.personas.find((bp) => bp.id === db.role);
    const isDataOwner = Boolean(db.isDataOwner);

    return {
      id: db.id,
      role: db.role,
      label: isDataOwner ? "Data Owner" : (template?.label ?? db.role),
      memberName: db.name,
      department: db.department,
      clearanceLevel: db.clearanceLevel,
      clearanceSummary: isDataOwner
        ? "Designated Data Owner authorized for Tier-3 regulatory and PII dual sign-off."
        : (template?.clearanceSummary ??
          "Enterprise governance persona with policy-enforced clearance."),
      email: db.email,
      isDataOwner,
      ssoSubject: db.ssoSubject ?? null,
      mfaEnabled: db.mfaEnabled ?? true,
    };
  });

  mapped.sort((a, b) => {
    const aKey = a.isDataOwner ? "DATA_OWNER" : a.role;
    const bKey = b.isDataOwner ? "DATA_OWNER" : b.role;
    const orderDiff =
      (PERSONA_SORT_ORDER[aKey] ?? 99) - (PERSONA_SORT_ORDER[bKey] ?? 99);
    if (orderDiff !== 0) return orderDiff;
    return a.memberName.localeCompare(b.memberName);
  });

  return mapped;
}

function findMatchingPersonaId(
  list: readonly PersonaAccount[],
  session: ApiSessionUser
): string {
  const byId = list.find((p) => p.id === session.id);
  if (byId) return byId.id;

  const byEmail = list.find(
    (p) => p.email && p.email.toLowerCase() === session.email.toLowerCase()
  );
  if (byEmail) return byEmail.id;

  const byRoleAndOwner = list.find(
    (p) =>
      p.role === session.role && p.isDataOwner === Boolean(session.isDataOwner)
  );
  if (byRoleAndOwner) return byRoleAndOwner.id;

  return list[0]?.id ?? "BUSINESS_USER";
}

function buildAuthStatus(params: {
  authenticated: boolean;
  session: ApiSessionUser | null;
  authMode?: ApiAuthMode | null;
  oidcAuthorizeUrl?: string | null;
}): AuthSessionStatus {
  const { authenticated, session, authMode, oidcAuthorizeUrl } = params;
  return {
    authenticated: authenticated && Boolean(session),
    authMethod: session?.authMethod ?? "UNAUTHENTICATED",
    mode: authMode?.mode ?? "LOCAL_IDP_DEMO",
    oidcConfigured: Boolean(authMode?.oidcConfigured),
    oidcAuthorizeUrl: oidcAuthorizeUrl ?? null,
    issuer: authMode?.issuer ?? null,
    ssoProviders: authMode?.ssoProviders ?? ["Local IdP Demo (Persona Sign-In)"],
    expiresAt: session?.expiresAt ?? null,
    mfaEnabled: session?.mfaEnabled ?? true,
  };
}

let inFlightAutoLogin: Promise<Response | null> | null = null;

export function PersonaProvider({ children }: { children: ReactNode }) {
  const [personas, setPersonas] =
    useState<readonly PersonaAccount[]>(FALLBACK_PERSONAS);
  const [activePersonaId, setActivePersonaIdState] =
    useState<string>("BUSINESS_USER");
  const [switchingPersona, setSwitchingPersona] = useState(false);
  const [authStatus, setAuthStatus] =
    useState<AuthSessionStatus>(DEFAULT_AUTH_STATUS);
  const [authError, setAuthError] = useState<string | null>(null);

  const personasRef = useRef<readonly PersonaAccount[]>(FALLBACK_PERSONAS);

  useEffect(() => {
    personasRef.current = personas;
  }, [personas]);

  const applySessionPayload = useCallback(
    (
      list: readonly PersonaAccount[],
      payload: {
        authenticated?: boolean;
        session?: ApiSessionUser | null;
        authMode?: ApiAuthMode | null;
        oidcAuthorizeUrl?: string | null;
      }
    ) => {
      const session = payload.session ?? null;
      const isAuth = Boolean(payload.authenticated && session);
      setAuthStatus((prev) =>
        buildAuthStatus({
          authenticated: isAuth,
          session,
          authMode: payload.authMode,
          oidcAuthorizeUrl:
            payload.oidcAuthorizeUrl !== undefined
              ? payload.oidcAuthorizeUrl
              : prev.oidcAuthorizeUrl,
        })
      );

      if (session) {
        setActivePersonaIdState(findMatchingPersonaId(list, session));
      }
    },
    []
  );

  const syncFromServer = useCallback(
    async (allowAutoEstablish: boolean) => {
      try {
        const [sessionRes, personasRes] = await Promise.all([
          fetch("/api/auth/session", { cache: "no-store" }),
          fetch("/api/personas", { cache: "no-store" }),
        ]);

        let mergedList = personasRef.current;
        if (personasRes.ok) {
          const personasJson = (await personasRes.json()) as {
            personas?: DbPersonaDto[];
          };
          if (Array.isArray(personasJson.personas)) {
            mergedList = mergeDbPersonas(personasJson.personas);
            personasRef.current = mergedList;
            setPersonas(mergedList);
          }
        }

        if (!sessionRes.ok) {
          return;
        }

        const sessionJson = (await sessionRes.json()) as {
          authenticated?: boolean;
          session?: ApiSessionUser | null;
          defaultPersona?: DbPersonaDto | null;
          authMode?: ApiAuthMode | null;
          oidcAuthorizeUrl?: string | null;
        };

        if (sessionJson.authenticated && sessionJson.session) {
          applySessionPayload(mergedList, sessionJson);
          setAuthError(null);
          return;
        }

        // Preserve authMode / OIDC metadata immediately while establishing session
        applySessionPayload(mergedList, sessionJson);

        if (!allowAutoEstablish) {
          return;
        }

        const bootstrapPersonaId =
          sessionJson.defaultPersona?.id ??
          mergedList.find(
            (p) => p.role === "BUSINESS_USER" && !p.isDataOwner
          )?.id ??
          "BUSINESS_USER";

        if (!inFlightAutoLogin) {
          inFlightAutoLogin = fetch("/api/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ personaId: bootstrapPersonaId }),
          })
            .catch(() => null)
            .finally(() => {
              inFlightAutoLogin = null;
            });
        }

        const loginRes = await inFlightAutoLogin;
        if (!loginRes) {
          return;
        }

        const loginJson = (await loginRes.json().catch(() => ({}))) as {
          authenticated?: boolean;
          session?: ApiSessionUser | null;
          authMode?: ApiAuthMode | null;
          error?: string;
        };

        if (loginRes.ok && loginJson.session) {
          applySessionPayload(mergedList, {
            authenticated: true,
            session: loginJson.session,
            authMode: loginJson.authMode ?? sessionJson.authMode,
            oidcAuthorizeUrl: sessionJson.oidcAuthorizeUrl,
          });
          setAuthError(null);
        } else if (loginRes.status === 403) {
          setAuthError(
            loginJson.error ??
              "Enterprise OIDC SSO sign-in is required in this environment."
          );
        }
      } catch {
        // Keep SSR fallback personas when control plane is unreachable
      }
    },
    [applySessionPayload]
  );

  useEffect(() => {
    let active = true;

    async function bootstrapSession() {
      try {
        const [sessionRes, personasRes] = await Promise.all([
          fetch("/api/auth/session", { cache: "no-store" }),
          fetch("/api/personas", { cache: "no-store" }),
        ]);
        if (!active) return;

        let mergedList = personasRef.current;
        if (personasRes.ok) {
          const personasJson = (await personasRes.json()) as {
            personas?: DbPersonaDto[];
          };
          if (active && Array.isArray(personasJson.personas)) {
            mergedList = mergeDbPersonas(personasJson.personas);
            personasRef.current = mergedList;
            setPersonas(mergedList);
          }
        }

        if (!sessionRes.ok || !active) {
          return;
        }

        const sessionJson = (await sessionRes.json()) as {
          authenticated?: boolean;
          session?: ApiSessionUser | null;
          defaultPersona?: DbPersonaDto | null;
          authMode?: ApiAuthMode | null;
          oidcAuthorizeUrl?: string | null;
        };
        if (!active) return;

        if (sessionJson.authenticated && sessionJson.session) {
          applySessionPayload(mergedList, sessionJson);
          setAuthError(null);
          return;
        }

        applySessionPayload(mergedList, sessionJson);

        const bootstrapPersonaId =
          sessionJson.defaultPersona?.id ??
          mergedList.find(
            (p) => p.role === "BUSINESS_USER" && !p.isDataOwner
          )?.id ??
          "BUSINESS_USER";

        if (!inFlightAutoLogin) {
          inFlightAutoLogin = fetch("/api/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ personaId: bootstrapPersonaId }),
          })
            .catch(() => null)
            .finally(() => {
              inFlightAutoLogin = null;
            });
        }

        const loginRes = await inFlightAutoLogin;
        if (!active || !loginRes) {
          return;
        }

        const loginJson = (await loginRes.json().catch(() => ({}))) as {
          authenticated?: boolean;
          session?: ApiSessionUser | null;
          authMode?: ApiAuthMode | null;
          error?: string;
        };
        if (!active) return;

        if (loginRes.ok && loginJson.session) {
          applySessionPayload(mergedList, {
            authenticated: true,
            session: loginJson.session,
            authMode: loginJson.authMode ?? sessionJson.authMode,
            oidcAuthorizeUrl: sessionJson.oidcAuthorizeUrl,
          });
          setAuthError(null);
        } else if (loginRes.status === 403) {
          setAuthError(
            loginJson.error ??
              "Enterprise OIDC SSO sign-in is required in this environment."
          );
        }
      } catch {
        // Keep SSR fallback personas when control plane is unreachable
      }
    }

    void bootstrapSession();
    return () => {
      active = false;
    };
  }, [applySessionPayload]);

  const refreshSession = useCallback(async () => {
    await syncFromServer(false);
  }, [syncFromServer]);

  const setActivePersonaId = useCallback(
    async (idOrRole: string) => {
      const list = personasRef.current;
      const target =
        list.find((p) => p.id === idOrRole) ??
        list.find((p) => !p.isDataOwner && p.role === idOrRole) ??
        list.find((p) => p.role === idOrRole);

      setSwitchingPersona(true);
      setAuthError(null);

      try {
        const res = await fetch("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            personaId: target?.id ?? idOrRole,
            ...(target?.email ? { email: target.email } : {}),
          }),
        });
        const json = (await res.json().catch(() => ({}))) as {
          authenticated?: boolean;
          session?: ApiSessionUser | null;
          authMode?: ApiAuthMode | null;
          error?: string;
        };

        if (!res.ok) {
          setAuthError(
            json.error ?? "Unable to establish signed session for persona."
          );
          return;
        }

        applySessionPayload(list, {
          authenticated: Boolean(json.authenticated ?? true),
          session: json.session ?? null,
          authMode: json.authMode,
        });
        window.dispatchEvent(new Event(SESSION_CHANGED_EVENT));
      } catch {
        setAuthError("Network error updating governance session.");
      } finally {
        setSwitchingPersona(false);
      }
    },
    [applySessionPayload]
  );

  const triggerOidcLogin = useCallback(() => {
    if (!authStatus.oidcAuthorizeUrl) return;
    const returnTo = `${window.location.pathname}${window.location.search}`;
    const separator = authStatus.oidcAuthorizeUrl.includes("?") ? "&" : "?";
    const targetUrl = `${authStatus.oidcAuthorizeUrl}${separator}returnTo=${encodeURIComponent(returnTo)}`;
    window.open(targetUrl, "_self");
  }, [authStatus.oidcAuthorizeUrl]);

  const activePersona = useMemo(() => {
    return (
      personas.find((p) => p.id === activePersonaId) ??
      personas.find((p) => p.role === activePersonaId && !p.isDataOwner) ??
      personas[0]
    );
  }, [personas, activePersonaId]);

  const value = useMemo<PersonaContextValue>(
    () => ({
      activePersona,
      setActivePersonaId,
      personas,
      switchingPersona,
      authStatus,
      authError,
      refreshSession,
      triggerOidcLogin,
    }),
    [
      activePersona,
      setActivePersonaId,
      personas,
      switchingPersona,
      authStatus,
      authError,
      refreshSession,
      triggerOidcLogin,
    ]
  );

  return (
    <PersonaContext.Provider value={value}>{children}</PersonaContext.Provider>
  );
}

export function usePersona() {
  const ctx = useContext(PersonaContext);
  if (!ctx) {
    throw new Error("usePersona must be used inside PersonaProvider");
  }
  return ctx;
}
