# Link previews

Sites that show link previews (LinkedIn, Facebook, Slack and so on) don't run JavaScript, so they can't see what's on a page of the app. CloudFront sends their requests for posts, profiles, topics and the firehose here instead, and everyone else's to the app. The routing is in `infrastructure/lib/link-previews.ts`, and **the pipeline deploys both**.

It has no dependencies, so there's nothing to build. Run the tests from the repo root after `npm ci`:

```sh
node --test preview-lambda/
```

To see what a crawler gets:

```sh
curl -A LinkedInBot https://dev.ghostcopywrite.com/firehose
```
