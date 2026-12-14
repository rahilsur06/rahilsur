import { BRAND_CONFIG } from "@/config/brand";

type LtmLogoProps = {
  variant?: "light" | "dark";
  compact?: boolean;
  assetSrc?: string | null;
  hasSvgAsset?: boolean;
};

export function LtmLogo({
  variant = "light",
  compact = false,
  assetSrc = null,
  hasSvgAsset = false,
}: LtmLogoProps) {
  const fallbackPath =
    variant === "light"
      ? BRAND_CONFIG.logoAssets.lightSvgPath
      : BRAND_CONFIG.logoAssets.darkSvgPath;

  const src = assetSrc ?? (hasSvgAsset ? fallbackPath : null);
  const isLightOnDark = variant === "light";

  if (src) {
    const isSvg = src.toLowerCase().endsWith(".svg");
    if (isSvg) {
      return (
        <img
          src={src}
          alt="LTM"
          className={
            compact ? "h-7 w-auto object-contain" : "h-8 w-auto object-contain"
          }
        />
      );
    }

    return (
      <div
        className={`inline-flex overflow-hidden rounded-md border ${
          isLightOnDark ? "border-grey/30" : "border-grey"
        }`}
      >
        <img
          src={src}
          alt="LTM"
          className={
            compact ? "h-9 w-9 object-contain" : "h-12 w-12 object-contain"
          }
        />
      </div>
    );
  }

  if (compact) {
    return (
      <div
        title={`Place LTM SVG in ${BRAND_CONFIG.logoAssets.directoryHint}`}
        className={`flex h-9 w-9 items-center justify-center rounded-md border text-[11px] font-semibold tracking-wider ${
          isLightOnDark
            ? "border-grey bg-charcoal text-white"
            : "border-charcoal bg-white text-charcoal"
        }`}
      >
        LTM
      </div>
    );
  }

  return (
    <div
      title={`Drop official SVG files into ${BRAND_CONFIG.logoAssets.directoryHint}`}
      className={`inline-flex items-center justify-between gap-3 rounded-md border px-3 py-2 ${
        isLightOnDark
          ? "border-grey bg-charcoal text-white"
          : "border-charcoal bg-white text-charcoal"
      }`}
    >
      <span className="text-sm font-semibold tracking-wider">LTM</span>
      <span
        className={`text-[11px] font-normal ${
          isLightOnDark ? "text-grey" : "text-charcoal"
        }`}
      >
        Logo slot
      </span>
    </div>
  );
}
