/**
 * Распознавание речи в отдельном процессе: модель загружается один раз и обслуживает запросы из stdin.
 * Основано на deepseek-harness-voice-input (MIT, © Fedor Nachatoi), см. LICENSE-voice-input.
 */
import { readFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'

const [modelId, cacheDir] = process.argv.slice(2)
const emit = (payload) => process.stdout.write(`${JSON.stringify(payload)}\n`)

/** Только WAV от нашего клиента: PCM16, моно, 16 кГц, заголовок 44 байта. */
function samplesOf(buffer) {
  if (buffer.length < 46 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.readUInt32LE(24) !== 16000
    || buffer.readUInt16LE(22) !== 1 || buffer.readUInt16LE(34) !== 16) throw new Error('Ожидается WAV 16 кГц, моно, PCM16')
  const samples = new Float32Array(Math.floor((buffer.length - 44) / 2))
  for (let i = 0; i < samples.length; i++) samples[i] = buffer.readInt16LE(44 + i * 2) / 32768
  return samples
}

try {
  const { pipeline, env } = await import('@huggingface/transformers')
  env.cacheDir = cacheDir
  const files = new Map()
  const transcriber = await pipeline('automatic-speech-recognition', modelId, {
    dtype: 'q4',
    progress_callback: (event) => {
      if (event.status !== 'progress' || !event.total) return
      files.set(event.file, event)
      const sum = (key) => [...files.values()].reduce((total, item) => total + item[key], 0)
      emit({ type: 'progress', loaded: sum('loaded'), total: sum('total') })
    },
  })
  emit({ type: 'ready' })
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, path, language } = JSON.parse(line)
    try {
      const result = await transcriber(samplesOf(await readFile(path)), {
        task: 'transcribe', chunk_length_s: 30, stride_length_s: 5,
        ...language !== 'auto' && { language },
      })
      emit({ type: 'result', id, text: String(result.text ?? '').trim() })
    } catch (error) {
      emit({ type: 'result', id, error: error.message })
    }
  }
} catch (error) {
  emit({ type: 'fatal', error: error.message })
  process.exitCode = 1
}
