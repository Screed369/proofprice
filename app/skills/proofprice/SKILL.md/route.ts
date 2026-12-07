// The ProofPrice agent skill as a public file. No key; CORS open.
import { SKILL_MD } from "../../../../lib/skill";

export const dynamic = "force-static";

const HEADERS = {
  "content-type": "text/markdown; charset=utf-8",
  "cache-control": "public, max-age=3600",
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET",
};

export async function GET() {
  return new Response(SKILL_MD, { headers: HEADERS });
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: HEADERS });
}
