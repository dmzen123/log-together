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

async function readZipEntries(buffer: ArrayBuffer): Promise<Map<string, Uint8Array>> {
  const bytes = new Uint8Array(buffer)
  const view = new DataView(buffer)
  let endOffset = -1
  for (let offset = Math.max(0, bytes.length - 65_557); offset <= bytes.length - 22; offset += 1) {
    if (view.getUint32(offset, true) === 0x06054B50) endOffset = offset
  }
  if (endOffset < 0) throw new Error('不是有效的 .xlsx 檔案')
  const entryCount = view.getUint16(endOffset + 10, true)
  const directoryOffset = view.getUint32(endOffset + 16, true)
  const entries = new Map<string, Uint8Array>()
  const decoder = new TextDecoder()
  let cursor = directoryOffset
  for (let index = 0; index < entryCount; index += 1) {
    if (view.getUint32(cursor, true) !== 0x02014B50) throw new Error('Excel 壓縮檔目錄損毀')
    const method = view.getUint16(cursor + 10, true)
    const compressedSize = view.getUint32(cursor + 20, true)
    const nameLength = view.getUint16(cursor + 28, true)
    const extraLength = view.getUint16(cursor + 30, true)
    const commentLength = view.getUint16(cursor + 32, true)
    const localOffset = view.getUint32(cursor + 42, true)
    const name = decoder.decode(bytes.slice(cursor + 46, cursor + 46 + nameLength))
    cursor += 46 + nameLength + extraLength + commentLength
    if (name.endsWith('/')) continue
    if (view.getUint32(localOffset, true) !== 0x04034B50) throw new Error('Excel 工作表資料損毀')
    const localNameLength = view.getUint16(localOffset + 26, true)
    const localExtraLength = view.getUint16(localOffset + 28, true)
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength
    const compressed = bytes.slice(dataOffset, dataOffset + compressedSize)
    let content: Uint8Array
    if (method === 0) content = compressed
    else if (method === 8) {
      if (typeof DecompressionStream === 'undefined') throw new Error('此裝置瀏覽器不支援 Excel 解壓縮，請改用較新的 Chrome 或 Edge')
      const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
      content = new Uint8Array(await new Response(stream).arrayBuffer())
    } else throw new Error('Excel 使用了目前不支援的壓縮格式')
    entries.set(normalizeZipPath(name), content)
  }
  return entries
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
