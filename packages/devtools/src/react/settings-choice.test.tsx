import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SettingsChoice } from './settings-choice.js';

const renderChoice = () => {
  const onChange = vi.fn();
  render(
    <>
      <SettingsChoice
        label='Transport'
        value='http'
        options={[
          { id: 'http', label: 'HTTP', description: 'Polling' },
          { id: 'custom', label: 'Custom', disabled: true },
          { id: 'ws', label: 'WebSocket' },
        ]}
        onChange={onChange}
      />
      <button type='button'>Outside</button>
    </>,
  );
  return { trigger: screen.getByRole('combobox', { name: 'Transport' }), onChange };
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('SettingsChoice', () => {
  it('positions a native popover below or above the trigger and updates it on scroll and resize', () => {
    const originalShow = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'showPopover');
    const originalHide = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'hidePopover');
    const show = vi.fn(function (this: HTMLElement) {
      this.style.display = 'block';
    });
    const hide = vi.fn();
    Object.defineProperties(HTMLElement.prototype, {
      showPopover: { configurable: true, value: show },
      hidePopover: { configurable: true, value: hide },
    });
    try {
      const { trigger, onChange } = renderChoice();
      const viewport = document.defaultView!;
      const bounds = vi.spyOn(trigger, 'getBoundingClientRect');
      bounds.mockReturnValue(new DOMRect(40, 36, 150, 30));
      vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(180);

      fireEvent.click(trigger);
      const listbox = screen.getByRole('listbox');
      expect(show).toHaveBeenCalledOnce();
      expect(listbox.style.top).toBe('71px');
      expect(listbox.style.width).toBe('150px');

      bounds.mockReturnValue(new DOMRect(80, viewport.innerHeight - 45, 200, 30));
      fireEvent.scroll(viewport);
      expect(listbox.style.bottom).toBe('50px');
      expect(listbox.style.top).toBe('auto');

      bounds.mockReturnValue(new DOMRect(90, 10, 160, 30));
      fireEvent.resize(viewport);
      expect(listbox.style.bottom).toBe('auto');
      expect(listbox.style.left).toBe('90px');

      fireEvent.pointerDown(screen.getByRole('option', { name: 'WebSocket' }));
      expect(screen.queryByRole('listbox')).toBe(listbox);
      fireEvent.pointerDown(screen.getByRole('button', { name: 'Outside' }));
      expect(screen.queryByRole('listbox')).toBeNull();
      expect(hide).toHaveBeenCalledOnce();
      expect(onChange).not.toHaveBeenCalled();
    } finally {
      cleanup();
      if (originalShow) Object.defineProperty(HTMLElement.prototype, 'showPopover', originalShow);
      else Reflect.deleteProperty(HTMLElement.prototype, 'showPopover');
      if (originalHide) Object.defineProperty(HTMLElement.prototype, 'hidePopover', originalHide);
      else Reflect.deleteProperty(HTMLElement.prototype, 'hidePopover');
    }
  });

  it('skips disabled options in both directions and returns focus after selecting', () => {
    const { trigger, onChange } = renderChoice();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const webSocket = screen.getByRole('option', { name: 'WebSocket' });
    expect(trigger.getAttribute('aria-activedescendant')).toBe(webSocket.id);
    fireEvent.keyDown(trigger, { key: 'ArrowUp' });
    const http = screen.getByRole('option', { name: /^HTTP/ });
    expect(trigger.getAttribute('aria-activedescendant')).toBe(http.id);
    fireEvent.pointerMove(webSocket);
    fireEvent.mouseDown(webSocket);
    fireEvent.keyDown(trigger, { key: ' ' });
    expect(onChange).toHaveBeenCalledWith('ws');
    expect(document.activeElement).toBe(trigger);
    expect(screen.queryByRole('listbox')).toBeNull();

    fireEvent.click(trigger);
    fireEvent.blur(trigger);
    expect(screen.queryByRole('listbox')).toBeNull();

    fireEvent.click(trigger);
    const option = screen.getByRole('option', { name: 'WebSocket' });
    fireEvent.keyDown(option, { key: 'Escape' });
    expect(document.activeElement).toBe(trigger);
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onChange).toHaveBeenCalledOnce();
  });
});
