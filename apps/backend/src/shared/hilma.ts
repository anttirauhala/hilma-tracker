import { HilmaClient } from '@hilma/core';
import { getHilmaApiKey } from './secrets';

export async function createHilmaClient(): Promise<HilmaClient> {
  const apiKey = await getHilmaApiKey();
  return new HilmaClient({ apiKey });
}
