import { useEffect, useMemo, useRef, useState } from 'react'
import { Capacitor, registerPlugin } from '@capacitor/core'
import { LocalNotifications } from '@capacitor/local-notifications'
import type { BackgroundGeolocationPlugin } from '@capacitor-community/background-geolocation'
import './App.css'
import { appendGpsTrackPoints, createEmptyAppData, createId, deleteGpsTrackPointsForTrack, resetGpsPointAppendFailure, loadAllGpsTrackPoints, loadAppData, loadGpsTrackLastPoint, loadGpsTrackPointCounts, loadGpsTrackPointsAfter, loadGpsTrackPointsAfterTime, recoverInterruptedGpsMerges, isGpsMergePending, saveAppData, waitForGpsStorageIdle, listSyncQueue, settleRevokedSyncQueueItems, listSyncConflicts, retryFailedSyncQueue, resolveSyncConflict, recoverInterruptedSyncQueue, type SyncQueueItem, type SyncConflictItem, type AppData, type Project, type SpeciesCatalogEntry, type SurveyRecord, type Zone, type GpsTrack, type GpsTrackPoint, type ObservationPhoto } from './services/storage'
import { createXlsxBytes, downloadXlsx, downloadZip, type XlsxCell } from './services/xlsx'
import { parseSpeciesRows, readFirstXlsxSheet, requiresUnknownSpeciesConfirmation } from './services/speciesImport'
import { hasUniqueIds } from './services/backupValidation'
import type { AccountProfile } from './services/auth'
import { createSupabaseSyncTransport, downloadSupabaseWorkspace, downloadSupabaseProject, downloadSupabaseTrack, verifyProjectCloudBackup, verifyGpsTrackCloudBackup, uploadSpeciesCatalogEntries, uploadSpeciesCatalogEntriesWithSummary, fetchProjectAttendanceGaps, fetchAllAttendanceEvents, fetchActivitySequenceAudit, deleteCloudAttendanceEvents, verifyAttendanceEventsCloudBackup, type AdminActivitySequenceItem, type AdminAttendanceEvent, verifyProjectHasNoCloudObservations, verifyZoneHasNoCloudObservations } from './services/supabaseSync'
import { runManualSync } from './services/sync'
import { mergeByIdPreservingLocal } from './services/merge'
import { mergeDownloadedCaseData, mergeDownloadedProject, revokeDownloadedProjectAccess, shouldAppendDownloadedProject } from './services/projectMerge'
import { countProjectLocalData, markProjectDataPresent, removeProjectSurveyDataLocally, requiresCloudZoneDeletionVerification } from './services/projectLocalData'
import { markGpsTrackDownloadPending } from './services/gpsTrackLocalData'
import { purgeExpiredDeletedRecords } from './services/deletedRecordRetention'
import CaseMemberManagement from './components/CaseMemberManagement'
import { listAdminGpsTracks, loadAdminGpsTrackPoints, listAdminProjects, loadAdminProjectExport, type AdminGpsTrack } from './services/adminGpsExport'
import { nextActivitySequence } from './services/activitySequence'

const BackgroundGeolocation = registerPlugin<BackgroundGeolocationPlugin>('BackgroundGeolocation')

type Page = 'home' | 'projects' | 'zones' | 'records' | 'history' | 'checkins' | 'tracks' | 'sync' | 'admin'
type GpsProjectedBounds = { minX: number; maxX: number; minY: number; maxY: number }
const projectGpsPointAtZoomZero = (point: GpsTrackPoint) => {
  const latitude = Math.max(-85.05112878, Math.min(85.05112878, point.latitude))
  const sin = Math.sin(latitude * Math.PI / 180)
  return {
    x: (point.longitude + 180) / 360 * 256,
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * 256,
  }
}
const extendGpsBounds = (bounds: GpsProjectedBounds | undefined, point: GpsTrackPoint): GpsProjectedBounds => {
  const projected = projectGpsPointAtZoomZero(point)
  return bounds ? {
    minX: Math.min(bounds.minX, projected.x),
    maxX: Math.max(bounds.maxX, projected.x),
    minY: Math.min(bounds.minY, projected.y),
    maxY: Math.max(bounds.maxY, projected.y),
  } : { minX: projected.x, maxX: projected.x, minY: projected.y, maxY: projected.y }
}
const nav: { id: Page; label: string; icon: string; admin?: boolean }[] = [
  { id: 'home', label: '首頁', icon: '⌂' }, { id: 'projects', label: '我的案件', icon: '▤' },
  { id: 'history', label: '物種歷史', icon: '⌕' }, { id: 'checkins', label: '打卡紀錄', icon: '◷' }, { id: 'tracks', label: 'GPS 軌跡', icon: '⌁' },
  { id: 'sync', label: '資料同步', icon: '⇄' }, { id: 'admin', label: '管理功能', icon: '⚙', admin: true },
]
const todayISO = () => { const d = new Date(); const y = d.getFullYear(); const m = String(d.getMonth() + 1).padStart(2, '0'); const day = String(d.getDate()).padStart(2, '0'); return `${y}-${m}-${day}` }
const nowTime = () => new Date().toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false })
const releasedAttendanceStorageKey = 'log-together-released-attendance-ids'
const getReleasedAttendanceIds = (): string[] => { try { const value = JSON.parse(localStorage.getItem(releasedAttendanceStorageKey) ?? '[]'); return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [] } catch { return [] } }
const saveReleasedAttendanceIds = (ids: string[]) => { try { localStorage.setItem(releasedAttendanceStorageKey, JSON.stringify([...new Set(ids)])) } catch { throw new Error('無法保存本機打卡釋放標記，資料未刪除') } }
const localDateKey = (value: string) => {
  const date = new Date(value)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
const parseProjectDateRange = (name: string): { startDate: string; endDate: string } | null => {
  const toISO = (year: number, month: number, day: number) => {
    const date = new Date(year, month - 1, day)
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null
    return String(year) + '-' + String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0')
  }
  const range = name.match(/(?:^|\D)(\d{3})(\d{2})(\d{2})\s*[-~～至]\s*(?:(\d{3}))?(\d{2})(\d{2})/)
  if (range) {
    const startYear = Number(range[1]) + 1911
    const endYear = Number(range[4] ?? range[1]) + 1911
    const startDate = toISO(startYear, Number(range[2]), Number(range[3]))
    const endDate = toISO(endYear, Number(range[5]), Number(range[6]))
    if (startDate && endDate && endDate >= startDate) return { startDate, endDate }
  }
  const rocDate = name.match(/(?:^|\D)(\d{3})(\d{2})(\d{2})(?!\d)/)
  if (rocDate) {
    const date = toISO(Number(rocDate[1]) + 1911, Number(rocDate[2]), Number(rocDate[3]))
    if (date) return { startDate: date, endDate: date }
  }
  const westernDate = name.match(/(?:^|\D)(20\d{2})[-/](\d{1,2})[-/](\d{1,2})/)
  if (westernDate) {
    const date = toISO(Number(westernDate[1]), Number(westernDate[2]), Number(westernDate[3]))
    if (date) return { startDate: date, endDate: date }
  }
  return null
}
const projectSortDate = (project: Project) =>
  parseProjectDateRange(project.name)?.startDate ?? project.startDate ?? project.createdAt.slice(0, 10)
const distanceMeters = (a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }) => {
  const radians = (value: number) => value * Math.PI / 180
  const dLat = radians(b.latitude - a.latitude)
  const dLon = radians(b.longitude - a.longitude)
  const lat1 = radians(a.latitude), lat2 = radians(b.latitude)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2
  return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h))
}
const xmlEscape = (value: string) => value.replace(/[&<>"']/g, char => {
  switch (char) {
    case '&': return '&amp;'
    case '<': return '&lt;'
    case '>': return '&gt;'
    case '"': return '&quot;'
    case "'": return '&apos;'
    default: return char
  }
})

