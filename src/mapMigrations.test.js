import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { renameNode } from './labels.js'
import { applyLabelMigrations, applyNodeEdits, applyStructuralMigrations, applySummaryMigrations, dropStaleChildren, LATEST_LABEL_MIGRATION_VERSION, NODE_EDITS_BY_VERSION, STRUCTURAL_MIGRATIONS_BY_VERSION, SUMMARY_MIGRATIONS_BY_VERSION, removeStalePredefinedChildren } from './mapMigrations.js'

// TOPIC_SUBDIVISIONS and generateSummary's summaries live inside the App
// component, so evaluate the object literals from the source.
const loadAppObject = (declaration, indent) => {
  // Normalise line endings so the search below also works on a CRLF (Windows) checkout.
  const source = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const start = source.indexOf('{', source.indexOf(declaration))
  const close = `\n${indent}}\n`
  const end = source.indexOf(close, start)
  return vm.runInNewContext(`(${source.slice(start, end + close.length)})`)
}

const TOPIC_SUBDIVISIONS = loadAppObject('const TOPIC_SUBDIVISIONS = {', '  ')
const BUILT_IN_SUMMARIES = loadAppObject('const summaries = {', '    ')

const appSummary = (label) => BUILT_IN_SUMMARIES[label] || ''

const normalize = (mapNodes, builtInSummary = () => '') => {
  const structural = applyStructuralMigrations(mapNodes, builtInSummary, TOPIC_SUBDIVISIONS)
  const pruned = removeStalePredefinedChildren(structural.nodes, TOPIC_SUBDIVISIONS, builtInSummary)
  return { nodes: pruned.nodes, changed: structural.changed || pruned.changed }
}

// Builds a stored map from nested [label, children, extraFields] tuples.
const buildMap = (tree) => {
  const nodes = []
  let nextId = 1
  const add = ([label, children = [], extra = {}], parentId) => {
    const id = nextId++
    nodes.push({ id, label, parentId, hidden: false, ...extra })
    for (const child of children) add(child, id)
    return id
  }
  add(tree, null)
  return nodes
}

// Expands a built-in label the way the app does, all the way down. The
// taxonomy has cycles (Appreciation > ... > Respecting > Appreciation) that the
// app only ever expands lazily, so stop at a label already on the path.
const builtIn = (label, extra = {}, path = []) => [
  label,
  (TOPIC_SUBDIVISIONS[label] || []).filter((child) => !path.includes(child)).map((child) => builtIn(child, {}, [...path, label])),
  extra,
]

const pathOf = (mapNodes, node) => {
  const byId = new Map(mapNodes.map((n) => [n.id, n]))
  const labels = []
  for (let current = node; current; current = byId.get(current.parentId)) labels.unshift(current.label)
  return labels.join(' > ')
}

const orphansOf = (mapNodes) => {
  const ids = new Set(mapNodes.map((n) => n.id))
  return mapNodes.filter((n) => n.parentId !== null && !ids.has(n.parentId))
}

const descendantsOf = (mapNodes, id) => {
  const result = []
  const stack = [id]
  while (stack.length > 0) {
    const parentId = stack.pop()
    for (const child of mapNodes.filter((n) => n.parentId === parentId)) {
      result.push(child)
      stack.push(child.id)
    }
  }
  return result
}

// The four stored copies found in the live map (2026-10-20 review). The root
// and the custom wrapper stand in for the levels between Everything and each
// parent, so the stale-child prune only judges real taxonomy edges.
const liveShapedMap = () => buildMap(
  ['Root', [
    ['Neuroscience levels', [
      ['Functional Roles|PFC-Limbic', [
        ['Emotional Regulation', [
          ['Emotional Awareness and Identification'],
          ['Mindfulness', [builtIn('Equanimity Cultivation')]],
          ['Cognitive Behavioral Therapy (CBT)'],
          ['Strong Healthy Relationships', [], { notes: [{ id: 'note-a', text: 'from neuroscience copy', level: 0 }] }],
        ]],
        ['Decision-Making'],
      ]],
      ['Cognition', [['Intelligence'], ['Emotional Regulation']]],
    ], { isCustom: true }],
    ['Psychology', [
      ['Cognitive Psychology', [
        ['Cognition', [
          ['Intelligence'],
          ['Emotional Regulation', [
            ['Emotional Awareness and Identification'],
            ['Mindfulness', [['Equanimity Cultivation', [['Detachment from Outcomes']]]]],
            ['Strong Healthy Relationships'],
            ['My Own Practice', [], { isCustom: true }],
          ]],
        ]],
      ]],
      ['Emotions', [['Components of Emotions'], ['Types of Emotions'], ['Pleasant'], ['Neutral'], ['Unpleasant']]],
      ['Positive Psychology', [
        ['Emotional Well-Being', [
          ['Negativity Bias'],
          builtIn('Emotional Regulation', { notes: [{ id: 'note-b', text: 'positive psychology copy', level: 0 }] }),
        ]],
      ]],
    ]],
  ]],
)

test('the taxonomy lists Emotional Regulation only under Emotions', () => {
  const parents = Object.entries(TOPIC_SUBDIVISIONS)
    .filter(([, children]) => children.includes('Emotional Regulation'))
    .map(([parent]) => parent)
  assert.deepEqual(parents, ['Emotions'])
  assert.ok(TOPIC_SUBDIVISIONS.Psychology.includes('Emotions'))
})

test('the built-in Emotional Regulation subtree keeps the richest copy', () => {
  const nodes = buildMap(builtIn('Emotional Regulation'))
  assert.equal(nodes.length - 1, 12)
  const labels = nodes.map((n) => n.label)
  for (const label of ['Mindfulness', 'Equanimity Cultivation', 'Cold Plunge', 'Strong Healthy Relationships']) {
    assert.ok(labels.includes(label), label)
  }
  // CBT is filed under Clinical Psychology > Psychotherapy > Behavioral Therapy.
  assert.ok(!labels.includes('Cognitive Behavioral Therapy (CBT)'))
  assert.equal(new Set(labels).size, labels.length)
})

test('migration leaves one Emotional Regulation under Psychology > Emotions with no orphans', () => {
  const before = liveShapedMap()
  // Without CBT the built-in positive-psychology copy has 12 nodes, so the
  // neuroscience copy (13) is the richest and is kept.
  const neuroscienceCopy = before.find((n) => n.label === 'Emotional Regulation' && pathOf(before, n).includes('PFC-Limbic'))
  const { nodes, changed } = normalize(before)

  assert.equal(changed, true)
  assert.deepEqual(orphansOf(nodes), [])
  const copies = nodes.filter((n) => n.label === 'Emotional Regulation')
  assert.equal(copies.length, 1)
  const [home] = copies
  assert.equal(pathOf(nodes, home), 'Root > Psychology > Emotions > Emotional Regulation')
  assert.equal(home.id, neuroscienceCopy.id)
  assert.deepEqual(home.notes.map((n) => n.id), ['note-b'])

  const subtree = descendantsOf(nodes, home.id)
  // 12 built-in nodes plus CBT, which stays while no Behavioral Therapy home is stored.
  const builtInSubtree = subtree.filter((n) => !n.isCustom)
  assert.equal(builtInSubtree.length, 13)
  assert.equal(new Set(subtree.map((n) => pathOf(nodes, n))).size, subtree.length)

  const custom = subtree.find((n) => n.label === 'My Own Practice')
  assert.equal(custom?.parentId, home.id)
  const relationships = subtree.find((n) => n.label === 'Strong Healthy Relationships')
  assert.deepEqual(relationships.notes.map((n) => n.id), ['note-a'])

  // The other three parents keep their remaining children and nothing else.
  for (const parent of nodes.filter((n) => ['Functional Roles|PFC-Limbic', 'Cognition', 'Emotional Well-Being'].includes(n.label))) {
    const childLabels = nodes.filter((n) => n.parentId === parent.id).map((n) => n.label)
    assert.ok(!childLabels.includes('Emotional Regulation'), pathOf(nodes, parent))
  }
  assert.equal(nodes.filter((n) => n.label === 'Equanimity Cultivation').length, 1)
  assert.equal(nodes.filter((n) => n.label === 'Cognitive Behavioral Therapy (CBT)').length, 1)
})

test('migration is idempotent', () => {
  const once = normalize(liveShapedMap()).nodes
  const twice = normalize(once)
  assert.equal(twice.changed, false)
  assert.deepEqual(twice.nodes, once)
})

test('a stored Emotions without Emotional Regulation gains one', () => {
  const before = buildMap(['Root', [['Psychology', [['Emotions', [['Components of Emotions'], ['Pleasant']]]]]]])
  const { nodes, changed } = normalize(before)
  assert.equal(changed, true)
  const added = nodes.find((n) => n.label === 'Emotional Regulation')
  assert.equal(pathOf(nodes, added), 'Root > Psychology > Emotions > Emotional Regulation')
  assert.ok(added.id > Math.max(...before.map((n) => n.id)))
})

test('moving the kept copy into an unexpanded Emotions adds its other built-in children', () => {
  const before = buildMap(['Root', [
    ['Psychology', [
      ['Emotions', [], { excludedChildLabels: ['Neutral'] }],
      ['Positive Psychology', [['Emotional Well-Being', [builtIn('Emotional Regulation')]]]],
    ]],
  ]])
  const { nodes, changed } = normalize(before)
  assert.equal(changed, true)
  assert.deepEqual(orphansOf(nodes), [])
  const emotions = nodes.find((n) => n.label === 'Emotions')
  const childLabels = nodes.filter((n) => n.parentId === emotions.id).map((n) => n.label).sort()
  const expected = [...TOPIC_SUBDIVISIONS.Emotions].filter((l) => l !== 'Neutral').sort()
  assert.deepEqual(childLabels, expected)
  assert.equal(nodes.filter((n) => n.label === 'Emotional Regulation').length, 1)
  assert.equal(new Set(nodes.map((n) => n.id)).size, nodes.length)

  const again = normalize(nodes)
  assert.equal(again.changed, false)
  assert.deepEqual(again.nodes, nodes)
})

test('an unexpanded Emotions and Personal copies are left alone', () => {
  const before = buildMap(['Root', [
    ['Psychology', [['Emotions']]],
    ['Personal', [['Emotional Regulation', [], { isPersonal: true }]], { isPersonal: true }],
  ]])
  const { nodes, changed } = applyStructuralMigrations(before)
  assert.equal(changed, false)
  assert.deepEqual(nodes, before)
})

test('the taxonomy lists Emotions only under Psychology', () => {
  const parents = Object.entries(TOPIC_SUBDIVISIONS)
    .filter(([, children]) => children.includes('Emotions'))
    .map(([parent]) => parent)
  assert.deepEqual(parents, ['Psychology'])
  assert.ok(TOPIC_SUBDIVISIONS['Affective Psychology'].length > 0)
})

// The live map's two Emotions: Psychology > Emotions (with a custom Neutral)
// and the Cognitive Psychology > Affective Psychology copy.
const emotionsMap = () => buildMap(
  ['Root', [
    ['Psychology', [
      ['Cognitive Psychology', [
        ['Affective Psychology', [
          ['Emotions', [
            ...builtIn('Emotions')[1],
            ['Awe', [], { isCustom: true, notes: [{ id: 'note-awe', text: 'only in affective copy', level: 0 }] }],
          ], { notes: [{ id: 'note-emotions', text: 'affective copy note', level: 0 }] }],
          ['Moods'],
          ['Positive And Negative Affect Schedule (PANAS)'],
        ]],
      ]],
      ['Emotions', [
        ['Components of Emotions'],
        ['Types of Emotions'],
        ['Pleasant'],
        ['Neutral', [['Ambivalent'], ['Melancholy']], { isCustom: true }],
        ['Unpleasant'],
      ]],
    ]],
  ]],
)

const fakeSummary = (label) => (label === 'Neutral' ? 'Built-in Neutral summary.' : '')

test('migration keeps Psychology > Emotions as the only Emotions and merges the Affective copy', () => {
  const before = emotionsMap()
  const kept = before.find((n) => n.label === 'Emotions' && before.find((p) => p.id === n.parentId).label === 'Psychology')
  const structural = applyStructuralMigrations(before, fakeSummary)
  const { nodes } = removeStalePredefinedChildren(structural.nodes, TOPIC_SUBDIVISIONS)

  assert.equal(structural.changed, true)
  assert.deepEqual(orphansOf(nodes), [])
  const emotions = nodes.filter((n) => n.label === 'Emotions')
  assert.equal(emotions.length, 1)
  assert.equal(emotions[0].id, kept.id)
  assert.equal(pathOf(nodes, emotions[0]), 'Root > Psychology > Emotions')
  assert.deepEqual(emotions[0].notes.map((n) => n.id), ['note-emotions'])

  const byPath = new Map(nodes.map((n) => [pathOf(nodes, n), n]))
  assert.equal(byPath.size, nodes.length)
  assert.deepEqual(byPath.get('Root > Psychology > Emotions > Awe')?.notes.map((n) => n.id), ['note-awe'])
  const neutral = byPath.get('Root > Psychology > Emotions > Neutral')
  assert.equal(neutral.isCustom, true)
  assert.equal(neutral.summary, 'Built-in Neutral summary.')
  for (const label of TOPIC_SUBDIVISIONS.Neutral) {
    assert.ok(byPath.has(`Root > Psychology > Emotions > Neutral > ${label}`), label)
  }
  assert.ok(byPath.has('Root > Psychology > Emotions > Emotional Regulation > Mindfulness > Equanimity Cultivation'))

  const affective = byPath.get('Root > Psychology > Cognitive Psychology > Affective Psychology')
  assert.deepEqual(
    nodes.filter((n) => n.parentId === affective.id).map((n) => n.label).sort(),
    ['Moods', 'Positive And Negative Affect Schedule (PANAS)'],
  )

  const again = applyStructuralMigrations(nodes, fakeSummary)
  assert.equal(again.changed, false)
})

const childLabelsOf = (mapNodes, node) => mapNodes.filter((n) => n.parentId === node.id).map((n) => n.label).sort()

test('the taxonomy lists the moved engineering branches only in their new homes', () => {
  const parentsOf = (label) => Object.entries(TOPIC_SUBDIVISIONS)
    .filter(([, children]) => children.includes(label))
    .map(([parent]) => parent)
  assert.deepEqual(parentsOf('Front-End Frameworks'), ['Frameworks'])
  assert.deepEqual(parentsOf('Python'), ['Object-Oriented'])
  assert.deepEqual(parentsOf('Node.js'), ['Runtime Environments'])
  assert.deepEqual(parentsOf('Asynchronous Operations'), ['Control Flow'])
  assert.equal(TOPIC_SUBDIVISIONS.PowerShell.length, 0)
  assert.ok(TOPIC_SUBDIVISIONS.JavaScript.includes('Control Flow'))
})

// The live map's misplaced engineering branches (2026-10-21 review): the
// front-end frameworks under Blockchain > DApps, Python and Node.js under
// PowerShell, and JavaScript's Asynchronous Operations under Solidity's custom
// Control Flow. Their homes are stored but empty. The custom wrappers stand in
// for the levels in between.
const inEngineering = (children) => ['Root', [['Applied Sciences', [['Engineering', children]]]]]

const engineeringMap = () => buildMap(
  inEngineering([
    ['Blockchain levels', [
      ['DApps (Decentralized Applications)', [
        ['Contract Interaction'],
        ['Deployment and Maintenance'],
        ['Front-End Frameworks', [
          ['Angular'],
          ['Bootstrap'],
          ['React', [
            ['Components|React'],
            ['Folder Structure|React'],
            ['React-related Packages'],
            ['react|pkg'],
            ['Syntax|React', [builtIn('.jsx'), ['.TSX|React']]],
            ['My React Hooks', [], { isCustom: true, summary: 'custom react summary' }],
          ], { notes: [{ id: 'note-react', text: 'react note', level: 0 }] }],
          ['Svelte'],
          ['Tailwind CSS'],
          ['Vue.js'],
        ], { notes: [{ id: 'note-fef', text: 'front-end note', level: 0 }] }],
        ['UI/UX Considerations'],
        ['Wallet Integration'],
        ['Web3 Libraries', [['ethers.js', [], { summary: 'stored ethers summary' }], ['web3.js']]],
      ]],
      ['Solidity levels', [
        ['Control Flow', [
          builtIn('Conditional Statements'),
          ['Loops', [
            ['For Loops', [['for (x i = 0; i < 10; i++) {\ny\n}', [['x', [], { isCustom: true, summary: 'loop variable' }]], { isCustom: true }]]],
            ['While Loops'],
            ['Do...While Loops'],
          ]],
          ['Error Handling', [['require', [], { isCustom: true }]], { isCustom: true, summary: 'solidity errors' }],
          ['Asynchronous Operations', [
            ['AJAX (Asynchronous JavaScript And XML)', [], { notes: [{ id: 'note-ajax', text: 'ajax note', level: 0 }] }],
            builtIn('Event Loop'),
            ['Promises', [], { isCustom: true }],
          ], { summary: 'stored async summary' }],
        ], { isCustom: true, summary: 'the set of statements inside a function body' }],
      ], { isCustom: true }],
    ], { isCustom: true }],
    ['Software Engineering', [
      ['Operating System (OS)', [
        ['Shells levels', [
          ['PowerShell', [
            ['Node.js'],
            ['Python', [
              ...TOPIC_SUBDIVISIONS.Python.filter((l) => l !== 'Loops (Python)|py').map((l) => [l]),
              builtIn('Loops (Python)|py'),
              ['Virtual Environments|py-notes', [], { isCustom: true, notes: [{ id: 'note-venv', text: 'venv note', level: 0 }] }],
            ], { summary: 'stored python summary', notes: [{ id: 'note-python', text: 'python note', level: 0 }] }],
          ]],
        ], { isCustom: true }],
      ]],
      ['Software Development/Programming', [
        ['Programming Languages', [
          ['Imperative Languages', [
            ['Object-Oriented', [
              ['Emojicode'],
              ['JavaScript', [['JS Keywords'], ['Control Flow'], ['Scope']]],
              ['Python'],
            ]],
          ]],
        ]],
        ['Packages', [['CLI Tools'], ['Frameworks'], ['HTTP'], ['Libraries'], ['Middleware'], ['View Engines']]],
        ['Runtime Environments'],
      ]],
    ]],
  ]),
)

const SOFTWARE_DEVELOPMENT = 'Root > Applied Sciences > Engineering > Software Engineering > Software Development/Programming'
const JAVASCRIPT = `${SOFTWARE_DEVELOPMENT} > Programming Languages > Imperative Languages > Object-Oriented > JavaScript`

test('migration moves Front-End Frameworks from DApps to Packages > Frameworks', () => {
  const before = engineeringMap()
  const original = before.find((n) => n.label === 'Front-End Frameworks')
  const { nodes, changed } = normalize(before)
  assert.equal(changed, true)
  assert.deepEqual(orphansOf(nodes), [])
  assert.equal(new Set(nodes.map((n) => n.id)).size, nodes.length)

  const copies = nodes.filter((n) => n.label === 'Front-End Frameworks')
  assert.equal(copies.length, 1)
  const [fef] = copies
  assert.equal(fef.id, original.id)
  assert.equal(pathOf(nodes, fef), `${SOFTWARE_DEVELOPMENT} > Packages > Frameworks > Front-End Frameworks`)
  assert.deepEqual(fef.notes.map((n) => n.id), ['note-fef'])
  assert.deepEqual(childLabelsOf(nodes, fef), [...TOPIC_SUBDIVISIONS['Front-End Frameworks']].sort())

  // Only the moved node's place changes: every stored field of it and of each
  // descendant (labels, summaries, notes, custom flags) is kept as it was.
  const placement = (node) => Object.fromEntries(Object.entries(node).filter(([key]) => !['parentId', 'hidden', 'order'].includes(key)))
  assert.deepEqual(placement(fef), placement(original))
  assert.deepEqual(descendantsOf(nodes, fef.id), descendantsOf(before, original.id))

  // The whole React subtree, its note and its custom child came along.
  const originalReact = before.find((n) => n.label === 'React')
  const react = nodes.find((n) => n.label === 'React')
  assert.equal(react.parentId, fef.id)
  assert.deepEqual(react.notes.map((n) => n.id), ['note-react'])
  assert.equal(descendantsOf(nodes, react.id).length, descendantsOf(before, originalReact.id).length)
  assert.equal(nodes.find((n) => n.label === 'My React Hooks').summary, 'custom react summary')

  // Frameworks was never expanded, so it gains its other built-in children.
  const frameworks = nodes.find((n) => n.label === 'Frameworks')
  assert.deepEqual(childLabelsOf(nodes, frameworks), [...TOPIC_SUBDIVISIONS.Frameworks].sort())

  const dapps = nodes.find((n) => n.label === 'DApps (Decentralized Applications)')
  assert.deepEqual(childLabelsOf(nodes, dapps), [...TOPIC_SUBDIVISIONS['DApps (Decentralized Applications)']].sort())
  assert.equal(nodes.find((n) => n.label === 'ethers.js').summary, 'stored ethers summary')
})

test('Front-End Frameworks moves into Packages > Frameworks even when Packages was never expanded', () => {
  const before = buildMap(inEngineering([
    ['Blockchain levels', [
      ['DApps (Decentralized Applications)', [
        ['Contract Interaction'],
        ['Front-End Frameworks', [
          ['React', [['My React Hooks', [], { isCustom: true, summary: 'custom react summary' }]], { notes: [{ id: 'note-react', text: 'react note', level: 0 }] }],
          ['Vue.js'],
        ], { summary: 'stored fef summary', notes: [{ id: 'note-fef', text: 'front-end note', level: 0 }] }],
      ]],
    ], { isCustom: true }],
    ['Software Engineering', [
      ['Software Development/Programming', [['Packages'], ['Runtime Environments']]],
    ]],
  ]))
  const original = before.find((n) => n.label === 'Front-End Frameworks')
  const { nodes, changed } = normalize(before)
  assert.equal(changed, true)
  assert.deepEqual(orphansOf(nodes), [])
  assert.equal(new Set(nodes.map((n) => n.id)).size, nodes.length)
  assert.ok(nodes.filter((n) => !before.some((b) => b.id === n.id)).every((n) => n.id > Math.max(...before.map((b) => b.id))))

  const [fef] = nodes.filter((n) => n.label === 'Front-End Frameworks')
  assert.equal(fef.id, original.id)
  assert.equal(pathOf(nodes, fef), `${SOFTWARE_DEVELOPMENT} > Packages > Frameworks > Front-End Frameworks`)
  assert.equal(fef.summary, 'stored fef summary')
  assert.deepEqual(fef.notes.map((n) => n.id), ['note-fef'])
  assert.deepEqual(descendantsOf(nodes, fef.id).map((n) => n.id).sort(), descendantsOf(before, original.id).map((n) => n.id).sort())
  assert.deepEqual(nodes.find((n) => n.label === 'React').notes.map((n) => n.id), ['note-react'])
  assert.equal(nodes.find((n) => n.label === 'My React Hooks').summary, 'custom react summary')

  const packages = nodes.find((n) => n.label === 'Packages')
  assert.deepEqual(childLabelsOf(nodes, packages), [...TOPIC_SUBDIVISIONS.Packages].sort())
  assert.ok(nodes.filter((n) => n.parentId === packages.id).every((n) => n.hidden === true))
  const frameworks = nodes.find((n) => n.label === 'Frameworks')
  assert.deepEqual(childLabelsOf(nodes, frameworks), [...TOPIC_SUBDIVISIONS.Frameworks].sort())
  assert.ok(nodes.filter((n) => n.parentId === frameworks.id).every((n) => n.hidden === true))

  const again = normalize(nodes)
  assert.equal(again.changed, false)
  assert.deepEqual(again.nodes, nodes)
})

// Production map 1 (2026-10-21): DApps > Front-End Frameworks is stored under
// Computer Systems Engineering, but no Frameworks node exists, because Software
// Engineering was never expanded (or never stored at all).
test('Front-End Frameworks moves when no level below Engineering is stored on the Software Engineering side', () => {
  const dapps = ['DApps (Decentralized Applications)', [
    ['Contract Interaction'],
    ['Front-End Frameworks', [
      ['React', [['My React Hooks', [], { isCustom: true, summary: 'custom react summary' }]], { notes: [{ id: 'note-react', text: 'react note', level: 0 }] }],
      ['Vue.js'],
    ], { notes: [{ id: 'note-fef', text: 'front-end note', level: 0 }] }],
  ]]
  const computerSystems = ['Computer Systems Engineering', [['Blockchain levels', [dapps], { isCustom: true }]]]
  const shapes = {
    'Software Engineering unexpanded': [computerSystems, ['Software Engineering']],
    'Software Engineering not stored': [computerSystems, ['Civil Engineering']],
  }

  for (const [shape, engineering] of Object.entries(shapes)) {
    const before = buildMap(inEngineering(engineering))
    const original = before.find((n) => n.label === 'Front-End Frameworks')
    const { nodes, changed } = normalize(before)
    assert.equal(changed, true, shape)
    assert.deepEqual(orphansOf(nodes), [], shape)
    assert.equal(new Set(nodes.map((n) => n.id)).size, nodes.length, shape)

    const copies = nodes.filter((n) => n.label === 'Front-End Frameworks')
    assert.equal(copies.length, 1, shape)
    assert.equal(copies[0].id, original.id, shape)
    assert.equal(pathOf(nodes, copies[0]), `${SOFTWARE_DEVELOPMENT} > Packages > Frameworks > Front-End Frameworks`, shape)
    assert.deepEqual(copies[0].notes.map((n) => n.id), ['note-fef'], shape)
    assert.deepEqual(descendantsOf(nodes, original.id), descendantsOf(before, original.id), shape)

    // Each created level holds what expanding it would: its full built-in set.
    for (const label of ['Software Development/Programming', 'Packages', 'Frameworks']) {
      assert.deepEqual(childLabelsOf(nodes, nodes.find((n) => n.label === label)), [...TOPIC_SUBDIVISIONS[label]].sort(), `${shape}: ${label}`)
    }
    const softwareEngineering = nodes.find((n) => n.label === 'Software Engineering')
    const createdUnderSE = childLabelsOf(nodes, softwareEngineering)
    assert.ok(createdUnderSE.includes('Software Development/Programming'), shape)

    const again = normalize(nodes)
    assert.equal(again.changed, false, shape)
    assert.deepEqual(again.nodes, nodes, shape)
  }
})

// The stored chain from production map 1 down to DApps > Front-End Frameworks
// (pre-merge backup, 2026-10-21), with every stored child of each chain node.
// Software Engineering is stored but was never expanded.
test('production map 1 moves Front-End Frameworks under a newly created Packages > Frameworks', () => {
  const { nodes: before } = JSON.parse(readFileSync(new URL('./fixtures/map1-front-end-frameworks.json', import.meta.url), 'utf8'))
  const original = before.find((n) => n.label === 'Front-End Frameworks')
  const { nodes, changed } = normalize(before)
  assert.equal(changed, true)
  assert.deepEqual(orphansOf(nodes), [])
  assert.equal(new Set(nodes.map((n) => n.id)).size, nodes.length)
  const maxBefore = Math.max(...before.map((n) => n.id))
  const created = nodes.filter((n) => !before.some((b) => b.id === n.id))
  assert.ok(created.every((n) => n.id > maxBefore && n.hidden === true && !n.isCustom))
  // Apart from the move, the map changes only by the stale-child prune it
  // already gets on main (Blockchain no longer lists Ethereum Virtual Machine).
  const prunedOnMain = removeStalePredefinedChildren(before, TOPIC_SUBDIVISIONS).nodes
  assert.deepEqual(
    nodes.filter((n) => !created.includes(n) && n.id !== original.id),
    prunedOnMain.filter((n) => n.id !== original.id),
  )

  const [fef] = nodes.filter((n) => n.label === 'Front-End Frameworks')
  assert.equal(fef.id, original.id)
  assert.equal(pathOf(nodes, fef), 'Everything > Sciences > Applied Sciences > Engineering > Software Engineering > Software Development/Programming > Packages > Frameworks > Front-End Frameworks')
  assert.deepEqual(descendantsOf(nodes, fef.id), descendantsOf(before, original.id))
  assert.equal(descendantsOf(nodes, fef.id).length, 20)

  for (const label of ['Software Engineering', 'Software Development/Programming', 'Packages', 'Frameworks']) {
    assert.deepEqual(childLabelsOf(nodes, nodes.find((n) => n.label === label)), [...TOPIC_SUBDIVISIONS[label]].sort(), label)
  }
  const dapps = nodes.find((n) => n.label === 'DApps (Decentralized Applications)')
  assert.deepEqual(childLabelsOf(nodes, dapps), [...TOPIC_SUBDIVISIONS['DApps (Decentralized Applications)']].sort())

  const again = normalize(nodes)
  assert.equal(again.changed, false)
  assert.deepEqual(again.nodes, nodes)
})

test('Front-End Frameworks stays under DApps when the owner deleted a level of its home', () => {
  const dapps = ['DApps (Decentralized Applications)', [
    ['Contract Interaction'],
    ['Front-End Frameworks', [
      ['React', [['My React Hooks', [], { isCustom: true, summary: 'custom react summary' }]], { notes: [{ id: 'note-react', text: 'react note', level: 0 }] }],
    ], { summary: 'stored fef summary', notes: [{ id: 'note-fef', text: 'front-end note', level: 0 }] }],
  ]]
  const engineeringWithout = (excluded) => {
    const softwareEngineering = excluded === 'Software Engineering'
      ? []
      : [['Software Engineering', [['Software Development/Programming', [['Runtime Environments']], { excludedChildLabels: [excluded] }]]]]
    return buildMap(['Root', [['Applied Sciences', [
      ['Engineering', [['Computer Systems Engineering', [['Blockchain levels', [dapps], { isCustom: true }]]], ...softwareEngineering], { excludedChildLabels: excluded === 'Software Engineering' ? [excluded] : [] }],
    ]]]])
  }

  for (const excluded of ['Packages', 'Software Engineering']) {
    const before = engineeringWithout(excluded)
    const original = before.find((n) => n.label === 'Front-End Frameworks')
    const { nodes } = normalize(before)
    assert.deepEqual(orphansOf(nodes), [])
    const fef = nodes.find((n) => n.id === original.id)
    assert.equal(pathOf(nodes, fef), pathOf(before, original))
    assert.equal(fef.summary, 'stored fef summary')
    assert.deepEqual(fef.notes.map((n) => n.id), ['note-fef'])
    assert.deepEqual(descendantsOf(nodes, fef.id), descendantsOf(before, original.id))
    assert.equal(nodes.some((n) => n.label === excluded), false)

    const again = normalize(nodes)
    assert.equal(again.changed, false)
  }
})

test('migration merges PowerShell > Python into Object-Oriented > Python and deletes PowerShell > Node.js', () => {
  const before = engineeringMap()
  const home = before.find((n) => n.label === 'Python' && before.find((p) => p.id === n.parentId).label === 'Object-Oriented')
  const misplaced = before.find((n) => n.label === 'Python' && n.id !== home.id)
  const { nodes } = normalize(before)
  assert.deepEqual(orphansOf(nodes), [])

  const copies = nodes.filter((n) => n.label === 'Python')
  assert.equal(copies.length, 1)
  const [python] = copies
  assert.equal(python.id, home.id)
  assert.equal(pathOf(nodes, python), `${SOFTWARE_DEVELOPMENT} > Programming Languages > Imperative Languages > Object-Oriented > Python`)
  assert.equal(python.summary, 'stored python summary')
  assert.deepEqual(python.notes.map((n) => n.id), ['note-python'])
  assert.deepEqual(childLabelsOf(nodes, python), [...TOPIC_SUBDIVISIONS.Python, 'Virtual Environments|py-notes'].sort())
  assert.equal(descendantsOf(nodes, python.id).length, descendantsOf(before, misplaced.id).length)
  assert.deepEqual(nodes.find((n) => n.label === 'Virtual Environments|py-notes').notes.map((n) => n.id), ['note-venv'])

  const powerShell = nodes.find((n) => n.label === 'PowerShell')
  assert.deepEqual(childLabelsOf(nodes, powerShell), [])
  assert.equal(nodes.filter((n) => n.label === 'Node.js').length, 0)
  const runtimes = nodes.find((n) => n.label === 'Runtime Environments')
  assert.deepEqual(childLabelsOf(nodes, runtimes), [])
})

test('a PowerShell > Node.js holding owner content moves to Runtime Environments instead', () => {
  const before = buildMap(['Root', [
    ['Shells levels', [
      ['PowerShell', [
        ['Node.js', [['Flow|Node.js'], ['My Node Script', [], { isCustom: true }]], { notes: [{ id: 'note-node', text: 'node note', level: 0 }] }],
      ]],
    ], { isCustom: true }],
    ['Software Development/Programming', [['Runtime Environments', [['Web Browsers']]]]],
  ]])
  const { nodes, changed } = normalize(before)
  assert.equal(changed, true)
  assert.deepEqual(orphansOf(nodes), [])
  const copies = nodes.filter((n) => n.label === 'Node.js')
  assert.equal(copies.length, 1)
  assert.equal(pathOf(nodes, copies[0]), 'Root > Software Development/Programming > Runtime Environments > Node.js')
  assert.deepEqual(copies[0].notes.map((n) => n.id), ['note-node'])
  assert.ok(childLabelsOf(nodes, copies[0]).includes('My Node Script'))
  assert.deepEqual(childLabelsOf(nodes, nodes.find((n) => n.label === 'PowerShell')), [])
})

test('migration moves Asynchronous Operations from Solidity to JavaScript > Control Flow', () => {
  const before = engineeringMap()
  const original = before.find((n) => n.label === 'Asynchronous Operations')
  const { nodes } = normalize(before)
  assert.deepEqual(orphansOf(nodes), [])

  const copies = nodes.filter((n) => n.label === 'Asynchronous Operations')
  assert.equal(copies.length, 1)
  const [async] = copies
  assert.equal(async.id, original.id)
  assert.equal(pathOf(nodes, async), `${JAVASCRIPT} > Control Flow > Asynchronous Operations`)
  assert.equal(async.summary, 'stored async summary')
  assert.deepEqual(childLabelsOf(nodes, async), ['AJAX (Asynchronous JavaScript And XML)', 'Event Loop', 'Promises'])
  assert.deepEqual(nodes.find((n) => n.label === 'AJAX (Asynchronous JavaScript And XML)').notes.map((n) => n.id), ['note-ajax'])
  const eventLoop = nodes.find((n) => n.label === 'Event Loop')
  assert.deepEqual(childLabelsOf(nodes, eventLoop), [...TOPIC_SUBDIVISIONS['Event Loop']].sort())

  // JavaScript's Control Flow was never expanded, so it gains its other built-in children.
  const jsControlFlow = nodes.find((n) => n.id === async.parentId)
  assert.deepEqual(childLabelsOf(nodes, jsControlFlow), [...TOPIC_SUBDIVISIONS['Control Flow']].sort())

  // Solidity's Control Flow keeps its conditionals, loops and custom content.
  const solidityControlFlow = nodes.find((n) => n.label === 'Control Flow' && n.isCustom)
  assert.equal(solidityControlFlow.summary, 'the set of statements inside a function body')
  assert.deepEqual(childLabelsOf(nodes, solidityControlFlow), ['Conditional Statements', 'Error Handling', 'Loops'])
  const forLoop = nodes.find((n) => n.label === 'for (x i = 0; i < 10; i++) {\ny\n}')
  assert.equal(pathOf(nodes, forLoop), 'Root > Applied Sciences > Engineering > Blockchain levels > Solidity levels > Control Flow > Loops > For Loops > for (x i = 0; i < 10; i++) {\ny\n}')
  assert.equal(descendantsOf(nodes, solidityControlFlow.id).filter((n) => n.label === 'Conditional Statements').length, 1)
})

