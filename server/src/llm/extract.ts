import type Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { isoDate, longFrenchDate } from "../memory/dates.js";
import { ExtractionSchema } from "../memory/extraction.js";
import type { Extractor } from "../memory/notes.js";
import { FALLBACK_PARAMS, RefusalError } from "./client.js";
import { extractionSystemPrompt, extractionUserMessage } from "./prompts.js";

/** L'extracteur réel : un appel à Claude dont la réponse est forcée au format `ExtractionSchema`. */
export function createClaudeExtractor(opts: { client: Anthropic; model: string; userName: string; timezone: string }): Extractor {
  const system = extractionSystemPrompt(opts.userName);

  return async ({ content, occurredAt, context }) => {
    const response = await opts.client.beta.messages.parse({
      model: opts.model,
      max_tokens: 16000,
      betas: [...FALLBACK_PARAMS.betas],
      fallbacks: FALLBACK_PARAMS.fallbacks,
      output_config: { effort: "medium", format: betaZodOutputFormat(ExtractionSchema) },
      system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
      messages: [
        {
          role: "user",
          content: extractionUserMessage({
            content,
            noteDateLong: longFrenchDate(occurredAt, opts.timezone),
            noteDateIso: isoDate(occurredAt, opts.timezone),
            context,
          }),
        },
      ],
    });

    if (response.stop_reason === "refusal") throw new RefusalError(response.stop_details?.category);
    if (response.stop_reason === "max_tokens") throw new Error("La réponse de Claude a été tronquée.");
    if (!response.parsed_output) throw new Error("Claude n'a pas renvoyé d'extraction lisible.");
    return response.parsed_output;
  };
}
