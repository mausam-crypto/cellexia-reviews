-- v1.35: product-grounded QA generator — per-product profile + rewrite counters.
CREATE TABLE "ProductProfile" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "profile" TEXT NOT NULL,
    "merchantNotes" TEXT NOT NULL DEFAULT '',
    "sourceHash" TEXT NOT NULL,
    "edited" BOOLEAN NOT NULL DEFAULT false,
    "model" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
CREATE UNIQUE INDEX "ProductProfile_shop_productId_key" ON "ProductProfile"("shop", "productId");

ALTER TABLE "GenerationJob" ADD COLUMN "rewrittenByCheck" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "GenerationJob" ADD COLUMN "rewriteFailedByCheck" INTEGER NOT NULL DEFAULT 0;
