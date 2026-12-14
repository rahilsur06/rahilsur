import type { CSSProperties } from "react";

type BrandIconProps = {
  name: string;
  size?: 14 | 16 | 18 | 20 | 24;
  className?: string;
  label?: string;
};

export function BrandIcon({
  name,
  size = 18,
  className = "",
  label,
}: BrandIconProps) {
  const opsz = size <= 20 ? 20 : 24;
  const style: CSSProperties = {
    fontSize: `${size}px`,
    width: `${size}px`,
    height: `${size}px`,
    fontVariationSettings: `'FILL' 0, 'wght' 400, 'GRAD' 0, 'opsz' ${opsz}`,
  };

  return (
    <span
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={`material-symbols-sharp shrink-0 ${className}`.trim()}
      style={style}
    >
      {name}
    </span>
  );
}
