import type {
  readRepository as getRepository,
  createRepositoryBranch as createBranch,
  listRepositoryBranches,
} from '#/server/services/repository'
import { apiMutation, readApi } from '#/client/api/index'
import { repositoryRequest } from '#/lib/repository-identity'

type Input = {
  owner: string
  repo: string
  repoId?: string
  source?: string
  repositorySource?: string
  branch?: string
}

function query(input: Input) {
  const params = new URLSearchParams({ owner: input.owner, repo: input.repo })
  if (input.repoId) params.set('repoId', input.repoId)
  const repositorySource = input.repositorySource ?? input.source
  if (repositorySource) params.set('repositorySource', repositorySource)
  if (input.branch) params.set('branch', input.branch)
  return params
}

export async function readRepositoryData(
  input: Input,
): ReturnType<typeof getRepository> {
  const repositoryData = await readApi<
    Awaited<ReturnType<typeof getRepository>>
  >(`/api/repository?${query(repositoryRequest(input))}`)
  if (repositoryData.configuration)
    repositoryData.configuration.lastCheckedAt = new Date(
      repositoryData.configuration.lastCheckedAt,
    )
  return repositoryData
}

export async function readBranches(
  input: Input,
): ReturnType<typeof listRepositoryBranches> {
  return readApi(`/api/branches?${query(repositoryRequest(input))}`)
}

export const createRepositoryBranch = apiMutation<
  unknown,
  Awaited<ReturnType<typeof createBranch>>
>('/api/branches')