test('the engineering moves are idempotent', () => {
  const once = normalize(engineeringMap()).nodes
  const twice = normalize(once)
  assert.equal(twice.changed, false)
  assert.deepEqual(twice.nodes, once)
})

test('the built-in Memory Tricks summary matches the stored-summary fix', () => {
  const [{ label, from, to }] = SUMMARY_MIGRATIONS_BY_VERSION[4]
  assert.equal(label, 'Memory Tricks')
  assert.equal(BUILT_IN_SUMMARIES['Memory Tricks'], to)
  assert.equal(to, from.replace(/\.$/, ' (sharp!).'))
})

test('summary migration fixes only the stored Memory Tricks summary that still has the old text', () => {
  const oldText = 'Mnemonics for the V of each key: Car→Gas, Data→Analysis, Eyes→Blink, Fire→Coal, Garden→Dirt, Artist→Easel, Bitch→Fuck.'
  const notes = [{ id: 'note-music', text: 'music note', level: 0 }]
  const before = buildMap(['Root', [
    ['Tension', [
      ['Memory Tricks', [], { summary: oldText, notes }],
      ['Dominant Chords by Key', [], { summary: oldText }],
    ]],
    ['Other Tension', [['Memory Tricks', [], { summary: 'my own mnemonic' }], ['Memory Tricks']], { isCustom: true }],
  ]])
  const { nodes, changed } = applySummaryMigrations(before)
  assert.equal(changed, true)
  const [fixed, edited, unset] = nodes.filter((n) => n.label === 'Memory Tricks')
  assert.equal(fixed.summary, 'Mnemonics for the V of each key: Car→Gas, Data→Analysis, Eyes→Blink, Fire→Coal, Garden→Dirt, Artist→Easel, Bitch→Fuck (sharp!).')
  assert.equal(fixed.notes, notes)
  assert.equal(edited.summary, 'my own mnemonic')
  assert.equal('summary' in unset, false)
  assert.equal(nodes.find((n) => n.label === 'Dominant Chords by Key').summary, oldText)
  assert.deepEqual(nodes.filter((n) => n.label !== 'Memory Tricks'), before.filter((n) => n.label !== 'Memory Tricks'))

  const again = applySummaryMigrations(nodes)
  assert.equal(again.changed, false)
  assert.equal(again.nodes, nodes)
})

test('summary migration rewrites stored copies of the reworded built-in summaries only while they hold the old text', () => {
  const changes = SUMMARY_MIGRATIONS_BY_VERSION[5]
  assert.deepEqual(changes.map((c) => c.label).sort(), ['Combinations of Combinations', 'Combinations|Jungian', 'Pharmacology|5-MeO-DMT', 'Pharmacology|DMT', 'Results|PANAS'])
  const before = buildMap(['Root', changes.flatMap(({ label, from }) => [
    [label, [], { summary: from }],
    [label, [], { summary: `${from} My edit.`, isCustom: true }],
  ])])
  const { nodes, changed } = applySummaryMigrations(before)
  assert.equal(changed, true)
  for (const { label, from, to } of changes) {
    const [exact, edited] = nodes.filter((n) => n.label === label)
    assert.equal(to, BUILT_IN_SUMMARIES[label])
    assert.equal(exact.summary, to)
    assert.equal(edited.summary, `${from} My edit.`)
  }

  const again = applySummaryMigrations(nodes)
  assert.equal(again.changed, false)
  assert.equal(again.nodes, nodes)
})

test('the Jester drops stored Trickster built-in text but keeps an edited summary', () => {
  const trickster = 'An archetype embodying chaos, disruption, and the challenging of norms, often bringing about change through unconventional or subversive means.'
  const figures = (summary) => buildMap(['Root', [['Personality Psychology', [['Archetypes', [['Jungian Archetypes', [
    ['Universal Archetypal Figures/Patterns', [['The Trickster', [], { summary }]]],
  ]]]]]]]])
  const exact = normalize(figures(trickster), appSummary).nodes.find((n) => n.label === 'The Jester')
  assert.equal('summary' in exact, false)
  const edited = normalize(figures(`${trickster} Mine.`), appSummary).nodes.find((n) => n.label === 'The Jester')
  assert.equal(edited.summary, `${trickster} Mine.`)
})

const MARK_PEARSON = 'Mark & Pearson\'s 12 Archetypes'
const MARK_PEARSON_FIGURES = ['The Innocent', 'The Everyman', 'The Orphan', 'The Hero|Mark & Pearson', 'The Caregiver', 'The Explorer', 'The Rebel/Outlaw', 'The Lover', 'The Creator', 'The Jester', 'The Sage', 'The Magician', 'The Ruler']

test('the DMT and 5-MeO-DMT pharmacology summaries lead with the receptor mechanism', () => {
  assert.equal(BUILT_IN_SUMMARIES['Pharmacology|DMT'], 'Acts mainly as a serotonin 5-HT2A receptor agonist (also sigma-1 and trace-amine receptors). Speculative hypotheses also propose effects on neuronal microtubule order.')
  assert.equal(BUILT_IN_SUMMARIES['Pharmacology|5-MeO-DMT'], 'Acts mainly on serotonin 5-HT1A receptors, with 5-HT2A activity. A speculative hypothesis proposes it scrambles microtubule liquid-crystal order.')
  assert.deepEqual([...TOPIC_SUBDIVISIONS['Pharmacology|DMT']], ['Microtubule Ordering Hypothesis'])
  assert.deepEqual([...TOPIC_SUBDIVISIONS['Pharmacology|5-MeO-DMT']], ['Microtubule Scrambling Hypothesis'])
})

test('the taxonomy splits Personality Archetypes into Mark & Pearson and my combinations', () => {
  assert.deepEqual([...TOPIC_SUBDIVISIONS.Archetypes], [MARK_PEARSON, 'My Archetype Combinations'])
  assert.deepEqual([...TOPIC_SUBDIVISIONS[MARK_PEARSON]], ['Universal Archetypal Figures/Patterns'])
  assert.deepEqual([...TOPIC_SUBDIVISIONS['Universal Archetypal Figures/Patterns']].sort(), [...MARK_PEARSON_FIGURES].sort())
  assert.deepEqual([...TOPIC_SUBDIVISIONS['My Archetype Combinations']], ['The Healer', 'Combinations|Jungian', 'Combinations of Combinations'])
  assert.equal(TOPIC_SUBDIVISIONS['Jungian Archetypes'], undefined)
  assert.equal(BUILT_IN_SUMMARIES[MARK_PEARSON], 'Twelve story and brand archetypes from Margaret Mark and Carol S. Pearson (The Hero and the Outlaw, 2001).')
  assert.equal(BUILT_IN_SUMMARIES['My Archetype Combinations'], 'My own combinations of archetypes.')
  for (const label of [...MARK_PEARSON_FIGURES, ...TOPIC_SUBDIVISIONS['My Archetype Combinations']]) {
    assert.ok(BUILT_IN_SUMMARIES[label], label)
  }
})

const JUNGIAN_SUMMARY_WITH_POINTER = 'Universal, inherited patterns of thought and imagery residing in the collective unconscious, influencing human behavior and cultural expressions as described by Carl Jung.  See: Jung\'s Analytical Psychology under Depth Psychology.'

// The live map's two archetype trees (2026-10-21 review): the built-in
// Personality Psychology copy, stored down to its combinations, and the
// owner's Jung tree under Depth Psychology.
const archetypesMap = ({ figureExtras = {}, withJungTree = true } = {}) => buildMap(
  ['Root', [
    ['Psychology', [
      ['Personality Psychology', [
        ['Personality Theory'],
        ['Archetypes', [
          ['Jungian Archetypes', [
            ['Universal Archetypal Figures/Patterns', [
              ['The Child', [], figureExtras['The Child']],
              ['The Creator', [['The Artist', [['The Poet']]]]],
              ['The Everyman'],
              ['The Explorer'],
              ['The Great Mother', [], figureExtras['The Great Mother']],
              ['The Healer', [], { notes: [{ id: 'note-healer', text: 'my healer', level: 0 }] }],
              ['The Hero'],
              ['The Innocent'],
              ['The Lover'],
              ['The Orphan'],
              ['The Rebel/Outlaw'],
              ['The Trickster', [], { summary: 'My own trickster words.' }],
              ['The Wise Old Man/Sage'],
            ]],
            ['Combinations|Jungian', [
              ['The Great Mother and The Innocent and The Self', [['The Caregiver']]],
              ['The Wise Old Man and The Hero'],
            ]],
            ['Combinations of Combinations', [
              ['The Creator and The Magician', [['The Mad Scientist']]],
              ['The Healer and The Magician'],
              ['The Innocent and The Caregiver and The Lover'],
              ['The Ruler and The Wise Old Man'],
            ]],
          ], { summary: JUNGIAN_SUMMARY_WITH_POINTER, excludedChildLabels: ['The Archetypes of Orientation'] }],
        ]],
      ]],
      ...(withJungTree ? [['Collective Unconscious', [
        ['Jungian Archetypes', [
          ['Situational Archetypes/Motifs', [
            ['Archetypal Figures', [
              ['The Child', [], { isCustom: true, summary: 'Jung tree child.' }],
              ['The Great Mother', [], { isCustom: true, summary: 'Jung tree mother.' }],
              ['The Trickster', [], { isCustom: true, summary: 'Jung tree trickster.' }],
            ], { isCustom: true }],
          ], { isCustom: true }],
        ], { isCustom: true, summary: 'Jung tree archetypes.' }],
      ], { isCustom: true }]] : []),
    ], { excludedChildLabels: ['Emotions'] }],
  ]],
)


test('archetype migration keeps Mark & Pearson figures and moves my combinations to their own node', () => {
  const before = archetypesMap()
  const byLabelPath = (mapNodes) => new Map(mapNodes.map((n) => [pathOf(mapNodes, n), n]))
  const old = byLabelPath(before)
  const P = 'Root > Psychology > Personality Psychology > Archetypes'
  const { nodes, changed } = normalize(before, appSummary)
  const now = byLabelPath(nodes)

  assert.equal(changed, true)
  assert.deepEqual(orphansOf(nodes), [])
  assert.equal(now.size, nodes.length)
  assert.deepEqual(childLabelsOf(nodes, now.get(P)), [MARK_PEARSON, 'My Archetype Combinations'])

  const markPearson = now.get(`${P} > ${MARK_PEARSON}`)
  assert.equal(markPearson.id, old.get(`${P} > Jungian Archetypes`).id)
  assert.equal(markPearson.summary, undefined)
  assert.deepEqual(markPearson.excludedChildLabels, ['The Archetypes of Orientation'])
  assert.deepEqual(childLabelsOf(nodes, markPearson), ['Universal Archetypal Figures/Patterns'])

  const figures = now.get(`${P} > ${MARK_PEARSON} > Universal Archetypal Figures/Patterns`)
  assert.deepEqual(childLabelsOf(nodes, figures), [...MARK_PEARSON_FIGURES].sort())
  const oldFigures = `${P} > Jungian Archetypes > Universal Archetypal Figures/Patterns`
  const jester = now.get(`${figures && pathOf(nodes, figures)} > The Jester`)
  assert.equal(jester.id, old.get(`${oldFigures} > The Trickster`).id)
  assert.equal(jester.summary, 'My own trickster words.')
  assert.equal(now.get(`${pathOf(nodes, figures)} > The Sage`).id, old.get(`${oldFigures} > The Wise Old Man/Sage`).id)
  assert.equal(now.get(`${pathOf(nodes, figures)} > The Creator > The Artist > The Poet`).id, old.get(`${oldFigures} > The Creator > The Artist > The Poet`).id)

  const combinations = now.get(`${P} > My Archetype Combinations`)
  assert.deepEqual(childLabelsOf(nodes, combinations), ['Combinations of Combinations', 'Combinations|Jungian', 'The Healer'])
  // Every node of my combinations keeps its id, label, notes and subtree.
  for (const [path, node] of old) {
    const moved = path
      .replace(`${P} > Jungian Archetypes > Universal Archetypal Figures/Patterns > The Healer`, `${P} > My Archetype Combinations > The Healer`)
      .replace(`${P} > Jungian Archetypes > Combinations`, `${P} > My Archetype Combinations > Combinations`)
    if (moved === path) continue
    const after = now.get(moved)
    assert.equal(after?.id, node.id, moved)
    assert.deepEqual(after.notes, node.notes)
  }

  // The Jungian-only figures stay in the Jung tree alone. Each keeps its own
  // summary and gains the built-in text the removed copy showed as a note.
  const jungFigures = 'Root > Psychology > Collective Unconscious > Jungian Archetypes > Situational Archetypes/Motifs > Archetypal Figures'
  for (const label of ['The Child', 'The Great Mother']) {
    const source = old.get(`${oldFigures} > ${label}`)
    assert.deepEqual(now.get(`${jungFigures} > ${label}`), {
      ...old.get(`${jungFigures} > ${label}`),
      notes: [{
        id: `merged-summary-${source.id}`,
        text: `Merged from ${P} > ${MARK_PEARSON} > Universal Archetypal Figures/Patterns > ${label}: ${BUILT_IN_SUMMARIES[label]}`,
        level: 0,
      }],
    })
  }
  assert.deepEqual(now.get(`${jungFigures} > The Trickster`), old.get(`${jungFigures} > The Trickster`))
  assert.equal(nodes.filter((n) => n.label === 'The Child' || n.label === 'The Great Mother').length, 2)

  // Only the two bare Jungian copies are gone; the three new figures and the
  // combinations node are the only additions.
  const ids = new Set(nodes.map((n) => n.id))
  const gone = before.filter((n) => !ids.has(n.id)).map((n) => pathOf(before, n)).sort()
  assert.deepEqual(gone, [`${oldFigures} > The Child`, `${oldFigures} > The Great Mother`])
  const beforeIds = new Set(before.map((n) => n.id))
  const added = nodes.filter((n) => !beforeIds.has(n.id)).map((n) => pathOf(nodes, n)).sort()
  assert.deepEqual(added, [
    `${P} > ${MARK_PEARSON} > Universal Archetypal Figures/Patterns > The Caregiver`,
    `${P} > ${MARK_PEARSON} > Universal Archetypal Figures/Patterns > The Magician`,
    `${P} > ${MARK_PEARSON} > Universal Archetypal Figures/Patterns > The Ruler`,
    `${P} > My Archetype Combinations`,
  ])

  const again = normalize(nodes, appSummary)
  assert.equal(again.changed, false)
  assert.deepEqual(again.nodes, nodes)
})

test('a removed Jungian figure carries what the owner wrote into its Jung tree namesake', () => {
  const before = archetypesMap({
    figureExtras: {
      'The Child': { notes: [{ id: 'note-child', text: 'my child note', level: 0 }] },
    },
  })
  const custom = { id: Math.max(...before.map((n) => n.id)) + 1, label: 'Inner Child', parentId: before.find((n) => n.label === 'The Child' && !n.isCustom).id, hidden: false, isCustom: true }
  const { nodes } = normalize([...before, custom], appSummary)

  assert.deepEqual(orphansOf(nodes), [])
  const children = nodes.filter((n) => n.label === 'The Child')
  assert.equal(children.length, 1)
  const [jungChild] = children
  assert.equal(jungChild.isCustom, true)
  assert.equal(jungChild.summary, 'Jung tree child.')
  const source = before.find((n) => n.label === 'The Child' && !n.isCustom)
  assert.deepEqual(jungChild.notes.map((n) => n.id), ['note-child', `merged-summary-${source.id}`])
  assert.equal(nodes.find((n) => n.id === custom.id).parentId, jungChild.id)
})

test('a removed Jungian figure with its own summary leaves it as a note on the Jung tree namesake', () => {
  const before = archetypesMap({ figureExtras: { 'The Child': { summary: 'My Mark & Pearson child words.' } } })
  const source = before.find((n) => n.label === 'The Child' && !n.isCustom)
  const { nodes } = normalize(before, appSummary)

  const children = nodes.filter((n) => n.label === 'The Child')
  assert.equal(children.length, 1)
  assert.equal(children[0].summary, 'Jung tree child.')
  assert.deepEqual(children[0].notes, [{
    id: `merged-summary-${source.id}`,
    text: `Merged from Root > Psychology > Personality Psychology > Archetypes > ${MARK_PEARSON} > Universal Archetypal Figures/Patterns > The Child: My Mark & Pearson child words.`,
    level: 0,
  }])

  const again = normalize(nodes, appSummary)
  assert.equal(again.changed, false)
  assert.deepEqual(again.nodes, nodes)
})

const OLD_HERO_SUMMARY = 'An archetype representing the ego\'s journey of overcoming obstacles, achieving individuation, and integrating the Self.'
const OLD_SAGE_SUMMARY = 'An archetype representing wisdom, guidance, and spiritual insight, often appearing as a mentor or advisor figure.'
const OLD_FIGURES_SUMMARY = 'The recurring character types and narrative patterns that appear universally across myth, religion, and storytelling as expressions of the collective unconscious.'

test('Mark & Pearson figures drop stored Jungian built-in text but keep the Jung tree and owner words', () => {
  const before = buildMap(['Root', [['Psychology', [
    ['Personality Psychology', [['Archetypes', [['Jungian Archetypes', [
      ['Universal Archetypal Figures/Patterns', [
        ['The Hero', [['My Quest', [], { isCustom: true }]], { summary: OLD_HERO_SUMMARY, notes: [{ id: 'note-hero', text: 'my hero', level: 0 }] }],
        ['The Wise Old Man/Sage', [], { summary: OLD_SAGE_SUMMARY }],
        ['The Lover', [], { summary: 'My lover words.' }],
      ], { summary: OLD_FIGURES_SUMMARY }],
    ]]]]]],
    ['Collective Unconscious', [['The Hero', [], { isCustom: true, summary: OLD_HERO_SUMMARY }]], { isCustom: true }],
  ]]]])
  const old = new Map(before.map((n) => [n.id, n]))
  const { nodes, changed } = normalize(before, appSummary)
  assert.equal(changed, true)
  assert.deepEqual(orphansOf(nodes), [])

  const hero = nodes.find((n) => n.label === 'The Hero|Mark & Pearson')
  const oldHero = before.find((n) => n.label === 'The Hero' && !n.isCustom)
  assert.equal(hero.id, oldHero.id)
  assert.equal(hero.summary, undefined)
  assert.deepEqual(hero.notes, oldHero.notes)
  assert.deepEqual(childLabelsOf(nodes, hero), ['My Quest'])
  assert.ok(BUILT_IN_SUMMARIES['The Hero|Mark & Pearson'])
  assert.equal(BUILT_IN_SUMMARIES['The Hero'], OLD_HERO_SUMMARY)

  const jungHero = before.find((n) => n.label === 'The Hero' && n.isCustom)
  assert.deepEqual(nodes.find((n) => n.id === jungHero.id), jungHero)

  const sage = nodes.find((n) => n.label === 'The Sage')
  assert.equal(sage.summary, undefined)
  assert.equal(nodes.find((n) => n.label === 'Universal Archetypal Figures/Patterns').summary, undefined)
  const lover = nodes.find((n) => n.label === 'The Lover')
  assert.deepEqual(lover, old.get(lover.id))

  const again = normalize(nodes, appSummary)
  assert.equal(again.changed, false)
  assert.deepEqual(again.nodes, nodes)
})

test('without a Jung tree a figure holding owner content stays as a custom node', () => {
  const before = archetypesMap({
    withJungTree: false,
    figureExtras: { 'The Child': { notes: [{ id: 'note-child', text: 'keep me', level: 0 }] } },
  })
  const summaries = { 'The Child': 'Built-in child summary.' }
  const structural = applyStructuralMigrations(before, (label) => summaries[label] || '', TOPIC_SUBDIVISIONS)
  const { nodes } = removeStalePredefinedChildren(structural.nodes, TOPIC_SUBDIVISIONS)

  const child = nodes.find((n) => n.label === 'The Child')
  assert.equal(child.isCustom, true)
  assert.equal(child.summary, 'Built-in child summary.')
  assert.deepEqual(child.notes.map((n) => n.id), ['note-child'])
  assert.match(pathOf(nodes, child), /Universal Archetypal Figures\/Patterns > The Child$/)
  assert.equal(nodes.some((n) => n.label === 'The Great Mother'), false)
})

test('an unexpanded Jungian Archetypes is renamed and gains a combinations sibling', () => {
  const before = buildMap(['Root', [['Personality Psychology', [
    ['Archetypes', [['Jungian Archetypes', [], { summary: 'My own words.' }]]],
  ]]]])
  const { nodes, changed } = normalize(before, appSummary)
  assert.equal(changed, true)
  const archetypes = nodes.find((n) => n.label === 'Archetypes')
  assert.deepEqual(childLabelsOf(nodes, archetypes), [MARK_PEARSON, 'My Archetype Combinations'])
  assert.equal(nodes.find((n) => n.label === MARK_PEARSON).summary, 'My own words.')
  assert.equal(nodes.length, before.length + 1)
  assert.equal(normalize(nodes, appSummary).changed, false)
})

test('archetype migration leaves Personal and custom copies alone', () => {
  const before = buildMap(['Root', [
    ['Personality Psychology', [['Archetypes']]],
    ['Personal', [
      ['Jungian Archetypes', [['The Trickster', [], { isPersonal: true }]], { isPersonal: true }],
    ], { isPersonal: true }],
    ['Notes', [['Archetypes', [['Jungian Archetypes', [], { isCustom: true }]], { isCustom: true }]], { isCustom: true }],
  ]])
  const { nodes, changed } = applyStructuralMigrations(before, () => '', TOPIC_SUBDIVISIONS)
  assert.equal(changed, false)
  assert.deepEqual(nodes, before)
})

const JUNGIAN_ARCHETYPES = 'Jungian Archetypes|Analytical Psychology'
const JUNG_FIGURES = ['The Great Mother', 'The Wise Old Man', 'The Child', 'The Trickster', 'The Hero|Jungian']

test('the taxonomy gives Jung\'s Analytical Psychology its own archetypes branch', () => {
  assert.deepEqual([...TOPIC_SUBDIVISIONS['Jung\'s Analytical Psychology']], [JUNGIAN_ARCHETYPES])
  assert.deepEqual([...TOPIC_SUBDIVISIONS[JUNGIAN_ARCHETYPES]], ['The Archetypes of Orientation', 'Archetypal Figures|Jungian'])
  assert.deepEqual([...TOPIC_SUBDIVISIONS['The Archetypes of Orientation']], ['The Self', 'The Persona', 'Shadow Aspect', 'The Anima/Animus'])
  assert.deepEqual([...TOPIC_SUBDIVISIONS['Archetypal Figures|Jungian']], JUNG_FIGURES)
  for (const label of [JUNGIAN_ARCHETYPES, 'The Archetypes of Orientation', 'Archetypal Figures|Jungian', ...TOPIC_SUBDIVISIONS['The Archetypes of Orientation'], ...JUNG_FIGURES]) {
    assert.ok(BUILT_IN_SUMMARIES[label], label)
  }
  assert.equal(BUILT_IN_SUMMARIES['The Hero|Jungian'], BUILT_IN_SUMMARIES['The Hero'])
})

test('migration 41 moves a stored Shadow Aspect into the Jungian archetypes branch', () => {
  const before = buildMap(['Root', [['Depth Psychology', [
    ['Jung\'s Analytical Psychology', [
      ['Shadow Aspect', [['My Shadow Work', [], { isCustom: true }]], { notes: [{ id: 'note-shadow', text: 'mine', level: 0 }] }],
      ['My Jung Notes', [], { isCustom: true }],
    ]],
    ['Freud\'s Psychoanalysis'],
    ['Adler\'s Individual Psychology'],
  ]]]])
  const shadow = before.find((n) => n.label === 'Shadow Aspect')
  const { nodes, changed } = normalize(before, appSummary)
  assert.equal(changed, true)
  assert.deepEqual(orphansOf(nodes), [])

  const jung = nodes.find((n) => n.label === 'Jung\'s Analytical Psychology')
  assert.deepEqual(childLabelsOf(nodes, jung), [JUNGIAN_ARCHETYPES, 'My Jung Notes'])
  const archetypes = nodes.find((n) => n.label === JUNGIAN_ARCHETYPES)
  assert.deepEqual(childLabelsOf(nodes, archetypes), ['Archetypal Figures|Jungian', 'The Archetypes of Orientation'])
  const orientation = nodes.find((n) => n.label === 'The Archetypes of Orientation')
  assert.deepEqual(childLabelsOf(nodes, orientation), [...TOPIC_SUBDIVISIONS['The Archetypes of Orientation']].sort())

  const moved = nodes.filter((n) => n.label === 'Shadow Aspect')
  assert.equal(moved.length, 1)
  assert.equal(moved[0].id, shadow.id)
  assert.equal(moved[0].parentId, orientation.id)
  assert.deepEqual(moved[0].notes, shadow.notes)
  assert.deepEqual(childLabelsOf(nodes, moved[0]), ['My Shadow Work'])

  const again = normalize(nodes, appSummary)
  assert.equal(again.changed, false)
  assert.deepEqual(again.nodes, nodes)
})

test('migration 41 leaves an unexpanded Jung\'s Analytical Psychology and the Mark & Pearson branch alone', () => {
  const before = buildMap(['Root', [
    ['Depth Psychology', [['Jung\'s Analytical Psychology'], ['Freud\'s Psychoanalysis'], ['Adler\'s Individual Psychology']]],
    ['Personality Psychology', [builtIn('Archetypes')]],
  ]])
  const { nodes, changed } = normalize(before, appSummary)
  assert.equal(changed, false)
  assert.deepEqual(nodes, before)
})

const panasMap = () => buildMap(['Root', [['Positive And Negative Affect Schedule (PANAS)', [
  ['Positive Affect'],
  ['Negative Affect'],
  ['Results|PANAS', [
    ['Cheerleader Archetype', [['Good Emotional Regulation Skills']], { notes: [{ id: 'note-cheer', text: 'me?', level: 0 }] }],
    ['Judge/Surgeon Archetype'],
    ['Mad Scientist Archetype', [['High Potential for Emotional Intelligence'], ['Sensitive to Nuance'], ['Wide Emotional Range']]],
    ['Poet Archetype', [], { summary: 'My poet summary.' }],
  ]],
]]]])

test('PANAS profiles take the Archer & Garcia names and keep their nicknames, notes and children', () => {
  const renames = {
    'Cheerleader Archetype': 'Self-fulfilling (Cheerleader)',
    'Mad Scientist Archetype': 'High affective (Mad Scientist)',
    'Judge/Surgeon Archetype': 'Low affective (Judge/Surgeon)',
    'Poet Archetype': 'Self-destructive (Poet)',
  }
  const before = panasMap()
  const { nodes, changed } = normalize(before)
  assert.equal(changed, true)
  assert.equal(nodes.length, before.length)
  for (const node of before) {
    const after = nodes.find((n) => n.id === node.id)
    assert.deepEqual(after, { ...node, label: renames[node.label] || node.label })
  }
  assert.deepEqual([...TOPIC_SUBDIVISIONS['Results|PANAS']].sort(), Object.values(renames).sort())
  assert.equal(BUILT_IN_SUMMARIES['Results|PANAS'], 'Archer & Garcia\'s four affective profiles, built from PANAS\'s two scores: high or low positive affect (PA) combined with high or low negative affect (NA).')
  for (const [label, combo] of [['Self-fulfilling (Cheerleader)', 'High PA + Low NA'], ['High affective (Mad Scientist)', 'High PA + High NA'], ['Low affective (Judge/Surgeon)', 'Low PA + Low NA'], ['Self-destructive (Poet)', 'Low PA + High NA']]) {
    assert.ok(BUILT_IN_SUMMARIES[label].startsWith(`${combo} profile:`), label)
  }
  assert.equal(normalize(nodes).changed, false)
})

test('consolidating a copy with a different summary keeps it as a note on the kept copy', () => {
  const before = buildMap(['Root', [['Psychology', [
    ['Emotions', [], { summary: 'Kept summary.', notes: [{ id: 'note-kept', text: 'kept', level: 0 }] }],
    ['Cognitive Psychology', [['Emotions', [], { summary: 'Copy summary.' }]]],
  ]]]])
  const copy = before.find((n) => n.label === 'Emotions' && n.summary === 'Copy summary.')
  const { nodes, changed } = applyStructuralMigrations(before, () => '', TOPIC_SUBDIVISIONS)

  assert.equal(changed, true)
  const emotions = nodes.filter((n) => n.label === 'Emotions')
  assert.equal(emotions.length, 1)
  assert.equal(emotions[0].summary, 'Kept summary.')
  assert.deepEqual(emotions[0].notes, [
    { id: 'note-kept', text: 'kept', level: 0 },
    { id: `merged-summary-${copy.id}`, text: 'Merged from Root > Psychology > Cognitive Psychology > Emotions: Copy summary.', level: 0 },
  ])

  const again = applyStructuralMigrations(nodes, () => '', TOPIC_SUBDIVISIONS)
  assert.equal(again.changed, false)
  assert.deepEqual(again.nodes, nodes)
})

test('consolidating a copy with the same summary adds no note', () => {
  const before = buildMap(['Root', [['Psychology', [
    ['Emotions', [], { summary: 'Same.' }],
    ['Cognitive Psychology', [['Emotions', [], { summary: 'Same.' }]]],
  ]]]])
  const { nodes } = applyStructuralMigrations(before, () => '', TOPIC_SUBDIVISIONS)
  const emotions = nodes.filter((n) => n.label === 'Emotions')
  assert.equal(emotions.length, 1)
  assert.equal(emotions[0].summary, 'Same.')
  assert.equal(emotions[0].notes, undefined)
})

const rwandaMap = (coldWarCopyExtra = {}) => buildMap(['Contemporary Period (1945 - present)', [
  ['Cold War Era (1947 - 1991)', [
    ['Rwanda During the Cold War Era', [['Rwandan Genocide (1994)', [], coldWarCopyExtra]], { isCustom: true, summary: 'Cold War Rwanda.' }],
  ], { isCustom: true }],
  ['Post-Cold War Era (1991 - 2022)', [
    ['Rwanda During the Post-Cold War Era', [['Rwandan Genocide (1994)', [], { notes: [{ id: 'note-kept', text: 'kept', level: 0 }] }]], { isCustom: true, summary: 'Post-Cold War Rwanda.' }],
  ], { isCustom: true }],
]])

test('the Rwandan Genocide copy under the Cold War era is removed and the post-Cold War copy kept', () => {
  const before = rwandaMap()
  const [coldWarCopy, keptCopy] = before.filter((n) => n.label === 'Rwandan Genocide (1994)')
  const { nodes, changed } = normalize(before, appSummary)

  assert.equal(changed, true)
  assert.deepEqual(nodes, before.filter((n) => n.id !== coldWarCopy.id))
  assert.equal(pathOf(nodes, nodes.find((n) => n.id === keptCopy.id)), 'Contemporary Period (1945 - present) > Post-Cold War Era (1991 - 2022) > Rwanda During the Post-Cold War Era > Rwandan Genocide (1994)')
  assert.ok(nodes.some((n) => n.label === 'Rwanda During the Cold War Era'))
  assert.equal(normalize(nodes, appSummary).changed, false)
})

test('notes on the Cold War era Rwandan Genocide copy move to the post-Cold War copy', () => {
  const before = rwandaMap({ notes: [{ id: 'note-moved', text: 'moved', level: 0 }], summary: 'My own summary.' })
  const coldWarCopy = before.find((n) => n.label === 'Rwandan Genocide (1994)')
  const { nodes } = normalize(before, appSummary)

  const copies = nodes.filter((n) => n.label === 'Rwandan Genocide (1994)')
  assert.equal(copies.length, 1)
  assert.equal(copies[0].summary, 'My own summary.')
  assert.deepEqual(copies[0].notes, [
    { id: 'note-kept', text: 'kept', level: 0 },
    { id: 'note-moved', text: 'moved', level: 0 },
  ])
  assert.ok(!nodes.some((n) => n.id === coldWarCopy.id))
})

test('the built-in Rwanda (1962 - present) keeps its Rwandan Genocide child', () => {
  const before = buildMap(builtIn('Rwanda (1962 - present)'))
  assert.deepEqual([...TOPIC_SUBDIVISIONS['Rwanda (1962 - present)']], ['Rwandan Genocide (1994)'])
  assert.equal(normalize(before, appSummary).changed, false)
})

const relabel = (mapNodes) => applyLabelMigrations(mapNodes, TOPIC_SUBDIVISIONS)

test('history labels take corrected dates and keep their summaries, notes and children', () => {
  const notes = [{ id: 'note-trump', text: 'mine', level: 0 }]
  const lateAntiquitySummary = 'Significantly shaped post-Roman Europe through the consolidation and development of Germanic kingdoms during the late antique period.'
  const carolingianSummary = 'Reflects the consolidation of previously established Germanic kingdoms and the foundational developments leading to the Carolingian Empire.'
  const before = buildMap(['Root', [
    ['Early Middle Ages (476 - 1000)', [
      ['Late Antiquity (500 - 750)', [['Migration Period (500 - 750)', [], { summary: lateAntiquitySummary }]]],
      ['Migration Period (750 - 800)', [['My Carolingian note', [], { isCustom: true }]], { summary: carolingianSummary }],
      ['Carolingian Era (800 - 887)'],
      ['Post-Carolingian Era (887 - 1000)'],
    ]],
    ['America During the Post-Cold War Era', [
      ['First Trump Presidency (2016 - 2020)', [['Tax Cuts', [], { isCustom: true }]], { isCustom: true, summary: 'My summary.', notes }],
    ], { isCustom: true }],
  ]])
  const renames = {
    'First Trump Presidency (2016 - 2020)': 'First Trump Presidency (2017 - 2021)',
    'Migration Period (500 - 750)': 'Migration Period (c. 375 - 568)',
    'Migration Period (750 - 800)': 'Rise of the Carolingians (750 - 800)',
  }
  const { nodes } = normalize(relabel(before).nodes, appSummary)

  assert.equal(nodes.length, before.length)
  for (const node of before.slice(1)) assert.deepEqual(nodes.find((n) => n.id === node.id), { ...node, label: renames[node.label] || node.label })
  assert.deepEqual([...TOPIC_SUBDIVISIONS['Early Middle Ages (476 - 1000)']], ['Late Antiquity (500 - 750)', 'Rise of the Carolingians (750 - 800)', 'Carolingian Era (800 - 887)', 'Post-Carolingian Era (887 - 1000)'])
  assert.deepEqual([...TOPIC_SUBDIVISIONS['Late Antiquity (500 - 750)']], ['Migration Period (c. 375 - 568)'])
  assert.equal(BUILT_IN_SUMMARIES['Migration Period (c. 375 - 568)'], lateAntiquitySummary)
  assert.equal(BUILT_IN_SUMMARIES['Rise of the Carolingians (750 - 800)'], carolingianSummary)
  for (const label of ['Migration Period (500 - 750)', 'Migration Period (750 - 800)']) {
    assert.equal(label in TOPIC_SUBDIVISIONS, false)
    assert.equal(label in BUILT_IN_SUMMARIES, false)
  }
  assert.equal(relabel(nodes).changed, false)
})

