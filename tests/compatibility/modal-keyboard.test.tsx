// @vitest-environment happy-dom

import assert from 'node:assert/strict';

import { useRef } from 'react';
import { createPortal } from 'react-dom';

import { useModalInteraction } from '@/shared/hooks/use-modal-interaction';

import { test } from '../support/dom-test';

function Dialog({ onClose, nested = false }: { onClose: () => void; nested?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useModalInteraction(ref, true, onClose);
  return createPortal(
    <dialog ref={ref} open tabIndex={-1} data-nested={nested}>
      <input aria-label="Name" />
      <input
        aria-label="Combobox"
        onKeyDown={(event) => {
          if (event.key === 'Escape') event.preventDefault();
        }}
      />
    </dialog>,
    document.body,
  );
}

test('dialog Escape respects composition and a child control that already handled the key', async ({
  view,
}) => {
  let closed = 0;
  await view.render(<Dialog onClose={() => closed++} />);
  const inputs = document.querySelectorAll('dialog input');
  const key = (
    target: Element,
    options: Pick<KeyboardEventInit, 'isComposing' | 'keyCode'> = {},
  ) => {
    const event = new window.KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
      ...options,
    });
    target.dispatchEvent(event);
    return event;
  };
  assert.equal(key(inputs[0], { isComposing: true }).defaultPrevented, false);
  assert.equal(key(inputs[0], { keyCode: 229 }).defaultPrevented, false);
  key(inputs[1]);
  assert.equal(closed, 0);
  assert.equal(key(inputs[0]).defaultPrevented, true);
  assert.equal(closed, 1);
});

test('Escape only reaches the active dialog when another dialog is inert behind it', async ({
  view,
}) => {
  const closed: string[] = [];
  const render = (nested: boolean) =>
    view.render(
      <>
        <Dialog onClose={() => closed.push('parent')} />
        {nested ? <Dialog nested onClose={() => closed.push('child')} /> : null}
      </>,
    );
  await render(false);
  await render(true);
  document.querySelector('[data-nested="true"]')?.dispatchEvent(
    new window.KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    }),
  );
  assert.deepEqual(closed, ['child']);
  await render(false);
  assert.equal(document.querySelector('dialog')?.inert, false);
  assert.equal(document.documentElement.style.overflow, 'hidden');
  await view.render(null);
  assert.deepEqual(closed, ['child']);
});
