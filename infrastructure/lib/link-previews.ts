import { Duration, Stack } from 'aws-cdk-lib';
import { CfnApi, CfnIntegration, CfnRoute, CfnStage } from 'aws-cdk-lib/aws-apigatewayv2';
import { CfnFunction, Function as EdgeFunction, FunctionAssociation, FunctionCode, FunctionEventType } from 'aws-cdk-lib/aws-cloudfront';
import { ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import { Code, Function, Runtime, RuntimeFamily } from 'aws-cdk-lib/aws-lambda';
import { Construct } from 'constructs';

interface LinkPreviewsProps {
  readonly environmentName: string;
  readonly siteUrl: string;
}

/**
 * Sites that show link previews don't run JavaScript, so to them every page of the app looks the same.
 * Their requests go to a function that describes the page. Everyone else's go to the app as usual.
 */
export class LinkPreviews extends Construct {
  /** For the site's distribution */
  readonly association: FunctionAssociation;

  constructor(scope: Construct, id: string, { environmentName, siteUrl }: LinkPreviewsProps) {
    super(scope, id);

    const handler = new Function(this, 'Handler', {
      // Newer than this version of the CDK knows about. It has WebSocket built in.
      runtime: new Runtime('nodejs24.x', RuntimeFamily.NODEJS),
      code: Code.fromAsset('../preview-lambda', { exclude: ['*.test.mjs', 'README.md'] }),
      handler: 'index.handler',
      memorySize: 512,
      timeout: Duration.seconds(10),
      environment: { SITE_URL: siteUrl }
    });

    const api = new CfnApi(this, 'Api', { name: `ghostcopywrite-previews-${environmentName}`, protocolType: 'HTTP' });
    const integration = new CfnIntegration(this, 'Integration', {
      apiId: api.ref,
      integrationType: 'AWS_PROXY',
      integrationUri: handler.functionArn,
      payloadFormatVersion: '2.0'
    });
    new CfnRoute(this, 'Route', { apiId: api.ref, routeKey: 'GET /_preview/{path+}', target: `integrations/${integration.ref}` });
    new CfnStage(this, 'Stage', {
      apiId: api.ref,
      stageName: '$default',
      autoDeploy: true,
      // Anyone can call it, so this limits what that could cost
      defaultRouteSettings: { throttlingRateLimit: 20, throttlingBurstLimit: 40 }
    });
    const { region, account } = Stack.of(this);
    handler.addPermission('AllowApi', {
      principal: new ServicePrincipal('apigateway.amazonaws.com'),
      sourceArn: `arn:aws:execute-api:${region}:${account}:${api.ref}/*`
    });

    const router = new EdgeFunction(this, 'Router', {
      code: FunctionCode.fromInline(routerCode(`${api.ref}.execute-api.${region}.amazonaws.com`))
    });
    // Choosing an origin needs the newer runtime, which this version of the CDK can't ask for
    (router.node.defaultChild as CfnFunction).addPropertyOverride('FunctionConfig.Runtime', 'cloudfront-js-2.0');
    this.association = { eventType: FunctionEventType.VIEWER_REQUEST, function: router };
  }
}

/** Search engines aren't included, as they run JavaScript and should see what visitors see. */
export const routerCode = (previewHost: string) => `import cf from 'cloudfront';

const CRAWLERS = /facebookexternalhit|facebot|twitterbot|linkedinbot|slackbot|slack-imgproxy|discordbot|telegrambot|whatsapp|pinterest|redditbot|skypeuripreview|iframely|embedly|mastodon|bluesky|vkshare/i;
const PAGES = /^\\/(?:note|profile|topic)\\/[^/]+\\/?$|^\\/firehose\\/?$/;

function handler(event) {
  const request = event.request;
  const agent = request.headers['user-agent'] ? request.headers['user-agent'].value : '';
  if (request.method === 'OPTIONS' || !PAGES.test(request.uri) || !CRAWLERS.test(agent)) return request;
  // A different address, so that it's cached apart from the app
  request.uri = '/_preview' + request.uri;
  cf.updateRequestOrigin({
    domainName: '${previewHost}',
    customOriginConfig: { port: 443, protocol: 'https', sslProtocols: ['TLSv1.2'] }
  });
  return request;
}
`;