test('Operation Northwoods credits the Joint Chiefs and rewrites only an unedited stored summary', () => {
  const [{ label, from, to }] = SUMMARY_MIGRATIONS_BY_VERSION[6]
  assert.equal(label, 'Operation Northwoods (1962)')
  assert.equal(BUILT_IN_SUMMARIES[label], to)
  assert.equal(to, 'A March 1962 Joint Chiefs of Staff proposal, part of the Operation Mongoose anti-Castro planning, to stage false-flag attacks and blame them on Cuba to justify a U.S. invasion; rejected by the Kennedy administration.')
  const notes = [{ id: 'note-northwoods', text: 'mine', level: 0 }]
  const before = buildMap(['Root', [[label, [], { summary: from, notes }], [label, [], { summary: `${from} Mine.` }], [label]]])
  const { nodes, changed } = applySummaryMigrations(before)
  assert.equal(changed, true)
  const [exact, edited, unset] = nodes.filter((n) => n.label === label)
  assert.equal(exact.summary, to)
  assert.equal(exact.notes, notes)
  assert.equal(edited.summary, `${from} Mine.`)
  assert.equal('summary' in unset, false)
  assert.equal(applySummaryMigrations(nodes).changed, false)
})

const MIGRATION_PERIOD = 'Migration Period (c. 375 - 568)'
const MEDIEVAL_MIGRATION_PERIOD = `History > Medieval Period (476 - 1453) > Early Middle Ages (476 - 1000) > Late Antiquity (500 - 750) > ${MIGRATION_PERIOD}`
const ANCIENT_MIGRATION_PERIOD = 'History > Ancient History (3,200 BC - 476 AD) > Late Antiquity (250 - 500 AD) > Migration Period (300 - 500 AD)'
const ANCIENT_MIGRATION_PERIOD_SUMMARY = 'Characterized by significant movements of various peoples, primarily Germanic tribes, leading to widespread upheaval, the decline of the Western Roman Empire, and the emergence of new political entities across Europe.'

const historyWithAncientMigrationPeriod = (ancientCopy, medieval = [builtIn('Medieval Period (476 - 1453)')]) => buildMap(['History', [
  ['Ancient History (3,200 BC - 476 AD)', [
    ['Late Antiquity (250 - 500 AD)', [ancientCopy]],
  ]],
  ...medieval,
]])

const mergedSummaryNote = (mapNodes, text) => ({
  id: `merged-summary-${mapNodes.find((n) => n.label === 'Migration Period (300 - 500 AD)').id}`,
  text: `Merged from ${ANCIENT_MIGRATION_PERIOD}: ${text}`,
  level: 0,
})

test('the ancient Migration Period merges into the medieval one, keeping its summary, notes and children', () => {
  const ancientSummary = 'Movements of Germanic peoples.'
  const before = historyWithAncientMigrationPeriod(['Migration Period (300 - 500 AD)', [['Goths', [], { isCustom: true }]], {
    summary: ancientSummary,
    notes: [{ id: 'note-ancient', text: 'mine', level: 0 }],
  }]).map((n) => (n.label === MIGRATION_PERIOD ? { ...n, summary: 'My medieval summary.' } : n))
  const { nodes, changed } = normalize(before, appSummary)

  assert.equal(changed, true)
  assert.ok(!nodes.some((n) => n.label === 'Migration Period (300 - 500 AD)'))
  const kept = nodes.filter((n) => n.label === MIGRATION_PERIOD)
  assert.equal(kept.length, 1)
  assert.equal(pathOf(nodes, kept[0]), MEDIEVAL_MIGRATION_PERIOD)
  assert.equal(kept[0].summary, 'My medieval summary.')
  assert.deepEqual(kept[0].notes, [
    { id: 'note-ancient', text: 'mine', level: 0 },
    mergedSummaryNote(before, ancientSummary),
  ])
  assert.equal(pathOf(nodes, nodes.find((n) => n.label === 'Goths')), `${MEDIEVAL_MIGRATION_PERIOD} > Goths`)
  // The emptied ancient Late Antiquity goes too (map migration 14).
  assert.equal(nodes.filter((n) => n.label === 'Late Antiquity (250 - 500 AD)').length, 0)
  assert.equal(nodes.filter((n) => n.label === 'Late Antiquity (500 - 750)').length, 1)
  assert.deepEqual(orphansOf(nodes), [])
  assert.equal(normalize(nodes, appSummary).changed, false)
})

test('a bare ancient Migration Period leaves its retired built-in summary as a note on the medieval one', () => {
  const before = historyWithAncientMigrationPeriod(['Migration Period (300 - 500 AD)'])
  const kept = before.find((n) => n.label === MIGRATION_PERIOD)
  const { nodes, changed } = normalize(before, appSummary)

  assert.equal(changed, true)
  assert.deepEqual(nodes, before
    .filter((n) => !['Migration Period (300 - 500 AD)', 'Late Antiquity (250 - 500 AD)'].includes(n.label))
    .map((n) => (n.id === kept.id ? { ...n, notes: [mergedSummaryNote(before, ANCIENT_MIGRATION_PERIOD_SUMMARY)] } : n)))
  assert.equal('Late Antiquity (250 - 500 AD)' in TOPIC_SUBDIVISIONS, false)
  assert.equal('Migration Period (300 - 500 AD)' in TOPIC_SUBDIVISIONS, false)
  assert.equal('Migration Period (300 - 500 AD)' in BUILT_IN_SUMMARIES, false)
  assert.equal(normalize(nodes, appSummary).changed, false)
})

test('the ancient Migration Period merges into a medieval branch that is not stored yet', () => {
  for (const extra of [{}, { notes: [{ id: 'note-ancient', text: 'mine', level: 0 }] }]) {
    const before = historyWithAncientMigrationPeriod(['Migration Period (300 - 500 AD)', [], extra], [])
    const { nodes, changed } = normalize(before, appSummary)

    assert.equal(changed, true)
    assert.ok(!nodes.some((n) => n.label === 'Migration Period (300 - 500 AD)'))
    const kept = nodes.filter((n) => n.label === MIGRATION_PERIOD)
    assert.equal(kept.length, 1)
    assert.equal(pathOf(nodes, kept[0]), MEDIEVAL_MIGRATION_PERIOD)
    assert.deepEqual(kept[0].notes, [...(extra.notes || []), mergedSummaryNote(before, ANCIENT_MIGRATION_PERIOD_SUMMARY)])
    assert.ok(!nodes.some((n) => n.label === 'Late Antiquity (250 - 500 AD)'))
    assert.deepEqual(orphansOf(nodes), [])
    assert.equal(normalize(nodes, appSummary).changed, false)
  }
})

// Production map 7 (admin map backup, 2026-10-21): 32 nodes whose parents
// 515, 516, 1271-1275 and 1510 are no longer stored, plus the chains to their
// homes. Notes and the Personal branch are left out of the fixture.
const map7Orphans = () => JSON.parse(readFileSync(new URL('./fixtures/map7-orphans.json', import.meta.url), 'utf8')).nodes

const reachableFrom = (mapNodes) => {
  const ids = new Set()
  const stack = mapNodes.filter((n) => n.parentId === null).map((n) => n.id)
  while (stack.length > 0) {
    const id = stack.pop()
    ids.add(id)
    for (const child of mapNodes.filter((n) => n.parentId === id)) stack.push(child.id)
  }
  return mapNodes.filter((n) => ids.has(n.id))
}

test('production map 7 puts every orphan back in the tree without losing a summary', () => {
  const before = map7Orphans()
  const byId = new Map(before.map((n) => [n.id, n]))
  assert.equal(orphansOf(before).length, 28)
  assert.equal(before.length - reachableFrom(before).length, 32)

  const { nodes, changed } = normalize(before, appSummary)
  assert.equal(changed, true)
  assert.deepEqual(orphansOf(nodes), [])
  assert.equal(reachableFrom(nodes).length, nodes.length)
  const node = (id) => nodes.find((n) => n.id === id)
  const childrenOf = (id) => nodes.filter((n) => n.parentId === id).map((n) => n.id).sort((a, b) => a - b)

  // Visible copies without a summary take the hidden copy's; hidden copies go.
  for (const [hidden, visible] of [[517, 1811], [518, 1812], [519, 1813], [520, 1814], [521, 1815], [522, 1816], [1290, 1871], [1291, 1872], [1292, 1873], [1293, 1874]]) {
    assert.equal(byId.get(visible).summary, undefined)
    assert.equal(node(visible).summary, byId.get(hidden).summary, byId.get(hidden).label)
    assert.equal(node(visible).notes, undefined)
  }
  for (const id of [517, 518, 519, 520, 521, 522, 1276, 1284, 1277, 1278, 1279, 1280, 1281, 1282, 1283, 1288, 1289, 1290, 1291, 1292, 1293]) {
    assert.equal(node(id), undefined, byId.get(id).label)
  }

  // Unique content moves under its built-in parent, keeping its summary.
  assert.deepEqual(childrenOf(1787), [1268, 1269])
  assert.deepEqual(childrenOf(1812), [1285, 1286, 1287])
  // The hidden Mossad copy is not restored; migration 42 adds a fresh,
  // collapsed built-in one under the stored Alternate Theories instead.
  assert.equal(node(1284), undefined)
  const mossad = nodes.filter((n) => n.label === 'Mossad Killed Kennedy')
  assert.equal(mossad.length, 1)
  assert.deepEqual(childrenOf(1816), [mossad[0].id])
  assert.equal(mossad[0].summary, undefined)
  const aliyahs = nodes.filter((n) => n.label === 'Aliyahs (1882 - 1948)')
  assert.equal(aliyahs.length, 1)
  assert.equal(aliyahs[0].parentId, 1508)
  assert.equal(aliyahs[0].isCustom, undefined)
  // The slot between Balfour Declaration (0) and End of Ottoman Palestine (2).
  assert.equal(aliyahs[0].order, 1)
  assert.deepEqual(childrenOf(aliyahs[0].id), [1522, 1523, 1524, 1525, 1526, 1527])
  for (const id of [1268, 1269, 1285, 1286, 1287, 1522, 1523, 1524, 1525, 1526, 1527]) {
    assert.equal(node(id).summary, byId.get(id).summary)
    assert.equal(node(id).hidden, true)
    assert.equal(node(id).order, undefined)
  }

  // Inauguration and Dulles were refiled under 1961 with the same summaries.
  for (const [hidden, visible] of [[1288, 1808], [1289, 1809]]) {
    assert.equal(node(visible).summary, byId.get(hidden).summary)
  }

  // No hidden summary is lost, and nothing else changes.
  const shown = new Set(reachableFrom(nodes).map((n) => n.summary))
  for (const id of before.filter((n) => !reachableFrom(before).includes(n) && n.id !== 1284).map((n) => n.id)) {
    assert.ok(shown.has(byId.get(id).summary), byId.get(id).label)
  }
  const touched = new Set([1268, 1269, 1285, 1286, 1287, 1522, 1523, 1524, 1525, 1526, 1527, 1811, 1812, 1813, 1814, 1815, 1816, 1871, 1872, 1873, 1874])
  for (const n of reachableFrom(before)) {
    if (!touched.has(n.id)) assert.deepEqual(node(n.id), n, n.label)
  }

  const again = normalize(nodes, appSummary)
  assert.equal(again.changed, false)
  assert.deepEqual(again.nodes, nodes)
})

const jfkMap = (namesakeExtra, orphans) => [
  ...buildMap(['Everything', [
    ['Assassination of President John F. Kennedy (1963)', [['Lee Harvey Oswald (1939 - 1963)', [], namesakeExtra]]],
  ]]),
  ...orphans,
]

test('an orphan never overwrites what the owner wrote on its namesake', () => {
  const before = jfkMap(
    { summary: 'My own words.', notes: [{ id: 'note-visible', text: 'mine', level: 0 }] },
    [
      { id: 100, label: 'Lee Harvey Oswald (1939 - 1963)', parentId: 99, hidden: true, summary: 'Old hidden words.', notes: [{ id: 'note-hidden', text: 'hidden', level: 0 }] },
      { id: 101, label: 'Oswald under Custody (1963)', parentId: 100, hidden: true, summary: 'Custody.' },
    ],
  )
  const { nodes } = normalize(before, appSummary)
  const oswald = nodes.find((n) => n.label === 'Lee Harvey Oswald (1939 - 1963)')
  assert.equal(nodes.filter((n) => n.label === oswald.label).length, 1)
  assert.equal(oswald.summary, 'My own words.')
  assert.deepEqual(oswald.notes.map((n) => n.id), ['note-visible', 'note-hidden', 'merged-summary-100'])
  assert.match(oswald.notes[2].text, /Old hidden words\.$/)
  assert.equal(nodes.find((n) => n.id === 101).parentId, oswald.id)
  assert.deepEqual(orphansOf(nodes), [])
})

test('an orphan with no home stays as stored unless it is bare; a Personal one stays', () => {
  const before = [
    ...buildMap(['Everything', [['Sciences']]]),
    { id: 50, label: 'Somewhere Unknown', parentId: 40, hidden: true, notes: [{ id: 'note-x', text: 'keep', level: 0 }] },
    { id: 51, label: 'Under It', parentId: 50, hidden: true },
    { id: 52, label: 'Nothing Here', parentId: 41, hidden: true },
    { id: 53, label: 'Custom Thing', parentId: 42, hidden: true, isCustom: true },
    { id: 54, label: 'Private', parentId: 43, hidden: true, isPersonal: true, summary: 'private' },
  ]
  const log = []
  const { nodes } = applyStructuralMigrations(before, appSummary, TOPIC_SUBDIVISIONS, log)
  assert.equal(nodes.length, before.length - 1)
  assert.equal(nodes.some((n) => n.id === 52), false)
  for (const id of [1, 2, 50, 51, 53, 54]) assert.deepEqual(nodes.find((n) => n.id === id), before.find((n) => n.id === id))
  assert.equal(log.length, 4)
  assert.ok(log.every((line) => !line.includes('Private')))

  const again = applyStructuralMigrations(nodes, appSummary, TOPIC_SUBDIVISIONS)
  assert.equal(again.changed, false)
  assert.deepEqual(again.nodes, nodes)
})

test('dropping a stale built-in child takes its whole subtree, never leaving orphans', () => {
  const before = buildMap(['Everything', [
    ['Sciences', [
      ['Retired Topic', [['Retired Child', [['Retired Grandchild', [], { summary: 'Stored built-in text.' }]]]], { summary: 'Old.' }],
      ['Owner Topic', [['Built-in Child', [['My Idea', [], { isCustom: true }]]]]],
      ['Noted Topic', [['Noted Child', [], { notes: [{ id: 'note-n', text: 'mine', level: 0 }] }]]],
      ['Natural Sciences'],
    ]],
  ]])
  const sciences = before.find((n) => n.label === 'Sciences')
  const stale = before.filter((n) => n.parentId === sciences.id && n.label !== 'Natural Sciences').map((n) => n.id)
  const builtInTexts = { 'Owner Topic': 'Built-in owner text.', 'Retired Topic': 'Old.', 'Retired Grandchild': 'Stored built-in text.' }
  const { nodes, changed } = dropStaleChildren(before, stale, (label) => builtInTexts[label] || '')

  assert.equal(changed, true)
  assert.deepEqual(orphansOf(nodes), [])
  assert.ok(!nodes.some((n) => n.label.startsWith('Retired')))
  const owner = nodes.find((n) => n.label === 'Owner Topic')
  assert.equal(owner.isCustom, true)
  assert.equal(owner.summary, 'Built-in owner text.')
  assert.ok(nodes.some((n) => n.label === 'My Idea' && n.parentId === nodes.find((m) => m.label === 'Built-in Child').id))
  const noted = nodes.find((n) => n.label === 'Noted Topic')
  assert.equal(noted.isCustom, true)
  assert.equal('summary' in noted, false)
  assert.equal(dropStaleChildren(nodes, [], () => '').changed, false)
})

test('the stale-child prune keeps a retired branch the owner wrote under, as a custom node', () => {
  const before = buildMap(['Everything', [
    ['Sciences', [
      ['Natural Sciences'],
      ['Physics', [['Mechanics', [], { notes: [{ id: 'note-m', text: 'mine', level: 0 }] }]], { summary: 'Stored built-in text.' }],
      ['Chemistry', [['Organic Chemistry', [], { summary: 'Stored built-in text.' }]]],
    ]],
  ]])
  assert.ok(!TOPIC_SUBDIVISIONS.Sciences.includes('Physics'))
  const builtInText = () => 'Stored built-in text.'
  const { nodes } = removeStalePredefinedChildren(before, TOPIC_SUBDIVISIONS, builtInText)
  assert.deepEqual(orphansOf(nodes), [])
  assert.equal(nodes.find((n) => n.label === 'Physics').isCustom, true)
  assert.equal(nodes.find((n) => n.label === 'Mechanics').notes[0].id, 'note-m')
  assert.ok(!nodes.some((n) => n.label === 'Chemistry' || n.label === 'Organic Chemistry'))
  assert.equal(removeStalePredefinedChildren(nodes, TOPIC_SUBDIVISIONS, builtInText).changed, false)
})

test('the stale-child prune keeps a retired branch whose summary the owner edited, as a custom node', () => {
  const before = buildMap(['Everything', [
    ['Sciences', [
      ['Natural Sciences'],
      ['Chemistry', [['Organic Chemistry', [], { summary: 'My edited words.' }]], { summary: 'Stored built-in text.' }],
    ]],
  ]])
  assert.ok(!TOPIC_SUBDIVISIONS.Sciences.includes('Chemistry'))
  const builtInText = () => 'Stored built-in text.'
  const { nodes, changed } = removeStalePredefinedChildren(before, TOPIC_SUBDIVISIONS, builtInText)
  assert.equal(changed, true)
  assert.deepEqual(orphansOf(nodes), [])
  const chemistry = nodes.find((n) => n.label === 'Chemistry')
  assert.equal(chemistry.isCustom, true)
  assert.equal(chemistry.summary, 'Stored built-in text.')
  const organic = nodes.find((n) => n.label === 'Organic Chemistry')
  assert.equal(organic.parentId, chemistry.id)
  assert.equal(organic.summary, 'My edited words.')
  assert.equal(removeStalePredefinedChildren(nodes, TOPIC_SUBDIVISIONS, builtInText).changed, false)
})

test('Alternate Theories lists Mossad Killed Kennedy as its only built-in child', () => {
  assert.deepEqual([...TOPIC_SUBDIVISIONS['Alternate Theories']], ['Mossad Killed Kennedy'])
})

const ARCHIVED_MOSSAD = () => map7Orphans().find((n) => n.id === 1284)

test('a hidden Mossad Killed Kennedy holding only the archived or built-in text is deleted', () => {
  for (const summary of [ARCHIVED_MOSSAD().summary, appSummary('Mossad Killed Kennedy'), undefined]) {
    const before = [
      ...buildMap(['Everything', [['Alternate Theories']]]),
      { id: 90, label: 'Mossad Killed Kennedy', parentId: 89, hidden: true, summary },
    ]
    const { nodes } = applyStructuralMigrations(before, appSummary, TOPIC_SUBDIVISIONS)
    assert.equal(nodes.some((n) => n.label === 'Mossad Killed Kennedy'), false)
    assert.deepEqual(orphansOf(nodes), [])
  }
})

test('a hidden Mossad Killed Kennedy holding owner content moves, intact, under Alternate Theories', () => {
  const variants = [
    [{ id: 90, label: 'Mossad Killed Kennedy', parentId: 89, hidden: true, summary: 'My own edited words.' }],
    [{ id: 90, label: 'Mossad Killed Kennedy', parentId: 89, hidden: true, notes: [{ id: 'note-m', text: 'mine', level: 0 }] }],
    [
      { id: 90, label: 'Mossad Killed Kennedy', parentId: 89, hidden: true },
      { id: 91, label: 'My Lead', parentId: 90, hidden: true, isCustom: true },
    ],
    [
      { id: 90, label: 'Mossad Killed Kennedy', parentId: 89, hidden: true },
      { id: 91, label: 'Private', parentId: 90, hidden: true, isPersonal: true },
    ],
  ]
  for (const hidden of variants) {
    const before = [...buildMap(['Everything', [['Alternate Theories']]]), ...hidden]
    const { nodes } = applyStructuralMigrations(before, appSummary, TOPIC_SUBDIVISIONS)
    const alternate = nodes.find((n) => n.label === 'Alternate Theories')
    // Its home now lists it, so the orphan is rehomed there, not duplicated.
    assert.deepEqual(nodes.filter((n) => n.label === 'Mossad Killed Kennedy').map((n) => n.id), [90])
    assert.deepEqual(nodes.find((m) => m.id === 90), { ...hidden[0], parentId: alternate.id })
    for (const n of hidden.slice(1)) assert.deepEqual(nodes.find((m) => m.id === n.id), n)
    assert.deepEqual(orphansOf(nodes), [])
  }
})

test('a reachable Mossad Killed Kennedy survives the full normalize', () => {
  for (const extra of [{}, { summary: ARCHIVED_MOSSAD().summary }, { summary: 'Mine.' }]) {
    const before = buildMap(['Root', [
      ['Assassination of President John F. Kennedy (1963)', [['Alternate Theories', [['Mossad Killed Kennedy', [], extra]]]]],
    ]])
    const { nodes, changed } = normalize(before, appSummary)
    assert.equal(changed, false)
    assert.deepEqual(nodes, before)
  }
})

const FINE_ARTS_SUMMARY = 'The visual and performing arts created primarily for aesthetic and expressive purposes, including film, painting, and sculpture.'

// Arts as stored in the live map (2026-10-21): Arts and Visual Arts expanded,
// Film under the Fine Arts wrapper and Video Games under Interactive Art, all
// collapsed. `fineArtsExtra` and `film` let a test vary those two nodes.
const artsMap = ({ fineArtsExtra = {}, film = builtIn('Film', { hidden: true }), videoGames = true } = {}) => {
  const hidden = (label, children = [], extra = {}) => [label, children, { hidden: true, ...extra }]
  return buildMap(['Root', [
    ['Humanities', [
      ['Arts', [
        ['Literature'],
        ['Visual Arts', [
          ...['Painting', 'Sculpture', 'Architecture', 'Photography', 'Installation Art'].map((label) => hidden(label)),
          hidden('Fine Arts', film ? [film] : [], fineArtsExtra),
          hidden('Digital Art', [
            ...['Digital Painting', 'Digital Sculpture', 'Virtual Reality Art', 'Generative Art'].map((label) => hidden(label)),
            hidden('Interactive Art', videoGames ? [builtIn('Video Games', { hidden: true })] : []),
          ]),
          ...['Graphic Design', 'Printmaking', 'Design Principles'].map((label) => hidden(label)),
        ]],
        ['Performing Arts'],
        ['Music'],
        ['Design'],
      ]],
    ]],
  ], { isCustom: true }])
}

const withHidden = (tuple) => [tuple[0], tuple[1].map(withHidden), { hidden: true, ...tuple[2] }]

test('the taxonomy files Film and Video Games under Arts > Media Arts', () => {
  assert.ok(TOPIC_SUBDIVISIONS.Arts.includes('Media Arts'))
  assert.deepEqual([...TOPIC_SUBDIVISIONS['Media Arts']], ['Film', 'Video Games'])
  assert.ok(!TOPIC_SUBDIVISIONS['Visual Arts'].includes('Fine Arts'))
  assert.equal(TOPIC_SUBDIVISIONS['Fine Arts'], undefined)
  assert.ok(!(TOPIC_SUBDIVISIONS['Interactive Art'] || []).includes('Video Games'))
  assert.ok(TOPIC_SUBDIVISIONS['Digital Art'].includes('Interactive Art'))
  assert.ok(appSummary('Media Arts'))
  assert.equal(appSummary('Fine Arts'), '')
})

test('Film and Video Games move under a new Media Arts with their whole subtrees, and Fine Arts goes', () => {
  const film = withHidden(builtIn('Film'))
  const movies = film[1].find(([label]) => label === 'Movies')
  movies[1].push(['My Watchlist', [], { isCustom: true, hidden: true, order: 0 }])
  movies[2].notes = [{ id: 'note-movies', text: 'mine', level: 0 }]
  film[2].summary = 'My own film summary.'
  const before = artsMap({ film })
  const byLabel = (mapNodes, label) => mapNodes.filter((n) => n.label === label)
  const [filmBefore] = byLabel(before, 'Film')
  const [gamesBefore] = byLabel(before, 'Video Games')
  const filmSubtree = descendantsOf(before, filmBefore.id)
  const gamesSubtree = descendantsOf(before, gamesBefore.id)
  assert.ok(filmSubtree.length > 50)
  assert.ok(gamesSubtree.length > 0)

  const { nodes, changed } = normalize(before, appSummary)

  assert.equal(changed, true)
  assert.deepEqual(orphansOf(nodes), [])
  assert.equal(nodes.length, before.length)
  const [mediaArts] = byLabel(nodes, 'Media Arts')
  assert.equal(pathOf(nodes, mediaArts), 'Root > Humanities > Arts > Media Arts')
  assert.equal(mediaArts.hidden, false)
  assert.ok(!mediaArts.isCustom)
  assert.deepEqual(byLabel(nodes, 'Fine Arts'), [])

  for (const [moved, subtree] of [[filmBefore, filmSubtree], [gamesBefore, gamesSubtree]]) {
    const after = nodes.find((n) => n.id === moved.id)
    assert.equal(pathOf(nodes, after), `Root > Humanities > Arts > Media Arts > ${moved.label}`)
    assert.equal(after.hidden, true)
    assert.equal(after.summary, moved.summary)
    assert.deepEqual(descendantsOf(nodes, moved.id), subtree)
  }

  const interactiveArt = byLabel(nodes, 'Interactive Art')
  assert.equal(interactiveArt.length, 1)
  assert.equal(pathOf(nodes, interactiveArt[0]), 'Root > Humanities > Arts > Visual Arts > Digital Art > Interactive Art')
  assert.deepEqual(descendantsOf(nodes, interactiveArt[0].id), [])
  assert.equal(normalize(nodes, appSummary).changed, false)
})

test('a Fine Arts the owner wrote on stays under Visual Arts as a custom node', () => {
  const extras = [
    { notes: [{ id: 'note-fine', text: 'mine', level: 0 }] },
    { summary: 'My own fine arts summary.' },
  ]
  for (const fineArtsExtra of extras) {
    const before = artsMap({ fineArtsExtra })
    const fineArts = before.find((n) => n.label === 'Fine Arts')
    const { nodes } = normalize(before, appSummary)

    const kept = nodes.find((n) => n.id === fineArts.id)
    assert.equal(pathOf(nodes, kept), 'Root > Humanities > Arts > Visual Arts > Fine Arts')
    assert.equal(kept.isCustom, true)
    assert.equal(kept.summary, fineArtsExtra.summary || FINE_ARTS_SUMMARY)
    assert.deepEqual(kept.notes, fineArtsExtra.notes)
    assert.deepEqual(descendantsOf(nodes, fineArts.id), [])
    assert.equal(pathOf(nodes, nodes.find((n) => n.label === 'Film')), 'Root > Humanities > Arts > Media Arts > Film')
    assert.equal(normalize(nodes, appSummary).changed, false)
  }
})

test('a Fine Arts holding only a stored copy of its retired summary is removed', () => {
  const { nodes } = normalize(artsMap({ fineArtsExtra: { summary: FINE_ARTS_SUMMARY } }), appSummary)
  assert.deepEqual(nodes.filter((n) => n.label === 'Fine Arts'), [])
})

test('a Fine Arts the owner added a custom child to stays with it', () => {
  const before = artsMap({ film: null, fineArtsExtra: {} })
  const fineArts = before.find((n) => n.label === 'Fine Arts')
  before.push({ id: 9999, label: 'My Sketches', parentId: fineArts.id, hidden: true, isCustom: true })
  const { nodes } = normalize(before, appSummary)
  assert.equal(nodes.find((n) => n.id === fineArts.id).isCustom, true)
  assert.equal(nodes.find((n) => n.id === 9999).parentId, fineArts.id)
})

test('Media Arts gets the built-in children that were not stored yet', () => {
  const { nodes } = normalize(artsMap({ videoGames: false }), appSummary)
  const mediaArts = nodes.find((n) => n.label === 'Media Arts')
  const children = nodes.filter((n) => n.parentId === mediaArts.id)
  assert.deepEqual(children.map((n) => n.label).sort(), ['Film', 'Video Games'])
  assert.ok(children.every((n) => n.hidden))
  assert.equal(normalize(nodes, appSummary).changed, false)

  // An unexpanded Fine Arts leaves Media Arts unexpanded, to generate both on expand.
  const unexpanded = normalize(artsMap({ film: null, videoGames: false }), appSummary).nodes
  const bare = unexpanded.find((n) => n.label === 'Media Arts')
  assert.deepEqual(unexpanded.filter((n) => n.parentId === bare.id), [])
  assert.deepEqual(unexpanded.filter((n) => n.label === 'Fine Arts'), [])
})

test('the Media Arts move leaves maps without those nodes, and Personal or custom copies, alone', () => {
  const unexpanded = buildMap(['Root', [['Humanities', [['Arts']]]], { isCustom: true }])
  assert.equal(normalize(unexpanded, appSummary).changed, false)

  const before = buildMap(['Root', [
    ['Arts', [
      ['Literature', [['Film', [['Notes on Film', [], { isCustom: true }]], { isCustom: true }]]],
      ['Visual Arts'], ['Performing Arts'], ['Music'], ['Design'],
    ]],
    ['Personal', [['Fine Arts', [['Film']], { isPersonal: true }]], { isPersonal: true }],
  ], { isCustom: true }])
  const { nodes } = normalize(before, appSummary)
  for (const node of before.filter((n) => n.label === 'Film' || n.label === 'Fine Arts')) {
    assert.deepEqual(nodes.find((n) => n.id === node.id), node)
  }
  const mediaArts = nodes.filter((n) => n.label === 'Media Arts')
  assert.equal(mediaArts.length, 1)
  assert.deepEqual(nodes.filter((n) => n.parentId === mediaArts[0].id), [])
})

test('built-in Solidity, JavaScript, shell and Ethereum summaries are corrected, and stored copies rewritten', () => {
  const migrations = SUMMARY_MIGRATIONS_BY_VERSION[9]
  for (const { label, to } of migrations) assert.equal(BUILT_IN_SUMMARIES[label], to)
  const retired = ['stack-stored', 'heap-stored', 'stored directly on the stack', 'stored on the stack', 'returning null or undefined', 'generates a unique 256-bit', 'distinguished from pure/view', 'See: Types/Data Types → Modules', '~17-second', 'Linux distributions and macOS']
  for (const text of Object.values(BUILT_IN_SUMMARIES)) {
    for (const phrase of retired) assert.equal(text.includes(phrase), false, `${phrase} in ${text}`)
  }

  const before = buildMap(['Root', [
    ...migrations.map(({ label, from }) => [label, [], { summary: from }]),
    ['Bash', [], { summary: 'My own Bash notes.' }],
    ['Uncles'],
  ]])
  const { nodes, changed } = applySummaryMigrations(before)
  assert.equal(changed, true)
  migrations.forEach(({ to }, index) => assert.equal(nodes[index + 1].summary, to))
  assert.equal(nodes.at(-2).summary, 'My own Bash notes.')
  assert.equal('summary' in nodes.at(-1), false)
  assert.equal(applySummaryMigrations(nodes).changed, false)
})

// The custom Solidity nodes of production map 7, as stored on 2026-10-21.
const SOLIDITY_NODES = [
  { id: 2465, label: 'address x y = z;', parentId: 1197, hidden: false },
  { id: 2467, label: 'x', parentId: 2465, hidden: false, isCustom: true, order: 0, summary: 'the variable name' },
  { id: 3059, label: 'y', parentId: 2465, hidden: false, isCustom: true, order: 1, summary: 'optional visibility modifiers' },
  { id: 3060, label: 'Options', parentId: 3059, hidden: true, isCustom: true },
  { id: 2468, label: 'z', parentId: 2465, hidden: false, isCustom: true, order: 2, summary: 'the Ethereum address value, where 0x indicates it\'s a hexadecimal number.' },
  { id: 3071, label: 'y', parentId: 2475, hidden: false, isCustom: true, summary: 'optional visibility modifiers' },
  { id: 3295, label: 'x[y]', parentId: 3294, hidden: false, isCustom: true, summary: 'Selects any element that has the attribute x, regardless of its value.' },
  { id: 2419, label: '>=0.8.7', parentId: 2418, hidden: false, isCustom: true, summary: 'Returns true if the left operand is greater than or equal to the right operand.' },
  { id: 2603, label: '^0.8.7', parentId: 2418, hidden: false, isCustom: true },
  { id: 2604, label: '0.8.7', parentId: 2418, hidden: false, isCustom: true },
  { id: 2427, label: 'True', parentId: 2426, hidden: false, isCustom: true },
  { id: 2428, label: 'False', parentId: 2426, hidden: false, isCustom: true },
  { id: 3105, label: 'Default Value', parentId: 2425, hidden: false, isCustom: true, summary: 'False' },
  { id: 3414, label: 'selfdestruct', parentId: 1204, hidden: false, isCustom: true, summary: 'destroys a contract and forwards its remaining ETH balance to a specified address, though it is deprecated and its behavior is changing in future Ethereum upgrades.' },
  { id: 3316, label: 'x', parentId: 3315, hidden: false, isCustom: true, summary: 'the name of the event.  Typically contractname_event (this is an industry standard.' },
  { id: 3293, label: 'Arrays', parentId: 3244, hidden: false, isCustom: true, summary: 'A fixed-size, contiguous block of memory storing elements of the same type with O(1) random access.' },
  { id: 3183, label: 'Custom Errors', parentId: 3171, hidden: false, isCustom: true, summary: 'named, optionally parameterized error types declared at the contract level that can only be triggered with revert, and are more gas efficient than string messages.' },
]

test('custom Solidity nodes of map 7 take corrected labels and summaries', () => {
  const { nodes, changed } = applyNodeEdits(SOLIDITY_NODES)
  assert.equal(changed, true)
  const byId = new Map(nodes.map((n) => [n.id, n]))
  assert.match(byId.get(3295).summary, /^Mapping access: returns the value stored for key y in mapping x/)
  assert.match(byId.get(2419).summary, /0\.8\.7 or newer/)
  assert.match(byId.get(2603).summary, />=0\.8\.7 <0\.9\.0/)
  assert.equal(byId.get(2604).summary, 'Exactly compiler version 0.8.7.')
  assert.deepEqual([2427, 2428].map((id) => byId.get(id).label), ['true', 'false'])
  assert.equal(byId.get(3105).summary, 'false')
  assert.match(byId.get(3414).summary, /EIP-6780/)
  assert.match(byId.get(3316).summary, /CapWords/)
  assert.match(byId.get(3293).summary, /fixed or dynamic length/)
  assert.match(byId.get(3183).summary, /require\(condition, MyError\(\)\)/)
  // Only labels, summaries and the swapped orders change, and only on edited nodes.
  const editedIds = new Set(NODE_EDITS_BY_VERSION[9].flatMap((edit) => (edit.swap || [edit]).map(({ id }) => id)))
  for (const node of SOLIDITY_NODES) {
    const strip = (n) => Object.fromEntries(Object.entries(n).filter(([key]) => !['label', 'summary', 'order'].includes(key)))
    assert.deepEqual(editedIds.has(node.id) ? strip(byId.get(node.id)) : byId.get(node.id), editedIds.has(node.id) ? strip(node) : node)
  }
  assert.equal(applyNodeEdits(nodes).changed, false)
})

