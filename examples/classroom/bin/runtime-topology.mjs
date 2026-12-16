import { createRuntimeTopologyClient } from '@ontahi/core/runtime/protocol';

try {
  const args = process.argv.slice(2);
  if (args.length !== 1) throw new Error('Usage: node bin/runtime-topology.mjs <runtime-url>');
  const url = new URL(args[0]);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new Error('Expected an HTTP Runtime Protocol endpoint without URL credentials.');

  const token = process.env.ONTAHI_TOPOLOGY_TOKEN;
  const client = createRuntimeTopologyClient({
    request: async (request, options) => {
      const response = await fetch(url, {
        method: 'POST',
        redirect: 'error',
        signal: options?.signal,
        headers: {
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(request),
      });
      return response.json();
    },
  });
  const result = await client.inspect({ signal: AbortSignal.timeout(5000) });
  if (result.kind === 'topology-denied') throw new Error('Topology access denied.');
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Runtime topology is unavailable.');
  process.exitCode = 1;
}
