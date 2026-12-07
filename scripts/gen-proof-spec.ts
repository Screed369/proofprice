// Rewrites docs/price-proof-spec.md from lib/proofs/spec.ts. Run: npx tsx scripts/gen-proof-spec.ts
import { writeFileSync } from "node:fs";
import path from "node:path";
import { markdownOf, SPEC_DOC } from "../lib/proofs/spec";

writeFileSync(path.join(process.cwd(), SPEC_DOC), markdownOf());
console.log(`wrote ${SPEC_DOC}`);