test('address x y = z; puts visibility before the name, keeping each placeholder\'s summary and subtree', () => {
  const { nodes } = applyNodeEdits(SOLIDITY_NODES)
  const children = nodes.filter((n) => n.parentId === 2465).sort((a, b) => a.order - b.order)
  assert.deepEqual(children.map((n) => [n.label, n.summary]), [
    ['x', 'optional visibility modifiers'],
    ['y', 'the variable name'],
    ['z', 'the Ethereum address value, where 0x indicates it\'s a hexadecimal number.'],
  ])
  assert.equal(nodes.find((n) => n.id === 3060).parentId, 3059)
  // The bytes placeholder with the same text is already in the right order.
  assert.deepEqual(nodes.find((n) => n.id === 3071), SOLIDITY_NODES.find((n) => n.id === 3071))

  // Without stored orders the swap adds none.
  const unordered = SOLIDITY_NODES.map((node) => Object.fromEntries(Object.entries(node).filter(([key]) => key !== 'order')))
  const swapped = applyNodeEdits(unordered).nodes
  assert.deepEqual([2467, 3059].map((id) => swapped.find((n) => n.id === id)), [
    { id: 2467, label: 'y', parentId: 2465, hidden: false, isCustom: true, summary: 'the variable name' },
    { id: 3059, label: 'x', parentId: 2465, hidden: false, isCustom: true, summary: 'optional visibility modifiers' },
  ])
})

test('node edits leave nodes the owner has edited, and other maps\' nodes, alone', () => {
  const edited = SOLIDITY_NODES.map((node) => {
    if (node.id === 3295) return { ...node, summary: 'Mine.' }
    if (node.id === 2427) return { ...node, label: 'TRUE' }
    if (node.id === 2603) return { ...node, summary: 'Caret range.' }
    if (node.id === 3059) return { ...node, summary: 'visibility' }
    return node
  })
  const byId = new Map(applyNodeEdits(edited).nodes.map((n) => [n.id, n]))
  for (const id of [3295, 2427, 2603, 2467, 3059]) assert.deepEqual(byId.get(id), edited.find((n) => n.id === id))
  assert.equal(byId.get(2428).label, 'false')

  // The same labels and text under other ids are not touched.
  const elsewhere = SOLIDITY_NODES.map((node) => ({ ...node, id: node.id + 100000 }))
  assert.equal(applyNodeEdits(elsewhere).changed, false)

  // A built-in node that shares an edited id and text is not touched.
  const builtInArrays = { id: 3293, label: 'Arrays', parentId: 12, hidden: false, summary: SOLIDITY_NODES.find((n) => n.id === 3293).summary }
  assert.equal(builtInArrays.summary, BUILT_IN_SUMMARIES.Arrays)
  const builtIn = applyNodeEdits([builtInArrays])
  assert.equal(builtIn.changed, false)
  assert.deepEqual(builtIn.nodes, [builtInArrays])
})

const OLD_SERMON = '5:13–7:27 (The Sermon on the Mount)'
const SERMON = '5–7 (The Sermon on the Mount)'
const BEATITUDES = '5:1–12 (The Beatitudes)'
const GALILEAN_MINISTRY = '4:12–9:35 (The Galilean Ministry Begins)'
const OLD_JOB_REPLY = '23–24 (Job\'s Sixth Response)'
const OLD_PETER = '18:15-27 (Peter\'s First Denial and High Priest Questioning)'
const PETER = '18:15-27 (Peter\'s Denials and Jesus Before Annas)'
const OLD_PETER_SUMMARY = 'Peter follows into the high priest\'s courtyard and denies Jesus twice at the gate; meanwhile Jesus is questioned about his teaching and struck by a guard.'
const PSALMS_19_24 = '19–24 (God\'s Glory, Law, and Kingship)'
const PSALM_21 = '21 (The King\'s Joy in God\'s Strength)'
const ASSYRIA = '14:24–27 (The Oracle Against Assyria)'
const PHILISTIA = '14:28–32 (The Oracle Against Philistia)'
const ISAIAH_29 = 'Do not rejoice, all you Philistines, that the rod that struck you is broken; from the root of that snake will spring up a viper, its fruit will be a darting, venomous serpent.'

// Rewrites a built-in tuple tree the way the taxonomy stood before migration 10.
const toOldBible = ([label, children, extra]) => {
  const old = children.map(toOldBible)
  if (label === SERMON) return [OLD_SERMON, old.filter(([child]) => child !== BEATITUDES), extra]
  if (label === GALILEAN_MINISTRY) {
    const sermonAt = old.findIndex(([child]) => child === OLD_SERMON)
    const beatitudes = children.find(([child]) => child === SERMON)[1].find(([child]) => child === BEATITUDES)
    return [label, [...old.slice(0, sermonAt), beatitudes, ...old.slice(sermonAt)], extra]
  }
  if (label === '23–24 (Job\'s Seventh Response)') return [OLD_JOB_REPLY, old, extra]
  if (label === PETER) return [OLD_PETER, old, extra]
  if (label === PSALMS_19_24) return [label, old.filter(([child]) => child !== PSALM_21), extra]
  return [label, old, extra]
}

// The Bible books the fixes touch, stored the way the live map held them.
const bibleMap = () => {
  const books = ['Isaiah', 'Job', '1–41 (Book I: Genesis Comparison)', 'Matthew', 'John'].map((label) => toOldBible(builtIn(label)))
  const nodes = buildMap(['Root', books, { isCustom: true }])
  const assyria = nodes.find((n) => n.label === ASSYRIA)
  nodes.push({ id: 5076, label: '29', parentId: assyria.id, hidden: false, isCustom: true, summary: ISAIAH_29, order: 0 })
  return nodes
}

const labelsUnder = (mapNodes, label) => {
  const [parent] = mapNodes.filter((n) => n.label === label)
  return mapNodes.filter((n) => n.parentId === parent.id).map((n) => n.label)
}

test('the taxonomy fixes the Isaiah, Job, Psalms, Matthew and John slips', () => {
  assert.ok(TOPIC_SUBDIVISIONS['22–27 (The Third Cycle of Speeches)'].includes('23–24 (Job\'s Seventh Response)'))
  assert.ok(TOPIC_SUBDIVISIONS.John.includes(PETER))
  assert.ok(appSummary(PETER).includes('three times, once at the gate and twice by the fire'))
  assert.deepEqual([...TOPIC_SUBDIVISIONS[PSALMS_19_24]].map((label) => label.split(' ')[0]), ['19', '20', '21', '22', '23', '24'])
  assert.ok(appSummary(PSALM_21))
  assert.equal(TOPIC_SUBDIVISIONS[SERMON][0], BEATITUDES)
  assert.ok(!TOPIC_SUBDIVISIONS[GALILEAN_MINISTRY].includes(BEATITUDES))
  assert.ok(TOPIC_SUBDIVISIONS[GALILEAN_MINISTRY].includes(SERMON))
  assert.ok(appSummary(SERMON))
  for (const label of [OLD_SERMON, OLD_JOB_REPLY, OLD_PETER]) {
    assert.equal(TOPIC_SUBDIVISIONS[label], undefined)
    assert.equal(appSummary(label), '')
  }
})

test('migration 10 fixes the stored Bible slips without losing notes or children', () => {
  const before = bibleMap()
  const note = { id: 'note-sermon', text: 'mine', level: 0 }
  const sermonBefore = before.find((n) => n.label === OLD_SERMON)
  sermonBefore.notes = [note]
  before.push({ id: 9001, label: 'My Sermon Notes', parentId: sermonBefore.id, hidden: false, isCustom: true, order: 3 })
  const beatitudesBefore = before.find((n) => n.label === BEATITUDES)
  beatitudesBefore.notes = [{ id: 'note-beatitudes', text: 'blessed', level: 0 }]
  const sermonSubtree = descendantsOf(before, sermonBefore.id)

  const { nodes, changed } = normalize(before, appSummary)

  assert.equal(changed, true)
  assert.deepEqual(orphansOf(nodes), [])
  assert.equal(nodes.length, before.length + 1)

  const verse = nodes.find((n) => n.id === 5076)
  assert.equal(pathOf(nodes, verse), `Root > Isaiah > 1–35 (Judgment and Promise) > 13:1–23:18 (Oracles Against the Nations) > ${PHILISTIA} > 29`)
  assert.equal(verse.summary, ISAIAH_29)
  assert.equal(verse.isCustom, true)
  assert.deepEqual(labelsUnder(nodes, ASSYRIA), [])

  assert.deepEqual(nodes.filter((n) => n.label === OLD_JOB_REPLY), [])
  assert.equal(pathOf(nodes, nodes.find((n) => n.label === '23–24 (Job\'s Seventh Response)')), 'Root > Job > 3–31 (The Dialogue Cycles) > 22–27 (The Third Cycle of Speeches) > 23–24 (Job\'s Seventh Response)')
  assert.deepEqual(nodes.filter((n) => n.label === OLD_PETER), [])
  assert.equal(pathOf(nodes, nodes.find((n) => n.label === PETER)), `Root > John > ${PETER}`)

  assert.deepEqual(labelsUnder(nodes, PSALMS_19_24).sort(), [...TOPIC_SUBDIVISIONS[PSALMS_19_24]].sort())
  assert.equal(nodes.find((n) => n.label === PSALM_21).hidden, false)

  const sermon = nodes.find((n) => n.id === sermonBefore.id)
  assert.equal(sermon.label, SERMON)
  assert.deepEqual(sermon.notes, [note])
  assert.equal(pathOf(nodes, sermon), `Root > Matthew > ${GALILEAN_MINISTRY} > ${SERMON}`)
  const beatitudes = nodes.find((n) => n.id === beatitudesBefore.id)
  assert.equal(beatitudes.parentId, sermon.id)
  assert.deepEqual(beatitudes.notes, beatitudesBefore.notes)
  assert.deepEqual(descendantsOf(nodes, sermon.id).filter((n) => n.id !== beatitudes.id), sermonSubtree)
  assert.ok(!labelsUnder(nodes, GALILEAN_MINISTRY).includes(BEATITUDES))

  assert.equal(normalize(nodes, appSummary).changed, false)
})

test('migration 10 leaves nodes the owner already changed alone', () => {
  const before = bibleMap()
  const verse = before.find((n) => n.id === 5076)
  verse.label = '14:29'
  const peter = before.find((n) => n.label === OLD_PETER)
  peter.summary = 'My own summary.'
  const { nodes } = normalize(before, appSummary)

  assert.equal(nodes.find((n) => n.id === 5076).parentId, verse.parentId)
  const renamed = nodes.find((n) => n.id === peter.id)
  assert.equal(renamed.label, PETER)
  assert.equal(renamed.summary, 'My own summary.')

  // Another map's custom 29 under the Assyria oracle has a different id and stays.
  const other = bibleMap()
  other.find((n) => n.id === 5076).id = 6000
  const moved = normalize(other, appSummary).nodes.find((n) => n.id === 6000)
  assert.equal(moved.parentId, other.find((n) => n.label === ASSYRIA).id)
})

test('a stored copy of the old Peter summary is dropped so the corrected one shows', () => {
  const before = bibleMap()
  before.find((n) => n.label === OLD_PETER).summary = OLD_PETER_SUMMARY
  const { nodes } = normalize(before, appSummary)
  assert.equal(nodes.find((n) => n.label === PETER).summary, undefined)
})

test('an unexpanded Sermon on the Mount gets its full built-in set around the Beatitudes', () => {
  const before = buildMap(['Root', [
    ['Matthew', [[GALILEAN_MINISTRY, [
      ['4:12–25 (Jesus Begins His Ministry and Calls the First Disciples)'],
      [BEATITUDES, [], { hidden: true }],
      [OLD_SERMON, [], { hidden: true }],
    ]]]],
  ], { isCustom: true }])
  const { nodes } = normalize(before, appSummary)
  assert.deepEqual([...labelsUnder(nodes, SERMON)].sort(), [...TOPIC_SUBDIVISIONS[SERMON]].sort())
  assert.deepEqual(orphansOf(nodes), [])
  assert.equal(normalize(nodes, appSummary).changed, false)

  // Psalms 19–24 that was never expanded generates Psalm 21 on expand instead.
  const psalms = buildMap(['Root', [['1–41 (Book I: Genesis Comparison)', [[PSALMS_19_24]]]], { isCustom: true }])
  assert.equal(normalize(psalms, appSummary).changed, false)
})

const labelsOf = (mapNodes) => mapNodes.map((n) => n.label)

test('a custom node with an old built-in label is never renamed', () => {
  const before = buildMap(['Everything', [
    ['Humanities', [['Art', [], { isCustom: true }], ['Philosophy', [['Ethics', [], { isCustom: true }]]]]],
    ['Personal', [['Free Will', [], { isPersonal: true }]], { isPersonal: true }],
  ]])
  const { nodes } = relabel(before)
  assert.deepEqual(labelsOf(nodes), labelsOf(before))
})

test('a built-in node with an old label is renamed only under its built-in parent', () => {
  const before = buildMap(['Everything', [
    ['Humanities', [
      ['Art'],
      ['Philosophy', [['Ethics'], ['Metaphysics', [['Free Will vs. Determinism', [['Free Will']]]]]]],
      ['Sociology', [['Ethics']]],
    ]],
  ]])
  const { nodes, changed } = relabel(before)
  assert.equal(changed, true)
  assert.deepEqual(labelsOf(nodes), [
    'Everything', 'Humanities', 'Arts', 'Philosophy', 'Ethics/Moral Philosophy', 'Metaphysics',
    'Free Will vs. Determinism', 'Free Will', 'Sociology', 'Ethics',
  ])
  assert.equal(nodes[0].labelMigrationVersion, LATEST_LABEL_MIGRATION_VERSION)
})

test('renames run once: a second load changes nothing, even a node given an old label since', () => {
  const first = relabel(buildMap(['Everything', [['Humanities', [['Art']]]]])).nodes
  assert.deepEqual(relabel(first), { nodes: first, changed: false })

  const later = first.map((n) => (n.label === 'Arts' ? { ...n, label: 'Art' } : n))
  assert.deepEqual(relabel(later), { nodes: later, changed: false })
})

test('a map that already carries the new labels keeps them, gaining only the version', () => {
  const before = buildMap(['Everything', [
    ['Humanities', [['Arts'], ['History', [['Modern Era (1453 - present)', [['Early Modern Period (1453 - 1789)']]]]]]],
  ]])
  const { nodes, changed } = relabel(before)
  assert.equal(changed, true)
  assert.deepEqual(nodes.slice(1), before.slice(1))
  assert.deepEqual(nodes[0], { ...before[0], labelMigrationVersion: LATEST_LABEL_MIGRATION_VERSION })
  assert.equal(relabel(nodes).changed, false)
})

test('a renamed parent is known when its children are judged', () => {
  const { nodes } = relabel(buildMap(['Everything', [
    ['Humanities', [['History', [['1453 - present Modern Era', [['1453 - 1789 Early Modern Period', [['1300 - 1600 Renaissance']]]]]]]]],
  ]]))
  assert.deepEqual(labelsOf(nodes).slice(3), ['Modern Era (1453 - present)', 'Early Modern Period (1453 - 1789)', 'Renaissance (1300 - 1600)'])
})

test('a map at an older version runs only the newer renames', () => {
  const medieval = ['Medieval Period (476 - 1453)', [['Early Middle Ages (476 - 1000)', [['Migration Period (750 - 800)']]]]]
  const before = buildMap(['Everything', [['Humanities', [['Art'], ['History', [medieval]]]]], { labelMigrationVersion: 2 }])
  const { nodes } = relabel(before)
  assert.deepEqual(labelsOf(nodes).slice(2), ['Art', 'History', 'Medieval Period (476 - 1453)', 'Early Middle Ages (476 - 1000)', 'Rise of the Carolingians (750 - 800)'])
})

test('the owner-requested Trump presidency fix reaches the custom node only under its parent', () => {
  const custom = { isCustom: true }
  const before = buildMap(['Everything', [
    ['America During the Post-Cold War Era', [['First Trump Presidency (2016 - 2020)', [], custom]], custom],
    ['My Notes', [['First Trump Presidency (2016 - 2020)', [], custom]], custom],
  ]])
  const { nodes } = relabel(before)
  assert.deepEqual(labelsOf(nodes).slice(2), ['First Trump Presidency (2017 - 2021)', 'My Notes', 'First Trump Presidency (2016 - 2020)'])
  assert.equal(nodes[2].isCustom, true)
})

test('a built-in node beside a custom namesake is renamed in place, nothing merged', () => {
  const before = buildMap(['Everything', [['Humanities', [
    ['Art', [['Painting'], ['Painting Notes', [], { isCustom: true }]], { notes: [{ id: 'n1', text: 'built-in', level: 0 }] }],
    ['Arts', [['Sculpture Notes', [], { isCustom: true }]], { isCustom: true, notes: [{ id: 'n2', text: 'mine', level: 0 }] }],
  ]]]])
  const { nodes } = relabel(before)
  assert.equal(nodes.length, before.length)
  const art = before.find((n) => n.label === 'Art')
  assert.deepEqual(nodes.find((n) => n.id === art.id), { ...art, label: 'Arts' })
  for (const node of before.filter((n) => n.id !== art.id && n.parentId !== null)) {
    assert.deepEqual(nodes.find((n) => n.id === node.id), node)
  }
})

const HOP = 'History of Philosophy'
const VEDIC = 'Vedic Indian Philosophy (16th c BC - 6th c BC)'
const CLASSICAL_INDIAN = 'Classical Indian Philosophy (6th c BC - 11th c AD)'
const MEDIEVAL_INDIAN = 'Medieval Indian Philosophy (8th c - 18th c)'
const VEDANTA_SCHOOLS = 'Vedanta Schools (8th c - present)'
const NEOPLATONISM = 'Neoplatonism (3rd c AD - 6th c AD)'
const LATE_NEOPLATONISM = 'Late Neoplatonism (350 AD - 500 AD)'
const NOMINALISM = 'Nominalism (11th c - 21st c)'
const EARLY_MODERN = 'Early Modern Western Philosophy (17th c - 18th c)'
const BRITISH_EMPIRICISM = 'British Empiricism (17th c - 18th c)'
const ANALYTIC = 'Analytic Philosophy (1900s - present)'
const CONTINENTAL = 'Continental Philosophy (1920s - present)'
const PHENOMENOLOGY = 'Phenomenology (19th c - present)'
const HERMENEUTICS = 'Hermeneutics (19th c - present)'
const SHANKARA = 'Adi Shankara (788 AD - 820 AD)'
const PROCLUS = 'Proclus (412 AD - 485 AD)'
const HOBBES = 'Thomas Hobbes (1588 - 1679)'
const GASSENDI = 'Pierre Gassendi (1592 - 1655)'
const GOODMAN = 'Nelson Goodman (1906 - 1998)'
const EPICUREANISM = 'Epicureanism (306 BC - present)'
const PHILOSOPHY_OF_SCIENCE = 'Philosophy of Science (20th c - present)'
const GADAMER = 'Hans-Georg Gadamer (1900 - 2002)'
const DARSHANA_FOUNDERS = [
  ['Vyasa (1500 BC)', 'Bādarāyaṇa (Vyāsa) (c. 2nd c BC)', 'Early Vedānta (c. 2nd c BC - 8th c AD)'],
  ['Kapila (7th c BC)', 'Kapila (legendary, c. 6th c BC)', 'Sāṃkhya (c. 6th c BC - 16th c AD)'],
  ['Gautama (6th c BC)', 'Akṣapāda Gautama (c. 2nd c AD)', 'Nyāya (c. 2nd c AD - 10th c AD)'],
  ['Kanada (6th c BC)', 'Kaṇāda (c. 2nd c BC)', 'Vaiśeṣika (c. 2nd c BC - 10th c AD)'],
  ['Jaimini (6th c BC)', 'Jaimini (c. 2nd c BC)', 'Mīmāṃsā (c. 2nd c BC - present)'],
]
const STALE_PRESENT = [
  ['Jürgen Habermas (1929-present)', 'Jürgen Habermas (1929 - 2026)'],
  ['V. Y. Mudimbe (1941-present)', 'V. Y. Mudimbe (1941 - 2025)'],
  ['Paulin J. Hountondji (1942-present)', 'Paulin J. Hountondji (1942 - 2024)'],
  ['Li Zehou (1930-present)', 'Li Zehou (1930 - 2021)'],
]
const NEW_TRADITIONS = [
  'Early Africana Philosophy (c. 24th c BC - 19th c)',
  'Jewish Philosophy (1st c - 21st c)',
  'Byzantine Philosophy (4th c - 15th c)',
  'Korean Philosophy (7th c - 19th c)',
  'Classical and Medieval Japanese Philosophy (794 - 1603)',
  'Latin American and Iberian Philosophy (16th c - 21st c)',
]

// Every label under History of Philosophy, with the parent listing it.
const philosophyParents = () => {
  const parents = new Map()
  const walk = (label) => {
    for (const child of TOPIC_SUBDIVISIONS[label] || []) {
      parents.set(child, [...(parents.get(child) || []), label])
      walk(child)
    }
  }
  walk(HOP)
  return parents
}

test('the History of Philosophy taxonomy files each figure once, in its school', () => {
  const parents = philosophyParents()
  for (const [label, listedBy] of parents) {
    assert.equal(listedBy.length, 1, `${label} is listed by ${listedBy.join(', ')}`)
    assert.ok(Array.isArray(TOPIC_SUBDIVISIONS[label]), `${label} has no taxonomy entry`)
    assert.ok(appSummary(label), `${label} has no summary`)
  }
  assert.deepEqual([...TOPIC_SUBDIVISIONS[VEDIC]], ['Yajnavalkya (8th c BC)'])
  for (const [oldLabel, label, school] of DARSHANA_FOUNDERS) {
    assert.deepEqual(parents.get(label), [school])
    assert.deepEqual(parents.get(school), [CLASSICAL_INDIAN])
    if (oldLabel !== label) {
      assert.equal(TOPIC_SUBDIVISIONS[oldLabel], undefined)
      assert.equal(appSummary(oldLabel), '')
    }
  }
  assert.deepEqual(parents.get(SHANKARA), [VEDANTA_SCHOOLS])
  assert.deepEqual(parents.get(PROCLUS), [LATE_NEOPLATONISM])
  assert.deepEqual(parents.get(HOBBES), [BRITISH_EMPIRICISM])
  assert.deepEqual(parents.get(GASSENDI), [EPICUREANISM])
  assert.deepEqual(parents.get(GOODMAN), [PHILOSOPHY_OF_SCIENCE])
  assert.deepEqual(parents.get(GADAMER), [HERMENEUTICS])
  assert.ok(TOPIC_SUBDIVISIONS[CONTINENTAL].includes('Structuralism (1910s - 1970s)'))
  for (const [oldLabel, label] of STALE_PRESENT) {
    assert.ok(parents.has(label) && !parents.has(oldLabel), label)
  }
})

test('History of Philosophy gains the six missing traditions in chronological order', () => {
  const buckets = TOPIC_SUBDIVISIONS[HOP]
  const after = (label, earlier) => assert.ok(buckets.indexOf(label) > buckets.indexOf(earlier), `${label} after ${earlier}`)
  assert.equal(buckets[0], NEW_TRADITIONS[0])
  after(NEW_TRADITIONS[1], 'Imperial Chinese Philosophy (3rd c BC - 20th c AD)')
  after('Medieval Western Philosophy (5th c - 15th c)', NEW_TRADITIONS[2])
  after(NEW_TRADITIONS[3], 'Medieval Western Philosophy (5th c - 15th c)')
  after('Golden Age Islamic Philosophy (8th c - 13th c)', NEW_TRADITIONS[3])
  after(NEW_TRADITIONS[4], MEDIEVAL_INDIAN)
  after('Edo Japanese Philosophy (1603 - 1868)', NEW_TRADITIONS[4])
  after(NEW_TRADITIONS[5], 'Western Renaissance Philosophy (15th c - 16th c)')
  after(EARLY_MODERN, NEW_TRADITIONS[5])
  for (const tradition of NEW_TRADITIONS) assert.ok(TOPIC_SUBDIVISIONS[tradition].length > 0, tradition)
})

test('migration 11 names only places that exist in the built-in taxonomy', () => {
  const lists = (path, label) => {
    for (let i = 1; i < path.length; i++) assert.ok((TOPIC_SUBDIVISIONS[path[i - 1]] || []).includes(path[i]), `${path[i - 1]} > ${path[i]}`)
    assert.ok(TOPIC_SUBDIVISIONS[path.at(-1)].includes(label), `${path.at(-1)} > ${label}`)
  }
  for (const migration of STRUCTURAL_MIGRATIONS_BY_VERSION[11]) {
    if (migration.add) lists(migration.under, migration.add)
    else if (migration.homePath) lists(migration.homePath, migration.label)
    else {
      // A renamed founder's old label is retired and its new one has a home entry.
      assert.equal(TOPIC_SUBDIVISIONS[migration.rename.at(-1)], undefined)
      assert.ok(STRUCTURAL_MIGRATIONS_BY_VERSION[11].some((m) => m.homePath && m.label === migration.label), migration.label)
    }
  }
})

// Map 7's stored History of Philosophy before this change: every era bucket,
// with the old built-in children stored under the expanded ones.
const storedPhilosophyMap = () => {
  const leaves = (labels) => labels.map((label) => [label])
  const ancient = ['Ancient Western Philosophy (6th c BC - 5th c AD)', [
    ['Ancient Greek Philosophy (6th c BC - 1st c BC)'],
    ['Roman Philosophy (1st c AD - 5th c)'],
    ['Late Antiquity (1st c AD - 6th c AD)', [
      ['Imperial Philosophy (27 BC - 6th c AD)', [[NEOPLATONISM, leaves([
        'Plotinus (~204 AD - 270 AD)', 'Porphyry (234 AD - 305 AD)', 'Iamblichus (245 AD - 325 AD)', 'Hypatia of Alexandria (360 AD - 415 AD)', PROCLUS,
      ])]]],
      ['Early Christian Philosophy (150 AD - 500 AD)'],
      [LATE_NEOPLATONISM, leaves([PROCLUS, 'Damascius (480 - 550)', 'Simplicius of Cilicia (490 - 560)', 'Olympiodorus the Younger (5th c - 6th c)'])],
      ['The Transition to Medieval Philosophy (500 AD - 800 AD)'],
    ]],
  ]]
  const medieval = ['Medieval Western Philosophy (5th c - 15th c)', [
    ['Early Medieval (5th c - 11th c)'],
    ['Scholasticism (11th c - 17th c)', [
      [NOMINALISM, [
        ...leaves(['Roscellinus (1050 - 1125)', 'Peter Abelard (1079 - 1142)', 'William of Ockham (1287 - 1347)']),
        [HOBBES, [], { notes: [{ id: 'note-hobbes', text: 'Leviathan', level: 0 }] }],
        [GASSENDI], [GOODMAN],
      ]],
      ['Thomism (13th c - 21st c)'],
      ['Scotism (13th c - 21st c)'],
    ]],
  ]]
  const contemporary = ['Contemporary Western Philosophy (19th c - 21st c)', [
    ['Pragmatism (1870s - present)'],
    ['Contemporary Political Philosophy (19th c - 21st c)'],
    [ANALYTIC],
    [CONTINENTAL, [
      [PHENOMENOLOGY, [['Edmund Husserl (1859 - 1938)']]],
      [GADAMER, [], { notes: [{ id: 'note-gadamer', text: 'Truth and Method', level: 0 }] }],
      ['Critical Theory (1920s-present)', [
        ['Erich Fromm (1900 - 1980)'],
        ['The Frankfurt School (1923 - present)', leaves(['Walter Benjamin (1892 - 1940)', 'Max Horkheimer (1895 - 1973)', 'Herbert Marcuse (1898 - 1979)', 'Theodor W. Adorno (1903 - 1969)', 'Jürgen Habermas (1929-present)'])],
        ['Slavoj Žižek (1949-present)'],
      ]],
      ['Post-structuralism (1960s-present)'],
      ['Postmodernism (1960-present)'],
    ]],
    ['Cognitive Philosophical Synthesis (1980s - present)'],
  ]]
  const buckets = {
    [VEDIC]: [VEDIC, [
      ['Vyasa (1500 BC)', [], { notes: [{ id: 'note-vyasa', text: 'Brahma Sutras', level: 0 }] }],
      ['Yajnavalkya (8th c BC)'],
      ['Kapila (7th c BC)', [['My Samkhya Notes', [], { isCustom: true }]]],
      ['Gautama (6th c BC)'],
      ['Kanada (6th c BC)'],
      ['Jaimini (6th c BC)'],
      [SHANKARA, [], { notes: [{ id: 'note-shankara', text: 'Advaita', level: 0 }] }],
    ]],
    'Ancient Western Philosophy (6th c BC - 5th c AD)': ancient,
    'Medieval Western Philosophy (5th c - 15th c)': medieval,
    'Modern African Philosophy (20th c - 21st c)': ['Modern African Philosophy (20th c - 21st c)', leaves([
      'Kwasi Wiredu (1931 - 2022)', 'Sophie Oluwole (1935 - 2018)', 'V. Y. Mudimbe (1941-present)', 'Paulin J. Hountondji (1942-present)', 'Kwame Anthony Appiah (1954-present)',
    ])],
    'Contemporary Western Philosophy (19th c - 21st c)': contemporary,
  }
  const oldBuckets = TOPIC_SUBDIVISIONS[HOP].filter((label) => !NEW_TRADITIONS.includes(label))
  return buildMap(['Everything', [['Humanities', [['Philosophy', [[HOP, oldBuckets.map((label) => buckets[label] || [label])]]]]]]])
}

const loadMap = (mapNodes) => {
  const relabelled = relabel(mapNodes)
  const normalized = normalize(relabelled.nodes, appSummary)
  return { nodes: normalized.nodes, changed: relabelled.changed || normalized.changed }
}

const nodeAt = (mapNodes, path) => mapNodes.filter((n) => pathOf(mapNodes, n).endsWith(path.join(' > ')))

test('migration 11 refiles the stored philosophy figures with their ids, notes and children', () => {
  const before = storedPhilosophyMap()
  const idOf = (label) => before.find((n) => n.label === label).id
  const { nodes } = loadMap(before)
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const parentLabel = (node) => byId.get(node.parentId).label

  assert.deepEqual(orphansOf(nodes), [])
  assert.deepEqual(labelsUnder(nodes, VEDIC), ['Yajnavalkya (8th c BC)'])
  for (const [oldLabel, label, school] of DARSHANA_FOUNDERS) {
    const founder = byId.get(idOf(oldLabel))
    assert.equal(founder.label, label)
    assert.equal(pathOf(nodes, founder), `Everything > Humanities > Philosophy > ${HOP} > ${CLASSICAL_INDIAN} > ${school} > ${label}`)
    assert.deepEqual(labelsUnder(nodes, school).sort(), [...TOPIC_SUBDIVISIONS[school]].sort())
  }
  assert.deepEqual(byId.get(idOf('Vyasa (1500 BC)')).notes, [{ id: 'note-vyasa', text: 'Brahma Sutras', level: 0 }])
  assert.equal(parentLabel(nodes.find((n) => n.label === 'My Samkhya Notes')), 'Kapila (legendary, c. 6th c BC)')
  assert.deepEqual(labelsUnder(nodes, CLASSICAL_INDIAN).sort(), [...TOPIC_SUBDIVISIONS[CLASSICAL_INDIAN]].sort())

  const shankara = nodes.filter((n) => n.label === SHANKARA)
  assert.equal(shankara.length, 1)
  assert.equal(shankara[0].id, idOf(SHANKARA))
  assert.equal(parentLabel(shankara[0]), VEDANTA_SCHOOLS)
  assert.deepEqual(shankara[0].notes, [{ id: 'note-shankara', text: 'Advaita', level: 0 }])
  assert.deepEqual(labelsUnder(nodes, MEDIEVAL_INDIAN).sort(), [...TOPIC_SUBDIVISIONS[MEDIEVAL_INDIAN]].sort())
  assert.deepEqual(labelsUnder(nodes, VEDANTA_SCHOOLS).sort(), [...TOPIC_SUBDIVISIONS[VEDANTA_SCHOOLS]].sort())

  const proclus = nodes.filter((n) => n.label === PROCLUS)
  assert.equal(proclus.length, 1)
  assert.equal(parentLabel(proclus[0]), LATE_NEOPLATONISM)
  assert.deepEqual(labelsUnder(nodes, NEOPLATONISM), [...TOPIC_SUBDIVISIONS[NEOPLATONISM]])

  const hobbes = byId.get(idOf(HOBBES))
  assert.equal(pathOf(nodes, hobbes), `Everything > Humanities > Philosophy > ${HOP} > ${EARLY_MODERN} > ${BRITISH_EMPIRICISM} > ${HOBBES}`)
  assert.deepEqual(hobbes.notes, [{ id: 'note-hobbes', text: 'Leviathan', level: 0 }])
  assert.equal(parentLabel(byId.get(idOf(GASSENDI))), EPICUREANISM)
  assert.equal(parentLabel(byId.get(idOf(GOODMAN))), PHILOSOPHY_OF_SCIENCE)
  assert.deepEqual(labelsUnder(nodes, EPICUREANISM).sort(), [...TOPIC_SUBDIVISIONS[EPICUREANISM]].sort())
  assert.deepEqual(labelsUnder(nodes, EARLY_MODERN).sort(), [...TOPIC_SUBDIVISIONS[EARLY_MODERN]].sort())
  assert.deepEqual(labelsUnder(nodes, ANALYTIC).sort(), [...TOPIC_SUBDIVISIONS[ANALYTIC]].sort())
  assert.deepEqual(labelsUnder(nodes, NOMINALISM).sort(), [...TOPIC_SUBDIVISIONS[NOMINALISM]].sort())

  const gadamer = byId.get(idOf(GADAMER))
  assert.equal(parentLabel(gadamer), HERMENEUTICS)
  assert.deepEqual(gadamer.notes, [{ id: 'note-gadamer', text: 'Truth and Method', level: 0 }])
  assert.deepEqual(labelsUnder(nodes, HERMENEUTICS).sort(), [...TOPIC_SUBDIVISIONS[HERMENEUTICS]].sort())
  assert.deepEqual(labelsUnder(nodes, CONTINENTAL).sort(), [...TOPIC_SUBDIVISIONS[CONTINENTAL]].sort())
  assert.deepEqual(labelsUnder(nodes, PHENOMENOLOGY).sort(), [...TOPIC_SUBDIVISIONS[PHENOMENOLOGY]].sort())

  // Expanded parents gain their new built-in children; the stale dates are fixed in place.
  assert.deepEqual(labelsUnder(nodes, HOP).sort(), [...TOPIC_SUBDIVISIONS[HOP]].sort())
  for (const [oldLabel, label] of STALE_PRESENT.filter(([oldLabel]) => before.some((n) => n.label === oldLabel))) {
    assert.equal(byId.get(idOf(oldLabel)).label, label)
  }

  // Every stored built-in node sits where the taxonomy lists it, once.
  const hop = nodes.find((n) => n.label === HOP)
  const seen = new Set()
  for (const node of descendantsOf(nodes, hop.id).filter((n) => !n.isCustom)) {
    assert.ok(TOPIC_SUBDIVISIONS[parentLabel(node)].includes(node.label), pathOf(nodes, node))
    assert.ok(!seen.has(node.label), `${node.label} is stored twice`)
    seen.add(node.label)
  }

  assert.deepEqual(loadMap(nodes), { nodes, changed: false })
})

test('migration 11 leaves an unexpanded History of Philosophy, and custom copies, alone', () => {
  const unexpanded = buildMap(['Everything', [['Humanities', [['Philosophy', TOPIC_SUBDIVISIONS.Philosophy.map((label) => [label])]]]]])
  assert.equal(normalize(unexpanded, appSummary).changed, false)

  const vedic = TOPIC_SUBDIVISIONS[HOP].filter((label) => !NEW_TRADITIONS.includes(label)).map((label) => [label])
  vedic[0] = [VEDIC, [['Yajnavalkya (8th c BC)'], ['Kapila (7th c BC)', [], { isCustom: true }], [SHANKARA, [], { isPersonal: true }]]]
  const before = buildMap(['Everything', [['Humanities', [['Philosophy', [[HOP, vedic]]]]]]])
  const { nodes } = normalize(before, appSummary)
  for (const label of ['Kapila (7th c BC)', SHANKARA]) {
    const node = nodes.find((n) => n.label === label)
    assert.equal(nodeAt(nodes, [VEDIC, label]).length, 1)
    assert.deepEqual(node, before.find((n) => n.label === label))
  }
})

