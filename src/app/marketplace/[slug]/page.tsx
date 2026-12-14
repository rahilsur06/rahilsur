import { Suspense } from "react";
import { ProductDetailView } from "@/components/marketplace/ProductDetailView";

export default async function MarketplaceProductDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;

  return (
    <Suspense
      fallback={
        <section className="col-span-12 rounded-lg border border-grey bg-white p-8 text-sm text-charcoal">
          Loading product contract...
        </section>
      }
    >
      <ProductDetailView slug={slug} />
    </Suspense>
  );
}