function App({ profile, offline = false, onLogout, onOpenAccounts, onOpenProfile }: { profile?: AccountProfile; offline?: boolean; onLogout?: () => void; onOpenAccounts?: () => void; onOpenProfile?: () => void } = {}) {
  const [data, setData] = useState<AppData>(() => createEmptyAppData())
  const themeStorageKey = `log-together-theme:${profile?.userId ?? 'local'}`
  const [themeMode, setThemeMode] = useState<'auto' | 'day' | 'night'>(() => {
    try {
      const saved = window.localStorage.getItem(`log-together-theme:${profile?.userId ?? 'local'}`)
      return saved === 'day' || saved === 'night' ? saved : 'auto'
    } catch { return 'auto' }
  })
  const [themeClock, setThemeClock] = useState(() => new Date())
  const isNightTheme = themeMode === 'night' || (themeMode === 'auto' && (themeClock.getHours() >= 18 || themeClock.getHours() < 6))
  useEffect(() => {
    try { window.localStorage.setItem(themeStorageKey, themeMode) } catch { /* theme preference is optional */ }
  }, [themeStorageKey, themeMode])
  useEffect(() => {
    const timer = window.setInterval(() => setThemeClock(new Date()), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  const cycleThemeMode = () => setThemeMode(current => current === 'auto' ? 'day' : current === 'day' ? 'night' : 'auto')
  const gpsRecordingTrackIdRef = useRef<string | null>(null)
  const recordGpsRequestRef = useRef(0)
  const gpsStartPendingRef = useRef(false)
  const [gpsPointRevision, setGpsPointRevision] = useState(0)
  const [gpsPointCounts, setGpsPointCounts] = useState<Map<string, number>>(new Map())
  const gpsPointCountsRef = useRef<Map<string, number>>(new Map())
  const lastGpsPointByTrack = useRef(new Map<string, GpsTrackPoint>())
  const gpsPointsByTrack = useRef(new Map<string, GpsTrackPoint[]>())
  const gpsRecentPointsByTrack = useRef(new Map<string, GpsTrackPoint[]>())
  const gpsSampleStrideByTrack = useRef(new Map<string, number>())
  const gpsBoundsByTrack = useRef(new Map<string, GpsProjectedBounds>())
  const [dataReady, setDataReady] = useState(false)
  const [syncQueue, setSyncQueue] = useState<SyncQueueItem[]>([])
  const [syncConflicts, setSyncConflicts] = useState<SyncConflictItem[]>([])
  const [syncQueueLoading, setSyncQueueLoading] = useState(false)
  const [syncRunning, setSyncRunning] = useState(false)
  const [syncDownloadRunning, setSyncDownloadRunning] = useState(false)
  const skipNextSyncQueueSaveRef = useRef(false)
  const syncAutoResumeRef = useRef(false)
  const syncRunningRef = useRef(false)
  const syncResumePendingRef = useRef(false)
  const downloadResumeRef = useRef(false)
  const downloadRunningRef = useRef(false)
  const downloadResumePendingRef = useRef(false)
  const [dataLoadFailed, setDataLoadFailed] = useState(false)
  const [checkinSubmitting, setCheckinSubmitting] = useState(false)
  const [attendanceStartDate, setAttendanceStartDate] = useState('')
  const [attendanceEndDate, setAttendanceEndDate] = useState('')
  const [historySearch, setHistorySearch] = useState('')
  const [historyProjectId, setHistoryProjectId] = useState('')
  const [historyStartDate, setHistoryStartDate] = useState('')
  const [historyEndDate, setHistoryEndDate] = useState('')
  const [selectedTrackId, setSelectedTrackId] = useState('')
  const [mergeTrackIds, setMergeTrackIds] = useState<string[]>([])
  const [adminStatsOpen, setAdminStatsOpen] = useState(false)
  const [attendanceGapOpen, setAttendanceGapOpen] = useState(false)
  const [attendanceGaps, setAttendanceGaps] = useState<Awaited<ReturnType<typeof fetchProjectAttendanceGaps>>>([])
  const [attendanceGapLoading, setAttendanceGapLoading] = useState(false)
  const [adminAttendanceOpen, setAdminAttendanceOpen] = useState(false)
  const [adminAttendanceLoading, setAdminAttendanceLoading] = useState(false)
  const [adminAttendanceEvents, setAdminAttendanceEvents] = useState<AdminAttendanceEvent[]>([])
  const [adminActivitySequence, setAdminActivitySequence] = useState<AdminActivitySequenceItem[]>([])
  const [adminAttendanceStartDate, setAdminAttendanceStartDate] = useState('')
  const [adminAttendanceEndDate, setAdminAttendanceEndDate] = useState('')
  const [adminAttendanceUserId, setAdminAttendanceUserId] = useState('')
  const [adminProjectsOpen, setAdminProjectsOpen] = useState(false)
  const [adminProjects, setAdminProjects] = useState<Project[]>([])
  const [adminProjectsLoading, setAdminProjectsLoading] = useState(false)
  const [adminGpsTracksOpen, setAdminGpsTracksOpen] = useState(false)
  const [adminGpsTracks, setAdminGpsTracks] = useState<AdminGpsTrack[]>([])
  const [adminGpsTracksLoading, setAdminGpsTracksLoading] = useState(false)
  const [adminGpsExporting, setAdminGpsExporting] = useState(false)
  const [adminGpsSelectedUserId, setAdminGpsSelectedUserId] = useState('')
  const [adminGpsSelectedTrackIds, setAdminGpsSelectedTrackIds] = useState<string[]>([])
  const [adminGpsFormat, setAdminGpsFormat] = useState<'gpx' | 'kml'>('gpx')
  const attendanceGapRequestRef = useRef(0)
  const [storagePanelOpen, setStoragePanelOpen] = useState(false)
  const [storageBusyProjectId, setStorageBusyProjectId] = useState('')
  const [page, setPage] = useState<Page>('home')
  const isSystemAdmin = profile?.role === 'system_admin'
  const isAdmin = isSystemAdmin || profile?.role === 'administrative_admin'
  const [selectedProjectId, setSelectedProjectId] = useState('')
  const [selectedZoneId, setSelectedZoneId] = useState('')
  const [memberProject, setMemberProject] = useState<Project | null>(null)
  const [notice, setNotice] = useState('')
  const [projectForm, setProjectForm] = useState(false)
  const [showArchivedProjects, setShowArchivedProjects] = useState(false)
  const [editingProjectId, setEditingProjectId] = useState<string | null>(null)
  const [projectDraft, setProjectDraft] = useState({ name: '', description: '' })
  const [zoneForm, setZoneForm] = useState(false)
  const [zoneName, setZoneName] = useState('')
  const [recordForm, setRecordForm] = useState(false)
  const [speciesPickerOpen, setSpeciesPickerOpen] = useState(false)
  const [speciesManagerOpen, setSpeciesManagerOpen] = useState(false)
  const [unknownSpeciesConfirmed, setUnknownSpeciesConfirmed] = useState('')
  const [speciesFilters, setSpeciesFilters] = useState({ className: '', orderName: '', family: '' })
  const [speciesDraft, setSpeciesDraft] = useState({ commonName: '', scientificName: '', className: '', orderName: '', family: '', genus: '', speciesName: '' })
  const [editingRecordId, setEditingRecordId] = useState<string | null>(null)
  const [recordPhotoDraft, setRecordPhotoDraft] = useState<ObservationPhoto[]>([])
  const [photoProcessing, setPhotoProcessing] = useState(false)
  const [recordDraft, setRecordDraft] = useState({ species: '', count: '1', latitude: null as number | null, longitude: null as number | null, gpsAccuracyM: null as number | null, altitudeM: null as number | null, altitudeRange: '', direction: '', habitatOther: '', behaviorOther: '', directionOther: '', surveyDate: todayISO(), surveyTime: nowTime(), habitat: '', behavior: '', notes: '' })

  useEffect(() => {
    let active = true
    ;(async () => {
      const loaded = await loadAppData({ includeGpsTrackPoints: false })
      const interruptedSyncItems = await recoverInterruptedSyncQueue()
      if (interruptedSyncItems > 0) syncAutoResumeRef.current = true
      const pendingMergeIds = new Set(loaded.gpsTracks.filter(isGpsMergePending).map(track => track.id))
      const recoveredTracks = await recoverInterruptedGpsMerges(loaded.gpsTracks)
      const recoveredData = {
        ...loaded,
        projects: profile ? loaded.projects.map(project => ({
          ...project,
          creatorUserId: !project.creatorUserId || project.creatorUserId === 'local-user' ? profile.userId : project.creatorUserId,
          memberAccounts: !project.memberAccounts?.length || project.memberAccounts.every(member => member.userId === 'local-user' || member.userId.startsWith('local-member-'))
            ? [{ userId: profile.userId, nickname: profile.nickname, role: 'owner' as const }]
            : project.memberAccounts,
          members: !project.memberAccounts?.length || project.memberAccounts.every(member => member.userId === 'local-user' || member.userId.startsWith('local-member-')) ? [profile.nickname] : project.members,
          syncStatus: project.syncStatus ?? 'local' as const,
        })) : loaded.projects,
        records: profile ? loaded.records.map(record => ({ ...record, authorUserId: !record.authorUserId || record.authorUserId === 'local-user' ? profile.userId : record.authorUserId, authorNicknameSnapshot: record.authorNicknameSnapshot || profile.nickname })) : loaded.records,
        gpsTracks: recoveredTracks,
        gpsTrackPoints: loaded.gpsTrackPoints.filter(point => !pendingMergeIds.has(point.trackId)),
      }
      const counts = await loadGpsTrackPointCounts()
      if (!active) return
      gpsPointCountsRef.current = counts
      gpsPointsByTrack.current = new Map()
      gpsRecentPointsByTrack.current = new Map()
      gpsSampleStrideByTrack.current = new Map()
      gpsBoundsByTrack.current = new Map()
      lastGpsPointByTrack.current = new Map()
      setGpsPointCounts(counts)
      setData(recoveredData)
      setDataReady(true)
    })().catch(() => {
      if (!active) return
      setNotice('讀取本機資料失敗，為避免覆蓋原始資料，已暫停自動保存；請勿清除瀏覽器資料')
      setDataLoadFailed(true)
      setDataReady(true)
    })
    return () => { active = false }
  }, [profile?.userId, profile?.nickname])

  useEffect(() => {
    if (!dataReady) return
    const cleanup = () => setData(current => purgeExpiredDeletedRecords(current))
    const timer = window.setInterval(cleanup, 30_000)
    cleanup()
    return () => window.clearInterval(timer)
  }, [dataReady])

  useEffect(() => {
    if (!dataReady || dataLoadFailed) return
    const skipSyncQueue = skipNextSyncQueueSaveRef.current
    skipNextSyncQueueSaveRef.current = false
    saveAppData(data, { preserveGpsPoints: true, skipSyncQueue }).catch(() => setNotice('資料保存失敗，請先停止操作並保留目前瀏覽器資料'))
  }, [data, dataReady, dataLoadFailed])

  useEffect(() => {
    if (!dataReady) return
    let active = true
    const refresh = async () => {
      setSyncQueueLoading(true)
      try {
        await settleRevokedSyncQueueItems()
        const [queue, conflicts] = await Promise.all([listSyncQueue(), listSyncConflicts()])
        if (active) { setSyncQueue(queue); setSyncConflicts(conflicts) }
      } catch (error) {
        if (active) setNotice(error instanceof Error ? error.message : '讀取同步狀態失敗')
      } finally { if (active) setSyncQueueLoading(false) }
    }
    void refresh()
    return () => { active = false }
  }, [dataReady, data.projects, data.records, data.photos, data.attendanceEvents, data.gpsTracks])
  const refreshSyncStatus = async () => {
    setSyncQueueLoading(true)
    try {
      const [queue, conflicts] = await Promise.all([listSyncQueue(), listSyncConflicts()])
      setSyncQueue(queue); setSyncConflicts(conflicts)
    } catch (error) { setNotice(error instanceof Error ? error.message : '讀取同步狀態失敗') }
    finally { setSyncQueueLoading(false) }
  }
  const refreshAttendanceGaps = async () => {
    if (!profile || offline) { setAttendanceGaps([]); return }
    const requestId = ++attendanceGapRequestRef.current
    const requestedUserId = profile.userId
    setAttendanceGapLoading(true)
    try {
      const gaps = await fetchProjectAttendanceGaps()
      if (requestId === attendanceGapRequestRef.current && requestedUserId === profile?.userId) setAttendanceGaps(gaps)
    } catch (error) {
      if (requestId === attendanceGapRequestRef.current) setNotice(error instanceof Error ? error.message : '讀取打卡異常通知失敗')
    } finally {
      if (requestId === attendanceGapRequestRef.current) setAttendanceGapLoading(false)
    }
  }
  const refreshAdminAttendance = async () => {
    if (!isAdmin || !profile || offline) { setNotice('只有在線上的系統管理員或行政管理員可以查看全體打卡紀錄'); return }
    setAdminAttendanceLoading(true)
    try {
      const [events, sequenceItems] = await Promise.all([fetchAllAttendanceEvents(), fetchActivitySequenceAudit()])
      setAdminAttendanceEvents(events)
      setAdminActivitySequence(sequenceItems)
      setNotice(`已載入雲端完整打卡紀錄，共 ${events.length} 筆；流水號檢查 ${sequenceItems.length} 筆`)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '讀取全體打卡紀錄失敗')
    } finally {
      setAdminAttendanceLoading(false)
    }
  }
  useEffect(() => {
    attendanceGapRequestRef.current += 1
    setAttendanceGaps([])
    setAttendanceGapLoading(false)
    if (page !== 'admin' || !isAdmin || !profile || offline) return
    void refreshAttendanceGaps()
  }, [page, profile?.userId, offline, isAdmin])

  const releaseSyncedAttendanceLocally = async () => {
    if (!profile || offline) { setNotice('釋放打卡資料前必須連線確認雲端備份'); return }
    try {
      const latest = await loadAppData({ includeGpsTrackPoints: false })
      const queue = await listSyncQueue()
      const verification = await verifyAttendanceEventsCloudBackup(latest.attendanceEvents, queue)
      if (!verification.safeIds.length) { setNotice('目前沒有可安全釋放的已同步打卡紀錄；尚未同步或雲端未確認的資料會保留。'); return }
      const confirmed = window.confirm(`已逐筆確認 ${verification.safeIds.length} 筆打卡紀錄完整存在雲端。\n\n釋放後只會刪除這台裝置的本機副本，不會刪除雲端歷史；日後仍可在其他裝置登入查看。\n\n確定釋放本機打卡資料嗎？`)
      if (!confirmed) return
      const finalData = await loadAppData({ includeGpsTrackPoints: false })
      const finalQueue = await listSyncQueue()
      const finalVerification = await verifyAttendanceEventsCloudBackup(finalData.attendanceEvents, finalQueue)
      const latestAttendanceId = finalData.attendanceEvents.reduce< string | null>((latest, event) => !latest || event.recordedAt > (finalData.attendanceEvents.find(item => item.id === latest)?.recordedAt ?? '') ? event.id : latest, null)
      const safeIds = new Set(finalVerification.safeIds.filter(id => id !== latestAttendanceId))
      if (!verification.safeIds.filter(id => id !== latestAttendanceId).every(id => safeIds.has(id))) { setNotice('打卡資料在確認期間發生變動，為保護資料，本次沒有釋放，請重新操作。'); return }
      saveReleasedAttendanceIds([...getReleasedAttendanceIds(), ...[...safeIds]])
      const nextData = { ...finalData, attendanceEvents: finalData.attendanceEvents.filter(event => !safeIds.has(event.id)) }
      await saveAppData(nextData, { preserveGpsPoints: true, skipSyncQueue: true })
      skipNextSyncQueueSaveRef.current = true
      setData(nextData)
      setNotice(`已釋放 ${safeIds.size} 筆本機打卡紀錄；保留最近一筆作為目前上下班狀態判斷，雲端完整歷史仍保留。${finalVerification.blockedCount ? `另有 ${finalVerification.blockedCount} 筆尚未符合釋放條件，已保留。` : ''}`)
    } catch (error) { setNotice(error instanceof Error ? error.message : '釋放本機打卡資料失敗；雲端原始資料仍保留') }
  }

  const deleteCloudAttendanceRange = async () => {
    if (!isSystemAdmin || !adminAttendanceStartDate || !adminAttendanceEndDate || adminAttendanceStartDate > adminAttendanceEndDate) { setNotice('只有系統管理員可以刪除雲端打卡紀錄，並且必須選擇有效日期區間'); return }
    const confirmed = window.confirm(`即將永久刪除雲端所有帳號在以下日期的打卡紀錄：\n\n${adminAttendanceStartDate} ～ ${adminAttendanceEndDate}\n\n此操作無法復原，會影響所有使用者的雲端打卡歷史；其他裝置已保留的本機副本不會因此自動刪除。這不是釋放本機空間。\n\n確定永久刪除嗎？`)
    if (!confirmed) return
    setAdminAttendanceLoading(true)
    try {
      const count = await deleteCloudAttendanceEvents(adminAttendanceStartDate, adminAttendanceEndDate)
      await refreshAdminAttendance()
      setNotice(`已永久刪除雲端打卡紀錄 ${count} 筆（${adminAttendanceStartDate} ～ ${adminAttendanceEndDate}）。`)
    } catch (error) { setNotice(error instanceof Error ? error.message : '刪除雲端打卡紀錄失敗') }
    finally { setAdminAttendanceLoading(false) }
  }

  const downloadGpsTrackPoints = async (track: GpsTrack) => {
    if (!profile || offline) { setNotice('目前離線或尚未登入雲端，無法下載 GPS 軌跡'); return }
    if (downloadRunningRef.current || syncRunningRef.current || storageBusyProjectId) return
    setStorageBusyProjectId(track.id)
    downloadRunningRef.current = true
    setSyncDownloadRunning(true)
    try {
      await waitForGpsStorageIdle()
      const latestData = await loadAppData()
      const latestTrack = latestData.gpsTracks.find(item => item.id === track.id)
      if (!latestTrack) throw new Error('找不到最新的本機 GPS 軌跡')
      const latestQueue = await listSyncQueue()
      if (latestQueue.some(item => item.entityType === 'gps_track' && item.entityId === track.id && item.status !== 'synced')) {
        throw new Error('這條軌跡仍有待同步或衝突項目，請先完成同步再下載')
      }
      const pendingDownloadData = markGpsTrackDownloadPending(latestData, latestTrack)
      await saveAppData(pendingDownloadData, { preserveGpsPoints: true, skipSyncQueue: true })
      skipNextSyncQueueSaveRef.current = true
      setData(pendingDownloadData)
      const remote = await downloadSupabaseTrack(track.remoteId ?? track.id)
      const counts = await loadGpsTrackPointCounts()
      const downloadedData = await loadAppData({ includeGpsTrackPoints: false })
      const nextData: AppData = {
        ...downloadedData,
        gpsTracks: downloadedData.gpsTracks.map(item => item.id === track.id ? { ...remote.track, localPointsReleased: false } : item),
      }
      await saveAppData(nextData, { preserveGpsPoints: true, skipSyncQueue: true })
      skipNextSyncQueueSaveRef.current = true
      gpsPointCountsRef.current = counts
      setGpsPointCounts(counts)
      setData(nextData)
      gpsPointsByTrack.current.delete(track.id)
      gpsRecentPointsByTrack.current.delete(track.id)
      gpsSampleStrideByTrack.current.delete(track.id)
      gpsBoundsByTrack.current.delete(track.id)
      lastGpsPointByTrack.current.delete(track.id)
      setGpsPointRevision(value => value + 1)
      setSelectedTrackId(track.id)
      setNotice(`已從雲端下載「${remote.track.name}」的 ${remote.pointCount.toLocaleString('zh-TW')} 個 GPS 座標。`)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '下載 GPS 軌跡失敗；雲端原始資料仍保留')
    } finally { downloadRunningRef.current = false; setSyncDownloadRunning(false); setStorageBusyProjectId('') }
  }

  const releaseGpsTrackPoints = async (track: GpsTrack) => {
    if (!profile || offline) { setNotice('釋放 GPS 座標前必須連線確認雲端備份'); return }
    if (downloadRunningRef.current || syncRunningRef.current || storageBusyProjectId) return
    if (track.status !== 'completed' || track.localPointsReleased) { setNotice('只有尚未釋放、且已完成的 GPS 軌跡可以釋放座標'); return }
    setStorageBusyProjectId(track.id)
    downloadRunningRef.current = true
    setSyncDownloadRunning(true)
    try {
      await waitForGpsStorageIdle()
      const initialData = await loadAppData({ includeGpsTrackPoints: false })
      const initialTrack = initialData.gpsTracks.find(item => item.id === track.id)
      if (!initialTrack) throw new Error('找不到最新的本機 GPS 軌跡')
      const latestQueue = await listSyncQueue()
      const verification = await verifyGpsTrackCloudBackup(initialTrack, latestQueue)
      if (!verification.safe) { setNotice('目前不能釋放 GPS 座標：' + verification.reasons.join('；')); return }
      const confirmed = window.confirm(`已確認這條軌跡的本機座標都已保存到雲端。\n\n軌跡：${track.name}\nGPS 座標：${verification.localPoints.toLocaleString('zh-TW')} 個\n\n釋放後只會刪除這台裝置的座標快取，不會刪除雲端軌跡。日後可重新下載、查看地圖或匯出 GPX／KML。\n\n確定釋放本機座標嗎？`)
      if (!confirmed) return
      await waitForGpsStorageIdle()
      const finalData = await loadAppData({ includeGpsTrackPoints: false })
      const finalTrack = finalData.gpsTracks.find(item => item.id === track.id)
      if (!finalTrack) throw new Error('找不到最新的本機 GPS 軌跡')
      const finalQueue = await listSyncQueue()
      const finalVerification = await verifyGpsTrackCloudBackup(finalTrack, finalQueue)
      if (!finalVerification.safe || finalVerification.localPoints !== verification.localPoints) {
        setNotice('GPS 座標在確認期間有變動，為保護資料，本次沒有釋放。請重新檢查後再試。')
        return
      }
      await deleteGpsTrackPointsForTrack(track.id)
      const counts = await loadGpsTrackPointCounts()
      const nextData: AppData = {
        ...finalData,
        gpsTracks: finalData.gpsTracks.map(item => item.id === track.id ? { ...item, localPointsReleased: true } : item),
      }
      await saveAppData(nextData, { preserveGpsPoints: true, skipSyncQueue: true })
      skipNextSyncQueueSaveRef.current = true
      gpsPointCountsRef.current = counts
      setGpsPointCounts(counts)
      setData(nextData)
      gpsPointsByTrack.current.delete(track.id)
      gpsRecentPointsByTrack.current.delete(track.id)
      gpsSampleStrideByTrack.current.delete(track.id)
      gpsBoundsByTrack.current.delete(track.id)
      lastGpsPointByTrack.current.delete(track.id)
      setGpsPointRevision(value => value + 1)
      if (selectedTrackId === track.id) setSelectedTrackId('')
      setMergeTrackIds(previous => previous.filter(id => id !== track.id))
      setNotice(`已釋放「${track.name}」的本機 GPS 座標；雲端完整軌跡仍保留。`)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '釋放 GPS 座標失敗；雲端原始資料仍保留')
    } finally { downloadRunningRef.current = false; setSyncDownloadRunning(false); setStorageBusyProjectId('') }
  }

  const retryFailedSync = async () => {
    try {
      const count = await retryFailedSyncQueue()
      await refreshSyncStatus()
      setNotice(count ? `已將 ${count} 筆失敗項目放回待同步佇列` : '目前沒有需要重試的失敗項目')
    } catch (error) { setNotice(error instanceof Error ? error.message : '重試同步項目失敗') }
  }

  const startManualSync = async () => {
    if (!profile || offline) { setNotice('目前離線或尚未登入雲端，無法執行同步'); return null }
    if (syncRunningRef.current || downloadRunningRef.current) return null
    syncAutoResumeRef.current = true
    syncRunningRef.current = true
    setSyncRunning(true)
    try {
      const result = await runManualSync(createSupabaseSyncTransport(profile.userId), { batchSize: 25 })
      await refreshSyncStatus()
      if (page === 'admin') await refreshAttendanceGaps()
      setNotice(`同步批次完成：上傳 ${result.uploaded} 筆、衝突 ${result.conflicted} 筆、失敗 ${result.failed} 筆。${result.attempted === 0 ? '目前沒有到期的待同步項目。' : ''}`)
      if (result.failed === 0) syncAutoResumeRef.current = false
      return result
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '雲端同步失敗')
      syncAutoResumeRef.current = false
      return null
    } finally {
      syncRunningRef.current = false
      setSyncRunning(false)
      if (syncResumePendingRef.current && syncAutoResumeRef.current && profile && !offline) {
        syncResumePendingRef.current = false
        void retryFailedSyncQueue().then(() => startManualSync()).catch(error => setNotice(error instanceof Error ? error.message : '網路恢復後續傳失敗'))
      }
    }
  }
  const startFullSync = async () => {
    if (!profile || offline) { setNotice('目前離線或尚未登入雲端，無法執行同步'); return }
    if (syncRunningRef.current || downloadRunningRef.current) return
    const queueBefore = await listSyncQueue()
    const uploadResult = await startManualSync()
    if (!uploadResult) return
    const queueAfter = await listSyncQueue()
    const afterById = new Map(queueAfter.map(item => [item.id, item]))
    const justSynced = queueBefore.filter(item => item.status !== 'synced' && afterById.get(item.id)?.status === 'synced')
    const uploadedSummary: string[] = []
    for (const [entityType, label] of [['project', '案件'], ['observation', '物種紀錄']] as const) {
      for (const [operation, verb] of [['create', '新增'], ['update', '更新'], ['delete', '刪除']] as const) {
        const count = justSynced.filter(item => item.entityType === entityType && item.operation === operation).length
        if (count) uploadedSummary.push(`${verb}${label} ${count} ${entityType === 'project' ? '個' : '筆'}`)
      }
    }
    const downloaded = await downloadCloudData(uploadedSummary)
    if (downloaded && uploadResult.failed > 0) {
      setNotice(`雲端資料已下載，但仍有 ${uploadResult.failed} 筆上傳失敗；請查看下方失敗項目，修正後再同步。`)
    }
  }
  useEffect(() => {
    if (dataReady && syncAutoResumeRef.current && profile && !offline) void startManualSync()
  }, [dataReady, profile?.userId, offline])
  const chooseSyncConflict = async (item: SyncConflictItem, resolution: 'local' | 'remote') => {
    try {
      await resolveSyncConflict(item.id, resolution)
      if (resolution === 'remote') {
        skipNextSyncQueueSaveRef.current = true
        setData(current => {
          const field = item.fieldName
          if (item.entityType === 'project') return { ...current, projects: current.projects.map(project => project.id === item.entityId ? { ...project, [field]: item.remoteValue } : project) }
          if (item.entityType === 'zone') return { ...current, projects: current.projects.map(project => ({ ...project, zones: project.zones.map(zone => zone.id === item.entityId ? { ...zone, [field]: item.remoteValue } : zone) })) }
          if (item.entityType === 'observation') return { ...current, records: current.records.map(record => record.id === item.entityId ? { ...record, [field]: item.remoteValue } : record) }
          if (item.entityType === 'gps_track') return { ...current, gpsTracks: current.gpsTracks.map(track => track.id === item.entityId ? { ...track, [field]: item.remoteValue } : track) }
          return current
        })
      }
      await refreshSyncStatus()
      setNotice(resolution === 'local' ? '已保留本機欄位，並排入重新同步。' : '已採用雲端欄位，本機資料已更新。')
    } catch (error) { setNotice(error instanceof Error ? error.message : '處理同步衝突失敗') }
  }
  const downloadCloudData = async (uploadedSummary: string[] = []) => {
    if (!profile || offline) { setNotice('目前離線或尚未登入雲端，無法下載資料'); return }
    if (downloadRunningRef.current || syncRunningRef.current) return
    downloadResumeRef.current = true
    downloadRunningRef.current = true
    setSyncDownloadRunning(true)
    try {
      const releasedProjectIds = data.projects.filter(project => project.localDataReleased && !project.accessRevoked).map(project => project.id)
      const releasedTrackIds = data.gpsTracks.filter(track => track.localPointsReleased).map(track => track.id)
      const downloadableLocalTracks = data.gpsTracks.filter(track => !track.localPointsReleased)
      const localGpsPoints = await loadAllGpsTrackPoints(downloadableLocalTracks)
      const existingGpsPointIdsByTrack: Record<string, string[]> = {}
      for (const point of localGpsPoints) (existingGpsPointIdsByTrack[point.trackId] ??= []).push(point.id)
      const remote = await downloadSupabaseWorkspace(
        releasedProjectIds,
        releasedTrackIds,
        data.photos.map(photo => photo.id),
        existingGpsPointIdsByTrack,
        Object.fromEntries(data.records.map(record => [record.id, { updatedAt: record.updatedAt, deletedAt: record.deletedAt }])),
        getReleasedAttendanceIds(),
      )
      // Refresh the durable queue after upload so the download merge protects the
      // exact set of local changes that are still pending or failed.
      const latestSyncQueue = await listSyncQueue()
      const pendingKeys = new Set(latestSyncQueue.filter(item => item.status !== 'synced').map(item => item.entityType + ':' + item.entityId))
      const purgedRecordIds = new Set(remote.purgedObservationIds)
      const localProjectsById = new Map(data.projects.map(project => [project.id, project]))
      const localRecordsById = new Map(data.records.map(record => [record.id, record]))
      const localTracksById = new Map(data.gpsTracks.map(track => [track.id, track]))
      const hasCloudChanges = remote.projects.some(project => {
        const local = localProjectsById.get(project.id)
        return !local || local.name !== project.name || local.startDate !== project.startDate || local.endDate !== project.endDate
          || local.description !== project.description || local.status !== project.status
          || JSON.stringify(local.zones) !== JSON.stringify(project.zones)
          || JSON.stringify(local.memberAccounts ?? []) !== JSON.stringify(project.memberAccounts ?? [])
      }) || remote.records.some(record => {
        const local = localRecordsById.get(record.id)
        return !local || local.updatedAt !== record.updatedAt || local.deletedAt !== record.deletedAt
      }) || remote.gpsTracks.some(track => {
        const local = localTracksById.get(track.id)
        return !local || local.updatedAt !== track.updatedAt || local.deletedAt !== track.deletedAt
      }) || remote.attendanceEvents.some(event => !data.attendanceEvents.some(local => local.id === event.id))
        || remote.photos.length > 0
        || remote.gpsPointCount > 0
        || remote.recordHistory.some(item => !data.recordHistory.some(local => local.id === item.id))
        || remote.speciesCatalog.some(entry => !data.speciesCatalog.some(local => local.id === entry.id && local.updatedAt === entry.updatedAt))
        || remote.purgedObservationIds.some(id => data.records.some(record => record.id === id))
        || data.projects.some(project => !project.accessRevoked && (!!project.remoteId || project.syncStatus === 'synced') && !remote.projects.some(cloud => cloud.id === project.id))
      if (hasCloudChanges) {
        skipNextSyncQueueSaveRef.current = true
        setData(current => {
        const remoteProjects = new Map(remote.projects.map(item => [item.id, item]))
        const projects = current.projects.map(local => {
          const cloud = remoteProjects.get(local.id)
          if (cloud) return { ...mergeDownloadedProject(local, cloud, pendingKeys), accessRevoked: false }
          const hasSyncedBefore = !!local.remoteId || local.syncStatus === 'synced'
            || latestSyncQueue.some(item => item.entityType === 'project' && item.entityId === local.id && item.status === 'synced')
          return revokeDownloadedProjectAccess(local, hasSyncedBefore)
        })
        const localProjectIds = new Set(projects.map(project => project.id))
        for (const cloud of remote.projects) {
          if (shouldAppendDownloadedProject(cloud.id, localProjectIds, pendingKeys)) {
            projects.push(cloud)
            localProjectIds.add(cloud.id)
          }
        }
        const releasedProjectSet = new Set(releasedProjectIds)
        const releasedRecordIds = new Set(current.records.filter(record => releasedProjectSet.has(record.projectId) || purgedRecordIds.has(record.id)).map(record => record.id))
        const records = current.records.filter(record => !releasedProjectSet.has(record.projectId) && !purgedRecordIds.has(record.id))
        for (const cloud of remote.records) {
          const index = records.findIndex(local => local.id === cloud.id)
          if (index < 0) records.push(cloud)
          else if (!pendingKeys.has('observation:' + cloud.id)) records[index] = cloud
        }
        const gpsTracks = [...current.gpsTracks]
        for (const cloud of remote.gpsTracks) {
          const index = gpsTracks.findIndex(local => local.id === cloud.id)
          if (index < 0) gpsTracks.push(cloud)
          else if (!pendingKeys.has('gps_track:' + cloud.id)) gpsTracks[index] = cloud
        }
        const attendanceEvents = [...current.attendanceEvents]
        for (const cloud of remote.attendanceEvents) if (!attendanceEvents.some(local => local.id === cloud.id)) attendanceEvents.push(cloud)
        const photos = current.photos.filter(photo => !releasedRecordIds.has(photo.observationId))
        for (const cloud of remote.photos) if (!photos.some(local => local.id === cloud.id)) photos.push(cloud)
        const recordHistory = mergeByIdPreservingLocal(current.recordHistory.filter(item => !releasedRecordIds.has(item.recordId)), remote.recordHistory)
        return { ...current, projects, records, gpsTracks, attendanceEvents, photos, recordHistory, speciesCatalog: remote.speciesCatalog.length ? remote.speciesCatalog : current.speciesCatalog }
        })
      }
      const downloadedPointCounts = await loadGpsTrackPointCounts()
      gpsPointCountsRef.current = downloadedPointCounts
      setGpsPointCounts(downloadedPointCounts)
      if (page === 'admin') await refreshAttendanceGaps()
      const localProjectIds = new Set(data.projects.map(project => project.id))
      const localRecordById = new Map(data.records.map(record => [record.id, record]))
      const addedProjects = remote.projects.filter(project => !localProjectIds.has(project.id)).length
      const updatedProjects = remote.projects.filter(project => {
        const local = localProjectsById.get(project.id)
        return !!local && (local.name !== project.name || local.startDate !== project.startDate || local.endDate !== project.endDate
          || local.description !== project.description || local.status !== project.status
          || JSON.stringify(local.zones) !== JSON.stringify(project.zones)
          || JSON.stringify(local.memberAccounts ?? []) !== JSON.stringify(project.memberAccounts ?? []))
      }).length
      const addedRecords = remote.records.filter(record => !localRecordById.has(record.id) && !record.deletedAt).length
      const newlyDeletedRecords = remote.records.filter(record => !!record.deletedAt && !!localRecordById.get(record.id) && !localRecordById.get(record.id)?.deletedAt).length
      const updatedRecords = remote.records.filter(record => {
        const local = localRecordById.get(record.id)
        return !!local && !record.deletedAt && !local.deletedAt && record.updatedAt !== local.updatedAt
      }).length
      const addedAttendance = remote.attendanceEvents.filter(event => !data.attendanceEvents.some(local => local.id === event.id)).length
      const addedPhotos = remote.photos.length
      const addedTracks = remote.gpsTracks.filter(track => !localTracksById.has(track.id)).length
      const updatedTracks = remote.gpsTracks.filter(track => {
        const local = localTracksById.get(track.id)
        return !!local && local.updatedAt !== track.updatedAt
      }).length
      const purgedRecords = remote.purgedObservationIds.filter(id => localRecordById.has(id)).length
      const addedHistory = remote.recordHistory.filter(item => !data.recordHistory.some(local => local.id === item.id)).length
      const addedCatalogEntries = remote.speciesCatalog.filter(entry => !data.speciesCatalog.some(local => local.id === entry.id)).length
      const updatedCatalogEntries = remote.speciesCatalog.filter(entry => data.speciesCatalog.some(local => local.id === entry.id && local.updatedAt !== entry.updatedAt)).length
      const changes: string[] = [...uploadedSummary]
      if (addedProjects) changes.push(`新增案件 ${addedProjects} 個`)
      if (updatedProjects) changes.push(`更新案件 ${updatedProjects} 個`)
      if (addedRecords) changes.push(`新增物種紀錄 ${addedRecords} 筆`)
      if (updatedRecords) changes.push(`更新物種紀錄 ${updatedRecords} 筆`)
      if (newlyDeletedRecords + purgedRecords) changes.push(`刪除物種紀錄 ${newlyDeletedRecords + purgedRecords} 筆`)
      if (addedTracks) changes.push(`新增 GPS 軌跡 ${addedTracks} 條`)
      if (updatedTracks) changes.push(`更新 GPS 軌跡 ${updatedTracks} 條`)
      if (addedHistory) changes.push(`新增修改歷史 ${addedHistory} 筆`)
      if (addedCatalogEntries) changes.push(`新增物種名錄 ${addedCatalogEntries} 項`)
      if (updatedCatalogEntries) changes.push(`更新物種名錄 ${updatedCatalogEntries} 項`)
      if (addedPhotos) changes.push(`新增照片 ${addedPhotos} 張`)
      if (remote.gpsPointCount) changes.push(`新增 GPS 座標 ${remote.gpsPointCount} 個`)
      if (addedAttendance) changes.push(`新增打卡紀錄 ${addedAttendance} 筆`)
      setNotice(changes.length
        ? `同步完成，本次${changes.join('、')}。`
        : '同步完成，資料已是最新，無需更新。')
      downloadResumeRef.current = false
      await refreshSyncStatus()
      return true
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '下載雲端資料失敗')
      if (navigator.onLine) downloadResumeRef.current = false
      return false
    } finally {
      downloadRunningRef.current = false
      setSyncDownloadRunning(false)
      if (downloadResumePendingRef.current && downloadResumeRef.current && profile && !offline) {
        downloadResumePendingRef.current = false
        void downloadCloudData()
      }
    }
  }
  const downloadProjectHistory = async (project: Project) => {
    if (!profile || offline) { setNotice('目前離線或尚未登入雲端，無法下載案件歷史資料'); return }
    if (downloadRunningRef.current || syncRunningRef.current || storageBusyProjectId) return
    setStorageBusyProjectId(project.id)
    downloadRunningRef.current = true
    setSyncDownloadRunning(true)
    try {
      // Read committed storage; never persist a potentially stale click-time UI snapshot.
      await waitForGpsStorageIdle()
      const remote = await downloadSupabaseProject(project.remoteId ?? project.id)
      // The cloud request can take time. Re-read the committed workspace and
      // queue before merging so edits made in another case during the download
      // are not overwritten by the stale click-time React snapshot.
      await waitForGpsStorageIdle()
      const latestData = await loadAppData()
      const latestQueue = await listSyncQueue()
      const pendingKeys = new Set(latestQueue.filter(item => item.status !== 'synced').map(item => item.entityType + ':' + item.entityId))
      const mergedData = mergeDownloadedCaseData(latestData, project.id, remote, pendingKeys)
      const purgedRecordIds = new Set(remote.purgedObservationIds)
      const nextData = {
        ...mergedData,
        records: mergedData.records.filter(record => !purgedRecordIds.has(record.id)),
        photos: mergedData.photos.filter(photo => !purgedRecordIds.has(photo.observationId)),
        recordHistory: mergedData.recordHistory.filter(item => !purgedRecordIds.has(item.recordId)),
      }
      await saveAppData(nextData, { preserveGpsPoints: true, skipSyncQueue: true })
      skipNextSyncQueueSaveRef.current = true
      setData(nextData)
      await refreshSyncStatus()
      setNotice(`已下載「${remote.project.name}」：${remote.records.length} 筆調查紀錄、${remote.photos.length} 張照片及 ${remote.recordHistory.length} 筆修改歷史。`)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '下載案件歷史資料失敗')
    } finally { downloadRunningRef.current = false; setSyncDownloadRunning(false); setStorageBusyProjectId('') }
  }

  const releaseProjectLocalData = async (project: Project) => {
    if (!profile || offline) { setNotice('釋放本機空間前必須連線確認雲端備份'); return }
    if (downloadRunningRef.current || syncRunningRef.current || storageBusyProjectId) return
    // iOS Safari may suppress native dialogs after an async boundary. Ask for
    // confirmation synchronously while the button click still has user activation.
    const confirmed = window.confirm(`即將檢查「${project.name}」的雲端備份。

只有在確認案件、分區、調查紀錄、照片及修改歷史都已完整保存，且沒有待同步項目後，才會釋放本機資料。

釋放只影響此裝置，不會刪除雲端資料；若檢查未通過，資料會完整保留。

要開始檢查並在安全時釋放本機資料嗎？`)
    if (!confirmed) return
    setStorageBusyProjectId(project.id)
    downloadRunningRef.current = true
    setSyncDownloadRunning(true)
    try {
      await waitForGpsStorageIdle()
      const initialData = await loadAppData()
      const initialProject = initialData.projects.find(item => item.id === project.id)
      if (!initialProject) throw new Error('找不到最新的本機案件資料，為保護資料已停止釋放')
      const initialCounts = countProjectLocalData(initialData, project.id)
      if (!initialCounts.records && !initialCounts.photos && !initialCounts.history) {
        setNotice('此案件目前沒有可釋放的本機歷史資料')
        return
      }
      const latestQueue = await listSyncQueue()
      const verification = await verifyProjectCloudBackup(initialProject, initialData, latestQueue)
      if (!verification.safe) {
        setNotice('目前不能釋放本機資料：' + verification.reasons.join('；'))
        return
      }
      await waitForGpsStorageIdle()
      const latestData = await loadAppData({ includeGpsTrackPoints: false })
      const latestProject = latestData.projects.find(item => item.id === project.id)
      if (!latestProject) throw new Error('找不到最新的本機案件資料，為保護資料已停止釋放')
      const finalQueue = await listSyncQueue()
      const finalVerification = await verifyProjectCloudBackup(latestProject, latestData, finalQueue)
      if (!finalVerification.safe || finalVerification.localRecords !== verification.localRecords || finalVerification.localPhotos !== verification.localPhotos || finalVerification.localHistory !== verification.localHistory) {
        setNotice('本機資料在確認期間有變動，為保護資料，本次沒有釋放空間。請重新檢查後再試。')
        return
      }
      const releasedData = removeProjectSurveyDataLocally(latestData, project.id)
      const nextData: AppData = { ...releasedData, projects: releasedData.projects.map(item => item.id === project.id ? { ...item, localDataReleased: true } : item) }
      await saveAppData(nextData, { preserveGpsPoints: true, skipSyncQueue: true })
      skipNextSyncQueueSaveRef.current = true
      setData(nextData)
      await refreshSyncStatus()
      setNotice(`已釋放「${project.name}」的本機歷史資料；雲端備份仍完整保留，可隨時重新下載。`)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '釋放本機空間失敗；原始資料仍保留')
    } finally { downloadRunningRef.current = false; setSyncDownloadRunning(false); setStorageBusyProjectId('') }
  }

  useEffect(() => {
    const resume = () => {
      if (!profile || offline) return
      if (syncAutoResumeRef.current && syncRunningRef.current) syncResumePendingRef.current = true
      if (downloadResumeRef.current && downloadRunningRef.current) downloadResumePendingRef.current = true
      if (downloadResumeRef.current && !downloadRunningRef.current && !syncRunningRef.current) { void downloadCloudData(); return }
      if (!syncAutoResumeRef.current || syncRunningRef.current) return
      void (async () => {
        try {
          await retryFailedSyncQueue()
          await startManualSync()
        } catch (error) {
          setNotice(error instanceof Error ? error.message : '網路恢復後續傳失敗')
        }
      })()
    }
    window.addEventListener('online', resume)
    return () => window.removeEventListener('online', resume)
  }, [profile?.userId, offline])
  const hasProjectAccess = (project: Project) => !project.accessRevoked && (!profile || project.creatorUserId === profile.userId || project.memberAccounts?.some(member => member.userId === profile.userId) === true)
  // Revoked memberships are fully hidden from the former member's interface.
  const projects = data.projects.filter(project => hasProjectAccess(project))
  const activeProjects = projects.filter(project => !project.archivedAt)
  const visibleProjects = projects.filter(project => showArchivedProjects ? !!project.archivedAt : !project.archivedAt).sort((a, b) => projectSortDate(b).localeCompare(projectSortDate(a)) || b.createdAt.localeCompare(a.createdAt))
  const records = data.records
  const selectedProject = projects.find(p => p.id === selectedProjectId)
  const selectedZone = selectedProject?.zones.find(z => z.id === selectedZoneId)
  const selectedProjectReadOnly = !!selectedProject && (selectedProject.status === '已完成' || !!selectedProject.archivedAt || !!selectedProject.accessRevoked)
  const canManageProject = (project: Project) => !project.accessRevoked && (!profile || project.creatorUserId === profile.userId || project.memberAccounts?.some(member => member.userId === profile.userId && (member.role === 'owner' || member.role === 'admin')) === true)
  const canDeleteEmptyProject = (project: Project) => !project.accessRevoked && (isAdmin || canManageProject(project))
  const canEditRecord = (record: SurveyRecord) => !projects.find(project => project.id === record.projectId)?.accessRevoked && (!profile || record.authorUserId === profile.userId)
  const visibleNav = nav.filter(item => !item.admin || isAdmin)
  const today = new Intl.DateTimeFormat('zh-TW', { dateStyle: 'long' }).format(new Date())
  const accessibleProjectIds = new Set(projects.map(project => project.id))
  const activeRecords = records.filter(r => !r.deletedAt && accessibleProjectIds.has(r.projectId))
  const recordCount = activeRecords.length
  const uniqueSpeciesCount = new Set(activeRecords.map(record => record.species.trim()).filter(Boolean)).size
  const speciesTotals = Object.entries(activeRecords.reduce<Record<string, number>>((totals, record) => {
    const species = record.species.trim() || '未命名物種'
    totals[species] = (totals[species] ?? 0) + (Number.isFinite(record.count) && record.count > 0 ? record.count : 0)
    return totals
  }, {})).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-TW')).slice(0, 8)
  const projectRecordTotals = projects.map(project => ({
    id: project.id,
    name: project.name,
    count: activeRecords.filter(record => record.projectId === project.id).length,
  })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-TW'))
  const projectsWithRecords = projectRecordTotals.filter(project => project.count > 0).length
  const pendingCount = syncQueue.filter(item => item.status === 'pending' || item.status === 'failed' || item.status === 'uploading').length
  const conflictedQueueCount = syncQueue.filter(item => item.status === 'conflict').length
  const failedSyncCount = syncQueue.filter(item => item.status === 'failed').length
  const unresolvedConflictCount = syncConflicts.filter(item => item.status === 'unresolved').length
  const photoStorageBytes = data.photos.reduce((total, photo) => total + (Number.isFinite(photo.fileSizeBytes) ? photo.fileSizeBytes : 0), 0)
  const formatStorageSize = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / (1024 * 1024)).toFixed(2)} MB`

  const filteredAttendanceEvents = useMemo(() => data.attendanceEvents.filter(event => {
    const localDate = localDateKey(event.recordedAt)
    return (!attendanceStartDate || localDate >= attendanceStartDate) && (!attendanceEndDate || localDate <= attendanceEndDate)
  }).sort((a, b) => b.recordedAt.localeCompare(a.recordedAt)), [data.attendanceEvents, attendanceStartDate, attendanceEndDate])
  const filteredAdminAttendanceEvents = useMemo(() => adminAttendanceEvents.filter(event => {
    const localDate = localDateKey(event.recorded_at)
    return (!adminAttendanceStartDate || localDate >= adminAttendanceStartDate)
      && (!adminAttendanceEndDate || localDate <= adminAttendanceEndDate)
      && (!adminAttendanceUserId || event.user_id === adminAttendanceUserId)
  }).sort((a, b) => b.recorded_at.localeCompare(a.recorded_at)), [adminAttendanceEvents, adminAttendanceStartDate, adminAttendanceEndDate, adminAttendanceUserId])
  const filteredHistoryRecords = useMemo(() => {
    const query = historySearch.trim().toLocaleLowerCase()
    return data.records.filter(record => {
      if (record.deletedAt || !accessibleProjectIds.has(record.projectId)) return false
      if (historyProjectId && record.projectId !== historyProjectId) return false
      if (historyStartDate && record.surveyDate < historyStartDate) return false
      if (historyEndDate && record.surveyDate > historyEndDate) return false
      if (!query) return true
      const catalogEntry = data.speciesCatalog.find(item => item.commonName === record.species || item.scientificName.toLocaleLowerCase() === record.species.toLocaleLowerCase())
      return [record.species, catalogEntry?.scientificName ?? '', record.notes, record.habitat, record.behavior]
        .some(value => value.toLocaleLowerCase().includes(query))
    }).sort((a, b) => `${b.surveyDate} ${b.surveyTime}`.localeCompare(`${a.surveyDate} ${a.surveyTime}`))
  }, [data.records, data.speciesCatalog, historySearch, historyProjectId, historyStartDate, historyEndDate, profile?.userId, data.projects])
  // 狀態取整體時間軸最後一筆，而非只看今天，支援跨午夜出勤。
  const latestAttendance = [...data.attendanceEvents].sort((a, b) => b.recordedAt.localeCompare(a.recordedAt))[0]
  const isCurrentlyCheckedIn = latestAttendance?.eventType === 'clock_in'
  const activeTrack = data.gpsTracks.find(track => track.status === 'recording')
  const activeTrackId = activeTrack?.id
  const resumableTrack = data.gpsTracks.find(track => track.status === 'paused')
  const selectedTrack = data.gpsTracks.find(track => track.id === selectedTrackId && track.status !== 'deleted')
  // Counts are read from the storage index; track point arrays are loaded only on demand.
  const visibleGpsTracks = useMemo(() => (
    data.gpsTracks
      .filter(track => track.status !== 'deleted')
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  ), [data.gpsTracks])
  // Track points are appended in sequence order and loaded from SQLite in that same order.
  // Keep the selected-track lookup memoized and cap SVG vertices so long tracks do not
  // create an unbounded path string. Original GPS points remain untouched for export.
  const selectedTrackPoints = useMemo(() => (
    page === 'tracks' && selectedTrack
      ? gpsPointsByTrack.current.get(selectedTrack.id) ?? []
      : []
  ), [page, selectedTrack?.id, gpsPointRevision])
  useEffect(() => {
    if (!dataReady || page !== 'tracks' || !selectedTrackId || selectedTrack?.localPointsReleased) return
    let cancelled = false
    const loadSelectedTrack = async () => {
      try {
        const initialPointCount = Math.max(
          gpsPointCounts.get(selectedTrackId) ?? 0,
          gpsPointCountsRef.current.get(selectedTrackId) ?? 0,
        )
        let stride = Math.max(1, Math.ceil(initialPointCount / 2500))
        const samples: GpsTrackPoint[] = []
        const recent: GpsTrackPoint[] = []
        let bounds: GpsProjectedBounds | undefined
        const pageSize = 2000
        let offset = 0
        let afterSequenceNo = -1
        let afterPointId = ''
        let noProgressRetries = 0
        while (offset < Math.max(initialPointCount, gpsPointCountsRef.current.get(selectedTrackId) ?? 0)) {
          const batch = await loadGpsTrackPointsAfter(selectedTrackId, afterSequenceNo, pageSize, afterPointId)
          if (cancelled) return
          if (!batch.length) {
            noProgressRetries += 1
            if (noProgressRetries > 20) throw new Error('GPS points did not become readable')
            await new Promise<void>(resolve => window.setTimeout(resolve, 100))
            continue
          }
          noProgressRetries = 0
          const desiredStride = Math.max(1, Math.ceil(
            Math.max(initialPointCount, gpsPointCountsRef.current.get(selectedTrackId) ?? 0) / 2500,
          ))
          if (desiredStride > stride) {
            const retained = samples.filter((point, index) => index === 0 || point.sequenceNo % desiredStride === 0)
            samples.splice(0, samples.length, ...retained)
            stride = desiredStride
          }
          for (let index = 0; index < batch.length; index += 1) {
            const point = batch[index]
            const globalIndex = offset + index
            if (globalIndex === 0 || point.sequenceNo % stride === 0) samples.push(point)
            bounds = extendGpsBounds(bounds, point)
            recent.push(point)
            if (recent.length > 8) recent.shift()
          }
          offset += batch.length
          afterSequenceNo = batch[batch.length - 1].sequenceNo
          afterPointId = batch[batch.length - 1].id
        }
        if (cancelled) return
        const latest = recent[recent.length - 1]
        if (latest && samples[samples.length - 1]?.id !== latest.id) samples.push(latest)
        gpsPointsByTrack.current = new Map([[selectedTrackId, samples]])
        gpsRecentPointsByTrack.current = new Map([[selectedTrackId, recent]])
        gpsSampleStrideByTrack.current = new Map([[selectedTrackId, stride]])
        gpsBoundsByTrack.current = new Map(bounds ? [[selectedTrackId, bounds]] : [])
        if (latest) lastGpsPointByTrack.current.set(selectedTrackId, latest)
        setGpsPointRevision(revision => revision + 1)
      } catch {
        if (!cancelled) setNotice('讀取這條 GPS 軌跡失敗；原始座標仍保留在本機，請稍後重試')
      }
    }
    void loadSelectedTrack()
    return () => { cancelled = true }
  }, [dataReady, page, selectedTrackId, selectedTrack?.localPointsReleased])
  const trackMap = useMemo(() => {
    if (page !== 'tracks' || !selectedTrackPoints.length) return null
    const bounds = selectedTrack ? gpsBoundsByTrack.current.get(selectedTrack.id) : undefined
    if (!bounds) return null
    const { minX, maxX, minY, maxY } = bounds
    const span = Math.max(maxX - minX, maxY - minY)
    const zoom = Math.max(3, Math.min(17, Math.floor(Math.log2(700 / Math.max(span, 0.00001)))))
    const scale = 2 ** zoom
    const centerX = (minX + maxX) / 2 * scale
    const centerY = (minY + maxY) / 2 * scale
    const startTileX = Math.floor(centerX / 256) - 1
    const startTileY = Math.floor(centerY / 256) - 1
    const worldTiles = 2 ** zoom
    const tiles = Array.from({ length: 9 }, (_, index) => {
      const x = startTileX + index % 3
      const y = startTileY + Math.floor(index / 3)
      return {
        key: `${zoom}-${x}-${y}`,
        url: x >= 0 && x < worldTiles && y >= 0 && y < worldTiles
          ? `https://tile.openstreetmap.org/${zoom}/${x}/${y}.png`
          : '',
        left: index % 3 * 256,
        top: Math.floor(index / 3) * 256,
      }
    })

    const maxPathVertices = 2500
    const stride = Math.max(1, Math.ceil(selectedTrackPoints.length / maxPathVertices))
    const pathParts: string[] = []
    const finalIndex = selectedTrackPoints.length - 1
    const toMapPoint = (index: number) => {
      const projected = projectGpsPointAtZoomZero(selectedTrackPoints[index])
      return {
        x: projected.x * scale - startTileX * 256,
        y: projected.y * scale - startTileY * 256,
      }
    }
    let lastSampledIndex = -1
    for (let index = 0; index <= finalIndex; index += stride) {
      const point = toMapPoint(index)
      pathParts.push(`${pathParts.length ? 'L' : 'M'} ${point.x.toFixed(2)} ${point.y.toFixed(2)}`)
      lastSampledIndex = index
    }
    if (lastSampledIndex !== finalIndex) {
      const point = toMapPoint(finalIndex)
      pathParts.push(`L ${point.x.toFixed(2)} ${point.y.toFixed(2)}`)
    }
    return {
      zoom,
      tiles,
      path: pathParts.join(' '),
      start: toMapPoint(0),
      end: toMapPoint(finalIndex),
    }
  }, [page, selectedTrackPoints, gpsPointRevision])
  useEffect(() => {
    if (!dataReady || !activeTrackId) return
    const trackId = activeTrackId
    gpsStartPendingRef.current = false
    gpsRecordingTrackIdRef.current = trackId
    let latestPoint: GpsTrackPoint | undefined
    let cancelled = false
    let webWatchId: number | null = null
    let nativeWatcherId: string | null = null

    const pauseCapture = (message: string) => {
      if (cancelled || gpsRecordingTrackIdRef.current !== trackId) return
      gpsRecordingTrackIdRef.current = null
      setData(prev => ({
        ...prev,
        gpsTracks: prev.gpsTracks.map(track => track.id === trackId
          ? { ...track, status: 'paused' as const, updatedAt: new Date().toISOString() }
          : track),
      }))
      setNotice(message)
    }

    const appendLocation = (location: {
      time: number
      latitude: number
      longitude: number
      altitude: number | null
      accuracy: number
      speed: number | null
      bearing: number | null
    }) => {
      if (cancelled || gpsRecordingTrackIdRef.current !== trackId) return
      if (!Number.isFinite(location.latitude) || location.latitude < -90 || location.latitude > 90 ||
        !Number.isFinite(location.longitude) || location.longitude < -180 || location.longitude > 180 ||
        !Number.isFinite(location.time)) return
      const recordedDate = new Date(location.time)
      if (!Number.isFinite(recordedDate.getTime())) return
      const point = {
        id: createId(), trackId, sequenceNo: 0, recordedAt: recordedDate.toISOString(),
        latitude: location.latitude, longitude: location.longitude,
        altitudeM: typeof location.altitude === 'number' && Number.isFinite(location.altitude) ? location.altitude : null,
        accuracyM: Number.isFinite(location.accuracy) && location.accuracy >= 0 ? location.accuracy : null,
        speedMps: typeof location.speed === 'number' && Number.isFinite(location.speed) && location.speed >= 0 ? location.speed : null,
        headingDegrees: typeof location.bearing === 'number' && Number.isFinite(location.bearing) && location.bearing >= 0 && location.bearing < 360 ? location.bearing : null,
      }
      const current = lastGpsPointByTrack.current.get(trackId)
      if (current) {
        const currentTime = new Date(current.recordedAt).getTime()
        // Ignore stale/out-of-order callbacks so sequence order remains a
        // reliable recording timeline, including after a device clock change.
        if (recordedDate.getTime() <= currentTime) return
        if (recordedDate.getTime() - currentTime < 10000 && distanceMeters(current, point) < 10) return
      }
      const nextPoint = { ...point, sequenceNo: current ? current.sequenceNo + 1 : 0 }
      lastGpsPointByTrack.current.set(trackId, nextPoint)
      if (!Capacitor.isNativePlatform() && typeof indexedDB === 'undefined') {
        setData(prev => ({ ...prev, gpsTrackPoints: [...prev.gpsTrackPoints, nextPoint] }))
      }
      void appendGpsTrackPoints([nextPoint]).catch(() => {
        gpsRecordingTrackIdRef.current = null
        void (async () => {
          try {
            await waitForGpsStorageIdle()
            const [persistedCounts, persistedLastPoint] = await Promise.all([
              loadGpsTrackPointCounts(),
              loadGpsTrackLastPoint(trackId),
            ])
            gpsPointCountsRef.current = persistedCounts
            setGpsPointCounts(persistedCounts)
            if (persistedLastPoint) lastGpsPointByTrack.current.set(trackId, persistedLastPoint)
            else lastGpsPointByTrack.current.delete(trackId)
            if (!Capacitor.isNativePlatform() && typeof indexedDB === 'undefined' &&
              persistedLastPoint?.id !== nextPoint.id) {
              setData(prev => ({ ...prev, gpsTrackPoints: prev.gpsTrackPoints.filter(point => point.id !== nextPoint.id) }))
            }
          } catch {
            if (current) lastGpsPointByTrack.current.set(trackId, current)
            else lastGpsPointByTrack.current.delete(trackId)
          }
          gpsPointsByTrack.current.delete(trackId)
          gpsRecentPointsByTrack.current.delete(trackId)
          gpsSampleStrideByTrack.current.delete(trackId)
          gpsBoundsByTrack.current.delete(trackId)
          setSelectedTrackId('')
          setData(prev => ({ ...prev, gpsTracks: prev.gpsTracks.map(track => track.id === trackId ? { ...track, status: 'paused' as const, updatedAt: new Date().toISOString() } : track) }))
          setNotice('GPS 座標保存失敗，已自動暫停軌跡並重新核對已寫入資料；原始座標不會被覆蓋')
        })()
      })
      const nextCount = (gpsPointCountsRef.current.get(trackId) ?? 0) + 1
      const nextCounts = new Map(gpsPointCountsRef.current).set(trackId, nextCount)
      gpsPointCountsRef.current = nextCounts
      setGpsPointCounts(nextCounts)
      const trackPoints = gpsPointsByTrack.current.get(trackId)
      if (trackPoints) {
        const stride = Math.max(1, Math.ceil(nextCount / 2500))
        const previousStride = gpsSampleStrideByTrack.current.get(trackId) ?? 1
        const previousEndpoint = trackPoints[trackPoints.length - 1]
        // The final array entry is always the live endpoint. Remove it before
        // applying the new sampling stride, unless it is also a regular sample.
        let retained = previousEndpoint && previousEndpoint.sequenceNo !== 0 &&
          previousEndpoint.sequenceNo % previousStride !== 0
          ? trackPoints.slice(0, -1)
          : [...trackPoints]
        if (stride > previousStride) {
          retained = retained.filter((savedPoint, index) =>
            index === 0 || savedPoint.sequenceNo % stride === 0,
          )
        }
        retained.push(nextPoint)
        trackPoints.splice(0, trackPoints.length, ...retained)
        gpsSampleStrideByTrack.current.set(trackId, stride)
        gpsBoundsByTrack.current.set(trackId, extendGpsBounds(gpsBoundsByTrack.current.get(trackId), nextPoint))
      }
      const recent = gpsRecentPointsByTrack.current.get(trackId)
      if (recent) {
        recent.push(nextPoint)
        if (recent.length > 8) recent.shift()
      }
      setGpsPointRevision(revision => revision + 1)
    }

    const startWatcher = async () => {
      if (Capacitor.getPlatform() === 'android') {
        try {
          const notificationPermission = await LocalNotifications.checkPermissions()
          if (cancelled || gpsRecordingTrackIdRef.current !== trackId) return
          if (notificationPermission.display === 'granted') {
            const watcherId = await BackgroundGeolocation.addWatcher({
              backgroundTitle: 'LOG TOGETHER GPS 軌跡記錄中',
              backgroundMessage: '正在記錄 GPS 軌跡。返回 App 可暫停或停止。',
              requestPermissions: true,
              stale: false,
              distanceFilter: 5,
            }, (location, error) => {
              if (cancelled || gpsRecordingTrackIdRef.current !== trackId) return
              if (error) {
                if (error.code === 'NOT_AUTHORIZED') {
                  pauseCapture('GPS 權限未授予，軌跡已暫停；請至系統設定允許定位後再繼續')
                } else {
                  setNotice('背景 GPS 暫時無法取得定位，請確認定位服務')
                }
                return
              }
              if (location) appendLocation({
                time: location.time ?? Date.now(),
                latitude: location.latitude,
                longitude: location.longitude,
                altitude: location.altitude,
                accuracy: location.accuracy,
                speed: location.speed,
                bearing: location.bearing,
              })
            })
            if (cancelled) await BackgroundGeolocation.removeWatcher({ id: watcherId })
            else nativeWatcherId = watcherId
            return
          }
        } catch {
          if (!cancelled) setNotice('背景定位啟動失敗，改用 App 前景定位；請確認定位與通知權限')
        }
      }

      if (cancelled) return
      if (!navigator.geolocation) {
        pauseCapture('此裝置不支援 GPS 定位，軌跡已暫停')
        return
      }
      webWatchId = navigator.geolocation.watchPosition(position => appendLocation({
        time: position.timestamp,
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
        altitude: position.coords.altitude,
        accuracy: position.coords.accuracy,
        speed: position.coords.speed,
        bearing: position.coords.heading,
      }), error => {
        if (cancelled || gpsRecordingTrackIdRef.current !== trackId) return
        if (error.code === error.PERMISSION_DENIED) {
          pauseCapture('GPS 定位權限遭拒，軌跡已暫停；允許定位後可繼續記錄')
        } else {
          setNotice('目前無法取得 GPS 座標，請確認定位服務是否開啟')
        }
      }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 })
    }

    void loadGpsTrackLastPoint(trackId).then(point => {
      if (cancelled || gpsRecordingTrackIdRef.current !== trackId) return
      latestPoint = point ?? undefined
      if (latestPoint) lastGpsPointByTrack.current.set(trackId, latestPoint)
      else lastGpsPointByTrack.current.delete(trackId)
      startWatcher()
    }).catch(() => {
      pauseCapture('無法讀取軌跡最後一筆座標，已暫停定位以避免序號錯亂')
    })
    return () => {
      cancelled = true
      if (gpsRecordingTrackIdRef.current === trackId) gpsRecordingTrackIdRef.current = null
      if (webWatchId !== null) navigator.geolocation?.clearWatch(webWatchId)
      if (nativeWatcherId) void BackgroundGeolocation.removeWatcher({ id: nativeWatcherId }).catch(() => undefined)
    }
  }, [dataReady, activeTrackId])
  const knownSpecies = [...new Set([
    ...records.filter(r => !r.deletedAt).map(r => r.species),
    ...data.speciesCatalog.filter(item => item.isActive).flatMap(item => [item.commonName, item.scientificName].filter(Boolean)),
  ])].sort((a, b) => a.localeCompare(b, 'zh-TW'))
  const activeCatalog = data.speciesCatalog.filter(item => item.isActive)
  const catalogClasses = [...new Set(activeCatalog.map(item => item.className).filter(Boolean))].sort()
  const catalogOrders = [...new Set(activeCatalog.filter(item => !speciesFilters.className || item.className === speciesFilters.className).map(item => item.orderName).filter(Boolean))].sort()
  const catalogFamilies = [...new Set(activeCatalog.filter(item => (!speciesFilters.className || item.className === speciesFilters.className) && (!speciesFilters.orderName || item.orderName === speciesFilters.orderName)).map(item => item.family).filter(Boolean))].sort()
  const catalogMatches = activeCatalog.filter(item =>
    (!speciesFilters.className || item.className === speciesFilters.className) &&
    (!speciesFilters.orderName || item.orderName === speciesFilters.orderName) &&
    (!speciesFilters.family || item.family === speciesFilters.family),
  ).sort((a,b) => a.commonName.localeCompare(b.commonName, 'zh-TW'))

  async function startGpsTrack() {
    await resetGpsPointAppendFailure()
    if (!navigator.geolocation && !Capacitor.isNativePlatform()) { setNotice('此裝置不支援 GPS 定位，無法開始軌跡'); return }
    if (gpsStartPendingRef.current || activeTrack || resumableTrack) { setNotice('目前已有一條尚未完成的軌跡，請先繼續或結束它'); return }
    gpsStartPendingRef.current = true
    let backgroundNotificationGranted = false
    if (Capacitor.getPlatform() === 'android') {
      try {
        const permission = await LocalNotifications.checkPermissions()
        const result = permission.display === 'granted' ? permission : await LocalNotifications.requestPermissions()
        backgroundNotificationGranted = result.display === 'granted'
      } catch {
        backgroundNotificationGranted = false
      }
    }
    const now = new Date().toISOString()
    const track: GpsTrack = { id: createId(), name: '未命名軌跡', startedAt: now, endedAt: null, status: 'recording', createdAt: now, updatedAt: now }
    gpsRecordingTrackIdRef.current = track.id
    const nextTracks = [track, ...data.gpsTracks]
    setData(prev => ({ ...prev, gpsTracks: [track, ...prev.gpsTracks] }))
    try {
      await saveAppData({ ...data, gpsTracks: nextTracks }, { preserveGpsPoints: true })
    } catch {
      gpsRecordingTrackIdRef.current = null
      gpsStartPendingRef.current = false
      setData(prev => ({ ...prev, gpsTracks: prev.gpsTracks.filter(item => item.id !== track.id) }))
      setNotice('新軌跡無法保存到本機，未開始定位；請檢查儲存空間')
      return
    }
    setSelectedTrackId(track.id)
    setNotice(backgroundNotificationGranted
      ? '已開始 GPS 軌跡記錄；背景定位通知會持續顯示'
      : '已開始 GPS 軌跡記錄；目前僅保證 App 前景定位，若要鎖屏記錄請允許通知權限')
  }
  function pauseGpsTrack(track: GpsTrack) {
    if (gpsRecordingTrackIdRef.current === track.id) gpsRecordingTrackIdRef.current = null
    const now = new Date().toISOString()
    setData(prev => ({ ...prev, gpsTracks: prev.gpsTracks.map(item => item.id === track.id ? { ...item, status: 'paused' as const, updatedAt: now } : item) }))
    setNotice('軌跡已暫停，已記錄的座標會保留')
  }
  async function resumeGpsTrack(track: GpsTrack) {
    if (activeTrack) { setNotice('目前已有另一條軌跡正在記錄'); return }
    await resetGpsPointAppendFailure()
    let backgroundNotificationGranted = false
    if (Capacitor.getPlatform() === 'android') {
      try {
        const permission = await LocalNotifications.checkPermissions()
        const result = permission.display === 'granted' ? permission : await LocalNotifications.requestPermissions()
        backgroundNotificationGranted = result.display === 'granted'
      } catch {
        backgroundNotificationGranted = false
      }
    }
    gpsRecordingTrackIdRef.current = track.id
    setData(prev => ({ ...prev, gpsTracks: prev.gpsTracks.map(item => item.id === track.id ? { ...item, status: 'recording' as const, updatedAt: new Date().toISOString() } : item) }))
    setSelectedTrackId(track.id)
    setNotice(backgroundNotificationGranted
      ? '軌跡已繼續記錄；背景定位通知會持續顯示'
      : '軌跡已繼續記錄；目前僅保證 App 前景定位，若要鎖屏記錄請允許通知權限')
  }
  function stopGpsTrack(track: GpsTrack) {
    const name = window.prompt('請輸入這條 GPS 軌跡的名稱', track.name === '未命名軌跡' ? `軌跡 ${new Date(track.startedAt).toLocaleString('zh-TW', { hour12: false })}` : track.name)
    if (name === null) return
    if (gpsRecordingTrackIdRef.current === track.id) gpsRecordingTrackIdRef.current = null
    const now = new Date().toISOString()
    setData(prev => ({ ...prev, gpsTracks: prev.gpsTracks.map(item => item.id === track.id ? { ...item, name: name.trim() || '未命名軌跡', status: 'completed' as const, endedAt: now, updatedAt: now } : item) }))
    setSelectedTrackId(track.id)
    setNotice('GPS 軌跡已停止並保存')
  }
  function renameGpsTrack(track: GpsTrack) {
    const name = window.prompt('修改軌跡名稱', track.name)?.trim()
    if (!name) return
    setData(prev => ({ ...prev, gpsTracks: prev.gpsTracks.map(item => item.id === track.id ? { ...item, name, updatedAt: new Date().toISOString() } : item) }))
  }
  function deleteGpsTrack(track: GpsTrack) {
    if (!window.confirm(`確定刪除「${track.name}」？`)) return
    if (gpsRecordingTrackIdRef.current === track.id) gpsRecordingTrackIdRef.current = null
    const now = new Date().toISOString()
    setData(prev => ({ ...prev, gpsTracks: prev.gpsTracks.map(item => item.id === track.id ? { ...item, status: 'deleted' as const, deletedAt: now, updatedAt: now } : item) }))
    if (selectedTrackId === track.id) setSelectedTrackId('')
    setNotice('軌跡已刪除；本機保留刪除標記')
  }
  function toggleMergeTrack(track: GpsTrack) {
    if (track.status !== 'completed') return
    if (track.localPointsReleased) { setNotice('這條軌跡的座標已釋放到雲端，請先下載座標再合併'); return }
    setMergeTrackIds(prev => prev.includes(track.id)
      ? prev.filter(id => id !== track.id)
      : prev.length < 2 ? [...prev, track.id] : [prev[1], track.id])
  }
  async function mergeGpsTracks() {
    if (mergeTrackIds.length !== 2) return
    const sourceTracks = mergeTrackIds.map(id => data.gpsTracks.find(track => track.id === id))
    if (sourceTracks.some(track => !track || track.status !== 'completed')) {
      setNotice('只能合併兩條已完成的軌跡')
      setMergeTrackIds([])
      return
    }
    const tracks = sourceTracks as GpsTrack[]
    if (tracks.some(track => track.localPointsReleased)) { setNotice('已釋放座標的軌跡必須先下載，才能合併'); return }
    const defaultName = tracks.map(track => track.name).join('＋')
    const name = window.prompt('請輸入合併後的新軌跡名稱', defaultName)
    if (name === null) return
    await resetGpsPointAppendFailure()
    setNotice('正在依實際記錄時間分批合併兩條軌跡，請稍候。')
    await waitForGpsStorageIdle()
    let mergedId = ''
    let mergedTrack: GpsTrack | undefined
    const isLegacyStorage = !Capacitor.isNativePlatform() && typeof indexedDB === 'undefined'
    const mergedFallbackPoints: GpsTrackPoint[] = []
    try {
      const currentPointCounts = await loadGpsTrackPointCounts()
      const totalPoints = tracks.reduce((sum, track) => sum + (currentPointCounts.get(track.id) ?? 0), 0)
      if (!totalPoints) { setNotice('選取的軌跡沒有 GPS 座標，無法合併'); return }
      const now = new Date().toISOString()
      mergedId = createId()
      mergedTrack = {
        id: mergedId,
        name: '__LOG_TOGETHER_MERGE_PENDING__:' + (name.trim() || defaultName),
        startedAt: tracks.map(track => track.startedAt).sort()[0],
        endedAt: [...tracks.map(track => track.endedAt ?? track.startedAt)].sort().slice(-1)[0] ?? now,
        status: 'deleted',
        deletedAt: now,
        createdAt: now,
        updatedAt: now,
      }
      // Keep the destination hidden until every point batch has committed.
      await saveAppData({ ...data, gpsTracks: [mergedTrack, ...data.gpsTracks] }, { preserveGpsPoints: true })
      const states = tracks.map(track => ({
        track,
        after: null as { recordedAt: string; sequenceNo: number; id: string } | null,
        points: [] as GpsTrackPoint[],
        index: 0,
        done: false,
      }))
      const compare = (a: GpsTrackPoint, b: GpsTrackPoint) =>
        a.recordedAt.localeCompare(b.recordedAt) ||
        (a.trackId < b.trackId ? -1 : a.trackId > b.trackId ? 1 :
          a.sequenceNo - b.sequenceNo || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      let written = 0
      let outputBatch: GpsTrackPoint[] = []
      while (true) {
        for (const state of states) {
          if (state.index >= state.points.length && !state.done) {
            state.points = await loadGpsTrackPointsAfterTime(state.track.id, state.after, 1000)
            state.index = 0
            if (state.points.length) {
              const last = state.points[state.points.length - 1]
              state.after = { recordedAt: last.recordedAt, sequenceNo: last.sequenceNo, id: last.id }
              if (state.points.length < 1000) state.done = true
            } else state.done = true
          }
        }
        const available = states.filter(state => state.index < state.points.length)
        if (!available.length) break
        const nextState = available.reduce((best, state) =>
          compare(state.points[state.index], best.points[best.index]) < 0 ? state : best,
        )
        const point = nextState.points[nextState.index++]
        outputBatch.push({ ...point, id: createId(), trackId: mergedId, sequenceNo: written })
        written += 1
        if (outputBatch.length >= 1000) {
          await appendGpsTrackPoints(outputBatch)
          if (isLegacyStorage) mergedFallbackPoints.push(...outputBatch)
          outputBatch = []
        }
      }
      if (outputBatch.length) {
        await appendGpsTrackPoints(outputBatch)
        if (isLegacyStorage) mergedFallbackPoints.push(...outputBatch)
      }
      if (written !== totalPoints) {
        throw new Error(`GPS merge count mismatch: expected ${totalPoints}, wrote ${written}`)
      }
      await waitForGpsStorageIdle()
      const persistedCounts = await loadGpsTrackPointCounts()
      if ((persistedCounts.get(mergedId) ?? 0) !== written) {
        throw new Error('GPS merge destination count does not match committed point count')
      }
      const completedTrack: GpsTrack = { ...mergedTrack, name: name.trim() || defaultName, status: 'completed', deletedAt: undefined, updatedAt: new Date().toISOString() }
      const completedData = {
        ...data,
        gpsTracks: [completedTrack, ...data.gpsTracks],
        ...(isLegacyStorage ? { gpsTrackPoints: [...data.gpsTrackPoints, ...mergedFallbackPoints] } : {}),
      }
      await saveAppData(completedData, { preserveGpsPoints: true })
      const nextCounts = new Map(persistedCounts).set(mergedId, written)
      gpsPointCountsRef.current = nextCounts
      setGpsPointCounts(nextCounts)
      setData(prev => ({
        ...prev,
        gpsTracks: [completedTrack, ...prev.gpsTracks],
        ...(isLegacyStorage ? { gpsTrackPoints: [...prev.gpsTrackPoints, ...mergedFallbackPoints] } : {}),
      }))
      setGpsPointRevision(revision => revision + 1)
      setSelectedTrackId(mergedId)
      setMergeTrackIds([])
      setNotice(`已建立合併後的新軌跡（${written.toLocaleString('zh-TW')} 個座標）；原始軌跡完整保留`)
    } catch {
      if (mergedId) {
        try {
          await deleteGpsTrackPointsForTrack(mergedId)
          if (mergedTrack) {
            const failedTrack: GpsTrack = { ...mergedTrack, name: '合併未完成（已清理）', status: 'deleted', deletedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
            await saveAppData({ ...data, gpsTracks: [failedTrack, ...data.gpsTracks] }, { preserveGpsPoints: true })
          }
        } catch {
          setNotice('合併未完成，且自動清理新軌跡失敗；原始兩條軌跡仍保留，請先匯出完整備份')
          return
        }
      }
      setNotice('合併未完成；已清理新軌跡的部分座標，原始軌跡完整保留')
    }
  }

  async function exportGpsTrack(track: GpsTrack, format: 'gpx' | 'kml') {
    const pointCount = gpsPointCounts.get(track.id) ?? 0
    if (track.localPointsReleased) { setNotice('這條軌跡的座標尚未完整下載，請先下載完成再匯出'); return }
    if (!pointCount) { setNotice(track.localPointsReleased ? '這條軌跡的座標已釋放到雲端，請先下載座標再匯出' : '這條軌跡沒有 GPS 座標，無法匯出'); return }
    setNotice(`正在分批匯出 ${pointCount.toLocaleString('zh-TW')} 個 GPS 座標…`)
    const parts: BlobPart[] = []
    parts.push(format === 'gpx'
      ? `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="LOG TOGETHER" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>${xmlEscape(track.name)}</name><trkseg>`
      : `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${xmlEscape(track.name)}</name><Placemark><LineString><tessellate>1</tessellate><coordinates>`)
    try {
      const pageSize = 2000
      let offset = 0
      let afterSequenceNo = -1
      let afterPointId = ''
      while (offset < pointCount) {
        const points = await loadGpsTrackPointsAfter(track.id, afterSequenceNo, pageSize, afterPointId)
        if (!points.length) throw new Error('GPS point page missing')
        let chunk = ''
        for (let index = 0; index < points.length; index += 1) {
          const point = points[index]
          const globalIndex = offset + index
          if (format === 'gpx') {
            chunk += `<trkpt lat="${point.latitude}" lon="${point.longitude}">${point.altitudeM === null ? '' : `<ele>${point.altitudeM}</ele>`}<time>${xmlEscape(point.recordedAt)}</time></trkpt>`
          } else {
            if (globalIndex > 0) chunk += ' '
            chunk += `${point.longitude},${point.latitude}${point.altitudeM === null ? '' : `,${point.altitudeM}`}`
          }
        }
        parts.push(chunk)
        offset += points.length
        afterSequenceNo = points[points.length - 1].sequenceNo
        afterPointId = points[points.length - 1].id
      }
      parts.push(format === 'gpx' ? '</trkseg></trk></gpx>' : '</coordinates></LineString></Placemark></Document></kml>')
      const url = URL.createObjectURL(new Blob(parts, { type: 'application/xml;charset=utf-8' }))
      const link = document.createElement('a')
      link.href = url; link.download = `${track.name.replace(/[\\/:*?"<>|]/g, '_')}.${format}`; link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      setNotice(`${format.toUpperCase()} 軌跡檔已產生（${offset.toLocaleString('zh-TW')} 個座標）`)
    } catch {
      setNotice('軌跡匯出未完成；原始座標仍保留在本機，請稍後重試')
    }
  }
  async function exportLocalBackup() {
    await waitForGpsStorageIdle()
    const backupProjects = data.projects.filter(hasProjectAccess)
    const backupProjectIds = new Set(backupProjects.map(project => project.id))
    const backupRecords = data.records.filter(record => backupProjectIds.has(record.projectId))
    const backupRecordIds = new Set(backupRecords.map(record => record.id))
    const backupData = structuredClone({
      ...data,
      projects: backupProjects,
      records: backupRecords,
      photos: data.photos.filter(photo => backupRecordIds.has(photo.observationId)),
      recordHistory: data.recordHistory.filter(history => backupRecordIds.has(history.recordId)),
      gpsTracks: data.gpsTracks.filter(track => !isGpsMergePending(track)),
      gpsTrackPoints: [],
    })
    setNotice('正在逐批讀取所有 GPS 座標並建立完整備份，請勿關閉程式。')
    try {
      const cutoffs = await Promise.all(backupData.gpsTracks.map(track => loadGpsTrackLastPoint(track.id)))
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
      const exportedAt = new Date().toISOString()
      const serializedAppData = JSON.stringify(backupData)
      const gpsField = '"gpsTrackPoints":[]'
      const gpsFieldIndex = serializedAppData.lastIndexOf(gpsField)
      if (gpsFieldIndex < 0) throw new Error('GPS backup field is missing')
      const prefix = serializedAppData.slice(0, gpsFieldIndex) + '"gpsTrackPoints":['
      const suffix = serializedAppData.slice(gpsFieldIndex + gpsField.length)
      const parts: BlobPart[] = [
        `{"format":"LOG_TOGETHER_LOCAL_BACKUP","formatVersion":1,"exportedAt":${JSON.stringify(exportedAt)},"appData":${prefix}`,
      ]
      let firstPoint = true
      let exportedPointCount = 0
      const tracks = [...backupData.gpsTracks].sort((a, b) => a.id.localeCompare(b.id))
      for (let trackIndex = 0; trackIndex < tracks.length; trackIndex += 1) {
        const track = tracks[trackIndex]
        const cutoff = cutoffs[backupData.gpsTracks.findIndex(item => item.id === track.id)]
        if (!cutoff) continue
        let afterSequenceNo = -1
        let afterPointId = ''
        while (afterSequenceNo < cutoff.sequenceNo || (afterSequenceNo === cutoff.sequenceNo && afterPointId < cutoff.id)) {
          const page = await loadGpsTrackPointsAfter(track.id, afterSequenceNo, 2000, afterPointId)
          if (!page.length) throw new Error('GPS backup point page missing before track cutoff')
          const included = page.filter(point => point.sequenceNo < cutoff.sequenceNo ||
            (point.sequenceNo === cutoff.sequenceNo && point.id.localeCompare(cutoff.id) <= 0))
          if (included.length) {
            const chunk = included.map(point => JSON.stringify(point)).join(',')
            parts.push((firstPoint ? '' : ',') + chunk)
            firstPoint = false
            exportedPointCount += included.length
          }
          const last = page[page.length - 1]
          const reachedCutoff = last.sequenceNo > cutoff.sequenceNo ||
            (last.sequenceNo === cutoff.sequenceNo && last.id >= cutoff.id)
          if (reachedCutoff) break
          if (page.length < 2000) throw new Error('GPS backup ended before the saved track cutoff')
          afterSequenceNo = last.sequenceNo
          afterPointId = last.id
        }
      }
      parts.push(']' + suffix + '}')
      const blob = new Blob(parts, { type: 'application/json;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `LOG_TOGETHER_本機完整備份_${timestamp}.json`
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      setNotice(`本機完整備份已匯出，包含 ${exportedPointCount.toLocaleString('zh-TW')} 個 GPS 座標；請將備份檔另存到安全位置`)
    } catch {
      setNotice('完整備份未完成；原始資料仍保留在本機，請稍後重試')
    }
  }

  async function importLocalBackup(file?: File) {
    if (!file) return
    try {
      const parsed: unknown = JSON.parse(await file.text())
      if (!parsed || typeof parsed !== 'object') throw new Error('invalid')
      const envelope = parsed as { format?: unknown; formatVersion?: unknown; appData?: unknown }
      if (envelope.format !== 'LOG_TOGETHER_LOCAL_BACKUP' || envelope.formatVersion !== 1 || !envelope.appData || typeof envelope.appData !== 'object') throw new Error('invalid')
      const candidate = envelope.appData as Partial<AppData>
      const arrayFields: (keyof AppData)[] = ['projects', 'records', 'photos', 'recordHistory', 'attendanceEvents', 'gpsTracks', 'gpsTrackPoints', 'speciesCatalog', 'habitats', 'behaviors']
      if (candidate.version !== 3 || arrayFields.some(key => !Array.isArray(candidate[key]))) throw new Error('invalid')

      const projects = candidate.projects!
      const records = candidate.records!
      const photos = candidate.photos!
      const histories = candidate.recordHistory!
      const attendance = candidate.attendanceEvents!
      const tracks = candidate.gpsTracks!
      const points = candidate.gpsTrackPoints!
      const species = candidate.speciesCatalog!
      if (!hasUniqueIds(projects) || !hasUniqueIds(records) || !hasUniqueIds(photos) || !hasUniqueIds(histories) || !hasUniqueIds(attendance) || !hasUniqueIds(tracks) || !hasUniqueIds(points) || !hasUniqueIds(species)) throw new Error('invalid')
      if (!projects.every(project => typeof project.name === 'string' && Array.isArray(project.zones) && Array.isArray(project.members) && hasUniqueIds(project.zones))) throw new Error('invalid')
      // Zone IDs are global relational primary keys, not scoped to one project.
      if (!hasUniqueIds(projects.flatMap(project => project.zones))) throw new Error('invalid')
      const projectIds = new Set(projects.map(project => project.id))
      const zoneProjectById = new Map(projects.flatMap(project => project.zones.map(zone => [zone.id, project.id] as const)))
      const recordIds = new Set(records.map(record => record.id))
      const trackIds = new Set(tracks.map(track => track.id))
      if (!records.every(record => projectIds.has(record.projectId) && zoneProjectById.get(record.zoneId) === record.projectId && typeof record.species === 'string' && Number.isInteger(record.count) && record.count > 0 && typeof record.surveyDate === 'string' && /^\\d{4}-\\d{2}-\\d{2}$/.test(record.surveyDate) && typeof record.surveyTime === 'string' && /^\\d{2}:\\d{2}$/.test(record.surveyTime))) throw new Error('invalid')
      if (!photos.every(photo => recordIds.has(photo.observationId) && typeof photo.localUri === 'string' && typeof photo.mimeType === 'string')) throw new Error('invalid')
      if (!histories.every(history => recordIds.has(history.recordId) && typeof history.changedAt === 'string' && history.before && history.after)) throw new Error('invalid')
      if (!attendance.every(event => (event.eventType === 'clock_in' || event.eventType === 'clock_out') && typeof event.recordedAt === 'string' && Number.isFinite(new Date(event.recordedAt).getTime()))) throw new Error('invalid')
      if (!tracks.every(track =>
        typeof track.name === 'string' &&
        typeof track.startedAt === 'string' && Number.isFinite(new Date(track.startedAt).getTime()) &&
        (track.endedAt === null || (typeof track.endedAt === 'string' && Number.isFinite(new Date(track.endedAt).getTime()) && track.endedAt >= track.startedAt)) &&
        typeof track.createdAt === 'string' && Number.isFinite(new Date(track.createdAt).getTime()) &&
        typeof track.updatedAt === 'string' && Number.isFinite(new Date(track.updatedAt).getTime()) &&
        ['recording', 'paused', 'completed', 'deleted'].includes(track.status))) throw new Error('invalid')
      const pointSequences = new Set<string>()
      if (!points.every(point => {
        if (!trackIds.has(point.trackId) ||
          !Number.isSafeInteger(point.sequenceNo) || point.sequenceNo < 0 ||
          !Number.isFinite(point.latitude) || point.latitude < -90 || point.latitude > 90 ||
          !Number.isFinite(point.longitude) || point.longitude < -180 || point.longitude > 180 ||
          typeof point.recordedAt !== 'string' || !Number.isFinite(new Date(point.recordedAt).getTime()) ||
          (point.altitudeM !== null && !Number.isFinite(point.altitudeM)) ||
          (point.accuracyM !== null && (!Number.isFinite(point.accuracyM) || point.accuracyM < 0)) ||
          (point.speedMps !== null && (!Number.isFinite(point.speedMps) || point.speedMps < 0)) ||
          (point.headingDegrees !== null && (!Number.isFinite(point.headingDegrees) || point.headingDegrees < 0 || point.headingDegrees >= 360))) return false
        const sequenceKey = `${point.trackId}:${point.sequenceNo}`
        if (pointSequences.has(sequenceKey)) return false
        pointSequences.add(sequenceKey)
        return true
      })) throw new Error('invalid')
      if (!species.every(item => typeof item.commonName === 'string' && typeof item.scientificName === 'string')) throw new Error('invalid')
      if (!candidate.habitats!.every(item => typeof item === 'string') || !candidate.behaviors!.every(item => typeof item === 'string')) throw new Error('invalid')

      if (!window.confirm('備份檔格式與資料關聯檢查通過。還原會取代這台裝置目前的所有本機資料，包含案件、紀錄、照片、打卡及 GPS 軌跡。建議先匯出目前資料備份。確定要繼續嗎？')) return
      setNotice('正在驗證並保存備份資料，請勿關閉程式。')
      // Restoring a backup must never silently restart location tracking.
      // Any track that was recording when the backup was made resumes paused
      // and requires an explicit user action to collect new coordinates.
      const restoreData: AppData = {
        ...(candidate as AppData),
        gpsTracks: (candidate.gpsTracks as GpsTrack[]).map(track => track.status === 'recording'
          ? { ...track, status: 'paused' as const, updatedAt: new Date().toISOString() }
          : track),
      }
      await saveAppData(restoreData)
      const loadedRestored = await loadAppData({ includeGpsTrackPoints: false })
      const pendingMergeIds = new Set(loadedRestored.gpsTracks.filter(isGpsMergePending).map(track => track.id))
      const restoredTracks = await recoverInterruptedGpsMerges(loadedRestored.gpsTracks)
      const restored = {
        ...loadedRestored,
        gpsTracks: restoredTracks,
        gpsTrackPoints: loadedRestored.gpsTrackPoints.filter(point => !pendingMergeIds.has(point.trackId)),
      }
      const restoredCounts = await loadGpsTrackPointCounts()
      await resetGpsPointAppendFailure()
      gpsPointCountsRef.current = restoredCounts
      gpsPointsByTrack.current = new Map()
      gpsRecentPointsByTrack.current = new Map()
      gpsSampleStrideByTrack.current = new Map()
      gpsBoundsByTrack.current = new Map()
      lastGpsPointByTrack.current = new Map()
      setGpsPointCounts(restoredCounts)
      setData(restored)
      setGpsPointRevision(revision => revision + 1)
      setDataLoadFailed(false)
      setDataReady(true)
      setNotice('備份還原完成，資料已保存到本機')
    } catch {
      setNotice('備份檔無法讀取、資料關聯錯誤或保存失敗；原有畫面資料未被取代，請檢查備份檔')
    }
  }

  async function loadProjectExportData(project: Project) {
    const latest = await loadAppData({ includeGpsTrackPoints: false })
    const latestProject = latest.projects.find(item => item.id === project.id) ?? project
    if (latestProject.localDataReleased) {
      if (!profile || offline) throw new Error('此案件的歷史資料目前只保存在雲端，請連線後再下載案件資料。')
      const remote = await downloadSupabaseProject(latestProject.remoteId ?? latestProject.id)
      return { project: remote.project, records: remote.records, photos: remote.photos }
    }
    return { project: latestProject, records: latest.records, photos: latest.photos }
  }

  function buildProjectExport(project: Project, sourceRecords: SurveyRecord[], sourcePhotos: ObservationPhoto[]) {
    const projectZones = [...project.zones].sort((a, b) => a.sortOrder - b.sortOrder)
    const zoneOrder = new Map(projectZones.map((zone, index) => [zone.id, index]))
    const projectRecords = sourceRecords
      .filter(record => record.projectId === project.id && !record.deletedAt)
      .slice()
      .sort((a, b) => (zoneOrder.get(a.zoneId) ?? Number.MAX_SAFE_INTEGER) - (zoneOrder.get(b.zoneId) ?? Number.MAX_SAFE_INTEGER))
    const recordRows: XlsxCell[][] = [
      ['物種名稱', '數量', '分區', '紀錄日期', '座標', '棲地', '行為', '高度', '方向', '案件名稱'],
      ...projectRecords.map(record => {
        const zone = projectZones.find(item => item.id === record.zoneId)
        const coordinates = record.latitude !== null && record.latitude !== undefined
          && record.longitude !== null && record.longitude !== undefined
          ? `${record.latitude.toFixed(6)}, ${record.longitude.toFixed(6)}`
          : ''
        const height = record.altitudeRange || (record.altitudeM !== null && record.altitudeM !== undefined ? record.altitudeM : '')
        return [record.species, record.count, zone?.name ?? '', record.surveyDate, coordinates, record.habitat, record.behavior, height, record.direction ?? '', project.name]
      }),
    ]
    const surveyDates = projectRecords.map(record => record.surveyDate).filter(Boolean).sort()
    const infoRows: XlsxCell[][] = [
      ['案件資訊', '內容'],
      ['案件名稱', project.name],
      ['案件狀態', project.status],
      ['案件成員', (project.members ?? []).join('、')],
      ['案件日期範圍', project.startDate === project.endDate ? project.startDate : `${project.startDate} ～ ${project.endDate}`],
      ['實際紀錄日期範圍', surveyDates.length ? (surveyDates[0] === surveyDates[surveyDates.length - 1] ? surveyDates[0] : `${surveyDates[0]} ～ ${surveyDates[surveyDates.length - 1]}`) : '尚無調查紀錄'],
      ['分區清單', projectZones.map(zone => zone.name).join('、')],
      ['有效調查紀錄筆數', projectRecords.length],
    ]
    const sheets = [
      { name: '調查紀錄', rows: recordRows },
      { name: '案件資訊', rows: infoRows },
    ]
    const metadata = {
      caseName: project.name,
      status: project.status,
      members: project.members ?? [],
      startDate: project.startDate,
      endDate: project.endDate,
      surveyDates: [...new Set(surveyDates)],
      zones: projectZones.map(zone => ({ id: zone.id, name: zone.name })),
      validRecordCount: projectRecords.length,
    }
    return { sheets, projectRecords, metadata, photos: sourcePhotos.filter(photo => projectRecords.some(record => record.id === photo.observationId)) }
  }

  async function exportProjectExcel(project: Project) {
    if (storageBusyProjectId) return
    setStorageBusyProjectId(project.id)
    try {
      const source = await loadProjectExportData(project)
      const bundle = buildProjectExport(source.project, source.records, source.photos)
      const safeName = source.project.name.replace(/[\\\\/?%*:|"<>]/g, '_').trim() || '案件'
      downloadXlsx(bundle.sheets, `${safeName}_調查紀錄.xlsx`)
      setNotice(`已匯出「${source.project.name}」：${bundle.projectRecords.length} 筆調查紀錄。`)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '案件 Excel 匯出失敗')
    } finally {
      setStorageBusyProjectId('')
    }
  }

  async function exportProjectZip(project: Project) {
    if (storageBusyProjectId) return
    setStorageBusyProjectId(project.id)
    try {
      const source = await loadProjectExportData(project)
      const bundle = buildProjectExport(source.project, source.records, source.photos)
      const safeName = source.project.name.replace(/[\\\\/?%*:|"<>]/g, '_').trim() || '案件'
      const files: { path: string; data: Uint8Array }[] = [
        { path: '案件資訊.json', data: new TextEncoder().encode(JSON.stringify(bundle.metadata, null, 2)) },
        { path: `${safeName}_調查紀錄.xlsx`, data: createXlsxBytes(bundle.sheets) },
      ]
      for (const photo of bundle.photos) {
        if (!photo.localUri) throw new Error(`照片 ${photo.id} 尚未下載到本機，請先下載案件歷史資料後再完整下載。`)
        const response = await fetch(photo.localUri)
        if (!response.ok) throw new Error(`照片 ${photo.id} 讀取失敗，ZIP 未建立完成。`)
        const bytes = new Uint8Array(await response.arrayBuffer())
        files.push({ path: `照片/${photo.observationId}/${photo.id}.jpg`, data: bytes })
      }
      downloadZip(files, `${safeName}_完整下載.zip`)
      setNotice(`已建立「${source.project.name}」完整下載：${bundle.projectRecords.length} 筆紀錄、${bundle.photos.length} 張照片；GPS 軌跡不包含在案件下載中。`)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '案件完整下載失敗；本機與雲端原始資料未變更')
    } finally {
      setStorageBusyProjectId('')
    }
  }

  async function exportWorkbook(source: 'history' | 'attendance') {
    const exportedRecords = filteredHistoryRecords
    const exportedAttendance = filteredAttendanceEvents
    if (source === 'history' && !exportedRecords.length) { setNotice('目前篩選範圍沒有調查紀錄'); return }
    if (source === 'attendance' && !exportedAttendance.length) { setNotice('目前篩選範圍沒有打卡紀錄'); return }
    const recordRows: XlsxCell[][] = [
      ['案件', '分區', '物種中文名／記錄名稱', '學名', '數量', '調查日期', '調查時間', '緯度', '經度', 'GPS 精度（公尺）', '飛行海拔（公尺）', '飛行方向', '棲地', '行為', '備註', '照片張數', '紀錄 ID'],
      ...exportedRecords.map(record => {
        const project = projects.find(item => item.id === record.projectId)
        const zone = project?.zones.find(item => item.id === record.zoneId)
        const species = data.speciesCatalog.find(item => item.commonName === record.species || item.scientificName.toLocaleLowerCase() === record.species.toLocaleLowerCase())
        return [project?.name ?? '', zone?.name ?? '', record.species, species?.scientificName ?? '', record.count, record.surveyDate, record.surveyTime, record.latitude, record.longitude, record.gpsAccuracyM, record.altitudeM, record.direction ?? '', record.habitat, record.behavior, record.notes, data.photos.filter(photo => photo.observationId === record.id).length, record.id]
      }),
    ]
    const speciesTotals = Object.entries(exportedRecords.reduce<Record<string, { records: number; count: number; scientificName: string }>>((totals, record) => {
      const key = record.species.trim() || '未命名物種'
      const species = data.speciesCatalog.find(item => item.commonName === key || item.scientificName.toLocaleLowerCase() === key.toLocaleLowerCase())
      const item = totals[key] ?? { records: 0, count: 0, scientificName: species?.scientificName ?? '' }
      item.records += 1
      item.count += Number.isFinite(record.count) && record.count > 0 ? record.count : 0
      totals[key] = item
      return totals
    }, {})).map(([name, stats]) => ({ name, ...stats })).sort((a, b) => b.count - a.count)
    const attendanceRows: XlsxCell[][] = [
      ['日期', '時間', '打卡類型', '緯度', '經度', 'GPS 精度（公尺）', '同步狀態', '紀錄 ID'],
      ...exportedAttendance.map(event => {
        const date = new Date(event.recordedAt)
        return [date.toLocaleDateString('sv-SE'), date.toLocaleTimeString('zh-TW', { hour12: false }), event.eventType === 'clock_in' ? '上班' : '下班', event.latitude, event.longitude, event.accuracyM, event.syncStatus === 'pending' ? '待同步' : event.syncStatus === 'synced' ? '已同步' : '同步失敗', event.id]
      }),
    ]
    const projectRows: XlsxCell[][] = [
      ['案件', '案件狀態', '分區數', '調查紀錄筆數', '成員'],
      ...projects.map(project => [project.name, project.status, project.zones.length, data.records.filter(record => !record.deletedAt && record.projectId === project.id).length, (project.members ?? []).join('、')]),
    ]
    const visibleTracks = data.gpsTracks
      .filter(track => track.status !== 'deleted' && !track.deletedAt)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    const visibleTrackNames = new Map<string, string>()
    for (const track of visibleTracks) visibleTrackNames.set(track.id, track.name)
    let exportedTrackPoints: GpsTrackPoint[]
    try {
      exportedTrackPoints = await loadAllGpsTrackPoints(visibleTracks)
    } catch {
      setNotice('完整 Excel 匯出讀取 GPS 座標失敗；本機原始資料未受影響')
      return
    }
    const exportedTrackPointCounts = gpsPointCounts
    const trackRows: XlsxCell[][] = [
      ['軌跡名稱', '開始時間', '結束時間', '狀態', '座標點數', '建立時間', '軌跡 ID'],
      ...visibleTracks.map(track => [track.name, track.startedAt, track.endedAt ?? '', track.status === 'completed' ? '已完成' : track.status === 'paused' ? '已暫停' : '記錄中', exportedTrackPointCounts.get(track.id) ?? 0, track.createdAt, track.id]),
    ]
    const trackPointRows: XlsxCell[][] = [
      ['軌跡名稱', '序號', '記錄時間', '緯度', '經度', '海拔（公尺）', '精度（公尺）', '速度（m/s）', '方向（度）'],
      ...exportedTrackPoints.sort((a, b) => a.recordedAt.localeCompare(b.recordedAt)).map(point => [visibleTrackNames.get(point.trackId) ?? '', point.sequenceNo, point.recordedAt, point.latitude, point.longitude, point.altitudeM, point.accuracyM, point.speedMps, point.headingDegrees]),
    ]
    const photoRows: XlsxCell[][] = [
      ['物種紀錄', '照片格式', '檔案大小（KB）', '加入時間', '照片 ID'],
      ...data.photos.filter(photo => exportedRecords.some(record => record.id === photo.observationId)).map(photo => [exportedRecords.find(record => record.id === photo.observationId)?.species ?? '', photo.mimeType, Math.round(photo.fileSizeBytes / 1024), photo.createdAt, photo.id]),
    ]
    downloadXlsx([
      { name: '調查紀錄', rows: recordRows },
      { name: '物種統計', rows: [['物種', '學名', '紀錄筆數', '個體數量'], ...speciesTotals.map(item => [item.name, item.scientificName, item.records, item.count] as XlsxCell[])] },
      { name: '案件統計', rows: projectRows },
      { name: '打卡紀錄', rows: attendanceRows },
      { name: 'GPS軌跡清單', rows: trackRows },
      { name: 'GPS軌跡座標', rows: trackPointRows },
      { name: '照片清單', rows: photoRows },
    ], 'LOG_TOGETHER_完整資料_' + todayISO() + '.xlsx')
    setNotice('已產生正式 XLSX 活頁簿，共 7 個工作表；調查紀錄 ' + exportedRecords.length + ' 筆、打卡 ' + exportedAttendance.length + ' 筆')
  }

  async function refreshAdminProjects() {
    if (!profile || offline || !isAdmin) { setNotice('只有連線中的行政管理員或系統管理員可以查看全平台案件'); return }
    setAdminProjectsLoading(true)
    try {
      const allProjects = await listAdminProjects()
      setAdminProjects(allProjects)
      setNotice('已載入全平台 ' + allProjects.length + ' 個案件及參與成員清單。')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '讀取全平台案件失敗')
    } finally { setAdminProjectsLoading(false) }
  }

  async function exportAdminProjectExcel(project: Project) {
    if (!isAdmin || storageBusyProjectId) return
    setStorageBusyProjectId(project.id)
    try {
      const source = await loadAdminProjectExport(project.id)
      const bundle = buildProjectExport(source.project, source.records, source.photos)
      const safeName = source.project.name.replace(/[\\\\/?%*:|"<>]/g, '_').trim() || '案件'
      downloadXlsx(bundle.sheets, safeName + '_調查紀錄.xlsx')
      setNotice('已匯出「' + source.project.name + '」：' + bundle.projectRecords.length + ' 筆調查紀錄。')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '案件 Excel 匯出失敗')
    } finally { setStorageBusyProjectId('') }
  }

  async function exportAdminProjectZip(project: Project) {
    if (!isAdmin || storageBusyProjectId) return
    setStorageBusyProjectId(project.id)
    try {
      const source = await loadAdminProjectExport(project.id)
      const bundle = buildProjectExport(source.project, source.records, source.photos)
      const safeName = source.project.name.replace(/[\\\\/?%*:|"<>]/g, '_').trim() || '案件'
      const files: { path: string; data: Uint8Array }[] = [
        { path: '案件資訊.json', data: new TextEncoder().encode(JSON.stringify(bundle.metadata, null, 2)) },
        { path: safeName + '_調查紀錄.xlsx', data: createXlsxBytes(bundle.sheets) },
      ]
      for (const photo of bundle.photos) {
        if (!photo.localUri) throw new Error('照片 ' + photo.id + ' 缺少雲端下載連結，ZIP 未建立。')
        const response = await fetch(photo.localUri)
        if (!response.ok) throw new Error('照片 ' + photo.id + ' 下載失敗，ZIP 未建立完成。')
        files.push({ path: '照片/' + photo.observationId + '/' + photo.id + '.jpg', data: new Uint8Array(await response.arrayBuffer()) })
      }
      downloadZip(files, safeName + '_完整下載.zip')
      setNotice('已建立「' + source.project.name + '」完整下載：' + bundle.projectRecords.length + ' 筆紀錄、' + bundle.photos.length + ' 張照片。')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '案件完整下載失敗；雲端原始資料未變更')
    } finally { setStorageBusyProjectId('') }
  }

  async function refreshAdminGpsTracks() {
    if (!profile || offline || !isAdmin) { setNotice('只有連線中的行政管理員或系統管理員可以下載全體 GPS 軌跡'); return }
    setAdminGpsTracksLoading(true)
    try {
      const tracks = await listAdminGpsTracks()
      setAdminGpsTracks(tracks)
      setAdminGpsSelectedUserId('')
      setAdminGpsSelectedTrackIds([])
      setNotice(tracks.length ? `已載入雲端全部 ${tracks.length} 條 GPS 軌跡清單。請先選擇使用者。` : '雲端目前沒有可下載的 GPS 軌跡。')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '讀取全體 GPS 軌跡清單失敗')
    } finally { setAdminGpsTracksLoading(false) }
  }

  async function exportSelectedAdminGpsTracks() {
    if (!profile || offline || !isAdmin || adminGpsExporting) return
    if (!adminGpsSelectedUserId) { setNotice('請先選擇使用者'); return }
    const selectedTracks = adminGpsTracks.filter(track =>
      track.creatorUserId === adminGpsSelectedUserId && adminGpsSelectedTrackIds.includes(track.id)
    )
    if (!selectedTracks.length) { setNotice('請至少選擇一條要下載的 GPS 軌跡'); return }
    const ownerNickname = selectedTracks[0].ownerNickname
    const format = adminGpsFormat
    if (!window.confirm(`即將下載 ${ownerNickname} 的 ${selectedTracks.length} 條 GPS 軌跡，格式為 ${format.toUpperCase()}。只會產生下載檔，不會將他人的軌跡加入你的個人列表，也不會顯示地圖或座標點。確定繼續？`)) return
    setAdminGpsExporting(true)
    const files: { path: string; data: Uint8Array }[] = []
    let exported = 0
    let totalPoints = 0
    const safe = (value: string) => value.replace(/[\\\\/:*?"<>|]/g, '_').trim() || '未命名'
    try {
      for (const track of selectedTracks) {
        let offset = 0
        let pointCount = 0
        const parts: string[] = [format === 'gpx'
          ? `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="LOG TOGETHER" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>${xmlEscape(track.name)}</name><trkseg>`
          : `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${xmlEscape(track.name)}</name><Placemark><LineString><tessellate>1</tessellate><coordinates>`]
        while (true) {
          const points = await loadAdminGpsTrackPoints(track.id, offset)
          if (!points.length) break
          for (const point of points) {
            if (format === 'gpx') {
              parts.push(`<trkpt lat="${point.latitude}" lon="${point.longitude}">${point.altitudeM === null ? '' : `<ele>${point.altitudeM}</ele>`}<time>${xmlEscape(point.recordedAt)}</time></trkpt>`)
            } else {
              parts.push(`${point.longitude},${point.latitude}${point.altitudeM === null ? '' : `,${point.altitudeM}`} `)
            }
          }
          pointCount += points.length
          offset += points.length
          if (points.length < 1000) break
        }
        if (!pointCount) continue
        parts.push(format === 'gpx' ? '</trkseg></trk></gpx>' : '</coordinates></LineString></Placemark></Document></kml>')
        const base = safe(track.name) + '_' + track.id.slice(0, 8)
        files.push({ path: `${safe(ownerNickname)}/${base}.${format}`, data: new TextEncoder().encode(parts.join('')) })
        exported += 1
        totalPoints += pointCount
        setNotice(`正在下載所選 GPS 軌跡：已完成 ${exported}/${selectedTracks.length} 條。`)
      }
      if (!files.length) { setNotice('所選軌跡目前都沒有 GPS 座標，沒有建立下載檔。'); return }
      downloadZip(files, `LOG_TOGETHER_${safe(ownerNickname)}_GPS軌跡_${format.toUpperCase()}_${todayISO()}.zip`)
      setNotice(`已建立 ${ownerNickname} 的 ${format.toUpperCase()} 軌跡下載檔：${exported} 條軌跡、${totalPoints.toLocaleString('zh-TW')} 個座標。`)
    } catch (error) {
      setNotice(error instanceof Error ? `GPS 軌跡下載未完成：${error.message}。雲端原始資料未變更。` : 'GPS 軌跡下載未完成；雲端原始資料未變更')
    } finally { setAdminGpsExporting(false) }
  }

  async function recordAttendance() {
    if (checkinSubmitting) return
    setCheckinSubmitting(true)
    try {
      const eventType: 'clock_in' | 'clock_out' = isCurrentlyCheckedIn ? 'clock_out' : 'clock_in'
      const recordedAt = new Date().toISOString()
      let position: { latitude: number; longitude: number; accuracyM: number } | null = null
      if (navigator.geolocation) {
        position = await new Promise(resolve => {
          navigator.geolocation.getCurrentPosition(
            value => resolve({ latitude: value.coords.latitude, longitude: value.coords.longitude, accuracyM: value.coords.accuracy }),
            () => resolve(null),
            { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
          )
        })
      }
      const sequence = nextActivitySequence()
      const event = { id: createId(), ...sequence, eventType, recordedAt, latitude: position?.latitude ?? null, longitude: position?.longitude ?? null, accuracyM: position?.accuracyM ?? null, syncStatus: 'pending' as const }
      setData(prev => ({ ...prev, attendanceEvents: [event, ...prev.attendanceEvents] }))
      setNotice(position ? (eventType === 'clock_in' ? '上班打卡完成，已記錄 GPS' : '下班打卡完成，已記錄 GPS') : (eventType === 'clock_in' ? '上班打卡完成（未取得 GPS 座標）' : '下班打卡完成（未取得 GPS 座標）'))
    } catch {
      setNotice('打卡處理失敗，沒有新增紀錄；請稍後再試')
    } finally {
      setCheckinSubmitting(false)
    }
  }
  function goToProject(project: Project) {
    setSelectedProjectId(project.id)
    const firstZone = [...project.zones].sort((a, b) => a.sortOrder - b.sortOrder)[0]
    setSelectedZoneId(firstZone?.id ?? '')
    setPage('zones')
  }
  function openNewProject() {
    setEditingProjectId(null)
    setProjectDraft({ name: '', description: '' })
    setPage('projects')
    setProjectForm(true)
  }
  function saveProject() {
    if (editingProjectId) {
      const target = projects.find(project => project.id === editingProjectId)
      if (target && !canManageProject(target)) { setNotice('只有案件建立者或案件管理員可以修改案件'); return }

      const existing = projects.find(project => project.id === editingProjectId)
      if (!existing || existing.status === '已完成' || existing.archivedAt) { setNotice('案件已完成或封存，請先重新開放或還原後再修改'); return }
    }
    const name = projectDraft.name.trim()
    if (!name) { setNotice('請輸入案件名稱'); return }
    const existingProject = editingProjectId ? projects.find(project => project.id === editingProjectId) : undefined
    const dateRange = parseProjectDateRange(name) ?? {
      startDate: existingProject?.startDate ?? todayISO(),
      endDate: existingProject?.endDate ?? existingProject?.startDate ?? todayISO(),
    }
    if (editingProjectId) {
      setData(prev => ({ ...prev, projects: prev.projects.map(p => p.id === editingProjectId ? { ...p, name, description: projectDraft.description, ...dateRange } : p) }))
      setNotice('案件資料已更新')
    } else {
      const firstZone: Zone = { id: createId(), name: '主要調查區', sortOrder: 0 }
      const project: Project = { id: createId(), ...dateRange, ...projectDraft, name, status: '進行中', zones: [firstZone], members: profile ? [profile.nickname] : ['目前使用者'], ...(profile ? { creatorUserId: profile.userId, memberAccounts: [{ userId: profile.userId, nickname: profile.nickname, role: 'owner' as const }] } : {}), syncStatus: 'local', createdAt: new Date().toISOString() }
      setData(prev => ({ ...prev, projects: [project, ...prev.projects] }))
      setSelectedProjectId(project.id); setSelectedZoneId(firstZone.id); setNotice('案件已建立')
    }
    setProjectForm(false)
  }
  function editProject(project: Project) {
    if (!canManageProject(project)) { setNotice('只有案件建立者或案件管理員可以修改案件'); return }
    if (project.status === '已完成' || project.archivedAt) { setNotice('案件已完成或封存，請先重新開放或還原後再修改'); return }
    setEditingProjectId(project.id)
    setProjectDraft({ name: project.name, description: project.description })
    setProjectForm(true)
  }
  function toggleProjectStatus(project: Project) {
    if (!canManageProject(project)) { setNotice('只有案件建立者或案件管理員可以變更案件狀態'); return }
    if (project.archivedAt) { setNotice('請先還原封存案件'); return }
    const status = project.status === '進行中' ? '已完成' : '進行中'
    setData(prev => ({ ...prev, projects: prev.projects.map(p => p.id === project.id ? { ...p, status } : p) }))
    setNotice(status === '已完成' ? '案件已標記為完成，資料仍保留' : '案件已重新開放')
  }
  function archiveProject(project: Project) {
    if (!canManageProject(project)) { setNotice('只有案件建立者或案件管理員可以封存案件'); return }
    if (project.status !== '已完成') { setNotice('請先將案件標記為完成，再封存'); return }
    if (!window.confirm(`確定封存「${project.name}」？封存後會從一般案件列表隱藏，所有調查資料仍會保留。`)) return
    const archivedAt = new Date().toISOString()
    setData(prev => ({ ...prev, projects: prev.projects.map(item => item.id === project.id ? { ...item, archivedAt } : item) }))
    if (selectedProjectId === project.id) { setSelectedProjectId(''); setSelectedZoneId('') }
    setNotice('案件已封存；可在「已封存案件」中還原')
  }
  function restoreProject(project: Project) {
    if (!canManageProject(project)) { setNotice('只有案件建立者或案件管理員可以還原案件'); return }
    setData(prev => ({ ...prev, projects: prev.projects.map(item => {
      if (item.id !== project.id) return item
      const { archivedAt: _archivedAt, ...rest } = item
      return rest
    }) }))
    setNotice('案件已還原至我的案件')
  }
  async function deleteEmptyProject(project: Project) {
    if (!canDeleteEmptyProject(project)) { setNotice('只有案件建立者、案件管理員、行政管理員或系統管理員可以刪除空案件'); return }
    if (data.records.some(record => record.projectId === project.id)) {
      const activeCount = data.records.filter(record => record.projectId === project.id && !record.deletedAt).length
      setNotice(activeCount ? '此案件仍有調查紀錄，不可刪除。' : '案件仍有尚未滿 1 小時的刪除紀錄，請稍後再刪除。')
      return
    }
    try {
      const queue = await listSyncQueue()
      const pendingObservation = queue.find(item => {
        if (item.entityType !== 'observation' || item.status === 'synced') return false
        const payload = item.payload && typeof item.payload === 'object' ? item.payload as Partial<SurveyRecord> : {}
        if (payload.projectId !== project.id) return false
        // An expired delete tombstone is safe to remove with its now-empty case.
        const deletedAt = payload.deletedAt ? new Date(payload.deletedAt).getTime() : NaN
        return !Number.isFinite(deletedAt) || deletedAt > Date.now() - 60 * 60 * 1000
      })
      if (pendingObservation) {
        setNotice('此案件仍有調查紀錄待同步或待處理；請先完成該筆同步，避免刪除案件時遺失紀錄。')
        return
      }
      if (project.remoteId || project.syncStatus === 'synced') {
        if (offline || !profile) {
          setNotice('此案件已有雲端資料，請連線登入後確認雲端沒有任何調查紀錄，再刪除案件。')
          return
        }
        await verifyProjectHasNoCloudObservations(project.id)
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '目前無法確認案件的雲端資料，為保護資料已取消刪除。')
      return
    }
    if (!window.confirm(`確定永久刪除空案件「${project.name}」？此操作會一併刪除雲端案件、所有分區及相關資料，其他裝置也無法再下載或恢復，且無法復原。`)) return
    setData(prev => ({ ...prev, projects: prev.projects.filter(item => item.id !== project.id) }))
    if (selectedProjectId === project.id) {
      setSelectedProjectId('')
      setSelectedZoneId('')
      setPage('projects')
    }
    setNotice('空案件已從本機移除；請完成同步，確認雲端案件也已永久刪除。')
  }
  function addZone() {
    if (!selectedProject) return
    if (!canManageProject(selectedProject)) { setNotice('只有案件建立者或案件管理員可以管理分區'); return }
    if (selectedProject.status === '已完成' || selectedProject.archivedAt) { setNotice('案件已完成或封存，請先重新開放後再調整分區'); return }
    const name = zoneName.trim()
    if (!name) { setNotice('請輸入分區名稱'); return }
    if (selectedProject.zones.some(zone => zone.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase())) {
      setNotice('同一案件中已有相同名稱的分區')
      return
    }
    const zone: Zone = { id: createId(), name, sortOrder: selectedProject.zones.length }
    setData(prev => ({ ...prev, projects: prev.projects.map(p => p.id === selectedProject.id ? { ...p, zones: [...p.zones, zone] } : p) }))
    setZoneName(''); setZoneForm(false); setNotice('分區已新增')
  }
  function renameZone(zone: Zone) {
    if (selectedProject && !canManageProject(selectedProject)) { setNotice('只有案件建立者或案件管理員可以管理分區'); return }
    if (!selectedProject || selectedProject.status === '已完成' || selectedProject.archivedAt) { setNotice('案件已完成或封存，請先重新開放後再調整分區'); return }
    const name = window.prompt('請輸入新的分區名稱', zone.name)?.trim()
    if (!name || !selectedProject) return
    if (selectedProject.zones.some(item => item.id !== zone.id && item.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase())) {
      setNotice('同一案件中已有相同名稱的分區')
      return
    }
    setData(prev => ({ ...prev, projects: prev.projects.map(p => p.id === selectedProject.id ? { ...p, zones: p.zones.map(z => z.id === zone.id ? { ...z, name } : z) } : p) }))
    setNotice('分區名稱已更新')
  }
  async function deleteZone(zone: Zone) {
    if (!selectedProject) return
    if (!canManageProject(selectedProject)) { setNotice('只有案件建立者或案件管理員可以管理分區'); return }
    if (selectedProject.status === '已完成' || selectedProject.archivedAt) { setNotice('案件已完成或封存，請先重新開放後再調整分區'); return }
    // Soft-deleted records also keep their zone alive so historical references remain valid.
    if (records.some(r => r.projectId === selectedProject.id && r.zoneId === zone.id)) { setNotice('此分區曾有調查紀錄（包含已刪除紀錄），依規格不可刪除'); return }
    try {
      const queue = await listSyncQueue()
      const pendingObservation = queue.find(item => {
        if (item.entityType !== 'observation' || item.status === 'synced') return false
        const payload = item.payload && typeof item.payload === 'object' ? item.payload as Partial<SurveyRecord> : {}
        return payload.zoneId === zone.id
      })
      if (pendingObservation) {
        setNotice('此分區仍有調查紀錄待同步或待處理；請先完成同步，避免刪除分區時遺失紀錄。')
        return
      }
      if (requiresCloudZoneDeletionVerification(selectedProject, zone)) {
        if (offline || !profile) {
          setNotice('此分區已有雲端資料，請連線登入後確認雲端沒有任何調查紀錄，再刪除分區。')
          return
        }
        await verifyZoneHasNoCloudObservations(zone.remoteId ?? zone.id)
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '目前無法確認分區的雲端資料，為保護資料已取消刪除。')
      return
    }
    if (!window.confirm(`確定刪除分區「${zone.name}」？`)) return
    setData(prev => ({ ...prev, projects: prev.projects.map(p => p.id === selectedProject.id ? { ...p, zones: p.zones.filter(z => z.id !== zone.id).map((z, i) => ({ ...z, sortOrder: i })) } : p) }))
    if (selectedZoneId === zone.id) setSelectedZoneId('')
    setNotice('分區已刪除')
  }
  function moveZone(zoneId: string, direction: -1 | 1) {
    if (!selectedProject) return
    if (!canManageProject(selectedProject)) { setNotice('只有案件建立者或案件管理員可以管理分區'); return }
    if (selectedProject.status === '已完成' || selectedProject.archivedAt) { setNotice('案件已完成或封存，請先重新開放後再調整分區'); return }
    const sorted = [...selectedProject.zones].sort((a, b) => a.sortOrder - b.sortOrder)
    const index = sorted.findIndex(z => z.id === zoneId)
    const target = index + direction
    if (index < 0 || target < 0 || target >= sorted.length) return
    ;[sorted[index], sorted[target]] = [sorted[target], sorted[index]]
    const zones = sorted.map((z, i) => ({ ...z, sortOrder: i }))
    setData(prev => ({ ...prev, projects: prev.projects.map(p => p.id === selectedProject.id ? { ...p, zones } : p) }))
  }
  function openSpeciesPicker() {
    setSpeciesFilters({ className: '', orderName: '', family: '' })
    setSpeciesPickerOpen(true)
  }
  function chooseCatalogSpecies(item: SpeciesCatalogEntry) {
    setRecordDraft(prev => ({ ...prev, species: item.commonName }))
    setSpeciesPickerOpen(false)
  }
  async function addCatalogSpecies() {
    const commonName = speciesDraft.commonName.trim()
    if (!commonName) { setNotice('物種中文名必填'); return }
    if (!profile || offline || !isAdmin) { setNotice('請以管理員帳號連線後再更新雲端物種名錄'); return }
    if (data.speciesCatalog.some(item => item.commonName.toLocaleLowerCase() === commonName.toLocaleLowerCase())) { setNotice('名錄中已有相同中文名'); return }
    const entry: SpeciesCatalogEntry = {
      id: createId(), commonName, scientificName: speciesDraft.scientificName.trim(),
      kingdom: '', phylum: '', className: speciesDraft.className.trim(),
      orderName: speciesDraft.orderName.trim(), family: speciesDraft.family.trim(),
      genus: speciesDraft.genus.trim(), speciesName: speciesDraft.speciesName.trim(),
      isActive: true, updatedAt: new Date().toISOString(),
    }
    try {
      const [saved] = await uploadSpeciesCatalogEntries([entry])
      setData(prev => ({ ...prev, speciesCatalog: [...prev.speciesCatalog.filter(item => item.commonName.toLocaleLowerCase() !== commonName.toLocaleLowerCase()), saved] }))
      setSpeciesDraft({ commonName: '', scientificName: '', className: '', orderName: '', family: '', genus: '', speciesName: '' })
      setNotice('物種已加入雲端共用名錄')
    } catch (error) { setNotice(error instanceof Error ? error.message : '物種新增失敗；雲端名錄未變更') }
  }
  async function toggleCatalogSpecies(entry: SpeciesCatalogEntry) {
    if (!profile || offline || !isAdmin) { setNotice('請以管理員帳號連線後再更新雲端物種名錄'); return }
    const updated = { ...entry, isActive: !entry.isActive, updatedAt: new Date().toISOString() }
    try {
      const [saved] = await uploadSpeciesCatalogEntries([updated])
      setData(prev => ({ ...prev, speciesCatalog: prev.speciesCatalog.map(item => item.commonName.toLocaleLowerCase() === entry.commonName.toLocaleLowerCase() ? saved : item) }))
      setNotice(saved.isActive ? '物種已重新啟用' : '物種已停用')
    } catch (error) { setNotice(error instanceof Error ? error.message : '物種狀態更新失敗；雲端名錄未變更') }
  }
  async function importSpeciesWorkbook(file?: File) {
    if (!file) return
    if (!profile || offline || !isAdmin) { setNotice('請以管理員帳號連線後再匯入雲端物種名錄'); return }
    setNotice('正在讀取並驗證 Excel 物種名錄…')
    try {
      const imported = parseSpeciesRows(await readFirstXlsxSheet(file))
      const now = new Date().toISOString()
      const localByName = new Map(data.speciesCatalog.map(item => [item.commonName.trim().toLocaleLowerCase(), item]))
      const entries: SpeciesCatalogEntry[] = imported.map(row => {
        const existing = localByName.get(row.commonName.toLocaleLowerCase())
        return existing ? {
          ...existing,
          commonName: row.commonName,
          scientificName: row.scientificName || existing.scientificName,
          kingdom: row.kingdom || existing.kingdom,
          phylum: row.phylum || existing.phylum,
          className: row.className || existing.className,
          orderName: row.orderName || existing.orderName,
          family: row.family || existing.family,
          genus: row.genus || existing.genus,
          speciesName: row.speciesName || existing.speciesName,
          isActive: existing.isActive,
          updatedAt: now,
        } : { id: createId(), ...row, isActive: true, updatedAt: now }
      })
      const upload = await uploadSpeciesCatalogEntriesWithSummary(entries)
      const saved = upload.entries
      const savedByName = new Map(saved.map(item => [item.commonName.toLocaleLowerCase(), item]))
      setData(prev => ({
        ...prev,
        speciesCatalog: [
          ...prev.speciesCatalog.filter(item => !savedByName.has(item.commonName.toLocaleLowerCase())),
          ...saved,
        ],
      }))
      setNotice('雲端物種名錄匯入完成：新增 ' + upload.added + ' 筆、更新 ' + upload.updated + ' 筆；未出現在檔案中的既有物種會保留。')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Excel 名錄匯入失敗；原有雲端名錄未變更')
    }
  }
  function downloadSpeciesTemplate() {
    downloadXlsx([{
      name: '物種名錄',
      rows: [
        ['中文名', '學名', '界', '門', '綱', '目', '科', '屬', '種'],
        ['白頭翁', 'Pycnonotus sinensis', '動物界', '脊索動物門', '鳥綱', '雀形目', '鵯科', '白頭翁屬', '白頭翁'],
      ],
    }], 'LOG_TOGETHER_物種名錄匯入範例.xlsx')
  }
  function openNewRecord() {
    if (!selectedProject || !selectedZone) { setNotice('請先選擇案件及分區'); return }
    if (selectedProject.status === '已完成' || selectedProject.archivedAt) { setNotice('案件已完成或封存，目前只能查看紀錄；重新開放後才能新增'); return }
    setEditingRecordId(null)
    setRecordPhotoDraft([])
    setRecordDraft({ species: '', count: '1', latitude: null, longitude: null, gpsAccuracyM: null, altitudeM: null, altitudeRange: '', direction: '', habitatOther: '', behaviorOther: '', directionOther: '', surveyDate: todayISO(), surveyTime: nowTime(), habitat: '', behavior: '', notes: '' })
    setUnknownSpeciesConfirmed('')
    setRecordForm(true)
    // 新增紀錄時自動取得一次目前位置；不啟動持續背景定位。
    void captureRecordGPS(false)
  }
  function editRecord(record: SurveyRecord) {
    const project = projects.find(item => item.id === record.projectId)
    if (!project || project.status === '已完成' || project.archivedAt || record.deletedAt) { setNotice('案件已完成、封存或紀錄已刪除，目前不能修改'); return }
    setEditingRecordId(record.id)
    setRecordPhotoDraft(data.photos.filter(photo => photo.observationId === record.id))
    setRecordDraft({ species: record.species, count: String(record.count), latitude: record.latitude ?? null, longitude: record.longitude ?? null, gpsAccuracyM: record.gpsAccuracyM ?? null, altitudeM: record.altitudeM ?? null, altitudeRange: record.altitudeRange ?? '', direction: ['N','E','S','W','NE','SE','SW','NW','盤旋','其他'].includes(record.direction ?? '') ? (record.direction ?? '') : (record.direction ? '其他' : ''), directionOther: record.direction && !['N','E','S','W','NE','SE','SW','NW','盤旋','其他'].includes(record.direction) ? record.direction : '', habitatOther: record.habitat && !['樹林','灌叢','荒地','草生地','農地','空中','電線','人工建築','灘地','魚塭','溝渠','水域環境','其他'].includes(record.habitat) ? record.habitat : '', behaviorOther: record.behavior && !['停棲','覓食','鳴叫','飛行','移動','游水','其他'].includes(record.behavior) ? record.behavior : '', surveyDate: record.surveyDate, surveyTime: record.surveyTime, habitat: record.habitat, behavior: record.behavior, notes: record.notes })
    setRecordForm(true)
  }
  function captureRecordGPS(showNotice = true) {
    const requestId = ++recordGpsRequestRef.current
    if (!navigator.geolocation) { if (showNotice) setNotice('目前瀏覽器不支援 GPS 定位'); return }
    if (showNotice) setNotice('正在取得目前位置…')
    navigator.geolocation.getCurrentPosition(
      position => {
        if (requestId !== recordGpsRequestRef.current) return
        setRecordDraft(prev => ({ ...prev, latitude: position.coords.latitude, longitude: position.coords.longitude, gpsAccuracyM: position.coords.accuracy }))
        if (showNotice) setNotice('GPS 座標已取得')
      },
      error => {
        if (requestId !== recordGpsRequestRef.current) return
        if (showNotice) setNotice(error.code === error.PERMISSION_DENIED ? '定位權限遭拒，仍可不含 GPS 保存紀錄' : '目前無法取得 GPS，仍可不含座標保存紀錄')
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    )
  }
  async function addRecordPhotos(files: FileList | null) {
    if (!files?.length) return
    const remaining = 3 - recordPhotoDraft.length
    if (remaining <= 0) { setNotice('每筆調查紀錄最多附加 3 張照片'); return }
    const selected = Array.from(files).slice(0, remaining)
    setPhotoProcessing(true)
    try {
      const prepared: ObservationPhoto[] = []
      for (const file of selected) {
        if (!file.type.startsWith('image/')) continue
        const image = await createImageBitmap(file)
        const maxDimension = 1600
        const scale = Math.min(1, maxDimension / Math.max(image.width, image.height))
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(image.width * scale))
        canvas.height = Math.max(1, Math.round(image.height * scale))
        const context = canvas.getContext('2d')
        if (!context) { image.close(); throw new Error('無法處理照片') }
        context.drawImage(image, 0, 0, canvas.width, canvas.height)
        image.close()
        const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(result => result ? resolve(result) : reject(new Error('照片壓縮失敗')), 'image/jpeg', 0.76))
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('照片讀取失敗'))
          reader.onerror = () => reject(new Error('照片讀取失敗'))
          reader.readAsDataURL(blob)
        })
        prepared.push({ id: createId(), observationId: editingRecordId ?? '', localUri: dataUrl, mimeType: 'image/jpeg', fileSizeBytes: blob.size, createdAt: new Date().toISOString() })
      }
      setRecordPhotoDraft(prev => [...prev, ...prepared].slice(0, 3))
      setNotice(prepared.length ? `已加入 ${prepared.length} 張壓縮照片（每筆最多 3 張）` : '沒有可加入的圖片')
    } catch {
      setNotice('照片處理失敗，請改選其他照片')
    } finally {
      setPhotoProcessing(false)
    }
  }
  function removeRecordPhoto(photoId: string) {
    setRecordPhotoDraft(prev => prev.filter(photo => photo.id !== photoId))
  }
  function saveRecord(captureNextLocation = true) {
    if (!selectedProject || !selectedZone) { setNotice('請先選擇案件及分區'); return false }
    if (!hasProjectAccess(selectedProject)) { setNotice('目前帳號不是此案件成員，無法新增或查看此案件資料'); return false }
    if (selectedProject.status === '已完成' || selectedProject.archivedAt) { setNotice('案件已完成或封存，目前只能查看紀錄；重新開放後才能修改'); return false }
    if (editingRecordId) {
      const existingRecord = records.find(record => record.id === editingRecordId)
      if (existingRecord && !canEditRecord(existingRecord)) { setNotice('只能修改自己建立的調查紀錄；案件管理員也不能修改其他人的紀錄'); return false }
    }
    const amount = Number(recordDraft.count)
    const speciesName = recordDraft.species.trim()
    if (!speciesName || !Number.isInteger(amount) || amount <= 0) { setNotice('物種名稱必填，數量必須是正整數'); return false }
    const catalogMatch = activeCatalog.some(item => item.commonName === speciesName || (item.scientificName && item.scientificName.toLowerCase() === speciesName.toLowerCase()))
    const previouslyRecorded = records.some(item => !item.deletedAt && item.species.toLowerCase() === speciesName.toLowerCase())
    if (!editingRecordId && requiresUnknownSpeciesConfirmation(activeCatalog.length, catalogMatch, previouslyRecorded) && unknownSpeciesConfirmed !== speciesName) { setNotice('這個名稱不在目前名錄中，請先按「記錄此物種」確認後再保存'); return false }
    const now = new Date().toISOString()
    const savedDraft = { ...recordDraft, habitat: recordDraft.habitat === '其他' ? recordDraft.habitatOther.trim() : recordDraft.habitat, behavior: recordDraft.behavior === '其他' ? recordDraft.behaviorOther.trim() : recordDraft.behavior, direction: recordDraft.direction === '其他' ? recordDraft.directionOther.trim() : recordDraft.direction, altitudeM: null }
    if ((recordDraft.habitat === '其他' && !recordDraft.habitatOther.trim()) || (recordDraft.behavior === '其他' && !recordDraft.behaviorOther.trim()) || (recordDraft.direction === '其他' && !recordDraft.directionOther.trim())) { setNotice('選擇「其他」時請輸入內容'); return false }
    if (editingRecordId) {
      const existing = records.find(r => r.id === editingRecordId)
      if (!existing) { setNotice('找不到要修改的紀錄'); return }
      const updated: SurveyRecord = { ...existing, ...savedDraft, count: amount, species: recordDraft.species.trim(), updatedAt: now }
      const before = { ...existing }; delete before.deletedAt
      const after = { ...updated }; delete after.deletedAt
      const savedPhotos = recordPhotoDraft.map(photo => ({ ...photo, observationId: editingRecordId }))
      setData(prev => ({ ...markProjectDataPresent(prev, selectedProject.id), records: prev.records.map(r => r.id === editingRecordId ? updated : r), photos: [...prev.photos.filter(photo => photo.observationId !== editingRecordId), ...savedPhotos], recordHistory: [...prev.recordHistory, { id: createId(), recordId: editingRecordId, changedAt: now, before, after }] }))
      setNotice('調查紀錄已更新，修改歷史已保存')
      setRecordForm(false)
      return true
    } else {
      const sequence = nextActivitySequence()
      const record: SurveyRecord = { id: createId(), ...sequence, projectId: selectedProject.id, zoneId: selectedZone.id, ...(profile ? { authorUserId: profile.userId, authorNicknameSnapshot: profile.nickname } : {}), ...savedDraft, species: recordDraft.species.trim(), count: amount, createdAt: now, updatedAt: now }
      const savedPhotos = recordPhotoDraft.map(photo => ({ ...photo, observationId: record.id }))
      setData(prev => ({ ...markProjectDataPresent(prev, selectedProject.id), records: [record, ...prev.records], photos: [...prev.photos, ...savedPhotos] }))
      setNotice('調查紀錄已保存到此瀏覽器')
      // 新增紀錄後留在同一個分區，準備輸入下一筆；日期與時間重新讀取。
        setRecordDraft({ species: '', count: '1', latitude: null, longitude: null, gpsAccuracyM: null, altitudeM: null, altitudeRange: '', direction: '', habitatOther: '', behaviorOther: '', directionOther: '', surveyDate: todayISO(), surveyTime: nowTime(), habitat: '', behavior: '', notes: '' })
        setRecordPhotoDraft([])
        // 儲存繼續時為下一筆紀錄重新定位；完成儲存則不再定位。
        if (captureNextLocation) void captureRecordGPS(false)
    }
    return true
  }
  function finishRecordEntry() {
    recordGpsRequestRef.current += 1
    setRecordForm(false)
  }
  function deleteRecord(record: SurveyRecord) {
    const project = projects.find(item => item.id === record.projectId)
    if (!project || project.status === '已完成' || project.archivedAt || record.deletedAt) { setNotice('案件已完成、封存或紀錄已刪除，目前不能刪除'); return }
    if (!canEditRecord(record)) { setNotice('只能刪除自己建立的調查紀錄；案件管理員也不能刪除其他人的紀錄'); return }
    if (!window.confirm(`確定刪除「${record.species}」這筆調查紀錄？刪除後會保留 1 小時，之後自動清除。`)) return
    const deletedAt = new Date().toISOString()
    setData(prev => ({ ...markProjectDataPresent(prev, project.id), records: prev.records.map(r => r.id === record.id ? { ...r, deletedAt } : r) }))
    setNotice('紀錄已刪除，將保留最多 1 小時後清除')
  }
  function showRecordHistory(record: SurveyRecord) {
    const history = data.recordHistory.filter(item => item.recordId === record.id).sort((a,b) => b.changedAt.localeCompare(a.changedAt))
    if (!history.length) { setNotice('這筆紀錄目前沒有修改歷史'); return }
    const lines = history.map((item, index) => `${index + 1}. ${new Date(item.changedAt).toLocaleString('zh-TW')}\n修改前：${item.before.species} × ${item.before.count}；${item.before.surveyDate} ${item.before.surveyTime}；棲地：${item.before.habitat || '未填'}；行為：${item.before.behavior || '未填'}；飛行海拔：${item.before.altitudeM ?? '未填'}；飛行方向：${item.before.direction || '未填'}；備註：${item.before.notes || '無'}\n修改後：${item.after.species} × ${item.after.count}；${item.after.surveyDate} ${item.after.surveyTime}；棲地：${item.after.habitat || '未填'}；行為：${item.after.behavior || '未填'}；飛行海拔：${item.after.altitudeM ?? '未填'}；飛行方向：${item.after.direction || '未填'}；備註：${item.after.notes || '無'}`).join('\n\n')
    window.alert(`「${record.species}」修改歷史\n\n${lines}`)
  }
  function manageMembers(project: Project) {
    if (!canManageProject(project)) { setNotice('只有案件建立者或案件管理員可以管理成員'); return }
    const projectIsSynced = !!project.remoteId
      || project.syncStatus === 'synced'
      || syncQueue.some(item => item.entityType === 'project' && item.entityId === project.id && item.status === 'synced')
    setMemberProject(projectIsSynced ? { ...project, remoteId: project.remoteId ?? project.id, syncStatus: 'synced' } : project)
  }
  function manageOptionMenu() {
    const choice = window.prompt('要管理哪一類選項？輸入 1 管理棲地，輸入 2 管理行為。', '1')
    if (choice === '1') manageOptions('habitats')
    else if (choice === '2') manageOptions('behaviors')
  }
  function manageOptions(kind: 'habitats' | 'behaviors') {
    const label = kind === 'habitats' ? '棲地' : '行為'
    const current = data[kind]
    const action = window.prompt(`${label}選項管理：輸入「新增:名稱」、「刪除:名稱」或「取消」。
目前選項：${current.join('、')}`, '新增:')
    if (!action) return
    const [verb, ...rest] = action.split(':')
    const value = rest.join(':').trim()
    if (!value || !['新增', '刪除'].includes(verb)) { setNotice('格式不正確，未變更選項'); return }
    const next = verb === '新增' ? [...current, value].filter((item, index, all) => all.indexOf(item) === index) : current.filter(item => item !== value)
    if (!next.length) { setNotice('至少保留一個選項'); return }
    setData(prev => ({ ...prev, [kind]: next }))
    setNotice(`${label}選項已${verb === '新增' ? '新增' : '刪除'}；既有紀錄內容不會改變`)
  }
  const projectRecords = useMemo(() => records.filter(r => !r.deletedAt && r.projectId === selectedProjectId && r.zoneId === selectedZoneId).sort((a, b) => `${b.surveyDate} ${b.surveyTime}`.localeCompare(`${a.surveyDate} ${a.surveyTime}`)), [records, selectedProjectId, selectedZoneId])

  return <><div className="app-shell" data-theme={isNightTheme ? 'night' : 'day'}>
    <aside className="sidebar">
      <div className="brand"><div className="brand-mark">✳</div><div><strong>LOG TOGETHER</strong><small>一起來記錄</small></div></div>
      <div className="side-caption">工作空間</div>
      <nav>{visibleNav.map(item => <button key={item.id} className={`nav-item ${page === item.id || (item.id === 'projects' && page === 'zones') || (item.id === 'projects' && page === 'records') ? 'active' : ''}`} onClick={() => setPage(item.id)}><span className="nav-icon">{item.icon}</span>{item.label}</button>)}</nav>
      <div className="sidebar-bottom"><span className="avatar">{profile?.nickname?.slice(0, 1) ?? '使'}</span><div className="profile"><strong>{profile?.nickname ?? '本機使用者'}</strong><small>{profile ? (profile.role === 'system_admin' ? '系統管理員' : profile.role === 'administrative_admin' ? '行政管理員' : '一般成員') + (offline ? ' · 離線使用' : ' · 已登入') : '本機資料模式'}</small></div>{profile && <button className="role-toggle" title={!dataReady || syncRunning || syncDownloadRunning ? "資料載入或同步完成後才能登出" : "登出帳號"} disabled={!dataReady || syncRunning || syncDownloadRunning} onClick={() => { if (dataReady && !syncRunningRef.current && !downloadRunningRef.current) onLogout?.() }}>登出</button>}</div>
    </aside>
    <main className="main-area">
      <header className="topbar"><div className="breadcrumb">LOG TOGETHER <span>/</span> {page === 'zones' ? '案件分區' : page === 'records' ? '調查紀錄' : nav.find(n => n.id === page)?.label}</div><div className="top-actions"><button className="theme-toggle" onClick={cycleThemeMode} title={themeMode === 'auto' ? '目前自動依時間切換；點擊切換白天模式' : themeMode === 'day' ? '目前白天模式；點擊切換夜間模式' : '目前夜間模式；點擊恢復自動切換'} aria-label="切換日夜模式">{themeMode === 'auto' ? (isNightTheme ? '🌙 自動' : '☀️ 自動') : themeMode === 'day' ? '☀️ 白天' : '🌙 夜間'}</button><span className="prototype-tag">{profile ? (offline ? '離線使用' : '帳號登入模式') : '本機資料測試版'}</span>{profile && <><span className="account-name-label">{profile.nickname}</span><button className="top-account-button" onClick={onOpenProfile}>帳號設定</button><button className="top-account-button" title={!dataReady || syncRunning || syncDownloadRunning ? "資料載入或同步完成後才能登出" : "登出帳號"} disabled={!dataReady || syncRunning || syncDownloadRunning} onClick={() => { if (dataReady && !syncRunningRef.current && !downloadRunningRef.current) onLogout?.() }}>登出</button></>}<span className="today-label">{today}</span></div></header>
      {notice && <div className="notice" role="status">{notice}<button onClick={() => setNotice('')}>×</button></div>}
      <div className="page-content">
        {page === 'home' && <>
          <section className="welcome-panel"><div><div className="eyebrow">ECOLOGICAL SURVEY RECORDS</div><h1>{isAdmin ? '管理工作總覽' : '讓每一次調查，都留下完整紀錄。'}</h1><p>生態調查紀錄與管理平台</p></div><div className="welcome-art">
            {isNightTheme ? <img className="welcome-owl" src="data:image/png;base64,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" alt="貓頭鷹 FIELD NOTES 圖案" /> : <>🌿<span>FIELD<br/>NOTES</span></>}/>}
          </div></section>
          <section className="checkin-panel"><div><div className="eyebrow">ATTENDANCE</div><h2>{isCurrentlyCheckedIn ? '目前狀態：上班中' : '目前狀態：尚未上班'}</h2><p>依裝置時間記錄打卡；定位失敗時仍可完成打卡。</p></div><div className="checkin-actions"><button className="primary-button" onClick={recordAttendance} disabled={checkinSubmitting}>{checkinSubmitting ? '定位中…' : isCurrentlyCheckedIn ? '下班打卡' : '上班打卡'}</button><button className="secondary-button" onClick={() => setPage('checkins')}>打卡紀錄</button></div></section>
          <div className="stats-grid"><div className="stat-card"><span>我的案件</span><strong>{activeProjects.length}</strong><small>目前可進入的案件</small></div><div className="stat-card"><span>待同步資料</span><strong>{pendingCount}</strong><small>需要時可手動上傳</small></div></div>
          <div className="section-heading"><div><h2>我的案件</h2><p>選擇案件，進入分區開始調查</p></div><button className="text-button" onClick={() => setPage('projects')}>查看全部 →</button></div>
          {activeProjects.length ? <div className="project-grid">{activeProjects.slice().sort((a,b) => projectSortDate(b).localeCompare(projectSortDate(a)) || b.createdAt.localeCompare(a.createdAt)).slice(0, 2).map(p => <button className="project-card" key={p.id} onClick={() => goToProject(p)}><div className="project-card-top"><span className="project-symbol">⌖</span><span className="status-pill live">{p.status}</span></div><h3>{p.name}</h3><div className="project-card-bottom"><span>▤ {p.zones.length} 個分區</span><span>♙ {(p.members ?? []).join('、') || '尚無成員'}</span></div></button>)}</div> : <div className="empty-panel"><h3>目前還沒有案件</h3><p>建立第一個調查案件，就可以開始新增分區及調查紀錄。</p><button className="primary-button" onClick={openNewProject}>＋ 建立案件</button></div>}
        </>}
        {page === 'projects' && <><div className="page-heading"><div><div className="eyebrow">FIELD PROJECTS</div><h1>{showArchivedProjects ? '已封存案件' : '我的案件'}</h1><p>案件依日期由新到舊排列；已封存案件不會刪除任何調查資料。</p></div><div className="page-heading-actions"><button className="secondary-button" onClick={() => setShowArchivedProjects(value => !value)}>{showArchivedProjects ? '返回我的案件' : `已封存案件（${data.projects.filter(project => !!project.archivedAt).length}）`}</button>{!showArchivedProjects && <button className="primary-button" onClick={openNewProject}>＋ 建立案件</button>}</div></div>
          {projectForm && <div className="form-panel"><h3>{editingProjectId ? '修改案件' : '建立新案件'}</h3><div className="form-grid"><label>案件名稱<input value={projectDraft.name} onChange={e => setProjectDraft({ ...projectDraft, name: e.target.value })} placeholder="例如：1151012-1019 大雪山"/></label><label>案件說明（選填）<input value={projectDraft.description} onChange={e => setProjectDraft({ ...projectDraft, description: e.target.value })} placeholder="簡短說明"/></label></div><div className="form-actions"><button className="secondary-button" onClick={() => setProjectForm(false)}>取消</button><button className="primary-button" onClick={saveProject}>保存案件</button></div></div>}
          {visibleProjects.length ? <div className="project-list">{visibleProjects.map(p => <div className="project-row" key={p.id}><div className="project-symbol">⌖</div><div className="project-info"><div className="project-title-line"><h3>{p.name}</h3><span className={`status-pill ${p.status === '進行中' ? 'live' : ''}`}>{p.status}</span></div><p>{p.zones.length} 個分區　·　成員：{(p.members ?? []).join('、') || '尚無成員'}</p>{!showArchivedProjects && <div className="zone-chips">{[...p.zones].sort((a,b) => a.sortOrder-b.sortOrder).map(z => <button key={z.id} onClick={() => { setSelectedProjectId(p.id); setSelectedZoneId(z.id); setPage('records') }}>{z.name}</button>)}</div>}</div><div className="project-download-actions"><button className="secondary-button" onClick={() => void exportProjectExcel(p)} disabled={!!storageBusyProjectId}>Excel 下載</button><button className="secondary-button" onClick={() => void exportProjectZip(p)} disabled={!!storageBusyProjectId}>{storageBusyProjectId === p.id ? "打包中…" : "完整下載 ZIP"}</button></div><div className="row-actions">{showArchivedProjects ? <button className="secondary-button" onClick={() => restoreProject(p)}>還原案件</button> : <><button className="outline-button" onClick={() => goToProject(p)}>進入案件 →</button>{canManageProject(p) && <><button className="secondary-button" onClick={() => manageMembers(p)}>管理成員</button><button className="secondary-button" onClick={() => editProject(p)} disabled={p.status === '已完成'}>修改</button><button className="secondary-button" onClick={() => toggleProjectStatus(p)}>{p.status === '進行中' ? '標記完成' : '重新開放'}</button>{p.status === '已完成' && <button className="secondary-button" onClick={() => archiveProject(p)}>封存</button>}</>}</>}{canDeleteEmptyProject(p) && <button className="secondary-button" disabled={data.records.some(record => record.projectId === p.id)} title={data.records.some(record => record.projectId === p.id) ? (data.records.some(record => record.projectId === p.id && !record.deletedAt) ? '案件仍有調查紀錄' : '刪除紀錄保護期尚未滿 1 小時') : '刪除空案件，並一併永久刪除雲端資料'} onClick={() => deleteEmptyProject(p)}>刪除案件</button>}</div></div>)}</div> : <div className="empty-panel"><h3>{showArchivedProjects ? '目前沒有已封存案件' : '目前還沒有案件'}</h3><p>{showArchivedProjects ? '已封存的案件會顯示在這裡，可隨時還原。' : '按「建立案件」新增第一個調查行程。'}</p></div>}
        </>}

        {page === 'zones' && <><div className="page-heading"><div><div className="eyebrow">PROJECT ZONES</div><h1>{selectedProject?.name ?? '案件分區'}</h1><p>選擇分區後，才能新增該分區的調查紀錄。</p></div><button className="outline-button" onClick={() => setPage('projects')}>← 返回案件</button></div>
          {selectedProject ? <><div className="section-heading"><div><h2>調查分區</h2><p>{selectedProjectReadOnly ? '案件已完成或封存，目前為唯讀狀態。' : '分區依照設定順序排列。'}</p></div><button className="primary-button" onClick={() => { setZoneName(''); setZoneForm(true) }} disabled={selectedProjectReadOnly || !canManageProject(selectedProject)}>＋ 新增分區</button></div>{zoneForm && <div className="form-panel"><h3>新增分區</h3><label>分區名稱<input value={zoneName} onChange={e => setZoneName(e.target.value)} placeholder="例如：大雪山基地"/></label><div className="form-actions"><button className="secondary-button" onClick={() => { setZoneName(''); setZoneForm(false) }}>取消</button><button className="primary-button" onClick={addZone}>保存分區</button></div></div>}<div className="project-list">{[...selectedProject.zones].sort((a,b) => a.sortOrder-b.sortOrder).map((z, i) => <div className="project-row" key={z.id}><div className="project-symbol">⌖</div><div className="project-info"><h3>{z.name}</h3><p>{records.filter(r => r.zoneId === z.id && !r.deletedAt).length} 筆調查紀錄</p></div><div className="row-actions"><button className="outline-button" onClick={() => { setSelectedZoneId(z.id); setPage('records') }}>進入分區 →</button>{canManageProject(selectedProject) && <><button className="secondary-button" onClick={() => moveZone(z.id, -1)} disabled={selectedProjectReadOnly || i === 0}>上移</button><button className="secondary-button" onClick={() => moveZone(z.id, 1)} disabled={selectedProjectReadOnly || i === selectedProject.zones.length - 1}>下移</button><button className="secondary-button" onClick={() => renameZone(z)} disabled={selectedProjectReadOnly}>改名</button><button className="secondary-button" onClick={() => deleteZone(z)} disabled={selectedProjectReadOnly}>刪除</button></>}</div></div>)}</div></> : <div className="empty-panel"><p>請先從我的案件選擇案件。</p><button className="primary-button" onClick={() => setPage('projects')}>前往我的案件</button></div>}
        </>}
        {page === 'records' && <><div className="page-heading"><div><div className="eyebrow">OBSERVATION RECORDS</div><h1>調查紀錄</h1><p>{selectedProject?.name ?? '尚未選擇案件'} ／ {selectedZone?.name ?? '尚未選擇分區'}</p></div><div className="page-heading-actions"><button className="outline-button" onClick={() => { finishRecordEntry(); setSpeciesPickerOpen(false); setPage('zones') }}>← 返回分區</button><button className="primary-button" onClick={openNewRecord} disabled={!selectedProject || !selectedZone || selectedProjectReadOnly}>＋ 新增紀錄</button></div></div>
          {recordForm && <div className="form-panel"><h3>{editingRecordId ? '修改調查紀錄' : '新增調查紀錄'}</h3><p className="form-context">{selectedProject?.name} ／ {selectedZone?.name}</p><div className="record-entry-grid"><label className="species-field">物種名稱<div className="species-input-row"><input list="known-species-list" value={recordDraft.species} onChange={e => { setRecordDraft({ ...recordDraft, species: e.target.value }); setUnknownSpeciesConfirmed('') }} placeholder="輸入物種名稱或學名"/><button type="button" className="outline-button" onClick={openSpeciesPicker}>分類查找</button></div><datalist id="known-species-list">{knownSpecies.map(name => <option key={name} value={name}/>)}</datalist><small>可輸入中文名或學名，也可依分類查找。</small>{activeCatalog.length > 0 && recordDraft.species.trim() && !activeCatalog.some(item => item.commonName.toLowerCase() === recordDraft.species.trim().toLowerCase() || (item.scientificName && item.scientificName.toLowerCase() === recordDraft.species.trim().toLowerCase())) && !records.some(item => !item.deletedAt && item.species.toLowerCase() === recordDraft.species.trim().toLowerCase()) && <div className="unknown-species-confirm"><small>名錄中找不到「{recordDraft.species.trim()}」</small><button type="button" className="outline-button" onClick={() => { setUnknownSpeciesConfirmed(recordDraft.species.trim()); setNotice('已確認以未知物種名稱記錄；不會自動新增到正式名錄') }}>{unknownSpeciesConfirmed === recordDraft.species.trim() ? '已確認記錄此物種' : '記錄此物種'}</button></div>}</label><label className="count-field">數量<input type="number" min="1" step="1" value={recordDraft.count} onChange={e => setRecordDraft({ ...recordDraft, count: e.target.value })}/></label><label>調查日期<input type="date" value={recordDraft.surveyDate} onChange={e => setRecordDraft({ ...recordDraft, surveyDate: e.target.value })}/></label><label>調查時間<input type="time" value={recordDraft.surveyTime} onChange={e => setRecordDraft({ ...recordDraft, surveyTime: e.target.value })}/></label><label>棲地（選填）<select value={recordDraft.habitat} onChange={e => setRecordDraft({ ...recordDraft, habitat: e.target.value, habitatOther: e.target.value === '其他' ? recordDraft.habitatOther : '' })}><option value="">請選擇</option>{['樹林','灌叢','荒地','草生地','農地','空中','電線','人工建築','灘地','魚塭','溝渠','水域環境','其他'].map(item => <option key={item} value={item}>{item}</option>)}</select>{recordDraft.habitat === '其他' && <input aria-label="其他棲地" value={recordDraft.habitatOther} onChange={e => setRecordDraft({ ...recordDraft, habitatOther: e.target.value })} placeholder="請輸入棲地名稱"/>}</label><label>行為（選填）<select value={recordDraft.behavior} onChange={e => setRecordDraft({ ...recordDraft, behavior: e.target.value, behaviorOther: e.target.value === '其他' ? recordDraft.behaviorOther : '', ...(e.target.value === '飛行' ? {} : { altitudeRange: '', altitudeM: null, direction: '', directionOther: '' }) })}><option value="">請選擇</option>{['停棲','覓食','鳴叫','飛行','移動','游水','其他'].map(item => <option key={item} value={item}>{item}</option>)}</select>{recordDraft.behavior === '其他' && <input aria-label="其他行為" value={recordDraft.behaviorOther} onChange={e => setRecordDraft({ ...recordDraft, behaviorOther: e.target.value })} placeholder="請輸入行為"/>}</label>{recordDraft.behavior === '飛行' && <><label>飛行高度（公尺，選填）<select value={recordDraft.altitudeRange} onChange={e => setRecordDraft({ ...recordDraft, altitudeRange: e.target.value })}><option value="">請選擇</option>{['0-5','5-10','10-20','20-50','50-100','100-200','>200'].map(item => <option key={item} value={item}>{item}</option>)}</select></label><label>飛行方向（選填）<select value={recordDraft.direction} onChange={e => setRecordDraft({ ...recordDraft, direction: e.target.value, directionOther: e.target.value === '其他' ? recordDraft.directionOther : '' })}><option value="">請選擇</option>{['N','E','S','W','NE','SE','SW','NW','盤旋','其他'].map(item => <option key={item} value={item}>{item}</option>)}</select>{recordDraft.direction === '其他' && <input aria-label="其他飛行方向" value={recordDraft.directionOther} onChange={e => setRecordDraft({ ...recordDraft, directionOther: e.target.value })} placeholder="請輸入方向"/>}</label></>}</div><div className="gps-entry-row"><div><small>GPS 座標</small><strong>{recordDraft.latitude !== null && recordDraft.longitude !== null ? recordDraft.latitude.toFixed(6) + ', ' + recordDraft.longitude.toFixed(6) : '尚未定位'}</strong>{recordDraft.gpsAccuracyM !== null && <small>精度約 ±{Math.round(recordDraft.gpsAccuracyM)} 公尺</small>}</div><button type="button" className="outline-button" onClick={() => captureRecordGPS()}>取得目前位置</button></div><label>備註（選填）<textarea value={recordDraft.notes} onChange={e => setRecordDraft({ ...recordDraft, notes: e.target.value })} rows={3}/></label><div className="record-photo-section"><div><strong>照片（選填，最多 3 張）</strong><small>照片會自動縮小至最長邊 1600px，降低本機容量；目前僅保存在這台裝置。</small></div><label className="photo-add-button">{photoProcessing ? '照片處理中…' : '＋ 加入照片'}<input type="file" accept="image/*" multiple disabled={photoProcessing || recordPhotoDraft.length >= 3} onChange={event => { void addRecordPhotos(event.target.files); event.currentTarget.value = '' }}/></label>{recordPhotoDraft.length > 0 && <div className="record-photo-grid">{recordPhotoDraft.map(photo => <div className="record-photo-item" key={photo.id}><img src={photo.localUri} alt="調查照片預覽"/><button type="button" onClick={() => removeRecordPhoto(photo.id)} aria-label="移除照片">×</button><small>{(photo.fileSizeBytes / 1024).toFixed(0)} KB</small></div>)}</div>}</div><div className="form-actions"><button className="secondary-button" onClick={finishRecordEntry}>取消</button>{editingRecordId ? <button className="primary-button" onClick={() => saveRecord()}>保存修改</button> : <><button className="secondary-button" onClick={() => saveRecord()}>儲存繼續</button><button className="primary-button" onClick={() => { if (saveRecord(false)) finishRecordEntry() }}>完成儲存</button></>}</div></div>}
          {speciesPickerOpen && <div className="form-panel species-picker"><div className="species-picker-heading"><h3>依分類查找物種</h3><button className="secondary-button" onClick={() => setSpeciesPickerOpen(false)}>關閉</button></div>{activeCatalog.length ? <><div className="species-filter-grid"><label>分類／綱<select value={speciesFilters.className} onChange={e => setSpeciesFilters({ className: e.target.value, orderName: '', family: '' })}><option value="">全部分類</option>{catalogClasses.map(value => <option key={value}>{value}</option>)}</select></label><label>目<select value={speciesFilters.orderName} onChange={e => setSpeciesFilters(prev => ({ ...prev, orderName: e.target.value, family: '' }))}><option value="">全部目</option>{catalogOrders.map(value => <option key={value}>{value}</option>)}</select></label><label>科<select value={speciesFilters.family} onChange={e => setSpeciesFilters(prev => ({ ...prev, family: e.target.value }))}><option value="">全部科</option>{catalogFamilies.map(value => <option key={value}>{value}</option>)}</select></label></div><div className="species-picker-list">{catalogMatches.map(item => <button key={item.id} className="species-choice" onClick={() => chooseCatalogSpecies(item)}><span><strong>{item.commonName}</strong><small>{[item.className, item.orderName, item.family].filter(Boolean).join('／')} {item.scientificName ? ' · ' + item.scientificName : ''}</small></span><b>選取</b></button>)}</div></> : <p className="helper-text">目前名錄尚無物種資料。管理員可先在「管理功能 → 物種名錄」新增名錄，或直接輸入未知物種名稱保存。</p>}</div>}
          {selectedProject && selectedZone ? <div className="record-list">{projectRecords.length ? projectRecords.map(r => <div className="record-row" key={r.id}><div className="species-dot">✿</div><div className="record-info"><strong>{r.species}</strong></div><b className="record-count">{r.count}</b><div className="row-actions"><button className="secondary-button" onClick={() => showRecordHistory(r)}>修改歷史</button>{!selectedProjectReadOnly && canEditRecord(r) && <><button className="secondary-button" onClick={() => editRecord(r)}>修改</button><button className="secondary-button" onClick={() => deleteRecord(r)}>刪除</button></>}</div></div>) : <div className="empty-panel"><h3>這個分區還沒有調查紀錄</h3><p>{selectedProjectReadOnly ? '案件已完成或封存，重新開放後才能新增紀錄。' : '新增第一筆物種觀察紀錄。'}</p>{!selectedProjectReadOnly && <button className="primary-button" onClick={openNewRecord}>＋ 新增紀錄</button>}</div>}</div> : <div className="empty-panel"><p>請先選擇案件及分區。</p><button className="primary-button" onClick={() => setPage('projects')}>前往我的案件</button></div>}
        </>}
        {page === 'history' && <><div className="page-heading"><div><div className="eyebrow">SPECIES OBSERVATION HISTORY</div><h1>物種歷史</h1><p>跨案件搜尋本機保存的有效調查紀錄，可依物種、案件及日期查找。</p></div><div className="history-heading-actions"><span className="history-result-count">{filteredHistoryRecords.length} 筆</span><button className="secondary-button" onClick={() => exportWorkbook('history')} disabled={!filteredHistoryRecords.length}>匯出完整 Excel (.xlsx)</button></div></div><section className="history-filter-panel"><label className="history-search-field">物種／學名／備註<input value={historySearch} onChange={event => setHistorySearch(event.target.value)} placeholder="輸入物種名稱、學名或關鍵字"/></label><label>案件<select value={historyProjectId} onChange={event => setHistoryProjectId(event.target.value)}><option value="">全部案件</option>{projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label><label>開始日期<input type="date" value={historyStartDate} onChange={event => setHistoryStartDate(event.target.value)}/></label><label>結束日期<input type="date" value={historyEndDate} onChange={event => setHistoryEndDate(event.target.value)}/></label><button className="text-button" onClick={() => { setHistorySearch(''); setHistoryProjectId(''); setHistoryStartDate(''); setHistoryEndDate('') }}>清除條件</button></section><div className="record-list history-record-list">{filteredHistoryRecords.length ? filteredHistoryRecords.map(record => { const project = projects.find(item => item.id === record.projectId); const zone = project?.zones.find(item => item.id === record.zoneId); const catalogEntry = data.speciesCatalog.find(item => item.commonName === record.species); return <div className="history-record-row" key={record.id}><div className="species-dot">✿</div><div className="record-info"><strong>{record.species} × {record.count}</strong><small>{project?.name ?? '案件資料不存在'} ／ {zone?.name ?? '分區資料不存在'}　·　{record.surveyDate} {record.surveyTime}</small><small>{[catalogEntry?.scientificName, record.habitat, record.behavior, record.notes].filter(Boolean).join('　·　') || '沒有補充資訊'}</small><small>{record.latitude !== null && record.latitude !== undefined && record.longitude !== null && record.longitude !== undefined ? `GPS：${record.latitude.toFixed(6)}, ${record.longitude.toFixed(6)}` : '未記錄 GPS 座標'}</small></div><button className="secondary-button" onClick={() => { if (!project || !zone) { setNotice('找不到這筆紀錄所屬的案件或分區'); return } setSelectedProjectId(project.id); setSelectedZoneId(zone.id); setPage('records') }}>查看分區</button></div> }) : <div className="empty-panel"><h3>{records.some(record => !record.deletedAt) ? '找不到符合條件的紀錄' : '目前還沒有調查紀錄'}</h3><p>可清除篩選條件，或先到案件分區新增調查紀錄。</p></div>}</div></>}
        {page === 'checkins' && <><div className="page-heading"><div><div className="eyebrow">ATTENDANCE</div><h1>打卡紀錄</h1><p>每次上下班分開記錄，可在同一天多次進出。</p></div><div className="row-actions"><button className="secondary-button" onClick={() => void releaseSyncedAttendanceLocally()} disabled={offline || syncRunning || syncDownloadRunning || !data.attendanceEvents.some(event => event.syncStatus === 'synced')}>釋放已同步本機資料</button><button className="secondary-button" onClick={() => exportWorkbook('attendance')} disabled={!filteredAttendanceEvents.length}>匯出完整 Excel (.xlsx)</button><button className="primary-button" onClick={recordAttendance} disabled={checkinSubmitting}>{checkinSubmitting ? '定位中…' : isCurrentlyCheckedIn ? '下班打卡' : '上班打卡'}</button></div></div><section className="attendance-filter-panel"><label>開始日期<input type="date" value={attendanceStartDate} onChange={event => setAttendanceStartDate(event.target.value)}/></label><label>結束日期<input type="date" value={attendanceEndDate} onChange={event => setAttendanceEndDate(event.target.value)}/></label><button className="text-button" onClick={() => { setAttendanceStartDate(''); setAttendanceEndDate('') }}>清除日期</button><span>顯示 {filteredAttendanceEvents.length} / {data.attendanceEvents.length} 筆</span></section><div className="record-list attendance-list">{filteredAttendanceEvents.length ? filteredAttendanceEvents.map(event => <div className="record-row" key={event.id}><div className="species-dot">◷</div><div className="record-info"><strong>{event.eventType === 'clock_in' ? '上班' : '下班'}</strong><small>{new Date(event.recordedAt).toLocaleString('zh-TW', { hour12: false })}{event.latitude !== null && event.longitude !== null ? `　·　${event.latitude.toFixed(6)}, ${event.longitude.toFixed(6)}（±${Math.round(event.accuracyM ?? 0)}m）` : '　·　未取得 GPS'}</small></div><span className="attendance-sync-status">{event.syncStatus === 'pending' ? '待同步' : event.syncStatus === 'synced' ? '已同步' : '同步失敗'}</span></div>) : <div className="empty-panel"><h3>{data.attendanceEvents.length ? '這個日期範圍沒有打卡紀錄' : '尚無打卡紀錄'}</h3><p>{data.attendanceEvents.length ? '請調整日期或清除篩選條件。' : '按上方按鈕開始記錄上下班時間。'}</p></div>}</div></>}
        {page === 'tracks' && <>
          <div className="page-heading"><div><div className="eyebrow">GPS TRACKS</div><h1>GPS 軌跡</h1><p>獨立記錄移動路線，可暫停、繼續及匯出 GPX／KML。</p></div><button className="primary-button" onClick={startGpsTrack} disabled={!!activeTrack || !!resumableTrack}>＋ 開始記錄</button></div>
          {(activeTrack || resumableTrack) && <section className="track-control-panel"><div><span className={`track-state ${activeTrack ? 'recording' : 'paused'}`}>{activeTrack ? '● 記錄中' : 'Ⅱ 已暫停'}</span><h2>{(activeTrack || resumableTrack)?.name}</h2><p>開始時間：{new Date((activeTrack || resumableTrack)!.startedAt).toLocaleString('zh-TW', { hour12: false })}</p><small>目前已記錄 {(gpsPointCounts.get((activeTrack || resumableTrack)!.id) ?? 0)} 個 GPS 點</small></div><div className="track-actions">{activeTrack ? <button className="secondary-button" onClick={() => pauseGpsTrack(activeTrack)}>暫停</button> : <button className="secondary-button" onClick={() => resumeGpsTrack(resumableTrack!)}>繼續</button>}<button className="primary-button" onClick={() => stopGpsTrack((activeTrack || resumableTrack)!)}>停止並保存</button></div></section>}
          <div className="section-heading"><div><h2>已保存軌跡</h2><p>依實際開始記錄時間由新到舊排列。</p></div></div>
          {mergeTrackIds.length > 0 && <div className="track-merge-panel"><span>已選取 {mergeTrackIds.length}／2 條軌跡（僅能合併已完成軌跡）</span><div><button className="secondary-button" onClick={() => setMergeTrackIds([])}>取消選取</button><button className="primary-button" onClick={mergeGpsTracks} disabled={mergeTrackIds.length !== 2}>合併成新軌跡</button></div></div>}
          <div className="track-list">{visibleGpsTracks.length ? visibleGpsTracks.map(track => <div className={`track-row ${selectedTrackId === track.id ? 'selected' : ''}`} key={track.id}><div className="track-row-main"><strong>{track.name}</strong><small>{new Date(track.startedAt).toLocaleString('zh-TW', { hour12: false })}　·　{gpsPointCounts.get(track.id) ?? 0} 個座標點</small></div><span className={`track-state ${track.status === 'recording' ? 'recording' : track.status === 'paused' ? 'paused' : 'completed'}`}>{track.status === 'recording' ? '記錄中' : track.status === 'paused' ? '已暫停' : '已完成'}</span><div className="row-actions"><button className="secondary-button" onClick={() => setSelectedTrackId(track.id)}>查看</button>{track.status === 'completed' && <>{!track.localPointsReleased && <button className={mergeTrackIds.includes(track.id) ? 'primary-button' : 'secondary-button'} onClick={() => toggleMergeTrack(track)}>{mergeTrackIds.includes(track.id) ? '已選取' : '選取合併'}</button>}{track.localPointsReleased || ((gpsPointCounts.get(track.id) ?? 0) === 0 && !!track.remoteId) ? <button className="secondary-button" disabled={!!storageBusyProjectId || offline || syncRunning || syncDownloadRunning} onClick={() => void downloadGpsTrackPoints(track)}>{storageBusyProjectId === track.id ? '處理中…' : '下載座標'}</button> : (gpsPointCounts.get(track.id) ?? 0) > 0 ? <button className="secondary-button" disabled={!!storageBusyProjectId || offline || syncRunning || syncDownloadRunning} onClick={() => void releaseGpsTrackPoints(track)}>釋放座標</button> : null}{!track.localPointsReleased && (gpsPointCounts.get(track.id) ?? 0) > 0 && <><button className="secondary-button" onClick={() => exportGpsTrack(track, 'gpx')}>GPX</button><button className="secondary-button" onClick={() => exportGpsTrack(track, 'kml')}>KML</button></>}<button className="secondary-button" onClick={() => renameGpsTrack(track)}>改名</button></>}<button className="secondary-button" onClick={() => deleteGpsTrack(track)}>刪除</button></div></div>) : <div className="empty-panel"><h3>尚無 GPS 軌跡</h3><p>按「開始記錄」後，裝置會在 LOG TOGETHER 開啟期間收集 GPS 座標。</p></div>}</div>
          {selectedTrack && <section className="track-detail-panel"><div className="section-heading"><div><h2>{selectedTrack.name}</h2><p>{new Date(selectedTrack.startedAt).toLocaleString('zh-TW', { hour12: false })}{selectedTrack.endedAt ? ' ～ ' + new Date(selectedTrack.endedAt).toLocaleString('zh-TW', { hour12: false }) : ' ～ 尚未結束'}</p></div><button className="text-button" onClick={() => setSelectedTrackId('')}>收合</button></div><div className="track-route-preview"><div className="track-route-caption">地圖路線（需要網路載入 OpenStreetMap 底圖）</div>{!selectedTrack.localPointsReleased && trackMap ? <div className="track-map"><div className="track-map-tiles">{trackMap.tiles.map(tile => tile.url ? <img key={tile.key} src={tile.url} alt="" draggable={false} style={{ left: `${tile.left / 768 * 100}%`, top: `${tile.top / 768 * 100}%` }}/> : <div key={tile.key} className="track-map-empty-tile" style={{ left: `${tile.left / 768 * 100}%`, top: `${tile.top / 768 * 100}%` }}/>)}</div><svg viewBox="0 0 768 768" role="img" aria-label="GPS 軌跡地圖路線"><path d={trackMap.path} fill="none" stroke="#176b36" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round"/><circle cx={trackMap.start.x} cy={trackMap.start.y} r="7" fill="#187a3c" stroke="white" strokeWidth="3"/><circle cx={trackMap.end.x} cy={trackMap.end.y} r="7" fill="#c34a35" stroke="white" strokeWidth="3"/></svg></div> : (selectedTrack.localPointsReleased || ((gpsPointCounts.get(selectedTrack.id) ?? 0) === 0 && !!selectedTrack.remoteId) ? <p>這條軌跡的座標尚未完整下載，按「下載座標」即可繼續補齊。</p> : (gpsPointCounts.get(selectedTrack.id) ?? 0) > 0 ? <p>正在載入 GPS 軌跡路線…</p> : <p>這條軌跡尚未取得 GPS 座標。</p>)}<small className="track-map-attribution">地圖資料 © OpenStreetMap contributors</small></div><div className="track-point-list">{!selectedTrack.localPointsReleased && (gpsRecentPointsByTrack.current.get(selectedTrack.id) ?? []).slice().reverse().map(point => <div key={point.id}><span>{new Date(point.recordedAt).toLocaleTimeString('zh-TW', { hour12: false })}</span><span>{point.latitude.toFixed(6)}, {point.longitude.toFixed(6)}</span><small>{point.accuracyM === null ? '精度未知' : '±' + Math.round(point.accuracyM) + ' m'}</small></div>)}</div>{selectedTrack.status === 'completed' && !selectedTrack.localPointsReleased && (gpsPointCounts.get(selectedTrack.id) ?? 0) > 0 && <div className="form-actions"><button className="secondary-button" onClick={() => exportGpsTrack(selectedTrack, 'gpx')}>匯出 GPX</button><button className="secondary-button" onClick={() => exportGpsTrack(selectedTrack, 'kml')}>匯出 KML</button></div>}</section>}
          <div className="prototype-disclaimer"><span>ⓘ</span><span><strong>GPS 背景記錄驗收提醒</strong><br/>Android 原生背景定位服務已整合；鎖定螢幕、切換 App 及各廠牌省電策略仍需 Android 實機驗收。網頁預覽僅支援前景定位；地圖底圖需網路載入。</span></div>
        </>}
        {page === 'sync' && <><div className="page-heading"><div><div className="eyebrow">DATA SYNCHRONIZATION</div><h1>資料同步與備份</h1><p>本機異動會先保存在裝置；按一次「同步資料」即可先上傳本機變更，再下載雲端最新資料。</p></div></div><div className="sync-panel"><div className="sync-symbol">⇄</div><h2>本機同步佇列</h2><div className="backup-summary"><span>待同步 <strong>{syncQueue.filter(item => item.status === 'pending').length}</strong></span><span>同步中 <strong>{syncQueue.filter(item => item.status === 'uploading').length}</strong></span><span>失敗 <strong>{failedSyncCount}</strong></span><span>衝突佇列 <strong>{conflictedQueueCount}</strong></span><span>未解決衝突 <strong>{unresolvedConflictCount}</strong></span></div><div className="backup-actions"><button className="primary-button" onClick={() => void startFullSync()} disabled={syncRunning || syncDownloadRunning || syncQueueLoading || offline || !profile}>{syncRunning || syncDownloadRunning ? '同步處理中…' : '同步資料'}</button><button className="secondary-button" onClick={() => setStoragePanelOpen(value => !value)}>{storagePanelOpen ? '收合案件資料管理' : '管理本機案件資料'}</button><button className="secondary-button" onClick={() => void refreshSyncStatus()} disabled={syncQueueLoading}>{syncQueueLoading ? '讀取中…' : '重新整理狀態'}</button><button className="secondary-button" onClick={() => void retryFailedSync()} disabled={!failedSyncCount || syncQueueLoading || syncRunning || syncDownloadRunning}>重試失敗項目</button></div><p className="backup-warning">按下「同步資料」後，系統會先上傳本機新增、修改及刪除，再下載雲端最新資料；未成功上傳或仍有衝突的本機內容會保留，不會被下載覆蓋。離線時仍可正常記錄，資料會留在本機等待下次同步。</p></div>{storagePanelOpen && <section className="admin-stats-panel"><div className="section-heading"><div><h2>本機資料使用情形</h2><p>歷史案件可按需下載；只有已完成且確認雲端完整保存的案件，才能釋放本機紀錄與照片快取。</p></div><button className="text-button" onClick={() => setStoragePanelOpen(false)}>收合</button></div><div className="admin-stat-cards"><div><strong>{data.projects.filter(project => !project.accessRevoked).length}</strong><span>案件</span></div><div><strong>{data.records.length}</strong><span>本機調查紀錄（含已刪除）</span></div><div><strong>{data.photos.length}</strong><span>本機照片</span></div><div><strong>{formatStorageSize(photoStorageBytes)}</strong><span>照片檔案大小合計</span></div><div><strong>{data.gpsTracks.filter(track => track.status !== 'deleted' && !track.deletedAt).length}</strong><span>GPS 軌跡（本機仍保留座標）</span></div><div><strong>{data.attendanceEvents.length}</strong><span>打卡紀錄（保留於本機）</span></div></div><p className="helper-text">GPS 軌跡可在「GPS 軌跡」頁面逐條下載或釋放座標；打卡紀錄目前保留於本機。案件釋放只處理調查紀錄、照片及修改歷史。</p><div className="admin-project-stat-list">{data.projects.filter(project => !project.accessRevoked && (!!project.remoteId || project.syncStatus === 'synced')).map(project => { const caseCounts = countProjectLocalData(data, project.id); const caseRecords = data.records.filter(record => record.projectId === project.id); const isBusy = storageBusyProjectId === project.id; return <div key={project.id}><span><strong>{project.name}</strong><small>本機 {caseCounts.records} 筆紀錄 · {caseCounts.photos} 張照片 · {caseCounts.history} 筆修改歷史</small></span><span className="row-actions"><button className="secondary-button" disabled={!!storageBusyProjectId || offline || syncRunning || syncDownloadRunning} onClick={() => void downloadProjectHistory(project)}>{isBusy ? '處理中…' : caseRecords.length ? '重新下載／更新' : '下載歷史資料'}</button>{project.status === '已完成' && caseRecords.length > 0 && <button className="secondary-button" disabled={!!storageBusyProjectId || offline || syncRunning || syncDownloadRunning} onClick={() => void releaseProjectLocalData(project)}>釋放本機資料</button>}</span></div> })}{!data.projects.some(project => !!project.remoteId || project.syncStatus === 'synced') && <p className="helper-text">目前沒有已同步的雲端案件可管理。</p>}</div><p className="helper-text">釋放前會逐筆核對雲端案件、分區、調查紀錄、照片資料及修改歷史，並檢查待同步佇列。任何一項未確認，都會停止釋放；不會建立雲端刪除佇列。</p><div className="form-actions"><button className="secondary-button" onClick={() => setStoragePanelOpen(false)}>關閉案件資料管理</button></div></section>}<section className="admin-stats-panel"><div className="section-heading"><div><h2>待同步資料</h2><p>依資料類型與操作顯示目前裝置保留的同步工作。</p></div></div>{syncQueue.length ? <div className="admin-project-stat-list">{syncQueue.map(item => <div key={item.id}><span><strong>{({project:'案件',zone:'分區',observation:'調查紀錄',observation_history:'紀錄修改歷史',photo:'照片',attendance_event:'打卡紀錄',gps_track:'GPS 軌跡'} as Record<string,string>)[item.entityType] ?? item.entityType} · {({create:'新增',update:'修改',delete:'刪除'} as Record<string,string>)[item.operation]}</strong><small>{item.entityId} · {item.createdAt.replace('T',' ').slice(0,19)}{item.lastError ? ' · ' + item.lastError : ''}</small></span><b>{({pending:'待同步',uploading:'同步中',synced:'已同步',failed:'失敗',conflict:'衝突待處理',revoked:'權限已撤銷'} as Record<string,string>)[item.status]}</b></div>)}</div> : <p className="helper-text">目前沒有待同步項目。新的案件、分區及紀錄異動會自動加入佇列。</p>}</section><section className="admin-stats-panel"><div className="section-heading"><div><h2>同步衝突</h2><p>同一欄位若本機與雲端同時修改，會保留雙方內容供後續判斷。</p></div></div>{syncConflicts.filter(item => item.status === 'unresolved').length ? <div className="admin-project-stat-list">{syncConflicts.filter(item => item.status === 'unresolved').map(item => <div key={item.id}><span><strong>{item.entityType} · {item.fieldName}</strong><small>本機：{JSON.stringify(item.localValue)} ／ 雲端：{JSON.stringify(item.remoteValue)}</small><span className="backup-actions"><button className="secondary-button" onClick={() => void chooseSyncConflict(item, 'local')}>保留本機</button><button className="secondary-button" onClick={() => void chooseSyncConflict(item, 'remote')}>採用雲端</button></span></span><b>待處理</b></div>)}</div> : <p className="helper-text">目前沒有未解決的同步衝突。衝突資料的保存機制已備妥，待雲端傳輸啟用後才會產生實際比對結果。</p>}</section><div className="sync-panel"><h2>完整備份與還原</h2><p>備份包含案件、分區、調查紀錄、照片、打卡紀錄、GPS 軌跡、物種名錄及修改歷史。</p><div className="backup-actions"><button className="primary-button" onClick={exportLocalBackup}>匯出完整備份</button><label className="secondary-button backup-import-label">選擇備份檔還原<input type="file" accept=".json,application/json" onChange={event => { void importLocalBackup(event.target.files?.[0]); event.target.value = '' }}/></label></div><p className="backup-warning">還原會完整取代本機目前資料，操作前請先匯出一份備份。備份檔可能包含照片，請妥善保管。</p></div></>}
        {page === 'admin' && <><div className="page-heading"><div><div className="eyebrow">ADMINISTRATION</div><h1>管理功能</h1><p>系統管理員與行政管理員可使用平台管理功能；只有系統管理員能管理帳號。</p></div></div><div className="admin-grid">{[['帳號管理','建立帳號、審核註冊及管理權限','♙'],['物種名錄管理','新增物種與分類資料、停用舊名錄','▦'],['棲地與行為選項','管理調查紀錄使用的選項','☷'],['跨案件統計','查看整體調查成果','▥'],['打卡異常通知','查看案件成員缺少上班打卡的提醒','⚑'],['全體打卡紀錄','查閱所有帳號完整出勤紀錄並匯出 Excel','▤'],['案件管理','查看全平台案件、參與成員及下載案件資料','▤'],['全體 GPS 軌跡下載','下載所有使用者的 GPX／KML 軌跡檔，不開放查看他人地圖','⌁'],].filter(([title]) => title !== '帳號管理' || isSystemAdmin).map(([title,desc,icon]) => <button className="admin-card" key={title} onClick={() => title === '帳號管理' ? (offline ? setNotice('目前離線，請連線後再管理雲端帳號') : onOpenAccounts?.()) : title === '棲地與行為選項' ? manageOptionMenu() : title === '物種名錄管理' ? setSpeciesManagerOpen(!speciesManagerOpen) : title === '跨案件統計' ? setAdminStatsOpen(!adminStatsOpen) : title === '打卡異常通知' ? (setAttendanceGapOpen(value => !value), void refreshAttendanceGaps()) : title === '全體打卡紀錄' ? (setAdminAttendanceOpen(value => !value), void refreshAdminAttendance()) : title === '案件管理' ? (setAdminProjectsOpen(value => !value), void refreshAdminProjects()) : title === '全體 GPS 軌跡下載' ? (setAdminGpsTracksOpen(value => !value), void refreshAdminGpsTracks()) : setNotice(title + '功能尚在開發中')}><span>{icon}</span><strong>{title}</strong><small>{desc}</small></button>)}</div>{adminProjectsOpen && <section className="admin-stats-panel"><div className="section-heading"><div><h2>全平台案件管理</h2><p>僅供行政管理員與系統管理員查看所有案件及參與成員，並下載案件資料；不提供修改或刪除他人調查紀錄的功能。</p></div><div className="row-actions"><button className="secondary-button" onClick={() => void refreshAdminProjects()} disabled={adminProjectsLoading}>{adminProjectsLoading ? '載入中…' : '重新載入案件'}</button><button className="text-button" onClick={() => setAdminProjectsOpen(false)}>收合</button></div></div>{adminProjectsLoading ? <p className="helper-text">正在讀取全平台案件…</p> : adminProjects.length ? <div className="project-list">{adminProjects.map(project => <div className="project-row" key={project.id}><div className="project-symbol">⌖</div><div className="project-info"><div className="project-title-line"><h3>{project.name}</h3><span className={'status-pill ' + (project.status === '進行中' ? 'live' : '')}>{project.status}{project.archivedAt ? ' · 已封存' : ''}</span></div><p>{project.zones.length} 個分區　·　參與成員：{(project.members ?? []).join('、') || '尚無成員'}</p><small>案件日期：{project.startDate === project.endDate ? project.startDate : project.startDate + ' ～ ' + project.endDate}</small></div><div className="project-download-actions"><button className="secondary-button" onClick={() => void exportAdminProjectExcel(project)} disabled={!!storageBusyProjectId}>Excel 下載</button><button className="secondary-button" onClick={() => void exportAdminProjectZip(project)} disabled={!!storageBusyProjectId}>{storageBusyProjectId === project.id ? '打包中…' : '完整下載 ZIP'}</button></div></div>)}</div> : <div className="empty-panel"><h3>目前沒有可管理的案件</h3><p>請重新載入清單，確認雲端是否已有案件。</p></div>}</section>}{adminGpsTracksOpen && <section className="admin-stats-panel"><div className="section-heading"><div><h2>指定使用者 GPS 軌跡下載</h2><p>行政管理員與系統管理員可先選擇使用者，再挑選該使用者的指定軌跡及 GPX／KML 格式。此處只提供下載所需的軌跡名稱與時間，不提供他人的地圖或座標點瀏覽，也不會將他人的軌跡加入個人列表。</p></div><button className="text-button" onClick={() => setAdminGpsTracksOpen(false)}>收合</button></div><p className="helper-text">{adminGpsTracksLoading ? '正在確認雲端可下載資料…' : adminGpsTracks.length ? `已載入 ${adminGpsTracks.length} 條雲端軌跡，請選擇使用者。` : '目前沒有可下載的雲端 GPS 軌跡。'}</p><div className="attendance-filter-panel"><label>選擇使用者<select value={adminGpsSelectedUserId} onChange={event => { setAdminGpsSelectedUserId(event.target.value); setAdminGpsSelectedTrackIds([]) }} disabled={adminGpsTracksLoading || adminGpsExporting}><option value="">請選擇使用者</option>{[...new Map(adminGpsTracks.map(track => [track.creatorUserId, track])).values()].sort((a,b) => a.ownerNickname.localeCompare(b.ownerNickname,'zh-TW')).map(track => <option key={track.creatorUserId} value={track.creatorUserId}>{track.ownerNickname}（{adminGpsTracks.filter(item => item.creatorUserId === track.creatorUserId).length} 條）</option>)}</select></label><label>下載格式<select value={adminGpsFormat} onChange={event => setAdminGpsFormat(event.target.value as 'gpx' | 'kml')} disabled={adminGpsExporting}><option value="gpx">GPX</option><option value="kml">KML</option></select></label></div>{adminGpsSelectedUserId && <><div className="section-heading"><div><h3>{adminGpsTracks.find(track => track.creatorUserId === adminGpsSelectedUserId)?.ownerNickname ?? '所選使用者'} 的軌跡</h3><p>勾選要下載的軌跡，可複選。</p></div><div className="row-actions"><button className="text-button" onClick={() => setAdminGpsSelectedTrackIds(adminGpsTracks.filter(track => track.creatorUserId === adminGpsSelectedUserId).map(track => track.id))} disabled={adminGpsExporting}>全選</button><button className="text-button" onClick={() => setAdminGpsSelectedTrackIds([])} disabled={adminGpsExporting}>清除選取</button></div></div><div className="admin-project-stat-list">{adminGpsTracks.filter(track => track.creatorUserId === adminGpsSelectedUserId).sort((a,b) => b.startedAt.localeCompare(a.startedAt)).map(track => <label key={track.id} className="admin-gps-track-option"><input type="checkbox" checked={adminGpsSelectedTrackIds.includes(track.id)} onChange={event => setAdminGpsSelectedTrackIds(current => event.target.checked ? [...current, track.id] : current.filter(id => id !== track.id))} disabled={adminGpsExporting}/><span><strong>{track.name}</strong><small>{new Date(track.startedAt).toLocaleString('zh-TW',{hour12:false})}{track.endedAt ? ' ～ ' + new Date(track.endedAt).toLocaleString('zh-TW',{hour12:false}) : ''}</small></span><b>{track.status === 'completed' ? '已完成' : track.status}</b></label>)}{!adminGpsTracks.some(track => track.creatorUserId === adminGpsSelectedUserId) && <p className="helper-text">這位使用者目前沒有可下載的軌跡。</p>}</div></>}<div className="form-actions"><button className="secondary-button" onClick={() => void refreshAdminGpsTracks()} disabled={adminGpsTracksLoading || adminGpsExporting}>{adminGpsTracksLoading ? '讀取中…' : '重新載入清單'}</button><button className="primary-button" onClick={() => void exportSelectedAdminGpsTracks()} disabled={!adminGpsSelectedUserId || !adminGpsSelectedTrackIds.length || adminGpsExporting || adminGpsTracksLoading}>{adminGpsExporting ? '正在建立 ZIP…' : `下載所選軌跡（${adminGpsSelectedTrackIds.length} 條）`}</button></div></section>}{adminAttendanceOpen && <section className="admin-stats-panel"><div className="section-heading"><div><h2>全體打卡紀錄</h2><p>行政管理員與系統管理員可查看全體打卡紀錄及流水號異常；只有系統管理員可永久刪除雲端舊紀錄。</p></div><div className="row-actions"><button className="secondary-button" onClick={() => void refreshAdminAttendance()} disabled={adminAttendanceLoading}>{adminAttendanceLoading ? '讀取中…' : '重新載入'}</button>{isSystemAdmin && <button className="secondary-button" onClick={() => void deleteCloudAttendanceRange()} disabled={adminAttendanceLoading || !adminAttendanceStartDate || !adminAttendanceEndDate}>永久刪除所選日期雲端紀錄</button>}<button className="text-button" onClick={() => setAdminAttendanceOpen(false)}>收合</button></div></div><div className="attendance-filter-panel"><label>開始日期<input type="date" value={adminAttendanceStartDate} onChange={event => setAdminAttendanceStartDate(event.target.value)}/></label><label>結束日期<input type="date" value={adminAttendanceEndDate} onChange={event => setAdminAttendanceEndDate(event.target.value)}/></label><label>帳號<select value={adminAttendanceUserId} onChange={event => setAdminAttendanceUserId(event.target.value)}><option value="">全部帳號</option>{[...new Map(adminAttendanceEvents.map(event => [event.user_id, event])).values()].sort((a,b) => a.nickname.localeCompare(b.nickname,'zh-TW')).map(event => <option key={event.user_id} value={event.user_id}>{event.nickname}（{event.account_name}）</option>)}</select></label><button className="text-button" onClick={() => { setAdminAttendanceStartDate(''); setAdminAttendanceEndDate(''); setAdminAttendanceUserId('') }}>清除條件</button><span>顯示 {filteredAdminAttendanceEvents.length} / {adminAttendanceEvents.length} 筆</span><button className="secondary-button" disabled={!filteredAdminAttendanceEvents.length} onClick={() => { const rows: XlsxCell[][] = [['帳號', '登入帳號', '日期', '時間', '打卡類型', '緯度', '經度', 'GPS 精度（公尺）', '紀錄 ID'], ...filteredAdminAttendanceEvents.map(event => { const date = new Date(event.recorded_at); return [event.nickname, event.account_name, date.toLocaleDateString('sv-SE'), date.toLocaleTimeString('zh-TW', { hour12: false }), event.event_type === 'clock_in' ? '上班' : '下班', event.latitude, event.longitude, event.accuracy_m, event.event_id] })]; downloadXlsx([{ name: '全體打卡紀錄', rows }], 'LOG_TOGETHER_全體打卡紀錄_' + todayISO() + '.xlsx'); setNotice('已匯出 ' + filteredAdminAttendanceEvents.length + ' 筆全體打卡紀錄') }}>匯出 Excel</button></div>{adminActivitySequence.length > 0 && <section className="admin-stats-panel"><h3>操作流水號時間順序檢查</h3><p className="helper-text">比對裝置流水號、裝置記錄時間與雲端首次收到時間。離線後才同步的紀錄會顯示收件時間差，供管理員複核；時間差本身不直接判定作弊。</p>{(() => { const grouped = new Map<string, AdminActivitySequenceItem[]>(); for (const item of adminActivitySequence) { if (!item.device_id || item.device_sequence_no === null) continue; const list = grouped.get(item.device_id) ?? []; list.push(item); grouped.set(item.device_id, list) } const anomalies: { previous: AdminActivitySequenceItem; current: AdminActivitySequenceItem }[] = []; for (const list of grouped.values()) { list.sort((a,b) => (a.device_sequence_no ?? 0) - (b.device_sequence_no ?? 0)); for (let index = 1; index < list.length; index++) if (new Date(list[index].recorded_at).getTime() < new Date(list[index-1].recorded_at).getTime()) anomalies.push({ previous: list[index-1], current: list[index] }) } return <>{anomalies.length ? <div className="admin-project-stat-list">{anomalies.map(item => <div key={item.current.item_id}><span><strong>{item.current.nickname} · {item.current.item_label}</strong><small>流水號 {item.previous.device_sequence_no}（{new Date(item.previous.recorded_at).toLocaleString('zh-TW')}）→ {item.current.device_sequence_no}（{new Date(item.current.recorded_at).toLocaleString('zh-TW')}）</small></span><b>時間順序異常</b></div>)}</div> : <p className="helper-text">目前沒有發現流水號時間倒退。</p>}{(() => { const delayed = adminActivitySequence.filter(item => item.server_received_at && Math.abs(new Date(item.server_received_at).getTime() - new Date(item.recorded_at).getTime()) > 5 * 60 * 1000); return <><h4>裝置時間與雲端收件時間差異（超過 5 分鐘）</h4><p className="helper-text">可能是離線後才同步，也可能是裝置時間設定不正確；此項只供管理員複核，不直接判定違規。</p>{delayed.length ? <div className="admin-project-stat-list">{delayed.map(item => <div key={'receipt-' + item.item_id}><span><strong>{item.nickname} · {item.item_label}</strong><small>裝置記錄：{new Date(item.recorded_at).toLocaleString('zh-TW')}</small><small>雲端收到：{new Date(item.server_received_at as string).toLocaleString('zh-TW')}</small></span><b>時間差 {Math.round(Math.abs(new Date(item.server_received_at as string).getTime() - new Date(item.recorded_at).getTime()) / 60000)} 分鐘</b></div>)}</div> : <p className="helper-text">目前沒有超過 5 分鐘的時間差。</p>}</> })()}</> })()}</section>}<div className="record-list attendance-list">{adminAttendanceLoading ? <div className="empty-panel"><p>正在載入雲端完整打卡紀錄…</p></div> : filteredAdminAttendanceEvents.length ? filteredAdminAttendanceEvents.map(event => <div className="record-row" key={event.event_id}><div className="species-dot">◷</div><div className="record-info"><strong>{event.nickname}　·　{event.event_type === 'clock_in' ? '上班' : '下班'}</strong><small>{event.account_name}　·　{new Date(event.recorded_at).toLocaleString('zh-TW', { hour12: false })}{event.latitude !== null && event.longitude !== null ? `　·　${event.latitude.toFixed(6)}, ${event.longitude.toFixed(6)}（±${Math.round(event.accuracy_m ?? 0)}m）` : '　·　未取得 GPS'}</small></div><span className="attendance-sync-status">雲端紀錄</span></div>) : <div className="empty-panel"><h3>{adminAttendanceEvents.length ? '這個篩選範圍沒有打卡紀錄' : '目前尚無雲端打卡紀錄'}</h3><p>可調整日期或帳號條件，或重新載入雲端資料。</p></div>}</div></section>}{attendanceGapOpen && <section className="admin-stats-panel"><div className="section-heading"><div><h2>打卡異常通知</h2><p>每週一中午 12:05 檢查兩週前（星期一至星期日）建立案件的所有現任成員；首次檢查打卡期間為案件建立週星期一至檢查前一週日。未有上班打卡者會每週追蹤，最多提醒三次；補上打卡或第三次提醒後即停止顯示。</p></div><div className="row-actions"><button className="secondary-button" onClick={() => void refreshAttendanceGaps()} disabled={attendanceGapLoading}>{attendanceGapLoading ? '檢查中…' : '重新檢查'}</button><button className="text-button" onClick={() => setAttendanceGapOpen(false)}>收合</button></div></div>{attendanceGapLoading ? <p className="helper-text">正在檢查案件出勤狀況…</p> : attendanceGaps.length ? <div className="admin-project-stat-list">{attendanceGaps.map(gap => <div key={gap.project_id + ':' + gap.member_user_id}><span><strong>{gap.project_name} · {gap.member_nickname}</strong><small>檢查期間：{gap.start_date} 至 {gap.end_date} · 第 {gap.reminder_count} 次／最多 3 次提醒</small></span><b>缺少上班打卡</b></div>)}</div> : <p className="helper-text">目前沒有打卡異常通知。</p>}</section>}{adminStatsOpen && <section className="admin-stats-panel"><div className="section-heading"><div><h2>跨案件調查統計</h2><p>統計目前儲存在這台裝置的有效調查紀錄，不含已刪除資料。</p></div><button className="text-button" onClick={() => setAdminStatsOpen(false)}>收合</button></div><div className="admin-stat-cards"><div><strong>{projects.length}</strong><span>案件總數</span></div><div><strong>{projectsWithRecords}</strong><span>有調查紀錄的案件</span></div><div><strong>{recordCount}</strong><span>有效紀錄筆數</span></div><div><strong>{uniqueSpeciesCount}</strong><span>物種種類</span></div></div><div className="admin-stats-columns"><section><h3>物種紀錄數量排行</h3>{speciesTotals.length ? <div className="admin-stat-bars">{speciesTotals.map(([species, total]) => <div className="admin-stat-bar-row" key={species}><span>{species}</span><div><i style={{ width: `${Math.max(3, total / speciesTotals[0][1] * 100)}%` }} /></div><b>{total}</b></div>)}</div> : <p className="helper-text">目前沒有有效調查紀錄。</p>}</section><section><h3>案件紀錄筆數</h3>{projectRecordTotals.length ? <div className="admin-project-stat-list">{projectRecordTotals.map(project => <div key={project.id}><span>{project.name}</span><b>{project.count} 筆</b></div>)}</div> : <p className="helper-text">目前尚未建立案件。</p>}</section></div></section>}{speciesManagerOpen && <div className="form-panel species-manager"><h3>物種名錄管理（雲端共用）</h3><div className="species-admin-grid"><label>中文名<input value={speciesDraft.commonName} onChange={e => setSpeciesDraft(prev => ({ ...prev, commonName: e.target.value }))} placeholder="例如：白頭翁"/></label><label>學名<input value={speciesDraft.scientificName} onChange={e => setSpeciesDraft(prev => ({ ...prev, scientificName: e.target.value }))} placeholder="學名"/></label><label>分類／綱<input value={speciesDraft.className} onChange={e => setSpeciesDraft(prev => ({ ...prev, className: e.target.value }))} placeholder="例如：鳥綱"/></label><label>目<input value={speciesDraft.orderName} onChange={e => setSpeciesDraft(prev => ({ ...prev, orderName: e.target.value }))} placeholder="例如：雀形目"/></label><label>科<input value={speciesDraft.family} onChange={e => setSpeciesDraft(prev => ({ ...prev, family: e.target.value }))} placeholder="例如：鵯科"/></label><label>屬<input value={speciesDraft.genus} onChange={e => setSpeciesDraft(prev => ({ ...prev, genus: e.target.value }))}/></label><label>種<input value={speciesDraft.speciesName} onChange={e => setSpeciesDraft(prev => ({ ...prev, speciesName: e.target.value }))}/></label></div><div className="form-actions"><button className="primary-button" onClick={addCatalogSpecies}>加入名錄</button><label className="secondary-button backup-import-label">匯入 Excel 名錄<input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={event => { void importSpeciesWorkbook(event.target.files?.[0]); event.target.value = '' }}/></label><button className="secondary-button" onClick={downloadSpeciesTemplate}>下載範例格式</button></div><p className="helper-text">使用 .xlsx 檔案，第一個工作表第一列放欄位名稱；至少需要「中文名」，其他分類欄位可留空。匯入會新增或更新同名物種，不會刪除檔案中未列出的既有物種。</p><div className="species-manager-list">{data.speciesCatalog.length ? data.speciesCatalog.map(item => <div className="species-manager-row" key={item.id}><span><strong>{item.commonName}</strong><small>{[item.className,item.orderName,item.family].filter(Boolean).join('／')} {item.scientificName ? ' · ' + item.scientificName : ''}</small></span><button className="secondary-button" onClick={() => toggleCatalogSpecies(item)}>{item.isActive ? '停用' : '重新啟用'}</button></div>) : <p className="helper-text">尚未建立物種名錄。</p>}</div></div>}</>}
        <div className="prototype-disclaimer"><span>ⓘ</span><span><strong>目前版本：測試環境</strong><br/>案件、分區、調查紀錄、雲端物種名錄、打卡及 GPS 軌跡已接入本機資料與雲端同步流程；Android 使用加密 SQLite，網頁預覽使用瀏覽器本機資料。多帳號隔離與案件權限保護已加入；仍需套用 Supabase Migration、完成測試站驗收，並實際確認 Android 鎖屏 GPS 與不同廠牌省電行為。</span></div>
      </div>
    </main>
  </div>{memberProject && <CaseMemberManagement
    projectId={memberProject.remoteId ?? memberProject.id}
    projectName={memberProject.name}
    offline={offline}
    localMode={!memberProject.remoteId && memberProject.syncStatus !== 'synced' && !syncQueue.some(item => item.entityType === 'project' && item.entityId === memberProject.id && item.status === 'synced')}
    localMembers={projects.find(project => project.id === memberProject.id)?.memberAccounts ?? memberProject.memberAccounts ?? []}
    onAddLocal={(account, role) => setData(prev => ({ ...prev, projects: prev.projects.map(project => project.id !== memberProject.id ? project : {
      ...project,
      memberAccounts: [...(project.memberAccounts ?? []), { userId: account.user_id, nickname: account.nickname, role }],
      members: [...new Set([...(project.members ?? []), account.nickname])],
    }) }))}
    onRemoveLocal={userId => setData(prev => ({ ...prev, projects: prev.projects.map(project => project.id !== memberProject.id ? project : {
      ...project,
      memberAccounts: (project.memberAccounts ?? []).filter(member => member.userId !== userId || member.role === 'owner'),
      members: (project.memberAccounts ?? []).filter(member => member.userId !== userId || member.role === 'owner').map(member => member.nickname),
    }) }))}
    onRoleChangeLocal={(userId, role) => setData(prev => ({ ...prev, projects: prev.projects.map(project => project.id !== memberProject.id ? project : {
      ...project,
      memberAccounts: (project.memberAccounts ?? []).map(member => member.userId === userId && member.role !== 'owner' ? { ...member, role } : member),
    }) }))}
    onClose={() => setMemberProject(null)}
  />}</>
}
export default App
