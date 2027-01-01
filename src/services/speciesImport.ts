export type SpeciesImportRow = {
  commonName: string
  scientificName: string
  kingdom: string
  phylum: string
  className: string
  orderName: string
  family: string
  genus: string
  speciesName: string
}

const HEADER_ALIASES: Record<keyof SpeciesImportRow, string[]> = {
  commonName: ['中文名', '中文名稱', '物種中文名', '物種名稱', '俗名', 'common name', 'commonname'],
  scientificName: ['學名', 'scientificname', 'scientific name'],
  kingdom: ['界', 'kingdom'],
  phylum: ['門', 'phylum'],
  className: ['綱', '分類', '類群', 'class'],
  orderName: ['目', 'order'],
  family: ['科', 'family'],
  genus: ['屬', 'genus'],
  speciesName: ['種', '種小名', 'species'],
}

function normalizeHeader(value: string): string {
  return value.trim().toLocaleLowerCase().replaceAll(' ', '').replaceAll('_', '').replaceAll('（', '').replaceAll('）', '').replaceAll('(', '').replaceAll(')', '').replaceAll('：', '').replaceAll(':', '').replaceAll('／', '').replaceAll('/', '').replaceAll('-', '')
}

/** Convert worksheet rows into validated species records using Chinese or English column headings. */
export function parseSpeciesRows(rows: string[][]): SpeciesImportRow[] {
  if (!rows.length) throw new Error('Excel 工作表沒有資料')
  const headers = rows[0].map(normalizeHeader)
  const indexes = {} as Record<keyof SpeciesImportRow, number>
  for (const field of Object.keys(HEADER_ALIASES) as (keyof SpeciesImportRow)[]) {
    const aliases = HEADER_ALIASES[field].map(normalizeHeader)
    indexes[field] = headers.findIndex(header => aliases.includes(header))
  }
  if (indexes.commonName < 0) throw new Error('找不到「中文名」欄位；請使用範例格式或確認第一列是欄位名稱')

  const output: SpeciesImportRow[] = []
  const seen = new Set<string>()
  for (let rowIndex = 1; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex]
    const commonName = String(row[indexes.commonName] ?? '').trim()
    if (!commonName) continue
    const key = commonName.toLocaleLowerCase()
    if (seen.has(key)) throw new Error('Excel 第 ' + (rowIndex + 1) + ' 列的中文名「' + commonName + '」重複，請先修正檔案')
    seen.add(key)
    const value = (field: keyof SpeciesImportRow) => indexes[field] < 0 ? '' : String(row[indexes[field]] ?? '').trim()
    output.push({
      commonName,
      scientificName: value('scientificName'),
      kingdom: value('kingdom'),
      phylum: value('phylum'),
      className: value('className'),
      orderName: value('orderName'),
      family: value('family'),
      genus: value('genus'),
      speciesName: value('speciesName'),
    })
  }
  if (!output.length) throw new Error('沒有找到有效物種資料；每筆資料都必須填寫中文名')
  return output
}

/** Unknown names need an explicit confirmation only after a real catalog is loaded.
 * An empty catalog is an expected pre-import state; it must not block manual entry.
 */
export function requiresUnknownSpeciesConfirmation(catalogEntryCount: number, catalogMatch: boolean, previouslyRecorded: boolean): boolean {
  return catalogEntryCount > 0 && !catalogMatch && !previouslyRecorded
}

function parseXml(source: string, label: string): XMLDocument {
  const document = new DOMParser().parseFromString(source, 'application/xml')
  if (document.getElementsByTagName('parsererror').length) throw new Error('Excel 檔案的 ' + label + ' 格式無法讀取')
  return document
}

function normalizeZipPath(path: string): string {
  const parts: string[] = []
  const cleanPath = path.startsWith('/') ? path.slice(1) : path
  for (const part of cleanPath.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  return parts.join('/')
}

const MAX_XLSX_FILE_BYTES = 20 * 1024 * 1024
const MAX_ZIP_ENTRIES = 2000
const MAX_TOTAL_UNCOMPRESSED_BYTES = 50 * 1024 * 1024
const MAX_ENTRY_UNCOMPRESSED_BYTES = 20 * 1024 * 1024
const MAX_COMPRESSION_RATIO = 200

export function validateXlsxFileSize(size: number): void {
  if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_XLSX_FILE_BYTES) {
    throw new Error('Excel 檔案大小不正確或超過 20 MB 限制')
  }
}

function requireZipRange(offset: number, length: number, total: number, label: string): void {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset > total || length > total - offset) {
    throw new Error('Excel 壓縮檔' + label + '超出檔案範圍或已損毀')
  }
}

