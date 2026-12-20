import type { RepositoryAccount } from '#/server/repository/repositories'

function containsControlCharacter(value: string) {
  return Array.from(value).some((character) => {
    const codePoint = character.codePointAt(0)
    return codePoint !== undefined && (codePoint <= 31 || codePoint === 127)
  })
}

export function parseRepositorySearch(input: unknown): {
  account: RepositoryAccount
  keyword: string
} {
  if (typeof input !== 'object' || input === null) {
    throw new Error('Invalid repository search')
  }
  const value = input as Record<string, unknown>
  const account = value.account
  if (typeof account !== 'object' || account === null) {
    throw new Error('Invalid project account')
  }
  const candidate = account as Record<string, unknown>
  const source = candidate.repositorySource ?? candidate.source
  const hasInstallation = candidate.installationId !== undefined
  const validInstallation =
    !hasInstallation ||
    (typeof candidate.installationId === 'number' &&
      Number.isInteger(candidate.installationId) &&
      candidate.installationId > 0)
  const validSource =
    source === undefined ||
    (typeof source === 'string' &&
      source.length > 0 &&
      source.length <= 1000 &&
      !containsControlCharacter(source))
  if (
    typeof candidate.login !== 'string' ||
    !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(candidate.login) ||
    (candidate.type !== 'user' && candidate.type !== 'org') ||
    (candidate.repositorySelection !== 'all' &&
      candidate.repositorySelection !== 'selected') ||
    !validInstallation ||
    !validSource ||
    (!hasInstallation && (source === undefined || source === 'github.com'))
  ) {
    throw new Error('Invalid project account')
  }
  const keyword = typeof value.keyword === 'string' ? value.keyword.trim() : ''
  if (keyword.length > 100) throw new Error('Repository search is too long')

  return {
    account: {
      login: candidate.login,
      type: candidate.type,
      repositorySelection: candidate.repositorySelection,
      ...(hasInstallation
        ? { installationId: candidate.installationId as number }
        : {}),
      ...(typeof source === 'string' ? { source } : {}),
      ...(candidate.collaboratorOnly === true
        ? { collaboratorOnly: true }
        : {}),
    },
    keyword,
  }
}
