import { describe, expect, it } from 'vitest';

import {
  analyzeConsoleDocument,
  completeConsoleDocument,
  convertConsoleDocument,
} from '../index.js';
import type { ConsoleLanguageApplicationReflection } from '../model/contracts.js';

const application: ConsoleLanguageApplicationReflection = {
  entities: [
    {
      name: 'TodoList',
      fields: [
        { name: 'id', type: 'id', nullable: false },
        { name: 'name', type: 'string', nullable: false },
      ],
      relations: [],
    },
  ],
  commands: [
    {
      entityName: 'TodoList',
      actions: ['create', 'update', 'delete'],
      selectionActions: ['update', 'delete'],
    },
  ],
  operations: [
    {
      id: 'TodoList.createList',
      entityName: 'TodoList',
      name: 'createList',
      input: {
        kind: 'object',
        role: 'object',
        fields: {
          name: { kind: 'scalar', type: 'string' },
          parent: {
            kind: 'entity-ref',
            entityName: 'TodoList',
            identity: { name: 'refById', fields: ['id'] },
          },
        },
        unknownKeys: 'strip',
      },
    },
    {
      id: 'TodoList.clear',
      entityName: 'TodoList',
      name: 'clear',
      input: { kind: 'void' },
    },
    {
      id: 'TodoList.refresh',
      entityName: 'TodoList',
      name: 'refresh',
    },
    {
      id: 'TodoList.batch',
      entityName: 'TodoList',
      name: 'batch',
      input: {
        kind: 'object',
        role: 'object',
        unknownKeys: 'strip',
        fields: {
          parents: {
            kind: 'array',
            item: {
              kind: 'named',
              name: 'Parent',
              item: { kind: 'entity-ref', entityName: 'TodoList' },
            },
          },
          details: {
            kind: 'record',
            value: { kind: 'scalar', type: 'json' },
          },
          labels: { kind: 'array', item: { kind: 'scalar', type: 'string' } },
        },
      },
    },
  ],
};

const affordedApplication: ConsoleLanguageApplicationReflection = {
  entities: [
    {
      name: 'Document',
      fields: [
        { name: 'id', type: 'id', nullable: false },
        { name: 'title', type: 'string', nullable: false },
        { name: 'note', type: 'string', nullable: false },
        { name: 'archivedAt', type: 'string', nullable: true },
        { name: 'published', type: 'boolean', nullable: false },
        { name: 'secret', type: 'string', nullable: false },
      ],
    },
  ],
  commands: [
    {
      entityName: 'Document',
      actions: ['create', 'update', 'delete'],
      selectionActions: ['update', 'delete'],
      affordances: [
        {
          kind: 'entity-mutation-affordance',
          entityName: 'Document',
          action: 'create',
          values: {
            kind: 'object',
            role: 'object',
            unknownKeys: 'strict',
            fields: {
              title: {
                kind: 'scalar',
                type: 'string',
                field: { source: 'caller-required', nullable: false },
              },
              note: {
                kind: 'optional',
                item: { kind: 'scalar', type: 'string' },
                field: { source: 'caller-optional', nullable: false },
              },
              archivedAt: {
                kind: 'nullable',
                item: { kind: 'scalar', type: 'string' },
                field: { source: 'caller-required', nullable: true },
              },
              published: {
                kind: 'default',
                item: { kind: 'scalar', type: 'boolean' },
                defaultValue: false,
                field: { source: 'defaulted', nullable: false },
              },
            },
          },
        },
        {
          kind: 'entity-mutation-affordance',
          entityName: 'Document',
          action: 'update',
          target: {
            exact: {
              reference: { kind: 'entity-ref', entityName: 'Document' },
              locator: {
                kind: 'object',
                role: 'object',
                unknownKeys: 'strict',
                fields: { id: { kind: 'scalar', type: 'id' } },
              },
            },
            selection: {
              fields: {
                title: { schema: { kind: 'scalar', type: 'string' }, operators: ['eq'] },
              },
            },
          },
          values: {
            kind: 'object',
            role: 'object',
            unknownKeys: 'strict',
            fields: { title: { kind: 'scalar', type: 'string' } },
          },
        },
        {
          kind: 'entity-mutation-affordance',
          entityName: 'Document',
          action: 'delete',
          target: {
            exact: {
              reference: { kind: 'entity-ref', entityName: 'Document' },
              locator: {
                kind: 'object',
                role: 'object',
                unknownKeys: 'strict',
                fields: { id: { kind: 'scalar', type: 'id' } },
              },
            },
            selection: {
              fields: {
                title: { schema: { kind: 'scalar', type: 'string' }, operators: ['eq'] },
              },
            },
          },
        },
      ],
    },
  ],
};

