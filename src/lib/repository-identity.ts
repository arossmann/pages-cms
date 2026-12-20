export type RepositoryAddress = {
  owner: string
  repo: string
  source?: string
  repositorySource?: string
}
export type RepositoryIdentity = RepositoryAddress & { id: string | number }

const addresses = new Map<string, RepositoryIdentity>()
const storageKey = 'pagescms:repository-identities'
let storedAddressesLoaded = false

function loadStoredAddresses() {
  if (storedAddressesLoaded) return
  storedAddressesLoaded = true
  if (typeof window === 'undefined') return
  try {
    const raw = window.localStorage.getItem(storageKey)
    if (!raw) return
    const values: unknown = JSON.parse(raw)
    if (!Array.isArray(values)) return
    for (const value of values.slice(-512)) {
      if (typeof value !== 'object' || value === null) continue
      const candidate = value as Record<string, unknown>
      if (
        (typeof candidate.id !== 'string' &&
          typeof candidate.id !== 'number') ||
        typeof candidate.owner !== 'string' ||
        typeof candidate.repo !== 'string'
      )
        continue
      const identity: RepositoryIdentity = {
        id: candidate.id,
        owner: candidate.owner,
        repo: candidate.repo,
        ...(typeof candidate.source === 'string'
          ? { source: candidate.source }
          : {}),
        ...(typeof candidate.repositorySource === 'string'
          ? { repositorySource: candidate.repositorySource }
          : {}),
      }
      const key = addressKey(identity)
      if (!addresses.has(key)) addresses.set(key, identity)
    }
  } catch {
    // Storage is only a hint; unavailable or malformed storage is ignored.
  }
}

function persistAddresses() {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(
      storageKey,
      JSON.stringify([...addresses.values()].slice(-512)),
    )
  } catch {
    // Identity hints must never block repository navigation.
  }
}

function addressKey(address: RepositoryAddress) {
  return JSON.stringify([
    address.repositorySource ?? address.source ?? 'github.com',
    address.owner.toLowerCase(),
    address.repo.toLowerCase(),
  ])
}

// Address hints only select client cache/lock scopes. They never grant access.
export function rememberRepositoryIdentity(
  repository: RepositoryIdentity,
  requested?: RepositoryAddress,
) {
  loadStoredAddresses()
  for (const address of [repository, ...(requested ? [requested] : [])]) {
    const key = addressKey({ ...address, source: repository.source })
    addresses.delete(key)
    addresses.set(key, repository)
  }
  while (addresses.size > 512) addresses.delete(addresses.keys().next().value!)
  persistAddresses()
}

export function knownRepositoryIdentity(address: RepositoryAddress) {
  loadStoredAddresses()
  return addresses.get(addressKey(address))
}

export function repositoryIdentityKey(
  address: RepositoryAddress & { repoId?: string },
) {
  return JSON.stringify([
    address.repositorySource ?? address.source ?? 'github.com',
    address.repoId ?? [
      'address',
      address.owner.toLowerCase(),
      address.repo.toLowerCase(),
    ],
  ])
}

export function canonicalRepositoryHref(
  href: string,
  repository: RepositoryAddress,
) {
  const match = /^\/github\/[^/]+\/[^/]+(?=\/|\?|#|$)/.exec(href)
  if (!match) return href
  return `/github/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.repo)}${href.slice(match[0].length)}`
}

export function repositoryRequest<T extends RepositoryAddress>(
  input: T,
  repoId?: string,
): T & { repoId?: string; repositorySource?: string } {
  const known = knownRepositoryIdentity(input)
  const id =
    repoId ??
    ('repoId' in input && typeof input.repoId === 'string'
      ? input.repoId
      : undefined) ??
    known?.id
  const repositorySource =
    ('repositorySource' in input && typeof input.repositorySource === 'string'
      ? input.repositorySource
      : undefined) ??
    ('source' in input && typeof input.source === 'string'
      ? input.source
      : undefined) ??
    known?.source
  if (id === undefined && repositorySource === undefined) return input
  return {
    ...input,
    ...(id === undefined ? {} : { repoId: String(id) }),
    ...(repositorySource ? { repositorySource } : {}),
  }
}

export function externalRepositoryId(value: unknown): string {
  if (
    (typeof value !== 'string' && typeof value !== 'number') ||
    !String(value) ||
    (typeof value === 'number' && !Number.isFinite(value))
  )
    throw new Error('Repository ID is missing')
  return String(value)
}
