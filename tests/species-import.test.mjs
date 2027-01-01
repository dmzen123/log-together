import test from 'node:test'
import assert from 'node:assert/strict'
import { parseSpeciesRows, validateXlsxFileSize, validateXlsxArchive, requiresUnknownSpeciesConfirmation } from '../src/services/speciesImport.ts'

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
  assert.throws(() => validateXlsxFileSize(20 * 1024 * 1024 + 1), /超過 20 MB/)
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


function makeStoredZip(entryName = 'workbook.xml', payloadText = 'ok', declaredUncompressedSize) {
  const encoder = new TextEncoder()
  const name = encoder.encode(entryName)
  const payload = encoder.encode(payloadText)
  const expandedSize = declaredUncompressedSize ?? payload.length
  const local = new Uint8Array(30 + name.length + payload.length)
  const localView = new DataView(local.buffer)
  localView.setUint32(0, 0x04034B50, true)
  localView.setUint16(4, 20, true)
  localView.setUint16(8, 0, true)
  localView.setUint32(14, 0, true)
  localView.setUint32(18, payload.length, true)
  localView.setUint32(22, expandedSize, true)
  localView.setUint16(26, name.length, true)
  localView.setUint16(28, 0, true)
  local.set(name, 30)
  local.set(payload, 30 + name.length)

  const central = new Uint8Array(46 + name.length)
  const centralView = new DataView(central.buffer)
  centralView.setUint32(0, 0x02014B50, true)
  centralView.setUint16(4, 20, true)
  centralView.setUint16(6, 20, true)
  centralView.setUint16(8, 0, true)
  centralView.setUint16(10, 0, true)
  centralView.setUint32(16, 0, true)
  centralView.setUint32(20, payload.length, true)
  centralView.setUint32(24, expandedSize, true)
  centralView.setUint16(28, name.length, true)
  centralView.setUint16(30, 0, true)
  centralView.setUint16(32, 0, true)
  centralView.setUint16(34, 0, true)
  centralView.setUint32(42, 0, true)
  central.set(name, 46)

  const end = new Uint8Array(22)
  const endView = new DataView(end.buffer)
  endView.setUint32(0, 0x06054B50, true)
  endView.setUint16(8, 1, true)
  endView.setUint16(10, 1, true)
  endView.setUint32(12, central.length, true)
  endView.setUint32(16, local.length, true)

  const archive = new Uint8Array(local.length + central.length + end.length)
  archive.set(local, 0)
  archive.set(central, local.length)
  archive.set(end, local.length + central.length)
  return archive.buffer
}

test('accepts a structurally valid small stored ZIP archive', async () => {
  await assert.doesNotReject(() => validateXlsxArchive(makeStoredZip()))
})

test('rejects corrupt local ZIP headers and unsafe archive paths', async () => {
  const corrupt = new Uint8Array(makeStoredZip())
  corrupt[0] = 0
  await assert.rejects(() => validateXlsxArchive(corrupt.buffer), /工作表資料損毀/)
  await assert.rejects(() => validateXlsxArchive(makeStoredZip('../outside.xml')), /不安全的檔案路徑/)
  await assert.rejects(() => validateXlsxArchive(makeStoredZip('folder\\outside.xml')), /不安全的檔案路徑/)
})

test('rejects ZIP entries with excessive declared expanded size', async () => {
  await assert.rejects(
    () => validateXlsxArchive(makeStoredZip('huge.xml', '', 20 * 1024 * 1024 + 1)),
    /單一過大的檔案項目/,
  )
})

test('empty catalog permits manual species entry without confirmation', () => {
  assert.equal(requiresUnknownSpeciesConfirmation(0, false, false), false)
  assert.equal(requiresUnknownSpeciesConfirmation(0, false, true), false)
})

test('loaded catalog still requires confirmation for an unknown unrecorded species', () => {
  assert.equal(requiresUnknownSpeciesConfirmation(12000, false, false), true)
  assert.equal(requiresUnknownSpeciesConfirmation(12000, true, false), false)
  assert.equal(requiresUnknownSpeciesConfirmation(12000, false, true), false)
})