const relationshipApplication: ConsoleLanguageApplicationReflection = {
  entities: ['TodoList', 'TodoItem', 'Tag', 'Student', 'Course'].map(name => ({
    name,
    fields: [{ name: 'id', type: 'id', nullable: false }],
  })),
  commands: [
    {
      entityName: 'Student',
      actions: [],
      relationshipAffordances: [
        {
          kind: 'relationship-command-affordance',
          relationKind: 'direct',
          relation: {
            sourceEntityName: 'Student',
            fieldName: 'course',
            targetEntityName: 'Course',
          },
          actions: ['link', 'unlink'],
          source: {
            entityName: 'Student',
            locator: {
              kind: 'object',
              role: 'object',
              unknownKeys: 'strict',
              fields: { id: { kind: 'scalar', type: 'id' } },
            },
          },
          target: {
            entityName: 'Course',
            locator: {
              kind: 'object',
              role: 'object',
              unknownKeys: 'strict',
              fields: { id: { kind: 'scalar', type: 'id' } },
            },
          },
          precondition: true,
        },
      ],
    },
    {
      entityName: 'TodoItem',
      actions: [],
      relationshipAffordances: [
        {
          kind: 'relationship-command-affordance',
          relationKind: 'many-to-many',
          relation: {
            sourceEntityName: 'TodoItem',
            relationName: 'tags',
            targetEntityName: 'Tag',
            cardinality: 'many-to-many',
          },
          actions: ['link', 'unlink'],
          source: {
            entityName: 'TodoItem',
            locator: {
              kind: 'object',
              role: 'object',
              unknownKeys: 'strict',
              fields: { id: { kind: 'scalar', type: 'id' } },
            },
          },
          target: {
            entityName: 'Tag',
            locator: {
              kind: 'object',
              role: 'object',
              unknownKeys: 'strict',
              fields: { id: { kind: 'scalar', type: 'id' } },
            },
          },
        },
      ],
    },
    {
      entityName: 'TodoList',
      actions: [],
      relationshipAffordances: [
        {
          kind: 'relationship-command-affordance',
          relationKind: 'ordered',
          relation: {
            sourceEntityName: 'TodoList',
            relationName: 'items',
            targetEntityName: 'TodoItem',
            cardinality: 'ordered-many',
          },
          actions: ['move'],
          source: {
            entityName: 'TodoList',
            locator: {
              kind: 'object',
              role: 'object',
              unknownKeys: 'strict',
              fields: { id: { kind: 'scalar', type: 'id' } },
            },
          },
          member: {
            entityName: 'TodoItem',
            locator: {
              kind: 'object',
              role: 'object',
              unknownKeys: 'strict',
              fields: { id: { kind: 'scalar', type: 'id' } },
            },
          },
          placements: ['before', 'after', 'start', 'end'],
          precondition: true,
        },
      ],
    },
  ],
};

