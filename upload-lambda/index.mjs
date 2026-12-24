import { ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { createHandler } from './handler.mjs';

const BUCKET = 'ghostcopywrite-uploads';
const s3 = new S3Client({ region: 'us-west-2' });

export const handler = createHandler({
  // One page holds 1000 files, above the daily limit
  async list(prefix) {
    const { Contents = [] } = await s3.send(new ListObjectsV2Command({ Bucket: BUCKET, Prefix: prefix }));
    return Contents.map(item => ({ key: item.Key, size: item.Size }));
  },
  async put(key, data, mime) {
    await s3.send(new PutObjectCommand({ Bucket: BUCKET, Key: key, Body: data, ContentType: mime }));
    return `https://${BUCKET}.s3.amazonaws.com/${key}`;
  },
});