// Migration 12: each figure that sat loose beside the schools of a period or
// tradition, with the school it now belongs to.
const LOOSE_FIGURE_HOMES = [
  ['Heraclitus of Ephesus (535 BC - 475 BC)', 'Milesian School/Ionian School (6th c BC)'],
  ['Plato (~428 BC - ~347 BC)', 'The Academy (c. 387 BC - 1st c BC)'],
  ['Aristotle (384 BC - 322 BC)', 'Peripatetic School (335 BC - 3rd c AD)'],
  ['Bhartṛhari (c. 5th c AD)', 'Vyākaraṇa/Grammarian School (c. 4th c BC - 18th c AD)'],
  ['Albertus Magnus (c. 1200 - 1280)', 'High Scholasticism (13th c - 14th c)'],
  ['Roger Bacon (c. 1214 - 1292)', 'High Scholasticism (13th c - 14th c)'],
  ['Bonaventure (c. 1217 - 1274)', 'High Scholasticism (13th c - 14th c)'],
  ['Marsilius of Padua (c. 1275 - 1342)', 'High Scholasticism (13th c - 14th c)'],
  ['Al-Ghazali (1058 - 1111)', 'Kalām (8th c - present)'],
  ['Al-Kindi (801 - 873)', 'Falsafa (9th c - 12th c)'],
  ['Al-Farabi (872 - 950)', 'Falsafa (9th c - 12th c)'],
  ['Avicenna (Ibn Sina) (980 - 1037)', 'Falsafa (9th c - 12th c)'],
  ['Ibn Bajjah (Avempace) (1085 - 1138)', 'Falsafa (9th c - 12th c)'],
  ['Ibn Tufail (1105 - 1185)', 'Falsafa (9th c - 12th c)'],
  ['Ibn Rushd (Averroes) (1126 - 1198)', 'Falsafa (9th c - 12th c)'],
  ['Abhinavagupta (c. 950 - 1016)', 'Shaiva Philosophy (9th c - present)'],
  ['Basava (1131 - 1167)', 'Shaiva Philosophy (9th c - present)'],
  ['Gangesha Upadhyaya (13th c - 14th c)', 'Nyaya and Vaisheshika (10th c - present)'],
  [GASSENDI, EPICUREANISM],
  ['Joseph Butler (1692 - 1752)', 'The Enlightenment (18th c)'],
  ['Herbert Spencer (1820 - 1903)', 'Utilitarianism (18th c - present)'],
  ['Alfred North Whitehead (1861 - 1947)', 'Process and Life Philosophy (1880s - present)'],
  ['Bernard Bolzano (1781 - 1848)', 'Early Analytic Philosophy (1870s - 1930s)'],
  ['Gottlob Frege (1848 - 1925)', 'Early Analytic Philosophy (1870s - 1930s)'],
  ['Bertrand Russell (1872 - 1970)', 'Early Analytic Philosophy (1870s - 1930s)'],
  ['G. E. Moore (1873 - 1958)', 'Early Analytic Philosophy (1870s - 1930s)'],
  ['Ludwig Wittgenstein (1889 - 1951)', 'Early Analytic Philosophy (1870s - 1930s)'],
  ['Rudolf Carnap (1891 - 1970)', 'Logical Positivism (1920s - 1950s)'],
  ['Alfred Tarski (1901 - 1983)', 'Philosophy of Logic and Mathematics (20th c - present)'],
  ['Kurt Gödel (1906 - 1978)', 'Philosophy of Logic and Mathematics (20th c - present)'],
  [GOODMAN, PHILOSOPHY_OF_SCIENCE],
  ['P. F. Strawson (1919 - 2006)', 'Ordinary Language Philosophy (1940s - 1960s)'],
  ['Willard Van Orman Quine (1908 - 2000)', 'Philosophy of Language (20th c - present)'],
  ['Donald Davidson (1917 - 2003)', 'Philosophy of Language (20th c - present)'],
  ['Saul Kripke (1940 - 2022)', 'Philosophy of Language (20th c - present)'],
  ['David Lewis (1941 - 2001)', 'Philosophy of Language (20th c - present)'],
  ['Hilary Putnam (1926 - 2016)', 'Philosophy of Mind (20th c - present)'],
  ['Wilfrid Sellars (1912 - 1989)', 'Analytic Epistemology (20th c - present)'],
  ['Edmund Gettier (1927 - 2021)', 'Analytic Epistemology (20th c - present)'],
  ['Bernard Williams (1929 - 2003)', 'Analytic Ethics (20th c - present)'],
  ['Derek Parfit (1942 - 2017)', 'Analytic Ethics (20th c - present)'],
  ['Walter Lippmann (1889 - 1974)', 'Classical Liberalism (17th c - present)'],
  ['Isaiah Berlin (1909 - 1997)', 'Classical Liberalism (17th c - present)'],
  ['Alexis de Tocqueville (1805 - 1859)', 'Civic Republicanism (15th c - present)'],
  ['Hannah Arendt (1906 - 1975)', 'Civic Republicanism (15th c - present)'],
  ['Leo Strauss (1899 - 1973)', 'Conservatism (18th c - present)'],
  ['Michael Oakeshott (1901 - 1990)', 'Conservatism (18th c - present)'],
  ['Ayn Rand (1905 - 1982)', 'Objectivism (1940s - present)'],
  ['Charles Taylor (1931-present)', 'Communitarianism (1980s - present)'],
  ['John Rawls (1921 - 2002)', 'Liberal Egalitarianism (1970s - present)'],
  ['Martha Nussbaum (1947-present)', 'Liberal Egalitarianism (1970s - present)'],
  ['Simone Weil (1909 - 1943)', 'Christian Platonism and Religious Thought (20th c)'],
  ['René Girard (1923 - 2015)', 'Christian Platonism and Religious Thought (20th c)'],
]
// Period and tradition nodes that divide into schools; Socrates, who founded
// none, is the one figure left directly under one.
const SCHOOL_DIVIDED = [
  'Pre-Socratic Philosophy (6th c BC - 5th c BC)',
  'Classical Greek Philosophy (5th c BC - 4th c BC)',
  CLASSICAL_INDIAN,
  'Scholasticism (11th c - 17th c)',
  'Golden Age Islamic Philosophy (8th c - 13th c)',
  MEDIEVAL_INDIAN,
  EARLY_MODERN,
  'Late Modern Western Philosophy (19th c)',
  ANALYTIC,
  'Contemporary Political Philosophy (19th c - 21st c)',
  'American Political Philosophy (20th c)',
  CONTINENTAL,
]
const INDEPENDENTS = ['Socrates (469 BC - 399 BC)']

test('migration 12 gives every loose History of Philosophy figure a school', () => {
  const parents = philosophyParents()
  for (const [label, school] of LOOSE_FIGURE_HOMES) assert.deepEqual(parents.get(label), [school], label)
  for (const label of SCHOOL_DIVIDED) {
    for (const child of TOPIC_SUBDIVISIONS[label]) {
      assert.ok(TOPIC_SUBDIVISIONS[child].length > 0 || INDEPENDENTS.includes(child), `${child} hangs loose under ${label}`)
    }
  }
  for (const school of new Set(LOOSE_FIGURE_HOMES.map(([, school]) => school))) {
    assert.ok(appSummary(school), `${school} has no summary`)
  }
})

test('migration 12 names only places that exist in the built-in taxonomy', () => {
  const lists = (path, label) => {
    for (let i = 1; i < path.length; i++) assert.ok((TOPIC_SUBDIVISIONS[path[i - 1]] || []).includes(path[i]), `${path[i - 1]} > ${path[i]}`)
    if (label) assert.ok(TOPIC_SUBDIVISIONS[path.at(-1)].includes(label), `${path.at(-1)} > ${label}`)
  }
  const refiled = new Set()
  for (const migration of STRUCTURAL_MIGRATIONS_BY_VERSION[12]) {
    if (migration.add) {
      lists(migration.under, migration.add)
      continue
    }
    lists(migration.into)
    for (const from of migration.refile) {
      const label = from.at(-1)
      lists(from.slice(0, -1))
      assert.ok(!TOPIC_SUBDIVISIONS[from.at(-2)].includes(label), `${label} still listed under ${from.at(-2)}`)
      assert.ok(TOPIC_SUBDIVISIONS[migration.into.at(-1)].includes(label), `${migration.into.at(-1)} > ${label}`)
      refiled.add(label)
    }
  }
  const moved = LOOSE_FIGURE_HOMES.map(([label]) => label).filter((label) => label !== GASSENDI && label !== GOODMAN)
  assert.deepEqual([...refiled].sort(), moved.sort())
})

// A stored History of Philosophy from before migration 12, with the loose
// figures in their old places (some with notes or a custom child), several
// schools never expanded, and custom and Personal namesakes.
const storedLooseMap = () => {
  const leaves = (labels) => labels.map((label) => [label])
  const noted = (label, text) => [label, [], { notes: [{ id: `note-${label}`, text, level: 0 }] }]
  const ancient = ['Ancient Western Philosophy (6th c BC - 5th c AD)', [
    ['Ancient Greek Philosophy (6th c BC - 1st c BC)', [
      ['Pre-Socratic Philosophy (6th c BC - 5th c BC)', [
        ['Milesian School/Ionian School (6th c BC)', leaves(['Thales of Miletus (~624 BC - ~545 BC)', 'Anaximander of Miletus (610 BC - 546 BC)', 'Anaximenes of Miletus (545 BC)'])],
        ['Italian School (6th c BC - 5th c BC)'],
        noted('Heraclitus of Ephesus (535 BC - 475 BC)', 'Logos'),
        ['Pluralists (5th c BC)'],
        ['Atomists (5th c BC)'],
      ]],
      ['Classical Greek Philosophy (5th c BC - 4th c BC)', [
        ['Sophists (5th c BC - 4th c BC)'],
        ['Socrates (469 BC - 399 BC)'],
        ['Cyrenaics (4th c BC - 3rd c BC)'],
        ['Plato (~428 BC - ~347 BC)', [['My Republic Notes', [], { isCustom: true }]]],
        ['Plato (~428 BC - ~347 BC)', [], { isPersonal: true }],
        noted('Aristotle (384 BC - 322 BC)', 'Nicomachean Ethics'),
      ]],
      ['Hellenistic Philosophy (3rd c BC - 1st c BC)', [
        ['Peripatetic School (335 BC - 3rd c AD)'],
        ['Skepticism (4th c BC - 3rd c AD)'],
        ['The Cynics (4th c BC - 4th c AD)'],
        [EPICUREANISM],
        ['Stoicism (300 BC - present)'],
      ]],
    ]],
    ['Roman Philosophy (1st c AD - 5th c)'],
    ['Late Antiquity (1st c AD - 6th c AD)'],
  ]]
  const classicalIndian = [CLASSICAL_INDIAN, [
    ...leaves(['Jainism (8th c BC - present)', 'Indian Buddhism (6th c BC - present)', 'Sāṃkhya (c. 6th c BC - 16th c AD)', 'Mīmāṃsā (c. 2nd c BC - present)', 'Vaiśeṣika (c. 2nd c BC - 10th c AD)', 'Yoga (c. 2nd c BC - present)', 'Early Vedānta (c. 2nd c BC - 8th c AD)', 'Nyāya (c. 2nd c AD - 10th c AD)']),
    noted('Bhartṛhari (c. 5th c AD)', 'Vākyapadīya'),
  ]]
  const medieval = ['Medieval Western Philosophy (5th c - 15th c)', [
    ['Early Medieval (5th c - 11th c)'],
    ['Scholasticism (11th c - 17th c)', [
      ['Early Scholasticism (11th c - 12th c)'],
      [NOMINALISM],
      noted('Albertus Magnus (c. 1200 - 1280)', 'Teacher of Aquinas'),
      ...leaves(['Roger Bacon (c. 1214 - 1292)', 'Bonaventure (c. 1217 - 1274)', 'Thomism (13th c - 21st c)', 'Scotism (13th c - 21st c)', 'Marsilius of Padua (c. 1275 - 1342)']),
    ]],
    ['Medieval Mysticism (13th c - 15th c)'],
  ]]
  const goldenAge = ['Golden Age Islamic Philosophy (8th c - 13th c)', [
    ['Kalām (8th c - present)'],
    ...leaves(['Al-Kindi (801 - 873)', 'Al-Farabi (872 - 950)']),
    noted('Avicenna (Ibn Sina) (980 - 1037)', 'Floating man'),
    noted('Al-Ghazali (1058 - 1111)', 'Incoherence of the Philosophers'),
    ...leaves(['Ibn Bajjah (Avempace) (1085 - 1138)', 'Ibn Tufail (1105 - 1185)', 'Ibn Rushd (Averroes) (1126 - 1198)']),
  ]]
  const medievalIndian = [MEDIEVAL_INDIAN, [
    ...leaves([VEDANTA_SCHOOLS, 'Tibetan Buddhist Philosophy (8th c - present)']),
    ['Nyaya and Vaisheshika (10th c - present)', leaves(['Udayana (10th c - 11th c)'])],
    ...leaves(['Abhinavagupta (c. 950 - 1016)', 'Basava (1131 - 1167)', 'Gangesha Upadhyaya (13th c - 14th c)']),
  ]]
  const earlyModern = [EARLY_MODERN, [
    ...leaves(['Continental Rationalism (17th c)', BRITISH_EMPIRICISM, 'Modern Natural Law (17th c - 18th c)']),
    noted(GASSENDI, 'Syntagma'),
    ['The Enlightenment (18th c)', leaves([...TOPIC_SUBDIVISIONS['The Enlightenment (18th c)']].filter((label) => label !== 'Joseph Butler (1692 - 1752)'))],
    noted('Joseph Butler (1692 - 1752)', 'Fifteen Sermons'),
    ['Scottish Enlightenment (1740 - 1790)'],
  ]]
  const lateModern = ['Late Modern Western Philosophy (19th c)', [
    ['Utilitarianism (18th c - present)', leaves(['Jeremy Bentham (1748 - 1832)', 'John Stuart Mill (1806 - 1873)', 'Henry Sidgwick (1838 - 1900)', 'R.M. Hare (1919 - 2002)', 'Peter Singer (1946-present)'])],
    ...leaves(['German Idealism (1780\'s - 1840s)', 'Pessimism (19th c)', 'Positivism (1830s - 1900s)', 'Anthropological Materialism (19th c)', 'Anarchism (1840s - present)', 'Existentialism (19th c - present)', 'Transcendentalism (1830s-1860s)', 'Herbert Spencer (1820 - 1903)', 'British Idealism (1860s - 1920s)', 'Process and Life Philosophy (1880s - present)', 'Depth Psychology/Analytical Psychology/Psychology of Religion (1880 - 1970)']),
  ]]
  const analytic = [ANALYTIC, [
    ...leaves(['Bernard Bolzano (1781 - 1848)', 'Gottlob Frege (1848 - 1925)']),
    noted('Alfred North Whitehead (1861 - 1947)', 'Process and Reality'),
    ...leaves(['Bertrand Russell (1872 - 1970)', 'G. E. Moore (1873 - 1958)', 'Ludwig Wittgenstein (1889 - 1951)', 'Rudolf Carnap (1891 - 1970)']),
    ['Logical Positivism (1920s - 1950s)', leaves(['Moritz Schlick (1882 - 1936)', 'Otto Neurath (1882 - 1945)', 'A. J. Ayer (1910 - 1989)'])],
    ...leaves(['Alfred Tarski (1901 - 1983)', 'Kurt Gödel (1906 - 1978)', GOODMAN, 'Willard Van Orman Quine (1908 - 2000)', 'Ordinary Language Philosophy (1940s - 1960s)', PHILOSOPHY_OF_SCIENCE, 'Wilfrid Sellars (1912 - 1989)', 'Donald Davidson (1917 - 2003)', 'P. F. Strawson (1919 - 2006)', 'Virtue Ethics Revival (1958 - present)', 'Hilary Putnam (1926 - 2016)', 'Edmund Gettier (1927 - 2021)', 'Bernard Williams (1929 - 2003)', 'Saul Kripke (1940 - 2022)', 'David Lewis (1941 - 2001)', 'Derek Parfit (1942 - 2017)', 'Philosophy of Mind (20th c - present)', 'Analytic Philosophy of Religion (1960s - present)']),
  ]]
  const political = ['Contemporary Political Philosophy (19th c - 21st c)', [
    ['Alexis de Tocqueville (1805 - 1859)'],
    ['Classical Liberalism (17th c - present)'],
    ['Political Realism (20th c - 21st c)'],
    ['American Political Philosophy (20th c)', [['Walter Lippmann (1889 - 1974)'], noted('John Rawls (1921 - 2002)', 'A Theory of Justice'), ['Libertarianism (20th c - 21st c)']]],
    ...leaves(['Leo Strauss (1899 - 1973)', 'Michael Oakeshott (1901 - 1990)', 'Ayn Rand (1905 - 1982)', 'Hannah Arendt (1906 - 1975)', 'Isaiah Berlin (1909 - 1997)', 'Charles Taylor (1931-present)', 'Martha Nussbaum (1947-present)']),
  ]]
  const continental = [CONTINENTAL, [
    ...leaves([PHENOMENOLOGY, HERMENEUTICS, 'Structuralism (1910s - 1970s)', 'Critical Theory (1920s-present)']),
    noted('Simone Weil (1909 - 1943)', 'Gravity and Grace'),
    ['René Girard (1923 - 2015)'],
    ['René Girard (1923 - 2015)', [], { isCustom: true, summary: 'My own Girard notes' }],
    ...leaves(['Post-structuralism (1960s-present)', 'Postmodernism (1960-present)', 'Feminist Philosophy (20th c - present)']),
  ]]
  const contemporary = ['Contemporary Western Philosophy (19th c - 21st c)', [
    ['Pragmatism (1870s - present)'], political, analytic, continental, ['Cognitive Philosophical Synthesis (1980s - present)'],
  ]]
  const buckets = Object.fromEntries([ancient, classicalIndian, medieval, goldenAge, medievalIndian, earlyModern, lateModern, contemporary].map((bucket) => [bucket[0], bucket]))
  return buildMap(['Everything', [['Humanities', [['Philosophy', [
    [HOP, TOPIC_SUBDIVISIONS[HOP].map((label) => buckets[label] || [label])],
    // A built-in namesake outside its old place is not refiled.
    ['Metaphysics', [noted('Aristotle (384 BC - 322 BC)', 'Metaphysics Z')]],
  ]]]]]])
}

test('migration 12 refiles the stored loose figures into their schools with their ids, notes and children', () => {
  const before = storedLooseMap()
  const builtInId = (label) => before.find((n) => n.label === label && !n.isCustom && !n.isPersonal && pathOf(before, n).includes(HOP)).id
  const { nodes } = loadMap(before)
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const parentLabel = (node) => byId.get(node.parentId).label

  assert.deepEqual(orphansOf(nodes), [])
  for (const [label, school] of LOOSE_FIGURE_HOMES) {
    const id = builtInId(label)
    const figure = byId.get(id)
    assert.equal(figure?.label, label, `${label} kept its id`)
    assert.equal(parentLabel(figure), school, label)
    assert.deepEqual(figure.notes, before.find((n) => n.id === id).notes, `${label} kept its notes`)
    assert.deepEqual(labelsUnder(nodes, school).sort(), [...TOPIC_SUBDIVISIONS[school]].sort(), school)
  }
  assert.equal(parentLabel(nodes.find((n) => n.label === 'My Republic Notes')), 'Plato (~428 BC - ~347 BC)')
  for (const label of SCHOOL_DIVIDED) assert.deepEqual(labelsUnder(nodes, label).filter((l) => !l.startsWith('Plato') && !l.startsWith('René')).sort(), [...TOPIC_SUBDIVISIONS[label]].sort(), label)

  // Custom, Personal and out-of-place namesakes stay where they were, untouched.
  for (const node of before.filter((n) => n.isCustom || n.isPersonal || pathOf(before, n).includes('Metaphysics'))) {
    assert.deepEqual(byId.get(node.id), node)
  }

  // Every stored built-in node under History of Philosophy sits where the taxonomy lists it, once.
  const hop = nodes.find((n) => n.label === HOP)
  const seen = new Set()
  for (const node of descendantsOf(nodes, hop.id).filter((n) => !n.isCustom && !n.isPersonal)) {
    assert.ok(TOPIC_SUBDIVISIONS[parentLabel(node)].includes(node.label), pathOf(nodes, node))
    assert.ok(!seen.has(node.label), `${node.label} is stored twice`)
    seen.add(node.label)
  }

  assert.deepEqual(loadMap(nodes), { nodes, changed: false })
})

test('migration 12 does not bring back a figure the owner deleted from the old parent', () => {
  const FREGE = 'Gottlob Frege (1848 - 1925)'
  const EARLY_ANALYTIC = 'Early Analytic Philosophy (1870s - 1930s)'
  const before = storedLooseMap()
    .filter((n) => n.label !== FREGE)
    .map((n) => (n.label === ANALYTIC ? { ...n, excludedChildLabels: [FREGE] } : n))
  const { nodes } = loadMap(before)
  assert.ok(!nodes.some((n) => n.label === FREGE))
  assert.deepEqual(labelsUnder(nodes, EARLY_ANALYTIC).sort(), [...TOPIC_SUBDIVISIONS[EARLY_ANALYTIC]].filter((l) => l !== FREGE).sort())
  assert.deepEqual(nodes.find((n) => n.label === EARLY_ANALYTIC).excludedChildLabels, [FREGE])
  assert.deepEqual(loadMap(nodes), { nodes, changed: false })
})

test('migration 12 does not bring back a figure the owner deleted from another old parent of the same school', () => {
  const NUSSBAUM = 'Martha Nussbaum (1947-present)'
  const LIBERAL_EGALITARIANISM = 'Liberal Egalitarianism (1970s - present)'
  const before = storedLooseMap()
    .filter((n) => n.label !== NUSSBAUM)
    .map((n) => (n.label === 'Contemporary Political Philosophy (19th c - 21st c)' ? { ...n, excludedChildLabels: [NUSSBAUM] } : n))
  const { nodes } = loadMap(before)
  assert.ok(!nodes.some((n) => n.label === NUSSBAUM))
  assert.deepEqual(labelsUnder(nodes, LIBERAL_EGALITARIANISM), ['John Rawls (1921 - 2002)'])
  assert.deepEqual(nodes.find((n) => n.label === LIBERAL_EGALITARIANISM).excludedChildLabels, [NUSSBAUM])
  assert.deepEqual(loadMap(nodes), { nodes, changed: false })
})

test('migration 12 adds the new schools under parents expanded without the loose figures', () => {
  const before = buildMap(['Everything', [['Humanities', [['Philosophy', [[HOP, TOPIC_SUBDIVISIONS[HOP].map((label) => (label === CLASSICAL_INDIAN
    ? [label, ['Jainism (8th c BC - present)', 'Indian Buddhism (6th c BC - present)'].map((school) => [school])]
    : [label]))]]]]]]])
  const { nodes } = normalize(before, appSummary)
  assert.ok(labelsUnder(nodes, CLASSICAL_INDIAN).includes('Vyākaraṇa/Grammarian School (c. 4th c BC - 18th c AD)'))
  assert.deepEqual(normalize(nodes, appSummary), { nodes, changed: false })
})

const PRE_SOCRATIC_ADDS = [
  ['Milesian School/Ionian School (6th c BC)', 'Archelaus (~450 BC)'],
  ['Milesian School/Ionian School (6th c BC)', 'Diogenes of Apollonia (~440 BC)'],
  ['Pythagorean School (6th - 5th c BC)', 'Philolaus (~470 BC - ~385 BC)'],
  ['Eleatic School (5th c BC)', 'Melissus of Samos (~440 BC)'],
]

test('migration 13 adds the four Pre-Socratics to their schools in the built-in taxonomy', () => {
  assert.equal(STRUCTURAL_MIGRATIONS_BY_VERSION[13].length, PRE_SOCRATIC_ADDS.length)
  for (const { add, under } of STRUCTURAL_MIGRATIONS_BY_VERSION[13]) {
    for (let i = 1; i < under.length; i++) assert.ok(TOPIC_SUBDIVISIONS[under[i - 1]].includes(under[i]), `${under[i - 1]} > ${under[i]}`)
    assert.ok(TOPIC_SUBDIVISIONS[under.at(-1)].includes(add), `${under.at(-1)} > ${add}`)
    // A philosopher later given named ideas (Archelaus, Diogenes, Philolaus, Xenophanes, Parmenides, Zeno, Melissus and Anaxagoras, migrations 30, 31, 33, 37, 38, 39, 45 and 46) has those as children.
    if (!IDEA_PHILOSOPHERS.includes(add)) assert.equal(TOPIC_SUBDIVISIONS[add].length, 0)
    assert.ok(appSummary(add), `${add} has no summary`)
  }
})

test('migration 13 adds the Pre-Socratics under schools a stored map already expanded', () => {
  const school = (label) => [label, TOPIC_SUBDIVISIONS[label].filter((child) => !PRE_SOCRATIC_ADDS.some(([, add]) => add === child)).map((child) => [child])]
  const before = buildMap(['Everything', [['Humanities', [['Philosophy', [[HOP, [
    ['Ancient Western Philosophy (6th c BC - 5th c AD)', [['Ancient Greek Philosophy (6th c BC - 1st c BC)', [['Pre-Socratic Philosophy (6th c BC - 5th c BC)', [
      school('Milesian School/Ionian School (6th c BC)'),
      ['Italian School (6th c BC - 5th c BC)', [school('Pythagorean School (6th - 5th c BC)'), ['Xenophanes (~565 BC - 478 BC)'], school('Eleatic School (5th c BC)')]],
    ]]]]]],
  ]]]]]]]])
  const { nodes, changed } = normalize(before, appSummary)
  assert.ok(changed)
  for (const [parent, add] of PRE_SOCRATIC_ADDS) assert.ok(labelsUnder(nodes, parent).includes(add), `${parent} > ${add}`)
  assert.deepEqual(normalize(nodes, appSummary), { nodes, changed: false })
})

const map7Dedupe = () => JSON.parse(readFileSync(new URL('./fixtures/map7-dedupe.json', import.meta.url), 'utf8')).nodes

// The app's load order: label migrations, structure and prune, summaries, node edits.
const loadWithNodeEdits = (mapNodes) => {
  const labels = applyLabelMigrations(mapNodes, TOPIC_SUBDIVISIONS)
  const { nodes, changed } = normalize(labels.nodes, appSummary)
  const summaries = applySummaryMigrations(nodes)
  const edits = applyNodeEdits(summaries.nodes, appSummary)
  return { nodes: edits.nodes, changed: labels.changed || changed || summaries.changed || edits.changed }
}

// The copies migration 14 removes from production map 7 (2026-10-23 review),
// with the subtrees that go with them.
const DEDUPE_REMOVED = [
  213, 296, 595, 871, 874, 993, 1009, 1010, 1012, 1026, 1391, 1455, 1496, 1499, 1574, 2104, 2213, 2351, 2355,
  3133, 3143, 3144, 3145, 3146, 3147, 3747, 4062, 4095, 4119, 4120, 4267, 4306, 4308, 4309, 4310, 4322, 4483, 4485, 4486, 5153,
]
const DEDUPE_KEPT = [
  574, 2714, 2712, 2106, 4477, 257, 2736, 4271, 4273, 4609, 4616, 859, 869, 5132, 2362, 2322, 161, 5241,
  1377, 1527, 1252, 208, 1544, 3748, 2102, 701, 2632, 1044, 1045, 750, 1207, 3647,
]

test('production map 7 keeps one copy of each duplicated node', () => {
  const before = map7Dedupe()
  const byId = new Map(before.map((n) => [n.id, n]))
  const { nodes, changed } = loadWithNodeEdits(before)
  assert.equal(changed, true)
  const node = (id) => nodes.find((n) => n.id === id)
  const childrenOf = (id) => nodes.filter((n) => n.parentId === id).map((n) => n.id).sort((a, b) => a - b)

  for (const id of DEDUPE_REMOVED) assert.equal(node(id), undefined, byId.get(id).label)
  // The only new nodes are built-in ones migrations 34, 36, 40, 42 and 43 add
  // under Philosophy, Computer Science, Mathematics, the Late Modern Period,
  // the Post-World War II Era, Alternate Theories and Agriculture, each where
  // the taxonomy lists it.
  const added = nodes.filter((n) => !byId.has(n.id))
  for (const n of added) {
    assert.ok(/ > (Philosophy|Computer Science|Mathematics|Late Modern Period \(1789 - 1945\)|Post-World War II Era \(1945 - 1947\)|Alternate Theories|Agriculture) > /.test(pathOf(nodes, n)), pathOf(nodes, n))
    assert.ok(TOPIC_SUBDIVISIONS[nodes.find((p) => p.id === n.parentId).label].includes(n.label), pathOf(nodes, n))
  }
  assert.equal(nodes.length - added.length, before.length - DEDUPE_REMOVED.length)
  for (const id of DEDUPE_KEPT) assert.ok(node(id), byId.get(id).label)
  assert.deepEqual(orphansOf(nodes), [])

  // The removed copies' children join the kept homes.
  assert.deepEqual(childrenOf(574).filter((id) => byId.get(id).parentId === 595), [3585, 3586, 3587, 3588, 3589, 3590])
  for (const id of [2217, 2218, 2219, 2220, 2221, 2222]) assert.equal(node(id).parentId, 2714)
  assert.equal(node(2106).parentId, 2712)
  for (const id of [2108, 2109]) assert.equal(node(id).summary, appSummary(node(id).label))
  assert.equal(node(161).parentId, byId.get(213).parentId)
  assert.equal(node(2102).parentId, byId.get(1574).parentId)
  assert.deepEqual([297, 298].map((id) => [node(id).parentId, node(id).label]), [
    [3748, 'Indus Valley Civilization (3,300 BC - 2,000 BC)'],
    [3748, 'Cycladic Civilization (3,300 BC - 2,000 BC)'],
  ])
  assert.deepEqual(node(3128).excludedChildLabels, ['switch statements', 'Conditional Operator/Ternary Operator'])
  assert.equal(node(3647).label, 'keccak256|opcode')
  assert.equal(node(3647).parentId, byId.get(3647).parentId)

  // The Cold War events move up into Cold War Era, in their own order, ahead
  // of the country branches; Cold War Era shows the fuller summary.
  const coldWar = nodes.filter((n) => n.parentId === 208).sort((a, b) => a.order - b.order)
  assert.deepEqual(coldWar.map((n) => n.id), [496, 498, 499, 500, 501, 503, 505, 507, 1307, 1437, 1777, 1791, 1390, 1240, 1789, 1320, 1758, 1788, 1436])
  assert.deepEqual(coldWar.map((n) => n.order), coldWar.map((_, index) => index))
  assert.equal(node(208).summary, byId.get(1391).summary)
  assert.deepEqual(node(208).notes, [{ id: 'replaced-summary-208', text: `Earlier summary: ${byId.get(208).summary}`, level: 0 }])
  assert.equal(node(1252).summary, byId.get(1252).summary)
  assert.equal(node(1252).notes.length, 1)
  assert.ok(node(1252).notes[0].text.endsWith(`: ${byId.get(1455).summary}`))
  assert.deepEqual(node(1527), byId.get(1527))
  // Migration 15 marks Operation Horev custom, since the taxonomy does not list it.
  assert.deepEqual(node(1377), { ...byId.get(1377), isCustom: true })

  // No See: pointers, and every other custom node keeps its label and summary.
  assert.equal(nodes.some((n) => (n.summary || '').includes('See:')), before.some((n) => (n.summary || '').includes('See:')))
  for (const n of before.filter((n) => n.isCustom && ![1391, 1455, 1496, 1499, 2108, 2109].includes(n.id))) {
    const after = node(n.id)
    assert.equal(after.label, n.label)
    assert.equal(after.summary, n.summary)
  }

  const again = loadWithNodeEdits(nodes)
  assert.equal(again.changed, false)
  assert.deepEqual(again.nodes, nodes)
})

const parentsListing = (label) => Object.keys(TOPIC_SUBDIVISIONS).filter((parent) => TOPIC_SUBDIVISIONS[parent].includes(label))

test('the built-in taxonomy lists each deduplicated node once', () => {
  for (const [label, parent] of [
    ['Statistics', 'Formal Sciences'],
    ['Executive Functions', 'Cognitive Psychology'],
    ['Cognition', 'Cognitive Psychology'],
    ['Cognitive Behavioral Therapy (CBT)', 'Behavioral Therapy'],
    ['Qualia', 'Philosophy of Mind'],
    ['Expression Theory', 'Art Theory'],
    ['Cognitive Neuroscience', 'Neuroscience'],
    ['Indus Valley Civilization (3,300 BC - 2,000 BC)', 'Early Bronze Age (3,200 BC - 2,000 BC)'],
    ['Cycladic Civilization (3,300 BC - 2,000 BC)', 'Early Bronze Age (3,200 BC - 2,000 BC)'],
    ['keccak256|opcode', 'opcodes (operation codes)'],
  ]) assert.deepEqual(parentsListing(label), [parent], label)
  for (const label of [
    'Aristotelian Ethics', 'Practical Wisdom', 'Expressionism', 'Jewish Philosophy', 'TypeScript|cli', 'Local Storage|auth',
    'Session Storage|auth', 'Emotional Appeals', 'Projection', 'Scapegoating', 'Ask a Deep Question', 'Intelligence',
    'Late Antiquity (250 - 500 AD)', 'Early Bronze Age (3,300 BC - 3,200 BC)', 'Systems/Cognitive Neuroscience',
  ]) {
    assert.deepEqual(parentsListing(label), [], label)
    assert.equal(label in TOPIC_SUBDIVISIONS, false, label)
  }
  assert.equal(TOPIC_SUBDIVISIONS['Smart Contract Development'].includes('Security'), false)
  assert.equal(TOPIC_SUBDIVISIONS['Loop for Understanding'].includes('Ask Follow-Up Questions'), false)
  assert.equal(TOPIC_SUBDIVISIONS['Emotional Intimacy'].includes('Esteem'), false)
  assert.equal(TOPIC_SUBDIVISIONS['Gratitude'].includes('Admiration'), false)
  assert.equal(TOPIC_SUBDIVISIONS['Workaround|Negativity Bias'].includes('Gratitude'), false)
  assert.equal(TOPIC_SUBDIVISIONS['Positive Emotions|Complex'].includes('Gratitude'), false)
  assert.equal(TOPIC_SUBDIVISIONS['Respecting'].includes('Appreciation'), false)
  assert.deepEqual(parentsListing('Appreciation'), ['Gratitude'])
  assert.deepEqual(parentsListing('Esteem'), ['Appreciation'])
  assert.deepEqual(parentsListing('Admiration'), ['Esteem'])
})

