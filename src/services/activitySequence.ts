export type ActivitySequence = { deviceId: string; deviceSequenceNo: number }

const DEVICE_KEY = 'log-together-device-id'
const SEQUENCE_KEY = 'log-together-device-sequence'
let fallbackDeviceId = ''
let fallbackSequence = 0

function makeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return 'device-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2)
}

/** One monotonically increasing sequence shared by survey observations and attendance events on this device. */
export function nextActivitySequence(): ActivitySequence {
  try {
    let deviceId = localStorage.getItem(DEVICE_KEY)
    if (!deviceId) {
      deviceId = makeId()
      localStorage.setItem(DEVICE_KEY, deviceId)
    }
    const previous = Number(localStorage.getItem(SEQUENCE_KEY) ?? '0')
    const deviceSequenceNo = (Number.isSafeInteger(previous) && previous > 0 ? previous : 0) + 1
      localStorage.setItem(SEQUENCE_KEY, String(deviceSequenceNo))
      return { deviceId, deviceSequenceNo }
  } catch {
    if (!fallbackDeviceId) fallbackDeviceId = makeId()
    fallbackSequence += 1
    return { deviceId: fallbackDeviceId, deviceSequenceNo: fallbackSequence }
  }
}
