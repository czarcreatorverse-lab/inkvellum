import { REWARDS_START } from "@inkvellum/config";
import { getRewards } from "@/lib/rewards";

export const dynamic = "force-dynamic";
/** The first read on a fresh server goes through many blocks. */
export const maxDuration = 60;

export async function GET(request: Request): Promise<Response> {
  const refresh = new URL(request.url).searchParams.get("refresh") === "1";
  try {
    const data = await getRewards(refresh);
    // Nobody should be told "upcoming" after the start.
    const fresh = data.status === "upcoming" ? Math.min(60, Math.max(0, Math.floor(REWARDS_START - Date.now() / 1000))) : 60;
    return Response.json(data, { headers: { "Cache-Control": refresh ? "no-store" : `public, max-age=0, s-maxage=${fresh}` } });
  } catch (e) {
    console.error("[rewards] Ink could not be read:", (e as Error).message);
    return Response.json({ error: "Ink could not be read just now. Try again shortly." }, { status: 502, headers: { "Cache-Control": "no-store" } });
  }
}
