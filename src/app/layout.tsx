import fs from "fs";
import path from "path";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { AppShell } from "@/components/shell/AppShell";
import { PersonaProvider } from "@/components/shell/PersonaContext";
import { BRAND_CONFIG } from "@/config/brand";
import "./globals.css";

export const metadata: Metadata = {
  title: `${BRAND_CONFIG.productName} — ${BRAND_CONFIG.productSubtitle}`,
  description: `${BRAND_CONFIG.productName}: ${BRAND_CONFIG.controlPlaneLabel}`,
};

function getAvailableBrandFontCss(): string {
  const fontSpecs = [
    { file: "KlarheitGrotesk-Regular.woff2", weight: 400 },
    { file: "KlarheitGrotesk-Medium.woff2", weight: 500 },
    { file: "KlarheitGrotesk-SemiBold.woff2", weight: 600 },
    { file: "KlarheitGrotesk-Bold.woff2", weight: 700 },
  ];

  const rules: string[] = [];
  for (const spec of fontSpecs) {
    const fullPath = path.join(process.cwd(), "public", "fonts", spec.file);
    if (fs.existsSync(fullPath)) {
      rules.push(
        `@font-face { font-family: "Klarheit Grotesk"; src: url("/fonts/${spec.file}") format("woff2"); font-weight: ${spec.weight}; font-style: normal; font-display: swap; }`
      );
    }
  }
  return rules.join("\n");
}

function resolveLightBrandLogo(): string | null {
  const candidates = [
    BRAND_CONFIG.logoAssets.lightSvgPath,
    BRAND_CONFIG.logoAssets.rasterLogoPath,
  ];

  for (const candidate of candidates) {
    const relative = candidate.replace(/^\//, "");
    if (fs.existsSync(path.join(process.cwd(), "public", relative))) {
      return candidate;
    }
  }
  return null;
}

export default function RootLayout({
  children,
}: Readonly<{
  children: ReactNode;
}>) {
  const customFontCss = getAvailableBrandFontCss();
  const lightLogoSrc = resolveLightBrandLogo();

  return (
    <html lang="en">
      <head>
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Material+Symbols+Sharp:opsz,wght,FILL,GRAD@20..48,400,0,0&display=swap"
        />
        {customFontCss ? (
          <style dangerouslySetInnerHTML={{ __html: customFontCss }} />
        ) : null}
      </head>
      <body>
        <PersonaProvider>
          <AppShell lightLogoSrc={lightLogoSrc}>{children}</AppShell>
        </PersonaProvider>
      </body>
    </html>
  );
}
