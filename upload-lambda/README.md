# Upload function

Source for the `ghostcopywrite-file-upload` Lambda (us-west-2), which stores images and videos in S3. The function and its API were created by hand, so **the pipeline does not deploy them**.

Each upload must carry a Nostr event signed by the user (NIP-98 style, with the file's SHA-256 as its payload). File type is read from the contents. Size and daily limits are at the top of `handler.mjs`.

Run from the repo root after `npm ci`:

```sh
# Test
node --test upload-lambda/

# Build
npx esbuild upload-lambda/index.mjs --bundle --platform=node --target=node20 --format=esm \
  --external:@aws-sdk/* --outfile=upload-lambda/dist/index.mjs

# Deploy: zip dist/index.mjs at the root of upload.zip first
aws lambda update-function-code --region us-west-2 \
  --function-name ghostcopywrite-file-upload --zip-file fileb://upload.zip
```

The role's S3 access is `policy.json`.
