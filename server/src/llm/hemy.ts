import type Anthropic from "@anthropic-ai/sdk";
import type { BetaMessageParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { FALLBACK_PARAMS, RefusalError } from "./client.js";
import { hemyContextBlock, hemySystemPrompt, hemyVoiceBlock } from "./prompts.js";
import type { HemyTools } from "./tools.js";

export interface HemyInput {
  messages: BetaMessageParam[];
  tools: HemyTools;
  todayLong: string;
  todayIso: string;
  /** Le lexique de la dictée, pour reconnaître les mots mal transcrits. */
  vocabulary?: string[];
  /** Conversation à voix haute : réponses courtes, faites pour être écoutées. */
  voice?: boolean;
}

/** Un tour de conversation avec Hemy : il peut appeler ses outils autant que nécessaire, puis répond. */
export type HemyChat = (input: HemyInput) => Promise<string>;

export function createClaudeHemy(opts: { client: Anthropic; model: string; userName: string }): HemyChat {
  const system = hemySystemPrompt(opts.userName);
  const voiceBlock = hemyVoiceBlock(opts.userName);

  return async ({ messages, tools, todayLong, todayIso, vocabulary, voice }) => {
    // Le tool runner du SDK fait la boucle : Claude appelle un outil, on exécute, on renvoie
    // le résultat… jusqu'à ce qu'il ait fini. max_iterations évite une boucle sans fin.
    const final = await opts.client.beta.messages.toolRunner({
      model: opts.model,
      max_tokens: 16000,
      max_iterations: 12,
      betas: [...FALLBACK_PARAMS.betas],
      fallbacks: FALLBACK_PARAMS.fallbacks,
      output_config: { effort: "medium" },
      system: [
        // Bloc stable mis en cache ; la date change chaque jour, elle vient après.
        { type: "text", text: system, cache_control: { type: "ephemeral" } },
        { type: "text", text: hemyContextBlock(todayLong, todayIso, vocabulary) },
        ...(voice ? [{ type: "text" as const, text: voiceBlock }] : []),
      ],
      tools,
      messages,
    });

    if (final.stop_reason === "refusal") throw new RefusalError(final.stop_details?.category);
    const text = final.content
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n")
      .trim();
    if (final.stop_reason === "tool_use" || !text) {
      return "Je n'ai pas réussi à aller au bout de ma réflexion. Tu peux reformuler ou me redemander ?";
    }
    return text;
  };
}