describe('Console actions', () => {
  it.each(['ts', 'declarative'] as const)(
    'lowers reflected Relationship Commands in the %s dialect',
    dialect => {
      expect(completeConsoleDocument('a', 1, relationshipApplication, { dialect }).items).toEqual([
        expect.objectContaining({ label: 'attach' }),
      ]);
      expect(
        analyzeConsoleDocument(
          'attach TodoItem { id: "item-1" } tags Tag { id: "tag-1" }',
          relationshipApplication,
          { dialect },
        ).execution,
      ).toMatchObject({
        family: 'graph.command',
        body: {
          version: 1,
          command: {
            kind: 'many-to-many-relationship-command',
            action: 'link',
            relation: { relationName: 'tags' },
          },
        },
      });
      expect(
        analyzeConsoleDocument(
          'detach Student { id: "student-1" } course Course { id: "course-1" }',
          relationshipApplication,
          { dialect },
        ).execution,
      ).toMatchObject({
        family: 'graph.command',
        body: {
          version: 1,
          command: {
            kind: 'relationship-command',
            action: 'unlink',
            relation: { fieldName: 'course' },
            source: { locator: { id: 'student-1' } },
            target: { locator: { id: 'course-1' } },
          },
        },
      });
      expect(
        analyzeConsoleDocument(
          'detach TodoItem { id: "item-1" } tags Tag { id: "tag-1" }',
          relationshipApplication,
          { dialect },
        ).execution,
      ).toMatchObject({
        body: { command: { kind: 'many-to-many-relationship-command', action: 'unlink' } },
      });
      expect(
        analyzeConsoleDocument(
          'move TodoList { id: "list-1" } items TodoItem { id: "item-2" } before TodoItem { id: "item-1" }',
          relationshipApplication,
          { dialect },
        ).execution,
      ).toMatchObject({
        family: 'graph.command',
        body: {
          version: 2,
          command: {
            kind: 'ordered-relationship-command',
            relation: { relationName: 'items' },
            position: { before: { locator: { id: 'item-1' } } },
          },
        },
      });
      expect(
        analyzeConsoleDocument(
          'move TodoList { id: "list-1" } items TodoItem { id: "item-2" } at end',
          relationshipApplication,
          { dialect },
        ).execution,
      ).toMatchObject({
        body: { version: 2, command: { position: { at: 'end' } } },
      });
    },
  );

  it.each(['ts', 'declarative'] as const)(
    'completes Relationship Commands progressively in the %s dialect',
    dialect => {
      const labels = (source: string) =>
        completeConsoleDocument(source, source.length, relationshipApplication, { dialect }).items;

      expect(labels('attach ').map(item => item.label)).toEqual(['Student', 'TodoItem']);
      expect(labels('attach TodoItem ')).toEqual([
        expect.objectContaining({ label: '{…}', apply: '{ id: "" }' }),
      ]);
      expect(labels('attach TodoItem { id: "item-1" } ')).toEqual([
        expect.objectContaining({ label: 'tags', apply: 'tags ' }),
      ]);
      expect(labels('attach TodoItem { id: "item-1" } tags ')).toEqual([
        expect.objectContaining({ label: 'Tag', apply: 'Tag ' }),
      ]);
      expect(labels('attach TodoItem { id: "item-1" } tags Tag ')).toEqual([
        expect.objectContaining({ label: '{…}', apply: '{ id: "" }' }),
      ]);
      expect(
        labels('move TodoList { id: "list-1" } items TodoItem { id: "item-2" } ').map(
          item => item.label,
        ),
      ).toEqual(['before', 'after', 'at start', 'at end']);
      expect(
        labels('move TodoList { id: "list-1" } items TodoItem { id: "item-2" } before '),
      ).toEqual([expect.objectContaining({ label: 'TodoItem', apply: 'TodoItem ' })]);
    },
  );

  it.each([
    'attach',
    'attach ',
    'attach TodoItem ',
    'attach TodoItem { id: "item-1" } ',
    'attach TodoItem { id: "item-1" } tags ',
    'attach TodoItem { id: "item-1" } tags Tag ',
    'move TodoList { id: "list-1" } items TodoItem { id: "item-2" } before ',
  ])('does not report semantic errors while authoring a Relationship Command: %s', source => {
    expect(analyzeConsoleDocument(source, relationshipApplication).semanticDiagnostics).toEqual([]);
  });

  it.each([
    'attach TodoItem { id: "item-1" } tags Tag { id: }',
    'move TodoList { id: "list-1" } items TodoItem { id: "item-2" } before TodoItem { id: }',
  ])('reports a malformed Relationship Command endpoint locator: %s', source => {
    const analysis = analyzeConsoleDocument(source, relationshipApplication);
    expect(analysis.syntaxDiagnostics).not.toHaveLength(0);
    expect(analysis.execution).toBeUndefined();
  });

  it.each([
    [
      'ts',
      'TodoList.ref({ id: "list-later" }).items.move(TodoItem.ref({ id: "arv|" }), { after: TodoItem.ref({ id: "por|" }) })',
    ],
    [
      'declarative',
      'move TodoList { id: "list-later" } items TodoItem { id: "arv|" } after TodoItem { id: "por|" }',
    ],
  ] as const)('scopes member and anchor completion to the list in %s', (dialect, marked) => {
    const [source, member, anchor] = marked.split('|');
    const document = source! + member! + anchor!;
    for (const [cursor, query] of [
      [source!.length, 'arv'],
      [source!.length + member!.length, 'por'],
    ] as const) {
      expect(
        completeConsoleDocument(document, cursor, relationshipApplication, { dialect })
          .referenceValue,
      ).toEqual({
        entityName: 'TodoItem',
        locatorField: 'id',
        query,
        relationScope: {
          entityName: 'TodoList',
          relationName: 'items',
          locator: { id: 'list-later' },
        },
      });
    }
  });

  it('offers the ordered relationship and move after a TS reference', () => {
    for (const [source, expected] of [
      ['TodoList.ref({ id: "list-later" }).ite', 'items'],
      ['TodoList.ref({ id: "list-later" }).items.mo', 'move'],
    ] as const) {
      expect(
        completeConsoleDocument(source, source.length, relationshipApplication, { dialect: 'ts' })
          .items,
      ).toContainEqual(expect.objectContaining({ label: expected }));
    }
  });

  it('completes TS move members and placements as the command is typed', () => {
    const move = 'TodoList.ref({ id: "list-later" }).items.move(';
    const member = 'TodoItem.ref({ id: "arvejas" })';
    const complete = (source: string) =>
      completeConsoleDocument(source, source.length, relationshipApplication, { dialect: 'ts' })
        .items;
    const item = expect.objectContaining({ label: 'TodoItem', apply: 'TodoItem.ref({ id: "" })' });

    expect(complete(move)).toEqual([item]);
    expect(complete(`${move}${member}, {`).map(option => option.apply)).toEqual([
      'before: ',
      'after: ',
      'at: "start"',
      'at: "end"',
    ]);
    expect(complete(`${move}${member}, { before: `)).toEqual([item]);
    expect(complete(`${move}${member}, { after: `)).toEqual([item]);
    expect(complete(`${move}${member}, { at: "end" })`)).toEqual([]);
  });

  it.each(['|"side"', '"s|"', '|', '"|end"'])(
    'replaces only the at value while editing %s',
    marked => {
      const before =
        'TodoList.ref({ id: "list-later" }).items.move(TodoItem.ref({ id: "item" }), { at: ';
      const document = `${before}${marked.replaceAll('|', '')} })`;
      const position = before.length + marked.indexOf('|');
      const completion = completeConsoleDocument(document, position, relationshipApplication, {
        dialect: 'ts',
      });
      const candidate = completion.items.find(item => item.label === 'start');
      expect(candidate?.apply).toBe('"start"');
      expect(
        document.slice(0, completion.from) + candidate!.apply + document.slice(completion.to),
      ).toBe(`${before}"start" })`);
    },
  );

  it('does not interpret relation prefixes inside member reference values', () => {
    const marked =
      'TodoList.ref({ id: "list-later" }).items.move(TodoItem.ref({ id: "x).ite|" }), { at: "end" })';
    const completion = completeConsoleDocument(
      marked.replaceAll('|', ''),
      marked.indexOf('|'),
      relationshipApplication,
      { dialect: 'ts' },
    );
    expect(completion.referenceValue).toMatchObject({
      entityName: 'TodoItem',
      query: 'x).ite',
      relationScope: { relationName: 'items', locator: { id: 'list-later' } },
    });
  });

  it.each([
    ['before: TodoItem.ref({ id: "anchor" })', { before: { locator: { id: 'anchor' } } }],
    ['at: "start"', { at: 'start' }],
    ['at: "end"', { at: 'end' }],
  ] as const)('lowers a chained TS move with %s', (placement, position) => {
    const source = `TodoList.ref({ id: "list-later" }).items.move(TodoItem.ref({ id: "item" }), { ${placement} })`;
    expect(
      analyzeConsoleDocument(source, relationshipApplication, { dialect: 'ts' }).execution,
    ).toMatchObject({ family: 'graph.command', body: { command: { position } } });
  });

  it.each([
    ['move TodoList { id: "La|" } items TodoItem { id: "item" } at end', 'TodoList', 'La'],
    ['attach TodoItem { id: "item" } tags Tag { id: "im|" }', 'Tag', 'im'],
  ] as const)(
    'completes locators with an independent identity in %s',
    (marked, entityName, query) => {
      const cursor = marked.indexOf('|');
      expect(
        completeConsoleDocument(marked.replaceAll('|', ''), cursor, relationshipApplication, {
          dialect: 'declarative',
        }).referenceValue,
      ).toEqual({ entityName, locatorField: 'id', query });
    },
  );

  it('does not look up ordered members when the source locator is malformed', () => {
    const marked = 'move TodoList { id: } items TodoItem { id: "arv|" } at end';
    const completion = completeConsoleDocument(
      marked.replaceAll('|', ''),
      marked.indexOf('|'),
      relationshipApplication,
      { dialect: 'declarative' },
    );
    expect(completion.referenceValue).toBeUndefined();
  });

  it.each([
    'TodoList.ref({ id: "list-later" }).unknown.mo',
    'TodoList.ref({ id: "list-later" }).items.notAMove',
    'TodoList.ref({ id: "list-later" }).unknown',
    'TodoItem.ref({ id: "item" }).tags.mo',
    'Other.ref({ id: "list-later" }).items.mo',
  ])('does not offer TS move for an unavailable relation or prefix: %s', source => {
    expect(
      completeConsoleDocument(source, source.length, relationshipApplication, {
        dialect: 'ts',
      }).items.map(item => item.label),
    ).not.toContain('move');
  });

  it.each([
    'move TodoList { id: "list-later" } items TodoItem { title: "arv|" } at end',
    'move TodoList { id: "list-later" } items TodoItem { id: "item" } after TodoItem { id: "anchor" } |',
    'attach TodoItem { id: "item" } tags Tag { id: "tag" } |',
  ])('only looks up locators at supported cursor positions: %s', marked => {
    const completion = completeConsoleDocument(
      marked.replaceAll('|', ''),
      marked.indexOf('|'),
      relationshipApplication,
      { dialect: 'declarative' },
    );
    expect(completion.referenceValue).toBeUndefined();
  });

  it('preserves Relationship Command intent when switching dialects', () => {
    const source =
      'move TodoList { id: "list-1" } items TodoItem { id: "item-2" } after TodoItem { id: "item-1" }';
    const converted = convertConsoleDocument(source, relationshipApplication, 'declarative');
    expect(converted).toBe(
      'move TodoList {"id":"list-1"} items TodoItem {"id":"item-2"} after TodoItem {"id":"item-1"}',
    );
    expect(
      analyzeConsoleDocument(converted!, relationshipApplication, { dialect: 'declarative' })
        .execution,
    ).toEqual(analyzeConsoleDocument(source, relationshipApplication).execution);

    expect(
      convertConsoleDocument(converted!, relationshipApplication, 'ts', {
        dialect: 'declarative',
      }),
    ).toBe(
      'TodoList.ref({"id":"list-1"}).items.move(TodoItem.ref({"id":"item-2"}), { after: TodoItem.ref({"id":"item-1"}) })',
    );
    for (const [command, sourceDialect, targetDialect] of [
      ['attach TodoItem { id: "item-1" } tags Tag { id: "tag-1" }', 'ts', 'declarative'],
      ['attach TodoItem { id: "item-1" } tags Tag { id: "tag-1" }', 'declarative', 'ts'],
      [
        'move TodoList { id: "list-1" } items TodoItem { id: "item-2" } at end',
        'ts',
        'declarative',
      ],
      [
        'move TodoList { id: "list-1" } items TodoItem { id: "item-2" } at start',
        'declarative',
        'ts',
      ],
    ] as const) {
      const output = convertConsoleDocument(command, relationshipApplication, targetDialect, {
        dialect: sourceDialect,
      });
      expect(output).toBeDefined();
      expect(
        analyzeConsoleDocument(output!, relationshipApplication, { dialect: targetDialect })
          .execution,
      ).toEqual(
        analyzeConsoleDocument(command, relationshipApplication, { dialect: sourceDialect })
          .execution,
      );
    }
  });

  it.each([
    [
      'attach TodoItem { id: "item-1" } missing Tag { id: "tag-1" }',
      'Relationship Command TodoItem.missing is not available.',
    ],
    [
      'move TodoItem { id: "item-1" } tags Tag { id: "tag-1" } at end',
      'Relationship Command TodoItem.tags.move is not available.',
    ],
    [
      'attach TodoItem { missing: "item-1" } tags Tag { id: "tag-1" }',
      'Field missing is not part of the locator. Use: id.',
    ],
    [
      'attach TodoItem { id: "item-1" } tags Course { id: "tag-1" }',
      'Expected endpoint Entity Tag.',
    ],
    [
      'attach TodoItem { id: "item-1" } tags Tag { missing: "tag-1" }',
      'Field missing is not part of the locator. Use: id.',
    ],
    [
      'move TodoList { id: "list-1" } items TodoItem { id: "item-2" } before Tag { id: "item-1" }',
      'Expected anchor Entity TodoItem.',
    ],
    [
      'move TodoList { id: "list-1" } items TodoItem { id: "item-2" } after TodoItem { missing: "item-1" }',
      'Field missing is not part of the locator. Use: id.',
    ],
    [
      'move TodoList { id: "list-later" } items TodoItem { title: "arvejas" } after TodoItem { title: "porotos" }',
      'Field title is not part of the locator. Use: id.',
    ],
  ] as const)('diagnoses invalid Relationship Command authoring: %s', (source, message) => {
    const analysis = analyzeConsoleDocument(source, relationshipApplication);
    expect(analysis.semanticDiagnostics).toEqual([expect.objectContaining({ message })]);
    expect(analysis.execution).toBeUndefined();
  });

  it.each(['ts', 'declarative'] as const)(
    'reports malformed Relationship Command locators in the %s dialect',
    dialect => {
      const analysis = analyzeConsoleDocument(
        'attach TodoItem { id: } tags Tag { id: "tag-1" }',
        relationshipApplication,
        { dialect },
      );
      expect(analysis.syntaxDiagnostics).not.toHaveLength(0);
      expect(analysis.execution).toBeUndefined();
    },
  );
  it('completes reflected TS Operation parameters inside the argument object', () => {
    const source = 'TodoList.createList({ name: "Inbox", pa })';
    const cursor = source.indexOf('pa }') + 2;
    const completion = completeConsoleDocument(source, cursor, application);
    expect(completion).toEqual({
      from: cursor - 2,
      to: cursor,
      items: [
        expect.objectContaining({
          label: 'parent',
          apply: 'parent: {}',
          detail: 'TodoList reference',
        }),
      ],
    });
    const empty = 'TodoList.createList({ })';
    expect(
      completeConsoleDocument(empty, empty.indexOf('}'), application).items.map(item => item.label),
    ).toEqual(['name', 'parent']);
  });

  it('completes the reflected locator inside an Operation reference parameter', () => {
    const source = 'TodoList.createList({ name: "Inbox", parent: { i } })';
    const cursor = source.indexOf('i }') + 1;
    expect(completeConsoleDocument(source, cursor, application).items).toEqual([
      expect.objectContaining({ label: 'id', apply: 'id: ' }),
    ]);
  });

  it('requests reference candidates for the locator value and replaces the quoted draft', () => {
    const source = 'TodoList.createList({ name: "Inbox", parent: { id: "Later" } })';
    const from = source.indexOf('"Later"');
    expect(completeConsoleDocument(source, from + 3, application)).toEqual({
      from,
      to: from + '"Later"'.length,
      items: [],
      referenceValue: { entityName: 'TodoList', locatorField: 'id', query: 'La' },
    });
  });

  it.each([
    ['"La', ',ter"', 'La'],
    ['"La', '\\"ter"', 'La'],
    ['li', 'st-later', 'li'],
  ])('replaces the entire reference token %s%s', (beforeCursor, afterCursor, query) => {
    const prefix = `TodoList.createList({ parent: { id: ${beforeCursor}`;
    const token = beforeCursor + afterCursor;
    const source = `${prefix}${afterCursor} }, name: "Inbox" })`;
    const cursor = prefix.length;
    const completion = completeConsoleDocument(source, cursor, application);
    expect(source.slice(completion.from, completion.to)).toBe(token);
    expect(completion.referenceValue?.query).toBe(query);
  });

  it('does not suggest a scalar placeholder inside existing quotes', () => {
    const source = 'TodoList.createList({ name: "" })';
    expect(completeConsoleDocument(source, source.indexOf('""') + 1, application).items).toEqual(
      [],
    );
  });

  it('lowers a reflected TS Operation to the canonical operation family', () => {
    expect(
      analyzeConsoleDocument(
        'TodoList.createList({ name: "Inbox", parent: { id: "parent-1" } })',
        application,
      ).execution,
    ).toEqual({
      family: 'operation',
      body: {
        version: 1,
        kind: 'invoke',
        operationId: 'TodoList.createList',
        input: {
          name: 'Inbox',
          parent: {
            kind: 'entity-ref',
            entityName: 'TodoList',
            locator: { id: 'parent-1' },
          },
        },
      },
    });
  });

  it('lowers create, update, and delete to canonical graph-command requests', () => {
    const cases = [
      ['TodoList.create({ id: "list-1", name: "Inbox" })', 'create'],
      ['TodoList.ref({ id: "list-1" }).update({ name: "Today" })', 'update'],
      ['TodoList.ref({ id: "list-1" }).delete()', 'delete'],
    ] as const;
    for (const [source, action] of cases) {
      const execution = analyzeConsoleDocument(source, application).execution;
      expect(execution).toMatchObject({
        family: 'graph.command',
        body: { kind: 'graph-command', command: { action, entityName: 'TodoList' } },
      });
    }
  });

  it('supports equivalent declarative action syntax and round trips dialects', () => {
    const declarative = 'update TodoList {"id":"list-1"} with {"name":"Today"}';
    const analysis = analyzeConsoleDocument(declarative, application, { dialect: 'declarative' });
    expect(analysis.execution).toMatchObject({
      family: 'graph.command',
      body: { command: { action: 'update' } },
    });
    expect(convertConsoleDocument(declarative, application, 'ts', { dialect: 'declarative' })).toBe(
      'TodoList.ref({"id":"list-1"}).update({"name":"Today"})',
    );
  });

  it('lowers Selection updates and deletes to version 3 Graph Commands', () => {
    for (const [source, dialect, action] of [
      ['TodoList.where(name = "Inbox").update({ name: "Today" })', 'ts', 'update'],
      ['TodoList.where(name = "Inbox").delete()', 'ts', 'delete'],
      ['update TodoList where { name = "Inbox" } with { name: "Today" }', 'declarative', 'update'],
      ['delete TodoList where { name = "Inbox" }', 'declarative', 'delete'],
    ] as const) {
      expect(analyzeConsoleDocument(source, application, { dialect }).execution).toMatchObject({
        family: 'graph.command',
        body: {
          version: 3,
          command: {
            action,
            entityName: 'TodoList',
            target: {
              kind: 'selection',
              entityName: 'TodoList',
              expression: {
                kind: 'predicate',
                fieldName: 'name',
                operator: 'eq',
                value: 'Inbox',
              },
            },
          },
        },
      });
    }
  });

  it('round trips Selection mutations between dialects', () => {
    const declarative = 'delete TodoList where { name = "Inbox" }';
    expect(convertConsoleDocument(declarative, application, 'ts', { dialect: 'declarative' })).toBe(
      'TodoList.where(name = "Inbox").delete()',
    );
    expect(
      convertConsoleDocument(
        'TodoList.where(name = "Inbox").update({ name: "Today" })',
        application,
        'declarative',
      ),
    ).toBe('update TodoList where name = "Inbox" with {"name":"Today"}');
    expect(
      convertConsoleDocument('TodoList.where(name = "Inbox").delete()', application, 'declarative'),
    ).toBe('delete TodoList where name = "Inbox"');
  });

  it('keeps Selection mutation predicate Holes open until they are bound', () => {
    for (const [source, dialect] of [
      ['TodoList.where(name = ?list).update({ name: "Today" })', 'ts'],
      ['update TodoList where name = ?list with { name: "Today" }', 'declarative'],
    ] as const) {
      const analysis = analyzeConsoleDocument(source, application, { dialect });
      expect(analysis.semanticDiagnostics).toEqual([]);
      expect(analysis.execution).toBeUndefined();
      expect(analysis.openExecution).toMatchObject({
        family: 'graph.command',
        body: {
          kind: 'graph-command-application',
          request: {
            version: 3,
            command: {
              action: 'update',
              target: {
                kind: 'selection',
                expression: { fieldName: 'name', value: { kind: 'hole', id: 'list' } },
              },
              values: { name: 'Today' },
            },
          },
        },
      });
    }
  });

  it('requires separately advertised Selection mutation capabilities', () => {
    const withoutSelectionCommands = {
      ...application,
      commands: [{ entityName: 'TodoList', actions: ['create', 'update', 'delete'] as const }],
    };
    expect(
      analyzeConsoleDocument('delete TodoList where { name = "Inbox" }', withoutSelectionCommands, {
        dialect: 'declarative',
      }).semanticDiagnostics,
    ).toEqual([expect.objectContaining({ code: 'console.semantic.invalid-command' })]);
    expect(
      analyzeConsoleDocument('delete TodoList where { missing = "Inbox" }', application, {
        dialect: 'declarative',
      }).semanticDiagnostics,
    ).toEqual([expect.objectContaining({ code: 'selection.semantic.unknown-field' })]);
  });

  it('parses nested structured values and normalizes wrapped Entity Ref inputs', () => {
    expect(
      analyzeConsoleDocument(
        'TodoList.batch({ parents: [{ id: "p-1" },], details: { active: true, count: 2, note: null }, labels: ["a", "b"] })',
        application,
      ).execution,
    ).toMatchObject({
      family: 'operation',
      body: {
        input: {
          parents: [{ kind: 'entity-ref', entityName: 'TodoList', locator: { id: 'p-1' } }],
          details: { active: true, count: 2, note: null },
          labels: ['a', 'b'],
        },
      },
    });
  });

  it('preserves __proto__ as structured data without changing object prototypes', () => {
    const analysis = analyzeConsoleDocument(
      'TodoList.batch({ parents: [], details: { "__proto__": { polluted: true } }, labels: [] })',
      application,
    );
    const input = (analysis.execution?.body as { input?: Record<string, unknown> }).input;
    const details = input?.details as Record<string, unknown>;

    expect(Object.getPrototypeOf(details)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(details, '__proto__')).toBe(true);
    expect(details.__proto__).toEqual({ polluted: true });
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
  });

  it('diagnoses invalid structured values and protocol-unsafe numbers', () => {
    expect(
      analyzeConsoleDocument('TodoList.createList({ name: "\\x" })', application).syntaxDiagnostics,
    ).toEqual([expect.objectContaining({ code: 'console.syntax.invalid' })]);
    expect(
      analyzeConsoleDocument('TodoList.createList({ name: 1e999 })', application)
        .semanticDiagnostics,
    ).toEqual([expect.objectContaining({ code: 'console.semantic.invalid-input' })]);
    expect(
      analyzeConsoleDocument('TodoList.create({ id: "x", name: 1e999 })', application)
        .semanticDiagnostics,
    ).toEqual([expect.objectContaining({ code: 'console.semantic.invalid-command' })]);
  });

  it('enforces reflected input presence and advertised Command availability', () => {
    expect(
      analyzeConsoleDocument('TodoList.createList()', application).semanticDiagnostics,
    ).toEqual([expect.objectContaining({ code: 'console.semantic.invalid-input' })]);
    expect(analyzeConsoleDocument('TodoList.clear({})', application).semanticDiagnostics).toEqual([
      expect.objectContaining({ code: 'console.semantic.invalid-input' }),
    ]);
    expect(analyzeConsoleDocument('TodoList.clear()', application).execution).toMatchObject({
      family: 'operation',
      body: { operationId: 'TodoList.clear' },
    });
    expect(analyzeConsoleDocument('TodoList.refresh()', application).execution).toMatchObject({
      family: 'operation',
      body: { operationId: 'TodoList.refresh' },
    });
    expect(
      analyzeConsoleDocument('TodoList.create({ id: "x" })', {
        ...application,
        commands: [],
      }).semanticDiagnostics,
    ).toEqual([expect.objectContaining({ code: 'console.semantic.invalid-command' })]);
  });

  it('rejects unknown Operations before transport', () => {
    expect(analyzeConsoleDocument('TodoList.missing({})', application)).toMatchObject({
      semanticDiagnostics: [{ code: 'console.semantic.unknown-operation' }],
    });
  });

  it('completes reflected Operations and Entity Commands from the TS Entity member', () => {
    expect(completeConsoleDocument('TodoList.cr', 11, application).items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'createList' }),
        expect.objectContaining({ label: 'create' }),
      ]),
    );
  });

  it('completes writable TS update fields and applies a conjunction independently of the patch', () => {
    const todoApplication: ConsoleLanguageApplicationReflection = {
      entities: [
        {
          name: 'TodoItem',
          fields: [
            { name: 'id', type: 'id', nullable: false },
            { name: 'title', type: 'string', nullable: false },
            { name: 'completed', type: 'boolean', nullable: false },
          ],
          relations: [],
        },
      ],
      commands: [{ entityName: 'TodoItem', actions: [], selectionActions: ['update'] }],
    };
    const prefix = 'TodoItem.where(title = "Item viejo" and completed = false).update(';
    const empty = prefix + '{})';
    const completion = completeConsoleDocument(empty, prefix.length + 1, todoApplication);
    expect(completion.items.map(item => item.label)).toEqual(['title', 'completed']);
    expect(completeConsoleDocument(prefix + '{', prefix.length + 1, todoApplication).items).toEqual(
      completion.items,
    );
    expect(analyzeConsoleDocument(empty, todoApplication).semanticDiagnostics).toEqual([
      expect.objectContaining({
        from: prefix.length,
        to: prefix.length + 2,
        message: 'Update needs at least one field to change inside the braces.',
      }),
    ]);
    expect(
      analyzeConsoleDocument(prefix + '{ title: "Item nuevo" })', todoApplication),
    ).toMatchObject({
      semanticDiagnostics: [],
      execution: {
        family: 'graph.command',
        body: {
          command: {
            action: 'update',
            values: { title: 'Item nuevo' },
            target: {
              expression: {
                kind: 'and',
                operands: [
                  { fieldName: 'title', operator: 'eq', value: 'Item viejo' },
                  { fieldName: 'completed', operator: 'eq', value: false },
                ],
              },
            },
          },
        },
      },
    });
  });

  it('uses the runtime write affordance for TS update completion', () => {
    const prefix = 'Document.where(title = "Old").update({';
    const source = prefix + '})';
    expect(
      completeConsoleDocument(source, prefix.length, affordedApplication).items.map(
        item => item.label,
      ),
    ).toEqual(['title']);
  });

  it('completes TS create and exact update only when the command is available', () => {
    const source = 'TodoList.ref({ id: "list-1" }).update({})';
    const cursor = source.lastIndexOf('}');
    expect(
      completeConsoleDocument(source, cursor, application).items.map(item => item.label),
    ).toEqual(['name']);
    expect(completeConsoleDocument(source, cursor + 1, application).items).toEqual([]);
    expect(completeConsoleDocument(source, cursor, { ...application, commands: [] }).items).toEqual(
      [],
    );

    const create = 'TodoList.create({})';
    expect(
      completeConsoleDocument(create, create.indexOf('}'), application).items.map(
        item => item.label,
      ),
    ).toEqual(['id', 'name']);
  });

  it('suggests reflected enum and reference values when no write schema was advertised', () => {
    const app: ConsoleLanguageApplicationReflection = {
      ...application,
      entities: [
        {
          name: 'TodoList',
          fields: [
            {
              name: 'color',
              type: 'enum',
              enumValues: ['blue'],
              valueType: 'Color',
              nullable: true,
            },
            { name: 'parent', type: 'id', reference: { entityName: 'TodoList' }, nullable: true },
          ],
        },
      ],
    };
    const source = 'TodoList.create({})';
    expect(completeConsoleDocument(source, source.indexOf('}'), app).items).toMatchObject([
      { label: 'color', apply: 'color: "blue"' },
      { label: 'parent', apply: 'parent: {}' },
    ]);
  });

  it('completes Declarative action keywords and their eligible Entities', () => {
    expect(completeConsoleDocument('up', 2, application, { dialect: 'declarative' }).items).toEqual(
      [expect.objectContaining({ label: 'update', apply: 'update ' })],
    );
    expect(
      completeConsoleDocument('update To', 9, application, { dialect: 'declarative' }).items,
    ).toEqual([expect.objectContaining({ label: 'TodoList' })]);
    expect(
      completeConsoleDocument('invoke To', 9, application, { dialect: 'declarative' }).items,
    ).toEqual([expect.objectContaining({ label: 'TodoList' })]);
    expect(
      completeConsoleDocument('invoke TodoList.cr', 18, application, {
        dialect: 'declarative',
      }).items,
    ).toEqual([expect.objectContaining({ label: 'createList', apply: 'createList ' })]);
    expect(
      completeConsoleDocument('invoke TodoList.createList ', 27, application, {
        dialect: 'declarative',
      }).items,
    ).toEqual([expect.objectContaining({ label: 'with', apply: 'with { }', cursorOffset: 7 })]);
    expect(
      completeConsoleDocument('invoke TodoList.clear ', 22, application, {
        dialect: 'declarative',
      }).items,
    ).toEqual([]);
    const emptyInput = 'invoke TodoList.createList with { }';
    expect(
      completeConsoleDocument(emptyInput, emptyInput.indexOf('}'), application, {
        dialect: 'declarative',
      }).items.map(item => item.label),
    ).toEqual(['name', 'parent']);
    const fieldInput = 'invoke TodoList.createList with { na }';
    expect(
      completeConsoleDocument(fieldInput, fieldInput.indexOf(' }'), application, {
        dialect: 'declarative',
      }).items,
    ).toEqual([expect.objectContaining({ label: 'name', apply: 'name: ""' })]);
    const valueInput = 'invoke TodoList.createList with { name:  }';
    expect(
      completeConsoleDocument(valueInput, valueInput.indexOf(' }'), application, {
        dialect: 'declarative',
      }).items,
    ).toEqual([expect.objectContaining({ label: '""', apply: '""' })]);
    const nextField = 'invoke TodoList.createList with { name: "Inbox",  }';
    expect(
      completeConsoleDocument(nextField, nextField.indexOf(' }'), application, {
        dialect: 'declarative',
      }).items.map(item => item.label),
    ).toEqual(['parent']);
    expect(
      analyzeConsoleDocument('update', application, { dialect: 'declarative' }).semanticDiagnostics,
    ).toEqual([]);
    expect(
      completeConsoleDocument('update TodoList ', 16, application, {
        dialect: 'declarative',
      }).items,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: '{ id }', apply: '{ id: "" }', cursorOffset: 7 }),
        expect.objectContaining({ label: 'where' }),
      ]),
    );
    expect(
      completeConsoleDocument('update TodoList { id: "list-1" } ', 34, application, {
        dialect: 'declarative',
      }).items,
    ).toEqual([expect.objectContaining({ label: 'with', apply: 'with { }', cursorOffset: 7 })]);
    expect(
      analyzeConsoleDocument('update TodoList', application, { dialect: 'declarative' })
        .syntaxDiagnostics,
    ).toEqual([expect.objectContaining({ message: 'Expected a complete update expression.' })]);
    const emptyLocator = 'update TodoList {  }';
    expect(
      completeConsoleDocument(emptyLocator, emptyLocator.indexOf('}'), application, {
        dialect: 'declarative',
      }).items,
    ).toEqual([expect.objectContaining({ label: 'id', apply: 'id: ""', cursorOffset: 5 })]);
    const emptyUpdate = 'update TodoList { id:"list-1" } with {  }';
    expect(
      completeConsoleDocument(
        emptyUpdate,
        emptyUpdate.indexOf('}', emptyUpdate.indexOf('with')),
        application,
        {
          dialect: 'declarative',
        },
      ).items,
    ).toEqual([expect.objectContaining({ label: 'name', apply: 'name: ""', cursorOffset: 7 })]);
    const partialUpdate = 'update TodoList { id:"list-1" } with { na }';
    expect(
      completeConsoleDocument(
        partialUpdate,
        partialUpdate.indexOf(' }', partialUpdate.indexOf('with')),
        application,
        { dialect: 'declarative' },
      ).items,
    ).toEqual([expect.objectContaining({ label: 'name', apply: 'name: ""' })]);
  });

  it('completes Selection mutation targets and terminals', () => {
    expect(
      completeConsoleDocument('delete TodoList ', 16, application, { dialect: 'declarative' })
        .items,
    ).toEqual(expect.arrayContaining([expect.objectContaining({ label: 'where' })]));
    expect(
      completeConsoleDocument('delete TodoList where { na', 26, application, {
        dialect: 'declarative',
      }).items,
    ).toEqual(expect.arrayContaining([expect.objectContaining({ label: 'name' })]));
    expect(
      completeConsoleDocument('TodoList.where(name = "Inbox").', 32, application).items,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'update' }),
        expect.objectContaining({ label: 'delete' }),
      ]),
    );
    expect(
      completeConsoleDocument(
        'update TodoList where { name = "Inbox" } ',
        'update TodoList where { name = "Inbox" } '.length,
        application,
        { dialect: 'declarative' },
      ).items,
    ).toEqual([expect.objectContaining({ label: 'with', apply: 'with { }' })]);

    const selectionOnly = {
      ...application,
      commands: [
        { entityName: 'TodoList', actions: [] as const, selectionActions: ['delete'] as const },
      ],
    };
    expect(
      completeConsoleDocument('de', 2, selectionOnly, { dialect: 'declarative' }).items,
    ).toEqual([expect.objectContaining({ label: 'delete' })]);
    expect(
      completeConsoleDocument('delete To', 9, selectionOnly, { dialect: 'declarative' }).items,
    ).toEqual([expect.objectContaining({ label: 'TodoList' })]);
    expect(
      completeConsoleDocument('delete TodoList ', 16, selectionOnly, {
        dialect: 'declarative',
      }).items,
    ).toEqual([expect.objectContaining({ label: 'where' })]);
  });

  it('uses reflected mutation affordances for fields, presence, and diagnostics', () => {
    expect(
      completeConsoleDocument('create Document ', 16, affordedApplication, {
        dialect: 'declarative',
      }).items,
    ).toEqual([expect.objectContaining({ label: '{…}' })]);
    const create = 'create Document {  }';
    const createItems = completeConsoleDocument(create, create.indexOf('}'), affordedApplication, {
      dialect: 'declarative',
    }).items;
    expect(createItems.map(item => item.label)).toEqual([
      'title',
      'note',
      'archivedAt',
      'published',
    ]);
    expect(createItems.find(item => item.label === 'published')?.detail).toContain('defaulted');
    expect(createItems.find(item => item.label === 'archivedAt')?.detail).toContain('nullable');

    expect(
      analyzeConsoleDocument('create Document { archivedAt: null }', affordedApplication, {
        dialect: 'declarative',
      }).semanticDiagnostics,
    ).toEqual([expect.objectContaining({ message: 'Field title is required.' })]);
    expect(
      analyzeConsoleDocument(
        'create Document { title: "Draft", archivedAt: null, secret: "hidden" }',
        affordedApplication,
        { dialect: 'declarative' },
      ).semanticDiagnostics,
    ).toEqual([expect.objectContaining({ message: 'Field secret is not writable.' })]);
    expect(
      analyzeConsoleDocument(
        'create Document { title: "Draft", archivedAt: null }',
        affordedApplication,
        { dialect: 'declarative' },
      ).semanticDiagnostics,
    ).toEqual([]);

    const update = 'update Document { id: "doc-1" } with {  }';
    expect(
      completeConsoleDocument(update, update.lastIndexOf('}'), affordedApplication, {
        dialect: 'declarative',
      }).items.map(item => item.label),
    ).toEqual(['title']);
    expect(
      analyzeConsoleDocument(
        'update Document { id: "doc-1" } with { secret: "hidden" }',
        affordedApplication,
        { dialect: 'declarative' },
      ).semanticDiagnostics,
    ).toEqual([expect.objectContaining({ message: 'Field secret is not writable.' })]);
  });

  it('narrows Selection completion and diagnostics to the published mutation policy', () => {
    expect(
      completeConsoleDocument('delete Document where {  }', 24, affordedApplication, {
        dialect: 'declarative',
      }).items.map(item => item.label),
    ).toContain('title');
    expect(
      completeConsoleDocument('delete Document where {  }', 24, affordedApplication, {
        dialect: 'declarative',
      }).items.map(item => item.label),
    ).not.toContain('secret');
    expect(
      analyzeConsoleDocument('delete Document where { secret = "x" }', affordedApplication, {
        dialect: 'declarative',
      }).semanticDiagnostics,
    ).toEqual([
      expect.objectContaining({ message: 'Field secret is not available for this mutation.' }),
    ]);
    expect(
      analyzeConsoleDocument('delete Document where { title in ["x"] }', affordedApplication, {
        dialect: 'declarative',
      }).semanticDiagnostics,
    ).toEqual([
      expect.objectContaining({ message: 'Operator in is not available for Field title.' }),
    ]);
    expect(
      analyzeConsoleDocument('delete Document where all', affordedApplication, {
        dialect: 'declarative',
      }).semanticDiagnostics,
    ).toEqual([
      expect.objectContaining({ message: 'Selection of every Entity is not available.' }),
    ]);
    expect(
      analyzeConsoleDocument('delete Document where not title = "x"', affordedApplication, {
        dialect: 'declarative',
      }).semanticDiagnostics,
    ).toEqual([
      expect.objectContaining({ message: 'Negated mutation selections are not available.' }),
    ]);
    expect(
      analyzeConsoleDocument(
        'delete Document where title = "x" and secret = "hidden"',
        affordedApplication,
        { dialect: 'declarative' },
      ).semanticDiagnostics,
    ).toEqual([
      expect.objectContaining({ message: 'Field secret is not available for this mutation.' }),
    ]);
  });

  it('diagnoses unknown mutation Entities before execution', () => {
    expect(
      analyzeConsoleDocument('create Missing { title: "Draft" }', affordedApplication, {
        dialect: 'declarative',
      }).semanticDiagnostics,
    ).toEqual([expect.objectContaining({ message: 'Unknown Entity Missing.' })]);
  });
});
