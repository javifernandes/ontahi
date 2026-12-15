'use client';

import type { GraphClientCache } from '@ontahi/core';
import type { RuntimeTransport } from '@ontahi/core/runtime/protocol';
import { useOntahiClientContext } from '@ontahi/react/graph';
import { useEffect, useMemo, useState, type ReactNode } from 'react';

import type { OntahiDiagnostics } from '../diagnostics.js';
import { createEntityHistory } from '../entity-history.js';
import { getRuntimeTransportDiagnostics } from '../instrument-runtime-transport.js';

import type {
  OntahiDevtoolsConsoleConfiguration,
  OntahiDevtoolsConsoleOptions,
} from './console-panel.js';
import { DevtoolsPanel } from './devtools-panel.js';
import { styles } from './devtools-styles.js';
import { OntahiMark } from './ontahi-mark.js';
import { defaultDevtoolsPanelHeight } from './panel-resizer.js';

export type OntahiDevtoolsProps = {
  readonly clientCache?: GraphClientCache;
  readonly console?: OntahiDevtoolsConsoleConfiguration | false;
  readonly diagnostics?: OntahiDiagnostics;
  readonly initiallyOpen?: boolean;
  readonly openPreferenceKey?: string;
  readonly applicationSettings?: ReactNode;
  readonly runtimeTransport?: RuntimeTransport<any>;
  readonly runtimeActivityTransport?: RuntimeTransport;
  readonly runtimeTopologyTransport?: RuntimeTransport;
};

export const OntahiDevtools = ({
  console,
  clientCache,
  diagnostics,
  initiallyOpen = false,
  openPreferenceKey,
  applicationSettings,
  runtimeTransport,
  runtimeActivityTransport,
  runtimeTopologyTransport,
}: OntahiDevtoolsProps) => {
  const clientContext = useOntahiClientContext();
  const resolvedRuntimeTransport = runtimeTransport ?? clientContext?.runtimeTransport;
  const resolvedClientCache = clientCache ?? clientContext?.clientCache;
  const resolvedConsole = useMemo<OntahiDevtoolsConsoleOptions | undefined>(() => {
    if (console === false) return undefined;
    const entities = console?.entities ?? clientContext?.application?.entities;
    if (!entities) return undefined;
    return {
      ...console,
      entities,
      identity: console?.identity ?? clientContext?.identity,
    };
  }, [clientContext?.application?.entities, clientContext?.identity, console]);
  const resolvedDiagnostics =
    diagnostics ??
    (resolvedRuntimeTransport
      ? getRuntimeTransportDiagnostics(resolvedRuntimeTransport)
      : undefined);
  const history = useMemo(
    () => (resolvedClientCache ? createEntityHistory(resolvedClientCache) : undefined),
    [resolvedClientCache],
  );
  useEffect(() => () => history?.dispose(), [history]);
  const [open, setOpen] = useState(() => {
    if (!openPreferenceKey) return initiallyOpen;
    try {
      const saved = globalThis.localStorage?.getItem(openPreferenceKey);
      return saved === 'open' || (saved !== 'closed' && initiallyOpen);
    } catch {
      return initiallyOpen;
    }
  });
  const updateOpen = (next: boolean) => {
    setOpen(next);
    if (!openPreferenceKey) return;
    try {
      globalThis.localStorage?.setItem(openPreferenceKey, next ? 'open' : 'closed');
    } catch {
      // Opening the panel still works when storage is unavailable.
    }
  };
  const [height, setHeight] = useState(defaultDevtoolsPanelHeight);
  if (!resolvedDiagnostics) return null;
  return open ? (
    <DevtoolsPanel
      history={history}
      clientCache={resolvedClientCache}
      consoleOptions={resolvedConsole}
      applicationSettings={applicationSettings}
      diagnostics={resolvedDiagnostics}
      runtimeTransport={resolvedRuntimeTransport}
      runtimeActivityTransport={runtimeActivityTransport}
      runtimeTopologyTransport={runtimeTopologyTransport}
      height={height}
      resize={setHeight}
      close={() => updateOpen(false)}
    />
  ) : (
    <button
      type='button'
      style={styles.launcher}
      onClick={() => updateOpen(true)}
      aria-label='Open Ontahí Devtools'
      title='Open Ontahí Devtools'
    >
      <OntahiMark />
    </button>
  );
};
