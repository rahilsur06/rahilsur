"use client";

import { useEffect, useRef, useState } from "react";
import { BrandIcon } from "@/components/brand/BrandIcon";
import {
  usePersona,
  type PersonaAccount,
} from "@/components/shell/PersonaContext";
import type { PersonaRoleId } from "@/config/brand";

const PERSONA_ICONS: Record<PersonaRoleId, string> = {
  BUSINESS_USER: "person",
  ANALYST: "query_stats",
  DATA_SCIENTIST: "science",
  DATA_ENGINEER: "engineering",
  AI_AGENT: "smart_toy",
};

function getPersonaIcon(persona: PersonaAccount): string {
  if (persona.isDataOwner) {
    return "verified_user";
  }
  return PERSONA_ICONS[persona.role] ?? "person";
}

export function PersonaSwitcher() {
  const {
    activePersona,
    setActivePersonaId,
    personas,
    switchingPersona,
    authStatus,
    authError,
    triggerOidcLogin,
  } = usePersona();
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleOutsideClick(event: MouseEvent) {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setIsOpen(false);
      }
    }
    document.addEventListener("mousedown", handleOutsideClick);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  const sessionStatusLabel = authStatus.authenticated
    ? authStatus.authMethod === "OIDC_SSO"
      ? "Signed Session · OIDC SSO"
      : authStatus.authMethod === "AGENT_BEARER_KEY"
        ? "Signed Session · Agent Key"
        : "Signed Session · Local IdP"
    : "Session Unverified";

  return (
    <div ref={containerRef} className="relative flex flex-wrap items-center gap-2">
      <div
        className="flex items-center gap-1.5 rounded-md border border-grey bg-white px-2.5 py-2 text-xs font-medium text-charcoal"
        title={
          authStatus.issuer
            ? `Authenticated via ${authStatus.issuer}`
            : sessionStatusLabel
        }
      >
        <BrandIcon
          name={authStatus.authenticated ? "verified_user" : "lock"}
          size={14}
        />
        <span>{sessionStatusLabel}</span>
      </div>

      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-label="Switch active persona"
        onClick={() => setIsOpen((prev) => !prev)}
        className="flex items-center gap-2 rounded-md border border-grey bg-white px-3 py-2 text-left text-sm text-charcoal transition-colors hover:border-charcoal"
      >
        <BrandIcon name={getPersonaIcon(activePersona)} size={18} />
        <span className="font-medium">
          {switchingPersona ? "Signing In..." : activePersona.label}
        </span>
        <span className="rounded-md bg-charcoal px-2 py-0.5 text-[11px] font-medium text-white tabular-nums">
          {activePersona.clearanceLevel}
        </span>
        <BrandIcon
          name={isOpen ? "expand_less" : "expand_more"}
          size={18}
        />
      </button>

      {isOpen ? (
        <div
          role="listbox"
          aria-label="Available personas"
          className="absolute right-0 top-full z-50 mt-2 max-h-[80vh] w-80 overflow-y-auto rounded-lg border border-grey bg-white p-2 sm:w-96"
        >
          <div className="px-2.5 py-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-charcoal">
              Active Governance Persona
            </p>
            <div className="accent-line-coral mt-2" />
          </div>

          {/* Session Verification Card */}
          <div className="mx-1.5 mb-2 rounded-md border border-grey bg-white p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-charcoal">
                <BrandIcon
                  name={authStatus.authenticated ? "verified_user" : "lock"}
                  size={14}
                />
                <span>{sessionStatusLabel}</span>
              </span>
              <span className="rounded-md border border-grey px-1.5 py-0.5 text-[10px] font-medium text-charcoal">
                {authStatus.mode === "OIDC_ENTERPRISE_SSO"
                  ? "OIDC Configured"
                  : "HMAC Cookie"}
              </span>
            </div>
            <p className="mt-1 text-[11px] text-charcoal">
              {authStatus.authenticated
                ? `Signed in as ${activePersona.memberName}${activePersona.mfaEnabled ? " · MFA Verified" : ""}`
                : "Establishing verified session cookie via local IdP or Enterprise SSO."}
            </p>
            {authStatus.oidcConfigured && authStatus.oidcAuthorizeUrl ? (
              <button
                type="button"
                onClick={triggerOidcLogin}
                className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-md border border-charcoal bg-white px-2.5 py-1.5 text-xs font-semibold text-charcoal transition-colors hover:bg-charcoal hover:text-white"
              >
                <BrandIcon name="shield" size={14} />
                <span>Enterprise OIDC Login</span>
              </button>
            ) : null}
            {authError ? (
              <p className="mt-2 rounded-md border border-charcoal px-2 py-1.5 text-[11px] font-medium text-charcoal">
                {authError}
              </p>
            ) : null}
          </div>

          <div className="mt-1 flex flex-col gap-1">
            {personas.map((persona) => {
              const isSelected = persona.id === activePersona.id;
              return (
                <button
                  key={persona.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  disabled={switchingPersona}
                  onClick={() => {
                    void setActivePersonaId(persona.id).then(() => {
                      setIsOpen(false);
                    });
                  }}
                  className={`flex w-full items-start gap-3 rounded-md px-2.5 py-2.5 text-left transition-colors disabled:opacity-60 ${
                    isSelected
                      ? "border border-charcoal bg-white text-charcoal"
                      : "border border-transparent bg-white text-charcoal hover:border-grey"
                  }`}
                >
                  <div className="mt-0.5 flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      className={`h-4 w-0.5 rounded-md ${
                        isSelected ? "bg-coral" : "bg-transparent"
                      }`}
                    />
                    <BrandIcon name={getPersonaIcon(persona)} size={18} />
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-charcoal">
                        {persona.label}
                      </span>
                      {isSelected ? (
                        <BrandIcon name="check" size={16} />
                      ) : null}
                    </div>
                    <p className="mt-0.5 text-xs text-charcoal">
                      {persona.memberName}
                    </p>
                    <p className="mt-0.5 text-xs text-charcoal">
                      {persona.department}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      <span className="inline-block rounded-md border border-grey px-1.5 py-0.5 text-[11px] font-medium text-charcoal tabular-nums">
                        {persona.clearanceLevel}
                      </span>
                      {persona.isDataOwner ? (
                        <span className="inline-block rounded-md border border-charcoal px-1.5 py-0.5 text-[11px] font-semibold text-charcoal">
                          Tier-3 Data Owner
                        </span>
                      ) : null}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
