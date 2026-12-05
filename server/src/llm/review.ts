import type Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { ReviewOutputSchema, type Reviewer } from "../memory/reviews.js";
import { FALLBACK_PARAMS, RefusalError } from "./client.js";
import { reviewSystemPrompt, reviewUserMessage } from "./prompts.js";

/** La revue du matin réelle : un appel à Claude, réponse forcée au format `ReviewOutputSchema`. */
export function createClaudeReviewer(opts: { client: Anthropic; model: string; userName: string }): Reviewer {
  const system = reviewSystemPrompt(opts.userName);

  return async ({ context, todayIso, todayLong }) => {
    const response = await opts.client.beta.messages.parse({
      model: opts.model,
      max_tokens: 16000,
      betas: [...FALLBACK_PARAMS.betas],
      fallbacks: FALLBACK_PARAMS.fallbacks,
      output_config: { effort: "medium", format: betaZodOutputFormat(ReviewOutputSchema) },
      system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: reviewUserMessage({ context, todayIso, todayLong }) }],
    });

    if (response.stop_reason === "refusal") throw new RefusalError(response.stop_details?.category);
    if (response.stop_reason === "max_tokens") throw new Error("La réponse de Claude a été tronquée.");
    if (!response.parsed_output) throw new Error("Claude n'a pas renvoyé de revue lisible.");
    return response.parsed_output;
  };
}
