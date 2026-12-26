import { createWikiSectionGroups, sortWikiSections } from '@/modules/wiki/lib/wiki-grouping';
import { parseWikiMarkdownBlocks } from '@/modules/wiki/lib/wiki-search';
import type {
  WikiLocale,
  WikiSectionDefinition,
  WikiSectionDocument,
  WikiSectionId,
} from '@/modules/wiki/model/wiki-section-types';
import { createWikiContentBundle } from '@/modules/wiki/server/create-wiki-content-bundle';
import { loadWikiSectionDocuments } from '@/modules/wiki/server/load-wiki-documents';
import { wikiMarkdownParser } from '@/modules/wiki/server/parse-wiki-article';
import { routing } from '@/shared/i18n/routing';

import { formatEnglishHeading } from './lib/english-headings';

function createWikiCheckError(title: string, details: string[], suggestion?: string): Error {
  return new Error(
    [title, ...details, suggestion ? `suggestion: ${suggestion}` : null].filter(Boolean).join('\n'),
  );
}

interface WikiHeadingNode {
  type: string;
  name?: string | null;
  attributes?: { name?: string; value?: unknown }[];
  children?: WikiHeadingNode[];
}

const wikiTitleComponents = new Set(['Callout', 'Step', 'Card', 'Details', 'Definition', 'Tab']);

function getWikiComponentHeadings(content: string): string[] {
  const headings: string[] = [];
  const visit = (node: WikiHeadingNode) => {
    if (node.name && wikiTitleComponents.has(node.name)) {
      const attributes = node.attributes ?? [];
      const isCodeLabel =
        node.name === 'Definition' && attributes.some((attribute) => attribute.name === 'code');
      const title = attributes.find((attribute) => attribute.name === 'title')?.value;
      if (!isCodeLabel && typeof title === 'string') headings.push(title);
    }
    for (const child of node.children ?? []) visit(child);
  };
  visit(wikiMarkdownParser.parse(content));
  return headings;
}

function validateHeadings(locale: WikiLocale, document: WikiSectionDocument) {
  const { section, content, sourcePath } = document;
  const blocks = parseWikiMarkdownBlocks(section.id, content);
  const location = [`locale: ${locale}`, `section: ${section.id}`, `file: ${sourcePath}`];
  if (blocks.filter((block) => block.level === 1).length > 1) {
    throw createWikiCheckError(
      'Wiki body must not contain an extra level-1 heading',
      location,
      'Keep the title in the front matter and remove the manual level-1 heading.',
    );
  }
  if (!blocks.some((block) => block.level === 2)) {
    throw createWikiCheckError(
      'Wiki section must contain at least one level-2 heading',
      location,
      'Add at least one "##" subsection for the outline and navigation.',
    );
  }
  if (locale !== 'en') return;
  for (const heading of [
    section.label,
    section.groupLabel,
    ...blocks.map((block) => block.heading),
    ...getWikiComponentHeadings(content),
  ]) {
    const expected = formatEnglishHeading(heading);
    if (heading !== expected) {
      throw createWikiCheckError('English Wiki heading must use title case', [
        `file: ${sourcePath}`,
        `heading: ${heading}`,
        `expected: ${expected}`,
      ]);
    }
  }
}

function validateUniqueSectionOrder(
  locale: WikiLocale,
  wikiSections: WikiSectionDefinition[],
): void {
  const wikiSectionIdByOrder = new Map<number, WikiSectionId>();

  for (const wikiSection of wikiSections) {
    const existingSectionId = wikiSectionIdByOrder.get(wikiSection.order);
    if (!existingSectionId) {
      wikiSectionIdByOrder.set(wikiSection.order, wikiSection.id);
      continue;
    }

    throw createWikiCheckError(
      'Duplicate wiki section order',
      [
        `locale: ${locale}`,
        `order: ${wikiSection.order}`,
        `sections: ${existingSectionId}, ${wikiSection.id}`,
      ],
      'Give each section a unique "order" value in front matter.',
    );
  }
}

async function checkLocale(locale: WikiLocale) {
  const documents = await loadWikiSectionDocuments(locale, 'all');
  const sections = sortWikiSections(documents.map(({ section }) => section));
  for (const document of documents) validateHeadings(locale, document);
  validateUniqueSectionOrder(locale, sections);
  createWikiContentBundle(locale, documents);
  return {
    locale,
    groups: createWikiSectionGroups(sections).length,
    documents: new Map(documents.map((document) => [document.section.id, document])),
  };
}

const sharedFields = ['groupId', 'groupOrder', 'order', 'icon', 'access'] as const;

async function runWikiCheck() {
  const locales = await Promise.all(routing.locales.map(checkLocale));
  for (const { locale, documents, groups } of locales) {
    console.log(`[wiki:check] ${locale}: ${documents.size} sections across ${groups} groups`);
  }

  const [reference, ...translations] = locales;
  const ids = new Set(reference.documents.keys());
  for (const { locale, documents } of translations) {
    const missing = ids.difference(documents);
    const extra = new Set(documents.keys()).difference(ids);
    if (missing.size || extra.size) {
      const details: string[] = [];
      if (missing.size) details.push(`missing in ${locale}: ${[...missing].join(', ')}`);
      if (extra.size) details.push(`missing in ${reference.locale}: ${[...extra].join(', ')}`);
      throw createWikiCheckError(
        'Wiki locale parity mismatch',
        details,
        'Use the same section filenames in all locales.',
      );
    }
    for (const [id, original] of reference.documents) {
      const current = documents.get(id)!;
      const mismatches = sharedFields.filter(
        (field) => original.section[field] !== current.section[field],
      );
      if (!mismatches.length) continue;
      throw createWikiCheckError(
        'Cross-locale wiki metadata mismatch',
        [
          `section: ${id}`,
          `reference file: ${original.sourcePath}`,
          `current file: ${current.sourcePath}`,
          ...mismatches.map(
            (field) => `${field}: ${original.section[field]} vs ${current.section[field]}`,
          ),
        ],
        'Keep group directories, access, order and icon aligned across locales.',
      );
    }
  }
}

runWikiCheck().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[wiki:check] failed\n${message}`);
  process.exitCode = 1;
});