test('stored built-in copies of Gratitude and Appreciation drop from their unlisted parents', () => {
  const before = buildMap(['Root', [
    ['Respect', [['Respecting', [...builtIn('Respecting')[1], builtIn('Appreciation')]]]],
    ['Positive Emotions|Complex', [...builtIn('Positive Emotions|Complex')[1], builtIn('Gratitude')]],
  ]])
  const { nodes, changed } = normalize(before)
  assert.equal(changed, true)
  const respecting = nodes.find((n) => n.label === 'Respecting')
  assert.deepEqual(childLabelsOf(nodes, respecting), [...TOPIC_SUBDIVISIONS['Respecting']].sort())
  const positive = nodes.find((n) => n.label === 'Positive Emotions|Complex')
  assert.deepEqual(childLabelsOf(nodes, positive), [...TOPIC_SUBDIVISIONS['Positive Emotions|Complex']].sort())
  const ids = new Set(nodes.map((n) => n.id))
  assert.ok(nodes.every((n) => n.parentId === null || ids.has(n.parentId)))
  const byId = new Map(nodes.map((n) => [n.id, n]))
  for (const [label, parent] of [['Gratitude', 'Happiness'], ['Appreciation', 'Gratitude'], ['Esteem', 'Appreciation'], ['Admiration', 'Esteem']]) {
    assert.deepEqual(nodes.filter((n) => n.label === label).map((n) => byId.get(n.parentId).label), [parent], label)
  }

  const again = normalize(nodes)
  assert.equal(again.changed, false)
  assert.deepEqual(again.nodes, nodes)
})

test('a remove with exclude keeps the label out of that parent only', () => {
  const ternary = 'Conditional Operator/Ternary Operator'
  const conditionals = (extra) => ['Conditional Statements', [builtIn(ternary)], extra]
  const before = buildMap(['Root', [
    // On map 7 the owner filed Control Flow under Data Types > Functions.
    ['Solidity', [['Data Types', [['Functions', [['Control Flow', [conditionals({ excludedChildLabels: ['switch statements'] })], { isCustom: true }]], { isCustom: true }]]]]],
    ['JavaScript', [['Control Flow', [conditionals()]]]],
  ]])
  const { nodes } = normalize(before)
  const [solidity, javascript] = nodes.filter((n) => n.label === 'Conditional Statements')
  assert.deepEqual(solidity.excludedChildLabels, ['switch statements', ternary])
  assert.deepEqual(childLabelsOf(nodes, solidity), [])
  assert.equal(javascript.excludedChildLabels, undefined)
  assert.deepEqual(childLabelsOf(nodes, javascript), [ternary])
  assert.deepEqual(normalize(nodes), { nodes, changed: false })
})

const COLD_WAR = NODE_EDITS_BY_VERSION[14].find((edit) => edit.id === 1391)
const HOREV = NODE_EDITS_BY_VERSION[14].find((edit) => edit.id === 1496)

const coldWarNodes = () => [
  { id: 208, label: COLD_WAR.mergeInto.label, parentId: 1, hidden: false, summary: 'Old summary.' },
  { id: 10, label: 'Middle East', parentId: 208, hidden: false, isCustom: true, order: 0 },
  { id: 1391, label: COLD_WAR.label, parentId: 208, hidden: false, isCustom: true, summary: COLD_WAR.summary, order: 1 },
  { id: 11, label: 'Arms Race', parentId: 1391, hidden: false, isCustom: true, order: 0 },
  { id: 12, label: 'NATO', parentId: 1391, hidden: false, isCustom: true, order: 1 },
  { id: 13, label: 'America', parentId: 208, hidden: false, isCustom: true, order: 2 },
]

test('a mergeInto node edit puts the merged children in the duplicate\'s place', () => {
  const { nodes, changed } = applyNodeEdits(coldWarNodes())
  assert.equal(changed, true)
  assert.equal(nodes.some((n) => n.id === 1391), false)
  const children = nodes.filter((n) => n.parentId === 208).sort((a, b) => a.order - b.order)
  assert.deepEqual(children.map((n) => [n.label, n.order]), [['Middle East', 0], ['Arms Race', 1], ['NATO', 2], ['America', 3]])
  const coldWarEra = nodes.find((n) => n.id === 208)
  assert.equal(coldWarEra.summary, COLD_WAR.summary)
  assert.deepEqual(coldWarEra.notes, [{ id: 'replaced-summary-208', text: 'Earlier summary: Old summary.', level: 0 }])
  assert.equal(applyNodeEdits(nodes).changed, false)
})

test('a mergeInto node edit leaves sibling order alone when no child moves', () => {
  const before = [
    { id: 1377, label: HOREV.mergeInto.label, parentId: 1, hidden: false, isCustom: true, summary: HOREV.summary, order: 0 },
    { id: 2, label: 'Operation Ayin', parentId: 1, hidden: false, isCustom: true, order: 1 },
    { id: 1496, label: HOREV.label, parentId: 3, hidden: false, isCustom: true, summary: HOREV.summary, order: 1 },
    { id: 4, label: 'Operation Yoav', parentId: 3, hidden: false, isCustom: true, order: 0 },
    { id: 5, label: 'Operation Hiram', parentId: 3, hidden: false, isCustom: true, order: 2 },
  ]
  const { nodes } = applyNodeEdits(before)
  assert.deepEqual(nodes, before.filter((n) => n.id !== 1496))
})

test('a mergeInto node edit skips an edited duplicate or a missing target', () => {
  const edited = coldWarNodes().map((n) => (n.id === 1391 ? { ...n, summary: 'Rewritten.' } : n))
  assert.equal(applyNodeEdits(edited).changed, false)
  const builtInCopy = coldWarNodes().map((n) => (n.id === 1391 ? { ...n, isCustom: undefined } : n))
  assert.equal(applyNodeEdits(builtInCopy).changed, false)
  const renamedTarget = coldWarNodes().map((n) => (n.id === 208 ? { ...n, label: 'Cold War' } : n))
  assert.equal(applyNodeEdits(renamedTarget).changed, false)
})

const AFRICANA = 'Early Africana Philosophy (c. 24th c BC - 19th c)'
const CLASSICAL_CHINESE = 'Classical Chinese Philosophy (6th c BC - 3rd c BC)'
const PTAHHOTEP = 'Ptahhotep (c. 24th c BC)'
const LAOZI = 'Laozi (Lao Tzu) (6th c BC)'
const AMO = 'Anton Wilhelm Amo (c. 1703-c. 1759)'
const NAMED_IDEA_PHILOSOPHERS = [
  [[HOP, AFRICANA], PTAHHOTEP],
  [[HOP, AFRICANA], AMO],
  [[HOP, AFRICANA], 'Frederick Douglass (1818 - 1895)'],
  [[HOP, AFRICANA], 'W. E. B. Du Bois (1868 - 1963)'],
  [[HOP, VEDIC], 'Yajnavalkya (8th c BC)'],
  [[HOP, CLASSICAL_CHINESE, 'Daoism (6th c BC - present)'], LAOZI],
  [[HOP, CLASSICAL_CHINESE, 'Daoism (6th c BC - present)'], 'Zhuangzi (Chuang Tzu) (369 BC - 286 BC)'],
  [[HOP, CLASSICAL_CHINESE, 'Confucianism (551 BC - present)'], 'Confucius (Kong Fuzi) (551 BC - 479 BC)'],
  [[HOP, CLASSICAL_CHINESE, 'Confucianism (551 BC - present)'], 'Mencius (Mengzi) (372 BC - 289 BC)'],
]

// The owner's map before the named ideas: each philosopher a stored leaf, and
// Ptahhotep a custom copy carrying its built-in label and summary, as saving
// the label editor unchanged leaves it.
const preNamedIdeasMap = () => {
  const africana = NAMED_IDEA_PHILOSOPHERS.filter(([path]) => path[1] === AFRICANA).map(([, label]) => [label])
  africana.splice(1, 0, ['Zera Yacob (1599 - 1692)'])
  africana[0] = [PTAHHOTEP, [], { isCustom: true, summary: appSummary(PTAHHOTEP) }]
  return buildMap([HOP, [
    [AFRICANA, africana],
    [VEDIC, [['Yajnavalkya (8th c BC)']]],
    [CLASSICAL_CHINESE, [
      ['Daoism (6th c BC - present)', [[LAOZI], ['Zhuangzi (Chuang Tzu) (369 BC - 286 BC)']]],
      ['Confucianism (551 BC - present)', [['Confucius (Kong Fuzi) (551 BC - 479 BC)'], ['Mencius (Mengzi) (372 BC - 289 BC)'], ['Xunzi (Xun Kuang) (3rd c BC)'], ['Dong Zhongshu (179 BC - 104 BC)']]],
    ]],
  ]])
}

const philosopherIn = (nodes, label) => nodes.find((n) => n.label === label)
const childLabels = (nodes, parent) => nodes.filter((n) => n.parentId === parent.id).map((n) => n.label)
// A philosopher's named ideas: its built-in children, or with more than 6 of
// them, the children of its subcategories.
const isSubcategory = (label) => label.includes('|') && (TOPIC_SUBDIVISIONS[label] || []).length > 0
const namedIdeasOf = (label) => [...TOPIC_SUBDIVISIONS[label]].flatMap((child) => (isSubcategory(child) ? TOPIC_SUBDIVISIONS[child] : [child]))
// The stored idea nodes under a philosopher, directly or one subcategory down.
const ideaNodesUnder = (nodes, philosopher) => nodes.filter((n) => n.parentId === philosopher.id).flatMap((child) => {
  const grandchildren = nodes.filter((n) => n.parentId === child.id)
  return isSubcategory(child.label) ? grandchildren : [child]
})
const ideaLabels = (nodes, philosopher) => ideaNodesUnder(nodes, philosopher).map((n) => n.label)
const ideaIn = (nodes, philosopher, label) => ideaNodesUnder(nodes, philosopher).find((n) => n.label === label)
// The tree shows a node's expand dots when it is built-in with taxonomy
// children, or when anything is stored under it.
const showsExpandDots = (nodes, node) =>
  (!node.isCustom && (TOPIC_SUBDIVISIONS[node.label] || []).some((l) => !(node.excludedChildLabels || []).includes(l)))
  || nodes.some((n) => n.parentId === node.id)

test('the nine philosophers list 38 named ideas between them', () => {
  const ideas = NAMED_IDEA_PHILOSOPHERS.flatMap(([, label]) => namedIdeasOf(label))
  assert.equal(ideas.length, 38)
  for (const idea of ideas) assert.ok(appSummary(idea), `${idea} has no summary`)
})

test('a map saved before the named ideas stores all 38 under their philosophers on load', () => {
  const { nodes, changed } = normalize(preNamedIdeasMap(), appSummary)
  assert.equal(changed, true)
  for (const [, label] of NAMED_IDEA_PHILOSOPHERS) {
    const philosopher = philosopherIn(nodes, label)
    assert.deepEqual(childLabels(nodes, philosopher), [...TOPIC_SUBDIVISIONS[label]], label)
    for (const child of nodes.filter((n) => n.parentId === philosopher.id)) {
      assert.equal(child.isCustom, undefined, child.label)
      assert.equal(child.hidden, true, child.label)
    }
    assert.ok(showsExpandDots(nodes, philosopher), `${label} shows no expand dots`)
  }
  assert.equal(normalize(nodes, appSummary).changed, false)
})

test('storing the named ideas leaves what the owner wrote alone', () => {
  const before = preNamedIdeasMap()
  const laozi = philosopherIn(before, LAOZI)
  const confucius = philosopherIn(before, 'Confucius (Kong Fuzi) (551 BC - 479 BC)')
  const amo = philosopherIn(before, AMO)
  Object.assign(laozi, { summary: 'My own summary.', notes: [{ id: 'n1', text: 'Read the Daodejing.', level: 0 }] })
  confucius.excludedChildLabels = ['Li']
  const ownDao = { id: 900, label: 'Dao', parentId: laozi.id, hidden: false, isCustom: true, notes: [{ id: 'n2', text: 'Mine.', level: 0 }] }
  const ownIdea = { id: 901, label: 'My Reading of Amo', parentId: amo.id, hidden: false, isCustom: true }
  const personalCopy = { id: 902, label: PTAHHOTEP, parentId: 1, hidden: false, isPersonal: true }
  const { nodes } = normalize([...before, ownDao, ownIdea, personalCopy], appSummary)

  assert.deepEqual(nodes.find((n) => n.id === laozi.id), laozi)
  assert.deepEqual(nodes.find((n) => n.id === 900), ownDao)
  assert.deepEqual(childLabels(nodes, laozi), ['Dao'])
  assert.ok(!ideaLabels(nodes, confucius).includes('Li'))
  assert.equal(ideaLabels(nodes, confucius).length, 6)
  assert.deepEqual(nodes.find((n) => n.id === 901), ownIdea)
  assert.deepEqual(childLabels(nodes, amo), ['My Reading of Amo'])
  assert.deepEqual(childLabels(nodes, personalCopy), [])
  const ptahhotep = nodes.find((n) => n.label === PTAHHOTEP && !n.isPersonal)
  assert.equal(ptahhotep.isCustom, true)
  assert.equal(ptahhotep.summary, appSummary(PTAHHOTEP))
  assert.equal(normalize(nodes, appSummary).changed, false)
})

test('the named ideas are not stored again under a philosopher already expanded, or one not stored', () => {
  const expanded = buildMap([HOP, [[AFRICANA, [
    [AMO, [['Impassivity of the Mind', [], { hidden: true }]]],
  ]]]])
  const { nodes } = normalize(expanded, appSummary)
  assert.deepEqual(nodes.filter((n) => n.parentId === philosopherIn(expanded, AMO).id), [expanded.at(-1)])
  const unexpanded = normalize(buildMap([HOP, [[AFRICANA]]]), appSummary).nodes
  assert.deepEqual(unexpanded.filter((n) => n.label === PTAHHOTEP || n.label === AMO), [])
})

test('a named idea the owner renamed is not stored again on reload', () => {
  const stored = normalize(preNamedIdeasMap(), appSummary).nodes
  const ptahhotep = philosopherIn(stored, PTAHHOTEP)
  const renamed = stored.map((n) => (n.parentId === ptahhotep.id && n.label === 'Ma\'at'
    ? { ...n, label: 'Maat', isCustom: true, summary: appSummary('Ma\'at') }
    : n))
  const { nodes, changed } = normalize(renamed, appSummary)
  assert.equal(changed, false)
  assert.deepEqual(childLabels(nodes, ptahhotep), ['Maat'])
})

test('a named idea renamed beside other named ideas is not stored again on reload', () => {
  const stored = normalize(preNamedIdeasMap(), appSummary).nodes
  const laozi = philosopherIn(stored, LAOZI)
  const dao = ideaIn(stored, laozi, 'Dao')
  const { nodes, changed } = normalize(renameNode(stored, dao.id, 'The Way', appSummary), appSummary)
  assert.equal(changed, false)
  assert.deepEqual(childLabels(nodes, laozi), ['The Way', 'Wu Wei', 'Ziran'])
})

test('a named idea renamed and then deleted is not stored again on reload', () => {
  const stored = normalize(preNamedIdeasMap(), appSummary).nodes
  const ptahhotep = philosopherIn(stored, PTAHHOTEP)
  const maat = ideaIn(stored, ptahhotep, 'Ma\'at')
  const deleted = renameNode(stored, maat.id, 'Maat', appSummary).filter((n) => n.id !== maat.id)
  const { nodes, changed } = normalize(deleted, appSummary)
  assert.equal(changed, false)
  assert.deepEqual(childLabels(nodes, philosopherIn(nodes, PTAHHOTEP)), [])
})

const XUNZI = 'Xunzi (Xun Kuang) (3rd c BC)'

test('Xunzi lists 13 named ideas, each with a summary that does not name him', () => {
  const ideas = namedIdeasOf(XUNZI)
  assert.equal(ideas.length, 13)
  for (const idea of ideas) {
    assert.ok(appSummary(idea), `${idea} has no summary`)
    assert.ok(!appSummary(idea).includes('Xunzi'), `${idea} names Xunzi`)
  }
  assert.ok(ideas.includes('Li|xunzi') && ideas.includes('Rectification of Names|xunzi'))
  assert.notEqual(appSummary('Li|xunzi'), appSummary('Li'))
})

test('a map saved before Xunzi\'s named ideas stores all 13 under him on load, once', () => {
  const { nodes, changed } = normalize(preNamedIdeasMap(), appSummary)
  assert.equal(changed, true)
  const xunzi = philosopherIn(nodes, XUNZI)
  assert.deepEqual(childLabels(nodes, xunzi), [...TOPIC_SUBDIVISIONS[XUNZI]])
  for (const child of nodes.filter((n) => n.parentId === xunzi.id)) {
    assert.equal(child.isCustom, undefined, child.label)
    assert.equal(child.hidden, true, child.label)
  }
  assert.ok(showsExpandDots(nodes, xunzi))
  assert.deepEqual(childLabels(nodes, philosopherIn(nodes, 'Confucius (Kong Fuzi) (551 BC - 479 BC)')), [...TOPIC_SUBDIVISIONS['Confucius (Kong Fuzi) (551 BC - 479 BC)']])
  assert.equal(normalize(nodes, appSummary).changed, false)
})

test('storing Xunzi\'s named ideas keeps the owner\'s renames and deletions', () => {
  const stored = normalize(preNamedIdeasMap(), appSummary).nodes
  const xunzi = philosopherIn(stored, XUNZI)
  const wei = ideaIn(stored, xunzi, 'Wei')
  const fen = ideaIn(stored, xunzi, 'Fen')
  // Deleting a built-in child, as the app does, records its label as excluded on its parent.
  const edited = renameNode(stored, wei.id, 'Deliberate Effort', appSummary)
    .filter((n) => n.id !== fen.id)
    .map((n) => (n.id === fen.parentId ? { ...n, excludedChildLabels: [...(n.excludedChildLabels || []), 'Fen'] } : n))
  const { nodes, changed } = normalize(edited, appSummary)
  assert.equal(changed, false)
  const labels = ideaLabels(nodes, philosopherIn(nodes, XUNZI))
  assert.ok(labels.includes('Deliberate Effort'))
  assert.ok(!labels.includes('Wei'))
  assert.ok(!labels.includes('Fen'))
  assert.equal(labels.length, 12)
})

const DONG = 'Dong Zhongshu (179 BC - 104 BC)'

test('Dong Zhongshu lists 10 named ideas, each with a summary that does not name him', () => {
  const ideas = namedIdeasOf(DONG)
  assert.equal(ideas.length, 10)
  for (const idea of ideas) {
    assert.ok(appSummary(idea), `${idea} has no summary`)
    assert.ok(!appSummary(idea).includes('Dong'), `${idea} names Dong Zhongshu`)
  }
})

test('a map saved before Dong Zhongshu\'s named ideas stores all 10 under him on load, once', () => {
  const { nodes, changed } = normalize(preNamedIdeasMap(), appSummary)
  assert.equal(changed, true)
  const dong = philosopherIn(nodes, DONG)
  assert.deepEqual(childLabels(nodes, dong), [...TOPIC_SUBDIVISIONS[DONG]])
  for (const child of nodes.filter((n) => n.parentId === dong.id)) {
    assert.equal(child.isCustom, undefined, child.label)
    assert.equal(child.hidden, true, child.label)
  }
  assert.ok(showsExpandDots(nodes, dong))
  assert.deepEqual(childLabels(nodes, philosopherIn(nodes, XUNZI)), [...TOPIC_SUBDIVISIONS[XUNZI]])
  assert.equal(normalize(nodes, appSummary).changed, false)
})

test('storing Dong Zhongshu\'s named ideas keeps the owner\'s renames and deletions', () => {
  const stored = normalize(preNamedIdeasMap(), appSummary).nodes
  const dong = philosopherIn(stored, DONG)
  const zaiyi = ideaIn(stored, dong, 'Zaiyi')
  const bonds = ideaIn(stored, dong, 'Three Bonds')
  // Deleting a built-in child, as the app does, records its label as excluded on its parent.
  const edited = renameNode(stored, zaiyi.id, 'Calamities and Anomalies', appSummary)
    .filter((n) => n.id !== bonds.id)
    .map((n) => (n.id === bonds.parentId ? { ...n, excludedChildLabels: [...(n.excludedChildLabels || []), 'Three Bonds'] } : n))
  const { nodes, changed } = normalize(edited, appSummary)
  assert.equal(changed, false)
  const labels = ideaLabels(nodes, philosopherIn(nodes, DONG))
  assert.ok(labels.includes('Calamities and Anomalies'))
  assert.ok(!labels.includes('Zaiyi'))
  assert.ok(!labels.includes('Three Bonds'))
  assert.equal(labels.length, 9)
})

const MOZI = 'Mozi (Mo Di) (c. 470 BC - c. 391 BC)'
const preMoziIdeasMap = () => buildMap([HOP, [
  [CLASSICAL_CHINESE, [
    ['Mohism (5th c BC - 3rd c BC)', [[MOZI]]],
  ]],
]])

test('Mozi lists 13 named ideas, each with a summary that does not name him', () => {
  const ideas = namedIdeasOf(MOZI)
  assert.equal(ideas.length, 13)
  for (const idea of ideas) {
    assert.ok(appSummary(idea), `${idea} has no summary`)
    assert.ok(!appSummary(idea).includes('Mozi'), `${idea} names Mozi`)
  }
})

test('a map saved before Mozi\'s named ideas stores all 13 under him on load, once', () => {
  const { nodes, changed } = normalize(preMoziIdeasMap(), appSummary)
  assert.equal(changed, true)
  const mozi = philosopherIn(nodes, MOZI)
  assert.deepEqual(childLabels(nodes, mozi), [...TOPIC_SUBDIVISIONS[MOZI]])
  for (const child of nodes.filter((n) => n.parentId === mozi.id)) {
    assert.equal(child.isCustom, undefined, child.label)
    assert.equal(child.hidden, true, child.label)
  }
  assert.ok(showsExpandDots(nodes, mozi))
  assert.equal(normalize(nodes, appSummary).changed, false)
})

test('storing Mozi\'s named ideas keeps the owner\'s renames and deletions', () => {
  const stored = normalize(preMoziIdeasMap(), appSummary).nodes
  const mozi = philosopherIn(stored, MOZI)
  const jianAi = ideaIn(stored, mozi, 'Jian Ai')
  const zhu = ideaIn(stored, mozi, 'Zhu')
  // Deleting a built-in child, as the app does, records its label as excluded on its parent.
  const edited = renameNode(stored, jianAi.id, 'Inclusive Care', appSummary)
    .filter((n) => n.id !== zhu.id)
    .map((n) => (n.id === zhu.parentId ? { ...n, excludedChildLabels: [...(n.excludedChildLabels || []), 'Zhu'] } : n))
  const { nodes, changed } = normalize(edited, appSummary)
  assert.equal(changed, false)
  const labels = ideaLabels(nodes, philosopherIn(nodes, MOZI))
  assert.ok(labels.includes('Inclusive Care'))
  assert.ok(!labels.includes('Jian Ai'))
  assert.ok(!labels.includes('Zhu'))
  assert.equal(labels.length, 12)
})

const HUI_SHI = 'Hui Shi (c. 370 BC - c. 310 BC)'
const preHuiShiIdeasMap = () => buildMap([HOP, [
  [CLASSICAL_CHINESE, [
    ['School of Names (4th c BC - 3rd c BC)', [[HUI_SHI]]],
  ]],
]])

test('Hui Shi lists 9 named ideas, each with a summary that does not name him', () => {
  const ideas = namedIdeasOf(HUI_SHI)
  assert.equal(ideas.length, 9)
  for (const idea of ideas) {
    assert.ok(appSummary(idea), `${idea} has no summary`)
    assert.ok(!appSummary(idea).includes('Hui Shi'), `${idea} names Hui Shi`)
  }
})

test('a map saved before Hui Shi\'s named ideas stores all 9 under him on load, once', () => {
  const { nodes, changed } = normalize(preHuiShiIdeasMap(), appSummary)
  assert.equal(changed, true)
  const huiShi = philosopherIn(nodes, HUI_SHI)
  assert.deepEqual(childLabels(nodes, huiShi), [...TOPIC_SUBDIVISIONS[HUI_SHI]])
  for (const child of nodes.filter((n) => n.parentId === huiShi.id)) {
    assert.equal(child.isCustom, undefined, child.label)
    assert.equal(child.hidden, true, child.label)
  }
  assert.ok(showsExpandDots(nodes, huiShi))
  assert.equal(normalize(nodes, appSummary).changed, false)
})

test('storing Hui Shi\'s named ideas keeps the owner\'s renames and deletions', () => {
  const stored = normalize(preHuiShiIdeasMap(), appSummary).nodes
  const huiShi = philosopherIn(stored, HUI_SHI)
  const oneBody = ideaIn(stored, huiShi, 'One Body')
  const pi = ideaIn(stored, huiShi, 'Pi')
  // Deleting a built-in child, as the app does, records its label as excluded on its parent.
  const edited = renameNode(stored, oneBody.id, 'Yi Ti', appSummary)
    .filter((n) => n.id !== pi.id)
    .map((n) => (n.id === pi.parentId ? { ...n, excludedChildLabels: [...(n.excludedChildLabels || []), 'Pi'] } : n))
  const { nodes, changed } = normalize(edited, appSummary)
  assert.equal(changed, false)
  const labels = ideaLabels(nodes, philosopherIn(nodes, HUI_SHI))
  assert.ok(labels.includes('Yi Ti'))
  assert.ok(!labels.includes('One Body'))
  assert.ok(!labels.includes('Pi'))
  assert.equal(labels.length, 8)
})

const GONGSUN_LONG = 'Gongsun Long (c. 320 BC - c. 250 BC)'
const preGongsunLongIdeasMap = () => buildMap([HOP, [
  [CLASSICAL_CHINESE, [
    ['School of Names (4th c BC - 3rd c BC)', [[GONGSUN_LONG]]],
  ]],
]])

test('Gongsun Long lists 8 named ideas, each with a summary that does not name him', () => {
  const ideas = namedIdeasOf(GONGSUN_LONG)
  assert.equal(ideas.length, 8)
  for (const idea of ideas) {
    assert.ok(appSummary(idea), `${idea} has no summary`)
    assert.ok(!appSummary(idea).includes('Gongsun Long'), `${idea} names Gongsun Long`)
  }
})

test('a map saved before Gongsun Long\'s named ideas stores all 8 under him on load, once', () => {
  const { nodes, changed } = normalize(preGongsunLongIdeasMap(), appSummary)
  assert.equal(changed, true)
  const gongsunLong = philosopherIn(nodes, GONGSUN_LONG)
  assert.deepEqual(childLabels(nodes, gongsunLong), [...TOPIC_SUBDIVISIONS[GONGSUN_LONG]])
  for (const child of nodes.filter((n) => n.parentId === gongsunLong.id)) {
    assert.equal(child.isCustom, undefined, child.label)
    assert.equal(child.hidden, true, child.label)
  }
  assert.ok(showsExpandDots(nodes, gongsunLong))
  assert.equal(normalize(nodes, appSummary).changed, false)
})

test('storing Gongsun Long\'s named ideas keeps the owner\'s renames and deletions', () => {
  const stored = normalize(preGongsunLongIdeasMap(), appSummary).nodes
  const gongsunLong = philosopherIn(stored, GONGSUN_LONG)
  const whiteHorse = ideaIn(stored, gongsunLong, 'White Horse Paradox')
  const zhiWu = ideaIn(stored, gongsunLong, 'Zhi Wu')
  // Deleting a built-in child, as the app does, records its label as excluded on its parent.
  const edited = renameNode(stored, whiteHorse.id, 'Bai Ma Fei Ma', appSummary)
    .filter((n) => n.id !== zhiWu.id)
    .map((n) => (n.id === zhiWu.parentId ? { ...n, excludedChildLabels: [...(n.excludedChildLabels || []), 'Zhi Wu'] } : n))
  const { nodes, changed } = normalize(edited, appSummary)
  assert.equal(changed, false)
  const labels = ideaLabels(nodes, philosopherIn(nodes, GONGSUN_LONG))
  assert.ok(labels.includes('Bai Ma Fei Ma'))
  assert.ok(!labels.includes('White Horse Paradox'))
  assert.ok(!labels.includes('Zhi Wu'))
  assert.equal(labels.length, 7)
})

const SHANG_YANG = 'Shang Yang (390 BC - 338 BC)'
const preShangYangIdeasMap = () => buildMap([HOP, [
  [CLASSICAL_CHINESE, [
    ['Legalism (4th c BC - 3rd c BC)', [[SHANG_YANG]]],
  ]],
]])

test('Shang Yang lists 12 named ideas, each with a summary that does not name him', () => {
  const ideas = namedIdeasOf(SHANG_YANG)
  assert.equal(ideas.length, 12)
  for (const idea of ideas) {
    assert.ok(appSummary(idea), `${idea} has no summary`)
    assert.ok(!appSummary(idea).includes('Shang Yang'), `${idea} names Shang Yang`)
  }
})

test('a map saved before Shang Yang\'s named ideas stores all 12 under him on load, once', () => {
  const { nodes, changed } = normalize(preShangYangIdeasMap(), appSummary)
  assert.equal(changed, true)
  const shangYang = philosopherIn(nodes, SHANG_YANG)
  assert.deepEqual(childLabels(nodes, shangYang), [...TOPIC_SUBDIVISIONS[SHANG_YANG]])
  for (const child of nodes.filter((n) => n.parentId === shangYang.id)) {
    assert.equal(child.isCustom, undefined, child.label)
    assert.equal(child.hidden, true, child.label)
  }
  assert.ok(showsExpandDots(nodes, shangYang))
  assert.equal(normalize(nodes, appSummary).changed, false)
})

test('storing Shang Yang\'s named ideas keeps the owner\'s renames and deletions', () => {
  const stored = normalize(preShangYangIdeasMap(), appSummary).nodes
  const shangYang = philosopherIn(stored, SHANG_YANG)
  const ruoMin = ideaIn(stored, shangYang, 'Ruo Min')
  const lianzuo = ideaIn(stored, shangYang, 'Lianzuo')
  // Deleting a built-in child, as the app does, records its label as excluded on its parent.
  const edited = renameNode(stored, ruoMin.id, 'Weakening the People', appSummary)
    .filter((n) => n.id !== lianzuo.id)
    .map((n) => (n.id === lianzuo.parentId ? { ...n, excludedChildLabels: [...(n.excludedChildLabels || []), 'Lianzuo'] } : n))
  const { nodes, changed } = normalize(edited, appSummary)
  assert.equal(changed, false)
  const labels = ideaLabels(nodes, philosopherIn(nodes, SHANG_YANG))
  assert.ok(labels.includes('Weakening the People'))
  assert.ok(!labels.includes('Ruo Min'))
  assert.ok(!labels.includes('Lianzuo'))
  assert.equal(labels.length, 11)
})

