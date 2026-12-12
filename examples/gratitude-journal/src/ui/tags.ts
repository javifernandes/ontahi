import { createEntityRef } from '@ontahi/core';

import { Gratitude } from '../entities/gratitude.js';
import { Tag } from '../entities/tag.js';

export const renderTagControls = ({
  id,
  tags,
  draft,
  change,
}: {
  id: string;
  tags: readonly { id: string; label: string }[];
  draft?: string;
  change: (
    button: HTMLButtonElement,
    operation: string,
    input: object,
    onSaved?: () => void,
  ) => Promise<void>;
}) => {
  const gratitude = createEntityRef(Gratitude, { id });
  const chips = document.createElement('div');
  for (const { id, label } of tags) {
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = `${label} ×`;
    remove.setAttribute('aria-label', `Quitar etiqueta ${label}`);
    remove.addEventListener(
      'click',
      () =>
        void change(remove, 'Tag.remove', {
          gratitude,
          tag: createEntityRef(Tag, { id }),
        }),
    );
    chips.append(remove);
  }

  const form = document.createElement('form');
  const input = document.createElement('input');
  input.id = `tag-${id}`;
  input.setAttribute('list', 'known-tags');
  input.maxLength = 40;
  input.required = true;
  input.value = draft ?? '';
  const label = document.createElement('label');
  label.htmlFor = input.id;
  label.textContent = 'Crear o reutilizar una etiqueta';
  const add = document.createElement('button');
  add.textContent = 'Agregar etiqueta';
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (add.disabled) return;
    const value = input.value;
    void change(add, 'Tag.add', { gratitude, label: value }, () => {
      const current = document.getElementById(input.id);
      if (current instanceof HTMLInputElement && current.value === value) current.value = '';
    });
  });
  form.append(label, input, add);
  return [chips, form];
};
