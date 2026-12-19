import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { gzipSync } from 'node:zlib';
import { requireEnv } from './env';

let s3Client: S3Client | undefined;

function getS3Client(): S3Client {
  if (!s3Client) s3Client = new S3Client({});
  return s3Client;
}

/**
 * Archives the raw eForms XML in S3 (gzip) so that notices can be reparsed
 * without fetching them from the Hilma API again.
 */
export async function saveRawNoticeXml(noticeId: string, xml: string, date: Date = new Date()): Promise<string> {
  const bucket = requireEnv('RAW_BUCKET');
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const key = `raw/${year}/${month}/${noticeId}.xml.gz`;
  const body = gzipSync(Buffer.from(xml, 'utf8'));
  await getS3Client().send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: 'application/gzip',
      ContentEncoding: 'gzip',
      Metadata: { 'notice-id': noticeId },
    }),
  );
  return key;
}
