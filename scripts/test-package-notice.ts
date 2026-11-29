// npx tsx scripts/test-package-notice.ts
import assert from "node:assert/strict";
import { centralTimeMs, isCelebrationPackage, packageNoticeMet } from "../lib/commerce";

// 3 PM Central = 21:00 UTC in winter (CST), 20:00 UTC in summer (CDT)
assert.equal(new Date(centralTimeMs("2026-12-05", 15)).toISOString(), "2026-12-05T21:00:00.000Z");
assert.equal(new Date(centralTimeMs("2026-07-04", 15)).toISOString(), "2026-07-04T20:00:00.000Z");

// Arrival Dec 5: deadline is Dec 4, 3:00 PM Central (21:00 UTC)
assert.equal(packageNoticeMet("2026-12-05", Date.parse("2026-12-04T20:59:00Z")), true);
assert.equal(packageNoticeMet("2026-12-05", Date.parse("2026-12-04T21:01:00Z")), false);
assert.equal(packageNoticeMet("2026-12-05", Date.parse("2026-12-05T15:00:00Z")), false);

assert.equal(isCelebrationPackage({ title: "Birthday Package", sku: "birthday-package-150" }), true);
assert.equal(isCelebrationPackage({ title: "Anniversary Package", sku: "anniversary-package-160" }), true);
assert.equal(isCelebrationPackage({ title: "Romance Package", sku: "romance-package-160" }), true);
assert.equal(isCelebrationPackage({ title: "Wood 1 Day Package", sku: "wood-1-day-package-25" }), false);
console.log("package notice tests passed");
