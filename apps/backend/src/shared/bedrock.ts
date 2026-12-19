import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import {
  buildSummaryUserPrompt,
  SUMMARY_MAX_TOKENS,
  SUMMARY_SYSTEM_PROMPT,
  type CompanyFacts,
} from '@hilma/core';

let bedrockClient: BedrockRuntimeClient | undefined;

function getBedrockClient(): BedrockRuntimeClient {
  if (!bedrockClient) bedrockClient = new BedrockRuntimeClient({});
  return bedrockClient;
}

export async function generateCompanySummary(modelId: string, facts: CompanyFacts): Promise<string> {
  const response = await getBedrockClient().send(
    new ConverseCommand({
      modelId,
      system: [{ text: SUMMARY_SYSTEM_PROMPT }],
      messages: [
        {
          role: 'user',
          content: [{ text: buildSummaryUserPrompt(facts) }],
        },
      ],
      inferenceConfig: {
        maxTokens: SUMMARY_MAX_TOKENS,
        temperature: 0.2,
        topP: 0.9,
      },
    }),
  );

  const text = (response.output?.message?.content ?? [])
    .map((part) => ('text' in part && typeof part.text === 'string' ? part.text : ''))
    .join('\n')
    .trim();

  if (text.length < 40) throw new Error('Bedrock palautti tyhjän tai liian lyhyen yhteenvedon.');
  return text.slice(0, 4000);
}