async function inflateRawLimited(compressed: Uint8Array, maximum: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') throw new Error('此裝置瀏覽器不支援 Excel 解壓縮，請改用較新的 Chrome 或 Edge')
  const compressedBuffer = new ArrayBuffer(compressed.byteLength)
  new Uint8Array(compressedBuffer).set(compressed)
  const stream = new Blob([compressedBuffer]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maximum) {
        await reader.cancel()
        throw new Error('Excel 解壓縮後的單一檔案過大，已停止匯入')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const output = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.byteLength }
  return output
}

async function readZipEntries(buffer: ArrayBuffer): Promise<Map<string, Uint8Array>> {
  const bytes = new Uint8Array(buffer)
  const view = new DataView(buffer)
  if (bytes.length < 22 || bytes.length > MAX_XLSX_FILE_BYTES) throw new Error('Excel 檔案大小不正確或超過 20 MB 限制')
  let endOffset = -1
  const searchStart = Math.max(0, bytes.length - 65_557)
  for (let offset = bytes.length - 22; offset >= searchStart; offset -= 1) {
    if (view.getUint32(offset, true) === 0x06054B50) {
      const commentLength = view.getUint16(offset + 20, true)
      if (offset + 22 + commentLength === bytes.length) { endOffset = offset; break }
    }
  }
  if (endOffset < 0) throw new Error('不是有效的 .xlsx 檔案或壓縮檔結尾損毀')
  const diskNo = view.getUint16(endOffset + 4, true)
  const directoryDisk = view.getUint16(endOffset + 6, true)
  const entriesOnDisk = view.getUint16(endOffset + 8, true)
  const entryCount = view.getUint16(endOffset + 10, true)
  const directorySize = view.getUint32(endOffset + 12, true)
  const directoryOffset = view.getUint32(endOffset + 16, true)
  if (diskNo !== 0 || directoryDisk !== 0 || entriesOnDisk !== entryCount) throw new Error('不支援分卷或多磁碟 Excel 壓縮檔')
  if (entryCount === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) throw new Error('不支援 ZIP64 格式，請另存為一般 .xlsx 檔案')
  if (entryCount < 1 || entryCount > MAX_ZIP_ENTRIES) throw new Error('Excel 壓縮檔內的項目數量不合理')
  requireZipRange(directoryOffset, directorySize, endOffset, '中央目錄')
  const entries = new Map<string, Uint8Array>()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let cursor = directoryOffset
  let totalExpanded = 0
  for (let index = 0; index < entryCount; index += 1) {
    requireZipRange(cursor, 46, directoryOffset + directorySize, '中央目錄項目')
    if (view.getUint32(cursor, true) !== 0x02014B50) throw new Error('Excel 壓縮檔目錄損毀')
    const flags = view.getUint16(cursor + 8, true)
    const method = view.getUint16(cursor + 10, true)
    const compressedSize = view.getUint32(cursor + 20, true)
    const uncompressedSize = view.getUint32(cursor + 24, true)
    const nameLength = view.getUint16(cursor + 28, true)
    const extraLength = view.getUint16(cursor + 30, true)
    const commentLength = view.getUint16(cursor + 32, true)
    const startDisk = view.getUint16(cursor + 34, true)
    const localOffset = view.getUint32(cursor + 42, true)
    const fullLength = 46 + nameLength + extraLength + commentLength
    requireZipRange(cursor, fullLength, directoryOffset + directorySize, '中央目錄項目')
    if (flags & 0x0001) throw new Error('不支援加密的 Excel 檔案')
    if (startDisk !== 0 || compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) throw new Error('不支援 ZIP64 或分卷 Excel 檔案')
    if (method !== 0 && method !== 8) throw new Error('Excel 使用了目前不支援的壓縮格式')
    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength))
    cursor += fullLength
    if (name.endsWith('/')) continue
    if (name.startsWith('/') || name.includes('\\') || name.split('/').some(part => part === '..')) throw new Error('Excel 壓縮檔包含不安全的檔案路徑')
    const safePath = normalizeZipPath(name)
    if (!safePath || safePath.startsWith('../')) throw new Error('Excel 壓縮檔包含不安全的檔案路徑')
    if (entries.has(safePath)) throw new Error('Excel 壓縮檔包含重複檔案項目')
    if (uncompressedSize > MAX_ENTRY_UNCOMPRESSED_BYTES) throw new Error('Excel 內含單一過大的檔案項目')
    if (compressedSize === 0 && uncompressedSize > 0) throw new Error('Excel 壓縮檔項目大小資訊不正確')
    if (compressedSize > 0 && uncompressedSize / compressedSize > MAX_COMPRESSION_RATIO) throw new Error('Excel 檔案壓縮比例異常，為安全起見已停止匯入')
    totalExpanded += uncompressedSize
    if (totalExpanded > MAX_TOTAL_UNCOMPRESSED_BYTES) throw new Error('Excel 解壓縮後總容量超過 50 MB 限制')
    requireZipRange(localOffset, 30, directoryOffset, '工作表標頭')
    if (view.getUint32(localOffset, true) !== 0x04034B50) throw new Error('Excel 工作表資料損毀')
    const localFlags = view.getUint16(localOffset + 6, true)
    const localMethod = view.getUint16(localOffset + 8, true)
    const localNameLength = view.getUint16(localOffset + 26, true)
    const localExtraLength = view.getUint16(localOffset + 28, true)
    if (localFlags !== flags || localMethod !== method) throw new Error('Excel 壓縮檔標頭不一致')
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength
    requireZipRange(dataOffset, compressedSize, directoryOffset, '壓縮資料')
    const localName = decoder.decode(bytes.subarray(localOffset + 30, localOffset + 30 + localNameLength))
    if (localName !== name) throw new Error('Excel 壓縮檔項目名稱不一致')
    const compressed = bytes.slice(dataOffset, dataOffset + compressedSize)
    let result: Uint8Array
    try {
      result = method === 0 ? compressed : await inflateRawLimited(compressed, Math.min(MAX_ENTRY_UNCOMPRESSED_BYTES, uncompressedSize))
    } catch (error) {
      if (error instanceof Error && error.message.includes('超過')) throw error
      throw new Error('Excel 壓縮檔內容無法解壓縮，檔案可能已損毀')
    }
    if (result.byteLength !== uncompressedSize) throw new Error('Excel 壓縮檔解壓縮大小與索引不符')
    entries.set(safePath, result)
  }
  if (cursor !== directoryOffset + directorySize) throw new Error('Excel 壓縮檔中央目錄長度不正確')
  return entries
}
/** Validate ZIP structure and expansion limits without interpreting workbook XML. */
export async function validateXlsxArchive(buffer: ArrayBuffer): Promise<void> {
  await readZipEntries(buffer)
}

