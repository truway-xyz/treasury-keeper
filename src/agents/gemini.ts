import type { Judge, JudgeInput, Judgement } from "./receipts.js";

/**
 * A `Judge` backed by Gemini through its REST API (no SDK needed).
 *
 * The model only answers the question rules cannot: does this purchase serve
 * this budget line? Temperature 0 and a JSON schema keep answers comparable
 * across runs, which is what the evals measure.
 */
export function geminiJudge(opts: { apiKey: string; model?: string; language?: string; fetch?: typeof fetch }): Judge & { model: string } {
  const model = opts.model ?? "gemini-3.5-flash-lite";
  const language = opts.language ?? "English";
  const doFetch = opts.fetch ?? fetch;

  const judge = async (input: JudgeInput): Promise<Judgement | null> => {
    const prompt = `You review expenses of social programs funded with public or donor money in Colombia, before a second person approves them. Deterministic checks (amount, currency, budget, duplicates, tax id, date) already ran; their results are included. Your job is the judgement they cannot make: does this expense plausibly serve the budget line it is charged to, given the vendor, the concept and the accounting account?

Return:
- verdict: "consistent" (fits the line, nothing odd), "doubtful" (could fit, a person should look) or "inconsistent" (does not fit the line, or the documents contradict each other).
- reasons: 1 to 3 short sentences in ${language}, neutral and concrete, for the approver. Quote the specific fact that drove the verdict. No accusations.
- suggestedAccount: a better account code if the chosen one is clearly wrong, else null.
- risk: 0 to 1.

Rules: judge only from the data below; if data is missing say so and use "doubtful". Never invent facts about the vendor.

DATA (JSON):
${JSON.stringify(input)}`;

    const res = await doFetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": opts.apiKey },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0,
          responseMimeType: "application/json",
          responseSchema: {
            type: "OBJECT",
            properties: {
              verdict: { type: "STRING", enum: ["consistent", "doubtful", "inconsistent"] },
              reasons: { type: "ARRAY", items: { type: "STRING" } },
              suggestedAccount: { type: "STRING", nullable: true },
              risk: { type: "NUMBER" },
            },
            required: ["verdict", "reasons", "risk"],
          },
        },
      }),
    });
    if (!res.ok) throw new Error(`Gemini ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const body = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    const text = body.candidates?.[0]?.content?.parts?.[0]?.text;
    return parseJudgement(text ?? null);
  };
  return Object.assign(judge, { model });
}

export function parseJudgement(text: string | null): Judgement | null {
  if (!text) return null;
  let p: Partial<Judgement>;
  try {
    p = JSON.parse(text);
  } catch {
    return null;
  }
  if (!p || !["consistent", "doubtful", "inconsistent"].includes(p.verdict as string)) return null;
  return {
    verdict: p.verdict as Judgement["verdict"],
    reasons: (p.reasons ?? []).slice(0, 3).map(String),
    suggestedAccount: p.suggestedAccount ?? null,
    risk: Math.min(1, Math.max(0, Number(p.risk) || 0)),
  };
}
