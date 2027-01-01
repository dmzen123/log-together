import test from 'node:test'
import assert from 'node:assert/strict'
import { createXlsxBytes, createZipBytes } from '../src/services/xlsx.ts'

test('case workbook keeps the approved ten survey columns in order', () => {
  const headers = ['物種名稱', '數量', '分區', '紀錄日期', '座標', '棲地', '行為', '高度', '方向', '案件名稱']
  const bytes = createXlsxBytes([{ name: '調查紀錄', rows: [headers, ['白頭翁', 2, 'A區', '2027-01-01', '24.1, 121.2', '樹林', '停棲', '', '', '1160101 大雪山']] }])
  assert.equal(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true), 0x04034B50)
  const archiveText = new TextDecoder().decode(bytes)
  let previousIndex = -1
  for (const header of headers) {
    const index = archiveText.indexOf(header)
    assert.ok(index > previousIndex, `Expected ${header} to follow the preceding column header`)
    previousIndex = index
  }
  assert.ok(archiveText.includes('1160101 大雪山'))
})

test('ZIP builder stores nested photo paths and binary photo bytes', () => {
  const photo = new Uint8Array([0xFF, 0xD8, 0xFF, 0xD9])
  const bytes = createZipBytes([
    { path: '案件資訊.json', data: new TextEncoder().encode('{"caseName":"大雪山"}') },
    { path: '照片/record-1/photo-1.jpg', data: photo },
  ])
  assert.equal(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true), 0x04034B50)
  const archiveText = new TextDecoder().decode(bytes)
  assert.ok(archiveText.includes('案件資訊.json'))
  assert.ok(archiveText.includes('照片/record-1/photo-1.jpg'))
  assert.ok(bytes.some((value, index) => value === 0xFF && bytes[index + 1] === 0xD8 && bytes[index + 2] === 0xFF && bytes[index + 3] === 0xD9))
})