function xmlText(element: Element): string {
  return Array.from(element.getElementsByTagNameNS('*', 't')).map(node => node.textContent ?? '').join('')
}
function columnIndex(reference: string): number {
  const letters = reference.match(/^[A-Z]+/i)?.[0]?.toUpperCase() ?? ''
  let result = 0
  for (const letter of letters) result = result * 26 + letter.charCodeAt(0) - 64
  return Math.max(0, result - 1)
}

/** Read the first worksheet of a standard .xlsx workbook without uploading the file anywhere. */
export async function readFirstXlsxSheet(file: File): Promise<string[][]> {
  if (!file.name.toLocaleLowerCase().endsWith('.xlsx')) throw new Error('請選擇 .xlsx 格式的 Excel 檔案')
  validateXlsxFileSize(file.size)
  const entries = await readZipEntries(await file.arrayBuffer())
  const decoder = new TextDecoder()
  const workbookBytes = entries.get('xl/workbook.xml')
  const relationBytes = entries.get('xl/_rels/workbook.xml.rels')
  if (!workbookBytes || !relationBytes) throw new Error('Excel 缺少活頁簿索引資料')
  const workbook = parseXml(decoder.decode(workbookBytes), '活頁簿')
  const relations = parseXml(decoder.decode(relationBytes), '工作表索引')
  const firstSheet = workbook.getElementsByTagNameNS('*', 'sheet')[0]
  if (!firstSheet) throw new Error('Excel 活頁簿沒有工作表')
  const relationshipId = firstSheet.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') ?? firstSheet.getAttribute('r:id')
  const relationship = Array.from(relations.getElementsByTagNameNS('*', 'Relationship')).find(item => item.getAttribute('Id') === relationshipId)
  const target = relationship?.getAttribute('Target')
  if (!target) throw new Error('找不到 Excel 第一個工作表')
  const sheetPath = normalizeZipPath(target.startsWith('/') ? target : 'xl/' + target)
  const sheetBytes = entries.get(sheetPath)
  if (!sheetBytes) throw new Error('Excel 第一個工作表內容不存在')
  const sharedBytes = entries.get('xl/sharedStrings.xml')
  const sharedStrings = sharedBytes
    ? Array.from(parseXml(decoder.decode(sharedBytes), '共用字串').getElementsByTagNameNS('*', 'si')).map(xmlText)
    : []
  const sheet = parseXml(decoder.decode(sheetBytes), '工作表')
  return Array.from(sheet.getElementsByTagNameNS('*', 'row')).map(rowNode => {
    const values: string[] = []
    for (const cell of Array.from(rowNode.children).filter(child => child.localName === 'c')) {
      const index = columnIndex(cell.getAttribute('r') ?? '')
      const type = cell.getAttribute('t')
      let value = ''
      if (type === 'inlineStr') value = xmlText(cell)
      else {
        const raw = cell.getElementsByTagNameNS('*', 'v')[0]?.textContent ?? ''
        value = type === 's' ? sharedStrings[Number(raw)] ?? '' : raw
      }
      values[index] = value
    }
    return values.map(value => value ?? '')
  })
}
