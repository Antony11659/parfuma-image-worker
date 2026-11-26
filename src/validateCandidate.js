import { sha256 } from './preset.js'
import { validate } from './compositor.js'

try {
  const chunks = []
  let length = 0
  for await (const chunk of process.stdin) {
    length += chunk.length
    if (length > 200000) throw new Error('Candidate exceeds the size limit.')
    chunks.push(chunk)
  }
  const bytes = Buffer.concat(chunks)
  if (sha256(bytes) !== process.argv[2]) throw new Error('Candidate checksum mismatch.')
  await validate(bytes)
} catch {
  console.error('Candidate validation failed.')
  process.exitCode = 1
}
