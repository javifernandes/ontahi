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
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';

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
  const selectedIndex = Math.max(
    0,
    options.findIndex(option => option.id === value),
  );
  const selected = options[selectedIndex]!;
  const [active, setActive] = useState<number>();
  const listId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const open = active !== undefined;
  const menu = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const popup = menu.current;
    const button = trigger.current;
    if (!open || !popup || !button || typeof popup.showPopover !== 'function') return;
    popup.setAttribute('popover', 'manual');
    popup.showPopover();
    const align = () => {
      const anchor = button.getBoundingClientRect();
      const height = Math.min(popup.scrollHeight + 2, 200);
      const below = window.innerHeight - anchor.bottom - 10;
      const above = anchor.top - 10;
      const placeAbove = below < height && above > below;
      popup.style.position = 'fixed';
      popup.style.inset = 'auto';
      popup.style.margin = '0';
      popup.style.left = `${anchor.left}px`;
      popup.style.width = `${anchor.width}px`;
      popup.style.maxHeight = `${Math.min(height, placeAbove ? above : below)}px`;
      if (placeAbove) popup.style.bottom = `${window.innerHeight - anchor.top + 5}px`;
      else popup.style.top = `${anchor.bottom + 5}px`;
    };
    align();
    window.addEventListener('resize', align);
    window.addEventListener('scroll', align, true);
    return () => {
      window.removeEventListener('resize', align);
      window.removeEventListener('scroll', align, true);
      popup.hidePopover();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handlePointer = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) {
        setActive(undefined);
      }
    };
    document.addEventListener('pointerdown', handlePointer);
    return () => document.removeEventListener('pointerdown', handlePointer);
  }, [open]);

  const select = (id: string) => {
    const session = variantSession(transport);
    if (id) session.values.set(catalog.operationId, id);
    else session.values.delete(catalog.operationId);
    for (const listener of session.listeners) listener();
    setActive(undefined);
    trigger.current?.focus();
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
      <div ref={root} style={styles.variantPicker}>
        <button
          ref={trigger}
          type='button'
          role='combobox'
          aria-label={catalog.operationId}
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={open ? `${listId}-${active}` : undefined}
          style={{ ...styles.variantTrigger, ...(open ? styles.activePreset : {}) }}
          onClick={() => setActive(open ? undefined : selectedIndex)}
          onBlur={() => setActive(undefined)}
          onKeyDown={event => {
            switch (event.key) {
              case 'ArrowDown':
              case 'ArrowUp': {
                event.preventDefault();
                const step = event.key === 'ArrowDown' ? 1 : -1;
                setActive(
                  active === undefined
                    ? selectedIndex
                    : (active + step + options.length) % options.length,
                );
                break;
              }
              case 'Home':
              case 'End':
                if (open) {
                  event.preventDefault();
                  setActive(event.key === 'Home' ? 0 : options.length - 1);
                }
                break;
              case 'Enter':
              case ' ':
                if (active !== undefined) {
                  event.preventDefault();
                  select(options[active]!.id);
                }
                break;
              case 'Escape':
                if (open) {
                  event.preventDefault();
                  event.stopPropagation();
                  setActive(undefined);
                }
                break;
            }
          }}
        >
          <span style={styles.variantLabel}>{selected.label}</span>
          <span style={styles.variantChevron} aria-hidden='true' />
        </button>
        {open && (
          <div
            ref={menu}
            id={listId}
            role='listbox'
            aria-label={catalog.operationId}
            style={styles.variantMenu}
          >
            {options.map((option, index) => (
              <button
                type='button'
                tabIndex={-1}
                id={`${listId}-${index}`}
                key={option.id}
                role='option'
                aria-selected={index === selectedIndex}
                style={{
                  ...styles.variantOption,
                  ...(index === active ? styles.variantOptionActive : {}),
                }}
                onMouseDown={event => event.preventDefault()}
                onPointerMove={() => setActive(index)}
                onClick={() => select(option.id)}
                onKeyDown={event => {
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    setActive(undefined);
                    trigger.current?.focus();
                  }
                }}
              >
                <span style={styles.routeCopy}>
                  <strong style={styles.routeLabel}>{option.label}</strong>
                  <code style={styles.capability}>{option.description}</code>
                </span>
                {index === selectedIndex && (
                  <span style={styles.variantCheck} aria-hidden='true'>
                    ✓
                  </span>
                )}
              </button>
            ))}
          </div>
        )}
      </div>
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
