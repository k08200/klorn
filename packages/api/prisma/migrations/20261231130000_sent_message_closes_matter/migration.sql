-- A sent mail that ends its matter (support-reply/: thanks for a solved case). Nobody answers it, so
-- Home does not wait for one. Additive: a constant default, so no table rewrite.
ALTER TABLE "SentMessage" ADD COLUMN "closesMatter" BOOLEAN NOT NULL DEFAULT false;
