import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { requireEnv } from './env';

let cachedKey: { name: string; value: string } | undefined;
let ssmClient: SSMClient | undefined;

/**
 * Returns the Hilma API subscription key.
 * Locally HILMA_API_KEY can be set directly; in Lambda the key is read
 * (and cached for warm invocations) from SSM Parameter Store SecureString.
 */
export async function getHilmaApiKey(): Promise<string> {
  const direct = process.env.HILMA_API_KEY;
  if (direct && direct.trim()) return direct.trim();

  const parameterName = requireEnv('HILMA_API_KEY_PARAM_NAME');
  if (cachedKey?.name === parameterName) return cachedKey.value;

  if (!ssmClient) ssmClient = new SSMClient({});
  const result = await ssmClient.send(
    new GetParameterCommand({ Name: parameterName, WithDecryption: true }),
  );
  const value = result.Parameter?.Value;
  if (!value) throw new Error(`SSM-parametria ${parameterName} ei löytynyt tai se on tyhjä.`);
  cachedKey = { name: parameterName, value };
  return value;
}
