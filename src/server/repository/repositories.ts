import { configurationStoreFor } from '#/server/cache/configuration-access'
import { UserError } from '#/server/http'
import type {
  GitHubAccountReader,
  OAuthAccountReader,
} from '#/server/auth/oauth-account'
import type { ForgejoApi } from '#/server/forgejo/api'
import {
  admittedConfigurationScope,
  InvalidConfigurationError,
} from '#/server/cache/configuration'
import { observeRepositoryIdentity } from '#/server/access/repository-identity'
import { all } from '#/server/db/sql'
import { activeCollaboratorMatch } from '#/server/collaborators/membership-match'

import { createGitHubApi } from '#/server/github/api'
import {
  DEFAULT_REPOSITORY_SOURCE,
  repositoryBranchExists,
} from '#/server/repository/provider'
import { recordRepositoryOpened } from './activity'
import { logServerEvent, serverErrorDetails } from '../http'

import type { Database } from '#/server/db/client'
import type {
  GitHubApiFactory,
  GitHubInstallation,
  GitHubRepository,
} from '#/server/github/api'
import type { RepositoryAccessService } from '#/server/access/repository'

export interface RepositoryUser {
  id: string
  email: string
  emailVerified?: boolean
  githubUsername: string | null
}

export interface RepositoryAccount {
  login: string
  type: 'user' | 'org'
  repositorySelection: 'all' | 'selected'
  installationId?: number
  source?: string
  collaboratorOnly?: true
  canCreateRepositories?: boolean
}

export type RepositoryListItem = GitHubRepository & { source?: string }

export interface RepositorySummary {
  id?: number
  owner: string
  repo: string
  private: boolean
  defaultBranch: string | null
  updatedAt: string | null
  source?: string
}

function accountKey(
  account: Pick<RepositoryAccount, 'login' | 'installationId' | 'source'>,
) {
  return `${account.source ?? DEFAULT_REPOSITORY_SOURCE}::${account.login.toLowerCase()}::${account.installationId ?? 'direct'}`
}

function repositoryKey(
  repository: Pick<RepositorySummary, 'owner' | 'repo' | 'id' | 'source'>,
) {
  return repository.id === undefined
    ? `${repository.owner.toLowerCase()}::${repository.repo.toLowerCase()}`
    : `${repository.source ?? DEFAULT_REPOSITORY_SOURCE}:${repository.id}`
}

export function mergeRepositoryAccounts(
  installations: readonly GitHubInstallation[],
  collaborators: readonly RepositoryAccount[],
): RepositoryAccount[] {
  const accounts = new Map<string, RepositoryAccount>()
  for (const installation of installations) {
    const account: RepositoryAccount = {
      login: installation.account.login,
      type: installation.account.type === 'User' ? 'user' : 'org',
      repositorySelection: installation.repositorySelection,
      installationId: installation.id,
      canCreateRepositories: installation.canCreateRepositories,
    }
    accounts.set(accountKey(account), account)
  }
  for (const account of collaborators) {
    const key = accountKey(account)
    if (!accounts.has(key)) accounts.set(key, account)
  }
  return [...accounts.values()].sort((left, right) =>
    left.login.localeCompare(right.login),
  )
}

export function mergeRepositoryRepositories(
  githubRepositories: readonly RepositoryListItem[],
  collaboratorRepositories: readonly RepositorySummary[],
): RepositorySummary[] {
  const repositories = new Map<string, RepositorySummary>()
  for (const repository of githubRepositories) {
    if (!repository.canPush) continue
    const repositoryItem: RepositorySummary = {
      ...(repository.id === undefined ? {} : { id: repository.id }),
      owner: repository.owner,
      repo: repository.name,
      private: repository.private,
      defaultBranch: repository.defaultBranch,
      updatedAt: repository.updatedAt,
      ...(repository.source ? { source: repository.source } : {}),
    }
    repositories.set(repositoryKey(repositoryItem), repositoryItem)
  }
  for (const repository of collaboratorRepositories) {
    const key = repositoryKey(repository)
    if (!repositories.has(key)) repositories.set(key, repository)
  }
  return [...repositories.values()].sort((left, right) => {
    const leftTime = left.updatedAt ? Date.parse(left.updatedAt) : 0
    const rightTime = right.updatedAt ? Date.parse(right.updatedAt) : 0
    return rightTime - leftTime || left.repo.localeCompare(right.repo)
  })
}