// Migration 22: named ideas grouped under subcategories.
const HAN_FEI = 'Hanfeizi (Han Fei) (280 BC - 233 BC)'
const LI_SI = 'Li Si (280 BC - 208 BC)'
const THALES = 'Thales of Miletus (~624 BC - ~545 BC)'
const ZIZEK = 'Slavoj Žižek (1949-present)'
const ANAXIMANDER = 'Anaximander of Miletus (610 BC - 546 BC)'
const ANAXIMENES = 'Anaximenes of Miletus (545 BC)'
const HERACLITUS = 'Heraclitus of Ephesus (535 BC - 475 BC)'
const ARCHELAUS = 'Archelaus (~450 BC)'
const DIOGENES_A = 'Diogenes of Apollonia (~440 BC)'
const PHILOLAUS = 'Philolaus (~470 BC - ~385 BC)'
const PYTHAGORAS = 'Pythagoras of Samos (570 BC - 495 BC)'
const XENOPHANES = 'Xenophanes (~565 BC - 478 BC)'
const PARMENIDES = 'Parmenides of Elea (515 BC)'
const ZENO = 'Zeno of Elea (495 BC - 430 BC)'
const MELISSUS = 'Melissus of Samos (~440 BC)'
const ANAXAGORAS = 'Anaxagoras of Clazomenae (500 BC - 428 BC)'
const IDEA_PHILOSOPHERS = [
  ...NAMED_IDEA_PHILOSOPHERS.map(([, label]) => label),
  XUNZI, DONG, MOZI, HUI_SHI, GONGSUN_LONG, SHANG_YANG, HAN_FEI, LI_SI, THALES, ZIZEK, ANAXIMANDER, ANAXIMENES, HERACLITUS, ARCHELAUS, DIOGENES_A, PHILOLAUS, PYTHAGORAS, XENOPHANES, PARMENIDES, ZENO, MELISSUS, ANAXAGORAS,
]
const shortName = (label) => label.replace(/ \(.*$/, '').replace(/^Hanfeizi$/, 'Han Fei')

test('every philosopher with more than 6 named ideas groups them in 2-5 subcategories', () => {
  for (const label of IDEA_PHILOSOPHERS) {
    const children = [...TOPIC_SUBDIVISIONS[label]]
    const ideas = namedIdeasOf(label)
    if (ideas.length <= 6) {
      assert.deepEqual(children, ideas, label)
      continue
    }
    assert.ok(children.length >= 2 && children.length <= 5, label)
    assert.equal(new Set(ideas).size, ideas.length, label)
    for (const sub of children) {
      assert.ok(isSubcategory(sub), `${sub} under ${label}`)
      assert.ok(TOPIC_SUBDIVISIONS[sub].length >= 2, `${sub} holds a single idea`)
      assert.ok(appSummary(sub), `${sub} has no summary`)
      assert.ok(!sub.includes(shortName(label)) && !appSummary(sub).includes(shortName(label)), `${sub} names ${label}`)
    }
  }
})

test('Han Fei lists 15 named ideas, each with a summary that does not name him', () => {
  const ideas = namedIdeasOf(HAN_FEI)
  assert.equal(ideas.length, 15)
  for (const idea of ideas) {
    assert.ok(appSummary(idea), `${idea} has no summary`)
    assert.ok(!appSummary(idea).includes('Han Fei'), `${idea} names Han Fei`)
  }
})

// A map saved after migration 21: Shang Yang expanded, his ideas stored
// directly under him and showing, as the owner left them.
const flatShangYangMap = () => buildMap([HOP, [
  [CLASSICAL_CHINESE, [
    ['Legalism (4th c BC - 3rd c BC)', [[SHANG_YANG, namedIdeasOf(SHANG_YANG).map((idea) => [idea]), { hidden: false }], [HAN_FEI]]],
  ]],
]])

test('stored named ideas move under their subcategories with their ids, once', () => {
  const before = flatShangYangMap()
  const shangYang = philosopherIn(before, SHANG_YANG)
  const ideaIds = new Map(before.filter((n) => n.parentId === shangYang.id).map((n) => [n.label, n.id]))
  const { nodes, changed } = normalize(before, appSummary)
  assert.equal(changed, true)
  assert.deepEqual(childLabels(nodes, shangYang), [...TOPIC_SUBDIVISIONS[SHANG_YANG]])
  for (const sub of nodes.filter((n) => n.parentId === shangYang.id)) {
    assert.equal(sub.isCustom, undefined, sub.label)
    assert.equal(sub.hidden, false, sub.label)
    assert.deepEqual(childLabels(nodes, sub).sort(), [...TOPIC_SUBDIVISIONS[sub.label]].sort(), sub.label)
    for (const idea of nodes.filter((n) => n.parentId === sub.id)) {
      assert.equal(idea.id, ideaIds.get(idea.label), idea.label)
      assert.equal(idea.hidden, true, idea.label)
    }
  }
  const again = normalize(nodes, appSummary)
  assert.equal(again.changed, false)
  assert.deepEqual(again.nodes, nodes)
})

test('grouping the named ideas keeps the owner\'s notes, own children, renames and deletions', () => {
  const before = flatShangYangMap()
  const shangYang = philosopherIn(before, SHANG_YANG)
  const at = (label) => before.find((n) => n.parentId === shangYang.id && n.label === label)
  // Ruo Min renamed, Lianzuo deleted, and a note on Nong Zhan with a child of
  // the owner's own under it.
  const ownChild = { id: 900, label: 'My Notes on Farming', parentId: at('Nong Zhan').id, hidden: false, isCustom: true }
  const notes = [{ id: 'n1', text: 'Compare Mozi.', level: 0 }]
  const edited = renameNode([...before, ownChild], at('Ruo Min').id, 'Weakening the People', appSummary)
    .filter((n) => n.id !== at('Lianzuo').id)
    .map((n) => {
      if (n.id === shangYang.id) return { ...n, excludedChildLabels: [...n.excludedChildLabels, 'Lianzuo'] }
      return n.id === at('Nong Zhan').id ? { ...n, notes } : n
    })
  const { nodes } = normalize(edited, appSummary)
  const labels = ideaLabels(nodes, philosopherIn(nodes, SHANG_YANG))
  assert.ok(labels.includes('Weakening the People'))
  assert.ok(!labels.includes('Ruo Min') && !labels.includes('Lianzuo'))
  assert.equal(labels.length, 11)
  const renamed = nodes.find((n) => n.label === 'Weakening the People')
  assert.equal(nodes.find((n) => n.id === renamed.parentId).label, 'Steering the People|shang-yang')
  const nongZhan = nodes.find((n) => n.id === at('Nong Zhan').id)
  assert.deepEqual(nongZhan.notes, notes)
  assert.equal(nodes.find((n) => n.id === nongZhan.parentId).label, 'Agriculture and War|shang-yang')
  assert.equal(nodes.find((n) => n.id === 900).parentId, nongZhan.id)
  assert.equal(nodes.find((n) => n.id === 900).hidden, true)
  const law = nodes.find((n) => n.label === 'Law and Punishment|shang-yang')
  assert.deepEqual(law.excludedChildLabels, ['Lianzuo'])
  assert.equal(normalize(nodes, appSummary).changed, false)
})

test('a subcategory whose every idea the owner deleted is left out', () => {
  const before = flatShangYangMap()
  const shangYang = philosopherIn(before, SHANG_YANG)
  const steering = TOPIC_SUBDIVISIONS['Steering the People|shang-yang']
  const edited = before
    .filter((n) => !(n.parentId === shangYang.id && steering.includes(n.label)))
    .map((n) => (n.id === shangYang.id ? { ...n, excludedChildLabels: [...steering] } : n))
  const { nodes } = normalize(edited, appSummary)
  assert.ok(!childLabels(nodes, shangYang).includes('Steering the People|shang-yang'))
  assert.deepEqual(childLabels(nodes, shangYang), ['Law and Punishment|shang-yang', 'Agriculture and War|shang-yang'])
  assert.equal(ideaLabels(nodes, shangYang).length, 10)
  assert.equal(normalize(nodes, appSummary).changed, false)
})

test('a map saved before Han Fei\'s named ideas stores all 15 under his subcategories on load, once', () => {
  const { nodes, changed } = normalize(flatShangYangMap(), appSummary)
  assert.equal(changed, true)
  const hanFei = philosopherIn(nodes, HAN_FEI)
  assert.deepEqual(childLabels(nodes, hanFei), [...TOPIC_SUBDIVISIONS[HAN_FEI]])
  for (const sub of nodes.filter((n) => n.parentId === hanFei.id)) {
    assert.equal(sub.hidden, true, sub.label)
    assert.deepEqual(childLabels(nodes, sub), [...TOPIC_SUBDIVISIONS[sub.label]])
  }
  assert.deepEqual(ideaLabels(nodes, hanFei).sort(), namedIdeasOf(HAN_FEI).sort())
  assert.equal(normalize(nodes, appSummary).changed, false)
})

// Migration 23: Li Si's named ideas, grouped.
test('Li Si lists 14 named ideas, each with a summary that does not name him', () => {
  const ideas = namedIdeasOf(LI_SI)
  assert.equal(ideas.length, 14)
  for (const idea of ideas) {
    assert.ok(appSummary(idea), `${idea} has no summary`)
    assert.ok(!appSummary(idea).includes('Li Si'), `${idea} names Li Si`)
  }
})

test('a map saved before Li Si\'s named ideas stores all 14 under his subcategories on load, once', () => {
  const before = buildMap([HOP, [
    [CLASSICAL_CHINESE, [
      ['Legalism (4th c BC - 3rd c BC)', [[SHANG_YANG], [HAN_FEI], [LI_SI]]],
    ]],
  ]])
  const { nodes, changed } = normalize(before, appSummary)
  assert.equal(changed, true)
  const liSi = philosopherIn(nodes, LI_SI)
  assert.deepEqual(childLabels(nodes, liSi), [...TOPIC_SUBDIVISIONS[LI_SI]])
  for (const sub of nodes.filter((n) => n.parentId === liSi.id)) {
    assert.equal(sub.hidden, true, sub.label)
    assert.deepEqual(childLabels(nodes, sub), [...TOPIC_SUBDIVISIONS[sub.label]])
  }
  assert.deepEqual(ideaLabels(nodes, liSi).sort(), namedIdeasOf(LI_SI).sort())
  assert.equal(normalize(nodes, appSummary).changed, false)
})

// Migration 24: Thales's named ideas, grouped.
test('Thales lists 9 named ideas, each with a summary that does not name him', () => {
  const ideas = namedIdeasOf(THALES)
  assert.equal(ideas.length, 9)
  for (const idea of ideas) {
    assert.ok(appSummary(idea), `${idea} has no summary`)
    assert.ok(!appSummary(idea).includes('Thales'), `${idea} names Thales`)
  }
})

test('a map saved before Thales\'s named ideas stores all 9 under his subcategories on load, once', () => {
  const before = buildMap([HOP, [
    ['Ancient Western Philosophy (6th c BC - 5th c AD)', [
      ['Ancient Greek Philosophy (6th c BC - 1st c BC)', [
        ['Pre-Socratic Philosophy (6th c BC - 5th c BC)', [
          ['Milesian School/Ionian School (6th c BC)', [[THALES]]],
        ]],
      ]],
    ]],
  ]])
  const { nodes, changed } = normalize(before, appSummary)
  assert.equal(changed, true)
  const thales = philosopherIn(nodes, THALES)
  assert.deepEqual(childLabels(nodes, thales), [...TOPIC_SUBDIVISIONS[THALES]])
  for (const sub of nodes.filter((n) => n.parentId === thales.id)) {
    assert.equal(sub.hidden, true, sub.label)
    assert.deepEqual(childLabels(nodes, sub), [...TOPIC_SUBDIVISIONS[sub.label]])
  }
  assert.deepEqual(ideaLabels(nodes, thales).sort(), namedIdeasOf(THALES).sort())
  assert.equal(normalize(nodes, appSummary).changed, false)
})

// Migration 25: Žižek's named ideas, grouped, with summary migration 10.
test('Žižek lists 16 named ideas, each with a summary that does not name him', () => {
  const ideas = namedIdeasOf(ZIZEK)
  assert.equal(ideas.length, 16)
  for (const idea of ideas) {
    assert.ok(appSummary(idea), `${idea} has no summary`)
    assert.ok(!/ižek|izek/.test(appSummary(idea)), `${idea} names Žižek`)
  }
})

test('a map saved before Žižek\'s named ideas stores all 16 under his subcategories on load, once', () => {
  const before = buildMap([HOP, [
    ['Contemporary Western Philosophy (19th c - 21st c)', [
      ['Continental Philosophy (1920s - present)', [
        ['Critical Theory (1920s-present)', [[ZIZEK]]],
      ]],
    ]],
  ]])
  const { nodes, changed } = normalize(before, appSummary)
  assert.equal(changed, true)
  const zizek = philosopherIn(nodes, ZIZEK)
  assert.deepEqual(childLabels(nodes, zizek), [...TOPIC_SUBDIVISIONS[ZIZEK]])
  for (const sub of nodes.filter((n) => n.parentId === zizek.id)) {
    assert.equal(sub.hidden, true, sub.label)
    assert.deepEqual(childLabels(nodes, sub), [...TOPIC_SUBDIVISIONS[sub.label]])
  }
  assert.deepEqual(ideaLabels(nodes, zizek).sort(), namedIdeasOf(ZIZEK).sort())
  assert.equal(normalize(nodes, appSummary).changed, false)
})

test('Žižek\'s stored summary is rewritten to the new built-in one only while unedited', () => {
  const [{ label, from, to }] = SUMMARY_MIGRATIONS_BY_VERSION[10]
  assert.equal(appSummary(label), to)
  const before = buildMap(['Root', [[label, [], { summary: from }], [label, [], { summary: 'Mine.' }]]])
  const { nodes, changed } = applySummaryMigrations(before)
  assert.equal(changed, true)
  assert.equal(nodes[1].summary, to)
  assert.equal(nodes[2].summary, 'Mine.')
})

// Migration 26: Anaximander's named ideas, stored directly.
test('Anaximander lists 3 named ideas, each with a summary that does not name him', () => {
  const ideas = namedIdeasOf(ANAXIMANDER)
  assert.equal(ideas.length, 3)
  for (const idea of ideas) {
    assert.ok(appSummary(idea), `${idea} has no summary`)
    assert.ok(!appSummary(idea).includes('Anaximander'), `${idea} names Anaximander`)
  }
})

test('a map saved before Anaximander\'s named ideas stores all 3 under him on load, once', () => {
  const before = buildMap([HOP, [
    ['Ancient Western Philosophy (6th c BC - 5th c AD)', [
      ['Ancient Greek Philosophy (6th c BC - 1st c BC)', [
        ['Pre-Socratic Philosophy (6th c BC - 5th c BC)', [
          ['Milesian School/Ionian School (6th c BC)', [[ANAXIMANDER]]],
        ]],
      ]],
    ]],
  ]])
  const { nodes, changed } = normalize(before, appSummary)
  assert.equal(changed, true)
  const anaximander = philosopherIn(nodes, ANAXIMANDER)
  assert.deepEqual(childLabels(nodes, anaximander), [...TOPIC_SUBDIVISIONS[ANAXIMANDER]])
  for (const child of nodes.filter((n) => n.parentId === anaximander.id)) {
    assert.equal(child.isCustom, undefined, child.label)
    assert.equal(child.hidden, true, child.label)
  }
  assert.equal(normalize(nodes, appSummary).changed, false)
})

// Migration 27: Anaximenes's named ideas, stored directly.
test('Anaximenes lists 2 named ideas, each with a summary that does not name him', () => {
  const ideas = namedIdeasOf(ANAXIMENES)
  assert.equal(ideas.length, 2)
  for (const idea of ideas) {
    assert.ok(appSummary(idea), `${idea} has no summary`)
    assert.ok(!appSummary(idea).includes('Anaximenes'), `${idea} names Anaximenes`)
  }
})

test('a map saved before Anaximenes\'s named ideas stores both under him on load, once', () => {
  const before = buildMap([HOP, [
    ['Ancient Western Philosophy (6th c BC - 5th c AD)', [
      ['Ancient Greek Philosophy (6th c BC - 1st c BC)', [
        ['Pre-Socratic Philosophy (6th c BC - 5th c BC)', [
          ['Milesian School/Ionian School (6th c BC)', [[ANAXIMENES]]],
        ]],
      ]],
    ]],
  ]])
  const { nodes, changed } = normalize(before, appSummary)
  assert.equal(changed, true)
  const anaximenes = philosopherIn(nodes, ANAXIMENES)
  assert.deepEqual(childLabels(nodes, anaximenes), [...TOPIC_SUBDIVISIONS[ANAXIMENES]])
  for (const child of nodes.filter((n) => n.parentId === anaximenes.id)) {
    assert.equal(child.isCustom, undefined, child.label)
    assert.equal(child.hidden, true, child.label)
  }
  assert.equal(normalize(nodes, appSummary).changed, false)
})

// Migration 28: movie quotes corrected to verbatim lines.
const QUOTE_RENAMES = STRUCTURAL_MIGRATIONS_BY_VERSION[28]

test('every corrected movie quote is the movie\'s one built-in quote and the old one is gone', () => {
  for (const { rename: [movie, oldQuote], label } of QUOTE_RENAMES) {
    assert.deepEqual([...TOPIC_SUBDIVISIONS[movie]], [label], movie)
    assert.deepEqual([...TOPIC_SUBDIVISIONS[label]], [], label)
    assert.ok(!(oldQuote in TOPIC_SUBDIVISIONS), `${oldQuote} is still a built-in node`)
  }
})

test('a saved built-in quote is relabelled in place, keeping the movie seen, once', () => {
  const [{ rename: [movie, oldQuote], label }] = QUOTE_RENAMES
  const before = buildMap(['Movies', [[movie, [[oldQuote, [], { hidden: true }]]]]])
  const { nodes, changed } = normalize(before, appSummary)
  assert.equal(changed, true)
  const quotes = nodes.filter((node) => node.parentId === nodes.find((n) => n.label === movie).id)
  assert.deepEqual(quotes.map((n) => [n.id, n.label, n.hidden, n.isCustom]), [[3, label, true, undefined]])
  assert.equal(normalize(nodes, appSummary).changed, false)
})

test('a quote the owner saved as a custom node is left to the live-map edit, not duplicated', () => {
  const [{ rename: [movie, oldQuote] }] = QUOTE_RENAMES
  const before = buildMap(['Movies', [[movie, [[oldQuote, [], { hidden: true, isCustom: true }]]]]])
  const { nodes } = normalize(before, appSummary)
  assert.deepEqual(nodes.filter((n) => n.label === oldQuote).map((n) => n.isCustom), [true])
  assert.equal(nodes.filter((n) => n.parentId === nodes.find((m) => m.label === movie).id).length, 1)
})

// Migration 29: Heraclitus's named ideas, grouped.
test('Heraclitus lists 10 named ideas, each with a summary that does not name him', () => {
  const ideas = namedIdeasOf(HERACLITUS)
  assert.equal(ideas.length, 10)
  for (const idea of ideas) {
    assert.ok(appSummary(idea), `${idea} has no summary`)
    assert.ok(!appSummary(idea).includes('Heraclitus'), `${idea} names Heraclitus`)
  }
})

test('a map saved before Heraclitus\'s named ideas stores all 10 under his subcategories on load, once', () => {
  const before = buildMap([HOP, [
    ['Ancient Western Philosophy (6th c BC - 5th c AD)', [
      ['Ancient Greek Philosophy (6th c BC - 1st c BC)', [
        ['Pre-Socratic Philosophy (6th c BC - 5th c BC)', [
          ['Milesian School/Ionian School (6th c BC)', [[HERACLITUS]]],
        ]],
      ]],
    ]],
  ]])
  const { nodes, changed } = normalize(before, appSummary)
  assert.equal(changed, true)
  const heraclitus = philosopherIn(nodes, HERACLITUS)
  assert.deepEqual(childLabels(nodes, heraclitus), [...TOPIC_SUBDIVISIONS[HERACLITUS]])
  for (const sub of nodes.filter((n) => n.parentId === heraclitus.id)) {
    assert.equal(sub.hidden, true, sub.label)
    assert.deepEqual(childLabels(nodes, sub), [...TOPIC_SUBDIVISIONS[sub.label]])
  }
  assert.deepEqual(ideaLabels(nodes, heraclitus).sort(), namedIdeasOf(HERACLITUS).sort())
  assert.equal(normalize(nodes, appSummary).changed, false)
})

// Migration 30: Archelaus's named ideas, stored directly.
test('Archelaus lists 3 named ideas, each with a summary that does not name him', () => {
  const ideas = namedIdeasOf(ARCHELAUS)
  assert.equal(ideas.length, 3)
  for (const idea of ideas) {
    assert.ok(appSummary(idea), `${idea} has no summary`)
    assert.ok(!appSummary(idea).includes('Archelaus'), `${idea} names Archelaus`)
  }
})

test('a map saved before Archelaus\'s named ideas stores all 3 under him on load, once', () => {
  const before = buildMap([HOP, [
    ['Ancient Western Philosophy (6th c BC - 5th c AD)', [
      ['Ancient Greek Philosophy (6th c BC - 1st c BC)', [
        ['Pre-Socratic Philosophy (6th c BC - 5th c BC)', [
          ['Milesian School/Ionian School (6th c BC)', [[ARCHELAUS]]],
        ]],
      ]],
    ]],
  ]])
  const { nodes, changed } = normalize(before, appSummary)
  assert.equal(changed, true)
  const archelaus = philosopherIn(nodes, ARCHELAUS)
  assert.deepEqual(childLabels(nodes, archelaus), [...TOPIC_SUBDIVISIONS[ARCHELAUS]])
  for (const child of nodes.filter((n) => n.parentId === archelaus.id)) {
    assert.equal(child.isCustom, undefined, child.label)
    assert.equal(child.hidden, true, child.label)
  }
  assert.equal(normalize(nodes, appSummary).changed, false)
})

// Migration 31: Diogenes of Apollonia's named ideas, stored directly.
test('Diogenes lists 3 named ideas, each with a summary that does not name him', () => {
  const ideas = namedIdeasOf(DIOGENES_A)
  assert.equal(ideas.length, 3)
  for (const idea of ideas) {
    assert.ok(appSummary(idea), `${idea} has no summary`)
    assert.ok(!appSummary(idea).includes('Diogenes'), `${idea} names Diogenes`)
  }
})

test('a map saved before Diogenes\'s named ideas stores all 3 under him on load, once', () => {
  const before = buildMap([HOP, [
    ['Ancient Western Philosophy (6th c BC - 5th c AD)', [
      ['Ancient Greek Philosophy (6th c BC - 1st c BC)', [
        ['Pre-Socratic Philosophy (6th c BC - 5th c BC)', [
          ['Milesian School/Ionian School (6th c BC)', [[DIOGENES_A]]],
        ]],
      ]],
    ]],
  ]])
  const { nodes, changed } = normalize(before, appSummary)
  assert.equal(changed, true)
  const diogenes = philosopherIn(nodes, DIOGENES_A)
  assert.deepEqual(childLabels(nodes, diogenes), [...TOPIC_SUBDIVISIONS[DIOGENES_A]])
  for (const child of nodes.filter((n) => n.parentId === diogenes.id)) {
    assert.equal(child.isCustom, undefined, child.label)
    assert.equal(child.hidden, true, child.label)
  }
  assert.equal(normalize(nodes, appSummary).changed, false)
})

// Migration 32: History of Philosophy siblings oldest to newest.
const ORDERED_CHILDREN_PARENTS = (() => {
  // Normalise line endings so the search below also works on a CRLF (Windows) checkout.
  const source = readFileSync(new URL('./App.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const start = source.indexOf('[', source.indexOf('const ORDERED_CHILDREN_PARENTS = new Set('))
  return new Set(vm.runInNewContext(source.slice(start, source.indexOf('\n])', start) + 2)))
})()
const PYTHAGOREAN_SCHOOL = 'Pythagorean School (6th - 5th c BC)'
const THOMISM = 'Thomism (13th c - 21st c)'

test('migration 32 orders each parent\'s children as the built-in taxonomy does', () => {
  for (const { reorder, labels } of STRUCTURAL_MIGRATIONS_BY_VERSION[32]) {
    const parent = reorder.at(-1)
    for (let i = 1; i < reorder.length; i++) assert.ok(TOPIC_SUBDIVISIONS[reorder[i - 1]].includes(reorder[i]), `${reorder[i - 1]} > ${reorder[i]}`)
    assert.deepEqual(labels, [...TOPIC_SUBDIVISIONS[parent]], parent)
    assert.ok(ORDERED_CHILDREN_PARENTS.has(parent), `${parent} keeps its built-in order on the canvas`)
  }
  assert.deepEqual([...TOPIC_SUBDIVISIONS[PYTHAGOREAN_SCHOOL]], ['Pythagoras of Samos (570 BC - 495 BC)', 'Philolaus (~470 BC - ~385 BC)'])
})

test('a map with admin-ordered philosophy siblings takes the new order on load, keeping custom nodes in place, once', () => {
  const before = buildMap([HOP, [
    ['Ancient Western Philosophy (6th c BC - 5th c AD)', [
      ['Ancient Greek Philosophy (6th c BC - 1st c BC)', [
        ['Pre-Socratic Philosophy (6th c BC - 5th c BC)', [
          ['Italian School (6th c BC - 5th c BC)', [
            [PYTHAGOREAN_SCHOOL, [
              ['Philolaus (~470 BC - ~385 BC)', [], { order: 0 }],
              ['My Pythagorean', [], { isCustom: true, order: 1 }],
              ['Pythagoras of Samos (570 BC - 495 BC)', [], { order: 2 }],
            ]],
          ]],
        ]],
      ]],
    ]],
    ['Medieval Western Philosophy (5th c - 15th c)', [
      ['Scholasticism (11th c - 17th c)', [
        [THOMISM, [
          ['St. Thomas Aquinas (1225 - 1274)', [], { order: 0 }],
          ['Cardinal Cajetan (1469 - 1534)', [], { order: 1 }],
          ['Francisco Suárez (1548 - 1617)', [], { order: 2 }],
          ['Karl Rahner (1904 - 1984)', [], { order: 3 }],
          ['Neo-Thomism (19th c - present)', [], { order: 4 }],
          ['My Thomist', [], { isCustom: true, order: 5 }],
        ]],
      ]],
    ]],
  ]])
  const { nodes, changed } = normalize(before, appSummary)
  assert.equal(changed, true)
  const orderOf = (label) => nodes.find((n) => n.label === label).order
  assert.equal(orderOf('Pythagoras of Samos (570 BC - 495 BC)'), 0)
  assert.equal(orderOf('My Pythagorean'), 1)
  assert.equal(orderOf('Philolaus (~470 BC - ~385 BC)'), 2)
  assert.equal(orderOf('Neo-Thomism (19th c - present)'), 3)
  assert.equal(orderOf('Karl Rahner (1904 - 1984)'), 4)
  assert.equal(orderOf('My Thomist'), 5)
  assert.equal(orderOf('St. Thomas Aquinas (1225 - 1274)'), 0)
  for (const label of ['My Pythagorean', 'My Thomist']) {
    const custom = nodes.find((n) => n.label === label)
    assert.equal(custom.isCustom, true, label)
    assert.equal(custom.parentId, before.find((n) => n.label === label).parentId, label)
  }
  assert.equal(normalize(nodes, appSummary).changed, false)
})

test('a map without stored orders keeps none after migration 32', () => {
  const before = buildMap([HOP, [
    ['Ancient Western Philosophy (6th c BC - 5th c AD)', [
      ['Ancient Greek Philosophy (6th c BC - 1st c BC)', [
        ['Pre-Socratic Philosophy (6th c BC - 5th c BC)', [
          ['Italian School (6th c BC - 5th c BC)', [builtIn(PYTHAGOREAN_SCHOOL)]],
        ]],
      ]],
    ]],
  ]])
  const { nodes } = normalize(before, appSummary)
  assert.ok(nodes.every((n) => n.order === undefined))
  assert.equal(normalize(nodes, appSummary).changed, false)
})

// Migration 33: Philolaus's named ideas, stored directly.
test('Philolaus lists 6 named ideas, each with a summary that does not name him', () => {
  const ideas = namedIdeasOf(PHILOLAUS)
  assert.equal(ideas.length, 6)
  for (const idea of ideas) {
    assert.ok(appSummary(idea), `${idea} has no summary`)
    assert.ok(!appSummary(idea).includes('Philolaus'), `${idea} names Philolaus`)
  }
})

test('a map saved before Philolaus\'s named ideas stores all 6 under him on load, once', () => {
  const before = buildMap([HOP, [
    ['Ancient Western Philosophy (6th c BC - 5th c AD)', [
      ['Ancient Greek Philosophy (6th c BC - 1st c BC)', [
        ['Pre-Socratic Philosophy (6th c BC - 5th c BC)', [
          ['Italian School (6th c BC - 5th c BC)', [
            [PYTHAGOREAN_SCHOOL, [[PHILOLAUS]]],
          ]],
        ]],
      ]],
    ]],
  ]])
  const { nodes, changed } = normalize(before, appSummary)
  assert.equal(changed, true)
  const philolaus = philosopherIn(nodes, PHILOLAUS)
  assert.deepEqual(childLabels(nodes, philolaus), [...TOPIC_SUBDIVISIONS[PHILOLAUS]])
  for (const child of nodes.filter((n) => n.parentId === philolaus.id)) {
    assert.equal(child.isCustom, undefined, child.label)
    assert.equal(child.hidden, true, child.label)
  }
  assert.equal(normalize(nodes, appSummary).changed, false)
})

// Migration 34: category review, and named ideas cross-listed under their
// Philosophy categories.
const PHILOSOPHY_LABELS_OUTSIDE_HOP = (() => {
  const labels = new Set()
  const walk = (label) => {
    for (const child of TOPIC_SUBDIVISIONS[label] || []) {
      if (child === HOP || labels.has(child)) continue
      labels.add(child)
      walk(child)
    }
  }
  walk('Philosophy')
  return labels
})()
// The philosophers finished in Logos, whose children are their named ideas.
const PHILOSOPHERS_WITH_IDEAS = [
  'Ptahhotep (c. 24th c BC)', 'Anton Wilhelm Amo (c. 1703-c. 1759)', 'Frederick Douglass (1818 - 1895)', 'W. E. B. Du Bois (1868 - 1963)',
  'Yajnavalkya (8th c BC)', 'Laozi (Lao Tzu) (6th c BC)', 'Zhuangzi (Chuang Tzu) (369 BC - 286 BC)', 'Confucius (Kong Fuzi) (551 BC - 479 BC)',
  'Mencius (Mengzi) (372 BC - 289 BC)', 'Xunzi (Xun Kuang) (3rd c BC)', 'Dong Zhongshu (179 BC - 104 BC)', 'Mozi (Mo Di) (c. 470 BC - c. 391 BC)',
  'Hui Shi (c. 370 BC - c. 310 BC)', 'Gongsun Long (c. 320 BC - c. 250 BC)', 'Shang Yang (390 BC - 338 BC)', 'Hanfeizi (Han Fei) (280 BC - 233 BC)',
  'Li Si (280 BC - 208 BC)', 'Thales of Miletus (~624 BC - ~545 BC)', 'Anaximander of Miletus (610 BC - 546 BC)', 'Anaximenes of Miletus (545 BC)',
  'Heraclitus of Ephesus (535 BC - 475 BC)', 'Archelaus (~450 BC)', 'Diogenes of Apollonia (~440 BC)', 'Philolaus (~470 BC - ~385 BC)',
  'Pythagoras of Samos (570 BC - 495 BC)', 'Xenophanes (~565 BC - 478 BC)', 'Parmenides of Elea (515 BC)', 'Zeno of Elea (495 BC - 430 BC)', 'Slavoj Žižek (1949-present)',
]

test('every philosopher\'s named idea is also listed under a Philosophy category, except those with no philosophy in them', () => {
  const uncategorized = ['Thales\'s Theorem', 'Sha Qiu Zhi Mou', 'Pythagorean Theorem']
  const ideas = PHILOSOPHERS_WITH_IDEAS.flatMap(namedIdeasOf)
  assert.equal(ideas.length, 215)
  for (const idea of ideas) {
    if (uncategorized.includes(idea)) assert.ok(!PHILOSOPHY_LABELS_OUTSIDE_HOP.has(idea), idea)
    else assert.ok(PHILOSOPHY_LABELS_OUTSIDE_HOP.has(idea), `${idea} has no Philosophy category`)
  }
})

test('migration 34 adds only real taxonomy edges, and each new category has a summary', () => {
  for (const { add, under } of STRUCTURAL_MIGRATIONS_BY_VERSION[34].filter((m) => m.add)) {
    for (let i = 1; i < under.length; i++) assert.ok(TOPIC_SUBDIVISIONS[under[i - 1]].includes(under[i]), `${under[i - 1]} > ${under[i]}`)
    assert.ok(TOPIC_SUBDIVISIONS[under.at(-1)].includes(add), `${under.at(-1)} > ${add}`)
    assert.ok(appSummary(add), `${add} has no summary`)
  }
  for (const label of ['Language Families', 'Libertarianism|political', ...TOPIC_SUBDIVISIONS['Middle East Conflict (1945 - present)']]) {
    assert.ok(appSummary(label), `${label} has no summary`)
  }
  for (const era of TOPIC_SUBDIVISIONS['Middle East Conflict (1945 - present)']) assert.ok(ORDERED_CHILDREN_PARENTS.has(era), era)
})

// Philosophy as it was stored before migration 34, every level expanded.
const oldPhilosophy = () => buildMap(['Everything', [
  ['Humanities', [
    ['Philosophy', [
      ['Aesthetics'],
      ['Epistemology'],
      ['Ethics/Moral Philosophy', [
        ['Applied Ethics', [
          ['Bioethics'], ['Business Ethics'], ['Computer Ethics'], ['Environmental Ethics'], ['Medical Ethics'],
          ['Philosophy of Law', [['Justice before Mercy']]],
        ]],
        ['Metaethics'],
        ['Normative Ethics', [
          ['Aristotle\'s Virtue Ethics', [], { notes: [{ id: 'n1', text: 'Golden mean', level: 0 }] }],
          ['Basic Moral Dilemmas'], ['Consequentialism'], ['Kant\'s Deontology'],
          ['My Ethics', [], { isCustom: true }],
        ]],
      ]],
      [HOP],
      ['Metaphilosophy', [
        ['Experimental Philosophy/x-phi'], ['Philosophical Quietism'], ['Philosophy of Logic'],
        ['Philosophy of Language', [], { notes: [{ id: 'n2', text: 'Read Frege', level: 0 }] }],
        ['Philosophy of Science'],
      ]],
      ['Metaphysics', [
        ['Arguments for God\'s Existence', [['Aquinas\'s 5 Ways'], ['Descartes\' Arguments for the Existence of God']]],
        ['Causality'],
        ['Cosmology', [
          ['Origin of Universe'], ['Structure of Universe'],
          ['Big Bang', [], { notes: [{ id: 'n3', text: 'Lemaître', level: 0 }] }],
          ['Black Holes'], ['Dark Matter'], ['Multiverse'],
        ]],
        ['Free Will vs. Determinism', [['Agency'], ['Compatibilism'], ['Determinism'], ['Free Will'], ['Indeterminism'], ['Libertarianism'], ['Responsibility']]],
        ['Metaphysics of Modality'], ['Ontology'], ['Philosophy of Mind'], ['Substance Theory'], ['Time'],
      ]],
      ['Political Philosophy', [['Rights'], ['Democracy'], ['Authoritarianism'], ['Anarchism'], ['Libertarianism']]],
    ]],
  ]],
  ['Sciences', [['Natural Sciences', [['Astronomy', [['The Big Bang']]]]]]],
]])

test('a saved map with the old Philosophy categories takes the new ones on load, keeping ids and notes, once', () => {
  const before = oldPhilosophy()
  const { nodes, changed } = normalize(before, appSummary)
  assert.equal(changed, true)
  assert.deepEqual(orphansOf(nodes), [])
  const idOf = (path) => {
    const matches = nodeAt(before, path)
    assert.equal(matches.length, 1, path.join(' > '))
    return matches[0].id
  }
  const at = (path) => {
    const matches = nodeAt(nodes, path)
    assert.equal(matches.length, 1, path.join(' > '))
    return matches[0]
  }
  const sortedChildren = (path) => childLabels(nodes, at(path)).sort()
  const builtInOf = (label) => [...TOPIC_SUBDIVISIONS[label]].sort()

  // Philosophy of Language, Logic and Science move up, with their ids and notes.
  assert.deepEqual(sortedChildren(['Humanities', 'Philosophy']), builtInOf('Philosophy'))
  assert.deepEqual(sortedChildren(['Philosophy', 'Metaphilosophy']), builtInOf('Metaphilosophy'))
  const language = at(['Humanities', 'Philosophy', 'Philosophy of Language'])
  assert.equal(language.id, idOf(['Metaphilosophy', 'Philosophy of Language']))
  assert.deepEqual(language.notes, [{ id: 'n2', text: 'Read Frege', level: 0 }])

  // Arguments for God's Existence moves into Philosophy of Religion, which gets its built-in set.
  assert.equal(at(['Philosophy', 'Philosophy of Religion', 'Arguments for God\'s Existence']).id, idOf(['Metaphysics', 'Arguments for God\'s Existence']))
  assert.deepEqual(sortedChildren(['Philosophy', 'Philosophy of Religion']), builtInOf('Philosophy of Religion'))
  assert.equal(at(['Philosophy of Religion', 'Arguments for God\'s Existence', 'Aquinas\'s 5 Ways']).id, idOf(['Arguments for God\'s Existence', 'Aquinas\'s 5 Ways']))

  // Aristotle and Kant go under Virtue Ethics and Deontology; the owner's node stays put.
  assert.deepEqual(sortedChildren(['Ethics/Moral Philosophy', 'Normative Ethics']), [...builtInOf('Normative Ethics'), 'My Ethics'].sort())
  const aristotle = at(['Normative Ethics', 'Virtue Ethics', 'Aristotle\'s Virtue Ethics'])
  assert.equal(aristotle.id, idOf(['Normative Ethics', 'Aristotle\'s Virtue Ethics']))
  assert.deepEqual(aristotle.notes, [{ id: 'n1', text: 'Golden mean', level: 0 }])
  assert.equal(at(['Normative Ethics', 'Deontology', 'Kant\'s Deontology']).id, idOf(['Normative Ethics', 'Kant\'s Deontology']))
  // Virtue Ethics was stored with a built-in child, so its cross-listed ideas are stored too.
  assert.deepEqual(sortedChildren(['Normative Ethics', 'Virtue Ethics']), builtInOf('Virtue Ethics'))
  assert.deepEqual(sortedChildren(['Ethics/Moral Philosophy', 'Applied Ethics']), builtInOf('Applied Ethics'))

  // Philosophy of Law joins Political Philosophy, whose Libertarianism is relabelled.
  const law = at(['Philosophy', 'Political Philosophy', 'Philosophy of Law'])
  assert.equal(law.id, idOf(['Applied Ethics', 'Philosophy of Law']))
  assert.deepEqual(childLabels(nodes, law).sort(), builtInOf('Philosophy of Law'))
  assert.equal(at(['Political Philosophy', 'Libertarianism|political']).id, idOf(['Political Philosophy', 'Libertarianism']))
  assert.equal(at(['Free Will vs. Determinism', 'Libertarianism']).id, idOf(['Free Will vs. Determinism', 'Libertarianism']))
  assert.deepEqual(sortedChildren(['Philosophy', 'Political Philosophy']), builtInOf('Political Philosophy'))

  // Cosmology's physics topics move to Astronomy; Big Bang's note lands on The Big Bang.
  assert.deepEqual(sortedChildren(['Metaphysics', 'Cosmology']), builtInOf('Cosmology'))
  assert.equal(nodes.some((n) => n.label === 'Big Bang'), false)
  const theBigBang = at(['Natural Sciences', 'Astronomy', 'The Big Bang'])
  assert.equal(theBigBang.id, idOf(['Astronomy', 'The Big Bang']))
  assert.deepEqual(theBigBang.notes, [{ id: 'n3', text: 'Lemaître', level: 0 }])
  assert.equal(at(['Astronomy', 'Black Holes']).id, idOf(['Cosmology', 'Black Holes']))
  assert.equal(at(['Astronomy', 'Dark Matter']).id, idOf(['Cosmology', 'Dark Matter']))
  assert.deepEqual(sortedChildren(['Natural Sciences', 'Astronomy']), builtInOf('Astronomy'))

  // Every stored built-in node sits where the taxonomy lists it.
  const byId = new Map(nodes.map((n) => [n.id, n]))
  for (const node of nodes.filter((n) => n.parentId !== null && !n.isCustom)) {
    assert.ok(TOPIC_SUBDIVISIONS[byId.get(node.parentId).label].includes(node.label), pathOf(nodes, node))
  }
  assert.equal(normalize(nodes, appSummary).changed, false)
})

const MIDDLE_EAST = 'Middle East Conflict (1945 - present)'
const OLD_LANGUAGES = ['Indo-European Languages', 'Sino-Tibetan Languages', 'Afro-Asiatic Languages', 'Austronesian Languages', 'Altaic Languages', 'Grammar', 'Linguistics', 'Translation', 'Phonetics', 'Semantics']

test('saved Languages, AI and Middle East Conflict branches take their new groupings on load, once', () => {
  const events = TOPIC_SUBDIVISIONS[MIDDLE_EAST].flatMap((era) => TOPIC_SUBDIVISIONS[era])
  const deleted = 'Clean Break Report (1996)'
  const before = buildMap(['Everything', [
    ['Humanities', [
      ['History', [
        ['Modern Era (1453 - present)', [
          ['Contemporary Period (1945 - present)', [
            [MIDDLE_EAST, [
              ...events.filter((label) => label !== deleted).map((label) => (label === 'Six-Day War (1967)'
                ? [label, [], { notes: [{ id: 'n4', text: 'June 1967', level: 0 }] }]
                : [label])),
              ['My Event', [], { isCustom: true }],
            ], { excludedChildLabels: [deleted] }],
          ]],
        ]],
      ]],
      ['Languages', OLD_LANGUAGES.map((label) => (label === 'Grammar'
        ? [label, [], { notes: [{ id: 'n5', text: 'Syntax first', level: 0 }] }]
        : [label]))],
    ]],
    ['Sciences', [
      ['Applied Sciences', [['Engineering', [['Software Engineering', [
        ['Artificial Intelligence (AI)', [['Machine Learning (ML)']]],
        ['Operating System (OS)'],
        ['Software Development/Programming'],
      ]]]]]],
    ]],
  ]])
  const { nodes, changed } = normalize(before, appSummary)
  assert.equal(changed, true)
  assert.deepEqual(orphansOf(nodes), [])
  const byLabel = (label) => nodes.find((n) => n.label === label)
  const was = (label) => before.find((n) => n.label === label)
  const parentOf = (label) => nodes.find((n) => n.id === byLabel(label).parentId).label

  // The Middle East Conflict's events go under their eras, keeping ids and notes.
  const middleEast = byLabel(MIDDLE_EAST)
  assert.deepEqual(childLabels(nodes, middleEast).filter((label) => label !== 'My Event'), [...TOPIC_SUBDIVISIONS[MIDDLE_EAST]])
  assert.equal(parentOf('My Event'), MIDDLE_EAST)
  for (const era of TOPIC_SUBDIVISIONS[MIDDLE_EAST]) {
    for (const event of TOPIC_SUBDIVISIONS[era].filter((label) => label !== deleted)) {
      assert.equal(parentOf(event), era, event)
      assert.equal(byLabel(event).id, was(event).id, event)
    }
  }
  assert.deepEqual(byLabel('Six-Day War (1967)').notes, [{ id: 'n4', text: 'June 1967', level: 0 }])
  assert.equal(byLabel(deleted), undefined)
  assert.deepEqual(byLabel('Peace Process and War on Terror (1991 - 2009)').excludedChildLabels, [deleted])

  // Languages splits into families and Linguistics.
  assert.deepEqual(childLabels(nodes, byLabel('Languages')).sort(), [...TOPIC_SUBDIVISIONS.Languages].sort())
  for (const family of TOPIC_SUBDIVISIONS['Language Families']) assert.equal(parentOf(family), 'Language Families', family)
  for (const label of ['Grammar', 'Phonetics', 'Semantics']) {
    assert.equal(parentOf(label), 'Linguistics', label)
    assert.equal(byLabel(label).id, was(label).id, label)
  }
  assert.equal(byLabel('Linguistics').id, was('Linguistics').id)
  assert.deepEqual(byLabel('Grammar').notes, [{ id: 'n5', text: 'Syntax first', level: 0 }])

  // AI moves to Computer Science, with its subtree.
  assert.equal(pathOf(nodes, byLabel('Artificial Intelligence (AI)')), 'Everything > Sciences > Formal Sciences > Computer Science > Artificial Intelligence (AI)')
  assert.equal(byLabel('Artificial Intelligence (AI)').id, was('Artificial Intelligence (AI)').id)
  assert.equal(parentOf('Machine Learning (ML)'), 'Artificial Intelligence (AI)')
  assert.deepEqual(childLabels(nodes, byLabel('Software Engineering')).sort(), [...TOPIC_SUBDIVISIONS['Software Engineering']].sort())
  assert.deepEqual(childLabels(nodes, byLabel('Computer Science')).sort(), [...TOPIC_SUBDIVISIONS['Computer Science']].sort())

  assert.equal(normalize(nodes, appSummary).changed, false)
})

// Migration 35: Pythagoras's named ideas, grouped and cross-listed.
test('Pythagoras lists 13 named ideas, each with a summary that does not name him', () => {
  const ideas = namedIdeasOf(PYTHAGORAS)
  assert.equal(ideas.length, 13)
  for (const idea of ideas) {
    assert.ok(appSummary(idea), `${idea} has no summary`)
    assert.ok(!appSummary(idea).includes('Pythagoras'), `${idea} names Pythagoras`)
  }
})

test('migration 35 adds only real taxonomy edges, and each new category has a summary', () => {
  for (const { add, under } of STRUCTURAL_MIGRATIONS_BY_VERSION[35].filter((m) => m.add)) {
    for (let i = 1; i < under.length; i++) assert.ok(TOPIC_SUBDIVISIONS[under[i - 1]].includes(under[i]), `${under[i - 1]} > ${under[i]}`)
    assert.ok(TOPIC_SUBDIVISIONS[under.at(-1)].includes(add), `${under.at(-1)} > ${add}`)
    assert.ok(appSummary(add), `${add} has no summary`)
  }
})

test('a map saved before Pythagoras\'s named ideas stores all 13 under his subcategories on load, once', () => {
  const before = buildMap([HOP, [
    ['Ancient Western Philosophy (6th c BC - 5th c AD)', [
      ['Ancient Greek Philosophy (6th c BC - 1st c BC)', [
        ['Pre-Socratic Philosophy (6th c BC - 5th c BC)', [
          ['Italian School (6th c BC - 5th c BC)', [
            [PYTHAGOREAN_SCHOOL, [[PYTHAGORAS]]],
          ]],
        ]],
      ]],
    ]],
  ]])
  const { nodes, changed } = normalize(before, appSummary)
  assert.equal(changed, true)
  const pythagoras = philosopherIn(nodes, PYTHAGORAS)
  assert.deepEqual(childLabels(nodes, pythagoras), [...TOPIC_SUBDIVISIONS[PYTHAGORAS]])
  for (const sub of nodes.filter((n) => n.parentId === pythagoras.id)) {
    assert.equal(sub.hidden, true, sub.label)
    assert.deepEqual(childLabels(nodes, sub), [...TOPIC_SUBDIVISIONS[sub.label]])
  }
  assert.deepEqual(ideaLabels(nodes, pythagoras).sort(), namedIdeasOf(PYTHAGORAS).sort())
  assert.equal(normalize(nodes, appSummary).changed, false)
})

// Migration 36: Game Theory under Mathematics.
test('Game Theory is one node under Mathematics, pointing to Collective Action Problems', () => {
  const parents = Object.keys(TOPIC_SUBDIVISIONS).filter((k) => TOPIC_SUBDIVISIONS[k].includes('Game Theory'))
  assert.deepEqual(parents, ['Mathematics'])
  assert.match(appSummary('Game Theory'), /See: Collective Action Problems/)
  for (const { add, under } of STRUCTURAL_MIGRATIONS_BY_VERSION[36]) {
    for (let i = 1; i < under.length; i++) assert.ok(TOPIC_SUBDIVISIONS[under[i - 1]].includes(under[i]), `${under[i - 1]} > ${under[i]}`)
    assert.ok(TOPIC_SUBDIVISIONS[under.at(-1)].includes(add))
  }
})

test('a map saved before Game Theory stores it under Mathematics on load, once', () => {
  const before = buildMap(['Everything', [['Sciences', [['Formal Sciences', [['Mathematics', [['Algebra']]]]]]]]])
  const { nodes, changed } = normalize(before, appSummary)
  assert.equal(changed, true)
  const math = nodes.find((n) => n.label === 'Mathematics')
  const gt = nodes.filter((n) => n.label === 'Game Theory')
  assert.equal(gt.length, 1)
  assert.equal(gt[0].parentId, math.id)
  assert.equal(normalize(nodes, appSummary).changed, false)
})

// Migration 37: Xenophanes's named ideas, stored directly and cross-listed.
test('Xenophanes lists 4 named ideas, each with a summary that does not name him', () => {
  const ideas = namedIdeasOf(XENOPHANES)
  assert.equal(ideas.length, 4)
  for (const idea of ideas) {
    assert.ok(appSummary(idea), `${idea} has no summary`)
    assert.ok(!appSummary(idea).includes('Xenophanes'), `${idea} names Xenophanes`)
  }
})

test('migration 37 adds only real taxonomy edges', () => {
  for (const { add, under } of STRUCTURAL_MIGRATIONS_BY_VERSION[37]) {
    for (let i = 1; i < under.length; i++) assert.ok(TOPIC_SUBDIVISIONS[under[i - 1]].includes(under[i]), `${under[i - 1]} > ${under[i]}`)
    assert.ok(TOPIC_SUBDIVISIONS[under.at(-1)].includes(add), `${under.at(-1)} > ${add}`)
  }
})

test('a map saved before Xenophanes\'s named ideas stores all 4 under him on load, once', () => {
  const before = buildMap([HOP, [
    ['Ancient Western Philosophy (6th c BC - 5th c AD)', [
      ['Ancient Greek Philosophy (6th c BC - 1st c BC)', [
        ['Pre-Socratic Philosophy (6th c BC - 5th c BC)', [
          ['Italian School (6th c BC - 5th c BC)', [[XENOPHANES]]],
        ]],
      ]],
    ]],
  ]])
  const { nodes, changed } = normalize(before, appSummary)
  assert.equal(changed, true)
  const xenophanes = philosopherIn(nodes, XENOPHANES)
  assert.deepEqual(childLabels(nodes, xenophanes), [...TOPIC_SUBDIVISIONS[XENOPHANES]])
  for (const child of nodes.filter((n) => n.parentId === xenophanes.id)) {
    assert.equal(child.isCustom, undefined, child.label)
    assert.equal(child.hidden, true, child.label)
  }
  assert.equal(normalize(nodes, appSummary).changed, false)
})

// Migration 38: Parmenides's named ideas, stored directly and cross-listed.
test('Parmenides lists 6 named ideas, each with a summary that does not name him', () => {
  const ideas = namedIdeasOf(PARMENIDES)
  assert.equal(ideas.length, 6)
  for (const idea of ideas) {
    assert.ok(appSummary(idea), `${idea} has no summary`)
    assert.ok(!appSummary(idea).includes('Parmenides'), `${idea} names Parmenides`)
  }
})

test('migration 38 adds only real taxonomy edges', () => {
  for (const { add, under } of STRUCTURAL_MIGRATIONS_BY_VERSION[38]) {
    for (let i = 1; i < under.length; i++) assert.ok(TOPIC_SUBDIVISIONS[under[i - 1]].includes(under[i]), `${under[i - 1]} > ${under[i]}`)
    assert.ok(TOPIC_SUBDIVISIONS[under.at(-1)].includes(add), `${under.at(-1)} > ${add}`)
  }
})

test('a map saved before Parmenides\'s named ideas stores all 6 under him on load, once', () => {
  const before = buildMap([HOP, [
    ['Ancient Western Philosophy (6th c BC - 5th c AD)', [
      ['Ancient Greek Philosophy (6th c BC - 1st c BC)', [
        ['Pre-Socratic Philosophy (6th c BC - 5th c BC)', [
          ['Italian School (6th c BC - 5th c BC)', [['Eleatic School (5th c BC)', [[PARMENIDES]]]]],
        ]],
      ]],
    ]],
  ]])
  const { nodes, changed } = normalize(before, appSummary)
  assert.equal(changed, true)
  const parmenides = philosopherIn(nodes, PARMENIDES)
  assert.deepEqual(childLabels(nodes, parmenides), [...TOPIC_SUBDIVISIONS[PARMENIDES]])
  for (const child of nodes.filter((n) => n.parentId === parmenides.id)) {
    assert.equal(child.isCustom, undefined, child.label)
    assert.equal(child.hidden, true, child.label)
  }
  assert.equal(normalize(nodes, appSummary).changed, false)
})

// Migration 39: Zeno's named ideas, grouped and cross-listed.
test('Zeno lists 8 named ideas, each with a summary that does not name him', () => {
  const ideas = namedIdeasOf(ZENO)
  assert.equal(ideas.length, 8)
  for (const idea of ideas) {
    assert.ok(appSummary(idea), `${idea} has no summary`)
    assert.ok(!appSummary(idea).includes('Zeno'), `${idea} names Zeno`)
  }
})

test('migration 39 adds only real taxonomy edges, and each new category has a summary', () => {
  for (const { add, under } of STRUCTURAL_MIGRATIONS_BY_VERSION[39].filter((m) => m.add)) {
    for (let i = 1; i < under.length; i++) assert.ok(TOPIC_SUBDIVISIONS[under[i - 1]].includes(under[i]), `${under[i - 1]} > ${under[i]}`)
    assert.ok(TOPIC_SUBDIVISIONS[under.at(-1)].includes(add), `${under.at(-1)} > ${add}`)
    assert.ok(appSummary(add), `${add} has no summary`)
  }
})

test('a map saved before Zeno\'s named ideas stores all 8 under his subcategories on load, once', () => {
  const before = buildMap([HOP, [
    ['Ancient Western Philosophy (6th c BC - 5th c AD)', [
      ['Ancient Greek Philosophy (6th c BC - 1st c BC)', [
        ['Pre-Socratic Philosophy (6th c BC - 5th c BC)', [
          ['Italian School (6th c BC - 5th c BC)', [['Eleatic School (5th c BC)', [[ZENO]]]]],
        ]],
      ]],
    ]],
  ]])
  const { nodes, changed } = normalize(before, appSummary)
  assert.equal(changed, true)
  const zeno = philosopherIn(nodes, ZENO)
  assert.deepEqual(childLabels(nodes, zeno), [...TOPIC_SUBDIVISIONS[ZENO]])
  for (const sub of nodes.filter((n) => n.parentId === zeno.id)) {
    assert.equal(sub.hidden, true, sub.label)
    assert.deepEqual(childLabels(nodes, sub), [...TOPIC_SUBDIVISIONS[sub.label]])
  }
  assert.deepEqual(ideaLabels(nodes, zeno).sort(), namedIdeasOf(ZENO).sort())
  assert.equal(normalize(nodes, appSummary).changed, false)
})

// Migration 45: Melissus's named ideas, stored directly and cross-listed.
test('Melissus lists 3 named ideas, each with a summary that does not name him', () => {
  const ideas = namedIdeasOf(MELISSUS)
  assert.equal(ideas.length, 3)
  for (const idea of ideas) {
    assert.ok(appSummary(idea), `${idea} has no summary`)
    assert.ok(!appSummary(idea).includes('Melissus of Samos'), `${idea} names Melissus`)
    assert.ok(!/\bMelissus\b(?!')/.test(appSummary(idea)), `${idea} names Melissus`)
  }
})

test('migration 45 adds only real taxonomy edges', () => {
  for (const { add, under } of STRUCTURAL_MIGRATIONS_BY_VERSION[45]) {
    for (let i = 1; i < under.length; i++) assert.ok(TOPIC_SUBDIVISIONS[under[i - 1]].includes(under[i]), `${under[i - 1]} > ${under[i]}`)
    assert.ok(TOPIC_SUBDIVISIONS[under.at(-1)].includes(add), `${under.at(-1)} > ${add}`)
  }
})

test('a map saved before Melissus\'s named ideas stores all 3 under him on load, once', () => {
  const before = buildMap([HOP, [
    ['Ancient Western Philosophy (6th c BC - 5th c AD)', [
      ['Ancient Greek Philosophy (6th c BC - 1st c BC)', [
        ['Pre-Socratic Philosophy (6th c BC - 5th c BC)', [
          ['Italian School (6th c BC - 5th c BC)', [['Eleatic School (5th c BC)', [[MELISSUS]]]]],
        ]],
      ]],
    ]],
  ]])
  const { nodes, changed } = normalize(before, appSummary)
  assert.equal(changed, true)
  const melissus = philosopherIn(nodes, MELISSUS)
  assert.deepEqual(childLabels(nodes, melissus), [...TOPIC_SUBDIVISIONS[MELISSUS]])
  for (const child of nodes.filter((n) => n.parentId === melissus.id)) {
    assert.equal(child.isCustom, undefined, child.label)
    assert.equal(child.hidden, true, child.label)
  }
  assert.equal(normalize(nodes, appSummary).changed, false)
})

// Migration 46: Anaxagoras's named ideas, grouped and cross-listed.
test('Anaxagoras lists 7 named ideas, each with a summary that does not name him', () => {
  const ideas = namedIdeasOf(ANAXAGORAS)
  assert.equal(ideas.length, 7)
  for (const idea of ideas) {
    assert.ok(appSummary(idea), `${idea} has no summary`)
    assert.ok(!appSummary(idea).includes('Anaxagoras'), `${idea} names Anaxagoras`)
  }
})

test('migration 46 adds only real taxonomy edges, and each new category has a summary', () => {
  for (const { add, under } of STRUCTURAL_MIGRATIONS_BY_VERSION[46].filter((m) => m.add)) {
    for (let i = 1; i < under.length; i++) assert.ok(TOPIC_SUBDIVISIONS[under[i - 1]].includes(under[i]), `${under[i - 1]} > ${under[i]}`)
    assert.ok(TOPIC_SUBDIVISIONS[under.at(-1)].includes(add), `${under.at(-1)} > ${add}`)
    assert.ok(appSummary(add), `${add} has no summary`)
  }
})

test('a map saved before Anaxagoras\'s named ideas stores all 7 under his subcategories on load, once', () => {
  const before = buildMap([HOP, [
    ['Ancient Western Philosophy (6th c BC - 5th c AD)', [
      ['Ancient Greek Philosophy (6th c BC - 1st c BC)', [
        ['Pre-Socratic Philosophy (6th c BC - 5th c BC)', [
          ['Pluralists (5th c BC)', [[ANAXAGORAS]]],
        ]],
      ]],
    ]],
  ]])
  const { nodes, changed } = normalize(before, appSummary)
  assert.equal(changed, true)
  const anaxagoras = philosopherIn(nodes, ANAXAGORAS)
  assert.deepEqual(childLabels(nodes, anaxagoras), [...TOPIC_SUBDIVISIONS[ANAXAGORAS]])
  for (const sub of nodes.filter((n) => n.parentId === anaxagoras.id)) {
    assert.equal(sub.hidden, true, sub.label)
    assert.deepEqual(childLabels(nodes, sub), [...TOPIC_SUBDIVISIONS[sub.label]])
  }
  assert.deepEqual(ideaLabels(nodes, anaxagoras).sort(), namedIdeasOf(ANAXAGORAS).sort())
  assert.equal(normalize(nodes, appSummary).changed, false)
})

test('migration 15 marks the unlisted history nodes custom, keeping their summaries, and fixes the Stigmatism typo', () => {
  const nodes = [
    { id: 1, label: 'Everything', parentId: null, labelMigrationVersion: LATEST_LABEL_MIGRATION_VERSION },
    { id: 1372, label: 'Israeli Military Operations (July - Dec.)', parentId: 1, isCustom: true },
    { id: 1374, label: 'Operation Dani (July)', parentId: 1372, summary: 'Lydda and Ramle.' },
    { id: 1375, label: 'Operation Yoav (Oct.)', parentId: 1372, isCustom: true, summary: 'Already custom.' },
    { id: 1376, label: 'Renamed by the owner', parentId: 1372 },
    { id: 1900, label: 'Personal', parentId: 1, isCustom: true, isPersonal: true },
    { id: 1976, label: 'Stigmatism', parentId: 1900, isCustom: true, isPersonal: true, summary: 'Private.' },
  ]
  const { nodes: edited, changed } = applyNodeEdits(nodes, appSummary)
  assert.equal(changed, true)
  const byId = new Map(edited.map((n) => [n.id, n]))
  assert.deepEqual(byId.get(1374), { ...nodes[2], isCustom: true })
  assert.equal(byId.get(1375), nodes[3])
  assert.equal(byId.get(1376), nodes[4])
  assert.deepEqual(byId.get(1976), { ...nodes[6], label: 'Astigmatism' })
  assert.deepEqual(applyNodeEdits(edited, appSummary), { nodes: edited, changed: false })
})

test('label migrations 5 and 6 split Insurance and Optical Cusp and space date ranges, once', () => {
  const nodes = buildMap(['Everything', [
    ['Industries|Financial', [['Insurance']]],
    ['Applications', [['Insurance']]],
    ['Examples|Resonance Stimuli', [['Optical Cusp']]],
    ['Geometric Optics', [['Optical Cusp']]],
    ['Existentialism (19th c - present)', [['Friedrich Nietzsche (1844-1900)', [['The Gay Science']]]], { excludedChildLabels: ['Søren Kierkegaard (1813-1855)'] }],
    ['Somewhere Else', [['Carl Jung (1875-1961)'], ['Custom (1900-2000)', [], { isCustom: true }]]],
  ], { labelMigrationVersion: 4 }])
  const { nodes: migrated, changed } = applyLabelMigrations(nodes, TOPIC_SUBDIVISIONS)
  assert.equal(changed, true)
  assert.deepEqual(migrated.filter((n) => n.parentId !== null).map((n) => n.label), [
    'Industries|Financial', 'Insurance|Financial', 'Applications', 'Insurance',
    'Examples|Resonance Stimuli', 'Optical Cusp|Resonance Stimuli', 'Geometric Optics', 'Optical Cusp',
    'Existentialism (19th c - present)', 'Friedrich Nietzsche (1844 - 1900)', 'The Gay Science',
    'Somewhere Else', 'Carl Jung (1875 - 1961)', 'Custom (1900-2000)',
  ])
  assert.deepEqual(migrated.find((n) => n.label === 'Existentialism (19th c - present)').excludedChildLabels, ['Søren Kierkegaard (1813 - 1855)'])
  assert.deepEqual(applyLabelMigrations(migrated, TOPIC_SUBDIVISIONS), { nodes: migrated, changed: false })
})

test('no built-in label writes a year range without spaces', () => {
  const labels = new Set([...Object.keys(TOPIC_SUBDIVISIONS), ...Object.values(TOPIC_SUBDIVISIONS).flat(), ...Object.keys(BUILT_IN_SUMMARIES)])
  assert.deepEqual([...labels].filter((label) => /\((c\. |~)?\d{2,4}-\d{2,4}\)$/.test(label)), [])
})

// Migration 40: the American Civil War under America (1789 - 1945), and
// Kennedy's 1957 Algeria speech under the Algerian War of Independence.
test('the American Civil War section is one tree with a summary on every node', () => {
  const walk = (label) => [label, ...(TOPIC_SUBDIVISIONS[label] || []).flatMap(walk)]
  const labels = walk('America (1789 - 1945)')
  assert.ok(appSummary("Kennedy's Algeria Speech (1957)"))
  for (const label of labels) {
    const parents = Object.keys(TOPIC_SUBDIVISIONS).filter((k) => TOPIC_SUBDIVISIONS[k].includes(label))
    assert.equal(parents.length, 1, label)
    assert.ok(appSummary(label), label)
    assert.ok((TOPIC_SUBDIVISIONS[label] || []).length <= 6, label)
  }
  assert.deepEqual([...TOPIC_SUBDIVISIONS['Algerian War of Independence (1954 - 1962)']], ["Kennedy's Algeria Speech (1957)"])
  for (const { add, under } of STRUCTURAL_MIGRATIONS_BY_VERSION[40]) assert.ok(TOPIC_SUBDIVISIONS[under.at(-1)].includes(add))
})

test('a map saved before the American Civil War stores America (1789 - 1945) in the Late Modern Period on load, once', () => {
  const before = buildMap(['Everything', [['Humanities', [['History', [['Modern Era (1453 - present)', [['Late Modern Period (1789 - 1945)', [['Age of Revolutions (1774 - 1849)']]]]]]]]]]])
  const { nodes, changed } = normalize(before, appSummary)
  assert.equal(changed, true)
  const late = nodes.find((n) => n.label === 'Late Modern Period (1789 - 1945)')
  const america = nodes.filter((n) => n.label === 'America (1789 - 1945)')
  assert.equal(america.length, 1)
  assert.equal(america[0].parentId, late.id)
  assert.equal(normalize(nodes, appSummary).changed, false)
})

// Migration 42: the Mossad Killed Kennedy theory under Alternate Theories, as
// means, motive, opportunity and evidence, with Angleton's career and the
// HTLINGUAL timeline. Existing nodes are cross-listed, not copied.
const MOSSAD_CROSS_LINKS = [
  'X-2 Counterintelligence Branch (1943 - 1945)', 'Strategic Services Unit (1945 - 1946)', 'Central Intelligence Group (1946 - 1947)',
  'Operation Underworld (1942 - 1945)', 'CIA Assassination Plots Against Castro',
  'Meyer Lansky (1902 - 1983)', 'Benjamin "Bugsy" Siegel (1906 - 1947)', 'Mickey Cohen (1913 - 1976)', 'Weapons Procurement / Rekhesh (1945 - 1948)',
  'Allen Dulles Replaced by John McCone (1961)', 'Bay of Pigs Invasion (1961)', 'Operation Northwoods (1962)', 'Cuban Missile Crisis (1962)',
  'Chicago Outfit', "Kennedy's Algeria Speech (1957)", 'Dimona Nuclear Reactor (1958 - 1964)', 'Law of Return (1950)',
  'Kennedy-Ben-Gurion Dimona Negotiations (1961 - 1963)', 'Dimona Reactor Goes Critical (1963)', "James Angleton's Testimony",
  'Assassination of Lord Moyne (1944)', 'Lavon Affair (1954)', 'NUMEC Affair (1965)', 'USS Liberty Incident (1967)',
]

test('the Mossad Killed Kennedy theory is one tree with a summary on every node, sharing existing nodes', () => {
  const parentsOf = (label) => Object.keys(TOPIC_SUBDIVISIONS).filter((k) => TOPIC_SUBDIVISIONS[k].includes(label))
  const theory = []
  const walk = (label) => {
    theory.push(label)
    if (!MOSSAD_CROSS_LINKS.includes(label)) for (const child of TOPIC_SUBDIVISIONS[label] || []) walk(child)
  }
  walk('Mossad Killed Kennedy')
  assert.deepEqual([...TOPIC_SUBDIVISIONS['Mossad Killed Kennedy']], ['Means|mossad', 'Motive|mossad', 'Opportunity|mossad', 'Evidence for Israeli Involvement'])
  for (const label of theory) {
    assert.ok(appSummary(label), label)
    assert.ok((TOPIC_SUBDIVISIONS[label] || []).length <= 6, label)
    // A cross-listed node keeps its own home and sits once in the theory.
    const inTheory = parentsOf(label).filter((parent) => theory.includes(parent))
    // Angleton's Israeli liaison is both a career step and the theory's opportunity.
    const listings = label === 'Liaison with Israeli Intelligence (1951 - 1974)' ? 2 : 1
    if (label !== 'Mossad Killed Kennedy') assert.equal(inTheory.length, listings, label)
    if (MOSSAD_CROSS_LINKS.includes(label)) assert.ok(parentsOf(label).length >= 2, label)
    else if (listings === 2) assert.equal(parentsOf(label).length, 2, label)
    else assert.equal(parentsOf(label).length, 1, label)
  }
  for (const label of MOSSAD_CROSS_LINKS) assert.ok(theory.includes(label), label)
  assert.deepEqual(parentsOf('X-2 Counterintelligence Branch (1943 - 1945)'), ['OSS (1942 - 1945)', 'Angleton in the OSS (1943 - 1945)'])
  for (const { add, under } of STRUCTURAL_MIGRATIONS_BY_VERSION[42]) assert.ok(TOPIC_SUBDIVISIONS[under.at(-1)].includes(add), add)
})

// The live admin map (2026-12-04): a custom JFK assassination node holding a
// stored, empty Alternate Theories, and an expanded Post-World War II Era.
const alternateTheoriesMap = (alternateChildren = []) => buildMap(['Everything', [['Humanities', [['History', [['Modern Era (1453 - present)', [['Contemporary Period (1945 - present)', [
  ['Post-World War II Era (1945 - 1947)', [['Iron Curtain Speech (1946)', [], { hidden: true }], ['Indian and Pakistani Independence (1947)', [], { hidden: true }]]],
  ['Assassination of President John F. Kennedy (1963)', [['Alternate Theories', alternateChildren, { hidden: true }]], { isCustom: true }],
]]]]]]]]]])

test('a map saved before the Mossad theory stores it under Alternate Theories, and the new agencies in the Post-World War II Era, once', () => {
  const { nodes, changed } = normalize(alternateTheoriesMap(), appSummary)
  assert.equal(changed, true)
  const alternate = nodes.find((n) => n.label === 'Alternate Theories')
  const mossad = nodes.filter((n) => n.label === 'Mossad Killed Kennedy')
  assert.equal(mossad.length, 1)
  assert.equal(mossad[0].parentId, alternate.id)
  assert.equal(mossad[0].hidden, true)
  const postWar = nodes.find((n) => n.label === 'Post-World War II Era (1945 - 1947)')
  for (const label of ['Strategic Services Unit (1945 - 1946)', 'Central Intelligence Group (1946 - 1947)']) {
    assert.deepEqual(nodes.filter((n) => n.label === label).map((n) => n.parentId), [postWar.id], label)
  }
  assert.deepEqual(orphansOf(nodes), [])
  assert.equal(normalize(nodes, appSummary).changed, false)
})

test('a map whose Alternate Theories already holds a Mossad theory gets no second copy', () => {
  for (const existing of [
    ['Mossad Killed Kennedy', [], { hidden: true }],
    ['Mossad Killed Kennedy', [['Means|mossad', [['My Lead', [], { isCustom: true }]]]]],
    ['Mossad Killed Kennedy', [['Israel', [['Means', [], { isCustom: true }]], { isCustom: true }]], { isCustom: true, summary: 'Mine.' }],
  ]) {
    const before = alternateTheoriesMap([existing])
    const { nodes } = normalize(before, appSummary)
    assert.equal(nodes.filter((n) => n.label === 'Mossad Killed Kennedy').length, 1)
    for (const n of before.filter((m) => m.isCustom)) assert.deepEqual(nodes.find((m) => m.id === n.id), n)
    assert.equal(normalize(nodes, appSummary).changed, false)
  }
})

test('a custom node the owner put under Alternate Theories keeps it from gaining the Mossad theory unasked', () => {
  const before = alternateTheoriesMap([['My Own Theory', [], { isCustom: true }]])
  const { nodes } = normalize(before, appSummary)
  assert.equal(nodes.some((n) => n.label === 'Mossad Killed Kennedy'), false)
})

// Migration 43: Food Forestry under Agriculture, from the owner's food
// forestry notes. Agroforestry and soil organic matter are each listed in two
// places in the branch.
const FOOD_FOREST_CROSS_LINKS = { Agroforestry: ['Foothills', 'Valleys'], 'Increase Soil Organic Matter': ['Problems with Sand', 'Problems with Clay'] }

test('the Food Forestry branch is one tree under Agriculture with a summary on every node', () => {
  const parentsOf = (label) => Object.keys(TOPIC_SUBDIVISIONS).filter((k) => TOPIC_SUBDIVISIONS[k].includes(label))
  const labels = new Set()
  const walk = (label) => {
    labels.add(label)
    for (const child of TOPIC_SUBDIVISIONS[label] || []) walk(child)
  }
  walk('Food Forestry')
  assert.deepEqual([...TOPIC_SUBDIVISIONS['Agriculture']], ['Food Forestry'])
  assert.ok(labels.size > 100)
  for (const label of labels) {
    assert.ok(appSummary(label), label)
    assert.ok((TOPIC_SUBDIVISIONS[label] || []).length <= 6, label)
    assert.deepEqual(parentsOf(label), FOOD_FOREST_CROSS_LINKS[label] || [label === 'Food Forestry' ? 'Agriculture' : parentsOf(label)[0]], label)
  }
  for (const { add, under } of STRUCTURAL_MIGRATIONS_BY_VERSION[43]) assert.ok(TOPIC_SUBDIVISIONS[under.at(-1)].includes(add), add)
})

// The live admin map (2026-12-04): Agriculture stored hidden and empty, and the
// owner's own Food Forest node under Personal.
const agricultureMap = (agricultureChildren = []) => buildMap(['Everything', [
  ['Sciences', [['Applied Sciences', [['Agriculture', agricultureChildren, { hidden: true }], ['Engineering', [], { hidden: true }]]]]],
  ['Personal', [['Wealth', [['Businesses', [['Food Forest', [], { isCustom: true, isPersonal: true, hidden: true, summary: 'My link.' }]], { isCustom: true, isPersonal: true }]], { isCustom: true, isPersonal: true }]], { isCustom: true }],
]])

test('a map saved before Food Forestry stores it once under Agriculture and leaves the Personal Food Forest alone', () => {
  const before = agricultureMap()
  const { nodes, changed } = normalize(before, appSummary)
  assert.equal(changed, true)
  const agriculture = nodes.find((n) => n.label === 'Agriculture')
  const forestry = nodes.filter((n) => n.label === 'Food Forestry')
  assert.equal(forestry.length, 1)
  assert.equal(forestry[0].parentId, agriculture.id)
  assert.equal(forestry[0].hidden, true)
  for (const n of before.filter((m) => m.isPersonal)) assert.deepEqual(nodes.find((m) => m.id === n.id), n)
  assert.equal(nodes.filter((n) => n.parentId === before.find((m) => m.label === 'Food Forest').id).length, 0)
  assert.deepEqual(orphansOf(nodes), [])
  assert.equal(normalize(nodes, appSummary).changed, false)
})

test('an Agriculture already holding Food Forestry or the owner\'s own node gets no added copy', () => {
  for (const existing of [
    ['Food Forestry', [], { hidden: true }],
    ['Food Forestry', [['My Plot', [], { isCustom: true }]]],
  ]) {
    const { nodes } = normalize(agricultureMap([existing]), appSummary)
    assert.equal(nodes.filter((n) => n.label === 'Food Forestry').length, 1)
  }
  const { nodes } = normalize(agricultureMap([['My Own Farm Notes', [], { isCustom: true }]]), appSummary)
  assert.equal(nodes.some((n) => n.label === 'Food Forestry'), false)
})

// Migration 44: the Music Theory branch gains what The Science of Music teaches.
test('migration 44 adds the new Music Theory nodes under stored parents, and every one has a summary', () => {
  for (const { add, under } of STRUCTURAL_MIGRATIONS_BY_VERSION[44]) {
    assert.ok(TOPIC_SUBDIVISIONS[under.at(-1)].includes(add), add)
    assert.ok(appSummary(add), add)
  }
  assert.ok(appSummary('Swing/Shuffle'))
  assert.ok(TOPIC_SUBDIVISIONS['Scale 9th Chords'].includes('Dominant 9th (Scale)'))
  for (const { label, to } of SUMMARY_MIGRATIONS_BY_VERSION[44]) assert.equal(appSummary(label), to, label)

  const before = buildMap(['Everything', [['Humanities', [['Arts', [['Music', [['Music Theory', [builtIn('Musical Alphabet'), builtIn('Rhythm')]]]]]]]]]])
  const { nodes, changed } = normalize(before, appSummary)
  assert.equal(changed, true)
  const theory = nodes.find((n) => n.label === 'Music Theory')
  assert.ok(nodes.some((n) => n.label === 'Notation' && n.parentId === theory.id))
  assert.equal(normalize(nodes, appSummary).changed, false)
})
