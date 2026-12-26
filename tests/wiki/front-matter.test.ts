import { test, vi } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  loadWikiSectionDocuments,
  WikiContentValidationError,
} from '@/modules/wiki/server/load-wiki-documents';

test('Wiki front matter parses YAML without exposing staff articles or consuming body separators', async () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'mikweb-wiki-'));
  using _cwd = vi.spyOn(process, 'cwd').mockReturnValue(directory.path);
  const group = join(directory.path, 'content/en/guides');
  const metadata = join(group, '_group.mdx');
  const article = join(group, 'start.mdx');
  await Bun.write(metadata, '---\nlabel: Guides\norder: 10\naccess: staff # internal\n---');
  await Bun.write(
    article,
    [
      '---',
      'title: "Guide: Start"',
      'description: >-',
      '  Line one',
      '  line two',
      '---',
      '## Details',
      '',
      '---',
      '',
      'End',
    ].join('\r\n'),
  );
  assert.deepEqual(await loadWikiSectionDocuments('en'), []);
  const [document] = await loadWikiSectionDocuments('en', 'staff');
  assert.equal(document.section.description, 'Line one line two');
  assert.equal(document.section.order, 10);
  assert.equal(document.section.icon, 'Home');
  assert.equal(document.content, '# Guide: Start\n\n## Details\n\n---\n\nEnd');

  for (const invalid of ['acess: staff', 'access: unknown', 'access: [']) {
    await Bun.write(metadata, `---\nlabel: Guides\norder: 10\n${invalid}\n---`);
    await assert.rejects(
      loadWikiSectionDocuments('en'),
      (error) => error instanceof WikiContentValidationError && error.message.includes(metadata),
    );
  }
});
