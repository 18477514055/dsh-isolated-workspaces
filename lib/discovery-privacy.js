// A saved key is bound to the configured service. Changing endpoints requires
// a new explicit credential, even if a provider ID is reused.
export function mayReuseKey(existing, requested) {
  if (!existing?.baseURL) return false
  try {
    const saved = new URL(existing.baseURL)
    const next = new URL(requested || existing.baseURL)
    return ['https:', 'http:'].includes(saved.protocol) && !next.username && !next.password &&
      !next.search && !next.hash && next.href.replace(/\/+$/,'') === saved.href.replace(/\/+$/,'')
  } catch { return false }
}

export function discoveryFailure(err) {
  const code=Number(err?.status ?? err?.statusCode)
  if (Number.isInteger(code) && code>=400 && code<600) return `拉取模型失败：HTTP ${code}`
  return err?.name==='AbortError' ? '拉取模型超时' : '拉取模型失败，请检查提供商地址、连接和密钥'
}
