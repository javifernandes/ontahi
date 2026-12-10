'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';

import { transportSettingsStyles as styles } from './transport-settings-styles.js';

type SettingsChoiceOption = {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly disabled?: boolean;
};

export const SettingsChoice = ({
  label,
  value,
  options,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly options: readonly SettingsChoiceOption[];
  readonly onChange: (value: string) => void;
}) => {
  const selectedIndex = Math.max(
    0,
    options.findIndex(option => option.id === value),
  );
  const selected = options[selectedIndex]!;
  const selectable = options.flatMap((option, index) => (option.disabled ? [] : [index]));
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
      popup.style.bottom = placeAbove ? `${window.innerHeight - anchor.top + 5}px` : 'auto';
      popup.style.top = placeAbove ? 'auto' : `${anchor.bottom + 5}px`;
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
    onChange(id);
    setActive(undefined);
    trigger.current?.focus();
  };

  return (
    <div ref={root} style={styles.variantPicker}>
      <button
        ref={trigger}
        type='button'
        role='combobox'
        aria-label={label}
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
              const position = selectable.indexOf(active ?? selectedIndex);
              setActive(
                active === undefined
                  ? selectedIndex
                  : selectable[(position + step + selectable.length) % selectable.length],
              );
              break;
            }
            case 'Home':
            case 'End':
              if (open) {
                event.preventDefault();
                setActive(event.key === 'Home' ? selectable[0] : selectable[selectable.length - 1]);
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
        <div ref={menu} id={listId} role='listbox' aria-label={label} style={styles.variantMenu}>
          {options.map((option, index) => (
            <button
              type='button'
              tabIndex={-1}
              id={`${listId}-${index}`}
              key={option.id}
              role='option'
              aria-selected={index === selectedIndex}
              disabled={option.disabled}
              style={{
                ...styles.variantOption,
                ...(index === active ? styles.variantOptionActive : {}),
                ...(option.disabled ? { opacity: 0.5, cursor: 'not-allowed' } : {}),
              }}
              onMouseDown={event => event.preventDefault()}
              onPointerMove={() => {
                if (!option.disabled) setActive(index);
              }}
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
                {option.description ? (
                  <code style={styles.capability}>{option.description}</code>
                ) : null}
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
  );
};
