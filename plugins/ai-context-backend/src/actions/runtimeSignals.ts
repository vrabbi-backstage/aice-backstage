import {
  CloudWatchClient,
  GetMetricStatisticsCommand,
} from '@aws-sdk/client-cloudwatch';
import { GetFunctionConfigurationCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { Entity } from '@backstage/catalog-model';
import { ActionDeps } from '../lib/types';
import { ANNOTATIONS, RELATIONS, ref, relationTargets } from '../lib/graph';

/**
 * Runtime signals as feedback: what is actually happening in production for
 * this component right now (EKS workloads via the Kubernetes plugin, Lambda
 * metrics via CloudWatch). Lets the agent ground fixes in reality.
 */
export function registerRuntimeSignalsAction({
  actionsRegistry,
  graph,
  discovery,
  auth,
  config,
  logger,
}: ActionDeps) {
  const region =
    config.getOptionalString('aiContext.aws.region') ?? process.env.AWS_REGION ?? 'us-east-1';

  actionsRegistry.register({
    name: 'get-runtime-signals',
    title: 'Get Runtime Signals',
    description: `Get live runtime signals for a component: Kubernetes workload health on EKS (pods, restarts, images) and/or
AWS Lambda health (invocations, errors, throttles, p95 duration over the last 24h). Use when debugging, before changing
performance-sensitive code, or to verify a deployment.`,
    attributes: { readOnly: true, idempotent: true, destructive: false },
    schema: {
      input: z =>
        z.object({
          entityRef: z.string().optional(),
          repoSlug: z.string().optional(),
        }),
      output: z => z.object({}).passthrough(),
    },
    action: async ({ input, credentials }) => {
      const component = await graph.resolveComponent(input, credentials);
      const signals: Record<string, unknown> = { component: ref(component) };

      if (component.metadata.annotations?.[ANNOTATIONS.k8sId]) {
        signals.kubernetes = await kubernetesSignals(component).catch(e => ({
          error: String(e),
        }));
      }

      const resources = await graph.getMany(
        relationTargets(component, RELATIONS.RELATION_DEPENDS_ON),
        credentials,
      );
      const lambdas = resources.filter(r =>
        String((r.spec as any)?.type ?? '').includes('lambda'),
      );
      const explicit = component.metadata.annotations?.[ANNOTATIONS.lambdaName];
      const functionNames = [
        ...lambdas.map(l => l.metadata.title ?? l.metadata.name),
        ...(explicit ? [explicit] : []),
      ];
      if (functionNames.length) {
        signals.lambda = await Promise.all(
          [...new Set(functionNames)].map(fn =>
            lambdaSignals(fn, region).catch(e => ({ functionName: fn, error: String(e) })),
          ),
        );
      }
      return { output: signals };

      async function kubernetesSignals(entity: Entity) {
        const baseUrl = await discovery.getBaseUrl('kubernetes');
        const { token } = await auth.getPluginRequestToken({
          onBehalfOf: credentials,
          targetPluginId: 'kubernetes',
        });
        const res = await fetch(`${baseUrl}/services/${entity.metadata.name}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ entity }),
        });
        if (!res.ok) throw new Error(`kubernetes backend ${res.status}`);
        const body: any = await res.json();
        return (body.items ?? []).map((cluster: any) => {
          const byType = (t: string) =>
            cluster.resources?.find((r: any) => r.type === t)?.resources ?? [];
          const pods = byType('pods');
          return {
            cluster: cluster.cluster?.name,
            deployments: byType('deployments').map((d: any) => ({
              name: d.metadata?.name,
              replicas: d.spec?.replicas,
              ready: d.status?.readyReplicas ?? 0,
              images: d.spec?.template?.spec?.containers?.map((c: any) => c.image),
            })),
            pods: pods.map((p: any) => ({
              name: p.metadata?.name,
              phase: p.status?.phase,
              restarts: (p.status?.containerStatuses ?? []).reduce(
                (n: number, c: any) => n + (c.restartCount ?? 0),
                0,
              ),
              waiting: (p.status?.containerStatuses ?? [])
                .map((c: any) => c.state?.waiting?.reason)
                .filter(Boolean),
            })),
            errors: cluster.errors,
          };
        });
      }
    },
  });

  async function lambdaSignals(functionName: string, awsRegion: string) {
    const lambda = new LambdaClient({ region: awsRegion });
    const cw = new CloudWatchClient({ region: awsRegion });
    const cfg = await lambda.send(new GetFunctionConfigurationCommand({ FunctionName: functionName }));
    const end = new Date();
    const start = new Date(end.getTime() - 24 * 3600 * 1000);
    const metric = async (MetricName: string, stat: 'Sum' | 'p95') => {
      const out = await cw.send(
        new GetMetricStatisticsCommand({
          Namespace: 'AWS/Lambda',
          MetricName,
          Dimensions: [{ Name: 'FunctionName', Value: functionName }],
          StartTime: start,
          EndTime: end,
          Period: 86400,
          ...(stat === 'Sum' ? { Statistics: ['Sum'] } : { ExtendedStatistics: ['p95'] }),
        }),
      );
      const dp = out.Datapoints?.[0];
      return stat === 'Sum' ? dp?.Sum ?? 0 : dp?.ExtendedStatistics?.p95 ?? null;
    };
    const [invocations, errors, throttles, p95] = await Promise.all([
      metric('Invocations', 'Sum'),
      metric('Errors', 'Sum'),
      metric('Throttles', 'Sum'),
      metric('Duration', 'p95'),
    ]);
    logger.debug(`Fetched lambda signals for ${functionName}`);
    return {
      functionName,
      runtime: cfg.Runtime,
      memoryMb: cfg.MemorySize,
      timeoutSec: cfg.Timeout,
      lastModified: cfg.LastModified,
      last24h: {
        invocations,
        errors,
        throttles,
        errorRate: invocations ? Number(((errors as number) / (invocations as number)).toFixed(4)) : 0,
        p95DurationMs: p95,
      },
    };
  }
}