type ForgejoServiceProvider = {
  source: string
  apiFactory: (token: string) => ForgejoApi
  readAccount: OAuthAccountReader
}

export function createRepositoryService(
  database: Database,
  cacheDatabase: Database,
  repositoryAccess: RepositoryAccessService,
  readGitHubAccount: GitHubAccountReader,
  githubApiFactory: GitHubApiFactory = (token) => createGitHubApi(token),
  waitUntil?: (promise: Promise<unknown>) => void,
  forgejo?: ForgejoServiceProvider,
) {
  async function getGitHubInstallations(userId: string) {
    const account = await readGitHubAccount(userId)
    const installations = account?.accessToken
      ? await githubApiFactory(account.accessToken).listInstallations()
      : []
    return { installations, githubAccountId: account?.id ?? null }
  }

  return {
    getGitHubInstallations,
    async getAccountAccess(user: RepositoryUser) {
      const { sql, args } = activeCollaboratorMatch(user)
      const [{ installations, githubAccountId }, collaboratorRows] =
        await Promise.all([
          getGitHubInstallations(user.id),
          all<{ login: string; type: string; installationId: number }>(
            database,
            `SELECT DISTINCT owner AS login, type, installation_id AS installationId FROM collaborator WHERE ${sql}`,
            args,
          ),
        ])
      const collaboratorAccounts: RepositoryAccount[] = collaboratorRows.map(
        (row) => ({
          login: row.login,
          type: row.type === 'user' ? 'user' : 'org',
          repositorySelection: 'selected',
          installationId: row.installationId,
          collaboratorOnly: true,
        }),
      )
      const forgejoAccount = forgejo
        ? await forgejo.readAccount(user.id)
        : undefined
      const forgejoApi = forgejoAccount?.accessToken
        ? forgejo!.apiFactory(forgejoAccount.accessToken)
        : undefined
      const forgejoAccounts: RepositoryAccount[] = forgejoApi
        ? (await forgejoApi.listAccounts()).map((account) => ({
            ...account,
            repositorySelection: 'all' as const,
            source: forgejo!.source,
          }))
        : []
      return {
        accounts: mergeRepositoryAccounts(installations, [
          ...collaboratorAccounts,
          ...forgejoAccounts,
        ]),
        githubAccountId,
        ...(forgejo ? { forgejoAccountId: forgejoAccount?.id ?? null } : {}),
      }
    },

    async listRepositories(
      user: RepositoryUser,
      account: RepositoryAccount,
      keyword: string,
    ): Promise<RepositorySummary[]> {
      if (account.source && account.source !== DEFAULT_REPOSITORY_SOURCE) {
        if (!forgejo || account.source !== forgejo.source) return []
        const forgejoAccount = await forgejo.readAccount(user.id)
        if (!forgejoAccount?.accessToken) return []
        const repositories = await forgejo
          .apiFactory(forgejoAccount.accessToken)
          .listRepositories({
            owner: account.login,
            type: account.type,
            keyword,
          })
        return mergeRepositoryRepositories(repositories, [])
      }
      const { sql, args } = activeCollaboratorMatch(user)
      const [githubAccount, collaboratorRows] = await Promise.all([
        account.collaboratorOnly ? null : readGitHubAccount(user.id),
        all<{ owner: string; repo: string; repoId: number | null }>(
          database,
          `SELECT owner, repo, repo_id AS repoId FROM collaborator WHERE ${sql} AND lower(owner) = lower(?)`,
          [...args, account.login],
        ),
      ])
      const api = githubAccount?.accessToken
        ? githubApiFactory(githubAccount.accessToken)
        : null
      const installation = api
        ? (await api.listInstallations()).find(
            (candidate) =>
              candidate.id === account.installationId &&
              candidate.account.login.toLowerCase() ===
                account.login.toLowerCase(),
          )
        : undefined
      const githubRepositories =
        api && installation
          ? installation.repositorySelection === 'selected'
            ? await api.listInstallationRepositories(installation.id)
            : (
                await api.searchRepositories({
                  owner: installation.account.login,
                  type: installation.account.type === 'User' ? 'user' : 'org',
                  keyword,
                })
              )
                .filter((repository) => repository.canPush)
                .slice(0, 5)
          : []
      const normalizedKeyword = keyword.trim().toLowerCase()
      const collaboratorRepositories: RepositorySummary[] = collaboratorRows
        .filter(
          (row) =>
            !normalizedKeyword ||
            row.repo.toLowerCase().includes(normalizedKeyword),
        )
        .map((row) => ({
          ...(row.repoId === null ? {} : { id: row.repoId }),
          owner: row.owner,
          repo: row.repo,
          private: true,
          defaultBranch: null,
          updatedAt: null,
        }))
      return mergeRepositoryRepositories(
        githubRepositories,
        collaboratorRepositories,
      )
    },

    async createFromTemplate(
      user: RepositoryUser,
      input: {
        installationId: number
        owner: string
        repo: string
        templateOwner: string
        templateRepo: string
        private: boolean
      },
    ) {
      const token = (await readGitHubAccount(user.id))?.accessToken
      if (!token) {
        throw new UserError('GitHub authentication is required')
      }
      const api = githubApiFactory(token)
      const installations = await api.listInstallations()
      const installation = installations.find(
        (candidate) =>
          candidate.id === input.installationId &&
          candidate.account.login.toLowerCase() === input.owner.toLowerCase(),
      )
      if (!installation)
        throw new UserError('GitHub installation was not found')
      if (installation.canCreateRepositories === false)
        throw new UserError(
          'The GitHub App cannot create repositories in this account.',
        )
      return api.createRepositoryFromTemplate(input)
    },

    async openRepository(
      user: RepositoryUser,
      owner: string,
      repo: string,
      branch?: string,
      repoId?: string,
      repositorySource?: string,
    ) {
      const {
        api,
        tokenSource,
        repository: admittedRepository,
        identity: admittedIdentity,
      } = await repositoryAccess.resolve(
        user,
        owner,
        repo,
        branch,
        repoId,
        ...(repositorySource ? [repositorySource] : []),
      )
      const repositoryPromise = admittedRepository
        ? Promise.resolve(admittedRepository)
        : api.getRepository(owner, repo)
      let configurationInvalid = false
      const configurationPromise = branch
        ? configurationStoreFor(repositoryAccess, cacheDatabase)
            .get(
              api,
              owner,
              repo,
              branch,
              admittedRepository ? String(admittedRepository.id) : undefined,
              admittedRepository &&
                admittedConfigurationScope(admittedIdentity),
            )
            .catch(async (error: unknown) => {
              // Only managers may bootstrap without parsed configuration to repair
              // its source. Content services still reject it; infrastructure errors propagate.
              if (
                error instanceof InvalidConfigurationError &&
                tokenSource === 'user' &&
                (await repositoryPromise).canPush
              ) {
                configurationInvalid = true
                return null
              }
              throw error
            })
        : Promise.resolve(null)
      const [repository, branchExists, configuration] = await Promise.all([
        repositoryPromise,
        !branch || branch === admittedRepository?.defaultBranch
          ? Promise.resolve(true)
          : repositoryBranchExists(api, owner, repo, branch),
        configurationPromise,
      ])
      // Direct admission already observed this metadata in both stores.
      if (!admittedRepository) {
        await Promise.all(
          [...new Set([database, cacheDatabase])].map((store) =>
            observeRepositoryIdentity(
              store,
              { ...repository, source: api.source },
              { owner, repo },
            ),
          ),
        )
      }
      const opened = recordRepositoryOpened(
        database,
        repository.owner,
        repository.repo,
        admittedIdentity?.externalId === String(repository.id)
          ? admittedIdentity.applicationId
          : undefined,
      )
      if (waitUntil) {
        waitUntil(
          opened.catch((error: unknown) =>
            logServerEvent('error', {
              event: 'repository_opened_record_failed',
              ...serverErrorDetails(error),
            }),
          ),
        )
      } else await opened
      return {
        source: api.source,
        repository,
        branches: [
          ...new Set([
            repository.defaultBranch,
            ...(branchExists && branch ? [branch] : []),
          ]),
        ],
        branch: branch ?? null,
        branchExists,
        configuration,
        configurationInvalid,
      }
    },
  }
}

export type RepositoryService = ReturnType<typeof createRepositoryService>
