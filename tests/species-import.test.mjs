import test from 'node:test'
import assert from 'node:assert/strict'
import { parseSpeciesRows, validateXlsxFileSize } from '../src/services/speciesImport.ts'

test('parses Chinese taxonomy headings and trims imported values', () => {
  const rows = parseSpeciesRows([
    ['中文名', '學名', '界', '門', '綱', '目', '科', '屬', '種'],
    [' 白頭翁 ', 'Pycnonotus sinensis', '動物界', '脊索動物門', '鳥綱', '雀形目', '鵯科', '白頭翁屬', '白頭翁'],
  ])
  assert.deepEqual(rows[0], {
    commonName: '白頭翁', scientificName: 'Pycnonotus sinensis', kingdom: '動物界',
    phylum: '脊索動物門', className: '鳥綱', orderName: '雀形目', family: '鵯科',
    genus: '白頭翁屬', speciesName: '白頭翁',
  })
})

test('accepts English headings and ignores blank rows', () => {
  const rows = parseSpeciesRows([
    ['Common Name', 'Scientific Name', 'Class', 'Order', 'Family'],
    ['Taiwan Barbet', 'Psilopogon nuchalis', '鳥綱', '鴷形目', '五色鳥科'],
    ['', '', '', '', ''],
  ])
  assert.equal(rows.length, 1)
  assert.equal(rows[0].commonName, 'Taiwan Barbet')
  assert.equal(rows[0].scientificName, 'Psilopogon nuchalis')
})

test('requires a Chinese-name column and at least one named species', () => {
  assert.throws(() => parseSpeciesRows([['學名'], ['Testus species']]), /找不到「中文名」欄位/)
  assert.throws(() => parseSpeciesRows([['中文名'], ['   ']]), /沒有找到有效物種資料/)
})

test('rejects duplicate common names in one workbook', () => {
  assert.throws(() => parseSpeciesRows([['中文名'], ['白頭翁'], ['白頭翁']]), /第 3 列.*重複/)
})


test('rejects XLSX files outside the allowed size range before reading bytes', () => {
  assert.throws(() => validateXlsxFileSize(0), /大小不正確/)
  assert.throws(() => validateXlsxFileSize(10 * 1024 * 1024 + 1), /超過 10 MB/)
  assert.doesNotThrow(() => validateXlsxFileSize(1024))
})

test('rejects duplicate common names regardless of letter case', () => {
  assert.throws(() => parseSpeciesRows([['Common Name'], ['Taiwan Barbet'], ['taiwan barbet']]), /重複/)
})

test('ignores rows with blank common names even if taxonomy cells contain text', () => {
  const rows = parseSpeciesRows([
    ['中文名', '學名'],
    ['', 'Unknownus species'],
    ['白頭翁', 'Pycnonotus sinensis'],
  ])
  assert.equal(rows.length, 1)
  assert.equal(rows[0].commonName, '白頭翁')
})
