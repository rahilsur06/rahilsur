import fs from "fs";
import path from "path";
import { AskWorkbench } from "@/components/ask/AskWorkbench";
import { BRAND_CONFIG } from "@/config/brand";

function resolveTaglineAsset(): string | null {
  const candidate = BRAND_CONFIG.logoAssets.taglineImagePath;
  const relative = candidate.replace(/^\//, "");
  if (fs.existsSync(path.join(process.cwd(), "public", relative))) {
    return candidate;
  }
  return null;
}

export default function AskAndResolvePage() {
  const taglineAssetSrc = resolveTaglineAsset();
  return <AskWorkbench taglineAssetSrc={taglineAssetSrc} />;
}
