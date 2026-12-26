// @vitest-environment happy-dom

import assert from 'node:assert/strict';

import { act, useRef, useState } from 'react';

import { useMobileNavigation } from '@/site/header/model/use-mobile-navigation';

import { test } from '../support/dom-test';

function Menu() {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  useMobileNavigation(surface, opener, open, () => setOpen(false));
  return (
    <>
      <button ref={opener} onClick={() => setOpen(true)}>
        Menu
      </button>
      <div ref={surface} inert={!open}>
        <a href="/wiki">Wiki</a>
      </div>
      <input />
    </>
  );
}

test('mobile navigation releases Escape on close and respects focus outside the menu', async ({
  view,
}) => {
  await view.render(<Menu />);
  const opener = view.container.querySelector('button')!;
  const link = view.container.querySelector('a')!;
  const outside = view.container.querySelector('input')!;
  const escape = () => new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });

  await act(async () => opener.click());
  assert.equal(document.activeElement, link);
  const close = escape();
  await act(async () => {
    document.dispatchEvent(close);
  });
  assert.equal(close.defaultPrevented, true);
  assert.equal(document.activeElement, opener);
  assert.equal(document.dispatchEvent(escape()), true);

  await act(async () => opener.click());
  assert.equal(document.activeElement, link);
  await act(async () => outside.focus());
  assert.equal(document.activeElement, outside);
  assert.equal(document.dispatchEvent(escape()), true);
});
