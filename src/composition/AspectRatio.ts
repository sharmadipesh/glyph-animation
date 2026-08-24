export type AspectKey = '16:9' | '9:16'

export interface AspectPreset {
  key: AspectKey
  label: string
  width: number
  height: number
  ratio: number
}

export const ASPECTS: Record<AspectKey, AspectPreset> = {
  '16:9': { key: '16:9', label: 'Landscape', width: 1920, height: 1080, ratio: 16 / 9 },
  '9:16': { key: '9:16', label: 'Portrait', width: 1080, height: 1920, ratio: 9 / 16 },
}

export const ASPECT_KEYS: AspectKey[] = ['16:9', '9:16']
