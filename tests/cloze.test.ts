import test from 'node:test'
import assert from 'node:assert/strict'
import { clozeParts } from '../src/renderer/src/main-app/cloze'

test('挖空优先用原句，所有匹配都移除，保留空位两侧标点和空格', () => {
  assert.deepEqual(clozeParts('test', ['**Test** the __tests__, then test again.', 'Other test.']),
    ['', ' the ', ', then ', ' again.'])
  assert.deepEqual(clozeParts('look for', [null, 'They look for clues.']), ['They ', ' clues.'])
  assert.deepEqual(clozeParts('work', ['We worked hard, and kept working.']), ['We ', ' hard, and kept ', '.'])
})

test('挖空不截断其他单词，特殊字符按原文匹配，找不到时不暴露原句', () => {
  assert.equal(clozeParts('art', ['A partial word.']), null)
  assert.equal(clozeParts('', ['Empty word.']), null)
  assert.equal(clozeParts('art', ['Long '.repeat(80) + 'art']), null)
  assert.deepEqual(clozeParts('U.S', ['US spelling.', 'A U.S. citizen.']), ['A ', '. citizen.'])
  assert.deepEqual(clozeParts('a', ['A']), ['', ''])
})
