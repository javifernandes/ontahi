'use client';

import {
  createRuntimeProtocolRequest,
  isRuntimeProtocolError,
  parseRuntimeProtocolResponse,
  parseRuntimeVariantCatalogs,
  runtimeVariantsListRequest,
  type RuntimeContextVariantCatalog,
  type RuntimeTransport,
} from '@ontahi/core/runtime/protocol';
import { useEffect, useState, useSyncExternalStore } from 'react';

import { SettingsChoice } from './settings-choice.js';
import { SettingsHeader } from './settings-header.js';
import { transportSettingsStyles as styles } from './transport-settings-styles.js';

let discoverySequence = 0;

const sessions = new WeakMap<
  RuntimeTransport<any>,
  {
    values: Map<string, string>;
    listeners: Set<() => void>;
  }
>();

const variantSession = (transport: RuntimeTransport<any>) => {
  const existing = sessions.get(transport);
  if (existing) return existing;
  const session = { values: new Map<string, string>(), listeners: new Set<() => void>() };
  sessions.set(transport, session);
  return session;
};

export const useRuntimeContextVariant = (transport: RuntimeTransport<any>, operationId: string) => {
  const session = variantSession(transport);
  return useSyncExternalStore(
    listener => {
      session.listeners.add(listener);
      return () => {
        session.listeners.delete(listener);
      };
    },
    () => session.values.get(operationId),
    () => undefined,
  );
};

const ContextVariantChoice = ({
  catalog,
  transport,
}: {
  catalog: RuntimeContextVariantCatalog;
  transport: RuntimeTransport<any>;
}) => {
  const value = useRuntimeContextVariant(transport, catalog.operationId) ?? '';
  const options = [
    { id: '', label: 'Runtime default', description: catalog.defaultVariant },
    ...catalog.options.map(option => ({ ...option, description: option.id })),
  ];
  const select = (id: string) => {
    const session = variantSession(transport);
    if (id) session.values.set(catalog.operationId, id);
    else session.values.delete(catalog.operationId);
    for (const listener of session.listeners) listener();
  };
  return (
    <div style={styles.route}>
      <span style={styles.routeIcon} aria-hidden='true'>
        Var
      </span>
      <span style={styles.routeCopy}>
        <strong style={styles.routeLabel}>Context variant</strong>
        <code style={styles.capability}>{catalog.operationId}</code>
      </span>
      <SettingsChoice
        label={catalog.operationId}
        value={value}
        options={options}
        onChange={select}
      />
    </div>
  );
};

export const ContextVariantSettings = ({ transport }: { transport?: RuntimeTransport<any> }) => {
  const [catalogs, setCatalogs] = useState<
    readonly RuntimeContextVariantCatalog[] | 'unsupported' | 'unreachable'
  >();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!transport) return;
    let active = true;
    setCatalogs(undefined);
    const request = createRuntimeProtocolRequest({
      id:
        globalThis.crypto?.randomUUID?.() ??
        `runtime-variants-${Date.now()}-${++discoverySequence}`,
      family: 'runtime.variants',
      body: runtimeVariantsListRequest,
    });
    void Promise.resolve()
      .then(() => transport.request(request))
      .then(value => {
        if (!active) return;
        const reply = parseRuntimeProtocolResponse(value, request);
        if (!reply.success) {
          setCatalogs('unreachable');
        } else if (isRuntimeProtocolError(reply.response)) {
          const code = reply.response.error.code;
          setCatalogs(
            code === 'unknown_family' || code === 'family_unavailable'
              ? 'unsupported'
              : 'unreachable',
          );
        } else {
          setCatalogs(parseRuntimeVariantCatalogs(reply.response.body) ?? 'unreachable');
        }
      })
      .catch(() => {
        if (active) setCatalogs('unreachable');
      });
    return () => {
      active = false;
    };
  }, [transport, attempt]);

  return (
    <div style={styles.root}>
      <SettingsHeader
        title='Runtime variants'
        description='Choose a context override for this tab. Activity shows the variant that ran.'
      />
      {!transport || catalogs === 'unsupported' ? (
        <p role='status' style={styles.description}>
          The connected runtime does not support variant discovery.
        </p>
      ) : catalogs === 'unreachable' ? (
        <div style={styles.presets}>
          <p role='status' style={styles.description}>
            Could not load variants from the runtime.
          </p>
          <button
            type='button'
            style={styles.preset}
            onClick={() => setAttempt(value => value + 1)}
          >
            Retry
          </button>
        </div>
      ) : !catalogs ? (
        <p role='status' style={styles.description}>
          Loading variants…
        </p>
      ) : catalogs.length === 0 ? (
        <p role='status' style={styles.description}>
          No variants are available to this session.
        </p>
      ) : (
        <div style={styles.routeGrid}>
          {catalogs.map(catalog => (
            <ContextVariantChoice
              key={catalog.operationId}
              catalog={catalog}
              transport={transport}
            />
          ))}
        </div>
      )}
    </div>
  );
};
