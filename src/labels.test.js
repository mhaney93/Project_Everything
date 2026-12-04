import { test } from 'node:test'
import assert from 'node:assert/strict'
import { splitLinks, stripLabelSuffix } from './labels.js'

test('stripLabelSuffix hides the |context suffix', () => {
  assert.equal(stripLabelSuffix('Flavor|food'), 'Flavor')
  assert.equal(stripLabelSuffix('Key Brain Regions|PFC'), 'Key Brain Regions')
})

test('stripLabelSuffix keeps verse and plain labels intact', () => {
  assert.equal(stripLabelSuffix('Gen 1:3'), 'Gen 1:3')
  assert.equal(stripLabelSuffix('Pharmacology'), 'Pharmacology')
})

test('splitLinks finds full URLs, www. addresses and bare domains', () => {
  assert.deepEqual(splitLinks('See body-atlas-hd.vercel.app.'), ['See ', { text: 'body-atlas-hd.vercel.app', href: 'https://body-atlas-hd.vercel.app' }, '.'])
  assert.deepEqual(splitLinks('(https://example.com/a?b=1), www.x.org'), ['(', { text: 'https://example.com/a?b=1', href: 'https://example.com/a?b=1' }, '), ', { text: 'www.x.org', href: 'https://www.x.org' }])
  assert.deepEqual(splitLinks('Node.js and ASP.NET, mail a@b.com'), ['Node.js and ASP.NET, mail a@b.com'])
})
